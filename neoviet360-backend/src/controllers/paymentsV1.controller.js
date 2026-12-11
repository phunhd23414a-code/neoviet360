const crypto = require("crypto");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { extractIdempotencyKey } = require("../utils/idempotency");
const { VIETNAM_BANKS } = require("../payments/vietqr");
const {
  serializeMerchant,
  getMerchantForUser,
  upsertMerchantForUser,
  rotateWebhookSecretForUser,
  createApiKeyForMerchant,
  listApiKeysForMerchant,
  revokeApiKeyForMerchant,
  createPaymentIntent,
  getPaymentIntent,
  listPaymentIntents,
  cancelPaymentIntent,
  processSepayWebhook,
  getReconciliation,
  manualMatchUnmatchedEvent
} = require("../payments/payments.service");

function isSimulatorEnabled() {
  return process.env.PAYMENTS_SIMULATOR === "1";
}

// ==================== EXTERNAL API-KEY ENDPOINTS (/api/v1) ====================

const createIntentApi = asyncHandler(async (req, res) => {
  const idempotencyKey = extractIdempotencyKey(req, { required: true });
  const result = await createPaymentIntent({
    merchant: req.merchant,
    body: req.body,
    idempotencyKey,
    method: req.method,
    path: "/api/v1/payment-intents"
  });
  if (result.replayed) {
    res.set("Idempotency-Replayed", "true");
  }
  return res.status(result.statusCode).json(result.body);
});

const getIntentApi = asyncHandler(async (req, res) => {
  const intent = await getPaymentIntent(req.merchant.id, req.params.id);
  return res.json(intent);
});

const listIntentsApi = asyncHandler(async (req, res) => {
  const { cursor, limit, status } = req.query || {};
  const result = await listPaymentIntents(req.merchant.id, {
    cursor: cursor ? String(cursor) : null,
    limit: limit !== undefined ? Number(limit) : 20,
    status: status ? String(status).toUpperCase() : null
  });
  return res.json(result);
});

const cancelIntentApi = asyncHandler(async (req, res) => {
  const updated = await cancelPaymentIntent(req.merchant.id, req.params.id);
  return res.json(updated);
});

const getReconciliationApi = asyncHandler(async (req, res) => {
  const report = await getReconciliation(req.merchant.id, {
    date: req.query?.date ? String(req.query.date) : undefined
  });
  return res.json(report);
});

const manualMatchApi = asyncHandler(async (req, res) => {
  const { paymentIntentId, reason } = req.body || {};
  const result = await manualMatchUnmatchedEvent({
    merchantId: req.merchant.id,
    bankEventId: req.params.bankEventId,
    paymentIntentId,
    actorId: `apikey:${req.apiKey.id}`,
    reason
  });
  return res.json(result);
});

// ==================== SEPAY WEBHOOK ENDPOINT ====================

const sepayWebhook = asyncHandler(async (req, res) => {
  const rawBody = req.rawBody !== undefined ? req.rawBody : Buffer.from(JSON.stringify(req.body || {}), "utf8");
  try {
    const result = await processSepayWebhook({
      merchantId: req.params.merchantId,
      rawBody,
      headers: req.headers,
      payload: req.body
    });
    return res.status(200).json(result);
  } catch (err) {
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message
      });
    }
    throw err;
  }
});

// ==================== JWT MERCHANT CONSOLE ENDPOINTS ====================

const listBanks = asyncHandler(async (_req, res) => {
  return res.json({ banks: VIETNAM_BANKS });
});

const getMyMerchant = asyncHandler(async (req, res) => {
  const merchant = await getMerchantForUser(req.userId);
  return res.json({
    activated: true,
    simulatorEnabled: isSimulatorEnabled(),
    merchant: serializeMerchant(merchant),
    banks: VIETNAM_BANKS
  });
});

const upsertMyMerchant = asyncHandler(async (req, res) => {
  const result = await upsertMerchantForUser(req.userId, req.body || {});
  return res.status(result.created ? 201 : 200).json({
    ...result,
    simulatorEnabled: isSimulatorEnabled()
  });
});

const rotateMyWebhookSecret = asyncHandler(async (req, res) => {
  const result = await rotateWebhookSecretForUser(req.userId);
  return res.json(result);
});

