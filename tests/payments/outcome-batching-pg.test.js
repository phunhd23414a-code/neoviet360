// Final review of the outbound webhooks PR: outcomes are recorded set-based inside the topic's time share, the
// first topic rotates on every run, and merchant endpoint lookups are bounded by the time left.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const wh = require('../../neoviet360-backend/src/outbox/webhooks');
const aml = require('../../neoviet360-backend/src/outbox/aml');
const outbox = require('../../neoviet360-backend/src/outbox/outbox');
const dispatcher = require('../../neoviet360-backend/src/outbox/dispatcher');

let pg;
const wrap = (conn) => ({ query: async (sql, params = []) => (await conn.query(sql, params)).rows });

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  pg = new PGlite();
  const root = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations');
  for (const name of fs.readdirSync(root).filter((n) => /^\d+_/.test(n)).sort()) {
    await pg.exec(fs.readFileSync(path.join(root, name, 'migration.sql'), 'utf8'));
  }
});
after(async () => { if (pg) await pg.close(); });
beforeEach(async () => { await pg.exec('DELETE FROM outbox_events; DELETE FROM payment_intents; DELETE FROM outbox_dispatch_state;'); });

async function seed({ amlEvents, webhookEvents }) {
  const db = wrap(pg);
  for (let i = 0; i < amlEvents; i += 1) {
    await outbox.enqueue(db, { topic: aml.TOPIC, aggregateId: `t${i}`, payload: { row: { id: i } }, idempotencyKey: `aml${i}` });
  }
  for (let i = 0; i < webhookEvents; i += 1) {
    await outbox.enqueue(db, {
      topic: wh.TOPIC, aggregateId: `pi${i}`, idempotencyKey: `wh${i}`,
      payload: { merchantId: `m${i}`, event: { id: `evt${i}`, type: 'payment_intent.paid', data: { id: `pi${i}` } } },
    });
  }
}

/** Next run serves `topic` first (topics are [aml, webhooks]; run n starts at index n % 2). */
async function firstTopicNext(topic) {
  await pg.query('INSERT INTO outbox_dispatch_state (id, runs) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET runs = $1', [topic === aml.TOPIC ? 1 : 0]);
}

/** Fake timer for the lookup bound: fires on the next macrotask and moves the fake clock by `ms`. */
const fakeWait = (advance) => (ms, fire) => {
  const h = setImmediate(() => { advance(ms); fire(); });
  return () => clearImmediate(h);
};

/**
 * A dispatch run on a fake clock where the database is slow: the expiry sweep (startup) takes `startupMs` and
 * every statement outside it `statementMs`. Returns the run, the statements ([sql, start, end]) and requests.
 */
async function slowDbRun({ startAt = 0, startupMs, statementMs, amlStatus, amlMs, webhookMs, loadEndpoints }) {
  let clock = startAt;
  const statements = [];
  const requests = [];
  const prisma = {
    $queryRawUnsafe: async (sql, ...params) => {
      const t0 = clock;
      const rows = (await pg.query(sql, params)).rows;
      clock += statementMs;
      statements.push([sql.trim().split(/\s+/).slice(0, 2).join(' '), t0, clock]);
      return rows;
    },
    $transaction: async () => { clock += startupMs; return { expired: 0, enqueued: 0 }; },
  };
  const makeHandlers = ({ deadline }) => ({
    [aml.TOPIC]: aml.makeAmlHandler({
      apiUrl: 'https://aml.example.com', apiKey: 'k', now: () => clock, deadline: () => deadline(aml.TOPIC),
      fetchFn: async () => {
        requests.push([aml.TOPIC, clock]);
        clock += amlMs;
        return amlStatus === 201
          ? { status: 201, json: async () => ({ batch_id: 'b', row_count: 1 }) }
          : { status: amlStatus, text: async () => 'bad row' };
      },
    }),
    [wh.TOPIC]: wh.makeWebhookHandler({
      loadEndpoints: loadEndpoints
        ? (ids, o) => loadEndpoints(ids, o, (ms) => { clock += ms; })
        : async (ids) => new Map(ids.map((m) => [m, { url: `https://${m}.example.com/h`, secret: 's' }])),
      wait: fakeWait((ms) => { clock += ms; }),
      now: () => clock, deadline: () => deadline(wh.TOPIC),
      transport: async () => { requests.push([wh.TOPIC, clock]); clock += webhookMs; return { status: 200 }; },
    }),
  });
  const out = await dispatcher.runDispatch({ prisma, now: () => clock, rounds: 1, budgetMs: 20_000, makeHandlers });
  return { out, statements, requests, end: clock };
}

