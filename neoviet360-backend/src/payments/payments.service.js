const { fromPrisma } = require("../outbox/outbox");
const { enqueueReceipt: enqueueAmlReceipt } = require("../outbox/aml");
const { enqueueIntentStatus: enqueueIntentWebhook } = require("../outbox/webhooks");
const prisma = require("../config/prisma");
const { getPrismaTransactionOptions } = require("../utils/prismaTx");
const { httpError } = require("../utils/httpError");
const {
  computeRequestHash,
  lookupIdempotency,
  saveIdempotencyInTx,
  resolveIdempotencyRace,
  setMemoryIdempotency,
  serializeJsonSafe
} = require("../utils/idempotency");
const { buildVietQrPayload, VIETNAM_BANKS } = require("./vietqr");
const { renderQrSvg } = require("./qrSvg");
const {
  isPaymentsCryptoConfigured,
  decryptSecretWithFallback,
  generateApiKey,
  generateWebhookSecret,
  generateReferenceCode,
  verifySepayWebhookRequest
} = require("./crypto");
const {
  LEDGER_ACCOUNT_CODES,
  ensureMerchantLedgerAccounts,
  postLedgerEntry,
  summarizeLedgerBalances
} = require("./ledger");

const VALID_API_KEY_SCOPES = [
  "payment_intents:read",
  "payment_intents:write",
  "reconciliation:read",
  "reconciliation:write"
];

const DEFAULT_API_KEY_SCOPES = [...VALID_API_KEY_SCOPES];
const DEFAULT_INTENT_EXPIRY_SECONDS = 15 * 60;
const MIN_INTENT_EXPIRY_SECONDS = 60;
const MAX_INTENT_EXPIRY_SECONDS = 24 * 60 * 60;
const MAX_AMOUNT_VND = 999_999_999_999n;
const DEMO_MERCHANT_USER_EMAIL = "demo-merchant@neoviet360.local";
const DEMO_MERCHANT_USER_NAME = "Cửa hàng Demo";
const DEMO_MERCHANT_PROFILE = Object.freeze({
  name: "Cửa hàng Demo NeoViet",
  bankBin: "970436",
  accountNumber: "0000000000",
  accountName: "NEOVIET DEMO"
});

let cachedDemoMerchantUserId = null;
let demoMerchantUserInFlight = null;
let demoMerchantProvisionInFlight = null;
let demoMerchantLedgerEnsured = false;

function _resetDemoMerchantUserCache() {
  cachedDemoMerchantUserId = null;
  demoMerchantUserInFlight = null;
  demoMerchantProvisionInFlight = null;
  demoMerchantLedgerEnsured = false;
}

function matchesDemoMerchantProfile(merchant) {
  return Boolean(
    merchant &&
      merchant.name === DEMO_MERCHANT_PROFILE.name &&
      merchant.bankBin === DEMO_MERCHANT_PROFILE.bankBin &&
      merchant.accountNumber === DEMO_MERCHANT_PROFILE.accountNumber &&
      merchant.accountName === DEMO_MERCHANT_PROFILE.accountName
  );
}

async function resolveDemoMerchantUserId() {
  if (cachedDemoMerchantUserId) {
    return cachedDemoMerchantUserId;
  }
  if (!demoMerchantUserInFlight) {
    demoMerchantUserInFlight = (async () => {
      try {
        let user;
        try {
          user = await prisma.user.upsert({
            where: { email: DEMO_MERCHANT_USER_EMAIL },
            update: {},
            create: {
              email: DEMO_MERCHANT_USER_EMAIL,
              name: DEMO_MERCHANT_USER_NAME,
              passwordHash: null,
              provider: "LOCAL"
            },
            select: { id: true }
          });
        } catch (err) {
          if (err && err.code === "P2002") {
            user = await prisma.user.findUnique({
              where: { email: DEMO_MERCHANT_USER_EMAIL },
              select: { id: true }
            });
          } else {
            throw err;
          }
        }
        if (!user || !user.id) {
          throw httpError(503, "Database service temporarily unavailable");
        }
        cachedDemoMerchantUserId = user.id;
        return user.id;
      } catch (err) {
        throw wrapDbError(err);
      } finally {
        demoMerchantUserInFlight = null;
      }
    })();
  }
  return demoMerchantUserInFlight;
}

async function ensureDemoMerchant() {
  const userId = await resolveDemoMerchantUserId();
  try {
    const existing = await prisma.merchant.findUnique({ where: { userId } });
    if (existing && matchesDemoMerchantProfile(existing)) {
      if (existing.webhookSecretEncrypted) {
        try {
          const dec = decryptSecretWithFallback(existing.webhookSecretEncrypted);
          if (!dec.usedLegacyKey) {
            if (!demoMerchantLedgerEnsured) {
              await ensureMerchantLedgerAccounts(prisma, existing.id);
              demoMerchantLedgerEnsured = true;
            }
            return existing;
          }
          if (dec.reencrypted) {
            const updated = await prisma.merchant.update({
              where: { id: existing.id },
              data: { webhookSecretEncrypted: dec.reencrypted } // secret-scan: ignore (AES-GCM ciphertext)
            });
            if (!demoMerchantLedgerEnsured) {
              await ensureMerchantLedgerAccounts(prisma, updated.id);
              demoMerchantLedgerEnsured = true;
            }
            return updated;
          }
        } catch (err) {
          if (!isPaymentsCryptoConfigured()) {
            throw err;
          }
          // Unreadable secret; fall through to rotate inside the transaction.
        }
      }
    }

    if (!demoMerchantProvisionInFlight) {
      demoMerchantProvisionInFlight = (async () => {
        const provisionOnce = async (allowCreate) =>
          prisma.$transaction(async (tx) => {
            const current = await tx.merchant.findUnique({ where: { userId } });
            if (current) {
              let merchant = current;
              const updateData = {};
              if (!matchesDemoMerchantProfile(current)) {
                updateData.name = DEMO_MERCHANT_PROFILE.name;
                updateData.bankBin = DEMO_MERCHANT_PROFILE.bankBin;
                updateData.accountNumber = DEMO_MERCHANT_PROFILE.accountNumber;
                updateData.accountName = DEMO_MERCHANT_PROFILE.accountName;
              }

              let secretAction = "rotate";
              let nextCiphertext = null;
              if (current.webhookSecretEncrypted) {
                try {
                  const dec = decryptSecretWithFallback(current.webhookSecretEncrypted);
                  if (dec.usedLegacyKey && dec.reencrypted) {
                    secretAction = "reencrypt";
                    nextCiphertext = dec.reencrypted;
                  } else {
                    secretAction = "keep";
                  }
                } catch (err) {
                  if (!isPaymentsCryptoConfigured()) {
                    throw err;
                  }
                  secretAction = "rotate";
                }
              }

              if (secretAction === "reencrypt") {
                updateData.webhookSecretEncrypted = nextCiphertext; // secret-scan: ignore (AES-GCM ciphertext)
              } else if (secretAction === "rotate") {
                const rotated = generateWebhookSecret();
                updateData.webhookSecretHash = rotated.secretHash;
                updateData.webhookSecretEncrypted = rotated.secretEncrypted; // secret-scan: ignore (AES-GCM ciphertext)
              }

              if (Object.keys(updateData).length > 0) {
                merchant = await tx.merchant.update({
                  where: { id: current.id },
                  data: updateData
                });
              }
              await ensureMerchantLedgerAccounts(tx, merchant.id);
              demoMerchantLedgerEnsured = true;
              return merchant;
            }
            if (!allowCreate) {
              throw httpError(409, "Concurrent demo merchant provisioning conflict");
            }
            const secretBundle = generateWebhookSecret();
            const created = await tx.merchant.create({
              data: {
                userId,
                name: DEMO_MERCHANT_PROFILE.name,
                bankBin: DEMO_MERCHANT_PROFILE.bankBin,
                accountNumber: DEMO_MERCHANT_PROFILE.accountNumber,
                accountName: DEMO_MERCHANT_PROFILE.accountName,
                webhookSecretHash: secretBundle.secretHash,
                webhookSecretEncrypted: secretBundle.secretEncrypted // secret-scan: ignore (field name, value is AES-GCM ciphertext)
              }
            });
            await ensureMerchantLedgerAccounts(tx, created.id);
            demoMerchantLedgerEnsured = true;
            return created;
          }, getPrismaTransactionOptions());

        try {
          try {
            return await provisionOnce(true);
          } catch (err) {
            if (err && err.code === "P2002") {
              return await provisionOnce(false);
            }
            throw err;
          }
        } finally {
          demoMerchantProvisionInFlight = null;
        }
      })();
    }

    return await demoMerchantProvisionInFlight;
  } catch (err) {
    throw wrapDbError(err);
  }
}

