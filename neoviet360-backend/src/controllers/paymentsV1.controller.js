const outboxKick = require("../outbox/kick");
const kickPrisma = require("../config/prisma");
const crypto = require("crypto");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { extractIdempotencyKey } = require("../utils/idempotency");
const { isSharedAccount } = require("../utils/dbHealth");
const { VIETNAM_BANKS } = require("../payments/vietqr");
const {
  serializeMerchant,
  ensureDemoMerchant,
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

/**
 * Sessions that use the shared demo shop: the demo login, and the public admin account of the login page. Anybody can sign
 * in to that one, so it gets no shop of its own (a stranger's bank account or webhook key), only the locked sample shop.
 */
function usesDemoShop(req) {
  return req?.isMockToken === true || (req?.isMockToken === false && !req.user?.mock && isSharedAccount(req.user));
}

async function requireMerchantForRequest(req) {
  if (usesDemoShop(req)) {
    return ensureDemoMerchant();
  }
  return requireUserMerchant(req.userId);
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
    res.status(200).json(result);
    // A matched receipt committed AML / webhook events: deliver them now (best effort, after the response).
    outboxKick.kickDispatch({ prisma: kickPrisma });
    return undefined;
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
  const demoShop = usesDemoShop(req);
  const merchant = demoShop ? await ensureDemoMerchant() : await getMerchantForUser(req.userId);
  return res.json({
    activated: true,
    demoMode: demoShop,
    simulatorEnabled: demoShop && isSimulatorEnabled(),
    merchant: serializeMerchant(merchant),
    banks: VIETNAM_BANKS
  });
});

const upsertMyMerchant = asyncHandler(async (req, res) => {
  if (usesDemoShop(req)) {
    throw httpError(403, "Cửa hàng Demo dùng thông tin cố định, không thể chỉnh sửa.");
  }
  const result = await upsertMerchantForUser(req.userId, req.body || {});
  return res.status(result.created ? 201 : 200).json({
    ...result,
    simulatorEnabled: false
  });
});

const rotateMyWebhookSecret = asyncHandler(async (req, res) => {
  if (usesDemoShop(req)) {
    throw httpError(
      403,
      "Phiên Demo dùng chung không được phép xoay khóa bảo mật Webhook của cửa hàng Demo."
    );
  }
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
  const merchant = await requireMerchantForRequest(req);
  const keys = await listApiKeysForMerchant(merchant.id);
  return res.json({ data: keys });
});

const createMyApiKey = asyncHandler(async (req, res) => {
  if (usesDemoShop(req)) {
    throw httpError(403, "Phiên Demo dùng chung không được phép tạo khóa API cho cửa hàng Demo.");
  }
  const merchant = await requireUserMerchant(req.userId);
  const { name, scopes } = req.body || {};
  const result = await createApiKeyForMerchant(merchant.id, { name, scopes });
  return res.status(201).json(result);
});

const revokeMyApiKey = asyncHandler(async (req, res) => {
  if (usesDemoShop(req)) {
    throw httpError(403, "Phiên Demo dùng chung không được phép thu hồi khóa API của cửa hàng Demo.");
  }
  const merchant = await requireUserMerchant(req.userId);
  const revoked = await revokeApiKeyForMerchant(merchant.id, req.params.keyId);
  return res.json(revoked);
});

const createMyIntent = asyncHandler(async (req, res) => {
  const merchant = await requireMerchantForRequest(req);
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
  const merchant = await requireMerchantForRequest(req);
  const intent = await getPaymentIntent(merchant.id, req.params.id);
  return res.json(intent);
});

const listMyIntents = asyncHandler(async (req, res) => {
  const merchant = await requireMerchantForRequest(req);
  const { cursor, limit, status } = req.query || {};
  const result = await listPaymentIntents(merchant.id, {
    cursor: cursor ? String(cursor) : null,
    limit: limit !== undefined ? Number(limit) : 20,
    status: status ? String(status).toUpperCase() : null
  });
  return res.json(result);
});

const cancelMyIntent = asyncHandler(async (req, res) => {
  const merchant = await requireMerchantForRequest(req);
  const updated = await cancelPaymentIntent(merchant.id, req.params.id);
  return res.json(updated);
});

const getMyReconciliation = asyncHandler(async (req, res) => {
  const merchant = await requireMerchantForRequest(req);
  const report = await getReconciliation(merchant.id, {
    date: req.query?.date ? String(req.query.date) : undefined
  });
  return res.json(report);
});

const manualMatchMyUnmatched = asyncHandler(async (req, res) => {
  const merchant = await requireMerchantForRequest(req);
  const { paymentIntentId, reason } = req.body || {};
  const result = await manualMatchUnmatchedEvent({
    merchantId: merchant.id,
    bankEventId: req.params.bankEventId,
    paymentIntentId,
    actorId: merchant.userId,
    reason
  });
  return res.json(result);
});

const simulateBankEvent = asyncHandler(async (req, res) => {
  if (!isSimulatorEnabled()) {
    throw httpError(404, "Bank event simulator is disabled");
  }
  if (!usesDemoShop(req)) {
    throw httpError(403, "Mô phỏng chỉ dành cho phiên Demo và cửa hàng Demo dùng chung.");
  }
  const merchant = await ensureDemoMerchant();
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
    bankBin: merchant.bankBin,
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
    merchant,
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
