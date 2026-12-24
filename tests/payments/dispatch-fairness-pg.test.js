// Round-2 review of the outbound webhooks PR: fair time shares between topics, time left measured right before
// every request, and a set-based expiry sweep in a short, explicitly bounded transaction.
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
const txOptions = [];
const prismaLike = () => ({
  $queryRawUnsafe: async (sql, ...params) => (await pg.query(sql, params)).rows,
  $transaction: (fn, opts) => {
    txOptions.push(opts);
    return pg.transaction((tx) => fn({ $queryRawUnsafe: async (sql, ...params) => (await tx.query(sql, params)).rows }));
  },
});

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  pg = new PGlite();
  const root = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations');
  for (const name of fs.readdirSync(root).filter((n) => /^\d+_/.test(n)).sort()) {
    await pg.exec(fs.readFileSync(path.join(root, name, 'migration.sql'), 'utf8'));
  }
  await pg.exec(`INSERT INTO users(id,email,name,updated_at) VALUES ('u1','u1@test','U1',NOW()),('u2','u2@test','U2',NOW());
    INSERT INTO merchants(id,user_id,name,bank_bin,account_number,account_name,outbound_webhook_url,outbound_webhook_secret_encrypted)
      VALUES ('with','u1','With','970436','111','W','https://shop.example.com/h','v1:x'),
             ('without','u2','Without','970436','222','WO',NULL,NULL);`);
});
after(async () => { if (pg) await pg.close(); });
beforeEach(async () => { await pg.exec('DELETE FROM outbox_events; DELETE FROM payment_intents; DELETE FROM outbox_dispatch_state;'); txOptions.length = 0; });

/** Make the next run serve `topic` first (topics are [aml, webhooks]; run n starts at index n % 2). */
async function firstTopicNext(topic) {
  const runs = topic === aml.TOPIC ? 1 : 0; // next run number: runs + 1
  await pg.query('INSERT INTO outbox_dispatch_state (id, runs) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET runs = $1', [runs]);
}

// ---- Finding 1: neither topic can starve the other ------------------------------------------------------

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

/** Runs one dispatch round on a fake clock; every request advances the clock by the given latency. */
async function runWithLatencies({ startAt = 0, first = aml.TOPIC, amlMs, webhookMs }) {
  await firstTopicNext(first);
  let clock = startAt;
  const requests = []; // [topic, startedAt, timeoutMs, deadline]
  const makeHandlers = ({ deadline }) => ({
    [aml.TOPIC]: aml.makeAmlHandler({
      apiUrl: 'https://aml.example.com', apiKey: 'k', now: () => clock, deadline: () => deadline(aml.TOPIC),
      fetchFn: async () => {
        requests.push([aml.TOPIC, clock, null, deadline(aml.TOPIC)]);
        clock += amlMs;
        return { status: 201, json: async () => ({ batch_id: 'b', row_count: 1 }) };
      },
    }),
    [wh.TOPIC]: wh.makeWebhookHandler({
      loadEndpoints: async (ids) => new Map(ids.map((m) => [m, { url: `https://${m}.example.com/h`, secret: 's' }])),
      now: () => clock, deadline: () => deadline(wh.TOPIC),
      transport: async (_u, req) => {
        requests.push([wh.TOPIC, clock, req.timeoutMs, deadline(wh.TOPIC)]);
        clock += webhookMs;
        return { status: 200 };
      },
    }),
  });
  const out = await dispatcher.runDispatch({ prisma: prismaLike(), now: () => clock, rounds: 1, budgetMs: 20_000, makeHandlers });
  return { out, requests, elapsed: clock - startAt };
}

