const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { sha256Hex } = require("../payments/crypto");
const { isPaymentsTableMissing } = require("../payments/payments.service");

function requireApiKey(requiredScope = null) {
  return asyncHandler(async (req, _res, next) => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";

    if (!token || !token.startsWith("nv_")) {
      throw httpError(401, "Valid merchant API key (Bearer nv_...) is required");
    }

    const keyHash = sha256Hex(token);
    let record;
    try {
      record = await prisma.apiKey.findUnique({
        where: { keyHash },
        include: { merchant: true }
      });
    } catch (err) {
      if (isPaymentsTableMissing(err)) {
        const e = httpError(
          503,
          "Tính năng Thu tiền VietQR chưa được kích hoạt trên cơ sở dữ liệu (chưa chạy migration)."
        );
        e.code = "PAYMENTS_NOT_ACTIVATED";
        throw e;
      }
      throw err;
    }

    if (!record || !record.merchant) {
      throw httpError(401, "Invalid API key");
    }

    if (record.revokedAt) {
      throw httpError(401, "API key has been revoked");
    }

    const scopes = Array.isArray(record.scopes) ? record.scopes : [];
    if (requiredScope && !scopes.includes("*") && !scopes.includes(requiredScope)) {
      throw httpError(403, `API key missing required scope: ${requiredScope}`);
    }

    req.apiKey = record;
    req.merchant = record.merchant;

    // Best-effort lastUsedAt update; never block request if update fails
    if (typeof prisma.apiKey.update === "function") {
      Promise.resolve(
        prisma.apiKey.update({
          where: { id: record.id },
          data: { lastUsedAt: new Date() }
        })
      ).catch(() => {});
    }

    return next();
  });
}

module.exports = { requireApiKey };
