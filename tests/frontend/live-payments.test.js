// QR, phone top-up, bills, wallet, scheduled payments, split bills and Collect for a signed-in account, driven through
// the real app: the page sends one payment, shows the new balance, and what was paid leaves the list.
const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, vnd } = require('./harness');

let app;
afterEach(async () => { await app?.settle(); app?.close(); }); // let the last refresh finish first
const click = (selector) => {
  const el = app.document.querySelector(selector);
  assert.ok(el, `${selector} is on the page`);
  el.click();
};
const keyOf = (request) => request.headers['Idempotency-Key'];

/** A live backend whose payments take money from the main account, like the server does. */
async function openLive(page, ready, over = {}) {
  const bank = liveBackend();
  const main = bank.accounts[0];
  const pay = (amount) => { main.balance = String(Number(main.balance) - amount); return Number(main.balance); };
  Object.assign(bank.routes, {
    'POST /api/payment/qrpay': ({ body }) => ({ status: 201, body: { id: 'p1', balance: pay(body.amount) } }),
    'POST /api/payment/topups': ({ body }) => ({ status: 201, body: { id: 'p2', balance: pay(body.amount) } })
  }, typeof over === 'function' ? over(bank, pay) : over);
  app = await openApp(bank);
  await signIn(app);
  app.window.router.navigate(page);
  await app.waitFor(() => app.document.querySelector(ready), ready);
  return bank;
}

test('QR: the payment is sent once with a key and the new balance is shown', async () => {
  await openLive('qr-pay', '#qr-pay-form');
  click('#btn-qr-sample');
  app.type('qr-amount-input', '25000');
  app.submit('qr-pay-form');
  assert.equal(app.sent('POST', '/api/payment/qrpay').length, 0, 'nothing is paid before the review');
  assert.ok(app.shows('Xem lại trước khi trả'));
  app.window.Modal.close(); // went back: still nothing
  await app.settle();
  app.submit('qr-pay-form');
  app.byId('btn-confirm-pay').click();
  await app.waitFor(() => app.shows('Đã trả tiền (mô phỏng)'), 'the result');
  const [sent, ...more] = app.sent('POST', '/api/payment/qrpay');
  assert.equal(more.length, 0);
  assert.deepEqual([sent.body.amount, sent.body.accountId], [25000, 'acc-live-main']);
  assert.ok(keyOf(sent).length >= 16);
  assert.ok(app.shows(vnd(4_975_000)));
  assert.equal(app.window.eval('state.accounts[0].balance'), 4_975_000, 'other pages show the same balance');
  app.window.Modal.close();
  assert.equal(app.byId('qr-data-input').value, '', 'the form is empty again');
  assert.ok(app.byId('main-content').textContent.includes(vnd(4_975_000)), 'the form shows the new balance');
});

test('QR: a pasted VietQR text fills in the amount and the receiving account', async () => {
  await openLive('qr-pay', '#qr-pay-form');
  const { buildVietQrPayload } = require('../../neoviet360-backend/src/payments/vietqr');
  app.type('qr-data-input', buildVietQrPayload({ bankBin: '970436', accountNumber: '0123456789', amountVnd: 45000, purpose: 'NV1' }));
  app.submit('qr-pay-form');
  app.byId('btn-confirm-pay').click();
  await app.waitFor(() => app.sent('POST', '/api/payment/qrpay').length, 'the payment');
  const { body } = app.sent('POST', '/api/payment/qrpay')[0];
  assert.deepEqual([body.amount, body.merchantName], [45000, 'Tài khoản 0123456789']);
});

test('top-up: a lost answer is retried with the same key, the next payment gets a new one; a refusal is shown', async () => {
  let turn = 0;
  await openLive('topup', '#topup-form', (_bank, pay) => ({
    'POST /api/payment/topups': ({ body }) => {
      turn += 1;
      if (turn === 1) throw new Error('network');
      if (turn === 4) return { status: 400, body: { message: 'Số dư không đủ để thực hiện giao dịch này.' } };
      return { status: 201, body: { id: 'p', balance: pay(body.amount) } };
    }
  }));
  app.type('topup-phone-input', '0912345678');
  for (let i = 1; i <= 4; i += 1) {
    const review = () => app.document.getElementById('btn-confirm-pay');
    if (!review()) app.byId('btn-submit-topup').click(); // after a failure the same box is tried again
    await app.waitFor(review, 'the review');
    app.byId('btn-confirm-pay').click();
    await app.waitFor(() => turn === i && !review()?.disabled, `answer ${i}`);
    if (i > 1 && i < 4) app.window.Modal.close();
    await app.settle();
  }
  const keys = app.sent('POST', '/api/payment/topups').map(keyOf);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
  assert.ok(app.shows('Số dư không đủ để thực hiện giao dịch này.'));
});

