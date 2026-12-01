const assert = require('assert');
const http = require('http');

const prisma = require('../neoviet360-backend/src/config/prisma');
const { resetDbHealthCache } = require('../neoviet360-backend/src/utils/dbHealth');
const app = require('../neoviet360-backend/src/app');

function httpRequest({ port, method = 'GET', path, body = null, headers = {} }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, raw, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  // Simulate paused/unreachable Supabase database cleanly
  const originalQueryRaw = prisma.$queryRaw;
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  prisma.$queryRaw = () => Promise.reject(new Error("Can't reach database server (simulated pause)"));
  delete process.env.GEMINI_API_KEY;
  resetDbHealthCache();

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  try {
    // 1. GET /api/health returns 200 JSON in demo fallback mode
    const health = await httpRequest({ port, path: '/api/health?force=true' });
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.json.ok, true);
    assert.strictEqual(health.json.db, 'demo_fallback');
    assert.strictEqual(health.json.mode, 'demo');

    // 2. POST /api/system/wake returns 200 JSON even when Supabase Management API env vars are absent
    const wake = await httpRequest({ port, method: 'POST', path: '/api/system/wake' });
    assert.strictEqual(wake.status, 200);
    assert.strictEqual(wake.json.ok, true);
    assert.strictEqual(wake.json.mode, 'demo');

    // 3. POST /api/auth/login with demo credentials succeeds with mock token
    const login = await httpRequest({
      port,
      method: 'POST',
      path: '/api/auth/login',
      body: { email: 'admin@neoviet360.vn', password: 'password123' }
    });
    assert.strictEqual(login.status, 200);
    assert(login.json.token, 'Expected JWT token');
    assert.strictEqual(login.json.mode, 'demo');
    assert.strictEqual(login.json.dbStatus, 'paused_or_unreachable');
    assert.strictEqual(login.json.user.email, 'admin@neoviet360.vn');

    const authHeaders = { Authorization: `Bearer ${login.json.token}` };

    // 4. POST /api/auth/login with wrong password returns 401 JSON
    const badLogin = await httpRequest({
      port,
      method: 'POST',
      path: '/api/auth/login',
      body: { email: 'admin@neoviet360.vn', password: 'wrongpassword' }
    });
    assert.strictEqual(badLogin.status, 401);
    assert(badLogin.json && badLogin.json.message);

    // 5. Protected endpoints work seamlessly with mock token & authGuard
    const me = await httpRequest({ port, path: '/api/auth/me', headers: authHeaders });
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.json.user.email, 'admin@neoviet360.vn');
    assert.strictEqual(me.json.mode, 'demo');

    const accounts = await httpRequest({ port, path: '/api/accounts', headers: authHeaders });
    assert.strictEqual(accounts.status, 200);
    assert(Array.isArray(accounts.json) && accounts.json.length > 0);
    assert.strictEqual(accounts.headers['x-neoviet-mode'], 'demo');

    const transactions = await httpRequest({ port, path: '/api/transactions', headers: authHeaders });
    assert.strictEqual(transactions.status, 200);
    assert(Array.isArray(transactions.json) && transactions.json.length > 0);

    const budgets = await httpRequest({ port, path: '/api/budgets', headers: authHeaders });
    assert.strictEqual(budgets.status, 200);
    assert(Array.isArray(budgets.json) && budgets.json.length > 0);

    // 6. Payment endpoints work with updated payloads
    const ewallet = await httpRequest({
      port,
      method: 'POST',
      path: '/api/payment/ewallet',
      headers: authHeaders,
      body: { action: 'TOPUP', amount: 500000, accountId: 'acc-main-001' }
    });
    assert.strictEqual(ewallet.status, 201);
    assert.strictEqual(ewallet.json.mode, 'demo');

    const qrpay = await httpRequest({
      port,
      method: 'POST',
      path: '/api/payment/qrpay',
      headers: authHeaders,
      body: { qrContent: 'https://neoviet360.vn/pay/test', amount: 250000, accountId: 'acc-main-001' }
    });
    assert.strictEqual(qrpay.status, 201);
    assert.strictEqual(qrpay.json.mode, 'demo');

    const billPay = await httpRequest({
      port,
      method: 'POST',
      path: '/api/payment/bill/pay',
      headers: authHeaders,
      body: { billerCode: 'EVN_HCMC', customerCode: 'PE123456', amount: 1250000, accountId: 'acc-main-001' }
    });
    assert.strictEqual(billPay.status, 200);
    assert.strictEqual(billPay.json.status, 'PAID');

    // 7. AI chat falls back cleanly in Vietnamese when GEMINI_API_KEY is unset
    const chat = await httpRequest({
      port,
      method: 'POST',
      path: '/api/chat',
      headers: authHeaders,
      body: { message: 'Phân tích chi tiêu và ngân sách giúp tôi' }
    });
    assert.strictEqual(chat.status, 200);
    assert(typeof chat.json.reply === 'string' && chat.json.reply.length > 20);
    assert.strictEqual(chat.json.source, 'smart_assistant');

    // 8. Unknown /api/* route returns JSON 404 (never HTML)
    const missing = await httpRequest({ port, path: '/api/nonexistent-endpoint' });
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.json.ok, false);

    console.log('auth, health, payment & fallback backend tests passed');
  } finally {
    prisma.$queryRaw = originalQueryRaw;
    if (originalGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    }
    resetDbHealthCache();
    await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
