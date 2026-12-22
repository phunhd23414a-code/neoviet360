"use strict";
/**
 * Transactional outbox.
 *
 * Writers call `enqueue(tx, event)` inside the same database transaction that posts the ledger, so an
 * event exists exactly when the money movement committed. A dispatcher later leases due events with
 * `FOR UPDATE SKIP LOCKED` (safe to run concurrently), hands them to the topic's handler and records the
 * outcome. Delivery is at least once: receivers dedupe on the event's idempotency key.
 *
 * Every function takes a small `db` with `query(sql, params) -> rows`. `fromPrisma` adapts a Prisma
 * client or transaction; tests pass an in-process PGlite adapter.
 */
const crypto = require("node:crypto");

const TOPICS = Object.freeze(["aml.transaction", "merchant.webhook"]);
const DEFAULTS = Object.freeze({
  batchSize: 50,
  leaseMs: 60_000,
  maxAttempts: 12,
  baseDelayMs: 60_000, // 1 min, doubling ...
  maxDelayMs: 6 * 60 * 60_000, // ... capped at 6 h
});

function fromPrisma(prisma) {
  return { query: (sql, params = []) => prisma.$queryRawUnsafe(sql, ...params) };
}

function assertTopic(topic) {
  if (!TOPICS.includes(topic)) throw new Error(`unknown outbox topic: ${topic}`);
}

/** Insert one event; a repeated (topic, idempotencyKey) is ignored. Returns true when inserted. */
async function enqueue(db, { topic, aggregateId, payload, idempotencyKey }) {
  assertTopic(topic);
  if (!aggregateId || !idempotencyKey) throw new Error("aggregateId and idempotencyKey are required");
  const rows = await db.query(
    `INSERT INTO outbox_events (topic, aggregate_id, payload, idempotency_key)
     VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (topic, idempotency_key) DO NOTHING
     RETURNING id`,
    [topic, String(aggregateId), JSON.stringify(payload ?? {}), String(idempotencyKey)]
  );
  return rows.length === 1;
}

/** Exponential backoff with +-20% jitter; `attempt` counts from 1. */
function backoffMs(attempt, { baseDelayMs = DEFAULTS.baseDelayMs, maxDelayMs = DEFAULTS.maxDelayMs, rng = Math.random } = {}) {
  const raw = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.8 + 0.4 * rng();
  return Math.round(Math.min(maxDelayMs, raw * jitter));
}

/**
 * Lease up to `batchSize` due events of a topic: pending ones whose time has come, and leased ones whose
 * lease expired (a dispatcher that died). Each lease gets a fresh token so a late worker cannot complete
 * an event another worker now owns.
 */
async function lease(db, topic, { batchSize = DEFAULTS.batchSize, leaseMs = DEFAULTS.leaseMs } = {}) {
  assertTopic(topic);
  const token = crypto.randomUUID();
  const rows = await db.query(
    `UPDATE outbox_events o
        SET status = 'leased',
            lease_token = $3,
            leased_until = now() + ($4::int * interval '1 millisecond'),
            attempts = o.attempts + 1
      WHERE o.id IN (
            SELECT id FROM outbox_events
             WHERE topic = $1
               AND ((status = 'pending' AND next_attempt_at <= now())
                 OR (status = 'leased' AND leased_until < now()))
             ORDER BY seq
             LIMIT $2
             FOR UPDATE SKIP LOCKED)
      RETURNING o.id, o.seq, o.topic, o.aggregate_id, o.payload, o.idempotency_key, o.attempts, o.created_at`,
    [topic, batchSize, token, leaseMs]
  );
  rows.sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1)); // RETURNING has no order of its own
  return { token, events: rows };
}

async function markDelivered(db, ids, token) {
  if (!ids.length) return 0;
  const rows = await db.query(
    `UPDATE outbox_events
        SET status = 'delivered', delivered_at = now(), leased_until = NULL, lease_token = NULL, last_error = NULL
      WHERE id = ANY($1::text[]) AND status = 'leased' AND lease_token = $2
      RETURNING id`,
    [ids, token]
  );
  return rows.length;
}

function errorText(error) {
  return String(error && error.message ? error.message : error);
}

/**
 * Record failed attempts of many events in ONE set-based statement: each one backs off, or is dead-lettered once
 * `maxAttempts` is reached. `failures` is `[{ event, error }]`. Guarded by the lease token, like every outcome
 * write. Returns the rows written, `[{ id, status }]`.
 */
