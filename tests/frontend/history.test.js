// A live session shows the account's real history, including the transfer just made.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, vnd, PASSWORD } = require('./harness');

let app;
afterEach(() => app?.close());

async function openHistory() {
  app.window.router.navigate('activity');
  await app.waitFor(() => app.shows('Lịch sử giao dịch'), 'the history page');
}

test('the history of a live session comes from the server, not from the demo file', async () => {
  app = await openApp(liveBackend());
  await signIn(app);
  await openHistory();
  assert.ok(app.shows('Tiền điện tháng 11'));
  assert.ok(app.shows(vnd(320_000)));
  assert.ok(!app.shows('Highlands Coffee'), 'demo transactions are not mixed in');
});

test('a completed transfer appears in the history without signing in again', async () => {
  app = await openApp(liveBackend());
  await signIn(app);
  app.window.router.navigate('transfer');
  await app.waitFor(() => app.document.getElementById('transfer-form'), 'the transfer form');
  app.type('tf-target', '9988776655');
  app.type('tf-amount', '1500000');
  app.type('tf-note', 'Tien nha thang 12');
  app.submit('transfer-form');
  await app.waitFor(() => app.isShown(app.document.getElementById('tf-confirm-password')), 'the confirmation');
  app.type('tf-confirm-password', PASSWORD);
  app.byId('btn-submit-confirm').click();
  await app.waitFor(() => app.page() === 'dashboard', 'the dashboard after the transfer');
  await openHistory();
  assert.ok(app.shows('Tien nha thang 12'));
  assert.ok(app.shows(vnd(1_500_000)));
});

test('a transfer note cannot inject markup: other visitors of a shared account read it', async () => {
  const bank = liveBackend();
  bank.transactions[0].description = `<img src=x onerror="window.pwned=1">');window.pwned=1;('&lt;b id=x&gt;`;
  app = await openApp(bank);
  await signIn(app);
  for (const page of ['activity', 'dashboard']) {
    app.window.router.navigate(page);
    await app.waitFor(() => app.shows('onerror'), `the note on ${page}`);
    for (const row of app.document.querySelectorAll('[onclick*="onerror"]')) row.click();
    await app.settle();
    assert.equal(app.document.querySelector('img[src="x"], b#x'), null);
    assert.equal(app.window.pwned, undefined);
  }
});

test('when the history cannot be loaded, no demo transactions are shown instead', async () => {
  app = await openApp(liveBackend({ 'GET /api/transactions': () => ({ status: 500, body: { message: 'x' } }) }));
  await signIn(app);
  app.window.router.navigate('activity');
  await app.waitFor(() => app.shows('Chưa tải được lịch sử giao dịch'), 'the error');
  assert.ok(!app.shows('Highlands Coffee'));
});

test('a wide screen shows the details next to the list, a narrow one in a dialog', async () => {
  app = await openApp(liveBackend());
  await signIn(app);
  let wide = true;
  app.window.matchMedia = () => ({ matches: wide, addEventListener() {} });
  await openHistory();
  const panel = () => app.byId('activity-detail');
  const row = () => app.document.querySelector('#log-container [data-tx]');
  const dialogOpen = () => Boolean(app.document.querySelector('#neo-modal-content .nv-dialog')) && !app.document.querySelector('.nv-modal').classList.contains('hidden');
  row().click();
  assert.equal(panel().hidden, false);
  assert.equal(row().getAttribute('aria-current'), 'true');
  assert.ok(panel().textContent.includes('Chia sẻ biên lai'));
  assert.equal(dialogOpen(), false);
  panel().querySelector('[data-activity="close"]').click();
  assert.equal(panel().hidden, true);
  wide = false;
  row().click();
  await app.waitFor(dialogOpen, 'the dialog');
  assert.ok(app.shows('Chi tiết giao dịch'));
});
