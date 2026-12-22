const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { authorize, buildHandlers } = require('../../neoviet360-backend/src/outbox/dispatcher');

test('dispatch auth fails closed without a secret and rejects a wrong one', () => {
  assert.equal(authorize('Bearer anything', {}).status, 503);
  assert.equal(authorize('Bearer short', { OUTBOX_DISPATCH_SECRET: 'short' }).status, 503);
  const env = { OUTBOX_DISPATCH_SECRET: 's'.repeat(32) };
  assert.equal(authorize('Bearer wrong', env).status, 401);
  assert.equal(authorize('', env).status, 401);
  assert.equal(authorize(`Bearer ${'s'.repeat(32)}`, env).ok, true);
  assert.equal(authorize(`Bearer ${'c'.repeat(20)}`, { CRON_SECRET: 'c'.repeat(20) }).ok, true);
});

test('only configured integrations get a handler, so unconfigured events wait instead of failing', () => {
  assert.deepEqual(Object.keys(buildHandlers({})), []);
  assert.deepEqual(Object.keys(buildHandlers({ AML_API_URL: 'https://aml', AML_API_KEY: 'k' })), ['aml.transaction']);
});

let server;
before(async () => {
  process.env.OUTBOX_DISPATCH_SECRET = 'x'.repeat(32);
  delete process.env.AML_API_URL; delete process.env.AML_API_KEY;
  const app = require('../../neoviet360-backend/src/app');
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
});
after(async () => { delete process.env.OUTBOX_DISPATCH_SECRET; if (server) await new Promise((r) => server.close(r)); });

const call = (method, auth) => new Promise((resolve, reject) => {
  const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: '/api/internal/outbox/dispatch', method,
    headers: auth ? { Authorization: auth } : {} }, (res) => {
    let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null }));
  });
  req.on('error', reject); req.end();
});

test('the route refuses callers without the secret and runs with it', async () => {
  assert.equal((await call('POST')).status, 401);
  assert.equal((await call('POST', 'Bearer nope')).status, 401);
  const ok = await call('POST', `Bearer ${'x'.repeat(32)}`);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { topics: [], totals: {} });
  assert.equal((await call('GET', `Bearer ${'x'.repeat(32)}`)).status, 200);
});
