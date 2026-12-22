const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const wh = require('../../neoviet360-backend/src/outbox/webhooks');
const outbox = require('../../neoviet360-backend/src/outbox/outbox');
const dispatcher = require('../../neoviet360-backend/src/outbox/dispatcher');

let pg;
const wrap = (conn) => ({ query: async (sql, params = []) => (await conn.query(sql, params)).rows });
// Minimal Prisma-shaped adapter over PGlite for the dispatcher's sweep ($transaction + $queryRawUnsafe).
const prismaLike = () => ({
  $queryRawUnsafe: async (sql, ...params) => (await pg.query(sql, params)).rows,
  $transaction: (fn) => pg.transaction((tx) => fn({ $queryRawUnsafe: async (sql, ...params) => (await tx.query(sql, params)).rows })),
});
const sweep = (opts) => pg.transaction((tx) => wh.expireDueIntents(wrap(tx), opts));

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
             ('without','u2','Without','970436','222','WO',NULL,NULL);
    -- expires_at is a UTC "timestamp without time zone", as Prisma writes it.
    INSERT INTO payment_intents(id,merchant_id,amount_vnd,received_amount_vnd,reference_code,status,qr_payload,expires_at) VALUES
      ('due_with','with',50000,0,'NVA1','CREATED','qr','2026-01-01 00:00:00'),
      ('due_without','without',50000,0,'NVA2','CREATED','qr','2026-01-01 00:00:00'),
      ('future','with',50000,0,'NVA3','CREATED','qr','2099-01-01 00:00:00'),
      ('paid','with',50000,50000,'NVA4','PAID','qr','2026-01-01 00:00:00'),
      ('underpaid','with',50000,1000,'NVA5','UNDERPAID','qr','2026-01-01 00:00:00'),
      ('cancelled','with',50000,0,'NVA6','CANCELLED','qr','2026-01-01 00:00:00'),
      ('boundary','with',50000,0,'NVA7','CREATED','qr','2026-06-01 12:00:00');`);
});
after(async () => { if (pg) await pg.close(); });

const statusOf = async (id) => (await pg.query('SELECT status FROM payment_intents WHERE id = $1', [id])).rows[0].status;
const expiredEvents = async () => (await pg.query(
  "SELECT aggregate_id, payload FROM outbox_events WHERE topic = 'merchant.webhook' AND payload->'event'->>'type' = 'payment_intent.expired' ORDER BY seq"
)).rows;

test('the sweep expires only due CREATED intents and enqueues one event, only where the merchant has a URL', async () => {
  const out = await sweep({ now: new Date('2026-06-01T11:59:59.999Z') });
  assert.deepEqual(out, { expired: 2, enqueued: 1 });
  assert.equal(await statusOf('due_with'), 'EXPIRED');
  assert.equal(await statusOf('due_without'), 'EXPIRED');
  assert.equal(await statusOf('future'), 'CREATED');
  assert.equal(await statusOf('boundary'), 'CREATED'); // 1 ms before expiry
  assert.equal(await statusOf('paid'), 'PAID');
  assert.equal(await statusOf('underpaid'), 'UNDERPAID');
  assert.equal(await statusOf('cancelled'), 'CANCELLED');
  const events = await expiredEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].aggregate_id, 'due_with');
  assert.equal(events[0].payload.merchantId, 'with');
  assert.deepEqual(
    { ...events[0].payload.event.data },
    { id: 'due_with', referenceCode: 'NVA1', status: 'EXPIRED', amountVnd: '50000', receivedAmountVnd: '0', paidAt: null }
  );
  assert.equal(events[0].payload.event.id, 'evt_due_with_EXPIRED_0');
});

test('repeated sweeps never enqueue twice; expires_at is compared in UTC including the boundary', async () => {
  await pg.exec("SET TIME ZONE 'Asia/Ho_Chi_Minh'"); // a non-UTC session must not shift expiry by 7 hours
  assert.deepEqual(await sweep({ now: new Date('2026-06-01T11:59:59.999Z') }), { expired: 0, enqueued: 0 });
  assert.deepEqual(await sweep({ now: new Date('2026-06-01T12:00:00.000Z') }), { expired: 1, enqueued: 1 });
  assert.deepEqual(await sweep({ now: new Date('2026-06-01T12:00:00.000Z') }), { expired: 0, enqueued: 0 });
  assert.deepEqual(await sweep({}), { expired: 0, enqueued: 0 });
  const events = await expiredEvents();
  assert.deepEqual(events.map((e) => e.aggregate_id), ['due_with', 'boundary']);
  await pg.exec("SET TIME ZONE 'UTC'");
});

test('the enqueue is idempotent even if an intent is somehow expired twice (unique event id)', async () => {
  await pg.exec("UPDATE payment_intents SET status = 'CREATED' WHERE id = 'due_with'");
  assert.deepEqual(await sweep({}), { expired: 1, enqueued: 0 });
  assert.equal((await expiredEvents()).length, 2);
});

test('status change and event commit together: a failing transaction leaves the intent CREATED', async () => {
  await pg.exec(`INSERT INTO payment_intents(id,merchant_id,amount_vnd,reference_code,status,qr_payload,expires_at)
    VALUES ('rollback','with',70000,'NVR1','CREATED','qr','2026-01-01 00:00:00')`);
  await assert.rejects(pg.transaction(async (tx) => {
    await wh.expireDueIntents(wrap(tx), {});
    throw new Error('boom');
  }), /boom/);
  assert.equal(await statusOf('rollback'), 'CREATED');
  assert.equal((await expiredEvents()).length, 2);
  assert.deepEqual(await sweep({}), { expired: 1, enqueued: 1 });
});

test('each sweep is bounded; the rest is picked up by the next run', async () => {
  const values = Array.from({ length: 5 }, (_, i) => `('lim${i}','with',1000,'NVL${i}','CREATED','qr','2026-02-0${i + 1} 00:00:00')`).join(',');
  await pg.exec(`INSERT INTO payment_intents(id,merchant_id,amount_vnd,reference_code,status,qr_payload,expires_at) VALUES ${values}`);
  assert.deepEqual(await sweep({ limit: 2 }), { expired: 2, enqueued: 2 });
  assert.deepEqual(await sweep({ limit: 2 }), { expired: 2, enqueued: 2 });
  assert.deepEqual(await sweep({ limit: 2 }), { expired: 1, enqueued: 1 });
  assert.deepEqual(await sweep({ limit: 2 }), { expired: 0, enqueued: 0 });
});

test('the dispatch run sweeps expiries (in a transaction) before delivering', async () => {
  await pg.exec(`INSERT INTO payment_intents(id,merchant_id,amount_vnd,reference_code,status,qr_payload,expires_at)
    VALUES ('via_run','with',90000,'NVD1','CREATED','qr','2026-03-01 00:00:00')`);
  const key = process.env.PAYMENTS_ENCRYPTION_KEY;
  process.env.PAYMENTS_ENCRYPTION_KEY = ''; // no webhook handler: nothing leaves the process in this test
  try {
    const out = await dispatcher.runDispatch({ prisma: prismaLike(), env: {} });
    assert.deepEqual(out.expiry, { expired: 1, enqueued: 1 });
    assert.deepEqual(out.topics, []);
  } finally {
    if (key === undefined) delete process.env.PAYMENTS_ENCRYPTION_KEY; else process.env.PAYMENTS_ENCRYPTION_KEY = key;
  }
  assert.equal(await statusOf('via_run'), 'EXPIRED');
  // A sweep error is reported, never thrown, so deliveries still run.
  const broken = { ...prismaLike(), $transaction: async () => { throw new Error('db down'); } };
  const out2 = await dispatcher.runDispatch({ prisma: broken, env: {} });
  assert.match(out2.expiry.error, /db down/);
});

test('expired events are delivered with type payment_intent.expired', async () => {
  const got = [];
  const deliver = wh.makeWebhookHandler({
    loadEndpoint: async () => ({ url: 'https://shop.example.com/h', secret: 's' }),
    transport: async (_u, req) => { got.push(JSON.parse(req.body)); return { status: 200 }; },
  });
  const summary = await outbox.dispatch(wrap(pg), { 'merchant.webhook': deliver }, { batchSize: 50 });
  assert.ok(summary['merchant.webhook'].delivered >= 1);
  assert.ok(got.every((e) => e.type === 'payment_intent.expired'));
  assert.ok(got.some((e) => e.data.id === 'via_run'));
});
