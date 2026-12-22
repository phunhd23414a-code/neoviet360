const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Prisma } = require('@prisma/client');
const aml = require('../../neoviet360-backend/src/outbox/aml');
const outbox = require('../../neoviet360-backend/src/outbox/outbox');

const parts = (over = {}) => ({
  transaction: { id: 'cm1', amount: new Prisma.Decimal('1500000'), currency: 'VND', createdAt: new Date('2026-12-22T03:04:05.678Z'), ...over },
  from: { accountNumber: 'NV0001' },
  to: { accountNumber: 'NV0002' },
});

test('a transfer maps to the AML contract: whole-second +07:00 time, decimal string amount, Wire', () => {
  assert.deepEqual(aml.transferRow(parts()), {
    external_id: 'nv-tx-cm1',
    ts: '2026-12-22T10:04:05+07:00',
    from_account: 'NV0001',
    to_account: 'NV0002',
    amount: '1500000',
    currency: 'VND',
    payment_format: 'Wire',
  });
  assert.equal(aml.transferRow(parts({ amount: new Prisma.Decimal('12.3400') })).amount, '12.34');
  assert.throws(() => aml.transferRow(parts({ amount: new Prisma.Decimal('0') })), /positive/);
});

test('uuidv5 is the RFC 4122 name-based UUID', () => {
  // Known vector: uuidv5("www.example.com", DNS namespace)
  assert.equal(aml.uuidv5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'), '2ed6657d-e927-568b-95e1-2665a8aea6a2');
});

const events = (n) => Array.from({ length: n }, (_, i) => ({
  id: `e${i}`, idempotency_key: `transfer:t${i}`, payload: { row: { external_id: `nv-tx-t${i}` } },
}));

test('each event is its own POST with the tenant key and an Idempotency-Key derived from the event alone', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ batch_id: 'b', row_count: 1 }), { status: 201 }); };
  const deliver = aml.makeAmlHandler({ apiUrl: 'https://aml.example', apiKey: 'amlk_test01_x', fetchFn });
  const out = await deliver(events(2));
  assert.deepEqual(out.delivered, ['e0', 'e1']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://aml.example/api/v1/transactions');
  assert.equal(calls[0].init.headers['X-API-Key'], 'amlk_test01_x');
  assert.deepEqual(JSON.parse(calls[0].init.body).transactions.map((r) => r.external_id), ['nv-tx-t0']);
  // Regrouping between attempts (lost response, new events) never changes an event's key or body.
  await deliver([events(3)[2], events(3)[0]]);
  assert.equal(calls[3].init.headers['Idempotency-Key'], calls[0].init.headers['Idempotency-Key']);
  assert.equal(calls[3].init.body, calls[0].init.body);
});

test('a replayed batch (200) is acknowledged; errors fail the batch for a retry with the same key', async () => {
  const replies = [[200, '{"batch_id":"b1","row_count":1,"replayed":true}'], [503, '{"detail":"x"}'], [422, '{"detail":"x"}']];
  const fetchFn = async () => { const [status, body] = replies.shift(); return new Response(body, { status }); };
  const deliver = aml.makeAmlHandler({ apiUrl: 'https://aml.example', apiKey: 'k', fetchFn });
  assert.deepEqual((await deliver(events(1))).delivered, ['e0']);
  const retry = await deliver(events(1));
  assert.match(retry.failed[0].error.message, /retryable HTTP 503/);
  const rejected = await deliver(events(1));
  assert.match(rejected.failed[0].error.message, /rejected HTTP 422/);
});

test('without AML_API_URL and AML_API_KEY the link is off and the handler cannot be built', () => {
  assert.equal(aml.amlConfig({}), null);
  assert.deepEqual(aml.amlConfig({ AML_API_URL: 'https://a/', AML_API_KEY: 'k' }), { apiUrl: 'https://a', apiKey: 'k' });
  assert.throws(() => aml.makeAmlHandler({}), /not configured/);
});

let pg;
before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  pg = new PGlite();
  const file = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations/20261222000000_outbox_events/migration.sql');
  await pg.exec(fs.readFileSync(file, 'utf8'));
});
after(async () => { if (pg) await pg.close(); });

