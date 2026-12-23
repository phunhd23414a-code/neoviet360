// Attempt limits for sign-in, registration and password checks, counted in Postgres so that every serverless
// instance sees the same number. The public accounts are shared, so nothing is limited by email alone: one visitor's
// wrong passwords only block that visitor's address. Without the database the counters fall back to this instance.
const crypto = require("crypto");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { getJwtSecret } = require("../config/jwt");
const { checkDbAvailability } = require("../utils/dbHealth");
const { getClientIp, registerStore } = require("./rateLimit");

const STORE_TIMEOUT_MS = 2_000;
const MAX_MEMORY_KEYS = 5_000;
const memory = registerStore(new Map());

/** One network, not one address: an IPv6 customer owns a whole /64. */
function clientNetwork(req) {
  const ip = getClientIp(req);
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => parseInt(g || "0", 16).toString(16)).join(":");
}

const hashKey = (parts) => crypto.createHmac("sha256", getJwtSecret()).update(JSON.stringify(parts)).digest("hex");

const HIT_SQL = `INSERT INTO auth_rate_limits AS l (key, hits, window_ends_at)
  SELECT k, 1, now() + $2::int * interval '1 millisecond' FROM unnest($1::text[]) AS k ORDER BY k
  ON CONFLICT (key) DO UPDATE SET
    hits = CASE WHEN l.window_ends_at <= now() THEN 1 ELSE LEAST(l.hits + 1, 1000000) END,
    window_ends_at = CASE WHEN l.window_ends_at <= now() THEN EXCLUDED.window_ends_at ELSE l.window_ends_at END
  RETURNING key, hits, GREATEST(1, ceil(extract(epoch FROM window_ends_at - now())))::int AS retry_after`;

async function hitDatabase(keys, windowMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("rate limit store timed out")), STORE_TIMEOUT_MS);
    timer.unref?.();
  });
  try {
    const rows = await Promise.race([prisma.$queryRawUnsafe(HIT_SQL, keys, windowMs), timeout]);
    const byKey = new Map(rows.map((r) => [r.key, { hits: Number(r.hits), retryAfter: Number(r.retry_after) }]));
    return keys.every((k) => byKey.get(k)?.hits > 0) ? byKey : null;
  } finally {
    clearTimeout(timer);
  }
}

function hitMemory(keys, windowMs, now = Date.now()) {
  return new Map(keys.map((key) => {
    let entry = memory.get(key);
    if (!entry || entry.endsAt <= now) {
      if (memory.size >= MAX_MEMORY_KEYS) memory.delete(memory.keys().next().value);
      entry = { hits: 0, endsAt: now + windowMs };
      memory.set(key, entry);
    }
    entry.hits += 1;
    return [key, { hits: entry.hits, retryAfter: Math.max(1, Math.ceil((entry.endsAt - now) / 1000)) }];
  }));
}

async function hit(keys, windowMs) {
  if ((await checkDbAvailability()).available) {
    try {
      const counted = await hitDatabase(keys, windowMs);
      if (counted) return counted;
    } catch (error) {
      console.warn("[auth-limit] shared counter unavailable, counting on this instance:", error?.code || error?.name);
    }
  }
  return hitMemory(keys, windowMs);
}

/**
 * @param {object} opts
 * @param {number} opts.windowMs
 * @param {(req, network: string) => Array<{ key: string[], max: number, clearOnSuccess?: boolean }>} opts.rules
 * Handlers call `await req.attemptSucceeded()` after a correct password, so only mistakes add up.
 */
function createAuthLimiter({ windowMs, rules }) {
  return asyncHandler(async (req, res, next) => {
    const limits = rules(req, clientNetwork(req)).map((rule) => ({ ...rule, hash: hashKey(rule.key) }));
    const counted = await hit(limits.map((l) => l.hash), windowMs);
    const over = limits.map((l) => ({ ...l, ...counted.get(l.hash) })).filter((l) => l.hits > l.max);
    if (over.length) {
      const retryAfter = Math.max(...over.map((l) => l.retryAfter));
      res.set("Retry-After", String(retryAfter));
      const minutes = Math.ceil(retryAfter / 60);
      const error = httpError(429, `Bạn đã thử quá nhiều lần. Vui lòng thử lại sau ${minutes} phút.`);
      error.code = "TOO_MANY_ATTEMPTS";
      throw error;
    }
    req.attemptSucceeded = async () => {
      // The first attempt was right: nothing to forgive, so the usual sign-in costs no extra query.
      const used = limits.filter((l) => l.clearOnSuccess && counted.get(l.hash).hits > 1).map((l) => l.hash);
      if (!used.length) return;
      used.forEach((key) => memory.delete(key));
      try {
        await prisma.$executeRawUnsafe("DELETE FROM auth_rate_limits WHERE key = ANY($1::text[])", used);
      } catch {
        // The window ends by itself.
      }
    };
    return next();
  });
}

const MINUTE = 60_000;
const limitFromEnv = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};
const emailOf = (req) => String(req.body?.email || req.body?.username || "").trim().toLowerCase().slice(0, 254);

const loginLimiter = createAuthLimiter({
  windowMs: 15 * MINUTE,
  rules: (req, network) => [
    { key: ["login", network, emailOf(req)], max: limitFromEnv("AUTH_LOGIN_MAX", 10), clearOnSuccess: true },
    { key: ["login", network], max: limitFromEnv("AUTH_LOGIN_IP_MAX", 60) }
  ]
});

const registerLimiter = createAuthLimiter({
  windowMs: 60 * MINUTE,
  rules: (req, network) => [{ key: ["register", network], max: limitFromEnv("AUTH_REGISTER_IP_MAX", 20) }]
});

const verifyPasswordLimiter = createAuthLimiter({
  windowMs: 15 * MINUTE,
  rules: (req, network) => [{ key: ["verify", network, req.userId], max: limitFromEnv("AUTH_VERIFY_MAX", 10), clearOnSuccess: true }]
});

module.exports = { createAuthLimiter, clientNetwork, loginLimiter, registerLimiter, verifyPasswordLimiter };
