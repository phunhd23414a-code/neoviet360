const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn } = require('./harness');

let app;
afterEach(() => app?.close());

const KEY = 'neoviet_session_expires_at';
const MIN = 60 * 1000;
const store = () => app.window.sessionStorage;
const left = () => Number(store().getItem(KEY)) - Date.now();
/** As if the person signed in, and last touched the page, `ago` ms ago. */
const lastUse = (ago) => { store().setItem(KEY, String(Date.now() + 15 * MIN - ago)); app.window.auth._touchedAt = Date.now() - ago; };
const press = () => app.document.body.dispatchEvent(new app.window.Event('pointerdown', { bubbles: true }));
const IDLE = 'không thao tác trong 15 phút';

async function open(over) {
  app = await openApp(liveBackend(over));
  app.window.auth.watchIdle(); // utils/start.js does this in the browser
  await signIn(app);
}

test('using the page starts the 15 minutes again', async () => {
  await open();
  lastUse(14 * MIN);
  assert.ok(left() < 2 * MIN);
  press();
  assert.ok(left() > 14 * MIN);
  assert.ok(app.window.auth.isLoggedIn());
});

test('15 minutes without use: signed out, told why, and back on the same page after signing in', async () => {
  await open();
  app.window.router.navigate('transfer');
  await app.waitFor(() => app.document.getElementById('transfer-form'), 'the transfer form');
  lastUse(16 * MIN);
  app.window.auth.checkIdle();
  await app.waitFor(() => app.page() === 'login' && app.document.getElementById('spa-login-form'), 'the login page');
  assert.ok(app.shows(IDLE));
  assert.equal(app.window.api.token, null);
  app.submit('spa-login-form');
  await app.waitFor(() => app.page() === 'transfer', 'the page from before');
});

test('the first touch after the time is over does not bring the session back', async () => {
  await open();
  lastUse(16 * MIN);
  press();
  await app.waitFor(() => app.page() === 'login', 'the login page');
  assert.ok(app.shows(IDLE));
});

test('nobody is signed out while money is on its way', async () => {
  await open();
  app.window.api.writing = 1;
  lastUse(16 * MIN);
  app.window.auth.checkIdle();
  assert.ok(app.window.api.token);
  app.window.api.writing = 0;
});

test('the QR page of a shop waits for payments: it counts as use', async () => {
  await open();
  app.window.state.currentPage = 'collect';
  lastUse(14 * MIN);
  app.window.auth.checkIdle();
  assert.ok(left() > 14 * MIN);
});

test('signing out yourself gives no notice', async () => {
  await open();
  app.window.auth.logout();
  await app.waitFor(() => app.page() === 'login', 'the login page');
  assert.equal(app.document.getElementById('login-ended'), null);
});

test('the server ended the session: another reason is shown', async () => {
  await open({ 'GET /api/transactions': () => ({ body: [] }) });
  app.routes['GET /api/accounts'] = () => ({ status: 401, body: { message: 'expired' } });
  await app.window.api.accounts.list();
  await app.waitFor(() => app.document.getElementById('login-ended'), 'the notice');
  assert.ok(app.shows('Phiên đăng nhập đã kết thúc'));
  assert.ok(!app.shows(IDLE));
});
