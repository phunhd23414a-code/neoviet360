"use strict";

const crypto = require("crypto");

class NeoVietPaymentsError extends Error {
  constructor(message, { status = 0, code = null, body = null } = {}) {
    super(message);
    this.name = "NeoVietPaymentsError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verify an incoming SePay webhook payload (supports HMAC-SHA256 + timestamp tolerance and Authorization: Apikey).
 *
 * @param {object} options
 * @param {Buffer|string} options.rawBody Raw request body bytes (exact payload before JSON parsing)
 * @param {Record<string, string|string[]|undefined>} options.headers HTTP request headers
 * @param {string} options.secret Merchant webhook secret
 * @param {number} [options.toleranceSeconds=300] Max timestamp drift in seconds for HMAC mode
 * @param {number} [options.nowMs=Date.now()] Current time in ms (overrideable for testing)
 * @returns {{ ok: boolean, method?: 'HMAC'|'APIKEY', reason?: string }}
 */
function verifyWebhook({
  rawBody,
  headers = {},
  secret,
  toleranceSeconds = 300,
  nowMs = Date.now()
} = {}) {
  if (!secret || typeof secret !== "string") {
    return { ok: false, reason: "Missing webhook secret" };
  }

  const norm = {};
  for (const [k, v] of Object.entries(headers || {})) {
    norm[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  }

  const sigHeader = norm["x-sepay-signature"];
  const tsHeader = norm["x-sepay-timestamp"];
  const authHeader = norm["authorization"];

  if (sigHeader !== undefined && String(sigHeader).trim() !== "") {
    if (tsHeader === undefined || String(tsHeader).trim() === "") {
      return { ok: false, reason: "Missing X-SePay-Timestamp header" };
    }
    const ts = Number(String(tsHeader).trim());
    if (!Number.isFinite(ts) || !Number.isInteger(ts) || ts <= 0) {
      return { ok: false, reason: "Invalid X-SePay-Timestamp header" };
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (Math.abs(nowSec - ts) > toleranceSeconds) {
      return { ok: false, reason: "Webhook timestamp outside allowed tolerance" };
    }

    const bodyStr = Buffer.isBuffer(rawBody)
      ? rawBody.toString("utf8")
      : rawBody instanceof Uint8Array
        ? Buffer.from(rawBody).toString("utf8")
        : String(rawBody || "");
    const expected = `sha256=${crypto.createHmac("sha256", secret).update(`${ts}.${bodyStr}`, "utf8").digest("hex")}`;
    const provided = String(sigHeader).trim().toLowerCase();
    if (!timingSafeEqualStr(expected.toLowerCase(), provided)) {
      return { ok: false, reason: "Invalid HMAC signature" };
    }
    return { ok: true, method: "HMAC" };
  }

  if (typeof authHeader === "string" && /^apikey\s+/i.test(authHeader.trim())) {
    const token = authHeader.trim().replace(/^apikey\s+/i, "").trim();
    if (timingSafeEqualStr(secret, token)) {
      return { ok: true, method: "APIKEY" };
    }
    return { ok: false, reason: "Invalid Apikey credential" };
  }

  return { ok: false, reason: "Missing webhook authentication header" };
}

class NeoVietPayments {
  /**
   * @param {object} config
   * @param {string} config.apiKey Merchant API key (nv_live_...)
   * @param {string} [config.baseUrl='https://neoviet360.vercel.app'] NeoViet360 backend base URL
   * @param {typeof fetch} [config.fetch] Custom fetch implementation (defaults to globalThis.fetch)
   */
  constructor({ apiKey, baseUrl = "https://neoviet360.vercel.app", fetch: fetchImpl } = {}) {
    if (!apiKey || typeof apiKey !== "string" || !apiKey.startsWith("nv_")) {
      throw new Error("NeoVietPayments requires a valid apiKey starting with 'nv_'");
    }
    this.apiKey = apiKey;
    this.baseUrl = String(baseUrl).replace(/\/+$/, "");
    this._fetch = fetchImpl || globalThis.fetch;
    if (typeof this._fetch !== "function") {
      throw new Error("Global fetch is unavailable; pass a custom fetch implementation");
    }
  }

  async _request(method, path, { body, headers = {} } = {}) {
    const url = `${this.baseUrl}${path}`;
    const reqHeaders = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
      ...headers
    };
    const init = { method, headers: reqHeaders };
    if (body !== undefined && method !== "GET" && method !== "HEAD") {
      reqHeaders["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    const res = await this._fetch(url, init);
    const text = await res.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text };
      }
    }

    if (!res.ok) {
      throw new NeoVietPaymentsError(
        (parsed && parsed.message) || `Request failed with HTTP ${res.status}`,
        {
          status: res.status,
          code: (parsed && parsed.code) || null,
          body: parsed
        }
      );
    }
    return parsed;
  }

  /**
   * Create a VietQR payment intent (integer VND only).
   */
  async createPaymentIntent({
    amountVnd,
    description,
    expiresInSeconds,
    metadata,
    idempotencyKey
  }) {
    if (!Number.isSafeInteger(amountVnd) || amountVnd <= 0) {
      throw new TypeError("amountVnd must be a positive integer");
    }
    const key = idempotencyKey || crypto.randomUUID();
    const payload = { amountVnd };
    if (description !== undefined) payload.description = description;
    if (expiresInSeconds !== undefined) payload.expiresInSeconds = expiresInSeconds;
    if (metadata !== undefined) payload.metadata = metadata;

    return this._request("POST", "/api/v1/payment-intents", {
      body: payload,
      headers: { "Idempotency-Key": key }
    });
  }

  /**
   * Fetch a payment intent by ID (includes qrPayload, qrSvg, and matched bankEvents).
   */
  async getPaymentIntent(id) {
    if (!id) throw new TypeError("id is required");
    return this._request("GET", `/api/v1/payment-intents/${encodeURIComponent(id)}`);
  }

  /**
   * List payment intents with cursor pagination.
   */
  async listPaymentIntents({ cursor, limit, status } = {}) {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", String(cursor));
    if (limit !== undefined) params.set("limit", String(limit));
    if (status) params.set("status", String(status));
    const qs = params.toString();
    return this._request("GET", `/api/v1/payment-intents${qs ? `?${qs}` : ""}`);
  }

  /**
   * Cancel a CREATED payment intent.
   */
  async cancelPaymentIntent(id) {
    if (!id) throw new TypeError("id is required");
    return this._request("POST", `/api/v1/payment-intents/${encodeURIComponent(id)}/cancel`, {
      body: {}
    });
  }

  /**
   * Fetch daily reconciliation report (intents vs bank events vs double-entry ledger).
   */
  async getReconciliation({ date } = {}) {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return this._request("GET", `/api/v1/reconciliation${qs}`);
  }

  /**
   * Manually match an unmatched bank event to a payment intent (audited).
   */
  async matchUnmatchedEvent(bankEventId, { paymentIntentId, reason }) {
    if (!bankEventId) throw new TypeError("bankEventId is required");
    return this._request(
      "POST",
      `/api/v1/reconciliation/unmatched/${encodeURIComponent(bankEventId)}/match`,
      { body: { paymentIntentId, reason } }
    );
  }
}

module.exports = {
  NeoVietPayments,
  NeoVietPaymentsError,
  verifyWebhook
};
