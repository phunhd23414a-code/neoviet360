"use strict";
// HTTP client for the ISO 8583 card-network simulator (iso8583-sim/internal/gateway).
//
// PAN handling: the PAN is only ever a function argument here. It is placed in the
// JSON body sent to the simulator and nowhere else: it is never logged (logs carry
// first6 + last4 via maskPan), never returned to callers and never thrown in errors.
// Simulator responses are reduced to {mti, response_code, approved, auth_code};
// request_hex/response_hex/fields are dropped.

const crypto = require("crypto");

const DEFAULTS = Object.freeze({
  timeoutMs: 5000,
  reversalAttempts: 3,
  reversalBackoffMs: 250,
  authRetriesOn91: 1,
  terminalId: "NV000001",
  merchantId: "NEOVIET360"
});

const RRN_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function maskPan(pan) {
  const s = String(pan || "");
  if (!/^[0-9]{12,19}$/.test(s)) return "****";
  return `${s.slice(0, 6)}${"*".repeat(s.length - 10)}${s.slice(-4)}`;
}

function generateStan() {
  return String(crypto.randomInt(1, 1_000_000)).padStart(6, "0");
}

// 12 characters of [0-9A-Z] (field 37 is an12): ~62 bits of randomness. Uniqueness is
// enforced by the UNIQUE(rrn) constraint; callers regenerate on collision.
function generateRrn() {
  const bytes = crypto.randomBytes(12);
  let out = "";
  for (let i = 0; i < 12; i++) out += RRN_ALPHABET[bytes[i] % RRN_ALPHABET.length];
  return out;
}

function parsePositiveInt(raw, fallback, { allowZero = false } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || (!allowZero && n === 0)) return fallback;
  return n;
}

const defaultLogger = {
  info: (msg, meta) => console.log(`[card-network] ${msg}`, JSON.stringify(meta || {})),
  warn: (msg, meta) => console.warn(`[card-network] ${msg}`, JSON.stringify(meta || {}))
};

/**
 * Resolve the simulator configuration from env. The feature is OFF (enabled=false)
 * when ISO8583_SIM_URL is unset, unparsable, or not https in production.
 */
