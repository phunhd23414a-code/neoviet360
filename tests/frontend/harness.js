// Loads the real single-page app (index.html markup + every local script it lists, in order) into jsdom, against a
// fake backend. Tests drive it like a user: ids, roles, labels and visible text only, never CSS classes or layout,
// so they survive a visual redesign.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const SCRIPTS = [...INDEX.matchAll(/<script[^>]*\ssrc="(\.\/[^"]+)"/g)].map((m) => m[1]);
const MARKUP = INDEX.replace(/<script[\s\S]*?<\/script>/gi, '');

const vnd = (n) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(n);
const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/**
 * @param {object} [opts]
 * @param {object} [opts.routes]  'METHOD /path' -> (request) => {status, body} | Promise (throw = network failure)
 */
async function openApp({ routes = {} } = {}) {
  const table = {
    'GET /api/health': () => ({ body: { ok: true, db: 'connected' } }),
    'POST /api/system/wake': () => ({ body: { ok: true } }),
    ...routes
  };
  const requests = [];
  const dom = new JSDOM(MARKUP, {
    url: 'http://localhost:5500/',
    runScripts: 'dangerously', // inline onclick handlers are part of the real pages
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole()
  });
  const { window } = dom;
  const { document } = window;

  window.fetch = async (url, options = {}) => {
    const u = new URL(url, window.location.href);
    if (!u.pathname.startsWith('/api/')) {
      const file = path.join(ROOT, u.pathname);
      const ok = fs.existsSync(file);
      const text = ok ? fs.readFileSync(file, 'utf8') : '';
      return { ok, status: ok ? 200 : 404, text: async () => text, json: async () => JSON.parse(text) };
    }
    const request = {
      method: options.method || 'GET',
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      headers: options.headers || {},
      body: options.body ? JSON.parse(options.body) : null
    };
    requests.push(request);
    const handler = table[`${request.method} ${request.path}`];
    const { status = 200, body = {} } = handler ? await handler(request) : { status: 404, body: { message: 'Not found' } };
    return { ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body };
  };

  // Third-party globals the pages expect from CDNs.
  window.lucide = { createIcons() {} };
  window.Chart = class { static register() {} destroy() {} update() {} };
  window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => ({ addColorStop() {} }), set: () => true });
  window.scrollTo = () => {};
  window.TextEncoder = TextEncoder; // jsdom has none
  // Short waits (animations, polling) run at once; long ones (toasts, request timeouts) keep their length.
  const speedUp = (real) => (fn, ms = 0, ...args) => real.call(window, fn, ms > 3000 ? ms : Math.min(ms, 10), ...args);
  window.setTimeout = speedUp(window.setTimeout);
  window.setInterval = speedUp(window.setInterval);

  const context = dom.getInternalVMContext();
  const silent = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
  Object.assign(window.console, silent);
  for (const src of SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, src), 'utf8'), context, { filename: src });
  }
  await window.router.init();

  const byId = (id) => {
    const el = document.getElementById(id);
    assert.ok(el, `#${id} is not on the page`);
    return el;
  };
  /** Hidden the way the app hides things today (`hidden` class) or any standard way a redesign may use. */
  const isShown = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.hidden || n.classList.contains('hidden') || n.style.display === 'none') return false;
    }
    return Boolean(el);
  };
  const visibleText = (el = document.body) => {
    let out = '';
    const walk = (n) => {
      if (n.nodeType === 3) out += ` ${n.data}`;
      else if (n.nodeType === 1 && !n.hidden && !n.classList.contains('hidden') && n.style.display !== 'none') n.childNodes.forEach(walk);
    };
    walk(el);
    return squash(out);
  };
  async function waitFor(check, what) {
    const until = Date.now() + 4000;
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() > until) assert.fail(`timed out waiting for ${what}; page shows: ${visibleText().slice(0, 600)}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  }
  /** Let pending promises and shortened timers run, before asserting that something did NOT happen. */
  const settle = () => new Promise((r) => setTimeout(r, 60));
  const type = (id, value) => {
    const input = byId(id);
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const submit = (formId) => {
    const button = byId(formId).querySelector('button[type="submit"], button:not([type])');
    assert.ok(button, `#${formId} has a submit button`);
    button.click();
  };
  const button = (label, within = document.body) => {
    const found = [...within.querySelectorAll('button, [role="button"]')].find((b) => squash(b.textContent) === label);
    assert.ok(found, `button "${label}" is on the page`);
    return found;
  };

  return {
    window, document, requests, routes: table, byId, isShown, visibleText, waitFor, settle, type, submit, button,
    sent: (method, p) => requests.filter((r) => r.method === method && r.path === p),
    shows: (text) => visibleText().includes(squash(text)),
    page: () => window.location.hash.replace('#/', ''),
    /** Everything the browser would keep after the tab is reused. */
    stored: () => JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }]),
    close: () => window.close()
  };
}

