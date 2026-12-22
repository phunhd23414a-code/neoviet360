const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const wh = require('../../neoviet360-backend/src/outbox/webhooks');
const outbox = require('../../neoviet360-backend/src/outbox/outbox');

test('only public https endpoints on the default port are accepted', () => {
  assert.equal(wh.validateWebhookUrl('https://shop.example.com/hooks/neoviet'), 'https://shop.example.com/hooks/neoviet');
  for (const bad of [
    'http://shop.example.com/h', 'https://localhost/h', 'https://api.localhost/h', 'https://10.0.0.5/h',
    'https://127.0.0.1/h', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/h', 'https://192.168.1.10/h',
    'https://shop.example.com:8443/h', 'https://user:pw@shop.example.com/h', 'https://printer.local/h', 'not a url',
  ]) {
    assert.throws(() => wh.validateWebhookUrl(bad), Error, bad);
  }
});

test('private and reserved addresses are recognised, including IPv4-mapped IPv6', () => {
  for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '127.0.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
    assert.equal(wh.isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(wh.isPrivateAddress(ip), false, ip);
});

test('a public name that resolves to a private address is refused at delivery time', async () => {
  const lookup = async () => [{ address: '10.0.0.7' }];
  await assert.rejects(wh.assertPublicTarget('https://evil.example.com/h', lookup), /private/);
  await wh.assertPublicTarget('https://ok.example.com/h', async () => [{ address: '93.184.216.34' }]);
});

test('signatures verify, and tampered or stale ones do not', () => {
  const secret = 'whsec_test';
  const body = '{"id":"evt_1"}';
  const header = wh.sign(secret, 1_700_000_000, body);
  assert.equal(wh.verifySignature(secret, header, body, { nowSeconds: 1_700_000_100 }), true);
  assert.equal(wh.verifySignature(secret, header, body + ' ', { nowSeconds: 1_700_000_100 }), false);
  assert.equal(wh.verifySignature('other', header, body, { nowSeconds: 1_700_000_100 }), false);
  assert.equal(wh.verifySignature(secret, header, body, { nowSeconds: 1_700_000_301 }), false);
  assert.equal(wh.verifySignature(secret, 'garbage', body), false);
});

const event = (id, merchantId = 'm1') => ({ id, payload: { merchantId, event: { id: `evt_${id}`, type: 'payment_intent.paid', data: { id } } } });

test('each event is POSTed signed through the checked lookup; failures stay queued', async () => {
  const sent = [];
  const transport = async (url, req) => {
    sent.push({ url, req });
    return { status: sent.length === 1 ? 200 : 400 };
  };
  const deliver = wh.makeWebhookHandler({
    loadEndpoint: async (m) => (m === 'gone' ? null : { url: 'https://shop.example.com/h', secret: 'whsec_x' }),
    transport, lookup: async () => [{ address: '93.184.216.34' }], now: () => 1_700_000_000_000,
  });
  const out = await deliver([event('a'), event('b'), event('c', 'gone')]);
  assert.deepEqual(out.delivered.sort(), ['a', 'c']); // 'c': endpoint removed, acknowledged without sending
  assert.equal(out.failed[0].id, 'b');
  assert.match(out.failed[0].error.message, /HTTP 400/);
  assert.equal(sent.length, 2);
  assert.equal(typeof sent[0].req.lookup, 'function');
  assert.ok(sent[0].req.timeoutMs <= 10_000);
  assert.equal(sent[0].req.maxResponseBytes, 64 * 1024);
  assert.equal(sent[0].req.headers['X-NeoViet-Event-Id'], 'evt_a');
  assert.equal(wh.verifySignature('whsec_x', sent[0].req.headers['X-NeoViet-Signature'], sent[0].req.body, { nowSeconds: 1_700_000_000 }), true);
});

test('a stored URL that now resolves privately is never connected to', async () => {
  const deliver = wh.makeWebhookHandler({
    loadEndpoint: async () => ({ url: 'https://shop.example.com/h', secret: 's' }),
    // The real transport, so the refusal happens in the socket's own DNS lookup.
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  const out = await deliver([event('x')]);
  assert.equal(out.failed[0].id, 'x');
  assert.match(out.failed[0].error.message, /private/);
});

let pg;
const wrap = (conn) => ({ query: async (sql, params = []) => (await conn.query(sql, params)).rows });
before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  pg = new PGlite();
  const root = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations');
  for (const name of ['20260619050936_init', '20261211000000_add_idempotency_keys', '20261212000000_vietqr_payments_ledger',
    '20261222000000_outbox_events', '20261222010000_merchant_outbound_webhooks']) {
    await pg.exec(fs.readFileSync(path.join(root, name, 'migration.sql'), 'utf8'));
  }
  await pg.exec(`INSERT INTO users(id,email,name,updated_at) VALUES ('u1','u1@test','U1',NOW()),('u2','u2@test','U2',NOW());
    INSERT INTO merchants(id,user_id,name,bank_bin,account_number,account_name,outbound_webhook_url,outbound_webhook_secret_encrypted)
      VALUES ('with','u1','With','970436','111','W','https://shop.example.com/h','v1:x'),
             ('without','u2','Without','970436','222','WO',NULL,NULL);`);
});
after(async () => { if (pg) await pg.close(); });

const intent = { id: 'pi_1', referenceCode: 'NV123', amountVnd: 50000n };

test('a status change enqueues one event for merchants with an endpoint and none otherwise', async () => {
  const db = wrap(pg);
  assert.equal(await wh.enqueueIntentStatus(db, { merchantId: 'with', intent, status: 'PAID', receivedAmountVnd: 50000n, paidAt: new Date() }), true);
  assert.equal(await wh.enqueueIntentStatus(db, { merchantId: 'with', intent, status: 'PAID', receivedAmountVnd: 50000n, paidAt: new Date() }), false);
  assert.equal(await wh.enqueueIntentStatus(db, { merchantId: 'without', intent, status: 'PAID', receivedAmountVnd: 50000n }), false);
  assert.equal(await wh.enqueueIntentStatus(db, { merchantId: 'with', intent, status: 'UNDERPAID', receivedAmountVnd: 1n }), false);
  assert.equal(await wh.enqueueIntentStatus(db, { merchantId: 'with', intent, status: 'OVERPAID', receivedAmountVnd: 60000n, webhookUrl: null }), false);
  const rows = (await pg.query("SELECT topic, payload FROM outbox_events")).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].payload.event.type, 'payment_intent.paid');
  assert.equal(rows[0].payload.event.data.receivedAmountVnd, '50000');
});

test('the schema refuses a URL without a secret or a non-https URL', async () => {
  await assert.rejects(pg.query("UPDATE merchants SET outbound_webhook_secret_encrypted = NULL WHERE id = 'with'"));
  await assert.rejects(pg.query("UPDATE merchants SET outbound_webhook_url = 'http://x' WHERE id = 'with'"));
});

test('the dispatcher delivers webhook events through the same outbox', async () => {
  const db = wrap(pg);
  const got = [];
  const deliver = wh.makeWebhookHandler({
    loadEndpoint: async () => ({ url: 'https://shop.example.com/h', secret: 's' }),
    transport: async (_u, req) => { got.push(JSON.parse(req.body)); return { status: 204 }; },
    lookup: async () => [{ address: '93.184.216.34' }],
  });
  const summary = await outbox.dispatch(db, { 'merchant.webhook': deliver });
  assert.equal(summary['merchant.webhook'].delivered, 1);
  assert.equal(got[0].data.referenceCode, 'NV123');
});