test('bills: paying one takes it off the unpaid list, and can repeat every month', async () => {
  const bills = [
    { id: 'b1', name: 'Tiền điện', amount: '450000', status: 'PENDING', dueDate: '2099-12-25T02:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', isRecurring: true },
    { id: 'b2', name: 'Tiền nước', amount: '180000', status: 'PENDING', dueDate: '2099-12-20T02:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', isRecurring: true }
  ];
  await openLive('bill-pay', '[data-pay-bill]', (_bank, pay) => ({
    'GET /api/bills': () => ({ body: bills }),
    'POST /api/payment/bill/pay': ({ body }) => {
      const bill = bills.find((b) => b.id === body.billId);
      Object.assign(bill, { status: 'PAID', updatedAt: new Date().toISOString() });
      return { body: { ...bill, balance: pay(body.amount) } };
    }
  }));
  assert.equal(app.document.querySelectorAll('[data-pay-bill]').length, 2);
  click('[data-pay-bill="b1"]');
  assert.equal(app.sent('POST', '/api/payment/bill/pay').length, 0, 'nothing is paid before the confirmation');
  app.byId('recurring-toggle').checked = true;
  app.byId('btn-pay-bill').click();
  await app.waitFor(() => app.document.querySelectorAll('[data-pay-bill]').length === 1, 'one unpaid bill left');
  assert.deepEqual(app.sent('POST', '/api/payment/bill/pay')[0].body, { billId: 'b1', amount: 450000, accountId: 'acc-live-main', recurring: true });
  assert.ok(app.shows('Đã trả gần đây'));
  assert.ok(app.shows(vnd(4_550_000)));
});

test('wallet: topping up shows both new balances', async () => {
  await openLive('ewallet', '#ewallet-form', (bank, pay) => ({
    'POST /api/payment/ewallet': ({ body }) => {
      pay(body.amount);
      bank.accounts.push({ id: 'w', type: 'WALLET', name: 'Ví NeoViet', balance: String(body.amount), currency: 'VND', accountNumber: 'VI1' });
      return { status: 201, body: { id: 'p' } };
    }
  }));
  assert.ok(app.shows('Chưa có ví'));
  app.type('ewallet-amount-input', '70000');
  app.byId('btn-ewallet-topup').click();
  await app.waitFor(() => app.shows(vnd(70_000)) && app.shows(vnd(4_930_000)), 'the two balances');
  assert.equal(app.sent('POST', '/api/payment/ewallet')[0].body.action, 'TOPUP');
});

test('scheduled: add one, see why the last one was not paid, pause it', async () => {
  const items = [{ id: 's1', type: 'topup', recipient: '0912***678', amount: '20000', frequency: 'DAILY', nextRunAt: '2099-01-02T01:00:00.000Z', isActive: true, lastRunAt: '2026-12-24T01:00:00.000Z',
    runs: [{ dueAt: '2026-12-24T01:00:00.000Z', status: 'FAILED', amount: '20000', detail: 'Số dư không đủ.' }] }];
  await openLive('scheduled', '[data-toggle-scheduled]', {
    'GET /api/payment/scheduled': () => ({ body: items }),
    'POST /api/payment/scheduled': ({ body }) => { items.push({ id: 's2', isActive: true, runs: [], ...body, nextRunAt: '2099-01-01T01:00:00.000Z' }); return { status: 201, body: items[1] }; },
    'PUT /api/payment/scheduled/s1': ({ body }) => { Object.assign(items[0], body); return { body: items[0] }; }
  });
  assert.ok(app.shows('chưa trả được. Số dư không đủ.'));
  click('[data-toggle-scheduled="s1"]');
  await app.waitFor(() => app.shows('Đang tạm dừng'), 'the pause');

  app.byId('btn-add-scheduled').click();
  app.type('sched-recipient', '123');
  app.type('sched-amount', '50000');
  app.byId('btn-save-scheduled').click();
  await app.settle();
  assert.equal(app.sent('POST', '/api/payment/scheduled').length, 0, 'a wrong number is not sent');
  app.type('sched-recipient', '0987654321');
  app.byId('btn-save-scheduled').click();
  await app.waitFor(() => app.document.querySelector('[data-toggle-scheduled="s2"]'), 'the new schedule');
  const { body } = app.sent('POST', '/api/payment/scheduled')[0];
  assert.deepEqual([body.type, body.amount, body.frequency, body.accountId], ['topup', 50000, 'MONTHLY', 'acc-live-main']);
});