async function requireUserMerchant(userId) {
  const merchant = await getMerchantForUser(userId);
  if (!merchant) {
    throw httpError(404, "Bạn chưa thiết lập thông tin cửa hàng.");
  }
  return merchant;
}

const listMyApiKeys = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const keys = await listApiKeysForMerchant(merchant.id);
  return res.json({ data: keys });
});

const createMyApiKey = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const { name, scopes } = req.body || {};
  const result = await createApiKeyForMerchant(merchant.id, { name, scopes });
  return res.status(201).json(result);
});

const revokeMyApiKey = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const revoked = await revokeApiKeyForMerchant(merchant.id, req.params.keyId);
  return res.json(revoked);
});

const createMyIntent = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const idempotencyKey = extractIdempotencyKey(req, { required: false }) || `ui-${crypto.randomUUID()}`;
  const result = await createPaymentIntent({
    merchant,
    body: req.body,
    idempotencyKey,
    method: req.method,
    path: "/api/v1/merchants/me/payment-intents"
  });
  if (result.replayed) {
    res.set("Idempotency-Replayed", "true");
  }
  return res.status(result.statusCode).json(result.body);
});

const getMyIntent = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const intent = await getPaymentIntent(merchant.id, req.params.id);
  return res.json(intent);
});

const listMyIntents = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const { cursor, limit, status } = req.query || {};
  const result = await listPaymentIntents(merchant.id, {
    cursor: cursor ? String(cursor) : null,
    limit: limit !== undefined ? Number(limit) : 20,
    status: status ? String(status).toUpperCase() : null
  });
  return res.json(result);
});

const cancelMyIntent = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const updated = await cancelPaymentIntent(merchant.id, req.params.id);
  return res.json(updated);
});

const getMyReconciliation = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const report = await getReconciliation(merchant.id, {
    date: req.query?.date ? String(req.query.date) : undefined
  });
  return res.json(report);
});

const manualMatchMyUnmatched = asyncHandler(async (req, res) => {
  const merchant = await requireUserMerchant(req.userId);
  const { paymentIntentId, reason } = req.body || {};
  const result = await manualMatchUnmatchedEvent({
    merchantId: merchant.id,
    bankEventId: req.params.bankEventId,
    paymentIntentId,
    actorId: req.userId,
    reason
  });
  return res.json(result);
});

const simulateBankEvent = asyncHandler(async (req, res) => {
  if (!isSimulatorEnabled()) {
    throw httpError(404, "Bank event simulator is disabled");
  }
  const merchant = await requireUserMerchant(req.userId);
  const { amountVnd, content, transferType = "in", gateway = "SIMULATOR_BANK" } = req.body || {};
  const nowVn = new Date(Date.now() + 7 * 60 * 60 * 1000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);

  const simId = `sim_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const payload = {
    id: simId,
    gateway,
    transactionDate: nowVn,
    accountNumber: merchant.accountNumber,
    subAccount: "",
    code: null,
    content: String(content || "").trim(),
    transferType: String(transferType || "in").toLowerCase(),
    description: `[SIMULATION] ${String(content || "").trim()}`,
    transferAmount: amountVnd,
    accumulated: 0,
    referenceCode: `SIM${Date.now()}`
  };

  const outcome = await processSepayWebhook({
    merchantId: merchant.id,
    rawBody: Buffer.from(JSON.stringify(payload), "utf8"),
    headers: {},
    payload,
    skipAuth: true,
    provider: "SEPAY_SIMULATOR"
  });

  return res.status(200).json({
    simulated: true,
    ...outcome
  });
});

module.exports = {
  createIntentApi,
  getIntentApi,
  listIntentsApi,
  cancelIntentApi,
  getReconciliationApi,
  manualMatchApi,
  sepayWebhook,
  listBanks,
  getMyMerchant,
  upsertMyMerchant,
  rotateMyWebhookSecret,
  listMyApiKeys,
  createMyApiKey,
  revokeMyApiKey,
  createMyIntent,
  getMyIntent,
  listMyIntents,
  cancelMyIntent,
  getMyReconciliation,
  manualMatchMyUnmatched,
  simulateBankEvent
};
