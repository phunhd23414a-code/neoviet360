const crypto = require("crypto");
const { getJwtSecret } = require("../config/jwt");

const REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 unambiguous uppercase chars

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length === 0 || b.length === 0) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getEncryptionKeyBuffer() {
  const raw =
    (process.env.PAYMENTS_SECRET_ENCRYPTION_KEY && process.env.PAYMENTS_SECRET_ENCRYPTION_KEY.trim()) ||
    getJwtSecret();
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

function encryptSecret(plaintext) {
  const key = getEncryptionKeyBuffer();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptSecret(encoded) {
  if (typeof encoded !== "string" || !encoded.startsWith("v1:")) {
    throw new Error("Invalid encrypted secret format");
  }
  const parts = encoded.split(":");
  if (parts.length !== 4) {
    throw new Error("Malformed encrypted secret");
  }
  const [, ivHex, tagHex, dataHex] = parts;
  const key = getEncryptionKeyBuffer();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}

function generateApiKey() {
  const randomHex = crypto.randomBytes(24).toString("hex");
  const rawKey = `nv_live_${randomHex}`;
  const keyPrefix = rawKey.slice(0, 16);
  const keyHash = sha256Hex(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

function generateWebhookSecret() {
  const rawSecret = `whsec_${crypto.randomBytes(24).toString("hex")}`;
  return {
    rawSecret,
    secretHash: sha256Hex(rawSecret),
    secretEncrypted: encryptSecret(rawSecret)
  };
}

function generateReferenceCode(length = 10) {
  const bytes = crypto.randomBytes(length);
  let suffix = "";
  for (let i = 0; i < length; i++) {
    suffix += REF_ALPHABET[bytes[i] & 31];
  }
  return `NV${suffix}`;
}

function computeSepaySignature(timestamp, rawBody, secret) {
  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || "");
  const hmac = crypto.createHmac("sha256", String(secret));
  hmac.update(`${timestamp}.${bodyStr}`, "utf8");
  return `sha256=${hmac.digest("hex")}`;
}

/**
 * Verify an incoming SePay webhook request per official SePay documentation:
 *  - Mode 1 (HMAC-SHA256): X-SePay-Signature: sha256=<hex> + X-SePay-Timestamp: <unix_sec>
 *    computed over `${timestamp}.${rawBody}` with constant-time comparison and timestamp tolerance.
 *  - Mode 2 (API Key): Authorization: Apikey <secret>
 *    compared via SHA-256 digest and constant-time comparison.
 */
function verifySepayWebhookRequest({
  rawBody,
  headers = {},
  merchant,
  nowMs = Date.now(),
  toleranceSeconds = Number(process.env.SEPAY_WEBHOOK_TOLERANCE_SECONDS || 300)
}) {
  if (!merchant) {
    return { ok: false, reason: "Merchant not found" };
  }

  // Normalize headers to lowercase lookup
  const normHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    normHeaders[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  }

  const sigHeader = normHeaders["x-sepay-signature"];
  const tsHeader = normHeaders["x-sepay-timestamp"];
  const authHeader = normHeaders["authorization"];

  // 1. HMAC-SHA256 verification (preferred when X-SePay-Signature header is present)
  if (sigHeader !== undefined && String(sigHeader).trim() !== "") {
    if (!merchant.webhookSecretEncrypted) {
      return { ok: false, reason: "Merchant HMAC secret is not configured" };
    }
    if (tsHeader === undefined || String(tsHeader).trim() === "") {
      return { ok: false, reason: "Missing X-SePay-Timestamp header" };
    }
    const tsNum = Number(String(tsHeader).trim());
    if (!Number.isFinite(tsNum) || !Number.isInteger(tsNum) || tsNum <= 0) {
      return { ok: false, reason: "Invalid X-SePay-Timestamp header" };
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (Math.abs(nowSec - tsNum) > toleranceSeconds) {
      return { ok: false, reason: "Webhook timestamp outside allowed tolerance" };
    }

    let secret;
    try {
      secret = decryptSecret(merchant.webhookSecretEncrypted);
    } catch {
      return { ok: false, reason: "Unable to decrypt merchant webhook secret" };
    }

    const expected = computeSepaySignature(tsNum, rawBody, secret);
    const provided = String(sigHeader).trim().toLowerCase();
    if (!timingSafeEqualStr(expected.toLowerCase(), provided)) {
      return { ok: false, reason: "Invalid webhook HMAC signature" };
    }
    return { ok: true, method: "HMAC" };
  }

  // 2. Authorization: Apikey <secret> verification
  if (typeof authHeader === "string" && /^apikey\s+/i.test(authHeader.trim())) {
    const providedKey = authHeader.trim().replace(/^apikey\s+/i, "").trim();
    if (!providedKey) {
      return { ok: false, reason: "Empty Apikey credential" };
    }
    if (merchant.webhookSecretHash) {
      const providedHash = sha256Hex(providedKey);
      if (timingSafeEqualStr(merchant.webhookSecretHash, providedHash)) {
        return { ok: true, method: "APIKEY" };
      }
      return { ok: false, reason: "Invalid Apikey credential" };
    }
    if (merchant.webhookSecretEncrypted) {
      try {
        const secret = decryptSecret(merchant.webhookSecretEncrypted);
        if (timingSafeEqualStr(secret, providedKey)) {
          return { ok: true, method: "APIKEY" };
        }
      } catch {
        return { ok: false, reason: "Unable to decrypt merchant webhook secret" };
      }
    }
    return { ok: false, reason: "Invalid Apikey credential" };
  }

  return { ok: false, reason: "Missing webhook authentication header" };
}

module.exports = {
  sha256Hex,
  timingSafeEqualStr,
  encryptSecret,
  decryptSecret,
  generateApiKey,
  generateWebhookSecret,
  generateReferenceCode,
  computeSepaySignature,
  verifySepayWebhookRequest
};
