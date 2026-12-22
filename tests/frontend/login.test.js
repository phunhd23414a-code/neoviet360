const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, LIVE_USER } = require('./harness');

let app;
afterEach(() => app?.close());

const dbDown = () => ({ status: 503, body: { message: 'Database service temporarily unavailable' } });
const isSignedIn = () => app.window.auth.isLoggedIn();
const submitted = () => app.waitFor(() => app.sent('POST', '/api/auth/login').length === 1, 'the login request');

test('an account card fills the form with its credentials, and those are what is sent', async () => {
  app = await openApp(liveBackend());
  const cards = [...app.document.querySelectorAll('[data-login-account]')];
  assert.equal(cards.length, 2);
  for (const card of [cards[1], cards[0], cards[1]]) {
    card.click();
    assert.equal(app.byId('login-username').value, card.dataset.email);
    assert.equal(app.byId('login-password').value, card.dataset.password);
    assert.deepEqual(cards.map((c) => c.getAttribute('aria-pressed')), cards.map((c) => String(c === card)));
  }
  app.submit('spa-login-form');
  await submitted();
  assert.deepEqual(app.sent('POST', '/api/auth/login')[0].body, { email: 'demo@neoviet360.vn', password: 'demo123' });
});

test('typing other credentials clears the selected card', async () => {
  app = await openApp(liveBackend());
  app.type('login-username', 'someone@example.com');
  assert.equal(app.document.querySelector('[data-login-account][aria-pressed="true"]'), null);
});

test('correct credentials open a live session on the dashboard', async () => {
  app = await openApp(liveBackend());
  assert.ok(app.isShown(app.byId('spa-login-form')));
  await signIn(app);
  assert.ok(isSignedIn());
  assert.equal(app.window.auth.getConnectionMode(), 'live');
  assert.equal(app.window.auth.getUser().id, LIVE_USER.id);
  assert.ok(app.isShown(app.byId('main-content')));
  assert.ok(!app.isShown(app.byId('auth-layout')));
});

for (const [name, login] of [
  ['the server answers 503', dbDown],
  ['the server cannot be reached', () => { throw new TypeError('Failed to fetch'); }]
]) {
  test(`database down (${name}): a listed account still opens a demo session`, async () => {
    app = await openApp({ routes: { 'POST /api/auth/login': login } });
    await signIn(app);
    assert.ok(isSignedIn());
    assert.equal(app.window.auth.getConnectionMode(), 'demo');
    assert.ok(app.shows('chế độ Demo'), 'the user is told this is demo mode');
  });
}

test('database down: a wrong password does not open a demo session', async () => {
  app = await openApp({ routes: { 'POST /api/auth/login': dbDown } });
  app.type('login-password', 'not-the-password');
  app.submit('spa-login-form');
  await app.waitFor(() => app.shows('Database service temporarily unavailable'), 'the error message');
  assert.equal(isSignedIn(), false);
  assert.equal(app.page(), 'login');
});

test('a wrong password shows the error, stays on the login page and opens no session', async () => {
  app = await openApp({
    // Refuse even the listed demo pair: a 401 must never fall back to the local demo session.
    routes: { 'POST /api/auth/login': () => ({ status: 401, body: { message: 'Email hoặc mật khẩu không chính xác.' } }) }
  });
  app.submit('spa-login-form');
  await app.waitFor(() => app.shows('Email hoặc mật khẩu không chính xác.'), 'the error message');
  assert.equal(isSignedIn(), false);
  assert.equal(app.page(), 'login');
  assert.ok(!app.stored().includes('neoviet_token'));
  assert.equal(app.byId('btn-submit-login').disabled, false, 'the user can try again');
});

test('registration: a refused request is shown and opens no session', async () => {
  app = await openApp({ routes: { 'POST /api/auth/register': () => ({ status: 429, body: { message: 'Quá nhiều lần thử.' } }) } });
  app.byId('btn-open-register').click();
  app.type('register-name', 'Người Mới');
  app.type('register-email', 'moi@example.com');
  app.type('register-password', 'matkhau-moi');
  app.submit('register-form');
  await app.waitFor(() => app.shows('Quá nhiều lần thử.'), 'the error message');
  assert.equal(isSignedIn(), false);
});
