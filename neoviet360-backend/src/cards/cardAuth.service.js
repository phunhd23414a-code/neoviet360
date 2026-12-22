"use strict";
// Card payment authorization through the ISO 8583 card network.
//
// Invariants:
//  * The local balance is debited ONLY after the network answered 00, and in the
//    same DB transaction that writes the Transaction row and marks the
//    authorization APPROVED (conditional UPDATE ... WHERE balance >= amount).
//  * If an approval cannot be committed locally (insufficient local balance, card
//    limit, frozen card, DB error) the authorization is reversed on the network.
//  * Timeout / network error / 5xx on the authorization => unknown outcome =>
//    reversal with bounded retries; the row ends REVERSED or REVERSAL_PENDING.
//  * The PAN lives only in the request body and the call to the network; it is
//    not logged (first6+last4 only), not persisted (last4 only), not returned.
//
// The service talks to Postgres through a tiny adapter {query(sql, params) -> rows,
// transaction(fn)} so production uses Prisma raw queries and tests use PGlite with
// the real migrations.

const crypto = require("crypto");
const { httpError } = require("../utils/httpError");
const { maskPan, generateRrn, generateStan } = require("./issuerClient");

const MAX_AMOUNT_VND = 999_999_999_999;

// User-safe messages per ISO 8583 response code (field 39) from iso8583-sim.
const DECLINE_MESSAGES = Object.freeze({
  "05": "Thẻ bị ngân hàng phát hành từ chối (do not honour).",
  "12": "Giao dịch không được hỗ trợ.",
  "13": "Số tiền không hợp lệ.",
  "14": "Thông tin thẻ không hợp lệ.",
  "30": "Yêu cầu thanh toán không xử lý được.",
  "51": "Thẻ không đủ số dư.",
  "54": "Thẻ đã hết hạn.",
  "61": "Số tiền vượt hạn mức mỗi giao dịch của thẻ.",
  "91": "Ngân hàng phát hành tạm thời không phản hồi. Vui lòng thử lại sau.",
  "94": "Giao dịch trùng lặp."
});
const DEFAULT_DECLINE_MESSAGE = "Thẻ bị từ chối.";

function declineMessage(rc) {
  return DECLINE_MESSAGES[rc] || DEFAULT_DECLINE_MESSAGE;
}

class LocalCommitError extends Error {
  constructor(code, message) {
    super(message);
    this.localCode = code;
  }
}

function luhnValid(pan) {
  let sum = 0;
  let dbl = false;
  for (let i = pan.length - 1; i >= 0; i--) {
    let d = pan.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

// Validation messages are fixed strings: never echo the submitted values.
function validateAuthorizeBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw httpError(400, "Request body must be a JSON object");
  }
  const allowed = new Set(["pan", "expiry", "amount_vnd", "description"]);
  for (const k of Object.keys(body)) {
    if (!allowed.has(k)) throw httpError(400, "Unknown field in request body");
  }
  const pan = typeof body.pan === "string" ? body.pan.replace(/[\s-]/g, "") : "";
  if (!/^[0-9]{12,19}$/.test(pan) || !luhnValid(pan)) {
    throw httpError(400, "Invalid card number");
  }
  const expiry = typeof body.expiry === "string" ? body.expiry.trim() : "";
  if (!/^[0-9]{2}(0[1-9]|1[0-2])$/.test(expiry)) {
    throw httpError(400, "expiry must be YYMM");
  }
  const amount = body.amount_vnd;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_AMOUNT_VND) {
    throw httpError(400, `amount_vnd must be an integer between 1 and ${MAX_AMOUNT_VND}`);
  }
  let description = null;
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== "string" || body.description.length > 140) {
      throw httpError(400, "description must be a string of at most 140 characters");
    }
    description = body.description.trim() || null;
    if (description && /[0-9]{12,19}/.test(description.replace(/[\s-]/g, ""))) {
      throw httpError(400, "description must not contain card numbers");
    }
  }
  return { pan, expiry, amountVnd: amount, description };
}

