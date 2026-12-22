const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, LIVE_USER } = require('./harness');

let app;
afterEach(() => app?.close());

const ME = '/api/v1/merchants/me';

async function assertSignedOut() {
  await app.waitFor(() => app.page() === 'login' && app.document.getElementById('spa-login-form'), 'the login page');
  await app.settle();
  assert.equal(app.window.auth.isLoggedIn(), false);
  assert.equal(app.window.auth.getUser(), null);
  assert.equal(app.window.api.token, null);
  for (const trace of ['live-token', LIVE_USER.name, 'acc-live-main', '1234567890']) {
    assert.ok(!app.stored().includes(trace), `"${trace}" is still in browser storage`);
  }
  assert.equal(app.window.state.accounts.length, 0);
}

test('"Đăng xuất" ends the session and a protected page leads back to login', async () => {
  app = await openApp(liveBackend());
  await signIn(app);
  assert.ok(app.stored().includes('live-token'));
  app.window.state.save(); // what the savings / FX pages do
  app.button('Đăng xuất', app.byId('header-container')).click();
  await assertSignedOut();

  app.window.router.navigate('transfer');
  await app.settle();
  assert.equal(app.page(), 'login');
  assert.equal(app.document.getElementById('transfer-form'), null);

  await app.window.api.accounts.list();
  assert.equal(app.requests.at(-1).headers.Authorization, undefined, 'later requests carry no token');
});

test('the logout dialog asks first: cancel keeps the session, confirm ends it', async () => {
  app = await openApp(liveBackend());
  await signIn(app);
  app.window.eval('LogoutModal.open()');
  app.button('Huỷ', app.byId('logout-modal')).click();
  await app.settle();
  assert.ok(app.window.auth.isLoggedIn());
  app.window.eval('LogoutModal.open()');
  app.byId('btn-confirm-logout').click();
  await assertSignedOut();
});

test('the next user on the same tab does not see the previous shop, its QR request or its API key', async () => {
  let shop = { bankName: 'Vietcombank', accountNumber: '1234567890', accountName: 'CUA HANG CU' };
  const { routes } = liveBackend({
    [`GET ${ME}`]: () => ({ body: { merchant: shop, banks: [] } }),
    [`GET ${ME}/payment-intents`]: () => ({ body: { data: [] } }),
    [`GET ${ME}/reconciliation`]: () => ({ body: { unmatchedEvents: [] } }),
    [`GET ${ME}/api-keys`]: () => ({ body: { data: [] } })
  });
  app = await openApp({ routes });
  await signIn(app);
  Object.assign(app.window.CollectPage._state, {
    lastRevealedApiKey: 'nv_live_OLD_USER_KEY',
    currentIntent: { id: 'pi_old', referenceCode: 'NVOLDUSER', status: 'CREATED', amountVnd: 1000, receivedAmountVnd: 0, expiresAt: new Date().toISOString() }
  });
  const openShop = async () => {
    app.window.router.navigate('collect');
    await app.waitFor(() => app.document.getElementById('collect-charge-form'), 'the collection page');
  };
  await openShop();
  assert.ok(app.shows('NVOLDUSER'));

  app.window.auth.logout();
  await assertSignedOut();
  assert.ok(!app.document.documentElement.outerHTML.includes('NVOLDUSER'), 'nothing is left in the hidden page either');

  shop = { ...shop, accountName: 'CUA HANG MOI', accountNumber: '555' };
  await signIn(app);
  await openShop();
  assert.ok(!app.shows('NVOLDUSER'));
  app.document.querySelector('[data-collect-tab="settings"]').click();
  await app.waitFor(() => app.document.documentElement.outerHTML.includes('CUA HANG MOI'), 'the shop settings');
  assert.ok(!app.document.documentElement.outerHTML.includes('nv_live_OLD_USER_KEY'));
});
