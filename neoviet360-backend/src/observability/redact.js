"use strict";

// Secret / PII redaction applied to every structured log event before it is serialised.

const REDACTED = "[REDACTED]";
const MAX_DEPTH = 6;
const MAX_STRING = 4096;
const MAX_ARRAY = 50;

// Keys are normalised (lowercase, non-alphanumerics stripped) before matching.
const SENSITIVE_KEY_PARTS = [
  "authorization",
  "cookie",
  "password",
  "passwd",
  "passphrase",
  "secret",
  "token",
  "apikey",
  "privatekey",
  "accesskey",
  "signature",
  "credential",
  "cardnumber",
  "accountnumber"
];
const SENSITIVE_KEYS_EXACT = new Set(["pin", "cvv", "cvc", "cvv2", "pan", "jwt", "session", "sessionid", "key", "otp", "otpcode"]);

function isSensitiveKey(key) {
  const k = String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!k) return false;
  if (SENSITIVE_KEYS_EXACT.has(k)) return true;
  return SENSITIVE_KEY_PARTS.some((part) => k.includes(part));
}

// 13-19 digit runs, optionally separated by single spaces or dashes (card-like / PAN).
// Runs glued to letters/dashes (UUIDs, hex trace ids) are left alone.
const CARD_RE = /(?<![0-9A-Za-z-])[0-9](?:[ -]?[0-9]){12,18}(?![0-9A-Za-z])/g;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;
const KV_SECRET_RE =
  /\b((?:access_|refresh_|id_)?token|password|passwd|secret|api[_-]?key|apikey|client_secret|signature|authorization)(["']?\s*[=:]\s*["']?)([^\s&"',;]+)/gi;
const EMAIL_RE = /\b([A-Za-z0-9._%+-])([A-Za-z0-9._%+-]*)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

function maskCard(match) {
  const digits = match.replace(/[ -]/g, "");
  if (digits.length < 13 || digits.length > 19) return match;
  return `${digits.slice(0, 6)}${"*".repeat(digits.length - 10)}${digits.slice(-4)}`;
}

/** Redact secrets and PII embedded in free text. */
function redactString(input) {
  let s = String(input);
  if (s.length > MAX_STRING) s = `${s.slice(0, MAX_STRING)}...[truncated]`;
  return s
    .replace(BEARER_RE, (_m, scheme) => `${scheme} ${REDACTED}`)
    .replace(JWT_RE, REDACTED)
    .replace(KV_SECRET_RE, (_m, key, sep) => `${key}${sep}${REDACTED}`)
    .replace(CARD_RE, maskCard)
    .replace(EMAIL_RE, (_m, first, _rest, domain) => `${first}***@${domain}`);
}

// Long opaque tokens (API keys, session ids, base64url/hex secrets): 32+ token characters that
// mix letters and digits. Only applied to free text from untrusted sources (error messages,
// rejected CORS origins), not to every log string, so trace/span ids stay readable.
const LONG_TOKEN_RE = /[A-Za-z0-9_~+=-]{32,}/g;

/**
 * Redact untrusted free text (error messages, header values) for logs and API responses:
 * redactString() plus long opaque tokens, then cut to `maxLen` characters.
 */
function redactUntrusted(input, maxLen = 512) {
  let s = redactString(input == null ? "" : input).replace(LONG_TOKEN_RE, (m) =>
    /[0-9]/.test(m) && /[A-Za-z]/.test(m) ? REDACTED : m
  );
  if (s.length > maxLen) s = `${s.slice(0, maxLen)}...[truncated]`;
  return s;
}

function serializeError(err, depth, seen) {
  const out = {
    name: err.name,
    message: redactString(err.message || ""),
    ...(err.code !== undefined ? { code: String(err.code) } : {})
  };
  if (process.env.NODE_ENV !== "production" && err.stack) {
    out.stack = redactString(String(err.stack).split("\n").slice(0, 8).join("\n"));
  }
  if (err.cause && depth < MAX_DEPTH) out.cause = redactValue(err.cause, depth + 1, seen);
  return out;
}

/** Deep-copy `value` with sensitive keys removed and strings scrubbed. Never throws. */
function redactValue(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string") return redactString(value);
  if (t === "number" || t === "boolean") return value;
  if (t === "bigint") return redactString(value.toString());
  if (t === "function" || t === "symbol") return undefined;
  if (depth >= MAX_DEPTH) return "[MaxDepth]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Error) return serializeError(value, depth, seen);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  if (Array.isArray(value)) {
    const arr = value.slice(0, MAX_ARRAY).map((v) => redactValue(v, depth + 1, seen));
    if (value.length > MAX_ARRAY) arr.push(`[+${value.length - MAX_ARRAY} more]`);
    return arr;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (isSensitiveKey(k)) {
      out[k] = REDACTED;
    } else {
      const r = redactValue(v, depth + 1, seen);
      if (r !== undefined) out[k] = r;
    }
  }
  return out;
}

module.exports = { redactValue, redactString, redactUntrusted, isSensitiveKey, maskCard, REDACTED };