// ---- A small live backend: one user, two accounts, money moves only on a successful transfer. ----
const LIVE_USER = { id: 'user-live-1', email: 'admin@neoviet360.vn', name: 'Trần Thị Live', provider: 'LOCAL', hasPassword: true };
const PASSWORD = 'password123';

function liveBackend(over = {}) {
  // Shapes as the API returns them: enum in capitals, Prisma Decimal serialised as a string.
  const accounts = [
    { id: 'acc-live-main', type: 'CHECKING', name: 'Tài khoản chính', balance: '5000000', currency: 'VND', accountNumber: '1234567890', isDefault: true },
    { id: 'acc-live-save', type: 'SAVINGS', name: 'Tiết kiệm', balance: '2000000', currency: 'VND', accountNumber: '0987654321', isDefault: false }
  ];
  const transactions = [
    { id: 'tx-old', type: 'EXPENSE', category: 'BILLS', amount: '320000', currency: 'VND', status: 'COMPLETED', description: 'Tiền điện tháng 11', fromAccountId: 'acc-live-main', createdAt: '2026-12-01T03:00:00.000Z' }
  ];
  const routes = {
    'GET /api/transactions': () => ({ body: transactions.map((t) => ({ ...t })) }),
    'POST /api/auth/login': ({ body }) => (body.email === LIVE_USER.email && body.password === PASSWORD
      ? { body: { token: 'live-token', user: LIVE_USER, mode: 'live' } }
      : { status: 401, body: { message: 'Email hoặc mật khẩu không chính xác.' } }),
    'GET /api/accounts': () => ({ body: accounts.map((a) => ({ ...a })) }),
    'POST /api/auth/verify-password': ({ body }) => (body.password === PASSWORD
      ? { body: { ok: true, stepUpToken: 'step-up-1' } }
      : { status: 401, body: { message: 'Mật khẩu xác nhận không chính xác.' } }),
    'POST /api/transfer': ({ body }) => {
      const from = accounts.find((a) => a.id === body.fromAccountId);
      if (!from) return { status: 404, body: { message: 'Source account not found' } };
      from.balance = String(Number(from.balance) - body.amount);
      transactions.unshift({ id: 'tx-1', type: 'TRANSFER', category: 'TRANSFER', amount: String(body.amount), currency: 'VND', status: 'COMPLETED', description: body.description, fromAccountId: from.id, createdAt: new Date().toISOString() });
      return { status: 201, body: { id: 'tx-1', status: 'COMPLETED', amount: String(body.amount) } };
    },
    'GET /api/fx-rates': () => ({ body: [['USD', 0.00004], ['EUR', 0.000035], ['JPY', 0.006]].map(([toCurrency, rate]) => ({ fromCurrency: 'VND', toCurrency, rate: String(rate), source: 'exchangerate-api', fetchedAt: '2026-12-24T01:30:00.000Z' })) }),
    'GET /api/transfer/recipients': () => ({ body: { saved: [], recent: [] } }),
    'GET /api/transfer/recipient': ({ query }) => (query.accountNumber === '9988776655'
      ? { body: { accountNumber: '9988776655', holderName: 'Lê Văn Nhận', currency: 'VND', own: false } }
      : { status: 404, body: { message: 'Không tìm thấy số tài khoản này ở NeoViet. Bạn kiểm tra lại số nhé.' } }),
    ...over
  };
  return { accounts, transactions, routes };
}

async function signIn(app, { email = LIVE_USER.email, password = PASSWORD } = {}) {
  app.type('login-username', email);
  app.type('login-password', password);
  app.submit('spa-login-form');
  await app.waitFor(() => app.page() === 'dashboard', 'the dashboard after login');
}

module.exports = { openApp, liveBackend, signIn, vnd, squash, LIVE_USER, PASSWORD };
