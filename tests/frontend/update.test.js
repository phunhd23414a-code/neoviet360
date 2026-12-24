// utils/update.js: an open tab picks up a new version by itself, at a moment when nothing is lost.
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn } = require('./harness');

let app;
afterEach(() => app?.close());

async function open({ controlled = true } = {}) {
  app = await openApp({ routes: liveBackend().routes });
  const { window } = app;
  const workers = new window.EventTarget();
  workers.controller = controlled ? {} : null;
  let reloads = 0;
  window.AppUpdate.reload = () => { reloads += 1; };
  window.AppUpdate.listen(workers);
  await signIn(app);
  app.document.getElementById('toast-container')?.replaceChildren(); // "Đăng nhập thành công" has been read
  return { deploy: () => workers.dispatchEvent(new window.Event('controllerchange')), reloads: () => reloads, AppUpdate: window.AppUpdate };
}
const click = (page) => app.document.querySelector(`#header-container [data-go="${page}"]`).click();

describe('a new version', () => {
  it('is loaded at the next link, at the address of that link', async () => {
    const tab = await open();
    click('activity');
    assert.equal(tab.reloads(), 0, 'no new version yet');
    tab.deploy();
    await app.settle();
    assert.equal(tab.reloads(), 0, 'never by itself');
    click('payments');
    assert.equal(tab.reloads(), 1);
    assert.equal(app.window.location.hash, '#/payments');
    assert.ok(app.window.auth._findValidSession(), 'the sign-in is still there for the new page');
  });

  it('the first install is not a new version, the takeover after it is', async () => {
    const tab = await open({ controlled: false });
    tab.deploy();
    click('activity');
    assert.equal(tab.reloads(), 0);
    tab.deploy();
    click('payments');
    assert.equal(tab.reloads(), 1);
  });

  it('waits for an open dialog, a request on its way, a message and the sign-in page', async () => {
    const tab = await open();
    tab.deploy();
    const { window } = app;
    window.UI.dialog({ title: 'x', body: '' });
    assert.equal(tab.AppUpdate.open('activity'), false);
    window.Modal.close();
    let answer;
    app.routes['POST /api/invest/orders'] = () => new Promise((resolve) => { answer = resolve; });
    const order = window.api.invest.order({ symbol: 'FPT' });
    assert.equal(tab.AppUpdate.open('activity'), false);
    answer({ body: { ok: true } });
    await order;
    window.Toast.success('Đã mua');
    assert.equal(tab.AppUpdate.open('activity'), false);
    app.document.getElementById('toast-container').replaceChildren();
    window.state.currentPage = 'login';
    assert.equal(tab.AppUpdate.open('activity'), false);
    window.state.currentPage = 'dashboard';
    assert.equal(tab.AppUpdate.open('invest', 'ma=FPT'), true);
    assert.equal(window.location.hash, '#/invest?ma=FPT');
  });

  it('a failed payment does not block it for ever', async () => {
    await open();
    await assert.rejects(app.window.api.invest.order({ symbol: 'FPT' }));
    assert.equal(app.window.api.writing, 0);
  });

  it('keeps the conversation with the assistant, and leaves no copy of it behind', async () => {
    const tab = await open();
    tab.deploy();
    app.window.eval("state.chatHistory = [{ role: 'user', parts: [{ text: 'Số dư?' }] }]");
    click('activity');
    app.window.eval('state.chatHistory = []');
    tab.AppUpdate.restore();
    assert.equal(app.window.eval('state.chatHistory[0].parts[0].text'), 'Số dư?');
    assert.ok(!app.stored().includes('Số dư?'));
  });

  it('is asked for when the tab is looked at again and every half hour; being offline is fine', async () => {
    await open();
    const { window } = app;
    let asked = 0;
    let every;
    window.setInterval = (fn, ms) => { every = { fn, ms }; };
    window.AppUpdate.watch({ update: async () => { asked += 1; throw new Error('offline'); } });
    let shown = 'hidden';
    Object.defineProperty(app.document, 'visibilityState', { configurable: true, get: () => shown });
    app.document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(asked, 0);
    shown = 'visible';
    app.document.dispatchEvent(new window.Event('visibilitychange'));
    every.fn();
    assert.deepEqual([asked, every.ms], [2, 30 * 60 * 1000]);
    await app.settle();
  });
});