for (const [startAt, first] of [[0, aml.TOPIC], [60_000, wh.TOPIC]]) { // both starting orders
  test(`a slow AML service cannot starve webhooks in the same run (${first} first)`, async () => {
    await seed({ amlEvents: 15, webhookEvents: 3 });
    const { out, requests } = await runWithLatencies({ startAt, first, amlMs: 4_450, webhookMs: 100 });
    assert.equal(out.totals[wh.TOPIC].delivered, 3);
    assert.ok(out.totals[aml.TOPIC].delivered >= 2, JSON.stringify(out.totals));
    assert.equal(out.totals[aml.TOPIC].delivered + out.totals[aml.TOPIC].deferred, 15); // the rest waits untried
    // Every request started before the run's hard stop (budget minus 1 s).
    assert.ok(requests.every(([, at]) => at < startAt + 19_000));
  });

  test(`slow merchant endpoints cannot starve AML in the same run (${first} first)`, async () => {
    await seed({ amlEvents: 3, webhookEvents: 20 });
    const { out, requests } = await runWithLatencies({ startAt, first, amlMs: 100, webhookMs: 9_000 });
    assert.equal(out.totals[aml.TOPIC].delivered, 3);
    assert.ok(out.totals[wh.TOPIC].delivered >= 1);
    // A webhook request never gets a timeout reaching past its topic's share.
    for (const [topic, at, timeoutMs, until] of requests) if (topic === wh.TOPIC) assert.ok(at + timeoutMs <= until);
  });
}

test('time a topic does not need rolls over to the other one', async () => {
  await seed({ amlEvents: 1, webhookEvents: 20 });
  const { out } = await runWithLatencies({ startAt: 0, amlMs: 100, webhookMs: 3_000 });
  // AML finishes in 0.1 s; webhooks get the rest of the 19 s: 0.1, 3.1, ..., 15.1 s start, 18.1 s leaves < 1 s.
  assert.equal(out.totals[aml.TOPIC].delivered, 1);
  assert.equal(out.totals[wh.TOPIC].delivered, 6);
});

// ---- Finding 2: the time left is measured right before every request ---------------------------------------

test('a slow merchant lookup is counted: the request never runs past the budget', async () => {
  let clock = 0;
  const seen = [];
  const loadEndpoint = async (m) => { clock += m === 'slow' ? 3_500 : 0; return { url: `https://${m}.example.com/h`, secret: 's' }; };
  const transport = async (_u, req) => { seen.push({ at: clock, timeoutMs: req.timeoutMs }); clock += 7_000; return { status: 200 }; };
  const deliver = wh.makeWebhookHandler({ loadEndpoint, transport, now: () => clock, budgetMs: 18_000, timeoutMs: 10_000 });
  const ev = (id, m) => ({ id, payload: { merchantId: m, event: { id: `evt_${id}`, type: 'payment_intent.paid', data: { id } } } });
  const out = await deliver([ev('1', 'a'), ev('2', 'b'), ev('3', 'slow'), ev('4', 'c')]);
  // 0 s, 7 s; at 14 s 4 s were left, but the lookup took 3.5 s: only 0.5 s remain, so 3 and 4 are deferred.
  assert.deepEqual(out.delivered, ['1', '2']);
  assert.deepEqual(out.deferred, ['3', '4']);
  assert.ok(seen.every(({ at, timeoutMs }) => at + timeoutMs <= 18_000));
});

test('after a slow lookup the request timeout is what is left, not what was left before the lookup', async () => {
  let clock = 0;
  const seen = [];
  const loadEndpoint = async () => { clock += 2_000; return { url: 'https://a.example.com/h', secret: 's' }; };
  const transport = async (_u, req) => { seen.push({ at: clock, timeoutMs: req.timeoutMs }); return { status: 200 }; };
  const deliver = wh.makeWebhookHandler({ loadEndpoint, transport, now: () => clock, budgetMs: 18_000, deadline: () => 5_000 });
  const ev = { id: '1', payload: { merchantId: 'a', event: { id: 'evt_1', type: 'payment_intent.paid', data: { id: '1' } } } };
  const out = await deliver([ev]);
  assert.deepEqual(out.delivered, ['1']);
  assert.deepEqual(seen, [{ at: 2_000, timeoutMs: 3_000 }]);
});