test('the AML event rolls back with a failed posting and is written once for a committed one', async () => {
  const db = (conn) => ({ query: async (sql, params = []) => (await conn.query(sql, params)).rows });
  await assert.rejects(pg.transaction(async (tx) => {
    await aml.enqueueTransfer(db(tx), parts({ id: 'failed' }));
    throw new Error('insufficient balance');
  }));
  await pg.transaction((tx) => aml.enqueueTransfer(db(tx), parts({ id: 'ok' })));
  await pg.transaction((tx) => aml.enqueueTransfer(db(tx), parts({ id: 'ok' })));
  const rows = (await pg.query("SELECT topic, idempotency_key, payload FROM outbox_events")).rows;
  assert.deepEqual(rows.map((r) => [r.topic, r.idempotency_key]), [['aml.transaction', 'transfer:ok']]);
  assert.equal(rows[0].payload.row.external_id, 'nv-tx-ok');
  // And the dispatcher hands it to the AML handler.
  const sent = [];
  const fetchFn = async (_u, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ batch_id: 'b2', row_count: 1 }), { status: 201 }); };
  const handler = aml.makeAmlHandler({ apiUrl: 'https://aml.example', apiKey: 'k', fetchFn });
  const summary = await outbox.dispatch(db(pg), { 'aml.transaction': handler });
  assert.equal(summary['aml.transaction'].delivered, 1);
  assert.equal(sent[0].transactions[0].external_id, 'nv-tx-ok');
});

test('a 200 that is not an AML acknowledgement never marks events delivered, and redirects are not followed', async () => {
  const seen = [];
  const replies = [
    new Response('<html>captive portal</html>', { status: 200 }),
    new Response(JSON.stringify({ batch_id: 'b', row_count: 99 }), { status: 201 }),
    new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example' } }),
  ];
  const fetchFn = async (_u, init) => { seen.push(init.redirect); return replies.shift(); };
  const deliver = aml.makeAmlHandler({ apiUrl: 'https://aml.example', apiKey: 'k', fetchFn });
  for (let i = 0; i < 3; i += 1) {
    const out = await deliver(events(1));
    assert.deepEqual(out.delivered, []);
  }
  assert.deepEqual(seen, ['manual', 'manual', 'manual']);
});

test('a retryable failure fails the rest of the lease without calling again; a rejected row does not', async () => {
  let n = 0;
  const down = aml.makeAmlHandler({ apiUrl: 'https://a', apiKey: 'k', fetchFn: async () => { n += 1; return new Response('', { status: 503 }); } });
  const out = await down(events(3));
  assert.equal(n, 1);
  assert.deepEqual(out.failed.map((f) => f.id), ['e0']);
  assert.deepEqual(out.deferred, ['e1', 'e2']); // never tried: no attempt spent
  const replies = [422, 201];
  const mixed = aml.makeAmlHandler({ apiUrl: 'https://a', apiKey: 'k', fetchFn: async () => {
    const st = replies.shift();
    return st === 201 ? new Response(JSON.stringify({ batch_id: 'b', row_count: 1 }), { status: 201 }) : new Response('{}', { status: st });
  } });
  const res = await mixed(events(2));
  assert.deepEqual(res.delivered, ['e1']);
  assert.deepEqual(res.failed.map((f) => f.id), ['e0']);
});

test('a SePay receipt maps to an AML row with a per-receipt payer id and the merchant account', () => {
  const row = aml.receiptRow({
    bankEvent: { id: 'be1', provider: 'SEPAY', amountVnd: 250000n, receivedAt: new Date('2026-12-22T01:00:00.900Z') },
    merchant: { accountNumber: '0123456789' },
  });
  assert.deepEqual(row, {
    external_id: 'nv-be-be1', ts: '2026-12-22T08:00:00+07:00', from_account: 'ext:be1',
    to_account: '0123456789', amount: '250000', currency: 'VND', payment_format: 'Wire',
  });
});

test('simulated receipts never become AML events; real SePay receipts do', async () => {
  const inserted = [];
  const db = { query: async (_sql, params) => { inserted.push(params); return [{ id: 'x' }]; } };
  const merchant = { accountNumber: '01' };
  const base = { id: 'be9', amountVnd: 1000n, receivedAt: new Date() };
  assert.equal(await aml.enqueueReceipt(db, { bankEvent: { ...base, provider: 'SEPAY_SIMULATOR' }, merchant }), false);
  assert.equal(await aml.enqueueReceipt(db, { bankEvent: { ...base, provider: 'LOCAL' }, merchant }), false);
  assert.equal(inserted.length, 0);
  assert.equal(await aml.enqueueReceipt(db, { bankEvent: { ...base, provider: 'SEPAY' }, merchant }), true);
  assert.equal(inserted.length, 1);
});

test('the time budget stops new requests and defers the rest untried', async () => {
  let t = 0;
  const fetchFn = async () => { t += 10_000; return new Response(JSON.stringify({ batch_id: 'b', row_count: 1 }), { status: 201 }); };
  const deliver = aml.makeAmlHandler({ apiUrl: 'https://a', apiKey: 'k', fetchFn, budgetMs: 18_000, now: () => t });
  const out = await deliver(events(4));
  assert.deepEqual(out.delivered, ['e0', 'e1']);
  assert.deepEqual(out.deferred, ['e2', 'e3']);
});
