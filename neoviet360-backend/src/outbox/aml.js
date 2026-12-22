"use strict";
/**
 * Link to the AML monitoring service (repo aml-cycle-detection, contract docs/INTEGRATION.md).
 *
 * A posted transfer enqueues one `aml.transaction` outbox event in the posting's own database
 * transaction. The dispatcher sends due events in batches to `POST {AML_API_URL}/api/v1/transactions`
 * with the tenant API key and a deterministic Idempotency-Key, so a resent batch is a replay, never a
 * second copy. AML never blocks or slows a transfer.
 */
const crypto = require("node:crypto");
const outbox = require("./outbox");
const { outgoingHeaders } = require("../observability/context");

const TOPIC = "aml.transaction";
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const NAMESPACE = "8f3c1e2a-5b7d-4e9a-a1c4-2d6f0b9e7a31";

/** RFC 4122 version-5 UUID (SHA-1, namespaced). */
function uuidv5(name, namespace = NAMESPACE) {
  const ns = Buffer.from(namespace.replace(/-/g, ""), "hex");
  const hash = crypto.createHash("sha1").update(Buffer.concat([ns, Buffer.from(String(name), "utf8")])).digest();
  const b = hash.subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Whole-second ISO time with the explicit +07:00 offset the AML contract asks for. */
function vnTimestamp(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) throw new Error("invalid transaction time");
  const local = new Date(Math.floor(d.getTime() / 1000) * 1000 + VN_OFFSET_MS);
  return local.toISOString().replace(/\.\d{3}Z$/, "+07:00");
}

/** Amount as a decimal string with at most 4 decimals (the contract rejects floats that lose precision). */
function decimalString(amount) {
  const s = typeof amount === "object" && amount !== null && typeof amount.toFixed === "function"
    ? amount.toFixed(4)
    : Number(amount).toFixed(4);
  if (!/^\d+(\.\d+)?$/.test(s) || Number(s) <= 0) throw new Error("AML amounts must be positive");
  return s.replace(/\.?0+$/, "") || "0";
}

/** One AML row for a completed transfer. Account numbers identify accounts; no card data is ever sent. */
function transferRow({ transaction, from, to, counterpartyName }) {
  const row = {
    external_id: `nv-tx-${transaction.id}`,
    ts: vnTimestamp(transaction.createdAt || new Date()),
    from_account: String(from.accountNumber),
    to_account: String(to.accountNumber),
    amount: decimalString(transaction.amount),
    currency: String(transaction.currency || "VND").toUpperCase(),
    payment_format: "Wire", // instant interbank transfer (INTEGRATION.md section 5)
  };
  if (counterpartyName) row.counterparty_name = String(counterpartyName).slice(0, 300);
  return row;
}

/**
 * One AML row for money received on a merchant's account (SePay bank event). The bank notification does
 * not identify the payer, so each receipt gets its own `ext:<bank event id>` payer id: one shared
 * "external" account would look like a fan-in hub to the AML detectors.
 */
function receiptRow({ bankEvent, merchant }) {
  return {
    external_id: `nv-be-${bankEvent.id}`,
    ts: vnTimestamp(bankEvent.receivedAt || bankEvent.createdAt || new Date()),
    from_account: `ext:${bankEvent.id}`,
    to_account: String(merchant.accountNumber),
    amount: decimalString(String(bankEvent.amountVnd)),
    currency: "VND",
    payment_format: "Wire",
  };
}

/** Only real bank notifications are monitored; simulator/demo receipts never reach the AML tenant. */
const MONITORED_PROVIDERS = new Set(["SEPAY"]);

async function enqueueReceipt(db, parts) {
  if (!MONITORED_PROVIDERS.has(String(parts.bankEvent.provider || ""))) return false;
  return outbox.enqueue(db, {
    topic: TOPIC,
    aggregateId: parts.bankEvent.id,
    payload: { row: receiptRow(parts) },
    idempotencyKey: `bank-event:${parts.bankEvent.id}`,
  });
}

/** Enqueue inside the posting transaction (`db` is the transaction, e.g. outbox.fromPrisma(tx)). */
async function enqueueTransfer(db, parts) {
  const row = transferRow(parts);
  return outbox.enqueue(db, {
    topic: TOPIC,
    aggregateId: parts.transaction.id,
    payload: { row },
    idempotencyKey: `transfer:${parts.transaction.id}`,
  });
}

