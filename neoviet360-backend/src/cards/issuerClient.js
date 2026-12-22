"use strict";
// HTTP client for the ISO 8583 card-network simulator (iso8583-sim/internal/gateway).
//
// PAN handling: the PAN is only ever a function argument here. It is placed in the
// JSON body sent to the simulator and nowhere else: it is never logged (logs carry
// first6 + last4 via maskPan), never returned to callers and never thrown in errors.
// Simulator responses are reduced to {mti, response_code, approved, auth_code};
// request_hex/response_hex/fields are dropped (fields 11/37 are only compared with
// the request, never kept).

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

// A call is not started when less than this is left before the caller's deadline.
const MIN_CALL_MS = 25;

const STATUS_STATES = new Set(["held", "reversed", "declined", "unknown"]);

// The simulator's pre-processing refusal (iso8583-sim/internal/gateway errorBody):
// HTTP 400/413 with exactly {"error": "<string>"}. Only this shape proves the issuer
// never saw the message; any other non-200 answer is an unknown outcome.
function isSimulatorRejection(status, json) {
  if (status !== 400 && status !== 413) return false;
  if (!json || typeof json !== "object" || Array.isArray(json)) return false;
  const keys = Object.keys(json);
  return keys.length === 1 && keys[0] === "error" && typeof json.error === "string";
}

function fieldOf(json, n) {
  const f = json && json.fields;
  if (!f || typeof f !== "object") return null;
  const v = f[String(n)];
  return typeof v === "string" ? v : null;
}

/**
 * @param {object} [opts]
 * @param {object} [opts.config]   result of resolveIssuerConfig (default: from process.env)
 * @param {Function} [opts.fetchImpl] fetch-compatible function (default: global fetch)
 * @param {object} [opts.logger]   {info, warn}
 * @param {Function} [opts.sleepImpl]
 * @param {Function} [opts.now]    clock in ms (default Date.now); deadlines use it
 *
 * Every call accepts an optional absolute `deadline` (ms on the same clock). Each HTTP
 * exchange then gets min(timeoutMs, time left) and no call/backoff is started once the
 * deadline is reached, so a request never outlives its serverless budget.
 */
