// Chat, rewards, exchange and profile, driven through the real app (see harness.js).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn } = require('./harness');

async function live(over) {
  const app = await openApp({ routes: liveBackend(over).routes });
  await signIn(app);
  return app;
}
const go = (app, page) => app.window.router.navigate(page);
const ask = (app, text) => {
  app.type('chat-input', text);
  app.submit('chat-form');
};

describe('rewards', () => {
  it('shows the total and history of the server, never NaN', async () => {
    const app = await live({ 'GET /api/rewards': () => ({ body: { totalPoints: 180, rewards: [{ points: 200, description: 'Welcome bonus', createdAt: '2026-06-02T09:00:00.000Z' }, { points: -20, description: 'Correction', createdAt: '2026-06-03T09:00:00.000Z' }] } }) });
    go(app, 'rewards');
    await app.waitFor(() => app.shows('Thưởng chào mừng'), 'the points history');
    assert.ok(app.shows('180'));
    assert.ok(!app.shows('NaN'));
    app.close();
  });

  it('offers a retry when a live session cannot load the points, and shows no sample balance', async () => {
    const app = await live({ 'GET /api/rewards': () => ({ status: 500, body: {} }) });
    go(app, 'rewards');
    await app.waitFor(() => app.shows('Chưa tải được điểm thưởng'), 'the error');
    assert.ok(!app.shows('12.450'));
    app.close();
  });
});

describe('chat', () => {
  it('formats lists and bold but never lets the answer add its own HTML', async () => {
    const app = await live({ 'POST /api/chat': () => ({ body: { reply: '**Đậm**\n- một <img src=x onerror=alert(1)>\n- hai', source: 'gemini' } }) });
    go(app, 'chatbot');
    ask(app, 'Xin chào');
    await app.waitFor(() => app.shows('hai'), 'the answer');
    const box = app.byId('chat-messages');
    assert.equal(box.querySelector('img'), null);
    assert.equal(box.querySelectorAll('ul li').length, 2);
    assert.ok(app.shows('<img src=x onerror=alert(1)>'));
    app.close();
  });

  it('says when an answer was not written by the assistant', async () => {
    const app = await live({ 'POST /api/chat': () => ({ status: 503, body: {} }) });
    go(app, 'chatbot');
    ask(app, 'Số dư của tôi?');
    await app.waitFor(() => app.shows('Chưa kết nối được trợ lý AI'), 'the offline note');
    assert.ok(app.button('Hỏi lại'));
    app.close();
  });

  it('drops an answer that arrives after stop or after sign-out', async () => {
    const waiting = [];
    const app = await live({ 'POST /api/chat': () => new Promise((resolve) => waiting.push(() => resolve({ body: { reply: 'Trả lời muộn', source: 'gemini' } }))) });
    go(app, 'chatbot');
    ask(app, 'Câu một');
    await app.waitFor(() => waiting.length === 1, 'the first request');
    app.submit('chat-form'); // the button now stops
    waiting[0]();
    await app.settle();
    assert.ok(app.shows('Đã dừng trả lời'));
    assert.ok(!app.shows('Trả lời muộn'));

    ask(app, 'Câu hai');
    await app.waitFor(() => waiting.length === 2, 'the second request');
    app.window.auth.logout();
    waiting[1]();
    await app.settle();
    assert.equal(app.window.state.chatHistory.length, 0);
    app.close();
  });

  it('cancels the request itself when stopped', async () => {
    const app = await live();
    let signal;
    app.window.api.external.chat = (_text, opts) => { signal = opts.signal; return new Promise(() => {}); };
    go(app, 'chatbot');
    ask(app, 'Câu một');
    assert.equal(signal.aborted, false);
    app.submit('chat-form');
    assert.equal(signal.aborted, true);
    app.close();
  });
});

describe('server messages in English', () => {
  it('become plain Vietnamese, and unknown ones become the message of the page', async () => {
    const app = await live();
    const say = (text) => app.window.eval(`UI.errorText(${JSON.stringify(text)}, 'Lời của trang.')`);
    assert.equal(say('AI Copilot unavailable: GEMINI_API_KEY is not configured on the server.'), 'Trợ lý AI chưa được bật trên máy chủ này.');
    assert.equal(say('Something odd (HTTP 500)'), 'Lời của trang.');
    assert.equal(say('Mật khẩu xác nhận không chính xác.'), 'Mật khẩu xác nhận không chính xác.');
    app.close();
  });
});

describe('exchange and profile', () => {
  it('charges the amount plus the 0.5% fee that the form shows, on the server', async () => {
    const bank = liveBackend();
    bank.routes['POST /api/fx/exchange'] = ({ body }) => {
      bank.accounts[0].balance = String(5000000 - body.amount * 1.005);
      bank.accounts.push({ id: 'acc-usd', type: 'CHECKING', name: 'Tài khoản USD', balance: '40', currency: 'USD', accountNumber: '360000000009', isDefault: false });
      return { status: 201, body: { id: 'fx-1', received: 40 } };
    };
    const app = await openApp({ routes: bank.routes });
    await signIn(app);
    go(app, 'fx-exchange');
    await app.waitFor(() => app.document.getElementById('fx-form'), 'the form');
    app.type('fx-send-amount', '6000000');
    app.submit('fx-form');
    assert.ok(app.shows('Số dư không đủ'));
    app.type('fx-send-amount', '1000000');
    assert.ok(app.shows('1.005.000 ₫'));
    app.submit('fx-form');
    app.byId('btn-fx-execute').click();
    await app.waitFor(() => app.page() === 'accounts', 'the accounts');
    const [sent] = app.sent('POST', '/api/fx/exchange');
    assert.deepEqual(sent.body, { fromAccountId: 'acc-live-main', toCurrency: 'USD', amount: 1000000, rate: 0.00004 });
    assert.ok(sent.headers['Idempotency-Key']);
    await app.waitFor(() => app.shows('Tài khoản USD') && app.shows('3.995.000 ₫'), 'the balances of the server');
    app.close();
  });

  it('escapes the name and loads no outside avatar', async () => {
    const app = await live();
    app.window.auth.updateStoredUser({ ...app.window.auth.getUser(), fullName: '<img src=x>' });
    go(app, 'profile');
    await app.settle();
    assert.equal(app.byId('main-content').querySelector('img'), null);
    app.close();
  });
});
