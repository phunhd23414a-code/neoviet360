const { HttpError } = require("../utils/httpError");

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

  return maskCardLikeDigits(message);
};

const errorHandler = (err, req, res, next) => {
  const bodyError = getBodyParserError(err);
  if (bodyError) {
    // Nothing from the raw body or the parser's message: type and route only.
    console.error("[Error Handler]", {
      name: "BodyParserError",
      type: typeof err.type === "string" ? err.type : "entity.parse.failed",
      path: maskCardLikeDigits(req.path),
      method: req.method
    });
    return res.status(bodyError.status).json({ message: bodyError.message, code: "INVALID_REQUEST_BODY" });
  }

  console.error("[Error Handler]", {
    name: err.name,
    message: maskCardLikeDigits(err.message),
    code: err.code || err.errorCode,
    path: maskCardLikeDigits(req.path),
    method: req.method
  });

  if (err instanceof HttpError) {
    return res.status(err.statusCode).json({
      message: maskCardLikeDigits(err.message),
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
  maskCardLikeDigits,
  DB_CONNECTION_CODES,
  DB_CONNECTION_PATTERNS
};
