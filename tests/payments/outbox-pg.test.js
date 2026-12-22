const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const outbox = require('../../neoviet360-backend/src/outbox/outbox');

let pg;
const wrap = (conn) => ({ query: async (sql, params = []) => (await conn.query(sql, params)).rows });
let db;

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  pg = new PGlite();
  const file = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations/20261222000000_outbox_events/migration.sql');
  await pg.exec(fs.readFileSync(file, 'utf8'));
  await pg.exec('CREATE TABLE ledger_probe (id TEXT PRIMARY KEY)');
  db = wrap(pg);
});
after(async () => { if (pg) await pg.close(); });
beforeEach(async () => { await pg.exec('DELETE FROM outbox_events; DELETE FROM ledger_probe;'); });

const ev = (key, extra = {}) => ({ topic: 'aml.transaction', aggregateId: `tx-${key}`, payload: { key }, idempotencyKey: `k-${key}`, ...extra });

test('an event exists only when the posting transaction commits', async () => {
  await assert.rejects(pg.transaction(async (tx) => {
    await tx.query("INSERT INTO ledger_probe VALUES ('rolled-back')");
    await outbox.enqueue(wrap(tx), ev('rolled-back'));
    throw new Error('posting failed');
  }));
  await pg.transaction(async (tx) => {
    await tx.query("INSERT INTO ledger_probe VALUES ('committed')");
    await outbox.enqueue(wrap(tx), ev('committed'));
  });
  const keys = (await db.query('SELECT idempotency_key FROM outbox_events')).map((r) => r.idempotency_key);
  assert.deepEqual(keys, ['k-committed']);
});

test('the same idempotency key is stored once per topic', async () => {
  assert.equal(await outbox.enqueue(db, ev('a')), true);
  assert.equal(await outbox.enqueue(db, ev('a')), false);
  assert.equal(await outbox.enqueue(db, ev('a', { topic: 'merchant.webhook' })), true);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM outbox_events'))[0].n, 2);
});

test('unknown topics and missing keys are rejected before any write', async () => {
  await assert.rejects(outbox.enqueue(db, ev('x', { topic: 'email' })), /unknown outbox topic/);
  await assert.rejects(outbox.enqueue(db, ev('x', { idempotencyKey: '' })), /required/);
  await assert.rejects(db.query("INSERT INTO outbox_events (topic, aggregate_id, payload, idempotency_key) VALUES ('email','a','{}','k')"));
});

test('two dispatchers running together never deliver an event twice', async () => {
  for (let i = 0; i < 30; i += 1) await outbox.enqueue(db, ev(i));
  const seen = [];
  const handler = async (events) => { seen.push(...events.map((e) => e.id)); return { delivered: events.map((e) => e.id) }; };
  await Promise.all([
    outbox.dispatch(db, { 'aml.transaction': handler }, { batchSize: 7 }),
    outbox.dispatch(db, { 'aml.transaction': handler }, { batchSize: 7 }),
    outbox.dispatch(db, { 'aml.transaction': handler }, { batchSize: 7 }),
  ]);
  assert.equal(seen.length, new Set(seen).size);
  assert.equal(seen.length, 21);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM outbox_events WHERE status = 'delivered'"))[0].n, 21);
});

test('events are handed over oldest first', async () => {
  for (const k of ['first', 'second', 'third']) await outbox.enqueue(db, ev(k));
  const { events } = await outbox.lease(db, 'aml.transaction', { batchSize: 10 });
  assert.deepEqual(events.map((e) => e.payload.key), ['first', 'second', 'third']);
});

test('a failure backs off, and the event is dead after the last attempt, then can be replayed', async () => {
  await outbox.enqueue(db, ev('flaky'));
  const fail = async (events) => ({ delivered: [], failed: events.map((e) => ({ id: e.id, error: new Error('HTTP 503') })) });
  const opts = { maxAttempts: 3, baseDelayMs: 0, rng: () => 0.5 };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const out = await outbox.dispatch(db, { 'aml.transaction': fail }, opts);
    assert.equal(out['aml.transaction'].leased, 1, `attempt ${attempt}`);
  }
  const [row] = await db.query('SELECT id, status, attempts, last_error FROM outbox_events');
  assert.equal(row.status, 'dead');
  assert.equal(row.attempts, 3);
  assert.match(row.last_error, /503/);
  assert.equal((await outbox.dispatch(db, { 'aml.transaction': fail }, opts))['aml.transaction'].leased, 0);
  assert.equal(await outbox.replay(db, row.id), true);
  const ok = async (events) => ({ delivered: events.map((e) => e.id) });
  assert.equal((await outbox.dispatch(db, { 'aml.transaction': ok }, opts))['aml.transaction'].delivered, 1);
});