function isPaymentsTableMissing(err) {
  if (!err) return false;
  if (err.code === "P2021" || err.code === "P2022") return true;
  const msg = String(err.message || "");
  return /(merchants|api_keys|payment_intents|bank_events|ledger_accounts|ledger_entries|ledger_lines).*does not exist|42P01|no such table/i.test(msg);
}

function wrapDbError(err) {
  if (isPaymentsTableMissing(err)) {
    const e = httpError(
      503,
      "Tính năng Thu tiền VietQR chưa được kích hoạt trên cơ sở dữ liệu (chưa chạy migration)."
    );
    e.code = "PAYMENTS_NOT_ACTIVATED";
    return e;
  }
  return err;
}

function bigIntToSafeNumber(val) {
  const bi = typeof val === "bigint" ? val : BigInt(val || 0);
  const num = Number(bi);
  return Number.isSafeInteger(num) ? num : bi.toString();
}

function parsePositiveVndBigInt(raw, fieldName = "amountVnd") {
  if (typeof raw === "bigint") {
    if (raw <= 0n || raw > MAX_AMOUNT_VND) {
      throw httpError(400, `${fieldName} must be a positive integer VND amount`);
    }
    return raw;
  }
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw httpError(400, `${fieldName} must be a positive integer VND amount (no decimals)`);
    }
    const bi = BigInt(raw);
    if (bi > MAX_AMOUNT_VND) throw httpError(400, `${fieldName} exceeds maximum VND limit`);
    return bi;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
      throw httpError(400, `${fieldName} must be a positive integer VND amount (no decimals)`);
    }
    const bi = BigInt(trimmed);
    if (bi > MAX_AMOUNT_VND) throw httpError(400, `${fieldName} exceeds maximum VND limit`);
    return bi;
  }
  throw httpError(400, `${fieldName} must be a positive integer VND amount`);
}

function serializeMerchant(merchant) {
  if (!merchant) return null;
  const bankInfo = VIETNAM_BANKS.find((b) => b.bin === merchant.bankBin) || null;
  return {
    id: merchant.id,
    userId: merchant.userId,
    name: merchant.name,
    bankBin: merchant.bankBin,
    bankName: bankInfo ? bankInfo.name : null,
    bankCode: bankInfo ? bankInfo.code : null,
    accountNumber: merchant.accountNumber,
    accountName: merchant.accountName,
    hasWebhookSecret: Boolean(merchant.webhookSecretHash || merchant.webhookSecretEncrypted),
    webhookPath: `/api/v1/webhooks/sepay/${merchant.id}`,
    createdAt: merchant.createdAt,
    updatedAt: merchant.updatedAt
  };
}

function serializeApiKey(key) {
  return {
    id: key.id,
    merchantId: key.merchantId,
    name: key.name,
    keyPrefix: key.keyPrefix,
    scopes: key.scopes || [],
    lastUsedAt: key.lastUsedAt || null,
    revokedAt: key.revokedAt || null,
    active: !key.revokedAt,
    createdAt: key.createdAt
  };
}

function serializeIntent(intent, { includeSvg = true, preRenderedSvg = null, now = new Date() } = {}) {
  const effectiveStatus =
    intent.status === "CREATED" && intent.expiresAt && new Date(intent.expiresAt) <= now
      ? "EXPIRED"
      : intent.status;

  return {
    id: intent.id,
    merchantId: intent.merchantId,
    amountVnd: bigIntToSafeNumber(intent.amountVnd),
    receivedAmountVnd: bigIntToSafeNumber(intent.receivedAmountVnd || 0n),
    currency: intent.currency || "VND",
    referenceCode: intent.referenceCode,
    status: effectiveStatus,
    description: intent.description || null,
    qrPayload: intent.qrPayload,
    ...(includeSvg ? { qrSvg: preRenderedSvg !== null ? preRenderedSvg : renderQrSvg(intent.qrPayload) } : {}),
    expiresAt: intent.expiresAt instanceof Date ? intent.expiresAt.toISOString() : intent.expiresAt,
    paidAt: intent.paidAt ? (intent.paidAt instanceof Date ? intent.paidAt.toISOString() : intent.paidAt) : null,
    cancelledAt: intent.cancelledAt
      ? intent.cancelledAt instanceof Date
        ? intent.cancelledAt.toISOString()
        : intent.cancelledAt
      : null,
    metadata: intent.metadata || null,
    createdAt: intent.createdAt instanceof Date ? intent.createdAt.toISOString() : intent.createdAt,
    updatedAt: intent.updatedAt instanceof Date ? intent.updatedAt.toISOString() : intent.updatedAt
  };
}

function serializeBankEvent(ev) {
  return {
    id: ev.id,
    merchantId: ev.merchantId,
    provider: ev.provider,
    providerEventId: ev.providerEventId,
    transferType: ev.transferType,
    amountVnd: bigIntToSafeNumber(ev.amountVnd),
    content: ev.content,
    gateway: ev.gateway || null,
    accountNumber: ev.accountNumber || null,
    referenceCode: ev.referenceCode || null,
    receivedAt: ev.receivedAt instanceof Date ? ev.receivedAt.toISOString() : ev.receivedAt,
    matchedIntentId: ev.matchedIntentId || null,
    matchStatus: ev.matchStatus,
    matchedAt: ev.matchedAt ? (ev.matchedAt instanceof Date ? ev.matchedAt.toISOString() : ev.matchedAt) : null,
    matchedByUserId: ev.matchedByUserId || null,
    matchNote: ev.matchNote || null,
    createdAt: ev.createdAt instanceof Date ? ev.createdAt.toISOString() : ev.createdAt
  };
}

