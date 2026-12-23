"use strict";
// Card payment authorization through the ISO 8583 card network.
//
// Invariants:
//  * The local balance is debited ONLY after the network answered 00, and in the
//    same DB transaction that writes the Transaction row and marks the
//    authorization APPROVED (conditional UPDATE ... WHERE balance >= amount).
//  * If an approval cannot be committed locally (insufficient local balance, card
//    limit, frozen card, DB error) the authorization is reversed on the network.
//  * Timeout / network error / 5xx / unexpected answer on the authorization =>
//    unknown outcome => reversal with bounded retries; REVERSED or REVERSAL_PENDING.
//  * Status transitions are conditional (WHERE status = expected): APPROVED is never
//    overwritten, and a reversal is only sent after the row was claimed
//    PENDING -> REVERSAL_PENDING under a row lock with no local debit. When the real
//    outcome cannot be read, the row stays PENDING for recoverCardAuthorizations.
//  * One request deadline (default 22 s < Vercel's 30 s), counted from request entry
//    (req.startedAt), bounds every network call and every DB call (each runs with the
//    time left: Prisma timeout/maxWait + SET LOCAL statement_timeout). Too little time
//    left before the network call => 503 without contacting the network; a reversal
//    that does not fit stays REVERSAL_PENDING.
//  * Recovery claims a row (PENDING/REVERSAL_PENDING -> RECOVERING with a lease token)
//    under a row lock BEFORE any network call; approvals only commit from PENDING, so
//    a claimed row can never be debited while a reversal is in flight.
//  * The PAN lives only in the request body and the call to the network; it is
//    not logged (first6+last4 only), not persisted (last4 only), not returned.
//
// The service talks to Postgres through a tiny adapter {query(sql, params, {timeoutMs})
// -> rows, transaction(fn, {timeoutMs})} so production uses Prisma raw queries and tests use PGlite with
// the real migrations.

const crypto = require("crypto");
const { httpError } = require("../utils/httpError");
const { maskPan, generateRrn, generateStan, CURRENCY_VND } = require("./issuerClient");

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

