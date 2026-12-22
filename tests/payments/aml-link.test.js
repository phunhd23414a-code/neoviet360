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

test('a batch is one POST with the tenant key and a deterministic Idempotency-Key', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ inserted: 2 }), { status: 201 }); };
  const deliver = aml.makeAmlHandler({ apiUrl: 'https://aml.example', apiKey: 'amlk_test01_x', fetchFn });
  const out = await deliver(events(2));
  assert.deepEqual(out.delivered, ['e0', 'e1']);
  assert.equal(calls[0].url, 'https://aml.example/api/v1/transactions');
  assert.equal(calls[0].init.headers['X-API-Key'], 'amlk_test01_x');
  assert.deepEqual(JSON.parse(calls[0].init.body).transactions.map((r) => r.external_id), ['nv-tx-t0', 'nv-tx-t1']);
  await deliver(events(2).reverse());
  assert.equal(calls[1].init.headers['Idempotency-Key'], calls[0].init.headers['Idempotency-Key']);
});

test('a replayed batch (200) is acknowledged; errors fail the batch for a retry with the same key', async () => {
  const statuses = [200, 503, 422];
  const fetchFn = async () => new Response('{"detail":"x"}', { status: statuses.shift() });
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
  const fetchFn = async (_u, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 201 }); };
  const handler = aml.makeAmlHandler({ apiUrl: 'https://aml.example', apiKey: 'k', fetchFn });
  const summary = await outbox.dispatch(db(pg), { 'aml.transaction': handler });
  assert.equal(summary['aml.transaction'].delivered, 1);
  assert.equal(sent[0].transactions[0].external_id, 'nv-tx-ok');
});
