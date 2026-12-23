const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, vnd, PASSWORD } = require('./harness');

let app;
let bank;
afterEach(() => app?.close());

const RECIPIENT = '9988776655';
const transfers = () => app.sent('POST', '/api/transfer');
const keyOf = (request) => request.headers['Idempotency-Key'];

async function openTransfer(over = {}, setup = () => {}) {
  bank = liveBackend(over);
  setup(bank.accounts);
  app = await openApp(bank);
  await signIn(app);
  await goToTransfer();
}
async function goToTransfer() {
  app.window.router.navigate('transfer');
  await app.waitFor(() => app.document.getElementById('transfer-form'), 'the transfer form');
}
async function fillAndContinue({ amount = 1_500_000, target = RECIPIENT, note = 'Tien nha' } = {}) {
  app.type('tf-target', target);
  app.type('tf-amount', String(amount));
  app.type('tf-note', note);
  app.submit('transfer-form');
  await continued();
}
/** The recipient is checked first; then the details are shown, or an error under a field. */
const continued = () => app.waitFor(() => app.isShown(app.byId('btn-submit-confirm')) || app.document.querySelector('#transfer-form [aria-invalid="true"]'), 'the details or an error');
const confirm = (password = PASSWORD) => {
  app.type('tf-confirm-password', password);
  app.byId('btn-submit-confirm').click();
};
const shownSourceBalance = () => app.byId('tf-source').selectedOptions[0].textContent;

test('nothing is sent before the user has seen the details and entered the password', async () => {
  await openTransfer();
  await fillAndContinue();
  assert.ok(app.isShown(app.byId('btn-submit-confirm')));
  assert.ok(!app.isShown(app.byId('transfer-form')));
  assert.equal(app.byId('conf-target').textContent, RECIPIENT);
  assert.equal(app.byId('conf-amount').textContent, vnd(1_500_000));
  assert.equal(app.byId('conf-note').textContent, 'Tien nha');

  app.byId('btn-submit-confirm').click(); // no password
  await app.settle();
  assert.ok(app.isShown(app.byId('confirm-password-error')));
  assert.equal(app.sent('POST', '/api/auth/verify-password').length, 0);
  assert.equal(transfers().length, 0);
});

test('a wrong password shows the error and sends no transfer', async () => {
  await openTransfer();
  await fillAndContinue();
  confirm('wrong');
  await app.waitFor(() => app.shows('Mật khẩu xác nhận không chính xác.'), 'the password error');
  assert.equal(transfers().length, 0);
  assert.ok(app.window.auth.isLoggedIn(), 'a wrong step-up password does not sign the user out');
  assert.equal(app.byId('btn-submit-confirm').disabled, false);
});

test('a confirmed transfer uses the real account and step-up token, then shows the new balance', async () => {
  await openTransfer();
  assert.ok(shownSourceBalance().includes(vnd(5_000_000)), 'the balance comes from the server, not from the demo file');
  await fillAndContinue();
  confirm();
  await app.waitFor(() => app.page() === 'dashboard', 'the dashboard after the transfer');

  assert.equal(transfers().length, 1);
  const [sent] = transfers();
  assert.equal(sent.body.fromAccountId, 'acc-live-main');
  assert.equal(sent.body.toAccountNumber, RECIPIENT);
  assert.equal(sent.body.amount, 1_500_000);
  assert.equal(sent.headers['X-Step-Up-Token'], 'step-up-1');
  assert.ok(keyOf(sent));
  await app.waitFor(() => app.shows(vnd(3_500_000 + 2_000_000)), 'the balance after the transfer on the dashboard');
});

test('a double click sends one request', async () => {
  let release;
  await openTransfer({ 'POST /api/transfer': () => new Promise((r) => { release = () => r({ status: 201, body: { id: 'tx-1' } }); }) });
  await fillAndContinue();
  confirm();
  app.byId('btn-submit-confirm').click();
  await app.waitFor(() => transfers().length > 0, 'the transfer request');
  app.byId('btn-submit-confirm').click();
  app.byId('btn-back-confirm').click();
  await app.settle();
  assert.equal(transfers().length, 1);
  assert.equal(app.sent('POST', '/api/auth/verify-password').length, 1);
  assert.ok(app.isShown(app.byId('btn-submit-confirm')), 'no way back to the form while the transfer is in flight');
  release();
  await app.waitFor(() => app.page() === 'dashboard', 'the dashboard');
});

test('a server error is shown, the balance is unchanged and a retry reuses the same key', async () => {
  let fail = true;
  await openTransfer({
    'POST /api/transfer': ({ body }) => {
      if (fail) return { status: 500, body: { message: 'Lỗi ghi sổ <b>tạm thời</b>' } };
      bank.accounts[0].balance = String(Number(bank.accounts[0].balance) - body.amount);
      return { status: 201, body: { id: 'tx-2' } };
    }
  });
  await fillAndContinue();
  confirm();
  await app.waitFor(() => app.shows('Lỗi ghi sổ <b>tạm thời</b>'), 'the server message, as text and not as markup');
  assert.equal(app.page(), 'transfer');
  assert.ok(!app.shows('GIAO DỊCH THÀNH CÔNG'));
  assert.ok(shownSourceBalance().includes(vnd(5_000_000)));
  assert.equal(app.window.state.accounts[0].balance, 5_000_000);

  // Going back and sending the same transfer again is a retry of the first one, not a second payment.
  fail = false;
  app.byId('btn-back-confirm').click();
  app.submit('transfer-form');
  await continued();
  confirm();
  await app.waitFor(() => app.page() === 'dashboard', 'the dashboard');
  assert.equal(transfers().length, 2);
  assert.equal(keyOf(transfers()[0]), keyOf(transfers()[1]));
});

test('a transfer with other details gets its own key', async () => {
  await openTransfer({ 'POST /api/transfer': () => ({ status: 500, body: { message: 'Lỗi máy chủ' } }) });
  await fillAndContinue({ amount: 100_000 });
  confirm();
  await app.waitFor(() => app.shows('Lỗi máy chủ'), 'the error');
  app.byId('btn-back-confirm').click();
  await fillAndContinue({ amount: 200_000 });
  confirm();
  await app.waitFor(() => transfers().length === 2, 'the second transfer');
  assert.notEqual(keyOf(transfers()[0]), keyOf(transfers()[1]));
});

test('an expired session is not reported as a successful transfer', async () => {
  await openTransfer({ 'POST /api/transfer': () => ({ status: 401, body: { message: 'Invalid or expired token' } }) });
  await fillAndContinue();
  confirm();
  await app.waitFor(() => app.page() === 'login', 'the login page');
  await app.settle();
  assert.ok(app.shows('Giao dịch chưa được thực hiện'));
  assert.ok(!app.shows('GIAO DỊCH THÀNH CÔNG'));
  assert.equal(app.page(), 'login');
});

test('more than the balance is refused before the confirmation step', async () => {
  await openTransfer();
  await fillAndContinue({ amount: 5_000_001 });
  assert.ok(app.shows('Số dư không đủ'));
  assert.ok(!app.isShown(app.byId('btn-submit-confirm')));
  assert.equal(transfers().length, 0);
});

test('accounts that cannot be loaded stop the transfer instead of falling back to demo accounts', async () => {
  await openTransfer({ 'GET /api/accounts': () => ({ status: 503, body: { message: 'DB down' } }) });
  assert.equal(app.byId('tf-source').options.length, 0);
  await fillAndContinue();
  await app.settle();
  assert.ok(app.shows('Chưa tải được tài khoản nguồn'));
  assert.ok(!app.isShown(app.byId('btn-submit-confirm')));
});