function resolveIssuerConfig(env = process.env) {
  const raw = String(env.ISO8583_SIM_URL || "").trim();
  if (!raw) return { enabled: false, reason: "ISO8583_SIM_URL is not set" };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { enabled: false, reason: "ISO8583_SIM_URL is not a valid URL" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { enabled: false, reason: "ISO8583_SIM_URL must be http(s)" };
  }
  if (env.NODE_ENV === "production" && url.protocol !== "https:") {
    return { enabled: false, reason: "ISO8583_SIM_URL must use https in production" };
  }
  if (url.username || url.password) {
    return { enabled: false, reason: "ISO8583_SIM_URL must not embed credentials" };
  }
  return {
    enabled: true,
    baseUrl: url.toString().replace(/\/+$/, ""),
    timeoutMs: parsePositiveInt(env.ISO8583_TIMEOUT_MS, DEFAULTS.timeoutMs),
    reversalAttempts: parsePositiveInt(env.ISO8583_REVERSAL_ATTEMPTS, DEFAULTS.reversalAttempts),
    reversalBackoffMs: parsePositiveInt(env.ISO8583_REVERSAL_BACKOFF_MS, DEFAULTS.reversalBackoffMs, { allowZero: true }),
    authRetriesOn91: parsePositiveInt(env.ISO8583_AUTH_RETRIES_ON_91, DEFAULTS.authRetriesOn91, { allowZero: true }),
    terminalId: String(env.ISO8583_TERMINAL_ID || DEFAULTS.terminalId).slice(0, 8),
    merchantId: String(env.ISO8583_MERCHANT_ID || DEFAULTS.merchantId).slice(0, 15)
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} [opts]
 * @param {object} [opts.config]   result of resolveIssuerConfig (default: from process.env)
 * @param {Function} [opts.fetchImpl] fetch-compatible function (default: global fetch)
 * @param {object} [opts.logger]   {info, warn}
 * @param {Function} [opts.sleepImpl]
 */
function createIssuerClient({ config, fetchImpl, logger, sleepImpl } = {}) {
  const cfg = config || resolveIssuerConfig();
  const log = logger || defaultLogger;
  const doFetch = fetchImpl || globalThis.fetch;
  const wait = sleepImpl || sleep;

  if (!cfg.enabled) {
    return { enabled: false, reason: cfg.reason };
  }

  function body({ pan, amountMinor, stan, rrn, expiry }) {
    const out = {
      pan,
      amount_minor: Number(amountMinor),
      currency: "704",
      stan,
      rrn,
      terminal_id: cfg.terminalId,
      merchant_id: cfg.merchantId
    };
    if (expiry) out.expiry = expiry;
    return out;
  }

  // One HTTP exchange. Never throws; classifies the outcome:
  //   RESPONSE  - simulator answered an ISO response (any response code)
  //   REJECTED  - simulator refused the input (4xx): the issuer never saw it
  //   TIMEOUT / NETWORK_ERROR / SERVER_ERROR - unknown outcome
  async function exchange(path, payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    try {
      const res = await doFetch(`${cfg.baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (res.status >= 500) return { outcome: "SERVER_ERROR", httpStatus: res.status };
      if (res.status !== 200) return { outcome: "REJECTED", httpStatus: res.status };
      const rc = json && typeof json.response_code === "string" ? json.response_code : null;
      if (!rc || !/^[0-9A-Z]{2}$/.test(rc)) return { outcome: "SERVER_ERROR", httpStatus: res.status };
      const authCode = typeof json.auth_code === "string" && /^[A-Za-z0-9 ]{1,6}$/.test(json.auth_code)
        ? json.auth_code.trim()
        : null;
      return {
        outcome: "RESPONSE",
        mti: typeof json.mti === "string" ? json.mti : null,
        responseCode: rc,
        approved: rc === "00",
        authCode
      };
    } catch (err) {
      if (controller.signal.aborted || (err && (err.name === "AbortError" || err.name === "TimeoutError"))) {
        return { outcome: "TIMEOUT" };
      }
      return { outcome: "NETWORK_ERROR", errorCode: (err && (err.cause?.code || err.code)) || "FETCH_FAILED" };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Send an 0100 authorization. Code 91 (issuer unavailable) is retried with the
   * SAME body (same RRN/STAN; the issuer is idempotent per RRN).
   */
  async function authorize({ pan, amountMinor, stan, rrn, expiry }) {
    const payload = body({ pan, amountMinor, stan, rrn, expiry });
    let result;
    for (let attempt = 0; attempt <= cfg.authRetriesOn91; attempt++) {
      result = await exchange("/authorize", payload);
      log.info("authorize", {
        pan: maskPan(pan),
        rrn,
        stan,
        amount_minor: Number(amountMinor),
        attempt: attempt + 1,
        outcome: result.outcome,
        rc: result.responseCode || null,
        http_status: result.httpStatus || null
      });
      if (!(result.outcome === "RESPONSE" && result.responseCode === "91")) break;
    }
    return result;
  }

  /**
   * Send an 0400 reversal and retry it (bounded) until the network answers 00
   * (hold released / nothing held) or 25 (authorization never seen; a late copy
   * will be refused with 94). Anything else is retried with linear backoff.
   */
  async function reverse({ pan, amountMinor, stan, rrn, expiry }) {
    const payload = { ...body({ pan, amountMinor, stan, rrn, expiry }), original_stan: stan };
    let last = null;
    for (let attempt = 1; attempt <= cfg.reversalAttempts; attempt++) {
      if (attempt > 1 && cfg.reversalBackoffMs > 0) await wait(cfg.reversalBackoffMs * (attempt - 1));
      last = await exchange("/reverse", payload);
      const rc = last.responseCode || null;
      const done = last.outcome === "RESPONSE" && (rc === "00" || rc === "25");
      log.info("reverse", {
        pan: maskPan(pan),
        rrn,
        stan,
        amount_minor: Number(amountMinor),
        attempt,
        outcome: last.outcome,
        rc,
        done
      });
      if (done) return { reversed: true, responseCode: rc, attempts: attempt };
    }
    log.warn("reversal not acknowledged after retries", {
      pan: maskPan(pan),
      rrn,
      stan,
      attempts: cfg.reversalAttempts,
      last_outcome: last && last.outcome,
      last_rc: (last && last.responseCode) || null
    });
    return {
      reversed: false,
      responseCode: (last && last.responseCode) || null,
      attempts: cfg.reversalAttempts,
      lastOutcome: last && last.outcome
    };
  }

  return { enabled: true, config: cfg, authorize, reverse };
}

module.exports = {
  DEFAULTS,
  maskPan,
  generateStan,
  generateRrn,
  resolveIssuerConfig,
  createIssuerClient
};
