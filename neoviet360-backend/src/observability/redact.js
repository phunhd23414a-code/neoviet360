"use strict";

const crypto = require("node:crypto");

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
  "accountnumber",
  // Personal data (customer identity): phone / phoneNumber / mobilePhone, fullName, address /
  // homeAddress / ipAddress, dateOfBirth / birthDate.
  "phone",
  "fullname",
  "address",
  "dateofbirth",
  "birthdate"
];
const SENSITIVE_KEYS_EXACT = new Set(["pin", "cvv", "cvc", "cvv2", "pan", "jwt", "session", "sessionid", "key", "otp", "otpcode", "dob"]);

function isSensitiveKey(key) {
  const k = String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!k) return false;
  if (SENSITIVE_KEYS_EXACT.has(k)) return true;
  return SENSITIVE_KEY_PARTS.some((part) => k.includes(part));
}

// 13-19 digit runs, optionally separated by single spaces or dashes (card-like / PAN).
// Runs glued to letters/dashes (UUIDs, hex trace ids) are left alone.
const CARD_RE = /(?<![0-9A-Za-z-])[0-9](?:[ -]?[0-9]){12,18}(?![0-9A-Za-z])/g;
// Our own messages say "Missing bearer token" and "Bearer nv_...": those words are not credentials.
const BEARER_RE =
  /\b(Bearer|Basic)\s+(?!(?:token|auth|authentication|authorization|credentials?|nv_\.\.\.)(?![A-Za-z0-9_~+/=-]|\.[A-Za-z0-9]))[A-Za-z0-9._~+/=-]+/gi;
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

// Strict mode (error messages that may interpolate client input). Any run of 6+ digits, allowing
// single space/dot/dash/slash separators and a leading "+", covers VN phone numbers (0xx / +84 /
// 84 prefixes, 9-11 digits), 10-digit account numbers and PANs; account ids cover the seed/demo
// "acc-..." ids and Prisma cuid() ids; UUIDs cover any other entity id.
const DIGIT_RUN_RE = /\+?[0-9](?:[ ./-]?[0-9]){5,}/g;
const ACCOUNT_ID_RE = /\bacc[-_][A-Za-z0-9_-]+/gi;
const CUID_RE = /\bc[a-z0-9]{20,31}\b/g;
const UUID_ANY_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/**
 * Strict redaction for free-text error messages: secrets first (so tokens are matched whole),
 * then every identifier-like value (digit runs >= 6, account ids, cuids, UUIDs), emails and long
 * opaque tokens. Lossy on purpose: amounts of 6+ digits written without separators are masked too.
 */
function redactStrict(input, maxLen = 512) {
  let s = String(input == null ? "" : input);
  if (s.length > MAX_STRING) s = s.slice(0, MAX_STRING);
  s = s
    .replace(BEARER_RE, (_m, scheme) => `${scheme} ${REDACTED}`)
    .replace(JWT_RE, REDACTED)
    .replace(KV_SECRET_RE, (_m, key, sep) => `${key}${sep}${REDACTED}`)
    .replace(UUID_ANY_RE, REDACTED)
    .replace(ACCOUNT_ID_RE, REDACTED)
    .replace(CUID_RE, (m) => (/[0-9]/.test(m) ? REDACTED : m))
    .replace(DIGIT_RUN_RE, REDACTED)
    .replace(EMAIL_RE, (_m, first, _rest, domain) => `${first}***@${domain}`)
    .replace(LONG_TOKEN_RE, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? REDACTED : m));
  if (s.length > maxLen) s = `${s.slice(0, maxLen)}...[truncated]`;
  return s;
}

// Server-generated, type-prefixed ids (e.g. "cauth_<uuid>") are minted by us, never echo client input, and
// the client needs them to follow up (CARD_AUTH_OUTCOME_UNKNOWN carries the authorization id).
const SERVER_ID_RE = /^[a-z]{2,12}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Client-facing HttpError `details`: same structure (objects, arrays, numbers, booleans kept), every string
 * run through redactStrict, values under sensitive keys replaced, functions/symbols dropped. Only `id`
 * fields holding a server-generated prefixed id are kept verbatim. Bounded depth / array length, cycle-safe.
 */
function redactDetails(value, depth = 0, seen = new WeakSet(), key = undefined) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string") return key === "id" && SERVER_ID_RE.test(value) ? value : redactStrict(value);
  if (t === "number" || t === "boolean") return value;
  if (t === "bigint") return redactStrict(value.toString());
  if (t !== "object") return undefined;
  if (depth >= MAX_DEPTH) return "[MaxDepth]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Error) return redactStrict(value.message || "");
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Buffer.isBuffer(value)) return REDACTED;
  if (Array.isArray(value)) {
    const arr = value.slice(0, MAX_ARRAY).map((v) => redactDetails(v, depth + 1, seen));
    if (value.length > MAX_ARRAY) arr.push(`[+${value.length - MAX_ARRAY} more]`);
    return arr;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const safeKey = redactStrict(k, 64);
    if (isSensitiveKey(k)) {
      out[safeKey] = REDACTED;
    } else {
      const r = redactDetails(v, depth + 1, seen, k);
      if (r !== undefined) out[safeKey] = r;
    }
  }
  return out;
}

// Per-process key: fingerprints let operators correlate repeated values within one instance, but
// cannot be reversed by hashing a dictionary of phone numbers / account numbers offline.
const FINGERPRINT_KEY = crypto.randomBytes(32);

/** Keyed SHA-256 (HMAC) fingerprint of an untrusted value: first 12 hex chars only. */
function fingerprint(value) {
  return crypto
    .createHmac("sha256", FINGERPRINT_KEY)
    .update(String(value == null ? "" : value))
    .digest("hex")
    .slice(0, 12);
}

function serializeError(err, depth, seen) {
  const out = {
    name: redactString(err.name),
    message: redactString(err.message || ""),
    ...(err.code !== undefined ? { code: redactString(err.code) } : {})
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

module.exports = { redactValue, redactString, redactUntrusted, redactStrict, redactDetails, fingerprint, isSensitiveKey, maskCard, REDACTED };
