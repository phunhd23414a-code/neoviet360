const assert = require('assert');
const api = require('../utils/api-adapter');

const { APIAdapter, safeParseResponse } = api;

function makeMockResponse(status, bodyText) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => bodyText
  };
}

async function run() {
  // 1. safeParseResponse handles empty body, 204, 504, HTML, and JSON safely
  assert.strictEqual(await safeParseResponse(makeMockResponse(204, '')), null);
  assert.strictEqual(await safeParseResponse(makeMockResponse(504, '')), null);
  assert.strictEqual(await safeParseResponse(makeMockResponse(500, '   ')), null);

  const htmlParsed = await safeParseResponse(
    makeMockResponse(502, '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>')
  );
  assert.strictEqual(htmlParsed._nonJson, true);
  assert(htmlParsed.message.includes('HTTP 502'));

  const validParsed = await safeParseResponse(makeMockResponse(200, '{"ok":true,"mode":"demo"}'));
  assert.deepStrictEqual(validParsed, { ok: true, mode: 'demo' });

  // 2. Verify API namespaces exist (system, analytics, payment aliases)
  assert.strictEqual(typeof api.system.health, 'function');
  assert.strictEqual(typeof api.system.wake, 'function');
  assert.strictEqual(typeof api.analytics.summary, 'function');
  assert.strictEqual(typeof api.analytics.monthlySpending, 'function');
  assert.strictEqual(typeof api.analytics.categoryBreakdown, 'function');
  assert.strictEqual(typeof api.analytics.cohortRetention, 'function');
  assert.strictEqual(typeof api.analytics.anomalies, 'function');
  assert.strictEqual(typeof api.analytics.forecast, 'function');
  assert.strictEqual(typeof api.analytics.userSegments, 'function');
  assert.strictEqual(typeof api.billpay.create, 'function');
  assert.strictEqual(typeof api.payments.ewallet, 'function');
  assert.strictEqual(typeof api.payments.qrpay, 'function');

  // 3. Test APIAdapter.request with mocked fetch
  const originalFetch = global.fetch;
  const originalWindow = global.window;

  let logoutCalls = 0;
  global.window = {
    auth: {
      logout: () => {
        logoutCalls += 1;
      }
    },
    location: { hash: '' }
  };

  const client = new APIAdapter('http://mock.local');

  try {
    // 3a. Empty 504 on login does NOT throw "Unexpected end of JSON input"
    global.fetch = async () => makeMockResponse(504, '');
    await assert.rejects(
      () => client.auth.login('admin@neoviet360.vn', 'password123'),
      (err) => {
        assert.strictEqual(err.status, 504);
        assert(!/Unexpected end of JSON input/i.test(err.message));
        return true;
      }
    );
    assert.strictEqual(logoutCalls, 0);

    // 3b. HTML 502 on login throws friendly message without SyntaxError
    global.fetch = async () => makeMockResponse(502, '<html><body>Gateway error</body></html>');
    await assert.rejects(
      () => client.auth.login('admin@neoviet360.vn', 'password123'),
      (err) => {
        assert.strictEqual(err.status, 502);
        assert(!/Unexpected token/i.test(err.message));
        return true;
      }
    );
    assert.strictEqual(logoutCalls, 0);

    // 3c. 401 on /api/auth/login throws server message and does NOT call window.auth.logout()
    global.fetch = async () =>
      makeMockResponse(401, JSON.stringify({ message: 'Email hoặc mật khẩu không chính xác.' }));
    await assert.rejects(
      () => client.auth.login('admin@neoviet360.vn', 'wrong-pass'),
      (err) => {
        assert.strictEqual(err.status, 401);
        assert.strictEqual(err.message, 'Email hoặc mật khẩu không chính xác.');
        return true;
      }
    );
    assert.strictEqual(logoutCalls, 0, 'Login 401 must not trigger auth.logout()');

    // 3d. 401 on protected endpoint DOES trigger window.auth.logout() and returns null
    global.fetch = async () => makeMockResponse(401, JSON.stringify({ message: 'Invalid token' }));
    const protectedRes = await client.accounts.list();
    assert.strictEqual(protectedRes, null);
    assert.strictEqual(logoutCalls, 1, 'Protected endpoint 401 should trigger auth.logout()');
  } finally {
    global.fetch = originalFetch;
    global.window = originalWindow;
  }

  console.log('api-adapter resilience tests passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
