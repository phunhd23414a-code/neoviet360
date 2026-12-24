// Parts that came with the card design: the ring of shares, the month picker of Phân tích, "Thêm" on Thanh toán.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn } = require('./harness');

let app;
afterEach(() => app?.close());

test('the ring says every share in words and leaves out the number of a tiny one', async () => {
  app = await openApp(liveBackend());
  const box = app.document.createElement('div');
  box.innerHTML = app.window.eval(`UI.donut([['Ăn <b>uống', 98], ['Khác', 2]], { label: 'Tỷ trọng' })`);
  assert.equal(box.querySelectorAll('path').length, 2);
  assert.equal(box.querySelectorAll('text').length, 1);
  const label = box.querySelector('svg').getAttribute('aria-label');
  assert.ok(label.includes('Ăn <b>uống 98') && label.includes('Khác 2'));
  assert.ok(!box.innerHTML.includes('NaN'));
  box.innerHTML = app.window.eval(`UI.donut([['Tất cả', 100]], { label: 'Tỷ trọng' })`); // one category only is still a whole ring
  assert.ok(!box.innerHTML.includes('NaN') && box.querySelector('path').getAttribute('d').includes('A98 98 0 1 1'));
});

test('"Thêm" on the payment page opens the form that saves a recipient', async () => {
  app = await openApp(liveBackend());
  await signIn(app);
  app.window.router.navigate('payments');
  await app.waitFor(() => app.document.querySelector('[data-go="transfer?them=1"]'), 'the button');
  app.document.querySelector('[data-go="transfer?them=1"]').click();
  await app.waitFor(() => app.document.getElementById('recipient-form'), 'the form');
  assert.ok(app.shows('Lưu người nhận'));
});

test('the name of the browser tab is the title alone, without the label beside it', async () => {
  app = await openApp(liveBackend());
  await signIn(app);
  app.window.router.navigate('marketplace');
  assert.match(app.document.querySelector('h1').textContent, /Mô phỏng/);
  assert.equal(app.document.title, 'Hệ sinh thái - NeoViet 360');
});
