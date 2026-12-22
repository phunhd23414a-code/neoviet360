const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, squash } = require('./harness');

let app;
afterEach(() => app?.close());

const ME = '/api/v1/merchants/me';
const money = (n) => squash(`${Number(n).toLocaleString('vi-VN')} ₫`);

/** A shop with one QR request; `pay()` is the bank telling the server that money arrived. */
async function openCollect() {
  const intent = {
    id: 'pi_1', referenceCode: 'NV7K2M9Q', amountVnd: 150_000, receivedAmountVnd: 0, status: 'CREATED',
    qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', expiresAt: new Date(Date.now() + 900_000).toISOString()
  };
  const { routes } = liveBackend({
    [`GET ${ME}`]: () => ({ body: { merchant: { bankName: 'Vietcombank', bankBin: '970436', accountNumber: '1234567890', accountName: 'CUA HANG LIVE' }, banks: [] } }),
    [`GET ${ME}/payment-intents`]: () => ({ body: { data: [], hasMore: false } }),
    [`GET ${ME}/reconciliation`]: () => ({ body: { unmatchedEvents: [] } }),
    [`GET ${ME}/api-keys`]: () => ({ body: { data: [] } }),
    [`POST ${ME}/payment-intents`]: ({ body }) => {
      intent.amountVnd = body.amountVnd;
      return { status: 201, body: { ...intent } };
    },
    [`GET ${ME}/payment-intents/pi_1`]: () => ({ body: { ...intent } })
  });
  app = await openApp({ routes });
  await signIn(app);
  app.window.router.navigate('collect');
  await app.waitFor(() => app.document.getElementById('collect-charge-form'), 'the collection form');
  app.type('charge-amount', '150000');
  app.submit('collect-charge-form');
  await app.waitFor(() => app.document.getElementById('live-intent-status'), 'the QR request');
  return { pay(amount, status) { intent.receivedAmountVnd = amount; intent.status = status; } };
}
const status = () => squash(app.byId('live-intent-status').textContent);
const received = () => squash(app.byId('live-intent-received').textContent);
const polls = () => app.sent('GET', `${ME}/payment-intents/pi_1`).length;

test('waiting: the new QR request shows its code and keeps checking for the money', async () => {
  await openCollect();
  assert.ok(app.shows('NV7K2M9Q'));
  assert.equal(status(), 'Chờ thanh toán');
  assert.equal(received(), money(0));
  const seen = polls();
  await app.waitFor(() => polls() > seen + 1, 'more status checks');
  assert.equal(status(), 'Chờ thanh toán');
});

for (const [name, amount, code, label] of [
  ['paid', 150_000, 'PAID', 'Đã thanh toán'],
  ['overpaid', 170_000, 'OVERPAID', 'Chuyển thừa']
]) {
  test(`${name}: the page updates by itself, says money arrived and stops checking`, async () => {
    const bank = await openCollect();
    bank.pay(amount, code);
    await app.waitFor(() => status() === label, `the status "${label}"`);
    assert.equal(received(), money(amount));
    assert.ok(app.shows('Đã nhận tiền cho mã NV7K2M9Q'));
    await app.settle();
    const seen = polls();
    await app.settle();
    assert.equal(polls(), seen, 'a settled request is not polled any more');
  });
}

test('underpaid: shows what arrived, does not claim success, and still sees the rest arrive', async () => {
  const bank = await openCollect();
  bank.pay(50_000, 'UNDERPAID');
  await app.waitFor(() => status() === 'Chuyển thiếu', 'the status "Chuyển thiếu"');
  assert.equal(received(), money(50_000));
  assert.ok(!app.shows('Đã nhận tiền cho mã'));
  bank.pay(150_000, 'PAID');
  await app.waitFor(() => status() === 'Đã thanh toán', 'the status "Đã thanh toán"');
});