function amlConfig(env = process.env) {
  const apiUrl = String(env.AML_API_URL || "").trim().replace(/\/+$/, "");
  const apiKey = String(env.AML_API_KEY || "").trim();
  return apiUrl && apiKey ? { apiUrl, apiKey } : null;
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * A 200/201 counts only when the body is the AML ingest result for these rows: a JSON object with a
 * `batch_id` and integer `row_count` equal to the rows sent. A proxy or captive page answering 200 with HTML
 * must never mark events delivered.
 */
function acknowledged(body, rowsSent) {
  return Boolean(body) && typeof body === "object" && typeof body.batch_id === "string" && body.batch_id.length > 0
    && Number.isInteger(body.row_count) && body.row_count === rowsSent;
}

/**
 * Dispatcher handler. Each event is sent as its own one-row batch whose Idempotency-Key is derived from the
 * event alone, so every resend of an event is an exact replay of the same request (200 from the AML
 * service), however the dispatcher groups events between attempts. 200/201 count only with a valid
 * acknowledgement; anything else fails the event for a retry with backoff. After a transport error or a
 * retryable status the rest of the lease is failed too, instead of hammering an unavailable service.
 */
function makeAmlHandler({ apiUrl, apiKey, fetchFn = fetch, timeoutMs = 8_000, budgetMs = 18_000, deadline, now = Date.now, onResult } = {}) {
  if (!apiUrl || !apiKey) throw new Error("AML link is not configured (AML_API_URL, AML_API_KEY)");
  async function sendOne(e, limitMs) {
    const idempotencyKey = uuidv5(`event:${e.idempotency_key}`);
    const controller = new AbortController();
    // The timer covers the whole exchange, body included: a server that sends headers and then stalls the body
    // must not hold the request past its limit.
    const timer = setTimeout(() => controller.abort(), limitMs);
    let resp;
    let body = null;
    let text = "";
    try {
      resp = await fetchFn(`${apiUrl}/api/v1/transactions`, {
        method: "POST",
        // traceparent / x-request-id join the AML ingest to the dispatcher request's trace ({} outside a request).
        headers: outgoingHeaders({ "Content-Type": "application/json", "X-API-Key": apiKey, "Idempotency-Key": idempotencyKey }),
        body: JSON.stringify({ transactions: [e.payload.row] }),
        redirect: "manual", // a redirect is never an acknowledgement
        signal: controller.signal,
      });
      if (resp.status === 200 || resp.status === 201) body = await resp.json().catch(() => null);
      else text = await resp.text().catch(() => "");
    } finally {
      clearTimeout(timer);
    }
    if (resp.status === 200 || resp.status === 201) {
      if (!acknowledged(body, 1)) {
        return { ok: false, retryable: true, error: new Error(`AML answered HTTP ${resp.status} without a valid ingest acknowledgement`) };
      }
      if (onResult) await onResult({ event: e, body, idempotencyKey });
      return { ok: true };
    }
    const retryable = RETRYABLE.has(resp.status) || (resp.status >= 300 && resp.status < 400);
    return { ok: false, retryable, error: new Error(`AML ${retryable ? "retryable" : "rejected"} HTTP ${resp.status}: ${text.slice(0, 300)}`) };
  }
  // The whole call must fit in the serverless limit (30 s on Vercel): stop starting new requests once the
  // budget is spent and give the rest back untried (deferred, no attempt spent).
  return async function deliver(events) {
    // `deadline()` is the dispatcher's overall limit (shared with the other topics), when given.
    const until = Math.min(now() + budgetMs, typeof deadline === "function" ? deadline() : Infinity);
    const delivered = [];
    const failed = [];
    const deferred = [];
    for (let i = 0; i < events.length; i += 1) {
      // Measured right before each request (nothing is awaited between this and the call), never reused.
      const remaining = until - now();
      if (remaining < 1_000) { deferred.push(...events.slice(i).map((e) => e.id)); break; }
      let out;
      try {
        out = await sendOne(events[i], Math.min(timeoutMs, remaining));
      } catch (err) {
        out = { ok: false, retryable: true, error: err };
      }
      if (out.ok) { delivered.push(events[i].id); continue; }
      failed.push({ id: events[i].id, error: out.error });
      if (out.retryable) {
        // The service is unavailable: the events not tried yet keep their attempts.
        deferred.push(...events.slice(i + 1).map((e) => e.id));
        break;
      }
    }
    return { delivered, failed, deferred };
  };
}

module.exports = { TOPIC, uuidv5, vnTimestamp, decimalString, transferRow, enqueueTransfer, receiptRow, enqueueReceipt, amlConfig, makeAmlHandler, acknowledged };
