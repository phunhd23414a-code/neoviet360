// Scanning a QR code: what each kind of code does, the words for every failure, and a camera that never stays on.
const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn } = require('./harness');
const { buildVietQrPayload } = require('../../neoviet360-backend/src/payments/vietqr');
const { encodeQrMatrix } = require('../../neoviet360-backend/src/payments/qrSvg');
const jsQR = require('../../public/vendor/jsqr-1.4.0.js');

let app;
afterEach(async () => { await app?.settle(); app?.close(); });
const VIETQR = buildVietQrPayload({ bankBin: '970436', accountNumber: '0123456789', amountVnd: 45000, purpose: 'NV1' });
const run = (code) => app.window.eval(code);
const click = (id) => app.byId(id).click();

/** The QR page with a camera that sees what `sees()` returns. `tracks` are the camera tracks handed out so far. */
async function openScanner({ sees = () => null, refuse = '', wait } = {}) {
  app = await openApp(liveBackend());
  await signIn(app);
  run("router.navigate('qr-pay')");
  await app.waitFor(() => app.document.querySelector('#qr-pay-form'), 'the QR page');
  const tracks = [];
  const { window } = app;
  Object.defineProperty(window.navigator, 'mediaDevices', { configurable: true, value: {
    getUserMedia: async () => {
      await wait?.();
      if (refuse) throw Object.assign(new Error('x'), { name: refuse });
      const track = { on: true, stop() { this.on = false; }, addEventListener() {} };
      tracks.push(track);
      return { getTracks: () => [track] };
    }
  } });
  Object.defineProperty(window.HTMLVideoElement.prototype, 'srcObject', { configurable: true, writable: true, value: null });
  Object.defineProperty(window.HTMLMediaElement.prototype, 'readyState', { configurable: true, value: 4 });
  Object.defineProperty(window.HTMLVideoElement.prototype, 'videoWidth', { configurable: true, value: 640 });
  window.HTMLMediaElement.prototype.play = async () => {};
  window.testReader = { sees };
  run('QRScan._loadReader = async () => null; QRScan._read = () => testReader.sees();');
  return tracks;
}
const on = (tracks) => tracks.map((t) => t.on);

test('the vendored reader reads a code drawn by the server, and is loaded only for a scan', async () => {
  const { matrix, size } = encodeQrMatrix(VIETQR);
  const [scale, edge] = [4, 4];
  const side = (size + edge * 2) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < size * scale; y += 1) {
    for (let x = 0; x < size * scale; x += 1) {
      if (matrix[Math.floor(y / scale)][Math.floor(x / scale)]) pixels.fill(0, ((y + edge * scale) * side + x + edge * scale) * 4, ((y + edge * scale) * side + x + edge * scale) * 4 + 3);
    }
  }
  assert.equal(jsQR(pixels, side, side)?.data, VIETQR);
  app = await openApp(liveBackend());
  assert.equal(app.document.querySelector('script[src*="jsqr"]'), null);
});

test('a VietQR code fills in the form and switches the camera off', async () => {
  const tracks = await openScanner({ sees: () => VIETQR });
  click('btn-qr-camera');
  await app.waitFor(() => app.byId('qr-data-input').value === VIETQR, 'the scanned code');
  assert.deepEqual([app.byId('qr-amount-input').value, app.byId('qr-merchant-name').value], ['45.000', 'Tài khoản 0123456789']);
  assert.equal(run('Modal.isOpen()'), false);
  assert.equal(app.document.activeElement.id, 'btn-qr-submit');
  assert.deepEqual(on(tracks), [false]);
  assert.equal(app.sent('POST', '/api/payment/qrpay').length, 0, 'nothing is paid by scanning');
});

test('a personal code of this site opens the transfer without an amount, scanned or pasted', async () => {
  const tracks = await openScanner({ sees: () => 'http://localhost:5500/#/transfer?to=9988776655' });
  click('btn-qr-camera');
  await app.waitFor(() => app.shows('Lê Văn Nhận'), 'the holder of the code');
  assert.equal(app.page(), 'transfer?to=9988776655');
  assert.deepEqual(on(tracks), [false]);
  run("router.navigate('qr-pay')");
  app.type('qr-data-input', 'http://localhost:5500/#/transfer?to=9988776655');
  app.submit('qr-pay-form');
  assert.equal(app.page(), 'transfer?to=9988776655');
});

