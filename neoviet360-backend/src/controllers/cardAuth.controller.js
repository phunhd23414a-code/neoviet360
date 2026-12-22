"use strict";
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { extractIdempotencyKey } = require("../utils/idempotency");
const { getPrismaTransactionOptions } = require("../utils/prismaTx");
const { shouldUseDemoFallback } = require("../utils/dbHealth");
const { createIssuerClient } = require("../cards/issuerClient");
const { createCardAuthService, prismaDbAdapter } = require("../cards/cardAuth.service");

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
  // Card payments move real money: never serve them from the demo fallback.
  if (req.isMockToken || (await shouldUseDemoFallback(req))) {
    throw httpError(503, "Card payments are not available in demo mode");
  }
  const idempotencyKey = extractIdempotencyKey(req, { required: true });
  const result = await service.authorize({
    userId: req.userId,
    cardId: String(req.params.id),
    idempotencyKey,
    body: req.body
  });
  if (result.replayed) res.set("Idempotency-Replayed", "true");
  res.status(result.httpStatus).json(result.body);
});

module.exports = { authorizeCardPayment, _setCardAuthServiceForTests };