test('a failing merchant lookup fails only that event', async () => {
  const loadEndpoint = async (m) => { if (m === 'x') throw new Error('db hiccup'); return { url: `https://${m}.example.com/h`, secret: 's' }; };
  const deliver = wh.makeWebhookHandler({ loadEndpoint, transport: async () => ({ status: 200 }) });
  const ev = (id, m) => ({ id, payload: { merchantId: m, event: { id: `evt_${id}`, type: 'payment_intent.paid', data: { id } } } });
  const out = await deliver([ev('1', 'x'), ev('2', 'a')]);
  assert.deepEqual(out.failed.map((f) => f.id), ['1']);
  assert.deepEqual(out.delivered, ['2']);
});

test('AML: a response body that stalls after the headers is cut off by the same request timeout', async () => {
  const fetchFn = async (_u, { signal }) => ({
    status: 201,
    json: () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
  });
  const deliver = aml.makeAmlHandler({ apiUrl: 'https://a', apiKey: 'k', fetchFn, timeoutMs: 50 });
  const t0 = Date.now();
  const out = await deliver([{ id: 'e1', idempotency_key: 'k1', payload: { row: {} } }, { id: 'e2', idempotency_key: 'k2', payload: { row: {} } }]);
  assert.ok(Date.now() - t0 < 2_000);
  assert.deepEqual(out.failed.map((f) => f.id), ['e1']);
  assert.deepEqual(out.deferred, ['e2']);
});

// ---- Finding 3: a constant number of statements per sweep, in a bounded transaction -------------------------

async function insertDue(n, prefix) {
  const values = Array.from({ length: n }, (_, i) =>
    `('${prefix}${i}','${i % 3 ? 'with' : 'without'}',1000,'${prefix.toUpperCase()}${i}','CREATED','qr','2026-01-01 00:00:00')`).join(',');
  await pg.exec(`INSERT INTO payment_intents(id,merchant_id,amount_vnd,reference_code,status,qr_payload,expires_at) VALUES ${values}`);
}

async function countedSweep(opts) {
  let queries = 0;
  const out = await pg.transaction((tx) => wh.expireDueIntents({
    query: async (sql, params = []) => { queries += 1; return (await tx.query(sql, params)).rows; },
  }, opts));
  return { out, queries };
}

test('the sweep runs the same number of statements for 1 or 100 intents', async () => {
  await insertDue(1, 'one');
  const small = await countedSweep({ limit: 100 });
  assert.deepEqual(small.out, { expired: 1, enqueued: 0 }); // 'without' has no URL
  await insertDue(100, 'many');
  const big = await countedSweep({ limit: 100 });
  assert.equal(big.out.expired, 100);
  assert.equal(big.out.enqueued, 66); // the intents of the merchant with a URL
  assert.equal(big.queries, 2);
  assert.ok(small.queries <= 2);
  const none = await countedSweep({ limit: 100 });
  assert.deepEqual(none.out, { expired: 0, enqueued: 0 });
  assert.equal(none.queries, 1);
  // The set-based insert builds the same events as the single-intent path.
  const ev = (await pg.query("SELECT aggregate_id, idempotency_key, payload FROM outbox_events WHERE aggregate_id = 'many1'")).rows[0];
  assert.equal(ev.idempotency_key, 'evt_many1_EXPIRED_0');
  assert.equal(ev.payload.merchantId, 'with');
  assert.equal(ev.payload.event.type, 'payment_intent.expired');
  assert.deepEqual(ev.payload.event.data, { id: 'many1', referenceCode: 'MANY1', status: 'EXPIRED', amountVnd: '1000', receivedAmountVnd: '0', paidAt: null });
});

test('the sweep transaction has an explicit timeout bounded by the dispatch budget', async () => {
  await insertDue(3, 'tx');
  await dispatcher.runDispatch({ prisma: prismaLike(), makeHandlers: () => ({}), budgetMs: 20_000 });
  assert.deepEqual(txOptions, [{ timeout: 5_000, maxWait: 2_000 }, { timeout: 5_000, maxWait: 2_000 }]); // scheduled payments, then the sweep
  assert.deepEqual(dispatcher.sweepTxOptions(8_000), { timeout: 2_000, maxWait: 2_000 });
  assert.deepEqual(dispatcher.sweepTxOptions(2_000), { timeout: 1_000, maxWait: 1_000 });
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM payment_intents WHERE status = 'EXPIRED'")).rows[0].n, 3);
});