// ---- Finding 1: outcome writes are set-based and inside the topic's share --------------------------------

test('slow UPDATEs: 15 rejected AML rows no longer eat the webhooks\' time (AML served first)', async () => {
  await seed({ amlEvents: 15, webhookEvents: 3 });
  await firstTopicNext(aml.TOPIC);
  const { out, statements, requests, end } = await slowDbRun({
    startupMs: 2_100, statementMs: 700, amlStatus: 400, amlMs: 500, webhookMs: 100,
  });
  assert.equal(requests[0][0], aml.TOPIC); // the order that used to starve webhooks
  assert.equal(out.totals[wh.TOPIC].delivered, 3);
  const a = out.totals[aml.TOPIC];
  assert.ok(a.retried >= 1, JSON.stringify(a));
  assert.equal(a.retried + a.deferred, 15); // rejected ones back off; the rest waits untried
  assert.equal(a.dead, 0);
  // Every statement, outcome writes included, finished inside the run's budget.
  assert.ok(end <= 20_000, `run ended at ${end}`);
  assert.ok(statements.every(([, , stop]) => stop <= 19_000), JSON.stringify(statements));
  // Outcome writes of the AML batch: one deferred + one failed statement, not one per event.
  const amlRows = (await pg.query("SELECT status, count(*)::int AS n FROM outbox_events WHERE topic = 'aml.transaction' GROUP BY status")).rows;
  assert.deepEqual(Object.fromEntries(amlRows.map((r) => [r.status, r.n])), { pending: 15 });
  const failedRows = (await pg.query("SELECT count(*)::int AS n FROM outbox_events WHERE topic = 'aml.transaction' AND last_error LIKE 'AML rejected HTTP 400%'")).rows[0].n;
  assert.equal(failedRows, a.retried);
});

async function leasedBatch(n, attempts = 1) {
  await seed({ amlEvents: n, webhookEvents: 0 });
  if (attempts > 1) await pg.query('UPDATE outbox_events SET attempts = $1', [attempts - 1]);
  return outbox.lease(wrap(pg), aml.TOPIC, { batchSize: n });
}

function countingDb() {
  const db = { statements: 0, query: async (sql, params = []) => { db.statements += 1; return (await pg.query(sql, params)).rows; } };
  return db;
}

for (const n of [1, 3, 15, 40]) {
  test(`recording the outcome of ${n} events takes a constant number of statements`, async () => {
    const batch = await leasedBatch(n);
    const db = countingDb();
    const handler = async (events) => ({
      delivered: events.filter((_, i) => i % 3 === 0).map((e) => e.id),
      deferred: events.filter((_, i) => i % 3 === 1).map((e) => e.id),
      failed: events.filter((_, i) => i % 3 === 2).map((e) => ({ id: e.id, error: new Error(`boom ${e.id}`) })),
    });
    const c = await outbox.deliverLeased(db, handler, batch);
    assert.ok(db.statements <= outbox.OUTCOME_STATEMENTS, `${db.statements} statements`);
    assert.equal(c.delivered + c.deferred + c.retried + c.dead, n);
  });
}

test('all-failed batch: one statement, per-event errors, backoff and dead-lettering', async () => {
  const batch = await leasedBatch(15, outbox.DEFAULTS.maxAttempts); // every event at its last attempt ...
  await pg.query("UPDATE outbox_events SET attempts = 1 WHERE aggregate_id IN ('t0','t1')"); // ... but two
  const fresh = await pg.query("SELECT id, attempts FROM outbox_events WHERE aggregate_id IN ('t0','t1')");
  for (const r of fresh.rows) batch.events.find((e) => e.id === r.id).attempts = r.attempts;
  const db = countingDb();
  const c = await outbox.deliverLeased(db, async (events) => ({ failed: events.map((e) => ({ id: e.id, error: `bad ${e.aggregate_id}` })) }), batch);
  assert.equal(db.statements, 1);
  assert.deepEqual(c, { leased: 15, delivered: 0, retried: 2, dead: 13, deferred: 0 });
  const rows = (await pg.query("SELECT aggregate_id, status, last_error, lease_token, next_attempt_at > now() AS later FROM outbox_events ORDER BY seq")).rows;
  for (const r of rows) {
    assert.equal(r.last_error, `bad ${r.aggregate_id}`);
    assert.equal(r.lease_token, null);
    if (r.aggregate_id === 't0' || r.aggregate_id === 't1') { assert.equal(r.status, 'pending'); assert.equal(r.later, true); }
    else assert.equal(r.status, 'dead');
  }
});