test('a retry waits for its backoff', async () => {
  await outbox.enqueue(db, ev('later'));
  const fail = async (events) => ({ failed: events.map((e) => ({ id: e.id, error: 'down' })) });
  await outbox.dispatch(db, { 'aml.transaction': fail }, { baseDelayMs: 60_000, rng: () => 0.5 });
  assert.equal((await outbox.lease(db, 'aml.transaction')).events.length, 0);
  const [row] = await db.query("SELECT (next_attempt_at - now()) > interval '50 seconds' AS later FROM outbox_events");
  assert.equal(row.later, true);
});

test('a handler that throws or forgets an event fails it, never marks it delivered', async () => {
  await outbox.enqueue(db, ev('a'));
  await outbox.enqueue(db, ev('b'));
  await outbox.dispatch(db, { 'aml.transaction': async () => { throw new Error('boom'); } }, { baseDelayMs: 0 });
  assert.equal((await db.query("SELECT count(*)::int AS n FROM outbox_events WHERE status = 'pending' AND last_error = 'boom'"))[0].n, 2);
  await outbox.dispatch(db, { 'aml.transaction': async (events) => ({ delivered: [events[0].id] }) }, { baseDelayMs: 0 });
  const rows = await db.query('SELECT status, last_error FROM outbox_events ORDER BY seq');
  assert.deepEqual(rows.map((r) => r.status), ['delivered', 'pending']);
  assert.match(rows[1].last_error, /not acknowledged/);
});

test('an expired lease is taken over, and the old worker can no longer complete it', async () => {
  await outbox.enqueue(db, ev('stuck'));
  const first = await outbox.lease(db, 'aml.transaction', { leaseMs: 1 });
  await new Promise((r) => setTimeout(r, 20));
  const second = await outbox.lease(db, 'aml.transaction');
  assert.equal(second.events.length, 1);
  assert.equal(await outbox.markDelivered(db, [first.events[0].id], first.token), 0);
  assert.equal(await outbox.markDelivered(db, [second.events[0].id], second.token), 1);
});

test('backoff doubles from the base delay and is capped', () => {
  const opts = { baseDelayMs: 1000, maxDelayMs: 10_000, rng: () => 0.5 };
  assert.deepEqual([1, 2, 3, 4, 5, 9].map((a) => outbox.backoffMs(a, opts)), [1000, 2000, 4000, 8000, 10_000, 10_000]);
  const lo = outbox.backoffMs(1, { baseDelayMs: 1000, rng: () => 0 });
  const hi = outbox.backoffMs(1, { baseDelayMs: 1000, rng: () => 1 });
  assert.deepEqual([lo, hi], [800, 1200]);
});

test('row-level security is on and the table shape is enforced', async () => {
  assert.equal((await db.query("SELECT relrowsecurity FROM pg_class WHERE relname = 'outbox_events'"))[0].relrowsecurity, true);
  await assert.rejects(db.query("INSERT INTO outbox_events (topic, aggregate_id, payload, idempotency_key, status) VALUES ('aml.transaction','a','{}','k','leased')"));
});

test('deferred events go back without spending an attempt, so they can never die untried', async () => {
  await outbox.enqueue(db, ev('untried'));
  const defer = async (events) => ({ deferred: events.map((e) => e.id) });
  for (let i = 0; i < 20; i += 1) {
    const out = await outbox.dispatch(db, { 'aml.transaction': defer }, { maxAttempts: 3, deferMs: 0 });
    assert.equal(out['aml.transaction'].deferred, 1);
  }
  const [row] = await db.query('SELECT status, attempts FROM outbox_events');
  assert.deepEqual([row.status, row.attempts], ['pending', 0]);
});
