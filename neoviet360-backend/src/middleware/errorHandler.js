const { HttpError } = require("../utils/httpError");
const { logger } = require("../observability/logger");
const { redactStrict, redactDetails } = require("../observability/redact");
const { routeTemplate } = require("../observability/middleware");

const MALFORMED_JSON_MESSAGE = "Malformed JSON request body";
// Express puts the undecodable raw path parameter into URIError.message: never echo or log it.
const MALFORMED_URL_PARAM_MESSAGE = "Malformed URL parameter";
// Only short, code-like values are logged as `code` (never free text from a driver or client).
const SAFE_CODE_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const SAFE_NAME_RE = /^[A-Za-z0-9_.]{1,60}$/;

// body-parser / express.json() failures: their message (and err.body) can echo request body data.
const isBodyParseError = (err) =>
  Boolean(err) &&
  (err.type === "entity.parse.failed" ||
    (err instanceof SyntaxError && (err.status === 400 || err.statusCode === 400)));

// Other body-parser client errors (too large, bad charset/encoding...): fixed messages per type.
const BODY_PARSER_MESSAGES = {
  "entity.too.large": "Request body too large",
  "encoding.unsupported": "Unsupported request body encoding",
  "charset.unsupported": "Unsupported request body charset",
  "request.aborted": "Request aborted",
  "request.size.invalid": "Invalid request body size",
  "stream.encoding.set": "Invalid request body stream",
  "parameters.too.many": "Too many parameters"
};

// Prisma error codes that indicate database connectivity / timeout issues
const DB_CONNECTION_CODES = new Set(["P1001", "P1002", "P1008", "P1017"]);
const NETWORK_CONNECTION_CODES = new Set(["ECONNREFUSED", "ETIMEDOUT", "ECONNRESET"]);

// Real connection error messages (do NOT match generic "prisma." or "query failed")
const DB_CONNECTION_PATTERNS = [
  "Can't reach database server",
  "Connection refused",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ECONNRESET",
  "Connection terminated unexpectedly",
  "Server has closed the connection",
  "Timed out fetching a new connection",
  "Database health check timed out",
  "timed out"
];

// Explicit HTTP mapping for common Prisma query errors with safe generic messages
const PRISMA_ERROR_MAP = {
  P2002: { status: 409, message: "Resource already exists" },
  P2003: { status: 409, message: "Referenced resource conflict" },
  P2025: { status: 404, message: "Resource not found" },
  P2028: {
    status: 503,
    message: "Transaction timed out. Please retry the request."
  },
  // The database is behind the code (missing table or column): our fault, not the caller's.
  P2021: { status: 503, message: "Tính năng này tạm thời chưa dùng được. Vui lòng thử lại sau." },
  P2022: { status: 503, message: "Tính năng này tạm thời chưa dùng được. Vui lòng thử lại sau." }
};

// Patterns that indicate internal errors we should hide
const SENSITIVE_PATTERNS = [
  "passwordHash",
  "bcrypt",
  "jwt",
  "token",
  "secret",
  "stack",
  "at prisma",
  "fkey"
];

// Card-number-like digit runs (13-19 digits, optionally separated by spaces or '-')
// are masked in everything this handler logs or returns; longer runs are masked too.
const CARD_LIKE_DIGITS = /\d(?:[ -]?\d){12,}/g;
const maskCardLikeDigits = (value) =>
  value === undefined || value === null ? value : String(value).replace(CARD_LIKE_DIGITS, "[REDACTED]");

// body-parser (express.json) failures. Their message can quote the raw body (Node's
// JSON.parse errors include input fragments) and err.body holds the whole raw body,
// so neither is ever logged nor returned: fixed status + message per type.
const BODY_PARSER_ERRORS = {
  "entity.parse.failed": { status: 400, message: "Malformed JSON request body" },
  "entity.too.large": { status: 413, message: "Request body too large" },
  "entity.verify.failed": { status: 400, message: "Request body could not be verified" },
  "encoding.unsupported": { status: 415, message: "Unsupported request body encoding" },
  "charset.unsupported": { status: 415, message: "Unsupported request body charset" },
  "request.aborted": { status: 400, message: "Request aborted" },
  "request.size.invalid": { status: 400, message: "Request body size mismatch" },
  "stream.encoding.set": { status: 500, message: "Internal server error" },
  "stream.not.readable": { status: 500, message: "Internal server error" },
  "parameters.too.many": { status: 413, message: "Too many parameters" }
};

const getBodyParserError = (err) => {
  if (!err || typeof err !== "object") return null;
  if (typeof err.type === "string" && BODY_PARSER_ERRORS[err.type]) return BODY_PARSER_ERRORS[err.type];
  // Any SyntaxError raised while reading a body (has the raw body attached).
  if (err instanceof SyntaxError && ("body" in err || err.status === 400 || err.statusCode === 400)) {
    return BODY_PARSER_ERRORS["entity.parse.failed"];
  }
  return null;
};