test('the set-based failure write is guarded by the lease token', async () => {
  const batch = await leasedBatch(3);
  const rows = await outbox.markFailedMany(wrap(pg), batch.events.map((e) => ({ event: e, error: 'x' })), 'another-token');
  assert.deepEqual(rows, []);
  const st = (await pg.query("SELECT DISTINCT status FROM outbox_events")).rows.map((r) => r.status);
  assert.deepEqual(st, ['leased']);
  // markFailed (one event) keeps its shape.
  const one = await outbox.markFailed(wrap(pg), batch.events[0], batch.token, new Error('nope'));
  assert.deepEqual(one, { id: batch.events[0].id, status: 'pending' });
});

test('the dispatcher keeps back time for the outcome writes', () => {
  assert.equal(dispatcher.outcomeReserveMs(0, 10_000), 500);
  assert.equal(dispatcher.outcomeReserveMs(700, 10_000), 3 * 700 + 250);
  assert.equal(dispatcher.outcomeReserveMs(5_000, 8_000), 4_000); // never more than half the share
});

test('the first topic alternates on every run, even on a 10-minute schedule', async () => {
  const firsts = [];
  for (let run = 0; run < 4; run += 1) {
    await pg.exec('DELETE FROM outbox_events');
    await seed({ amlEvents: 1, webhookEvents: 1 });
    const { requests } = await slowDbRun({
      startAt: run * 600_000, startupMs: 0, statementMs: 0, amlStatus: 201, amlMs: 10, webhookMs: 10,
    });
    firsts.push(requests[0][0]);
  }
  assert.deepEqual(firsts, [wh.TOPIC, aml.TOPIC, wh.TOPIC, aml.TOPIC]);
  assert.equal((await pg.query('SELECT runs::int AS n FROM outbox_dispatch_state')).rows[0].n, 4);
});

test('without the run counter table the dispatcher still rotates (in-process fallback)', async () => {
  const broken = { query: async () => { throw new Error('relation does not exist'); } };
  const a = await dispatcher.nextRunNumber(broken, 0);
  const b = await dispatcher.nextRunNumber(broken, 0);
  assert.equal(b - a, 1);
});

// ---- Finding 2: merchant endpoint lookups are bounded -----------------------------------------------------

const ev = (id, m) => ({ id, payload: { merchantId: m, event: { id: `evt_${id}`, type: 'payment_intent.paid', data: { id } } } });

test('per-event lookup: a 14 s query after two 8.4 s sends is cut off and the rest deferred', async () => {
  let clock = 0;
  const calls = [];
  const loadEndpoint = (m, opts) => {
    calls.push([m, clock, opts.timeoutMs]);
    if (m === 'slow') return new Promise(() => {}); // the database never answers in time
    return Promise.resolve({ url: `https://${m}.example.com/h`, secret: 's' });
  };
  const deliver = wh.makeWebhookHandler({
    loadEndpoint, now: () => clock, budgetMs: 28_000, timeoutMs: 10_000, wait: fakeWait((ms) => { clock += ms; }),
    transport: async () => { clock += 8_400; return { status: 200 }; },
  });
  const out = await deliver([ev('1', 'a'), ev('2', 'b'), ev('3', 'slow'), ev('4', 'c')]);
  assert.deepEqual(out.delivered, ['1', '2']);
  assert.deepEqual(out.deferred, ['3', '4']);
  assert.deepEqual(calls[2], ['slow', 16_800, 5_000]); // bounded by lookupTimeoutMs ...
  assert.equal(clock, 21_800); // ... and returned as soon as it ran out, well before 28 s
});

test('per-event lookup: the bound never reaches past the deadline', async () => {
  let clock = 0;
  const seen = [];
  const deliver = wh.makeWebhookHandler({
    loadEndpoint: (m, opts) => { seen.push(opts.timeoutMs); return new Promise(() => {}); },
    now: () => clock, deadline: () => 3_000, wait: fakeWait((ms) => { clock += ms; }), transport: async () => ({ status: 200 }),
  });
  const out = await deliver([ev('1', 'a'), ev('2', 'b')]);
  assert.deepEqual(out.deferred, ['1', '2']);
  assert.deepEqual(seen, [2_000]);
  assert.equal(clock, 2_000);
});

