const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-only-independent-review-signing-key';
process.env.PAYMENTS_ENCRYPTION_KEY = 'test-only-independent-review-encryption-key';
Object.assign(process.env, { GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret', ZALO_APP_ID: 'z-id', ZALO_APP_SECRET: 'z-secret' });
const jwt = require('jsonwebtoken');
const auth = require('../../neoviet360-backend/src/controllers/auth.controller');
const guard = require('../../neoviet360-backend/src/middleware/authGuard');
const prisma = require('../../neoviet360-backend/src/config/prisma');
const health = require('../../neoviet360-backend/src/utils/dbHealth');
const schemas = require('../../neoviet360-backend/src/validation/schemas');
const payments = require('../../neoviet360-backend/src/controllers/payment.controller');
const features = require('../../neoviet360-backend/src/controllers/features.controller');
const service = require('../../neoviet360-backend/src/payments/payments.service');
const { createFakePaymentsPrisma } = require('../payments/fakePrisma');
const { postLedgerEntry } = require('../../neoviet360-backend/src/payments/ledger');

async function invoke(handler, req = {}) {
  const result = { status: 200, headers: {}, cookies: {} };
  const res = {
    status(n) { result.status = n; return this; },
    json(body) { result.body = body; return this; },
    set(k, v) { result.headers[k] = v; return this; },
    cookie(k, v, options) { result.cookies[k] = { value: v, options }; return this; },
    clearCookie() { return this; },
    redirect(url) { result.url = url; return this; }
  };
  await handler({ headers: {}, body: {}, query: {}, ...req }, res, e => { result.error = e; });
  return result;
}
const status = r => r.error?.statusCode || r.status;
const originalQuery = prisma.$queryRaw;
prisma.$queryRaw = async () => { throw new Error('offline test'); };
after(() => { prisma.$queryRaw = originalQuery; health.resetDbHealthCache(); });

test('access and step-up JWTs have separate types and access defaults to two hours', async () => {
  const access = auth.signToken({ id: 'u' }, { mock: true });
  const step = auth.signStepUpToken('u');
  assert.equal(jwt.decode(access).typ, 'access');
  assert.equal(jwt.decode(access).exp - jwt.decode(access).iat, 7200);
  assert.equal(jwt.decode(step).typ, 'step_up');
  assert.equal(status(await invoke(guard, { headers: { authorization: `Bearer ${step}` } })), 401);
  assert.throws(() => auth.verifyStepUpToken(access, { userId: 'u' }), e => e.statusCode === 403);
  const untyped = jwt.sign({ sub: 'u', mock: true }, process.env.JWT_SECRET);
  assert.equal(status(await invoke(guard, { headers: { authorization: `Bearer ${untyped}` } })), 401);
});
test('outage session without a stored password cannot obtain step-up', async () => {
  const r = await invoke(auth.verifyPassword, { userId: 'real', user: { id: 'real', mock: true, email: 'unknown@example.test' }, body: { password: 'arbitrary' } });
  assert.equal(status(r), 503);
  assert.equal(r.body?.stepUpToken, undefined);
});
test('real outage sessions cannot use the public demo password for step-up', async () => {
  const r = await invoke(auth.verifyPassword, {
    isMockToken: false, userId: 'real-demo-email', user: { mock: true, email: 'demo@neoviet360.vn' },
    body: { password: health.DEMO_PASSWORDS['demo@neoviet360.vn'] }
  });
  assert.equal(status(r), 503);
});
test('Google OAuth binds state to the initiating browser before token exchange', async () => {
  const start = await invoke(auth.googleStart);
  const state = new URL(start.url).searchParams.get('state');
  assert.ok(state && state.length >= 32);
  assert.equal(start.cookies.nv_google_state.value, state);
  assert.equal(start.cookies.nv_google_state.options.httpOnly, true);
  for (const query of [{ code: 'unused' }, { code: 'unused', state: 'wrong' }]) {
    const r = await invoke(auth.googleCallback, { query, headers: { cookie: `nv_google_state=${state}` } });
    assert.equal(status(r), 400);
  }
});
test('Google OAuth accepts a matching state, rejects expired and cross-browser state', async () => {
  const { OAuth2Client } = require('google-auth-library');
  const saved = { get: OAuth2Client.prototype.getToken, verify: OAuth2Client.prototype.verifyIdToken, findFirst: prisma.user.findFirst, create: prisma.user.create };
  let exchanges = 0;
  OAuth2Client.prototype.getToken = async () => { exchanges++; return { tokens: { id_token: 'test' } }; };
  OAuth2Client.prototype.verifyIdToken = async () => ({ getPayload: () => ({ email: 'oauth@example.test', email_verified: true, sub: 'google-test' }) });
  prisma.user.findFirst = async () => null;
  prisma.user.create = async () => ({ id: 'oauth', email: 'oauth@example.test' });
  try {
    const a = new URL((await invoke(auth.googleStart)).url).searchParams.get('state');
    const b = new URL((await invoke(auth.googleStart)).url).searchParams.get('state');
    const expired = jwt.sign({ typ: 'oauth_state', nonce: 'test', exp: 1 }, process.env.JWT_SECRET);
    for (const [state, cookie] of [[a, b], [expired, expired]]) {
      assert.equal(status(await invoke(auth.googleCallback, { query: { code: 'test', state }, headers: { cookie: `nv_google_state=${cookie}` } })), 400);
    }
    assert.equal(exchanges, 0);
    const valid = await invoke(auth.googleCallback, { query: { code: 'test', state: a }, headers: { cookie: `nv_google_state=${a}` } });
    assert.equal(exchanges, 1);
    assert.ok(valid.url.includes('token='));
  } finally {
    OAuth2Client.prototype.getToken = saved.get; OAuth2Client.prototype.verifyIdToken = saved.verify; prisma.user.findFirst = saved.findFirst; prisma.user.create = saved.create;
  }
});
test('Zalo OAuth binds signed state to httpOnly sameSite=lax cookie and rejects CSRF/replay', async () => {
  const axios = require('axios');
  const saved = { post: axios.post, get: axios.get, findFirst: prisma.user.findFirst, create: prisma.user.create };
  let exchanges = 0;
  axios.post = async () => { exchanges++; return { data: { access_token: 'zalo-tok' } }; };
  axios.get = async () => ({ data: { id: 'z123', name: 'Zalo User', picture: { data: { url: 'https://example.test/a.png' } } } });
  prisma.user.findFirst = async () => null;
  prisma.user.create = async () => ({ id: 'zalo-u', email: 'zalo-z123@neoviet360.local' });
  try {
    const start = await invoke(auth.zaloStart);
    const state = new URL(start.url).searchParams.get('state');
    assert.ok(state && state.length >= 32, 'zaloStart must include signed state param');
    assert.equal(start.cookies.nv_zalo_state?.value, state);
    assert.equal(start.cookies.nv_zalo_state?.options?.httpOnly, true);
    assert.equal(start.cookies.nv_zalo_state?.options?.sameSite, 'lax');
    assert.equal(start.cookies.nv_zalo_state?.options?.path, '/api/auth/zalo');

    const startB = await invoke(auth.zaloStart);
    const stateB = new URL(startB.url).searchParams.get('state');
    const googleState = new URL((await invoke(auth.googleStart)).url).searchParams.get('state');
    const expired = jwt.sign({ typ: 'oauth_state', provider: 'zalo', nonce: 'test', exp: 1 }, process.env.JWT_SECRET);

    const invalidCases = [
      [{ code: 'attacker_code' }, {}],
      [{ code: 'attacker_code' }, { cookie: `nv_zalo_state=${state}` }],
      [{ code: 'attacker_code', state: 'wrong' }, { cookie: `nv_zalo_state=${state}` }],
      [{ code: 'attacker_code', state }, {}],
      [{ code: 'attacker_code', state }, { cookie: `nv_zalo_state=${stateB}` }],
      [{ code: 'attacker_code', state: expired }, { cookie: `nv_zalo_state=${expired}` }],
      [{ code: 'attacker_code', state: googleState }, { cookie: `nv_zalo_state=${googleState}` }]
    ];
    for (const [query, headers] of invalidCases) {
      const r = await invoke(auth.zaloCallback, { query, headers });
      assert.equal(status(r), 400);
    }
    // Cross-provider: Zalo state must also fail Google callback
    const crossGoogle = await invoke(auth.googleCallback, {
      query: { code: 'attacker_code', state },
      headers: { cookie: `nv_google_state=${state}` }
    });
    assert.equal(status(crossGoogle), 400);
    assert.equal(exchanges, 0, 'No Zalo token exchange may occur when state check fails');

    const valid = await invoke(auth.zaloCallback, {
      query: { code: 'valid_code', state },
      headers: { cookie: `nv_zalo_state=${state}` }
    });
    assert.equal(exchanges, 1);
    assert.ok(valid.url && valid.url.includes('token='));
  } finally {
    axios.post = saved.post; axios.get = saved.get; prisma.user.findFirst = saved.findFirst; prisma.user.create = saved.create;
  }
});
test('missing idempotency storage fails closed outside explicit test mode', async () => {
  const { lookupIdempotency, saveIdempotencyInTx } = require('../../neoviet360-backend/src/utils/idempotency');
  process.env.NODE_ENV = 'development';
  try {
    for (const db of [{}, { idempotencyKey: { findUnique: async () => { throw Object.assign(new Error('missing'), { code: 'P2021' }); } } }]) {
      await assert.rejects(lookupIdempotency({ prisma: db, scopeUserId: 'u', key: 'k' }), e => e.statusCode === 503);
    }
    await assert.rejects(saveIdempotencyInTx({ tx: {}, key: 'k', useDb: true }), e => e.statusCode === 503);
    await assert.rejects(saveIdempotencyInTx({ tx: { idempotencyKey: { create: async () => { throw Object.assign(new Error('missing'), { code: 'P2021' }); } } }, key: 'k', useDb: true, responseBody: {} }), e => e.statusCode === 503);
  } finally { process.env.NODE_ENV = 'test'; }
});
test('legacy transfer requires Idempotency-Key even in demo', async () => {
  const { transfer } = require('../../neoviet360-backend/src/controllers/transfer.controller');
  const r = await invoke(transfer, { userId: 'mock-u', user: { mock: true }, body: { fromAccountId: 'a', toAccountId: 'b', amount: 100 } });
  assert.equal(status(r), 400);
  assert.match(r.error.message, /Idempotency-Key/);
});
test('a real session gets 503, never a simulated 201, when it transfers during an outage', async () => {
  const { transfer } = require('../../neoviet360-backend/src/controllers/transfer.controller');
  const req = (isMockToken) => ({
    isMockToken, method: 'POST', userId: 'u', user: { mock: true },
    headers: { 'idempotency-key': 'outage-transfer-key-0001' },
    body: { fromAccountId: 'ACC-001', toAccountId: 'ACC-002', amount: 1000 }
  });
  const real = await invoke(transfer, req(false));
  assert.equal(status(real), 503);
  assert.equal(real.body, undefined);
  const demo = await invoke(transfer, req(true));
  assert.equal(status(demo), 201);
  assert.equal(demo.body.mode, 'demo');
});
const legacyCases = [
  ['createTopup', { phone: '0900000000', amount: 100 }],
  ['createEwalletTransaction', { toWallet: 'wallet', amount: 100 }],
  ['createQrPayTransaction', { qrData: 'qr', amount: 100 }],
  ['payBill', { billerCode: 'EVN', amount: 100 }],
  ['settleSplitBill', { splitBillId: 'split-demo-001' }]
];
for (const [name, body] of legacyCases) test(`legacy ${name} refuses a signed-in user during an outage and labels demo results`, async () => {
  const real = await invoke(payments[name], { isMockToken: false, userId: 'u', user: { mock: true }, body: name === 'payBill' ? { ...body, billId: 'b1' } : body });
  assert.equal(status(real), 503);
  assert.equal(real.body, undefined);
  const demo = await invoke(payments[name], { isMockToken: true, userId: 'mock-u', user: { mock: true }, body });
  assert.ok(status(demo) < 300);
  assert.equal(demo.body.simulated, true);
  assert.equal(demo.body.label, 'Mô phỏng');
});
test('all money validators reject fractions and unsafe numeric VND', () => {
  const cases = [
    ['createTopupSchema', { phone: '0900000000' }, 'amount'],
    ['transferSchema', { fromAccountId: 'a', toAccountId: 'b' }, 'amount'],
    ['createCardSchema', { accountId: 'a', cardNumber: '4111111111111111' }, 'limitAmount'],
    ['createBudgetSchema', { category: 'food' }, 'limitAmount'],
    ['createSplitBillSchema', { title: 'meal' }, 'totalAmount']
  ];
  for (const [name, body, field] of cases) {
    for (const amount of [1.5, '1.5', Number.MAX_SAFE_INTEGER + 1, '1e3']) assert.equal(schemas[name].safeParse({ ...body, [field]: amount }).success, false, `${name}: ${amount}`);
    for (const amount of [100, '100']) assert.equal(schemas[name].safeParse({ ...body, [field]: amount }).success, true);
  }
});
test('webhooks reject wrong receiving accounts and banks before any ledger write', async () => {
  const fake = createFakePaymentsPrisma(); const restore = fake.installOn(prisma);
  try {
    const { merchant } = await service.upsertMerchantForUser('u', { name: 'Shop', bankBin: '970436', accountNumber: '123456', accountName: 'OWNER' });
    for (const receiving of [{ accountNumber: 'wrong', bankBin: '970436' }, { accountNumber: '123456', bankBin: '970422' }, {}]) {
      await assert.rejects(service.processSepayWebhook({ merchantId: merchant.id, skipAuth: true, payload: { id: 'bad', transferAmount: 100, content: 'none', ...receiving } }), e => e.statusCode === 400);
      assert.equal(fake.getState().bankEvents.size, 0);
      assert.equal(fake.getState().ledgerEntries.size, 0);
    }
  } finally { restore(); }
});
test('simulator never writes real merchant ledgers even when enabled', async () => {
  process.env.PAYMENTS_SIMULATOR = '1';
  const fake = createFakePaymentsPrisma(); const restore = fake.installOn(prisma);
  try {
    await service.upsertMerchantForUser('u', { name: 'Real', bankBin: '970436', accountNumber: '123456', accountName: 'OWNER' });
    const { simulateBankEvent } = require('../../neoviet360-backend/src/controllers/paymentsV1.controller');
    for (const userId of ['u', 'mock-looking-real-id']) {
      const r = await invoke(simulateBankEvent, { isMockToken: false, userId, user: { mock: true }, body: { amountVnd: 100, content: 'sim' } });
      assert.equal(status(r), 403);
      assert.equal(fake.getState().ledgerEntries.size, 0);
    }
  } finally { restore(); delete process.env.PAYMENTS_SIMULATOR; }
});
test('application ledger rejects foreign accounts and caller-supplied existing entry IDs', async () => {
  const fake = createFakePaymentsPrisma(); const restore = fake.installOn(prisma);
  try {
    const a = await service.upsertMerchantForUser('a', { name: 'A', bankBin: '970436', accountNumber: '111111', accountName: 'A' });
    await service.upsertMerchantForUser('b', { name: 'B', bankBin: '970436', accountNumber: '222222', accountName: 'B' });
    const accounts = [...fake.getState().ledgerAccounts.values()];
    const own = accounts.find(x => x.merchantId === a.merchant.id);
    const foreign = accounts.find(x => x.merchantId !== a.merchant.id);
    const args = { merchantId: a.merchant.id, entryType: 'TEST', referenceType: 'TEST', referenceId: '1', lines: [{ accountId: own.id, amountVnd: 100n }, { accountId: foreign.id, amountVnd: -100n }] };
    await assert.rejects(prisma.$transaction(tx => postLedgerEntry(tx, args)), /merchant/i);
    await assert.rejects(prisma.$transaction(tx => postLedgerEntry(tx, { ...args, entryId: 'existing' })), /existing|append/i);
    assert.equal(fake.getState().ledgerEntries.size, 0);
  } finally { restore(); }
});
test('production import does not crash without PAYMENTS_ENCRYPTION_KEY, crypto fails closed lazily, and /api/health reports misconfigured', () => {
  const script = `
    const http = require('node:http');
    const prisma = require('./neoviet360-backend/src/config/prisma');
    prisma.$queryRaw = async () => { throw new Error('offline'); };
    const app = require('./neoviet360-backend/src/app');
    const paymentsCrypto = require('./neoviet360-backend/src/payments/crypto');
    let encErr = '', decErr = '';
    try { paymentsCrypto.encryptSecret('whsec_test'); } catch (e) { encErr = e.message; }
    try { paymentsCrypto.decryptSecret('v1:00:00:00'); } catch (e) { decErr = e.message; }
    const srv = app.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      const get = (path) => new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path }, (res) => {
          let raw = ''; res.on('data', c => raw += c);
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
        }).on('error', reject);
      });
      Promise.all([get('/api/health'), get('/')]).then(([h, root]) => {
        process.env.PAYMENTS_ENCRYPTION_KEY = 'configured-production-key-32-chars-minimum';
        return get('/api/health').then((hOk) => {
          console.log(JSON.stringify({ encErr, decErr, h, rootStatus: root.status, hOk }));
          srv.close();
        });
      }).catch((err) => { console.error(err); srv.close(); process.exit(1); });
    });
  `;
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    VERCEL: '1',
    PAYMENTS_ENCRYPTION_KEY: '',
    PAYMENTS_SECRET_ENCRYPTION_KEY: 'test-only-legacy-key-must-not-bypass-missing-new-key'
  };
  const result = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, `App must not crash on import in production: ${result.stderr}`);
  // stdout also carries one-line JSON access logs (observability); pick the result line.
  const out = result.stdout.trim().split('\n')
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .find((o) => o && 'encErr' in o);
  assert.ok(out, `result line missing from stdout: ${result.stdout}`);
  assert.match(out.encErr, /PAYMENTS_ENCRYPTION_KEY/);
  assert.match(out.decErr, /PAYMENTS_ENCRYPTION_KEY/);
  assert.equal(out.h.status, 200);
  assert.equal(out.h.body.ok, true);
  assert.equal(out.h.body.payments_crypto, 'misconfigured');
  assert.equal(out.rootStatus, 200);
  assert.equal(out.hOk.status, 200);
  assert.notEqual(out.hOk.body.payments_crypto, 'misconfigured');
});
test('legacy webhook secret decryption falls back read-only, re-encrypts on webhook success, and demo merchant rotates unreadable secrets', async () => {
  const nodeCrypto = require('crypto');
  const paymentsCrypto = require('../../neoviet360-backend/src/payments/crypto');
  const legacyEncryptWith = (rawKey, plaintext) => {
    const key = nodeCrypto.createHash('sha256').update(rawKey, 'utf8').digest();
    const iv = nodeCrypto.randomBytes(12);
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return `v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
  };

  const savedEnv = {
    newKey: process.env.PAYMENTS_ENCRYPTION_KEY,
    oldKey: process.env.PAYMENTS_SECRET_ENCRYPTION_KEY,
    jwt: process.env.JWT_SECRET
  };
  const fake = createFakePaymentsPrisma();
  const restore = fake.installOn(prisma);
  const originalConsole = { log: console.log, warn: console.warn, error: console.error };
  const logged = [];
  console.log = (...a) => logged.push(a.join(' '));
  console.warn = (...a) => logged.push(a.join(' '));
  console.error = (...a) => logged.push(a.join(' '));

  try {
    process.env.JWT_SECRET = 'test-only-legacy-jwt-derivation-key-32chars';
    process.env.PAYMENTS_ENCRYPTION_KEY = 'test-only-new-payments-encryption-key-32chars';

    // Path 1: Legacy PAYMENTS_SECRET_ENCRYPTION_KEY fallback + re-encrypt on webhook
    process.env.PAYMENTS_SECRET_ENCRYPTION_KEY = 'test-only-old-payments-secret-key-32chars';
    const { sha256Hex } = paymentsCrypto;
    const secretA = 'whsec_test_legacy_env_key_01';
    const cipherA = legacyEncryptWith(process.env.PAYMENTS_SECRET_ENCRYPTION_KEY, secretA);
    assert.equal(paymentsCrypto.decryptSecret(cipherA), secretA);

    // encryptSecret must always use PAYMENTS_ENCRYPTION_KEY (never legacy key)
    const freshCipher = paymentsCrypto.encryptSecret(secretA);
    delete process.env.PAYMENTS_SECRET_ENCRYPTION_KEY;
    assert.equal(paymentsCrypto.decryptSecret(freshCipher), secretA);

    process.env.PAYMENTS_SECRET_ENCRYPTION_KEY = 'test-only-old-payments-secret-key-32chars';
    const { merchant: mA } = await service.upsertMerchantForUser('u-legacy-env', {
      name: 'Legacy Env Shop', bankBin: '970436', accountNumber: '111222333', accountName: 'LEGACY A'
    });
    fake.getState().merchants.get(mA.id).webhookSecretEncrypted = cipherA;
    fake.getState().merchants.get(mA.id).webhookSecretHash = sha256Hex(secretA);

    const ts = Math.floor(Date.now() / 1000);
    const payloadA = { id: 'ev-leg-a1', transferType: 'in', transferAmount: 50000, content: 'no-ref', accountNumber: '111222333', bankBin: '970436' };
    const rawA = JSON.stringify(payloadA);
    // Invalid HMAC must NOT trigger re-encryption
    await assert.rejects(
      service.processSepayWebhook({
        merchantId: mA.id, rawBody: rawA, payload: payloadA,
        headers: { 'x-sepay-timestamp': String(ts), 'x-sepay-signature': 'sha256=' + '0'.repeat(64) }
      }),
      e => e.statusCode === 401
    );
    assert.equal(fake.getState().merchants.get(mA.id).webhookSecretEncrypted, cipherA);

    // Valid HMAC succeeds and persists re-encrypted secret under PAYMENTS_ENCRYPTION_KEY
    const sigA = paymentsCrypto.computeSepaySignature(ts, rawA, secretA);
    const resA = await service.processSepayWebhook({
      merchantId: mA.id, rawBody: rawA, payload: payloadA,
      headers: { 'x-sepay-timestamp': String(ts), 'x-sepay-signature': sigA }
    });
    assert.equal(resA.success, true);
    const updatedCipherA = fake.getState().merchants.get(mA.id).webhookSecretEncrypted;
    assert.notEqual(updatedCipherA, cipherA, 'Legacy secret must be re-encrypted and persisted');
    delete process.env.PAYMENTS_SECRET_ENCRYPTION_KEY;
    assert.equal(paymentsCrypto.decryptSecret(updatedCipherA), secretA);

    // Path 2: Legacy JWT_SECRET-derived key fallback + best-effort persistence when DB update fails
    const secretB = 'whsec_test_legacy_jwt_key_02';
    const cipherB = legacyEncryptWith(process.env.JWT_SECRET, secretB);
    assert.equal(paymentsCrypto.decryptSecret(cipherB), secretB);

    const { merchant: mB } = await service.upsertMerchantForUser('u-legacy-jwt', {
      name: 'Legacy JWT Shop', bankBin: '970436', accountNumber: '444555666', accountName: 'LEGACY B'
    });
    fake.getState().merchants.get(mB.id).webhookSecretEncrypted = cipherB;
    fake.getState().merchants.get(mB.id).webhookSecretHash = sha256Hex(secretB);

    // Simulate persistence error on merchant.update: webhook must still succeed (best-effort)
    fake.setOnBeforeOp(({ model, op }) => {
      if (model === 'merchant' && op === 'update') throw new Error('transient update error');
    });
    const payloadB1 = { id: 'ev-leg-b1', transferType: 'in', transferAmount: 25000, content: 'no-ref', accountNumber: '444555666', bankBin: '970436' };
    const rawB1 = JSON.stringify(payloadB1);
    const sigB1 = paymentsCrypto.computeSepaySignature(ts, rawB1, secretB);
    const resB1 = await service.processSepayWebhook({
      merchantId: mB.id, rawBody: rawB1, payload: payloadB1,
      headers: { 'x-sepay-timestamp': String(ts), 'x-sepay-signature': sigB1 }
    });
    assert.equal(resB1.success, true);
    fake.setOnBeforeOp(null);

    // Next webhook persists re-encryption cleanly
    const payloadB2 = { id: 'ev-leg-b2', transferType: 'in', transferAmount: 25000, content: 'no-ref', accountNumber: '444555666', bankBin: '970436' };
    const rawB2 = JSON.stringify(payloadB2);
    const sigB2 = paymentsCrypto.computeSepaySignature(ts, rawB2, secretB);
    const resB2 = await service.processSepayWebhook({
      merchantId: mB.id, rawBody: rawB2, payload: payloadB2,
      headers: { 'x-sepay-timestamp': String(ts), 'x-sepay-signature': sigB2 }
    });
    assert.equal(resB2.success, true);
    const updatedCipherB = fake.getState().merchants.get(mB.id).webhookSecretEncrypted;
    assert.notEqual(updatedCipherB, cipherB);
    process.env.JWT_SECRET = 'test-only-rotated-jwt-secret-different-32chars';
    assert.equal(paymentsCrypto.decryptSecret(updatedCipherB), secretB);

    // Path 3: Neither key decrypts -> decryptSecret throws, webhook rejects 401
    const unknownCipher = legacyEncryptWith('test-only-unknown-third-key-32-characters', 'whsec_test_unreadable');
    assert.throws(() => paymentsCrypto.decryptSecret(unknownCipher));

    // Path 4: ensureDemoMerchant re-encrypts legacy secret and rotates unreadable secret
    service._resetDemoMerchantUserCache();
    const demo1 = await service.ensureDemoMerchant();
    const demoLegacySecret = 'whsec_test_demo_legacy_03';
    const demoLegacyCipher = legacyEncryptWith(process.env.JWT_SECRET, demoLegacySecret);
    const demoLegacyHash = paymentsCrypto.sha256Hex(demoLegacySecret);
    fake.getState().merchants.get(demo1.id).webhookSecretEncrypted = demoLegacyCipher;
    fake.getState().merchants.get(demo1.id).webhookSecretHash = demoLegacyHash;

    const demoReencrypted = await service.ensureDemoMerchant();
    assert.equal(demoReencrypted.webhookSecretHash, demoLegacyHash, 'Legacy demo secret should be re-encrypted without rotating hash');
    assert.notEqual(demoReencrypted.webhookSecretEncrypted, demoLegacyCipher);
    assert.equal(paymentsCrypto.decryptSecret(demoReencrypted.webhookSecretEncrypted), demoLegacySecret);

    // Now corrupt with unknown key: neither key can decrypt -> ensureDemoMerchant must rotate
    fake.getState().merchants.get(demo1.id).webhookSecretEncrypted = unknownCipher;
    const demoRotated = await service.ensureDemoMerchant();
    assert.notEqual(demoRotated.webhookSecretHash, demoLegacyHash, 'Unreadable demo merchant secret must be rotated');
    assert.notEqual(demoRotated.webhookSecretEncrypted, unknownCipher);
    const rotatedPlain = paymentsCrypto.decryptSecret(demoRotated.webhookSecretEncrypted);
    assert.ok(rotatedPlain.startsWith('whsec_'));
    assert.equal(paymentsCrypto.sha256Hex(rotatedPlain), demoRotated.webhookSecretHash);

    // Ensure no secret value was ever logged
    const allLogs = logged.join('\n');
    for (const s of [secretA, secretB, demoLegacySecret, rotatedPlain]) {
      assert.ok(!allLogs.includes(s), 'Webhook secret must never be logged');
    }
  } finally {
    console.log = originalConsole.log; console.warn = originalConsole.warn; console.error = originalConsole.error;
    fake.setOnBeforeOp(null);
    restore();
    service._resetDemoMerchantUserCache();
    if (savedEnv.newKey === undefined) delete process.env.PAYMENTS_ENCRYPTION_KEY; else process.env.PAYMENTS_ENCRYPTION_KEY = savedEnv.newKey;
    if (savedEnv.oldKey === undefined) delete process.env.PAYMENTS_SECRET_ENCRYPTION_KEY; else process.env.PAYMENTS_SECRET_ENCRYPTION_KEY = savedEnv.oldKey;
    if (savedEnv.jwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedEnv.jwt;
  }
});
test('cards store only metadata and random token, and mask every response', async () => {
  const pan = '4111111111111111'; let stored;
  const saved = { query: prisma.$queryRaw, account: prisma.account.findFirst, create: prisma.card.create, many: prisma.card.findMany };
  prisma.$queryRaw = async () => [{ ok: 1 }]; health.resetDbHealthCache();
  prisma.account.findFirst = async () => ({ id: 'a', userId: 'u' });
  prisma.card.create = async ({ data }) => { stored = data; return { id: 'c', ...data }; };
  prisma.card.findMany = async () => [{ id: 'old', cardNumber: pan }];
  try {
    const r = await invoke(features.createCard, { userId: 'u', user: {}, body: { accountId: 'a', cardNumber: pan } });
    assert.equal(status(r), 201);
    assert.equal(stored.last4, '1111'); assert.equal(stored.brand, 'VISA');
    assert.ok(!JSON.stringify(stored).includes(pan));
    assert.match(stored.cardNumber, /^card_[a-f0-9-]+$/);
    assert.equal(r.body.cardNumber, '**** **** **** 1111');
    const list = await invoke(features.getCards, { userId: 'u', user: {} });
    assert.ok(!JSON.stringify(list.body).includes(pan));
    const demo = await invoke(features.createCard, { userId: 'mock-u', user: { mock: true }, body: { accountId: 'a', cardNumber: pan } });
    assert.equal(demo.body.cardNumber, '**** **** **** 1111');
  } finally {
    prisma.$queryRaw = saved.query; prisma.account.findFirst = saved.account;
    prisma.card.create = saved.create; prisma.card.findMany = saved.many; health.resetDbHealthCache();
  }
});