async function markFailedMany(db, failures, token, opts = {}) {
  if (!failures.length) return [];
  const maxAttempts = opts.maxAttempts ?? DEFAULTS.maxAttempts;
  const ids = [];
  const errs = [];
  const delays = [];
  const dead = [];
  for (const { event, error } of failures) {
    const isDead = event.attempts >= maxAttempts;
    ids.push(String(event.id));
    errs.push(errorText(error).slice(0, 1000));
    delays.push(isDead ? 0 : backoffMs(event.attempts, opts));
    dead.push(isDead);
  }
  return db.query(
    `UPDATE outbox_events o
        SET status = CASE WHEN f.dead THEN 'dead' ELSE 'pending' END,
            next_attempt_at = now() + (f.delay_ms * interval '1 millisecond'),
            leased_until = NULL, lease_token = NULL,
            last_error = left(f.err, 1000)
       FROM unnest($1::text[], $2::text[], $3::int[], $4::boolean[]) AS f(id, err, delay_ms, dead)
      WHERE o.id = f.id AND o.status = 'leased' AND o.lease_token = $5
      RETURNING o.id, o.status`,
    [ids, errs, delays, dead, token]
  );
}

/** Record one failed attempt: back off, or dead-letter once `maxAttempts` is reached. */
async function markFailed(db, event, token, error, opts = {}) {
  const rows = await markFailedMany(db, [{ event, error }], token, opts);
  return rows[0] || null;
}

/**
 * Give leased events back without counting an attempt (they were never tried, e.g. the batch stopped after
 * the service went down or the time budget ran out). They become due again after `delayMs`.
 */
async function markDeferred(db, ids, token, delayMs = 60_000) {
  if (!ids.length) return 0;
  const rows = await db.query(
    `UPDATE outbox_events
        SET status = 'pending', attempts = GREATEST(attempts - 1, 0),
            next_attempt_at = now() + ($3::int * interval '1 millisecond'),
            leased_until = NULL, lease_token = NULL
      WHERE id = ANY($1::text[]) AND status = 'leased' AND lease_token = $2
      RETURNING id`,
    [ids, token, delayMs]
  );
  return rows.length;
}

/** Put a dead (or delivered, for a deliberate resend) event back in the queue. */
async function replay(db, id) {
  const rows = await db.query(
    `UPDATE outbox_events
        SET status = 'pending', attempts = 0, next_attempt_at = now(), delivered_at = NULL,
            leased_until = NULL, lease_token = NULL, last_error = NULL
      WHERE id = $1 AND status IN ('dead', 'delivered')
      RETURNING id`,
    [id]
  );
  return rows.length === 1;
}

/** Most statements `deliverLeased` runs to record one batch's outcome (see the dispatcher's time reserve). */
const OUTCOME_STATEMENTS = 3;

/**
 * Run `handler(events)` on an already leased batch and record the outcome. The handler returns
 * `{ delivered: [id...], failed: [{ id, error }...], deferred: [id...] }`: deferred events were not tried and
 * go back without spending an attempt; an event it does not mention counts as failed, and a handler that
 * throws fails the whole batch. Returns the counts for the batch.
 */
async function deliverLeased(db, handler, { token, events }, opts = {}) {
  const counts = { leased: events.length, delivered: 0, retried: 0, dead: 0, deferred: 0 };
  if (!events.length) return counts;
  let result;
  try {
    result = (await handler(events)) || {};
  } catch (err) {
    result = { delivered: [], failed: events.map((e) => ({ id: e.id, error: err })) };
  }
  const delivered = new Set(result.delivered || []);
  const deferred = new Set((result.deferred || []).filter((id) => !delivered.has(id)));
  const errors = new Map((result.failed || []).map((f) => [f.id, f.error]));
  // At most three statements whatever the batch size (delivered, deferred, failed), so recording the outcome
  // takes a bounded, predictable time that the dispatcher reserves inside the topic's share.
  counts.delivered = await markDelivered(db, events.filter((e) => delivered.has(e.id)).map((e) => e.id), token);
  counts.deferred = await markDeferred(db, events.filter((e) => deferred.has(e.id)).map((e) => e.id), token, opts.deferMs);
  const failures = events
    .filter((e) => !delivered.has(e.id) && !deferred.has(e.id))
    .map((e) => ({ event: e, error: errors.get(e.id) || "not acknowledged by handler" }));
  for (const out of await markFailedMany(db, failures, token, opts)) {
    if (out.status === "dead") counts.dead += 1;
    else counts.retried += 1;
  }
  return counts;
}

function batchSizeFor(topic, opts) {
  return (opts.batchSizes && opts.batchSizes[topic]) || opts.batchSize;
}

/** Lease one batch of `topic`, honouring per-topic `batchSizes` (else `batchSize`). */
async function leaseFor(db, topic, opts = {}) {
  const batchSize = batchSizeFor(topic, opts);
  return lease(db, topic, { ...opts, ...(batchSize ? { batchSize } : {}) });
}

/** Deliver one leased batch per topic (see `deliverLeased`). Returns per-topic counts. */
async function dispatch(db, handlers, opts = {}) {
  const summary = {};
  for (const topic of Object.keys(handlers)) {
    assertTopic(topic);
    summary[topic] = await deliverLeased(db, handlers[topic], await leaseFor(db, topic, opts), opts);
  }
  return summary;
}

module.exports = { TOPICS, DEFAULTS, OUTCOME_STATEMENTS, fromPrisma, enqueue, backoffMs, lease, markDelivered, markFailed, markFailedMany, markDeferred, replay, leaseFor, deliverLeased, dispatch };