test('split bills: the list shows who still owes; a share can be ticked and a request cancelled', async () => {
  const bill = { id: 'x1', title: 'Ăn lẩu', totalAmount: '300000', status: 'OPEN', createdAt: '2026-12-24T03:00:00.000Z', members: [{ name: 'Lan', amount: 100000, paid: true }, { name: 'Nam', amount: 100000, paid: false }] };
  await openLive('split-bill', '[data-split]', {
    'GET /api/split-bills': () => ({ body: [bill] }),
    'PATCH /api/split-bills/x1': ({ body }) => {
      if (body.cancel) bill.status = 'CANCELLED';
      else bill.members[body.member].paid = body.paid;
      return { body: bill };
    }
  });
  assert.ok(app.shows(`1/2 người đã trả, còn ${vnd(100_000)}`));
  click('[data-member="1"]');
  await app.waitFor(() => app.shows('2/2 người đã trả'), 'the tick');
  assert.deepEqual(app.sent('PATCH', '/api/split-bills/x1')[0].body, { member: 1, paid: true });
  click('[data-cancel-split]');
  app.byId('btn-confirm-cancel-split').click();
  await app.waitFor(() => app.shows('Đã hủy'), 'the cancelled request');
});

test('split bills in the demo: a new request appears in the list and can be ticked, without the server', async () => {
  app = await openApp({ routes: { 'GET /api/split-bills': () => ({ body: [] }) } });
  await app.window.auth.demoLogin(true);
  app.window.router.navigate('split-bill');
  await app.waitFor(() => app.shows('Chưa có yêu cầu nào'), 'the empty list');
  app.window.eval(`SplitBillPage._requests = [{ id: 'd1', title: 'Cà phê', totalAmount: 90000, status: 'OPEN', createdAt: '2026-12-24', members: [{ name: 'Lan', amount: 45000 }] }]; SplitBillPage._drawList()`);
  click('[data-member="0"]');
  await app.waitFor(() => app.shows('Đã nhận đủ'), 'the settled request');
  assert.equal(app.requests.filter((r) => r.method === 'PATCH').length, 0);
});

test('"Vừa chi" on the payments page leaves out money moved into the own wallet', async () => {
  await openLive('payments', '.nv-page-head', (bank) => {
    bank.accounts.push({ id: 'w', type: 'WALLET', name: 'Ví NeoViet', balance: '1000', currency: 'VND', accountNumber: 'VI1' });
    bank.transactions.unshift({ id: 'm', type: 'TRANSFER', category: 'TRANSFER', amount: '1000', currency: 'VND', status: 'COMPLETED', description: 'Nạp ví NeoViet (mô phỏng)', fromAccountId: 'acc-live-main', toAccountId: 'w', createdAt: '2026-12-24T03:00:00.000Z' });
    return {};
  });
  await app.waitFor(() => app.shows('Tiền điện tháng 11'), 'the last payment');
  assert.ok(!app.shows('Nạp ví NeoViet (mô phỏng)'));
});

test('Back with a dialog open closes the dialog of the page that is left', async () => {
  await openLive('bill-pay', '#main-content');
  app.window.eval("UI.dialog({ title: 'Trả hóa đơn', body: 'x' })");
  app.window.router.navigate('payments');
  assert.equal(app.window.Modal.isOpen(), false);
});

test('search finds the crypto page by its English name, and small currencies keep their decimals', async () => {
  await openLive('payments', '#main-content');
  assert.match(app.window.eval("HomeShell.WORDS.crypto"), /\bcrypto\b/);
  assert.equal(app.window.eval('UI.rate(19.4567)').replace(/\s/g, ' '), '19,46 ₫');
  assert.equal(app.window.eval('UI.rate(26048.4)').replace(/\s/g, ' '), vnd(26048).replace(/\s/g, ' '));
  assert.equal(app.window.eval("SqlWords.heading('zscore')"), 'Độ lệch so với mức thường');
  assert.match(app.window.eval("SqlWords.observed('amount_original', '472.44 USD')"), /472,44/);
});
