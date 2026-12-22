const { HttpError } = require("../utils/httpError");
const { logger } = require("../observability/logger");
const { redactUntrusted } = require("../observability/redact");
const { routeTemplate } = require("../observability/middleware");

const MALFORMED_JSON_MESSAGE = "Malformed JSON request body";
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
  }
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

  return redactUntrusted(message);
};

const errorHandler = (err, req, res, next) => {
  err = err || new Error("Unknown error");
  const parseError = isBodyParseError(err);
  const code = err.code || err.errorCode;
  try {
    logger.error(parseError ? MALFORMED_JSON_MESSAGE : "Request failed", {
      type: "error",
      error_name: SAFE_NAME_RE.test(String(err.name || "")) ? err.name : "Error",
      ...(typeof code === "string" && SAFE_CODE_RE.test(code) ? { error_code: code } : {}),
      ...(err.type && SAFE_CODE_RE.test(String(err.type)) ? { error_type: err.type } : {}),
      // body-parser messages can echo the request body: never log them
      ...(parseError || err.type ? {} : { error_message: redactUntrusted(err.message || "", 300) }),
      route: routeTemplate(req),
      method: req.method
    });
  } catch {
    // logging must never break error handling
  }

  if (parseError) {
    return res.status(400).json({ message: MALFORMED_JSON_MESSAGE });
  }

  const bodyParserStatus = Number(err.status || err.statusCode);
  if (err.type && BODY_PARSER_MESSAGES[err.type] && bodyParserStatus >= 400 && bodyParserStatus < 500) {
    return res.status(bodyParserStatus).json({ message: BODY_PARSER_MESSAGES[err.type] });
  }

  if (err instanceof HttpError) {
    return res.status(err.statusCode).json({
      message: redactUntrusted(err.message),
      ...(err.code ? { code: err.code } : {}),
      details: err.details
    });
  }

  if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
    return res.status(401).json({ message: "Invalid or expired token" });
  }

  if (isDbConnectionError(err)) {
    return res.status(503).json({
      message: "Database service temporarily unavailable",
      code: "DB_UNAVAILABLE"
    });
  }

  // Prisma query/validation errors
  const prismaCode = getPrismaErrorCode(err);
  if (prismaCode) {
    const mapped = PRISMA_ERROR_MAP[prismaCode];
    if (mapped) {
      return res.status(mapped.status).json({
        message: mapped.message,
        code: prismaCode
      });
    }
    return res.status(400).json({
      message: process.env.NODE_ENV === "production" ? "Invalid request" : sanitizeError(err),
      code: prismaCode
    });
  }

  return res.status(500).json({
    message: sanitizeError(err)
  });
};

module.exports = {
  errorHandler,
  isDbConnectionError,
  DB_CONNECTION_CODES,
  DB_CONNECTION_PATTERNS,
  isBodyParseError,
  MALFORMED_JSON_MESSAGE
};