// A description is refused when, once Unicode-normalised (NFKC: full-width digits ->
// ASCII) and stripped of every separator a PAN can be written with (spaces, dashes,
// dots, slashes, underscores, invisible format characters, any punctuation), it holds
// a run of 12 or more digits, Luhn-valid or not. The check runs before the value is
// hashed or stored, so a refused description never reaches the DB or a log.
function containsCardNumberLike(text) {
  const folded = String(text).normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");
  // \p{Nd}: decimal digits of any script count too.
  return /\p{Nd}{12,}/u.test(folded);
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
    if (description && containsCardNumberLike(description)) {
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

// Idempotency-Key for card payments: a UUID, or 16-64 chars of [A-Za-z0-9_-] with no
// card-number-like digit run (>= 12 digits once '-'/'_' are removed). Checked before
// any query; only a SHA-256 of the key is stored, so even an accepted key never lands
// in the DB in clear. Messages are fixed strings (the key is never echoed).
const UUID_KEY_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const OPAQUE_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

function validateCardIdempotencyKey(key) {
  const k = typeof key === "string" ? key : "";
  if (UUID_KEY_RE.test(k)) return k;
  if (!OPAQUE_KEY_RE.test(k)) {
    throw httpError(400, "Idempotency-Key must be a UUID or 16-64 characters of A-Z, a-z, 0-9, '_' or '-'");
  }
  if (/[0-9]{12,}/.test(k.replace(/[-_]/g, ""))) {
    throw httpError(400, "Idempotency-Key must not contain card-number-like digit runs");
  }
  return k;
}

function hashIdempotencyKey(key) {
  return crypto.createHash("sha256").update(`card-auth-idem:${key}`, "utf8").digest("hex");
}

// The local Transaction id is derived from the authorization id, so "did this
// authorization debit the account?" is a primary-key lookup (recovery, reconciliation).
function txIdFor(row) {
  return `ctx_${String(row.id).replace(/^cauth_/, "")}`;
}

function isUniqueViolation(err) {
  if (!err) return false;
  if (err.code === "23505") return true;
  if (err.code === "P2010" && /23505/.test(String(err.meta && err.meta.code))) return true;
  return /23505|unique constraint|duplicate key/i.test(String(err.message || ""));
}

function parseNonNegInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

// Vercel kills the function at 30 s (vercel.json maxDuration). One request deadline
// (default 22 s) bounds every network call and DB transaction; network work must end
// dbReserveMs before it so the final status write still fits.
const TIMING_DEFAULTS = Object.freeze({ deadlineMs: 22_000, dbReserveMs: 3_000, minDbTxMs: 1_000, minNetworkMs: 1_000 });

// Recovery never touches a row younger than this, whatever the caller asks: it must be
// well past any request that could still be working on it (deadline <= 25 s).
const MIN_RECOVERY_AGE_MS = 60_000;
// A sweeper's claim expires after this; the next sweep may then take the row over.
const RECOVERY_LEASE_MS = 120_000;

function isDbTimeout(err) {
  if (!err) return false;
  if (err.code === "P2028" || err.code === "P1008" || err.code === "57014") return true;
  if (err.meta && /57014/.test(String(err.meta.code))) return true;
  return /time(d)? ?out|statement timeout|canceling statement/i.test(String(err.message || ""));
}

function resolveTiming(env = process.env) {
  const deadlineMs = Math.min(parseNonNegInt(env.CARD_AUTH_DEADLINE_MS, TIMING_DEFAULTS.deadlineMs) || TIMING_DEFAULTS.deadlineMs, 25_000);
  return {
    deadlineMs,
    dbReserveMs: Math.min(parseNonNegInt(env.CARD_AUTH_DB_RESERVE_MS, TIMING_DEFAULTS.dbReserveMs), deadlineMs),
    minDbTxMs: TIMING_DEFAULTS.minDbTxMs,
    minNetworkMs: TIMING_DEFAULTS.minNetworkMs
  };
}

// Time the auth middleware may spend looking the user up for a card authorization:
// what is left of the request deadline once the service's own minimum needs (DB reserve,
// one network call, two DB transactions) are kept back, capped by CARD_AUTH_LOOKUP_MS
// (default 5 s). Below the guard's minimum the request is refused with 503.
function authLookupBudgetMs(startedAt, now = Date.now(), env = process.env) {
  const t = resolveTiming(env);
  const start = Number.isFinite(startedAt) ? Math.min(startedAt, now) : now;
  const left = start + t.deadlineMs - now - (t.dbReserveMs + t.minNetworkMs + 2 * t.minDbTxMs);
  return Math.min(left, parseNonNegInt(env.CARD_AUTH_LOOKUP_MS, 5_000) || 5_000);
}

const defaultLogger = {
  info: (msg, meta) => console.log(`[card-auth] ${msg}`, JSON.stringify(meta || {})),
  warn: (msg, meta) => console.warn(`[card-auth] ${msg}`, JSON.stringify(meta || {})),
  error: (msg, meta) => console.error(`[card-auth] ${msg}`, JSON.stringify(meta || {}))
};

const DEADLINE_MESSAGE =
  "Không đủ thời gian xử lý thanh toán thẻ; chưa gửi tới mạng thẻ. Vui lòng thử lại với cùng Idempotency-Key.";

// REVERSAL_PENDING: the network may still hold the amount, the reversal is not confirmed yet. Fixed text,
// whatever caused the reversal (a cause-specific message like "đã được hoàn" would claim a refund that has
// not been confirmed). claimForReversal only claims rows with no local debit, so "chưa bị trừ tiền" holds.
const REVERSAL_PENDING_MESSAGE =
  "Thanh toán thẻ không thành công và tài khoản chưa bị trừ tiền. Lệnh hoàn (reversal) tới mạng thẻ chưa được xác nhận; hệ thống sẽ tự động thử lại.";

const NETWORK_WAKING_MESSAGE =
  "Mạng thẻ mô phỏng đang khởi động. Chưa có khoản tiền nào bị trừ; vui lòng thử lại sau một phút.";

const OUTCOME_UNKNOWN_MESSAGE =
  "Chưa xác nhận được kết quả thanh toán thẻ; hệ thống sẽ tự đối soát. Vui lòng thử lại sau với cùng Idempotency-Key.";

/**
 * @param {object} deps
 * @param {{query: Function, transaction: Function}} deps.db  transaction(fn, {timeoutMs})
 * @param {object} deps.issuer   result of createIssuerClient()
 * @param {object} [deps.logger]
 * @param {Function} [deps.now]  clock (default: the issuer's clock, else Date.now)
 * @param {object} [deps.timing] {deadlineMs, dbReserveMs, minDbTxMs} (default from env)
 */
function createCardAuthService({ db, issuer, logger, now, timing } = {}) {
  const log = logger || defaultLogger;
  const enabled = Boolean(issuer && issuer.enabled);
  const clock = now || (issuer && issuer.now) || Date.now;
  const t = { ...resolveTiming(), ...(timing || {}) };

  // DB budget: what is left before the deadline, never below minDbTxMs (a final
  // status write must be attempted even when the network used its share).
  const txOpts = (deadline) => ({ timeoutMs: Math.max(t.minDbTxMs, deadline - clock()) });

  const deadlineError = () => httpError(503, DEADLINE_MESSAGE, { code: "CARD_AUTH_DEADLINE" });

  // A single statement bounded by the time left (the adapter turns timeoutMs into a
  // connection wait + statement timeout).
  const q = (sql, params, deadline) => db.query(sql, params, txOpts(deadline));

  // Before anything reached the network: no time left, or a DB call that timed out,
  // is a clean 503 (nothing was sent; the client may retry with the same key).
  async function preNetwork(deadline, fn) {
    if (deadline - clock() < t.minDbTxMs) throw deadlineError();
    try {
      return await fn();
    } catch (err) {
      if (err && err.statusCode) throw err;
      if (isDbTimeout(err) || clock() >= deadline) {
        log.warn("card authorization DB call exceeded the request budget", { code: err && (err.code || err.name) });
        throw deadlineError();
      }
      throw err;
    }
  }

  // Terminal (field 41) and merchant (field 42) ids the authorization was sent with,
  // stored on the row: a reversal must repeat them or the network refuses it (12).
  // Rows written before those columns existed (NULL) fall back to the current config.
  function originalIds(row) {
    if (row.terminal_id && row.merchant_id) return { terminalId: row.terminal_id, merchantId: row.merchant_id };
    log.warn("authorization row has no stored terminal/merchant id; using the current config", { id: row.id, rrn: row.rrn });
    return {};
  }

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

  async function findByIdempotencyKey(userId, keyHash, deadline) {
    const rows = await q(
      `SELECT * FROM card_authorizations WHERE user_id = $1::text AND idempotency_key = $2::text`,
      [userId, keyHash],
      deadline
    );
    return rows[0] || null;
  }

  // A row with a stored response is replayed; PENDING (or a status without a stored
  // response yet, e.g. RECOVERING) means another request or the recovery job owns it.
  function settled(row, { replayed }) {
    if (!row || row.status === "PENDING" || row.http_status == null) {
      throw httpError(409, "A card payment with this Idempotency-Key is still in progress");
    }
    return { httpStatus: Number(row.http_status), body: row.response_body, replayed };
  }

  function replayOrConflict(existing, requestHash) {
    if (existing.request_hash !== requestHash) {
      throw httpError(422, "Idempotency-Key already used with a different request payload");
    }
    return settled(existing, { replayed: true });
  }

  /**
   * Conditional state transition: the row is only updated while its status is one of
   * `from`, so a final status (APPROVED above all) can never be overwritten. Status,
   * HTTP status and stored response body are written in one DB transaction so an
   * idempotent replay never sees a final status without its response. When the row
   * already moved on, its stored result is returned instead (409 if it has none).
   */
  async function finalize(id, fields, httpStatus, message, from, deadline, leaseToken = null) {
    const fromList = Array.isArray(from) ? from : [from];
    const placeholders = fromList.map((_, i) => `$${11 + i}::text`).join(", ");
    const out = await db.transaction(async (tx) => {
      const rows = await tx.query(
        `UPDATE card_authorizations
            SET status = $2::text,
                response_code = COALESCE($3::text, response_code),
                auth_code = COALESCE($4::text, auth_code),
                reversal_attempts = reversal_attempts + COALESCE($5::int, 0),
                reversal_response_code = COALESCE($6::text, reversal_response_code),
                error = COALESCE($7::text, error),
                http_status = COALESCE($8::int, http_status),
                transaction_id = COALESCE($9::text, transaction_id),
                recovery_token = NULL, recovery_lease_until = NULL, recovery_prev_status = NULL,
                updated_at = now()
          WHERE id = $1::text AND status IN (${placeholders})
            AND ($10::text IS NULL OR recovery_token = $10::text)
          RETURNING *`,
        [
          id,
          fields.status,
          fields.responseCode ?? null,
          fields.authCode ?? null,
          fields.reversalAttempts ?? null,
          fields.reversalResponseCode ?? null,
          fields.error ?? null,
          httpStatus ?? null,
          fields.transactionId ?? null,
          leaseToken,
          ...fromList
        ]
      );
      if (rows.length !== 1) {
        const cur = await tx.query(`SELECT * FROM card_authorizations WHERE id = $1::text`, [id]);
        return { moved: false, row: cur[0] || null };
      }
      const row = rows[0];
      if (row.http_status == null) return { moved: true, row, result: null };
      const prevMessage = row.response_body && row.response_body.message;
      const extra = message && typeof message === "object" ? message : { message };
      const body = publicBody(row, { ...extra, message: extra.message ?? prevMessage ?? null });
      await tx.query(
        `UPDATE card_authorizations SET response_body = $2::jsonb WHERE id = $1::text`,
        [id, JSON.stringify(body)]
      );
      return { moved: true, row, result: { httpStatus: Number(row.http_status), body, replayed: false } };
    }, txOpts(deadline));
    if (!out.moved) {
      log.warn("authorization already moved on; returning its stored result", {
        id,
        wanted: fields.status,
        current: out.row && out.row.status
      });
      // `stale` lets recovery tell "someone else settled it" from its own write.
      return { ...settled(out.row, { replayed: false }), stale: true };
    }
    return out.result;
  }

  /**
   * Under a row lock, move PENDING -> REVERSAL_PENDING so that this caller (and only
   * this caller) may reverse. The lock waits for an in-flight approval transaction
   * (commitApproval locks the row first), so a committed approval is seen as APPROVED
   * and never reversed.
   * @returns {{claimed: boolean, row: object|null, debitExists?: boolean}}
   */
  function claimForReversal(id, reason, deadline) {
    return db.transaction(async (tx) => {
      const rows = await tx.query(`SELECT * FROM card_authorizations WHERE id = $1::text FOR UPDATE`, [id]);
      const cur = rows[0] || null;
      if (!cur || cur.status !== "PENDING") return { claimed: false, row: cur };
      const debit = await tx.query(`SELECT id FROM transactions WHERE id = $1::text`, [txIdFor(cur)]);
      if (debit.length > 0) return { claimed: false, row: cur, debitExists: true };
      const upd = await tx.query(
        `UPDATE card_authorizations SET status = 'REVERSAL_PENDING', error = $2::text, updated_at = now()
          WHERE id = $1::text AND status = 'PENDING'
          RETURNING *`,
        [id, reason]
      );
      return upd.length === 1 ? { claimed: true, row: upd[0] } : { claimed: false, row: cur };
    }, txOpts(deadline));
  }

  // The real outcome cannot be determined right now: leave the row PENDING (with an
  // error note when the DB still answers) for recoverCardAuthorizations; never reverse.
  async function outcomeUnknown(row, code, deadline) {
    try {
      await q(
        `UPDATE card_authorizations SET error = $2::text WHERE id = $1::text AND status = 'PENDING'`,
        [row.id, code],
        deadline
      );
    } catch {
      /* the DB is unreachable: the row stays PENDING without the note */
    }
    log.error("authorization outcome unknown; left PENDING for recovery", { id: row.id, rrn: row.rrn, code });
    throw httpError(503, OUTCOME_UNKNOWN_MESSAGE, { code: "CARD_AUTH_OUTCOME_UNKNOWN", id: row.id });
  }

  // Claim the row for reversal, then reverse; never reverses a row someone else settled.
  async function claimAndReverse(row, pan, expiry, opts, deadline, networkDeadline) {
    let claim;
    try {
      claim = await claimForReversal(row.id, opts.reason, deadline);
    } catch {
      return outcomeUnknown(row, opts.unknownCode || "CLAIM_FAILED", deadline);
    }
    if (claim.debitExists) return outcomeUnknown(row, "DEBIT_WITHOUT_APPROVAL", deadline);
    if (!claim.claimed) {
      log.warn("authorization not reversed: no longer pending", { id: row.id, status: claim.row && claim.row.status });
      return settled(claim.row, { replayed: false });
    }
    const claimedRow = claim.row;
    const rev = await issuer.reverse({
      pan,
      amountMinor: Number(claimedRow.amount_vnd),
      stan: claimedRow.stan,
      rrn: claimedRow.rrn,
      expiry,
      ...originalIds(claimedRow),
      deadline: networkDeadline
    });
    const status = rev.reversed ? "REVERSED" : "REVERSAL_PENDING";
    log.warn("authorization reversal", {
      id: claimedRow.id,
      rrn: claimedRow.rrn,
      reason: opts.reason,
      status,
      reversal_attempts: rev.attempts,
      reversal_rc: rev.responseCode || null,
      deadline_exceeded: Boolean(rev.deadlineExceeded)
    });
    return finalize(
      claimedRow.id,
      {
        status,
        responseCode: opts.responseCode,
        authCode: opts.authCode,
        reversalAttempts: rev.attempts,
        reversalResponseCode: rev.responseCode || null,
        error: opts.reason
      },
      opts.httpStatus,
      status === "REVERSAL_PENDING" ? REVERSAL_PENDING_MESSAGE : opts.message,
      "REVERSAL_PENDING",
      deadline
    );
  }

  // Commit an approved authorization: debit + Transaction + card spent + APPROVED,
  // atomically. The authorization row is locked first (FOR UPDATE) so a concurrent
  // claimForReversal waits for this transaction's real outcome.
  async function commitApproval(row, card, description, authCode, deadline) {
    const txId = txIdFor(row);
    return db.transaction(async (tx) => {
      const locked = await tx.query(
        `SELECT status FROM card_authorizations WHERE id = $1::text FOR UPDATE`,
        [row.id]
      );
      if (!locked[0] || locked[0].status !== "PENDING") {
        throw new LocalCommitError("STATE", "Authorization is no longer pending");
      }
      const amount = String(row.amount_vnd);
      // The Transaction row is VND-only: never debit a foreign-currency account.
      const debit = await tx.query(
        `UPDATE accounts
            SET balance = balance - $1::numeric, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2::text AND user_id = $3::text AND currency = 'VND' AND balance >= $1::numeric
          RETURNING id, currency`,
        [amount, card.account_id, row.user_id]
      );
      if (debit.length !== 1) {
        const acct = await tx.query(`SELECT currency FROM accounts WHERE id = $1::text AND user_id = $2::text`, [
          card.account_id,
          row.user_id
        ]);
        if (acct[0] && acct[0].currency !== "VND") {
          throw new LocalCommitError("ACCOUNT_CURRENCY", "Account is not a VND account");
        }
        throw new LocalCommitError("INSUFFICIENT_FUNDS", "Insufficient local balance");
      }
      const spent = await tx.query(
        `UPDATE cards
            SET spent = spent + $1::numeric, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2::text AND user_id = $3::text AND is_frozen = false
            AND (limit_amount <= 0 OR spent + $1::numeric <= limit_amount)
          RETURNING id`,
        [amount, card.id, row.user_id]
      );
      if (spent.length !== 1) throw new LocalCommitError("CARD_LIMIT", "Card is frozen or over its spending limit");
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
    }, txOpts(deadline));
  }

  const LOCAL_FAILURE_MESSAGES = {
    INSUFFICIENT_FUNDS: "Số dư tài khoản không đủ; giao dịch thẻ đã được hoàn (reversal).",
    ACCOUNT_CURRENCY: "Tài khoản liên kết không phải tài khoản VND; giao dịch thẻ đã được hoàn (reversal)."
  };

  /**
   * @returns {Promise<{httpStatus:number, body:object, replayed:boolean}>}
   */
  async function authorize({ userId, cardId, idempotencyKey, body, startedAt }) {
    if (!enabled) throw httpError(503, "card network unavailable");
    // The budget starts at request entry (auth middleware, body parsing included).
    const start = Number.isFinite(startedAt) ? Math.min(startedAt, clock()) : clock();
    const deadline = start + t.deadlineMs;
    const networkDeadline = deadline - t.dbReserveMs;
    // Key and body are validated before any query touches the DB.
    const keyHash = hashIdempotencyKey(validateCardIdempotencyKey(idempotencyKey));
    const v = validateAuthorizeBody(body);
    const requestHash = requestHashFor(cardId, v);
    const panLast4 = v.pan.slice(-4);

    const existing = await preNetwork(deadline, () => findByIdempotencyKey(userId, keyHash, deadline));
    if (existing) return replayOrConflict(existing, requestHash);

    const cards = await preNetwork(deadline, () => q(
      `SELECT c.id, c.user_id, c.account_id, c.last4, c.is_frozen, c.limit_amount::text AS limit_amount,
              c.spent::text AS spent, a.balance::text AS balance, a.currency AS account_currency
         FROM cards c JOIN accounts a ON a.id = c.account_id AND a.user_id = c.user_id
        WHERE c.id = $1::text AND c.user_id = $2::text`,
      [cardId, userId],
      deadline
    ));
    const card = cards[0];
    // These refusals depend only on the card itself (not on money a concurrent request
    // with the same key could move), so they are answered before the key is claimed.
    if (!card) throw httpError(404, "Card not found");
    if (card.is_frozen) throw httpError(403, "Card is frozen");
    // A card row without last4 (nullable legacy column) matches no PAN: refuse instead of accepting any card.
    if (card.last4 !== panLast4) throw httpError(422, "Card number does not match this card");
    // Amounts are VND and the Transaction row is VND: refuse before any network hold.
    if (card.account_currency !== "VND") {
      throw httpError(422, "Card payments are only supported on VND accounts", { code: "ACCOUNT_CURRENCY" });
    }

    // Not enough time left to write the PENDING row, call the network and still write
    // the result: refuse now, before anything is held.
    if (networkDeadline - clock() < t.minNetworkMs + t.minDbTxMs) throw deadlineError();

    // A sleeping network is woken before the key is claimed and before any money message: if it does not answer in
    // time nothing was sent or stored, and the same key can simply be used again.
    const wakeDeadline = networkDeadline - t.minNetworkMs - 2 * t.minDbTxMs;
    if (issuer.wake && !(await issuer.wake({ deadline: wakeDeadline }))) {
      throw httpError(503, NETWORK_WAKING_MESSAGE, { code: "CARD_NETWORK_WAKING" });
    }

    // Claim the Idempotency-Key atomically (write-ahead PENDING row) BEFORE the balance
    // and limit pre-checks: a request that loses the claim replays the winner's stored
    // result (409 while it is in flight) and never answers from balances the winner may
    // already have debited. The terminal and merchant ids sent to the network are
    // stored with the row so a reversal (also by recovery) matches the original.
    const terminalId = (issuer.config && issuer.config.terminalId) || null;
    const merchantId = (issuer.config && issuer.config.merchantId) || null;
    let row = null;
    for (let attempt = 0; attempt < 3 && !row; attempt++) {
      let inserted;
      try {
        inserted = await preNetwork(deadline, () => q(
          `INSERT INTO card_authorizations
             (id, user_id, card_id, account_id, rrn, stan, amount_vnd, currency, status, pan_last4, idempotency_key, request_hash,
              terminal_id, merchant_id)
           VALUES ($1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::bigint, 'VND', 'PENDING', $8::text, $9::text, $10::text,
                   $11::text, $12::text)
           ON CONFLICT ON CONSTRAINT card_authorizations_user_idem_key DO NOTHING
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
            keyHash,
            requestHash,
            terminalId,
            merchantId
          ],
          deadline
        ));
      } catch (err) {
        // RRN collision (the only other unique constraint): retry with a new RRN.
        if (!isUniqueViolation(err)) throw err;
        inserted = [];
      }
      if (inserted.length === 1) {
        row = inserted[0];
        break;
      }
      // The key is taken: a concurrent request with the same key won the claim.
      const raced = await preNetwork(deadline, () => findByIdempotencyKey(userId, keyHash, deadline));
      if (raced) return replayOrConflict(raced, requestHash);
    }
    if (!row) throw httpError(503, "Could not allocate a unique RRN; retry");

    // Pre-checks avoid placing a network hold we already know we cannot settle (they
    // are re-checked atomically after approval, commitApproval). They run only for the
    // request that owns the key; a refusal is stored on the claimed row and replayed.
    const limit = Number(card.limit_amount);
    const precheck = Number(card.balance) < v.amountVnd
      ? { code: "LOCAL_INSUFFICIENT_FUNDS", message: "Insufficient balance" }
      : limit > 0 && Number(card.spent) + v.amountVnd > limit
        ? { code: "CARD_LIMIT", message: "Card spending limit exceeded" }
        : null;
    if (precheck) {
      return finalize(row.id, { status: "ERROR", error: precheck.code }, 402, precheck, "PENDING", deadline);
    }

    log.info("authorization start", {
      id: row.id,
      user_id: userId,
      card_id: card.id,
      pan: maskPan(v.pan),
      rrn: row.rrn,
      stan: row.stan,
      amount_vnd: v.amountVnd
    });

    // The DB calls above may have eaten the network's share: never start an
    // authorization that could not get an answer in time (nothing is sent).
    const result = networkDeadline - clock() < t.minNetworkMs
      ? { outcome: "DEADLINE", sent: false }
      : await issuer.authorize({
        pan: v.pan,
        amountMinor: v.amountVnd,
        stan: row.stan,
        rrn: row.rrn,
        expiry: v.expiry,
        ...originalIds(row),
        deadline: networkDeadline
      });

    if (result.outcome === "RESPONSE" && result.approved) {
      try {
        return await commitApproval(row, card, v.description, result.authCode, deadline);
      } catch (err) {
        const local = err instanceof LocalCommitError;
        log.error("approved authorization could not be committed locally", {
          id: row.id,
          rrn: row.rrn,
          local_code: local ? err.localCode : "DB_ERROR"
        });
        // Whatever the error says, the commit may have happened (lost COMMIT reply):
        // claimAndReverse re-reads the row under a lock and only reverses a row still
        // PENDING with no Transaction; an APPROVED row is returned as approved; if the
        // row cannot be read, it stays PENDING for the recovery job.
        return claimAndReverse(
          row,
          v.pan,
          v.expiry,
          {
            reason: local ? err.localCode : "LOCAL_COMMIT_FAILED",
            unknownCode: "COMMIT_OUTCOME_UNKNOWN",
            responseCode: "00",
            authCode: result.authCode,
            httpStatus: local ? 402 : 500,
            message: local
              ? (LOCAL_FAILURE_MESSAGES[err.localCode] ||
                "Không thể hoàn tất thanh toán thẻ; giao dịch đã được hoàn (reversal).")
              : "Lỗi hệ thống khi ghi sổ; giao dịch thẻ đã được hoàn (reversal)."
          },
          deadline,
          networkDeadline
        );
      }
    }

    if (result.outcome === "RESPONSE") {
      return finalize(
        row.id,
        { status: "DECLINED", responseCode: result.responseCode, authCode: null },
        402,
        declineMessage(result.responseCode),
        "PENDING",
        deadline
      );
    }

    if (result.outcome === "REJECTED" || !result.sent) {
      // The simulator refused the input before any ISO exchange, or nothing was sent
      // at all (deadline already reached): nothing is held.
      const sentNothing = !result.sent;
      return finalize(
        row.id,
        { status: "ERROR", error: sentNothing ? "NOT_SENT_DEADLINE" : `NETWORK_REJECTED_${result.httpStatus}` },
        sentNothing ? 503 : 502,
        sentNothing ? "Mạng thẻ tạm thời không khả dụng." : "Mạng thẻ từ chối yêu cầu.",
        "PENDING",
        deadline
      );
    }

    // TIMEOUT / NETWORK_ERROR / SERVER_ERROR / UNEXPECTED_STATUS / INVALID_RESPONSE:
    // outcome unknown -> reverse.
    return claimAndReverse(
      row,
      v.pan,
      v.expiry,
      {
        reason: result.outcome,
        unknownCode: "REVERSAL_CLAIM_FAILED",
        responseCode: null,
        authCode: null,
        httpStatus: 504,
        message: "Mạng thẻ không phản hồi kịp; giao dịch đã được gửi lệnh hoàn (reversal)."
      },
      deadline,
      networkDeadline
    );
  }

  const RECOVERY_DEFAULT_STATUS = { APPROVED: 201, REVERSED: 504, DECLINED: 402, ERROR: 502 };
  const RECOVERY_MESSAGES = {
    APPROVED: "Thanh toán thẻ thành công.",
    REVERSED: "Giao dịch thẻ không hoàn tất và đã được hoàn (reversal).",
    ERROR: "Giao dịch thẻ không được mạng thẻ ghi nhận."
  };

  // Final write for a claimed row: only while it is still RECOVERING under our lease
  // (a lost lease is an error, so the sweep counts the row as skipped).
  async function finalizeRecovered(row, token, fields, deadline) {
    const keep = row.http_status != null && fields.status !== "APPROVED";
    const httpStatus = keep ? Number(row.http_status) : RECOVERY_DEFAULT_STATUS[fields.status];
    // The stored status code is kept for a replay, but not the "reversal not confirmed yet" text once the row
    // has settled (it would contradict the new status).
    const storedMessage = keep && row.response_body && row.response_body.message;
    const keptMessage = storedMessage === REVERSAL_PENDING_MESSAGE ? null : storedMessage;
    const message = fields.status === "DECLINED"
      ? declineMessage(fields.responseCode)
      : keptMessage || RECOVERY_MESSAGES[fields.status];
    const res = await finalize(row.id, fields, httpStatus, message, "RECOVERING", deadline, token);
    if (res && res.stale) throw httpError(409, "recovery lease lost");
    return res;
  }

  // Not confirmed yet: REVERSAL_PENDING (stored status code kept; a stored body gets the fixed
  // REVERSAL_PENDING message) so the next sweep tries again. Swallows "already moved on"
  // (lease lost to another sweeper).
  async function keepReversalPending(row, token, rev, deadline) {
    await finalize(
      row.id,
      {
        status: "REVERSAL_PENDING",
        reversalAttempts: rev.attempts,
        reversalResponseCode: rev.responseCode || null,
        error: row.error || "RECOVERY_REVERSAL_UNCONFIRMED"
      },
      null,
      REVERSAL_PENDING_MESSAGE,
      "RECOVERING",
      deadline,
      token
    ).catch((err) => {
      if (!(err && err.statusCode === 409)) throw err;
    });
    return "pending";
  }

  function manual(row, what, st) {
    log.error(`recovery: ${what}; left for manual reconciliation`, {
      id: row.id,
      rrn: row.rrn,
      state: st && st.state,
      detail: (st && st.detail) || null
    });
    return "skipped";
  }

  // `row` is RECOVERING under `token` (claimed under a row lock before this runs), so no
  // request can approve/debit it meanwhile (commitApproval requires PENDING). A row
  // this function does not finalize stays claimed and is released (status restored)
  // by the sweep's final release.
  async function recoverOne(row, token, deadline, networkDeadline) {
    const st = await issuer.status({ rrn: row.rrn, stan: row.stan, deadline: networkDeadline });
    if (st.outcome !== "RESPONSE") return "skipped";
    const amount = Number(row.amount_vnd);
    if (st.state !== "unknown" && (st.amountMinor !== amount || st.currency !== CURRENCY_VND)) {
      return manual(row, "network amount/currency differs from the local row", st);
    }
    if (st.state === "unknown" && st.detail === "stan_mismatch") {
      return manual(row, "the network knows this RRN with another STAN", st);
    }
    const debit = await q(`SELECT id FROM transactions WHERE id = $1::text`, [txIdFor(row)], deadline);
    const debited = debit.length > 0;

    if (st.state === "held" && debited) {
      await finalizeRecovered(
        row,
        token,
        { status: "APPROVED", responseCode: "00", transactionId: txIdFor(row), error: "RECOVERED_APPROVED" },
        deadline
      );
      return "approved";
    }
    // Debited locally but the network holds nothing: never auto-correct money.
    if (debited) return manual(row, "local debit without a network hold", st);

    if (st.state === "reversed") {
      await finalizeRecovered(row, token, { status: "REVERSED", error: row.error || "RECOVERED" }, deadline);
      return "reversed";
    }
    if (st.state === "declined") {
      await finalizeRecovered(
        row,
        token,
        { status: "DECLINED", responseCode: st.responseCode, error: row.error || "RECOVERED" },
        deadline
      );
      return "declined";
    }

    // held (release the hold) or unknown (the network never saw this RRN: a PAN-less
    // reversal makes it remember the RRN, 25, so a late copy of the authorization is
    // refused). PAN-less: same RRN/STAN/amount/currency/terminal/merchant.
    const rev = await issuer.reverse({
      amountMinor: amount,
      stan: row.stan,
      rrn: row.rrn,
      ...originalIds(row),
      deadline: networkDeadline
    });
    const fields = {
      reversalAttempts: rev.attempts,
      reversalResponseCode: rev.responseCode || null,
      error: row.error || "RECOVERED"
    };
    // Only a confirmed outcome (00 = released, 25 = RRN recorded, nothing held) settles
    // the row; anything else (no time to send, retries exhausted, 12) keeps it open.
    if (!rev.reversed) return keepReversalPending(row, token, rev, deadline);
    if (st.state === "unknown" && rev.responseCode === "25") {
      await finalizeRecovered(row, token, { ...fields, status: "ERROR", error: "NOT_SEEN_BY_NETWORK" }, deadline);
      return "error";
    }
    await finalizeRecovered(row, token, { ...fields, status: "REVERSED" }, deadline);
    return "reversed";
  }

  /**
   * Bounded sweeper for authorizations a request could not finish (process died after
   * the hold, commit outcome unknown, reversal not acknowledged before the deadline).
   * Runs from the outbox dispatcher (scheduled) and from POST /api/internal/cards/recover.
   *
   * 1. Claims up to `limit` rows in ONE locked statement: PENDING / REVERSAL_PENDING
   *    rows untouched for max(olderThanMs, 60 s), plus RECOVERING rows whose lease
   *    expired -> RECOVERING with this sweep's token (FOR UPDATE SKIP LOCKED, so a row
   *    whose approval is committing right now is skipped, and an approval that comes
   *    later finds the row no longer PENDING and cannot debit).
   * 2. Per row: POST /status {rrn, stan} (answer checked: RRN/STAN echo, amount,
   *    currency, state/code consistency) and
   *      held + local debit  -> APPROVED (reconcile)
   *      held, no debit      -> PAN-less reversal: 00/25 -> REVERSED, else REVERSAL_PENDING
   *      unknown             -> PAN-less reversal: 25 -> ERROR, 00 -> REVERSED, else REVERSAL_PENDING
   *      reversed -> REVERSED;  declined -> DECLINED
   *      unreadable / mismatching answer -> untouched (manual reconciliation logged)
   * 3. Rows it did not settle get their previous status back.
   * A settled row carries an HTTP status + stored response, so a retry with the same
   * Idempotency-Key replays it instead of answering 409.
   *
   * @param {object} [opts]
   * @param {number} [opts.olderThanMs]  minimum row age (never below 60 s)
   * @param {number} [opts.limit]        rows per sweep (1..100)
   * @param {number} [opts.budgetMs]     total time for this sweep (<= the request deadline)
   */
  async function recoverCardAuthorizations({ olderThanMs = MIN_RECOVERY_AGE_MS, limit = 20, budgetMs } = {}) {
    if (!enabled) throw httpError(503, "card network unavailable");
    const minAge = Math.max(MIN_RECOVERY_AGE_MS, 2 * t.deadlineMs);
    const older = Math.max(minAge, Math.min(parseNonNegInt(olderThanMs, minAge), 7 * 24 * 3600 * 1000));
    const max = Math.max(1, Math.min(parseNonNegInt(limit, 20) || 20, 100));
    const budget = Math.max(1, Math.min(t.deadlineMs, Number.isFinite(budgetMs) ? budgetMs : t.deadlineMs));
    const deadline = clock() + budget;
    const networkDeadline = deadline - Math.min(t.dbReserveMs, Math.floor(budget / 3));
    const token = `rcv_${crypto.randomUUID()}`;
    const rows = await q(
      `UPDATE card_authorizations
          SET recovery_prev_status = CASE WHEN status = 'RECOVERING' THEN recovery_prev_status ELSE status END,
              status = 'RECOVERING',
              recovery_token = $3::text,
              recovery_lease_until = now() + ($4::int * interval '1 millisecond'),
              updated_at = now()
        WHERE id IN (
          SELECT id FROM card_authorizations
           WHERE (status IN ('PENDING', 'REVERSAL_PENDING')
                  AND updated_at <= now() - ($1::int * interval '1 millisecond'))
              OR (status = 'RECOVERING' AND recovery_lease_until <= now())
           ORDER BY updated_at
           LIMIT $2::int
           FOR UPDATE SKIP LOCKED)
          AND (status IN ('PENDING', 'REVERSAL_PENDING')
               OR (status = 'RECOVERING' AND recovery_lease_until <= now()))
        RETURNING *`,
      [older, max, token, RECOVERY_LEASE_MS],
      deadline
    );
    const summary = { scanned: rows.length, approved: 0, reversed: 0, declined: 0, error: 0, pending: 0, skipped: 0 };
    try {
      for (const row of rows) {
        if (networkDeadline - clock() < t.minNetworkMs) {
          summary.skipped++;
          continue;
        }
        try {
          summary[await recoverOne(row, token, deadline, networkDeadline)]++;
        } catch (err) {
          log.error("recovery failed for a row", { id: row.id, rrn: row.rrn, code: err && (err.statusCode || err.code || err.name) });
          summary.skipped++;
        }
      }
    } finally {
      // Give every row this sweep did not settle its previous status back (a failure
      // here only delays it until the lease expires).
      if (rows.length > 0) {
        try {
          await q(
            `UPDATE card_authorizations
                SET status = recovery_prev_status, recovery_token = NULL, recovery_lease_until = NULL,
                    recovery_prev_status = NULL, updated_at = now()
              WHERE recovery_token = $1::text AND status = 'RECOVERING'`,
            [token],
            deadline
          );
        } catch (err) {
          log.error("recovery: releasing unsettled rows failed; they wait for the lease to expire", {
            code: err && (err.code || err.name)
          });
        }
      }
    }
    log.info("card authorization recovery", summary);
    return summary;
  }

  return { enabled, reason: issuer && issuer.reason, authorize, recoverCardAuthorizations };
}

/**
 * Bound Prisma interactive-transaction options by a time budget: maxWait gets at most
 * a third of it and timeout the rest, each never above the configured values.
 */
function boundTxOptions(base = {}, budgetMs) {
  if (!Number.isFinite(budgetMs)) return base;
  const budget = Math.max(2, Math.floor(budgetMs));
  const maxWait = Math.max(1, Math.min(base.maxWait ?? 2000, Math.floor(budget / 3)));
  const timeout = Math.max(1, Math.min(base.timeout ?? 5000, budget - maxWait));
  return { ...base, maxWait, timeout };
}

// Inside a transaction, cap every statement (and so a slow or locked query) at the
// transaction's own timeout on the server side too.
async function setStatementTimeout(tx, timeoutMs) {
  await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
}

/**
 * Adapter over a Prisma client (raw parameterised SQL). With {timeoutMs}, a query or a
 * transaction gets a connection wait (maxWait) + timeout bounded by it, and
 * SET LOCAL statement_timeout so the database itself stops a slow statement.
 */
function prismaDbAdapter(prisma, txOptions) {
  const wrap = (client) => ({
    query: (sql, params = []) => client.$queryRawUnsafe(sql, ...params)
  });
  const run = (fn, opts = {}) => {
    const bounded = boundTxOptions(txOptions, opts.timeoutMs);
    return prisma.$transaction(async (tx) => {
      if (Number.isFinite(opts.timeoutMs)) await setStatementTimeout(tx, bounded.timeout);
      return fn(tx);
    }, bounded);
  };
  return {
    query: (sql, params = [], opts = {}) => (Number.isFinite(opts.timeoutMs)
      ? run((tx) => tx.$queryRawUnsafe(sql, ...params), opts)
      : prisma.$queryRawUnsafe(sql, ...params)),
    transaction: (fn, opts = {}) => run((tx) => fn(wrap(tx)), opts)
  };
}

/** Adapter over a PGlite (or node-postgres-like) database (timeouts are ignored). */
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
  REVERSAL_PENDING_MESSAGE,
  TIMING_DEFAULTS,
  MIN_RECOVERY_AGE_MS,
  RECOVERY_LEASE_MS,
  isDbTimeout,
  declineMessage,
  luhnValid,
  containsCardNumberLike,
  validateAuthorizeBody,
  validateCardIdempotencyKey,
  hashIdempotencyKey,
  txIdFor,
  boundTxOptions,
  resolveTiming,
  authLookupBudgetMs,
  createCardAuthService,
  prismaDbAdapter,
  pgliteDbAdapter
};
