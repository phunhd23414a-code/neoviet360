const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { getJwtSecret, JWT_ALGORITHM } = require("../config/jwt");
const { DEMO_USER, DEFAULT_DB_HEALTH_TIMEOUT_MS, cachedDbStatus, noteDbStatus } = require("../utils/dbHealth");

const buildMockUserFromPayload = (payload = {}) => ({
  id: payload.sub || DEMO_USER.id,
  email: payload.email || DEMO_USER.email,
  name: payload.fullName || payload.name || DEMO_USER.name,
  fullName: payload.fullName || payload.name || DEMO_USER.fullName,
  avatar: null,
  provider: "LOCAL",
  phone: DEMO_USER.phone,
  kycStatus: "VERIFIED",
  tier: DEMO_USER.tier,
  mock: true,
  createdAt: DEMO_USER.createdAt
});

/** Verified access-token payload of the request (401 when missing or invalid). */
function verifyAccessToken(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) throw httpError(401, "Missing bearer token");

  // Pin the algorithm so a token cannot pick its own (e.g. "none" or an asymmetric confusion attack).
  const payload = jwt.verify(token, getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
  if (payload.typ !== "access" || typeof payload.sub !== "string" || !payload.sub) {
    throw httpError(401, "Invalid access token");
  }
  return payload;
}

const authGuard = asyncHandler(async (req, res, next) => {
  const payload = verifyAccessToken(req);
  req.isMockToken = payload.mock === true;

  if (payload.mock === true) {
    const mockUser = buildMockUserFromPayload(payload);
    req.user = mockUser;
    req.userId = mockUser.id;
    return next();
  }

  if (cachedDbStatus()?.available === false) {
    const mockUser = buildMockUserFromPayload(payload);
    req.user = mockUser;
    req.userId = mockUser.id;
    return next();
  }

  // The user lookup is also the health check: no separate round trip, here or in the handlers.
  try {
    const user = await raceTimeout(prisma.user.findUnique({ where: { id: payload.sub } }), DEFAULT_DB_HEALTH_TIMEOUT_MS);
    noteDbStatus(true);
    if (!user) throw httpError(401, "User no longer exists");

    req.user = user;
    req.userId = user.id;
    return next();
  } catch (error) {
    if (error.statusCode === 401) throw error;
    noteDbStatus(false, error?.code || error?.name);
    const mockUser = buildMockUserFromPayload(payload);
    req.user = mockUser;
    req.userId = mockUser.id;
    return next();
  }
});

// ------------------------------------------------------------------ deadline-bound guard
// For routes with a hard request deadline (card authorization): the user lookup is
// bounded by the time the route has left, on both sides: a Prisma interactive
// transaction (maxWait for the connection, timeout for the work) with
// SET LOCAL statement_timeout so the database stops a slow statement, and a timer race
// so the request never waits past the budget whatever the driver does. Fails closed:
// no time left, a slow or failing lookup => 503 (never the demo fallback), and the
// health probe (checkDbAvailability, up to 8 s) is not consulted.

const MIN_AUTH_LOOKUP_MS = 100;
const AUTH_DEADLINE_MESSAGE =
  "Không đủ thời gian xác thực yêu cầu thanh toán thẻ; chưa gửi tới mạng thẻ. Vui lòng thử lại với cùng Idempotency-Key.";

class AuthLookupTimeout extends Error {}

function boundedFindUser(id, timeoutMs, client = prisma) {
  const ms = Math.max(2, Math.floor(timeoutMs));
  const maxWait = Math.max(1, Math.min(1_000, Math.floor(ms / 3)));
  const timeout = Math.max(1, ms - maxWait);
  return client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${timeout}`);
    return tx.user.findUnique({ where: { id } });
  }, { maxWait, timeout });
}

function raceTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AuthLookupTimeout("auth lookup exceeded the request budget")), Math.max(1, ms));
    if (typeof timer.unref === "function") timer.unref();
  });
  // The lookup may still settle after the race was lost: never an unhandled rejection.
  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function isTimeoutError(err) {
  if (!err) return false;
  if (err instanceof AuthLookupTimeout) return true;
  if (err.code === "P2028" || err.code === "P1008" || err.code === "57014") return true;
  return /time(d)? ?out|statement timeout|canceling statement/i.test(String(err.message || ""));
}

/**
 * @param {object} opts
 * @param {(req, nowMs) => number} opts.budgetMs  time (ms) the user lookup may take for this request
 * @param {(id, timeoutMs) => Promise<object|null>} [opts.lookupUser]  default: bounded Prisma lookup
 * @param {() => number} [opts.now]
 * @param {object} [opts.logger]
 */
function createDeadlineAuthGuard({ budgetMs, lookupUser = boundedFindUser, now = Date.now, logger = console } = {}) {
  if (typeof budgetMs !== "function") throw new TypeError("budgetMs must be a function");
  return asyncHandler(async (req, res, next) => {
    const payload = verifyAccessToken(req);
    if (payload.mock === true) {
      req.isMockToken = true;
      throw httpError(503, "Card payments are not available in demo mode");
    }
    const budget = Math.floor(Number(budgetMs(req, now())));
    if (!(budget >= MIN_AUTH_LOOKUP_MS)) {
      throw httpError(503, AUTH_DEADLINE_MESSAGE, { code: "CARD_AUTH_DEADLINE" });
    }
    let user;
    try {
      user = await raceTimeout(Promise.resolve().then(() => lookupUser(payload.sub, budget)), budget);
    } catch (err) {
      const timedOut = isTimeoutError(err);
      logger.warn("[auth] bounded user lookup failed", JSON.stringify({ timed_out: timedOut, code: err && (err.code || err.name) }));
      if (timedOut) throw httpError(503, AUTH_DEADLINE_MESSAGE, { code: "CARD_AUTH_DEADLINE" });
      throw httpError(503, "Card payments are temporarily unavailable", { code: "AUTH_LOOKUP_FAILED" });
    }
    if (!user) throw httpError(401, "User no longer exists");
    req.isMockToken = false;
    req.user = user;
    req.userId = user.id;
    return next();
  });
}

module.exports = authGuard;
module.exports.authGuard = authGuard;
module.exports.verifyAccessToken = verifyAccessToken;
module.exports.createDeadlineAuthGuard = createDeadlineAuthGuard;
module.exports.boundedFindUser = boundedFindUser;
module.exports.MIN_AUTH_LOOKUP_MS = MIN_AUTH_LOOKUP_MS;