test('batch lookup: one bounded call for the whole lease before any request', async () => {
  const calls = [];
  const sent = [];
  const loadEndpoints = async (ids, opts) => {
    calls.push([ids, opts.timeoutMs]);
    return new Map([
      ['a', { url: 'https://a.example.com/h', secret: 's' }],
      ['gone', null],
      ['broken', new Error('secret cannot be decrypted')],
    ]);
  };
  const deliver = wh.makeWebhookHandler({ loadEndpoints, transport: async (u) => { sent.push(u); return { status: 200 }; } });
  const out = await deliver([ev('1', 'a'), ev('2', 'gone'), ev('3', 'broken'), ev('4', 'a'), ev('5', 'unknown')]);
  assert.deepEqual(calls, [[['a', 'gone', 'broken', 'unknown'], 5_000]]);
  assert.deepEqual(out.delivered, ['1', '2', '4', '5']); // removed/unknown endpoint: acknowledged without sending
  assert.deepEqual(out.failed.map((f) => f.id), ['3']);
  assert.equal(sent.length, 2);
});

test('batch lookup that cannot finish in time defers the whole lease (no attempt spent)', async () => {
  let clock = 0;
  const deliver = wh.makeWebhookHandler({
    loadEndpoints: () => new Promise(() => {}), now: () => clock, deadline: () => 9_000,
    wait: fakeWait((ms) => { clock += ms; }), transport: async () => { throw new Error('must not send'); },
  });
  const out = await deliver([ev('1', 'a'), ev('2', 'b')]);
  assert.deepEqual(out, { delivered: [], failed: [], deferred: ['1', '2'] });
  assert.equal(clock, 5_000);
});

test('batch lookup error fails the lease events with that error', async () => {
  const deliver = wh.makeWebhookHandler({ loadEndpoints: async () => { throw new Error('db hiccup'); }, transport: async () => ({ status: 200 }) });
  const out = await deliver([ev('1', 'a'), ev('2', 'b')]);
  assert.deepEqual(out.failed.map((f) => [f.id, f.error.message]), [['1', 'db hiccup'], ['2', 'db hiccup']]);
});

test('dispatch with slow endpoint lookups ends inside the budget and AML still goes out', async () => {
  await seed({ amlEvents: 2, webhookEvents: 5 });
  await firstTopicNext(wh.TOPIC);
  const { out, statements, end } = await slowDbRun({
    startupMs: 2_100, statementMs: 50, amlStatus: 201, amlMs: 100, webhookMs: 8_400,
    loadEndpoints: () => new Promise(() => {}), // a 14 s query: never answers within the bound
  });
  assert.equal(out.totals[wh.TOPIC].deferred, 5);
  assert.equal(out.totals[aml.TOPIC].delivered, 2);
  assert.ok(end <= 20_000, `run ended at ${end}`);
  assert.ok(statements.every(([, , stop]) => stop <= 19_000));
});

test('loadMerchantEndpoints: one query in a short transaction with a statement timeout', async () => {
  const log = [];
  const prisma = {
    $transaction: async (fn, opts) => {
      log.push(['tx', opts]);
      return fn({
        $executeRawUnsafe: async (sql) => { log.push(['exec', sql]); return 0; },
        merchant: {
          findMany: async (args) => {
            log.push(['findMany', args.where.id.in]);
            return [
              { id: 'a', outboundWebhookUrl: 'https://a.example.com/h', outboundWebhookSecretEncrypted: 'enc-a' },
              { id: 'b', outboundWebhookUrl: 'https://b.example.com/h', outboundWebhookSecretEncrypted: 'enc-bad' },
              { id: 'c', outboundWebhookUrl: null, outboundWebhookSecretEncrypted: null },
            ];
          },
        },
      });
    },
  };
  const decrypt = (v) => { if (v === 'enc-bad') throw new Error('cannot decrypt'); return `plain-${v}`; };
  const out = await dispatcher.loadMerchantEndpoints(prisma, ['a', 'b', 'c', 'd'], { timeoutMs: 3_000, decrypt });
  assert.deepEqual(log, [
    ['tx', { timeout: 3_250, maxWait: 1_000 }],
    ['exec', 'SET LOCAL statement_timeout = 3000'],
    ['findMany', ['a', 'b', 'c', 'd']],
  ]);
  assert.deepEqual(out.get('a'), { url: 'https://a.example.com/h', secret: 'plain-enc-a' });
  assert.ok(out.get('b') instanceof Error);
  assert.equal(out.get('c'), null);
  assert.equal(out.get('d'), null);
});