/**
 * Parse SePay transactionDate ("YYYY-MM-DD HH:mm:ss" in Asia/Ho_Chi_Minh UTC+7) or ISO timestamp.
 */
function parseSepayDate(dateStr, fallbackDate = new Date()) {
  if (!dateStr) return fallbackDate;
  const trimmed = String(dateStr).trim();
  const vnMatch = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(trimmed);
  if (vnMatch) {
    const iso = `${vnMatch[1]}-${vnMatch[2]}-${vnMatch[3]}T${vnMatch[4]}:${vnMatch[5]}:${vnMatch[6]}+07:00`;
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  const direct = new Date(trimmed);
  if (!Number.isNaN(direct.getTime())) return direct;
  return fallbackDate;
}

/**
 * Extract our unique reference code (NV + 10 alphanumerics) from SePay `code`, `content`, or `description`.
 */
function extractReferenceCode(payload) {
  const candidates = [payload?.code, payload?.content, payload?.description];
  for (const field of candidates) {
    if (typeof field !== "string" || !field.trim()) continue;
    const match = /\b(NV[A-Z0-9]{10})\b/i.exec(field);
    if (match) return match[1].toUpperCase();
  }
  return null;
}

/**
 * Compute Vietnam day (UTC+7) bounds [startUtc, endUtc) for "YYYY-MM-DD".
 */
function getVietnamDayWindow(dateStr) {
  let target = dateStr ? String(dateStr).trim() : "";
  if (!target) {
    // Today in Asia/Ho_Chi_Minh (UTC+7)
    const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
    target = vnNow.toISOString().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(target)) {
    throw httpError(400, "date query parameter must be formatted YYYY-MM-DD");
  }
  const startUtc = new Date(`${target}T00:00:00.000+07:00`);
  if (Number.isNaN(startUtc.getTime())) {
    throw httpError(400, "Invalid date parameter");
  }
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60 * 1000);
  return { date: target, startUtc, endUtc };
}

function mapLockedPaymentIntent(row) {
  if (!row) return null;
  return {
    id: row.id,
    merchantId: row.merchant_id,
    amountVnd: BigInt(row.amount_vnd),
    receivedAmountVnd: BigInt(row.received_amount_vnd ?? 0),
    currency: row.currency,
    referenceCode: row.reference_code,
    status: row.status,
    description: row.description ?? null,
    qrPayload: row.qr_payload,
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
    paidAt: row.paid_at ? new Date(row.paid_at) : null,
    cancelledAt: row.cancelled_at ? new Date(row.cancelled_at) : null,
    metadata: row.metadata ?? null,
    createdAt: row.created_at ? new Date(row.created_at) : null,
    updatedAt: row.updated_at ? new Date(row.updated_at) : null
  };
}

function mapLockedBankEvent(row) {
  if (!row) return null;
  return {
    id: row.id,
    merchantId: row.merchant_id,
    provider: row.provider,
    providerEventId: row.provider_event_id,
    transferType: row.transfer_type,
    amountVnd: BigInt(row.amount_vnd),
    content: row.content,
    gateway: row.gateway ?? null,
    accountNumber: row.account_number ?? null,
    referenceCode: row.reference_code ?? null,
    rawPayload: row.raw_payload,
    receivedAt: row.received_at ? new Date(row.received_at) : null,
    matchedIntentId: row.matched_intent_id ?? null,
    matchStatus: row.match_status,
    matchedAt: row.matched_at ? new Date(row.matched_at) : null,
    matchedByUserId: row.matched_by_user_id ?? null,
    matchNote: row.match_note ?? null,
    createdAt: row.created_at ? new Date(row.created_at) : null
  };
}

async function lockPaymentIntentById(tx, { id, merchantId }) {
  const rows = await tx.$queryRaw`
    SELECT "id", "merchant_id", "amount_vnd", "received_amount_vnd", "currency",
           "reference_code", "status", "description", "qr_payload", "expires_at",
           "paid_at", "cancelled_at", "metadata", "created_at", "updated_at"
    FROM "payment_intents"
    WHERE "id" = ${id} AND "merchant_id" = ${merchantId}
    FOR UPDATE
  `;
  return Array.isArray(rows) && rows.length > 0 ? mapLockedPaymentIntent(rows[0]) : null;
}

async function lockPaymentIntentByRef(tx, { merchantId, referenceCode }) {
  const rows = await tx.$queryRaw`
    SELECT "id", "merchant_id", "amount_vnd", "received_amount_vnd", "currency",
           "reference_code", "status", "description", "qr_payload", "expires_at",
           "paid_at", "cancelled_at", "metadata", "created_at", "updated_at"
    FROM "payment_intents"
    WHERE "merchant_id" = ${merchantId} AND "reference_code" = ${referenceCode}
    FOR UPDATE
  `;
  return Array.isArray(rows) && rows.length > 0 ? mapLockedPaymentIntent(rows[0]) : null;
}

async function lockBankEventById(tx, { id, merchantId }) {
  const rows = await tx.$queryRaw`
    SELECT "id", "merchant_id", "provider", "provider_event_id", "transfer_type",
           "amount_vnd", "content", "gateway", "account_number", "reference_code",
           "raw_payload", "received_at", "matched_intent_id", "match_status",
           "matched_at", "matched_by_user_id", "match_note", "created_at"
    FROM "bank_events"
    WHERE "id" = ${id} AND "merchant_id" = ${merchantId}
    FOR UPDATE
  `;
  return Array.isArray(rows) && rows.length > 0 ? mapLockedBankEvent(rows[0]) : null;
}

// ==================== MERCHANT & API KEYS ====================