// The idempotency hash must not let anyone recover the PAN from the DB, so it
// covers first6+last4 (already non-sensitive under PCI masking rules), not the PAN.
function requestHashFor(cardId, v) {
  const canonical = JSON.stringify({
    card_id: cardId,
    amount_vnd: v.amountVnd,
    expiry: v.expiry,
    pan_masked: maskPan(v.pan),
    description: v.description
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

function isUniqueViolation(err) {
  if (!err) return false;
  if (err.code === "23505") return true;
  if (err.code === "P2010" && /23505/.test(String(err.meta && err.meta.code))) return true;
  return /23505|unique constraint|duplicate key/i.test(String(err.message || ""));
}

const defaultLogger = {
  info: (msg, meta) => console.log(`[card-auth] ${msg}`, JSON.stringify(meta || {})),
  warn: (msg, meta) => console.warn(`[card-auth] ${msg}`, JSON.stringify(meta || {})),
  error: (msg, meta) => console.error(`[card-auth] ${msg}`, JSON.stringify(meta || {}))
};

/**
 * @param {object} deps
 * @param {{query: Function, transaction: Function}} deps.db
 * @param {object} deps.issuer   result of createIssuerClient()
 * @param {object} [deps.logger]
 */
function createCardAuthService({ db, issuer, logger } = {}) {
  const log = logger || defaultLogger;
  const enabled = Boolean(issuer && issuer.enabled);

  function publicBody(row, extra = {}) {
    return {
      id: row.id,
      card_id: row.card_id,
      status: row.status,
      approved: row.status === "APPROVED",
      response_code: row.response_code || null,
      auth_code: row.auth_code || null,
      amount_vnd: Number(row.amount_vnd),
      currency: "VND",
      rrn: row.rrn,
      stan: row.stan,
      pan_last4: row.pan_last4,
      transaction_id: row.transaction_id || null,
      reversal: row.reversal_attempts > 0 || row.reversal_response_code
        ? { attempts: Number(row.reversal_attempts || 0), response_code: row.reversal_response_code || null }
        : null,
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      ...extra
    };
  }

  async function findByIdempotencyKey(userId, key) {
    const rows = await db.query(
      `SELECT * FROM card_authorizations WHERE user_id = $1::text AND idempotency_key = $2::text`,
      [userId, key]
    );
    return rows[0] || null;
  }

  function replayOrConflict(existing, requestHash) {
    if (existing.request_hash !== requestHash) {
      throw httpError(422, "Idempotency-Key already used with a different request payload");
    }
    if (existing.status === "PENDING" || existing.http_status == null) {
      throw httpError(409, "A card payment with this Idempotency-Key is still in progress");
    }
    return { httpStatus: Number(existing.http_status), body: existing.response_body, replayed: true };
  }

  // Status, HTTP status and stored response body are written in one DB transaction
  // so an idempotent replay never sees a final status without its response.
  function finalize(id, fields, httpStatus, message) {
    return db.transaction(async (tx) => {
      const rows = await tx.query(
        `UPDATE card_authorizations
            SET status = $2::text,
                response_code = COALESCE($3::text, response_code),
                auth_code = COALESCE($4::text, auth_code),
                reversal_attempts = COALESCE($5::int, reversal_attempts),
                reversal_response_code = COALESCE($6::text, reversal_response_code),
                error = $7::text,
                http_status = $8::int,
                updated_at = now()
          WHERE id = $1::text
          RETURNING *`,
        [
          id,
          fields.status,
          fields.responseCode ?? null,
          fields.authCode ?? null,
          fields.reversalAttempts ?? null,
          fields.reversalResponseCode ?? null,
          fields.error ?? null,
          httpStatus
        ]
      );
      const row = rows[0];
      const body = publicBody(row, { message });
      await tx.query(
        `UPDATE card_authorizations SET response_body = $2::jsonb WHERE id = $1::text`,
        [id, JSON.stringify(body)]
      );
      return { httpStatus, body, replayed: false };
    });
  }

  async function reverseAndFinalize(row, pan, expiry, { reason, responseCode, authCode, httpStatus, message }) {
    const rev = await issuer.reverse({
      pan,
      amountMinor: Number(row.amount_vnd),
      stan: row.stan,
      rrn: row.rrn,
      expiry
    });
    const status = rev.reversed ? "REVERSED" : "REVERSAL_PENDING";
    log.warn("authorization reversed", {
      id: row.id,
      rrn: row.rrn,
      reason,
      status,
      reversal_attempts: rev.attempts,
      reversal_rc: rev.responseCode || null
    });
    return finalize(
      row.id,
      {
        status,
        responseCode,
        authCode,
        reversalAttempts: rev.attempts,
        reversalResponseCode: rev.responseCode || null,
        error: reason
      },
      httpStatus,
      message
    );
  }

  // Commit an approved authorization: debit + Transaction + card spent + APPROVED, atomically.
  async function commitApproval(row, card, description, authCode) {
    return db.transaction(async (tx) => {
      const amount = String(row.amount_vnd);
      const debit = await tx.query(
        `UPDATE accounts
            SET balance = balance - $1::numeric, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2::text AND user_id = $3::text AND balance >= $1::numeric
          RETURNING id, currency`,
        [amount, card.account_id, row.user_id]
      );
      if (debit.length !== 1) throw new LocalCommitError("INSUFFICIENT_FUNDS", "Insufficient local balance");
      const spent = await tx.query(
        `UPDATE cards
            SET spent = spent + $1::numeric, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2::text AND user_id = $3::text AND is_frozen = false
            AND (limit_amount <= 0 OR spent + $1::numeric <= limit_amount)
          RETURNING id`,
        [amount, card.id, row.user_id]
      );
      if (spent.length !== 1) throw new LocalCommitError("CARD_LIMIT", "Card is frozen or over its spending limit");
      const txId = `ctx_${crypto.randomUUID()}`;
      await tx.query(
        `INSERT INTO transactions (id, user_id, from_account_id, amount, currency, category, description, type, status, created_at, updated_at)
         VALUES ($1::text, $2::text, $3::text, $4::numeric, 'VND', 'CARD_PAYMENT', $5::text,
                 'PAYMENT'::"TransactionType", 'COMPLETED'::"TransactionStatus", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         RETURNING id`,
        [txId, row.user_id, card.account_id, amount, description || `Thanh toán thẻ •••• ${row.pan_last4}`]
      );
      const done = await tx.query(
        `UPDATE card_authorizations
            SET status = 'APPROVED', response_code = '00', auth_code = $2::text,
                transaction_id = $3::text, http_status = 201, error = NULL, updated_at = now()
          WHERE id = $1::text AND status = 'PENDING'
          RETURNING *`,
        [row.id, authCode, txId]
      );
      if (done.length !== 1) throw new LocalCommitError("STATE", "Authorization is no longer pending");
      const body = publicBody(done[0], { message: "Thanh toán thẻ thành công." });
      await tx.query(`UPDATE card_authorizations SET response_body = $2::jsonb WHERE id = $1::text`, [
        row.id,
        JSON.stringify(body)
      ]);
      return { httpStatus: 201, body, replayed: false };
    });
  }

  /**
   * @returns {Promise<{httpStatus:number, body:object, replayed:boolean}>}
   */
  async function authorize({ userId, cardId, idempotencyKey, body }) {
    if (!enabled) throw httpError(503, "card network unavailable");
    const v = validateAuthorizeBody(body);
    const requestHash = requestHashFor(cardId, v);
    const panLast4 = v.pan.slice(-4);

    const existing = await findByIdempotencyKey(userId, idempotencyKey);
    if (existing) return replayOrConflict(existing, requestHash);

    const cards = await db.query(
      `SELECT c.id, c.user_id, c.account_id, c.last4, c.is_frozen, c.limit_amount::text AS limit_amount,
              c.spent::text AS spent, a.balance::text AS balance
         FROM cards c JOIN accounts a ON a.id = c.account_id AND a.user_id = c.user_id
        WHERE c.id = $1::text AND c.user_id = $2::text`,
      [cardId, userId]
    );
    const card = cards[0];
    if (!card) throw httpError(404, "Card not found");
    if (card.is_frozen) throw httpError(403, "Card is frozen");
    if (card.last4 && card.last4 !== panLast4) throw httpError(422, "Card number does not match this card");
    // Pre-checks avoid placing a network hold we already know we cannot settle.
    // They are re-checked atomically after approval (commitApproval).
    if (Number(card.balance) < v.amountVnd) throw httpError(402, "Insufficient balance", { code: "LOCAL_INSUFFICIENT_FUNDS" });
    const limit = Number(card.limit_amount);
    if (limit > 0 && Number(card.spent) + v.amountVnd > limit) {
      throw httpError(402, "Card spending limit exceeded", { code: "CARD_LIMIT" });
    }

    // Write-ahead record (PENDING) before contacting the network.
    let row = null;
    for (let attempt = 0; attempt < 3 && !row; attempt++) {
      let inserted;
      try {
        inserted = await db.query(
          `INSERT INTO card_authorizations
             (id, user_id, card_id, account_id, rrn, stan, amount_vnd, currency, status, pan_last4, idempotency_key, request_hash)
           VALUES ($1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::bigint, 'VND', 'PENDING', $8::text, $9::text, $10::text)
           ON CONFLICT DO NOTHING
           RETURNING *`,
          [
            `cauth_${crypto.randomUUID()}`,
            userId,
            card.id,
            card.account_id,
            generateRrn(),
            generateStan(),
            String(v.amountVnd),
            panLast4,
            idempotencyKey,
            requestHash
          ]
        );
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        inserted = [];
      }
      if (inserted.length === 1) {
        row = inserted[0];
        break;
      }
      // Conflict: a concurrent request with the same key won, or an RRN collision.
      const raced = await findByIdempotencyKey(userId, idempotencyKey);
      if (raced) return replayOrConflict(raced, requestHash);
    }
    if (!row) throw httpError(503, "Could not allocate a unique RRN; retry");

    log.info("authorization start", {
      id: row.id,
      user_id: userId,
      card_id: card.id,
      pan: maskPan(v.pan),
      rrn: row.rrn,
      stan: row.stan,
      amount_vnd: v.amountVnd
    });

    const result = await issuer.authorize({
      pan: v.pan,
      amountMinor: v.amountVnd,
      stan: row.stan,
      rrn: row.rrn,
      expiry: v.expiry
    });

    if (result.outcome === "RESPONSE" && result.approved) {
      try {
        return await commitApproval(row, card, v.description, result.authCode);
      } catch (err) {
        const local = err instanceof LocalCommitError;
        log.error("approved authorization could not be committed locally", {
          id: row.id,
          rrn: row.rrn,
          local_code: local ? err.localCode : "DB_ERROR"
        });
        return reverseAndFinalize(row, v.pan, v.expiry, {
          reason: local ? err.localCode : "LOCAL_COMMIT_FAILED",
          responseCode: "00",
          authCode: result.authCode,
          httpStatus: local ? 402 : 500,
          message: local
            ? (err.localCode === "INSUFFICIENT_FUNDS"
              ? "Số dư tài khoản không đủ; giao dịch thẻ đã được hoàn (reversal)."
              : "Không thể hoàn tất thanh toán thẻ; giao dịch đã được hoàn (reversal).")
            : "Lỗi hệ thống khi ghi sổ; giao dịch thẻ đã được hoàn (reversal)."
        });
      }
    }

    if (result.outcome === "RESPONSE") {
      return finalize(
        row.id,
        { status: "DECLINED", responseCode: result.responseCode, authCode: null },
        402,
        declineMessage(result.responseCode)
      );
    }

    if (result.outcome === "REJECTED") {
      // The simulator rejected the input before any ISO exchange: nothing is held.
      return finalize(
        row.id,
        { status: "ERROR", error: `NETWORK_REJECTED_${result.httpStatus}` },
        502,
        "Mạng thẻ từ chối yêu cầu."
      );
    }

    // TIMEOUT / NETWORK_ERROR / SERVER_ERROR: outcome unknown -> reverse.
    return reverseAndFinalize(row, v.pan, v.expiry, {
      reason: result.outcome,
      responseCode: null,
      authCode: null,
      httpStatus: 504,
      message: "Mạng thẻ không phản hồi kịp; giao dịch đã được gửi lệnh hoàn (reversal)."
    });
  }

  return { enabled, reason: issuer && issuer.reason, authorize };
}

/** Adapter over a Prisma client (raw parameterised SQL). */
function prismaDbAdapter(prisma, txOptions) {
  const wrap = (client) => ({
    query: (sql, params = []) => client.$queryRawUnsafe(sql, ...params)
  });
  return {
    ...wrap(prisma),
    transaction: (fn) => prisma.$transaction((tx) => fn(wrap(tx)), txOptions)
  };
}

/** Adapter over a PGlite (or node-postgres-like) database. */
function pgliteDbAdapter(pg) {
  const wrap = (client) => ({
    query: async (sql, params = []) => (await client.query(sql, params)).rows
  });
  return {
    ...wrap(pg),
    transaction: (fn) => pg.transaction((tx) => fn(wrap(tx)))
  };
}

module.exports = {
  DECLINE_MESSAGES,
  declineMessage,
  luhnValid,
  validateAuthorizeBody,
  createCardAuthService,
  prismaDbAdapter,
  pgliteDbAdapter
};