test('codes that cannot be used say why, stay on the page and switch the camera off', async () => {
  const damaged = VIETQR.replace('45000', '95000');
  let text;
  const tracks = await openScanner({ sees: () => text });
  for (const [code, words] of [
    [damaged, 'Mã VietQR này bị hỏng'], [VIETQR.slice(0, -6), 'Mã VietQR này bị hỏng'],
    ['https://evil.example/#/transfer?to=9988776655', 'không mở liên kết đó'], ['http://localhost:5500.evil.example/#/transfer?to=9988776655', 'không mở liên kết đó'],
    ['http://localhost:5500/#/transfer?to=%22%3E%3Cb%3E', 'không mở liên kết đó'], ['http://localhost:5500/#/settings', 'không mở liên kết đó'],
    ['WIFI:S:home;;', 'Đây không phải mã VietQR'], ['', 'Đây không phải mã VietQR']
  ]) {
    text = code;
    click('btn-qr-camera');
    await app.waitFor(() => app.shows(words), `"${words}" for ${code}`);
    assert.equal(app.page(), 'qr-pay');
    assert.equal(app.byId('qr-data-input').value, '');
    assert.ok(on(tracks).every((track) => !track));
    run('Modal.close()');
  }
  app.type('qr-data-input', damaged);
  assert.ok(app.shows('Mã VietQR này bị hỏng'));
  assert.equal(app.byId('qr-amount-input').value, '', 'the amount of a damaged code is not trusted');
  app.type('qr-amount-input', '20000');
  app.type('qr-merchant-name', 'Quán');
  app.submit('qr-pay-form');
  assert.equal(run('Modal.isOpen()'), false, 'and it cannot be paid');
});

test('the next code replaces what the last one filled in, and leaves what the customer typed', async () => {
  await openScanner();
  const open = buildVietQrPayload({ bankBin: '970436', accountNumber: '555' });
  app.type('qr-data-input', VIETQR);
  app.type('qr-data-input', open);
  assert.deepEqual([app.byId('qr-amount-input').value, app.byId('qr-merchant-name').value], ['', 'Tài khoản 555']);
  app.type('qr-amount-input', '70000');
  app.type('qr-data-input', 'DON-1');
  assert.deepEqual([app.byId('qr-amount-input').value, app.byId('qr-merchant-name').value], ['70.000', '']);
});

test('the camera is off after the dialog closes in any way, the page changes or the customer signs out', async () => {
  const tracks = await openScanner();
  const ways = {
    'the button': () => app.document.querySelector('.nv-dialog-foot [data-do="close"]').click(),
    Escape: () => app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    'the backdrop': () => click('neo-modal-backdrop'),
    'another dialog': () => run("UI.dialog({ title: 'Khác', body: '' })"),
    'another page': () => run("router.navigate('activity', { replace: true })"),
    'signing out': () => run('auth.logout()')
  };
  for (const [name, leave] of Object.entries(ways)) {
    run("Modal.close(); router.navigate('qr-pay')");
    const before = tracks.length;
    click('btn-qr-camera');
    await app.waitFor(() => tracks.length > before && app.shows('Đưa mã QR vào giữa khung hình'), `the camera before ${name}`);
    assert.equal(tracks.at(-1).on, true);
    leave();
    await app.settle();
    assert.equal(tracks.at(-1).on, false, name);
    if (name.startsWith('another page') || name === 'signing out') assert.equal(run('Modal.isOpen()'), false, name);
  }
});

test('a camera allowed after the dialog was closed is switched off at once', async () => {
  let allow;
  const tracks = await openScanner({ wait: () => new Promise((resolve) => { allow = resolve; }) });
  click('btn-qr-camera');
  await app.waitFor(() => allow, 'the question');
  run('Modal.close()');
  allow();
  await app.settle();
  assert.deepEqual(on(tracks), [false]);
});

test('no camera and no permission are said in plain words, with a picture as the other way', async () => {
  for (const [refuse, words] of [['NotAllowedError', 'Bạn chưa cho phép dùng camera'], ['NotFoundError', 'Không tìm thấy camera'], ['NotReadableError', 'đang được ứng dụng khác dùng']]) {
    await openScanner({ refuse });
    click('btn-qr-camera');
    await app.waitFor(() => app.shows(words), words);
    assert.ok(app.byId('btn-scan-again') && app.byId('btn-scan-picture'));
    app.close();
  }
  await openScanner();
  Object.defineProperty(app.window.navigator, 'mediaDevices', { configurable: true, value: undefined });
  click('btn-qr-camera');
  await app.waitFor(() => app.shows('Trình duyệt này không mở được camera'), 'a browser without a camera');
});

test('a picture goes the same way; one without a code says so', async () => {
  await openScanner();
  const choose = (reader) => {
    app.window.testPicture = reader;
    run('QRScan.picture = (file) => testPicture(file)');
    const input = app.byId('qr-picture-input');
    Object.defineProperty(input, 'files', { configurable: true, value: [new app.window.File(['x'], 'ma.png', { type: 'image/png' })] });
    input.dispatchEvent(new app.window.Event('change'));
  };
  choose(async () => { throw new Error('Không tìm thấy mã QR trong ảnh.'); });
  await app.waitFor(() => app.shows('Không tìm thấy mã QR trong ảnh'), 'the reason');
  choose(async () => VIETQR);
  await app.waitFor(() => app.byId('qr-data-input').value === VIETQR, 'the code of the picture');
  assert.equal(app.shows('Không tìm thấy mã QR trong ảnh'), false);
});

test('the pages may use the camera, and nothing else that was off', () => {
  const policy = require('../../vercel.json').headers[0].headers.find((h) => h.key === 'Permissions-Policy').value;
  assert.equal(policy, 'camera=(self), microphone=(), geolocation=(), payment=()');
});