async function getMerchantForUser(userId) {
  try {
    const merchant = await prisma.merchant.findFirst({ where: { userId } });
    return merchant;
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function upsertMerchantForUser(userId, { name, bankBin, accountNumber, accountName }) {
  const cleanName = String(name || "").trim();
  const cleanBin = String(bankBin || "").trim();
  const cleanAccount = String(accountNumber || "").trim();
  const cleanAccountName = String(accountName || "").trim();

  if (!cleanName || cleanName.length > 120) throw httpError(400, "Tên cửa hàng không hợp lệ (1-120 ký tự).");
  if (!/^\d{6}$/.test(cleanBin)) throw httpError(400, "Mã BIN ngân hàng phải gồm 6 chữ số (theo chuẩn NAPAS).");
  if (!/^[A-Za-z0-9]{4,32}$/.test(cleanAccount)) throw httpError(400, "Số tài khoản ngân hàng không hợp lệ (4-32 ký tự chữ/số).");
  if (!cleanAccountName || cleanAccountName.length > 120) throw httpError(400, "Tên chủ tài khoản không hợp lệ.");

  const runUpsert = async (allowCreate) =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.merchant.findUnique({ where: { userId } });
      if (existing) {
        const updated = await tx.merchant.update({
          where: { id: existing.id },
          data: {
            name: cleanName,
            bankBin: cleanBin,
            accountNumber: cleanAccount,
            accountName: cleanAccountName
          }
        });
        await ensureMerchantLedgerAccounts(tx, updated.id);
        return { merchant: serializeMerchant(updated), webhookSecret: null, created: false };
      }
      if (!allowCreate) {
        throw httpError(409, "Concurrent merchant onboarding conflict");
      }

      const secretBundle = generateWebhookSecret();
      const created = await tx.merchant.create({
        data: {
          userId,
          name: cleanName,
          bankBin: cleanBin,
          accountNumber: cleanAccount,
          accountName: cleanAccountName,
          webhookSecretHash: secretBundle.secretHash,
          webhookSecretEncrypted: secretBundle.secretEncrypted // secret-scan: ignore (field name, value is AES-GCM ciphertext)
        }
      });
      await ensureMerchantLedgerAccounts(tx, created.id);
      return {
        merchant: serializeMerchant(created),
        webhookSecret: secretBundle.rawSecret,
        created: true
      };
    }, getPrismaTransactionOptions());

  try {
    try {
      return await runUpsert(true);
    } catch (err) {
      if (err && err.code === "P2002") {
        return await runUpsert(false);
      }
      throw err;
    }
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function rotateWebhookSecretForUser(userId) {
  try {
    const merchant = await prisma.merchant.findFirst({ where: { userId } });
    if (!merchant) throw httpError(404, "Chưa thiết lập cửa hàng.");
    const secretBundle = generateWebhookSecret();
    const updated = await prisma.merchant.update({
      where: { id: merchant.id },
      data: {
        webhookSecretHash: secretBundle.secretHash,
        webhookSecretEncrypted: secretBundle.secretEncrypted // secret-scan: ignore (field name, value is AES-GCM ciphertext)
      }
    });
    return {
      merchant: serializeMerchant(updated),
      webhookSecret: secretBundle.rawSecret
    };
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function createApiKeyForMerchant(merchantId, { name, scopes } = {}) {
  const cleanName = String(name || "Default API Key").trim();
  if (!cleanName || cleanName.length > 80) throw httpError(400, "API key name must be 1-80 characters");

  let normalizedScopes = DEFAULT_API_KEY_SCOPES;
  if (Array.isArray(scopes) && scopes.length > 0) {
    for (const s of scopes) {
      if (!VALID_API_KEY_SCOPES.includes(s)) {
        throw httpError(400, `Unsupported API key scope: ${s}`);
      }
    }
    normalizedScopes = [...new Set(scopes)];
  }

  const { rawKey, keyPrefix, keyHash } = generateApiKey();
  try {
    const created = await prisma.apiKey.create({
      data: {
        merchantId,
        name: cleanName,
        keyPrefix,
        keyHash,
        scopes: normalizedScopes
      }
    });
    return {
      apiKey: serializeApiKey(created),
      rawKey
    };
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function listApiKeysForMerchant(merchantId) {
  try {
    const rows = await prisma.apiKey.findMany({
      where: { merchantId },
      orderBy: { createdAt: "desc" }
    });
    return rows.map(serializeApiKey);
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function revokeApiKeyForMerchant(merchantId, keyId) {
  try {
    const existing = await prisma.apiKey.findFirst({
      where: { id: keyId, merchantId }
    });
    if (!existing) throw httpError(404, "API key not found");
    if (existing.revokedAt) return serializeApiKey(existing);
    const updated = await prisma.apiKey.update({
      where: { id: existing.id },
      data: { revokedAt: new Date() }
    });
    return serializeApiKey(updated);
  } catch (err) {
    throw wrapDbError(err);
  }
}

// ==================== PAYMENT INTENTS ====================

async function createPaymentIntent({ merchant, body, idempotencyKey, method = "POST", path = "/api/v1/payment-intents" }) {
  if (!merchant) throw httpError(404, "Merchant not configured");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw httpError(400, "Request body must be a JSON object");
  }

  const amountVnd = parsePositiveVndBigInt(body.amountVnd, "amountVnd");
  const description =
    body.description !== undefined && body.description !== null
      ? String(body.description).trim().slice(0, 200)
      : null;

  let expiresInSeconds = DEFAULT_INTENT_EXPIRY_SECONDS;
  if (body.expiresInSeconds !== undefined && body.expiresInSeconds !== null) {
    const parsedExp = Number(body.expiresInSeconds);
    if (!Number.isInteger(parsedExp) || parsedExp < MIN_INTENT_EXPIRY_SECONDS || parsedExp > MAX_INTENT_EXPIRY_SECONDS) {
      throw httpError(400, `expiresInSeconds must be an integer between ${MIN_INTENT_EXPIRY_SECONDS} and ${MAX_INTENT_EXPIRY_SECONDS}`);
    }
    expiresInSeconds = parsedExp;
  }

  let metadata = null;
  if (body.metadata !== undefined && body.metadata !== null) {
    if (typeof body.metadata !== "object" || Array.isArray(body.metadata)) {
      throw httpError(400, "metadata must be a JSON object");
    }
    metadata = body.metadata;
  }

  const canonicalPayload = {
    amountVnd: amountVnd.toString(),
    description,
    expiresInSeconds,
    metadata
  };
  const scopedKey = idempotencyKey ? `v1:pi:${merchant.id}:${idempotencyKey}` : null;
  const requestHash = scopedKey ? computeRequestHash(method, path, canonicalPayload) : null;

  try {
    const idemCheck = await lookupIdempotency({
      prisma,
      scopeUserId: merchant.userId,
      key: scopedKey,
      requestHash
    });
    if (idemCheck.hit) {
      return {
        replayed: true,
        statusCode: idemCheck.statusCode,
        body: idemCheck.responseBody
      };
    }
    const useDbIdempotency = idemCheck.useDb;

    const referenceCode = generateReferenceCode(10);
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    const qrPayload = buildVietQrPayload({
      bankBin: merchant.bankBin,
      accountNumber: merchant.accountNumber,
      amountVnd,
      purpose: referenceCode
    });
    const qrSvg = renderQrSvg(qrPayload);

    let serialized;
    try {
      serialized = await prisma.$transaction(async (tx) => {
        const created = await tx.paymentIntent.create({
          data: {
            merchantId: merchant.id,
            amountVnd,
            receivedAmountVnd: 0n,
            currency: "VND",
            referenceCode,
            status: "CREATED",
            description,
            qrPayload,
            expiresAt,
            metadata
          }
        });
        const responseObj = serializeIntent(created, { includeSvg: true, preRenderedSvg: qrSvg });
        await saveIdempotencyInTx({
          tx,
          scopeUserId: merchant.userId,
          key: scopedKey,
          method,
          path,
          requestHash,
          statusCode: 201,
          responseBody: responseObj,
          useDb: useDbIdempotency
        });
        return responseObj;
      }, getPrismaTransactionOptions());
    } catch (err) {
      if (useDbIdempotency && err && err.code === "P2002" && scopedKey) {
        const winner = await resolveIdempotencyRace({
          prisma,
          scopeUserId: merchant.userId,
          key: scopedKey,
          requestHash
        });
        if (winner) {
          return {
            replayed: true,
            statusCode: winner.statusCode,
            body: winner.responseBody
          };
        }
      }
      throw err;
    }

    if (scopedKey && !useDbIdempotency) {
      setMemoryIdempotency(merchant.userId, scopedKey, requestHash, 201, serializeJsonSafe(serialized));
    }

    return { replayed: false, statusCode: 201, body: serialized };
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function getPaymentIntent(merchantId, intentId) {
  try {
    const intent = await prisma.paymentIntent.findFirst({
      where: { id: intentId, merchantId }
    });
    if (!intent) throw httpError(404, "Payment intent not found");

    const events = await prisma.bankEvent.findMany({
      where: { matchedIntentId: intent.id, merchantId },
      orderBy: { receivedAt: "asc" }
    });

    return {
      ...serializeIntent(intent, { includeSvg: true }),
      bankEvents: events.map(serializeBankEvent)
    };
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function listPaymentIntents(merchantId, { cursor = null, limit = 20, status = null } = {}) {
  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
    throw httpError(400, "limit must be an integer between 1 and 100");
  }

  const allowedStatuses = ["CREATED", "UNDERPAID", "PAID", "OVERPAID", "EXPIRED", "CANCELLED"];
  if (status && !allowedStatuses.includes(status)) {
    throw httpError(400, `Invalid status filter: ${status}`);
  }

  try {
    const now = new Date();
    let statusWhere = {};
    if (status === "EXPIRED") {
      statusWhere = {
        OR: [{ status: "EXPIRED" }, { status: "CREATED", expiresAt: { lte: now } }]
      };
    } else if (status === "CREATED") {
      statusWhere = {
        status: "CREATED",
        expiresAt: { gt: now }
      };
    } else if (status) {
      statusWhere = { status };
    }

    const where = {
      merchantId,
      ...statusWhere
    };
    const rows = await prisma.paymentIntent.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: parsedLimit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
    });

    const hasMore = rows.length > parsedLimit;
    const items = hasMore ? rows.slice(0, parsedLimit) : rows;
    const nextCursor = hasMore && items.length > 0 ? items[items.length - 1].id : null;

    return {
      data: items.map((row) => serializeIntent(row, { includeSvg: false, now })),
      nextCursor,
      hasMore
    };
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function cancelPaymentIntent(merchantId, intentId) {
  try {
    return await prisma.$transaction(async (tx) => {
      const intent = await lockPaymentIntentById(tx, { id: intentId, merchantId });
      if (!intent) throw httpError(404, "Payment intent not found");

      if (intent.status === "CANCELLED") {
        return serializeIntent(intent, { includeSvg: false });
      }

      const now = new Date();
      if (intent.status === "CREATED" && intent.expiresAt && new Date(intent.expiresAt) <= now) {
        throw httpError(409, "Cannot cancel an expired payment intent");
      }

      if (intent.status !== "CREATED") {
        throw httpError(409, `Cannot cancel payment intent in status ${intent.status}`);
      }

      const result = await tx.paymentIntent.updateMany({
        where: {
          id: intent.id,
          merchantId,
          status: "CREATED",
          expiresAt: { gt: now }
        },
        data: {
          status: "CANCELLED",
          cancelledAt: now
        }
      });
      if (result.count !== 1) {
        throw httpError(409, "Cannot cancel payment intent (expired or already processed)");
      }

      return serializeIntent(
        {
          ...intent,
          status: "CANCELLED",
          cancelledAt: now,
          updatedAt: now
        },
        { includeSvg: false }
      );
    }, getPrismaTransactionOptions());
  } catch (err) {
    throw wrapDbError(err);
  }
}

// ==================== SEPAY WEBHOOK PROCESSING ====================

async function processSepayWebhook({
  merchantId,
  merchant: prefetchedMerchant = null,
  rawBody,
  headers,
  payload,
  skipAuth = false,
  nowMs = Date.now(),
  provider = "SEPAY"
}) {
  try {
    const merchant =
      prefetchedMerchant && prefetchedMerchant.id === merchantId
        ? prefetchedMerchant
        : await prisma.merchant.findUnique({ where: { id: merchantId } });
    if (!merchant) {
      throw httpError(404, "Merchant not found");
    }

    if (!skipAuth) {
      const authResult = verifySepayWebhookRequest({
        rawBody,
        headers,
        merchant,
        nowMs
      });
      if (!authResult.ok) {
        throw httpError(401, authResult.reason || "Unauthorized webhook");
      }
      if (authResult.reencryptedSecret) {
        const nextCiphertext = authResult.reencryptedSecret;
        try {
          await prisma.merchant.update({
            where: { id: merchant.id },
            data: { webhookSecretEncrypted: nextCiphertext } // secret-scan: ignore (AES-GCM ciphertext)
          });
        } catch {
          // Best-effort re-encryption persistence; never log secrets or block a verified webhook.
        }
      }
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw httpError(400, "Invalid webhook JSON payload");
    }

    const rawProviderEventId = payload.id;
    if (rawProviderEventId === undefined || rawProviderEventId === null || String(rawProviderEventId).trim() === "") {
      throw httpError(400, "Missing SePay transaction id");
    }
    const providerEventId = String(rawProviderEventId).trim();

    const transferType = String(payload.transferType || "in").trim().toLowerCase();
    const amountVnd = parsePositiveVndBigInt(payload.transferAmount, "transferAmount");
    const content = String(payload.content || payload.description || "").trim();
    const gateway = payload.gateway ? String(payload.gateway).trim() : null;
    const accountNumber = payload.accountNumber ? String(payload.accountNumber).trim() : null;
    const bankBin = payload.bankBin == null ? null : String(payload.bankBin).trim();
    if (!accountNumber || accountNumber !== merchant.accountNumber || (bankBin !== null && bankBin !== merchant.bankBin)) {
      throw httpError(400, "Tài khoản hoặc ngân hàng nhận tiền không khớp với cửa hàng.");
    }
    const bankRef = payload.referenceCode ? String(payload.referenceCode).trim() : null;
    const receivedAt = parseSepayDate(payload.transactionDate, new Date(nowMs));
    const extractedRef = extractReferenceCode(payload);

    // Prepare immutable ledger accounts and check for committed duplicates before opening the transaction.
    const [preExistingEvent, ledgerAccounts] = await Promise.all([
      prisma.bankEvent.findUnique({
        where: {
          merchantId_provider_providerEventId: {
            merchantId: merchant.id,
            provider,
            providerEventId
          }
        }
      }),
      transferType === "in" ? ensureMerchantLedgerAccounts(prisma, merchant.id) : Promise.resolve(null)
    ]);

    if (preExistingEvent) {
      return {
        success: true,
        duplicate: true,
        ignored: preExistingEvent.matchStatus === "IGNORED_OUTGOING",
        bankEventId: preExistingEvent.id,
        matchedIntentId: preExistingEvent.matchedIntentId || null,
        matchStatus: preExistingEvent.matchStatus
      };
    }

    // Outgoing transfers: single atomic audit insert (no ledger or intent mutation); P2002 handled below
    try {
      if (transferType !== "in") {
        const ignoredEvent = await prisma.bankEvent.create({
          data: {
            merchantId: merchant.id,
            provider,
            providerEventId,
            transferType,
            amountVnd,
            content,
            gateway,
            accountNumber,
            referenceCode: bankRef,
            rawPayload: payload,
            receivedAt,
            matchedIntentId: null,
            matchStatus: "IGNORED_OUTGOING",
            matchNote: "Outgoing transfer ignored"
          }
        });
        return {
          success: true,
          duplicate: false,
          ignored: true,
          bankEventId: ignoredEvent.id,
          matchedIntentId: null,
          matchStatus: "IGNORED_OUTGOING"
        };
      }

      // Everything money-moving happens in ONE DB transaction for atomicity, row locking & ledger boundary triggers.
      // Concurrent duplicate deliveries fail fast on UNIQUE(merchant_id, provider, provider_event_id) (P2002) and roll back.
      const outcome = await prisma.$transaction(async (tx) => {
        // 1. Lock PaymentIntent row via SELECT ... FOR UPDATE (fixed lock order: payment_intents first)
        let intent = null;
        if (extractedRef) {
          intent = await lockPaymentIntentByRef(tx, {
            merchantId: merchant.id,
            referenceCode: extractedRef
          });
        }

        // 2. Unknown reference -> unmatched queue + suspense ledger entry
        if (!intent) {
          const unmatchedEvent = await tx.bankEvent.create({
            data: {
              merchantId: merchant.id,
              provider,
              providerEventId,
              transferType: "in",
              amountVnd,
              content,
              gateway,
              accountNumber,
              referenceCode: bankRef,
              rawPayload: payload,
              receivedAt,
              matchedIntentId: null,
              matchStatus: "UNMATCHED",
              matchNote: extractedRef
                ? `Unknown reference code: ${extractedRef}`
                : "No VietQR reference code found in transfer content"
            }
          });

          // AML monitoring event for the receipt, committed with the ledger posting (outbox).

          await enqueueAmlReceipt(fromPrisma(tx), { bankEvent: unmatchedEvent, merchant });


          await postLedgerEntry(tx, {
            merchantId: merchant.id,
            entryType: "UNMATCHED_RECEIPT",
            referenceType: "BANK_EVENT",
            referenceId: unmatchedEvent.id,
            description: `Unmatched bank transfer ${providerEventId}`,
            metadata: { provider, providerEventId, extractedRef },
            merchantAccounts: ledgerAccounts,
            lines: [
              { accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.BANK_INFLOW].id, amountVnd: amountVnd },
              { accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.UNMATCHED_SUSPENSE].id, amountVnd: -amountVnd }
            ]
          });

          return {
            success: true,
            duplicate: false,
            ignored: false,
            bankEventId: unmatchedEvent.id,
            matchedIntentId: null,
            matchStatus: "UNMATCHED"
          };
        }

        // 3. Late payment after expiry or cancelled intent -> route to unmatched queue (LATE_UNMATCHED)
        // Note: Compare bank transaction time (`receivedAt`) against `intent.expiresAt` so slightly delayed
        // webhook delivery for a payment made before expiry still matches cleanly!
        const intentExpiresAt = intent.expiresAt ? new Date(intent.expiresAt) : null;
        const isExpiredByTime =
          intent.status === "CREATED" && intentExpiresAt !== null && receivedAt > intentExpiresAt;
        const isLateOrCancelled =
          intent.status === "CANCELLED" ||
          (intent.status === "EXPIRED" && (intentExpiresAt === null || receivedAt > intentExpiresAt)) ||
          isExpiredByTime;

        if (isLateOrCancelled) {
          const reasonNote =
            intent.status === "CANCELLED"
              ? `Late transfer for cancelled intent ${intent.referenceCode}`
              : `Late transfer after expiry for intent ${intent.referenceCode}`;

          const lateEvent = await tx.bankEvent.create({
            data: {
              merchantId: merchant.id,
              provider,
              providerEventId,
              transferType: "in",
              amountVnd,
              content,
              gateway,
              accountNumber,
              referenceCode: bankRef,
              rawPayload: payload,
              receivedAt,
              matchedIntentId: null,
              matchStatus: "LATE_UNMATCHED",
              matchNote: reasonNote
            }
          });

          // AML monitoring event for the receipt, committed with the ledger posting (outbox).

          await enqueueAmlReceipt(fromPrisma(tx), { bankEvent: lateEvent, merchant });


          await postLedgerEntry(tx, {
            merchantId: merchant.id,
            entryType: "UNMATCHED_RECEIPT",
            referenceType: "BANK_EVENT",
            referenceId: lateEvent.id,
            description: reasonNote,
            metadata: { provider, providerEventId, referenceCode: intent.referenceCode, expiredIntentId: intent.id },
            merchantAccounts: ledgerAccounts,
            lines: [
              { accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.BANK_INFLOW].id, amountVnd: amountVnd },
              { accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.UNMATCHED_SUSPENSE].id, amountVnd: -amountVnd }
            ]
          });

          return {
            success: true,
            duplicate: false,
            ignored: false,
            bankEventId: lateEvent.id,
            matchedIntentId: null,
            matchStatus: "LATE_UNMATCHED"
          };
        }

        // 4. Match active intent (handles exact, underpayment, overpayment, and out-of-order partials commutatively)
        const intentAmount = BigInt(intent.amountVnd);
        const prevReceived = BigInt(intent.receivedAmountVnd || 0n);
        const newReceived = prevReceived + amountVnd;
        const remainingDue = intentAmount > prevReceived ? intentAmount - prevReceived : 0n;
        const revenuePart = amountVnd < remainingDue ? amountVnd : remainingDue;
        const overpayPart = amountVnd - revenuePart;

        let newStatus;
        if (newReceived < intentAmount) {
          newStatus = "UNDERPAID";
        } else if (newReceived === intentAmount) {
          newStatus = "PAID";
        } else {
          newStatus = "OVERPAID";
        }

        const paidAt =
          newStatus === "PAID" || newStatus === "OVERPAID"
            ? intent.paidAt || receivedAt
            : intent.paidAt || null;

        // Insert bank_events first so concurrent duplicate webhooks hit UNIQUE P2002 immediately
        const matchedEvent = await tx.bankEvent.create({
          data: {
            merchantId: merchant.id,
            provider,
            providerEventId,
            transferType: "in",
            amountVnd,
            content,
            gateway,
            accountNumber,
            referenceCode: bankRef,
            rawPayload: payload,
            receivedAt,
            matchedIntentId: intent.id,
            matchStatus: "MATCHED",
            matchedAt: new Date(nowMs)
          }
        });

        const intentUpdate = await tx.paymentIntent.updateMany({
          where: {
            id: intent.id,
            merchantId: merchant.id,
            receivedAmountVnd: prevReceived,
            status: intent.status
          },
          data: {
            receivedAmountVnd: newReceived,
            status: newStatus,
            paidAt
          }
        });
        if (intentUpdate.count !== 1) {
          throw httpError(409, "Concurrent payment intent update conflict");
        }

        // Merchant webhook, committed with the status change (transactional outbox).
        if (newStatus !== intent.status) {
          await enqueueIntentWebhook(fromPrisma(tx), {
            merchantId: merchant.id, intent, status: newStatus, receivedAmountVnd: newReceived, paidAt,
            webhookUrl: merchant.outboundWebhookUrl ?? null
          });
        }

        const ledgerLines = [
          { accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.BANK_INFLOW].id, amountVnd: amountVnd }
        ];
        if (revenuePart > 0n) {
          ledgerLines.push({
            accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.SALES_REVENUE].id,
            amountVnd: -revenuePart
          });
        }
        if (overpayPart > 0n) {
          ledgerLines.push({
            accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.OVERPAYMENT_LIABILITY].id,
            amountVnd: -overpayPart
          });
        }

        // AML monitoring event for the receipt, committed with the ledger posting (outbox).

        await enqueueAmlReceipt(fromPrisma(tx), { bankEvent: matchedEvent, merchant });


        await postLedgerEntry(tx, {
          merchantId: merchant.id,
          entryType: "PAYMENT_RECEIVED",
          referenceType: "BANK_EVENT",
          referenceId: matchedEvent.id,
          description: `VietQR payment for ${intent.referenceCode} (${newStatus})`,
          metadata: {
            provider,
            providerEventId,
            paymentIntentId: intent.id,
            referenceCode: intent.referenceCode,
            intentStatus: newStatus
          },
          merchantAccounts: ledgerAccounts,
          lines: ledgerLines
        });

        return {
          success: true,
          duplicate: false,
          ignored: false,
          bankEventId: matchedEvent.id,
          matchedIntentId: intent.id,
          intentStatus: newStatus,
          matchStatus: "MATCHED"
        };
      }, getPrismaTransactionOptions());

      return outcome;
    } catch (err) {
      // Handle concurrent duplicate webhook race on UNIQUE(merchant_id, provider, provider_event_id)
      if (err && err.code === "P2002") {
        const existingEvent = await prisma.bankEvent.findUnique({
          where: {
            merchantId_provider_providerEventId: {
              merchantId: merchant.id,
              provider,
              providerEventId
            }
          }
        });
        if (existingEvent) {
          return {
            success: true,
            duplicate: true,
            ignored: existingEvent.matchStatus === "IGNORED_OUTGOING",
            bankEventId: existingEvent.id,
            matchedIntentId: existingEvent.matchedIntentId || null,
            matchStatus: existingEvent.matchStatus
          };
        }
      }
      throw err;
    }
  } catch (err) {
    throw wrapDbError(err);
  }
}

// ==================== RECONCILIATION & MANUAL MATCH ====================

async function getReconciliation(merchantId, { date } = {}) {
  const { date: dateStr, startUtc, endUtc } = getVietnamDayWindow(date);

  try {
    const [dayIntents, dayEvents, unmatchedEvents, ledgerAccounts, allLines] =
      await Promise.all([
        prisma.paymentIntent.findMany({
          where: {
            merchantId,
            createdAt: { gte: startUtc, lt: endUtc }
          },
          orderBy: { createdAt: "desc" }
        }),
        prisma.bankEvent.findMany({
          where: {
            merchantId,
            receivedAt: { gte: startUtc, lt: endUtc }
          },
          orderBy: { receivedAt: "desc" }
        }),
        prisma.bankEvent.findMany({
          where: {
            merchantId,
            matchedIntentId: null,
            matchStatus: { in: ["UNMATCHED", "LATE_UNMATCHED"] }
          },
          orderBy: { receivedAt: "desc" }
        }),
        prisma.ledgerAccount.findMany({
          where: { merchantId }
        }),
        prisma.ledgerLine.findMany({
          where: { account: { merchantId } }
        })
      ]);

    // Align daily ledger lines to the same timestamp axis as bankEvents:
    // - BANK_EVENT entries are grouped by their linked BankEvent.receivedAt (UTC+7 day)
    // - Non-BANK_EVENT entries (e.g. MANUAL_MATCH_RECLASS) are grouped by entry.createdAt
    const dayEventIds = dayEvents.map((e) => e.id);
    const dayEntries = await prisma.ledgerEntry.findMany({
      where: {
        merchantId,
        OR: [
          ...(dayEventIds.length > 0
            ? [{ referenceType: "BANK_EVENT", referenceId: { in: dayEventIds } }]
            : []),
          {
            NOT: { referenceType: "BANK_EVENT" },
            createdAt: { gte: startUtc, lt: endUtc }
          }
        ]
      }
    });
    const dayEntryIdSet = new Set(dayEntries.map((e) => e.id));
    const dayLines = allLines.filter((l) => dayEntryIdSet.has(l.entryId));

    const intentsByStatus = {
      CREATED: 0,
      UNDERPAID: 0,
      PAID: 0,
      OVERPAID: 0,
      EXPIRED: 0,
      CANCELLED: 0
    };
    let expectedVnd = 0n;
    let receivedOnIntentsVnd = 0n;
    const now = new Date();

    for (const intent of dayIntents) {
      const effectiveStatus =
        intent.status === "CREATED" && intent.expiresAt && new Date(intent.expiresAt) <= now
          ? "EXPIRED"
          : intent.status;
      intentsByStatus[effectiveStatus] = (intentsByStatus[effectiveStatus] || 0) + 1;
      expectedVnd += BigInt(intent.amountVnd);
      receivedOnIntentsVnd += BigInt(intent.receivedAmountVnd || 0n);
    }

    let incomingEventCount = 0;
    let incomingBankVnd = 0n;
    let outgoingIgnoredCount = 0;
    let matchedEventCount = 0;
    let dayUnmatchedCount = 0;

    for (const ev of dayEvents) {
      if (ev.matchStatus === "IGNORED_OUTGOING" || ev.transferType !== "in") {
        outgoingIgnoredCount++;
        continue;
      }
      incomingEventCount++;
      incomingBankVnd += BigInt(ev.amountVnd);
      if (ev.matchedIntentId) {
        matchedEventCount++;
      } else {
        dayUnmatchedCount++;
      }
    }

    const cumulativeLedger = summarizeLedgerBalances(ledgerAccounts, allLines);
    const dailyLedger = summarizeLedgerBalances(ledgerAccounts, dayLines);

    const formatLedgerAccounts = (summary) => {
      const out = {};
      for (const [code, item] of Object.entries(summary.accounts)) {
        out[code] = {
          name: item.name,
          type: item.type,
          signedBalanceVnd: bigIntToSafeNumber(item.signedBalanceVnd),
          // Normal-sign display value: assets positive, liabilities/revenue positive when credited
          displayBalanceVnd: bigIntToSafeNumber(
            item.type === "ASSET" || item.type === "EXPENSE"
              ? item.signedBalanceVnd
              : -item.signedBalanceVnd
          )
        };
      }
      return out;
    };

    const dailyBankInflowLedger =
      dailyLedger.accounts[LEDGER_ACCOUNT_CODES.BANK_INFLOW]?.signedBalanceVnd || 0n;

    return {
      date: dateStr,
      timezone: "Asia/Ho_Chi_Minh",
      window: {
        startUtc: startUtc.toISOString(),
        endUtc: endUtc.toISOString()
      },
      intents: {
        totalCount: dayIntents.length,
        byStatus: intentsByStatus,
        expectedVnd: bigIntToSafeNumber(expectedVnd),
        receivedVnd: bigIntToSafeNumber(receivedOnIntentsVnd)
      },
      bankEvents: {
        incomingCount: incomingEventCount,
        incomingVnd: bigIntToSafeNumber(incomingBankVnd),
        matchedCount: matchedEventCount,
        unmatchedCount: dayUnmatchedCount,
        outgoingIgnoredCount
      },
      ledger: {
        daily: {
          accounts: formatLedgerAccounts(dailyLedger),
          trialBalanceVnd: bigIntToSafeNumber(dailyLedger.trialBalanceVnd),
          balanced: dailyLedger.balanced
        },
        cumulative: {
          accounts: formatLedgerAccounts(cumulativeLedger),
          trialBalanceVnd: bigIntToSafeNumber(cumulativeLedger.trialBalanceVnd),
          balanced: cumulativeLedger.balanced
        }
      },
      checks: {
        ledgerBalanced: cumulativeLedger.balanced && dailyLedger.balanced,
        bankMatchesLedgerDaily: incomingBankVnd === dailyBankInflowLedger,
        openUnmatchedCount: unmatchedEvents.length
      },
      unmatchedEvents: unmatchedEvents.map(serializeBankEvent)
    };
  } catch (err) {
    throw wrapDbError(err);
  }
}

async function manualMatchUnmatchedEvent({
  merchantId,
  bankEventId,
  paymentIntentId,
  actorId,
  reason
}) {
  const cleanReason = String(reason || "").trim();
  if (!cleanReason || cleanReason.length > 300) {
    throw httpError(400, "reason is required (1-300 characters) for audited manual match");
  }
  if (!paymentIntentId) {
    throw httpError(400, "paymentIntentId is required");
  }

  try {
    const ledgerAccounts = await ensureMerchantLedgerAccounts(prisma, merchantId);

    return await prisma.$transaction(async (tx) => {
      // Fixed lock order across the entire service: payment_intents FIRST, then bank_events
      const intent = await lockPaymentIntentById(tx, { id: paymentIntentId, merchantId });
      if (!intent) throw httpError(404, "Payment intent not found");

      const bankEvent = await lockBankEventById(tx, { id: bankEventId, merchantId });
      if (!bankEvent) throw httpError(404, "Bank event not found");

      if (
        bankEvent.matchedIntentId ||
        (bankEvent.matchStatus !== "UNMATCHED" && bankEvent.matchStatus !== "LATE_UNMATCHED")
      ) {
        throw httpError(409, `Bank event is not in an unmatched state (${bankEvent.matchStatus})`);
      }

      if (intent.status === "CANCELLED") {
        throw httpError(409, "Cannot match bank event to a CANCELLED payment intent");
      }

      const amountVnd = BigInt(bankEvent.amountVnd);
      const intentAmount = BigInt(intent.amountVnd);
      const prevReceived = BigInt(intent.receivedAmountVnd || 0n);
      const newReceived = prevReceived + amountVnd;
      const remainingDue = intentAmount > prevReceived ? intentAmount - prevReceived : 0n;
      const revenuePart = amountVnd < remainingDue ? amountVnd : remainingDue;
      const overpayPart = amountVnd - revenuePart;

      let newStatus;
      if (newReceived < intentAmount) {
        newStatus = "UNDERPAID";
      } else if (newReceived === intentAmount) {
        newStatus = "PAID";
      } else {
        newStatus = "OVERPAID";
      }

      const now = new Date();
      const nextPaidAt =
        newStatus === "PAID" || newStatus === "OVERPAID"
          ? intent.paidAt || bankEvent.receivedAt || now
          : intent.paidAt || null;

      // Conditional atomic claim on bank_events + count === 1
      const claimedEvent = await tx.bankEvent.updateMany({
        where: {
          id: bankEvent.id,
          merchantId,
          matchedIntentId: null,
          matchStatus: { in: ["UNMATCHED", "LATE_UNMATCHED"] }
        },
        data: {
          matchedIntentId: intent.id,
          matchStatus: "MANUALLY_MATCHED",
          matchedAt: now,
          matchedByUserId: actorId || null,
          matchNote: cleanReason
        }
      });
      if (claimedEvent.count !== 1) {
        throw httpError(409, "Bank event is no longer in an unmatched state");
      }

      // Conditional atomic update on payment_intents + count === 1
      const updatedIntentRes = await tx.paymentIntent.updateMany({
        where: {
          id: intent.id,
          merchantId,
          receivedAmountVnd: prevReceived,
          status: intent.status
        },
        data: {
          receivedAmountVnd: newReceived,
          status: newStatus,
          paidAt: nextPaidAt
        }
      });
      if (updatedIntentRes.count !== 1) {
        throw httpError(409, "Concurrent payment intent update conflict");
      }

      if (newStatus !== intent.status) {
        await enqueueIntentWebhook(fromPrisma(tx), {
          merchantId, intent, status: newStatus, receivedAmountVnd: newReceived, paidAt: nextPaidAt
        });
      }

      const updatedIntent = {
        ...intent,
        receivedAmountVnd: newReceived,
        status: newStatus,
        paidAt: nextPaidAt,
        updatedAt: now
      };
      const updatedEvent = {
        ...bankEvent,
        matchedIntentId: intent.id,
        matchStatus: "MANUALLY_MATCHED",
        matchedAt: now,
        matchedByUserId: actorId || null,
        matchNote: cleanReason
      };

      const ledgerLines = [
        { accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.UNMATCHED_SUSPENSE].id, amountVnd: amountVnd }
      ];
      if (revenuePart > 0n) {
        ledgerLines.push({
          accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.SALES_REVENUE].id,
          amountVnd: -revenuePart
        });
      }
      if (overpayPart > 0n) {
        ledgerLines.push({
          accountId: ledgerAccounts[LEDGER_ACCOUNT_CODES.OVERPAYMENT_LIABILITY].id,
          amountVnd: -overpayPart
        });
      }

      const ledgerResult = await postLedgerEntry(tx, {
        merchantId,
        entryType: "MANUAL_MATCH_RECLASS",
        referenceType: "MANUAL_MATCH",
        referenceId: bankEvent.id,
        description: `Manual match by ${actorId || "api"}: ${cleanReason}`,
        metadata: {
          actorId: actorId || null,
          reason: cleanReason,
          bankEventId: bankEvent.id,
          paymentIntentId: intent.id,
          referenceCode: intent.referenceCode
        },
        merchantAccounts: ledgerAccounts,
        lines: ledgerLines
      });

      return {
        bankEvent: serializeBankEvent(updatedEvent),
        paymentIntent: serializeIntent(updatedIntent, { includeSvg: false }),
        ledgerEntryId: ledgerResult.entry.id
      };
    }, getPrismaTransactionOptions());
  } catch (err) {
    throw wrapDbError(err);
  }
}

module.exports = {
  VALID_API_KEY_SCOPES,
  DEFAULT_API_KEY_SCOPES,
  DEMO_MERCHANT_USER_EMAIL,
  DEMO_MERCHANT_USER_NAME,
  DEMO_MERCHANT_PROFILE,
  _resetDemoMerchantUserCache,
  resolveDemoMerchantUserId,
  ensureDemoMerchant,
  isPaymentsTableMissing,
  parsePositiveVndBigInt,
  parseSepayDate,
  extractReferenceCode,
  getVietnamDayWindow,
  serializeMerchant,
  serializeApiKey,
  serializeIntent,
  serializeBankEvent,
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
};