function createIssuerClient({ config, fetchImpl, logger, sleepImpl, now } = {}) {
  const cfg = config || resolveIssuerConfig();
  const log = logger || defaultLogger;
  const doFetch = fetchImpl || globalThis.fetch;
  const wait = sleepImpl || sleep;
  const clock = now || Date.now;

  if (!cfg.enabled) {
    return { enabled: false, reason: cfg.reason };
  }

  const remaining = (deadline) => (deadline == null ? Infinity : deadline - clock());

  // A PAN-less body (pan undefined) is a reversal matched by RRN + STAN + the other fields.
  function body({ pan, amountMinor, stan, rrn, expiry }) {
    const out = {};
    if (pan) out.pan = pan;
    out.amount_minor = Number(amountMinor);
    out.currency = "704";
    out.stan = stan;
    out.rrn = rrn;
    out.terminal_id = cfg.terminalId;
    out.merchant_id = cfg.merchantId;
    if (expiry) out.expiry = expiry;
    return out;
  }

  // One HTTP exchange. Never throws; classifies the outcome:
  //   RESPONSE  - a well-formed ISO answer to THIS request (MTI, RRN, STAN checked)
  //   REJECTED  - the simulator's documented input refusal: the issuer never saw it
  //   DEADLINE  - not sent: no time left before the caller's deadline
  //   TIMEOUT / NETWORK_ERROR / SERVER_ERROR / UNEXPECTED_STATUS / INVALID_RESPONSE
  //             - unknown outcome
  async function rawExchange(path, payload, deadline) {
    const left = remaining(deadline);
    if (left < MIN_CALL_MS) return { outcome: "DEADLINE", sent: false };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, Math.min(cfg.timeoutMs, left)));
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
      return { status: res.status, json, sent: true };
    } catch (err) {
      if (controller.signal.aborted || (err && (err.name === "AbortError" || err.name === "TimeoutError"))) {
        return { outcome: "TIMEOUT", sent: true };
      }
      return { outcome: "NETWORK_ERROR", sent: true, errorCode: (err && (err.cause?.code || err.code)) || "FETCH_FAILED" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function exchange(path, payload, { expectMti, deadline }) {
    const raw = await rawExchange(path, payload, deadline);
    if (raw.outcome) return raw;
    const { status, json } = raw;
    if (status >= 500) return { outcome: "SERVER_ERROR", httpStatus: status, sent: true };
    if (status !== 200) {
      return isSimulatorRejection(status, json)
        ? { outcome: "REJECTED", httpStatus: status, sent: true }
        : { outcome: "UNEXPECTED_STATUS", httpStatus: status, sent: true };
    }
    const rc = json && typeof json.response_code === "string" ? json.response_code : null;
    if (!rc || !/^[0-9A-Z]{2}$/.test(rc)) return { outcome: "INVALID_RESPONSE", httpStatus: status, sent: true };
    // The answer must be the response MTI for this request and echo its RRN (37) and STAN (11).
    if (json.mti !== expectMti || fieldOf(json, 37) !== payload.rrn || fieldOf(json, 11) !== payload.stan) {
      return { outcome: "INVALID_RESPONSE", httpStatus: status, responseCode: rc, sent: true };
    }
    const authCode = typeof json.auth_code === "string" && /^[A-Za-z0-9 ]{1,6}$/.test(json.auth_code)
      ? json.auth_code.trim()
      : null;
    return {
      outcome: "RESPONSE",
      mti: json.mti,
      responseCode: rc,
      approved: rc === "00",
      authCode,
      sent: true
    };
  }

  /**
   * Send an 0100 authorization. Code 91 (issuer unavailable) is retried with the
   * SAME body (same RRN/STAN; the issuer is idempotent per RRN) while time is left.
   * `sent: false` means nothing ever left this process (deadline reached first).
   */
  async function authorize({ pan, amountMinor, stan, rrn, expiry, deadline }) {
    const payload = body({ pan, amountMinor, stan, rrn, expiry });
    let result;
    let sent = false;
    for (let attempt = 0; attempt <= cfg.authRetriesOn91; attempt++) {
      const next = await exchange("/authorize", payload, { expectMti: "0110", deadline });
      if (next.outcome === "DEADLINE" && result) break; // keep the previous 91 answer
      result = next;
      sent = sent || Boolean(next.sent);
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
    return { ...result, sent };
  }

  /**
   * Send an 0400 reversal and retry it (bounded) until the network answers 00
   * (hold released / nothing held) or 25 (authorization never seen; a late copy
   * will be refused with 94). 12 (reversal does not match the original) and an input
   * refusal are final failures: resending the same body cannot change them. Stops
   * early (deadlineExceeded) when the next attempt would not fit before `deadline`.
   * Without `pan` the reversal is PAN-less (matched by RRN + STAN + other fields).
   */
  async function reverse({ pan, amountMinor, stan, rrn, expiry, deadline }) {
    const payload = { ...body({ pan, amountMinor, stan, rrn, expiry }), original_stan: stan };
    let last = null;
    let attempts = 0;
    let deadlineExceeded = false;
    for (let attempt = 1; attempt <= cfg.reversalAttempts; attempt++) {
      const backoff = attempt > 1 ? cfg.reversalBackoffMs * (attempt - 1) : 0;
      if (remaining(deadline) < backoff + MIN_CALL_MS) {
        deadlineExceeded = true;
        break;
      }
      if (backoff > 0) await wait(backoff);
      const res = await exchange("/reverse", payload, { expectMti: "0410", deadline });
      if (res.outcome === "DEADLINE") {
        deadlineExceeded = true;
        break;
      }
      last = res;
      attempts = attempt;
      const rc = last.outcome === "RESPONSE" ? last.responseCode : null;
      const done = rc === "00" || rc === "25";
      const final = rc === "12" || last.outcome === "REJECTED";
      log.info("reverse", {
        pan: pan ? maskPan(pan) : "none",
        rrn,
        stan,
        amount_minor: Number(amountMinor),
        attempt,
        outcome: last.outcome,
        rc,
        done
      });
      if (done) return { reversed: true, responseCode: rc, attempts: attempt };
      if (final) break;
    }
    log.warn("reversal not acknowledged", {
      pan: pan ? maskPan(pan) : "none",
      rrn,
      stan,
      attempts,
      deadline_exceeded: deadlineExceeded,
      last_outcome: last && last.outcome,
      last_rc: (last && last.responseCode) || null
    });
    return {
      reversed: false,
      responseCode: (last && last.outcome === "RESPONSE" && last.responseCode) || null,
      attempts,
      deadlineExceeded,
      lastOutcome: last && last.outcome
    };
  }

  /**
   * Read-only POST /status {rrn, stan}. Returns
   * {outcome: "RESPONSE", state, responseCode, amountMinor, currency} or an unknown outcome.
   */
  async function status({ rrn, stan, deadline }) {
    const raw = await rawExchange("/status", { rrn, stan }, deadline);
    if (raw.outcome) return raw;
    const { status: httpStatus, json } = raw;
    if (httpStatus !== 200) return { outcome: httpStatus >= 500 ? "SERVER_ERROR" : "UNEXPECTED_STATUS", httpStatus };
    if (!json || typeof json !== "object" || !STATUS_STATES.has(json.state)) {
      return { outcome: "INVALID_RESPONSE", httpStatus };
    }
    const rc = typeof json.response_code === "string" && /^[0-9A-Z]{2}$/.test(json.response_code)
      ? json.response_code
      : null;
    const amountMinor = Number.isSafeInteger(json.amount_minor) ? json.amount_minor : null;
    const out = {
      outcome: "RESPONSE",
      state: json.state,
      responseCode: rc,
      amountMinor,
      currency: typeof json.currency === "string" ? json.currency : null
    };
    log.info("status", { rrn, stan, state: out.state, rc });
    return out;
  }

  return { enabled: true, config: cfg, authorize, reverse, status, now: clock };
}

module.exports = {
  DEFAULTS,
  maskPan,
  generateStan,
  generateRrn,
  MIN_CALL_MS,
  isSimulatorRejection,
  resolveIssuerConfig,
  createIssuerClient
};
