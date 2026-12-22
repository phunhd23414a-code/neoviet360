"use strict";
const crypto = require("crypto");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { extractIdempotencyKey } = require("../utils/idempotency");
const { getPrismaTransactionOptions } = require("../utils/prismaTx");
const { createIssuerClient } = require("../cards/issuerClient");
const { createCardAuthService, prismaDbAdapter, MIN_RECOVERY_AGE_MS } = require("../cards/cardAuth.service");

let overrideService = null;

// Built per request so ISO8583_SIM_URL changes (and tests) take effect without restart.
function getService() {
  if (overrideService) return overrideService;
  return createCardAuthService({
    db: prismaDbAdapter(prisma, getPrismaTransactionOptions()),
    issuer: createIssuerClient()
  });
}

/** Test hook: inject a service (fake network / PGlite db). Pass null to reset. */
function _setCardAuthServiceForTests(service) {
  overrideService = service;
}

// POST /api/cards/:id/authorize
const authorizeCardPayment = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  const service = getService();
  if (!service.enabled) throw httpError(503, "card network unavailable");
  // Card payments move real money: never serve them from the demo fallback. The route's
  // deadline-bound guard already looked the user up in the DB (fail closed), so the
  // health probe (up to 8 s, outside the request budget) is not consulted here.
  if (req.isMockToken || !req.user || req.user.mock) {
    throw httpError(503, "Card payments are not available in demo mode");
  }
  const idempotencyKey = extractIdempotencyKey(req, { required: true });
  const result = await service.authorize({
    userId: req.userId,
    cardId: String(req.params.id),
    idempotencyKey,
    body: req.body,
    // Stamped by the first middleware in app.js: the deadline covers auth + parsing.
    startedAt: req.startedAt
  });
  if (result.replayed) res.set("Idempotency-Replayed", "true");
  res.status(result.httpStatus).json(result.body);
});

// Bearer secret for the internal recovery route: CARD_RECOVERY_SECRET, else
// OUTBOX_DISPATCH_SECRET. Unset/short secret => 503 (fail closed).
function recoverySecret() {
  const s = String(process.env.CARD_RECOVERY_SECRET || process.env.OUTBOX_DISPATCH_SECRET || "").trim();
  return s.length >= 16 ? s : null;
}

// Compare SHA-256 digests so the comparison is constant-time and length-independent.
function bearerMatches(header, secret) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(header || ""));
  if (!m) return false;
  const a = crypto.createHash("sha256").update(m[1], "utf8").digest();
  const b = crypto.createHash("sha256").update(secret, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function boundedInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// POST /api/internal/cards/recover  (Authorization: Bearer <secret>)
// Body (optional): {"older_than_ms": 60000, "limit": 20}. Manual / ops trigger: the
// scheduled path is the outbox dispatcher (runDispatch). older_than_ms is clamped to
// >= 60 s here and again in the service.
const recoverCardAuthorizations = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  const secret = recoverySecret();
  if (!secret) throw httpError(503, "card recovery is not configured");
  if (!bearerMatches(req.headers.authorization, secret)) throw httpError(401, "Unauthorized");
  const service = getService();
  if (!service.enabled) throw httpError(503, "card network unavailable");
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const summary = await service.recoverCardAuthorizations({
    olderThanMs: boundedInt(body.older_than_ms, MIN_RECOVERY_AGE_MS, MIN_RECOVERY_AGE_MS, 7 * 24 * 3600 * 1000),
    limit: boundedInt(body.limit, 20, 1, 50)
  });
  res.status(200).json({ ok: true, ...summary });
});

module.exports = { authorizeCardPayment, recoverCardAuthorizations, _setCardAuthServiceForTests };