const getPrismaErrorCode = (err) => {
  if (err && typeof err.code === "string" && err.code.startsWith("P")) {
    return err.code;
  }
  if (err && typeof err.errorCode === "string" && err.errorCode.startsWith("P")) {
    return err.errorCode;
  }
  return null;
};

const isDbConnectionError = (err) => {
  if (!err) return false;
  const prismaCode = getPrismaErrorCode(err);
  if (prismaCode) {
    return DB_CONNECTION_CODES.has(prismaCode);
  }
  if (typeof err.code === "string" && NETWORK_CONNECTION_CODES.has(err.code)) {
    return true;
  }
  const msg = String(err.message || "");
  return DB_CONNECTION_PATTERNS.some((p) => msg.includes(p));
};

const sanitizeError = (err) => {
  const message = err.message || "Internal server error";

  // If it's a DB connection error, return generic message
  if (isDbConnectionError(err)) {
    return "Database service temporarily unavailable";
  }

  // In production, hide internal details
  if (process.env.NODE_ENV === "production") {
    const lower = message.toLowerCase();
    const hasSensitive = SENSITIVE_PATTERNS.some((p) => lower.includes(p.toLowerCase()));
    if (hasSensitive || lower.includes("prisma") || message.includes("at ")) {
      return "Internal server error";
    }
  }

  return redactStrict(message);
};

// Express (router/layer.js) raises a URIError with status 400 when a path parameter cannot be
// percent-decoded; its message contains the raw parameter.
const isUrlDecodeError = (err) =>
  err instanceof URIError && Number(err.status || err.statusCode) === 400;

// name / code / type are only logged when they look like identifiers and carry nothing that
// strict redaction would remove (no digit runs, account ids, tokens...).
const safeLabel = (value, re) => {
  if (typeof value !== "string" || !re.test(value)) return undefined;
  return redactStrict(value) === value ? value : undefined;
};

/** Decide the HTTP status and client-facing body for an error. */
function buildResponse(err, parseError) {
  if (parseError) {
    return { status: 400, body: { message: MALFORMED_JSON_MESSAGE, code: "INVALID_REQUEST_BODY" } };
  }

  if (isUrlDecodeError(err)) {
    return { status: 400, body: { message: MALFORMED_URL_PARAM_MESSAGE } };
  }

  const bodyParserStatus = Number(err.status || err.statusCode);
  if (err.type && BODY_PARSER_MESSAGES[err.type] && bodyParserStatus >= 400 && bodyParserStatus < 500) {
    return { status: bodyParserStatus, body: { message: BODY_PARSER_MESSAGES[err.type], code: "INVALID_REQUEST_BODY" } };
  }

  if (err instanceof HttpError) {
    return {
      status: err.statusCode,
      body: {
        message: redactStrict(err.message),
        ...(err.code ? { code: err.code } : {}),
        // details can interpolate client input (validation messages, ids): strings are strictly redacted.
        details: redactDetails(err.details)
      }
    };
  }

  if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
    return { status: 401, body: { message: "Invalid or expired token" } };
  }

  if (isDbConnectionError(err)) {
    return {
      status: 503,
      body: { message: "Database service temporarily unavailable", code: "DB_UNAVAILABLE" }
    };
  }

  // Prisma query/validation errors
  const prismaCode = getPrismaErrorCode(err);
  if (prismaCode) {
    const mapped = PRISMA_ERROR_MAP[prismaCode];
    if (mapped) {
      return { status: mapped.status, body: { message: mapped.message, code: prismaCode } };
    }
    return {
      status: 400,
      body: {
        message: process.env.NODE_ENV === "production" ? "Invalid request" : sanitizeError(err),
        code: prismaCode
      }
    };
  }

  return { status: 500, body: { message: sanitizeError(err) } };
}

const errorHandler = (err, req, res, next) => {
  err = err || new Error("Unknown error");
  const parseError = isBodyParseError(err);
  const { status, body } = buildResponse(err, parseError);

  try {
    const code = safeLabel(err.code || err.errorCode, SAFE_CODE_RE);
    const type = safeLabel(err.type, SAFE_CODE_RE);
    logger.error(parseError ? MALFORMED_JSON_MESSAGE : "Request failed", {
      type: "error",
      error_name: safeLabel(err.name, SAFE_NAME_RE) || "Error",
      ...(code ? { error_code: code } : {}),
      ...(type ? { error_type: type } : {}),
      status,
      // 4xx messages describe the client's own input (validation errors interpolate body/query
      // values, Express echoes path params): never log them. 5xx messages are internal and
      // useful for debugging, so they are logged after strict redaction.
      ...(status >= 500 && !err.type ? { error_message: redactStrict(err.message || "", 300) } : {}),
      route: routeTemplate(req),
      method: req.method
    });
  } catch {
    // logging must never break error handling
  }

  return res.status(status).json(body);
};

module.exports = {
  errorHandler,
  isDbConnectionError,
  maskCardLikeDigits,
  DB_CONNECTION_CODES,
  DB_CONNECTION_PATTERNS,
  isBodyParseError,
  MALFORMED_JSON_MESSAGE,
  MALFORMED_URL_PARAM_MESSAGE
};
