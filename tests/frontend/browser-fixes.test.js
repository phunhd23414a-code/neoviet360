// Fixes from the browser test of 24/12: each case is something a person clicked and found dead, forgotten or wrong.
const { afterEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, squash } = require('./harness');

let app;
afterEach(async () => {
  await app?.settle(); // let the page finish what it was drawing
  app?.close();
});
const money = (n) => squash(`${Number(n).toLocaleString('vi-VN')} ₫`);
const ME = '/api/v1/merchants/me';
const live = async (over) => {
  app = await openApp({ routes: liveBackend(over).routes });
  await signIn(app);
};
/** The server cannot be reached: a session with the sample data. */
const demo = async () => {
  const down = () => { throw new TypeError('Failed to fetch'); };
  app = await openApp({ routes: { 'POST /api/auth/login': down, 'GET /api/health': down } });
  await signIn(app, { email: 'demo@neoviet360.vn', password: 'demo123' });
};
const go = (page, query) => app.window.router.navigate(page, { query });
const $ = (selector) => app.document.querySelector(selector);
const $$ = (selector) => [...app.document.querySelectorAll(selector)];
const click = (selector) => {
  const el = $(selector);
  assert.ok(el, `${selector} is on the page`);
  el.click();
};
const dialogOpen = () => app.window.Modal.isOpen();
const day = (offset) => new Date(Date.now() + 7 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);

describe('notifications (10, 11)', () => {
  const note = { id: 'n1', type: 'BUDGET', title: 'Ngân sách ăn uống', message: 'Đã dùng 85%', isRead: false, createdAt: new Date().toISOString() };

  it('live: the bell shows what the server has, marks it read there, and the dot stays off after a reload', async () => {
    let isRead = false;
    await live({
      'GET /api/notifications': () => ({ body: [{ ...note, isRead }] }),
      'POST /api/notifications/read-all': () => { isRead = true; return { body: { count: 1 } }; }
    });
    await app.waitFor(() => app.window.state.notifications.length, 'the notifications');
    assert.equal($('.nv-dot').hidden, false);
    click('[data-panel="nv-news"]');
    const panel = $('#nv-news');
    assert.ok(panel.textContent.includes('Ngân sách ăn uống') && panel.textContent.includes('Đã dùng 85%') && panel.textContent.includes('Tiền điện tháng 11'));
    assert.ok(panel.textContent.includes('Chưa đọc'));
    await app.waitFor(() => isRead, 'the server to know');
    assert.equal($('.nv-dot').hidden, true);
    go('activity');
    assert.equal($('.nv-dot').hidden, true, 'the same on the next page');
    assert.ok(JSON.parse(app.window.localStorage.getItem('neoviet_prefs:user-live-1')).newsRead.includes('n1'));
    click('[data-panel="nv-news"]');
    assert.ok(!$('#nv-news').textContent.includes('Chưa đọc'));
    click('#nv-news [data-go="spending"]');
    assert.equal(app.page(), 'spending');
  });

  it('the profile row opens the notification settings; a type switched off leaves the bell and the dot', async () => {
    await live({ 'GET /api/notifications': () => ({ body: [note] }) });
    await app.waitFor(() => app.window.state.notifications.length, 'the notifications');
    go('profile');
    click('[aria-label="Quản lý thông báo"]');
    assert.equal(app.page(), 'settings?muc=thong-bao');
    await app.waitFor(() => app.document.activeElement?.textContent === 'Thông báo', 'the focus on the section');
    click('[data-news="BUDGET"]');
    assert.equal($('.nv-dot').hidden, false, 'a transaction is still unread');
    click('[data-news="TRANSACTION"]');
    assert.equal($('.nv-dot').hidden, true);
    click('[data-panel="nv-news"]');
    assert.ok(!$('#nv-news').textContent.includes('Ngân sách ăn uống') && !$('#nv-news').textContent.includes('Tiền điện'));
    go('dashboard');
    go('settings');
    assert.equal($('[data-news="BUDGET"]').getAttribute('aria-checked'), 'false', 'remembered');
  });

  it('demo without a server: never asks it with a token it does not know', async () => {
    await demo();
    click('[data-panel="nv-news"]');
    await app.settle();
    assert.equal(app.sent('GET', '/api/notifications').length, 0);
    assert.ok($$('#nv-news [data-tx]').length > 0);
    assert.equal($('.nv-dot').hidden, true);
  });
});

describe('budget limits (14)', () => {
  it('live: a limit can be changed, added and removed on the server', async () => {
    let budgets = [{ id: 'b1', category: 'FOOD', limitAmount: '9000000' }, { id: 'b0', category: 'FOOD', limitAmount: '1000000' }];
    await live({
      'GET /api/budgets': () => ({ body: budgets.map((b) => ({ ...b })) }),
      'PUT /api/budgets/b1': ({ body }) => { budgets[0].limitAmount = String(body.limitAmount); return { body: budgets[0] }; },
      'POST /api/budgets': ({ body }) => { budgets.push({ id: 'b2', ...body }); return { status: 201, body: budgets[2] }; },
      'DELETE /api/budgets/b1': () => { budgets = budgets.filter((b) => b.id !== 'b1'); return { body: {} }; },
      'DELETE /api/budgets/b0': () => { budgets = budgets.filter((b) => b.id !== 'b0'); return { body: {} }; }
    });
    go('spending');
    await app.waitFor(() => $('[data-budget="food"]'), 'the edit button');
    click('[data-budget="food"]');
    app.type('budget-amount', '5000');
    app.submit('budget-form');
    assert.ok(app.shows(`Nhập từ ${money(10_000)} trở lên.`));
    app.type('budget-amount', '4500000');
    app.submit('budget-form');
    await app.waitFor(() => !dialogOpen() && app.shows(`trên ${money(4_500_000)}`), 'the new limit');
    assert.deepEqual(app.sent('PUT', '/api/budgets/b1')[0].body, { limitAmount: 4500000 });

    click('[data-budget="bill"]'); // from "Chưa đặt hạn mức"
    app.type('budget-amount', '600000');
    app.submit('budget-form');
    await app.waitFor(() => app.shows(`Đã tiêu ${money(320_000)} trên ${money(600_000)}`), 'the added limit');
    assert.deepEqual(app.sent('POST', '/api/budgets')[0].body, { category: 'BILLS', limitAmount: 600000, period: 'MONTHLY' });

    click('[data-budget="food"]');
    click('#btn-budget-remove');
    await app.waitFor(() => !dialogOpen() && !$('[data-budget="food"]'), 'the limit to go, the older one too');
    assert.deepEqual(budgets.map((b) => b.id), ['b2']);
  });

  it('a refused change says so and keeps the dialog', async () => {
    await live({ 'GET /api/budgets': () => ({ body: [{ id: 'b1', category: 'FOOD', limitAmount: '9000000' }] }), 'PUT /api/budgets/b1': () => ({ status: 500, body: {} }) });
    go('spending', 'dat=food'); // the link of AI Coach
    await app.waitFor(dialogOpen, 'the editor');
    app.type('budget-amount', '4500000');
    app.submit('budget-form');
    await app.waitFor(() => !$('#budget-error').hidden, 'the error');
    assert.ok(dialogOpen() && !app.byId('btn-budget-save').disabled);
  });

  it('demo: the change stays on this device, also after the page is opened again', async () => {
    await demo();
    go('spending');
    await app.waitFor(() => $('[data-budget="food"]'), 'the edit button');
    click('[data-budget="food"]');
    app.type('budget-amount', '7000000');
    app.submit('budget-form');
    await app.waitFor(() => app.shows(`trên ${money(7_000_000)}`), 'the new limit');
    go('dashboard');
    go('spending');
    await app.waitFor(() => app.shows(`trên ${money(7_000_000)}`), 'the limit after coming back');
    assert.equal(app.requests.filter((r) => r.path.startsWith('/api/budgets')).length, 0);
  });
});

describe('contact details (16)', () => {
  it('refuses an empty name, a wrong phone number and a wrong email', async () => {
    await live();
    go('settings');
    for (const [id, value] of [['settings-fullname', '  '], ['settings-fullname', '123'], ['settings-phone', '12ab'], ['settings-phone', '0123'], ['settings-email', 'abc@x']]) {
      const before = app.byId(id).value;
      app.type(id, value);
      app.submit('settings-contact-form');
      assert.equal(app.byId(`${id}-error`).hidden, false, `${id}: ${value}`);
      app.type(id, before);
    }
    await app.settle();
    assert.ok(!dialogOpen());
    app.type('settings-fullname', 'Lê  Văn Mới');
    app.type('settings-phone', '+84 909 123 456');
    app.submit('settings-contact-form');
    await app.waitFor(dialogOpen, 'the confirmation');
    assert.deepEqual([app.window.auth.getUser().fullName, app.window.auth.getUser().phone], ['Lê Văn Mới', '0909123456']);
    assert.ok($('#nv-user').textContent.includes('Lê Văn Mới'), 'the menu has the new name');
  });

  it('lets a person with a masked saved number change only the name', async () => {
    await live();
    app.window.auth.updateStoredUser({ ...app.window.auth.getUser(), phone: '0901***567' });
    go('settings');
    app.type('settings-fullname', 'Lê Văn Mới');
    app.submit('settings-contact-form');
    await app.waitFor(dialogOpen, 'the confirmation');
    assert.deepEqual([app.window.auth.getUser().fullName, app.window.auth.getUser().phone], ['Lê Văn Mới', '0901***567']);
  });
});

describe('savings goals (17)', () => {
  const fill = (over = {}) => Object.entries({ 'sv-goal-name': 'Xe máy', 'sv-target-amount': '30000000', 'sv-initial-amount': '5000000', 'sv-deadline': day(400), ...over }).forEach(([id, value]) => app.type(id, value));

  it('refuses a past date and a deposit above the target', async () => {
    await live({ 'GET /api/savings': () => ({ body: [] }) });
    go('savings');
    fill({ 'sv-deadline': day(-1) });
    app.submit('savings-form');
    assert.ok(app.shows('Chọn từ hôm nay trở đi.'));
    fill({ 'sv-initial-amount': '31000000' });
    app.submit('savings-form');
    assert.ok(app.shows('Số tiền gửi lần đầu không được lớn hơn số tiền cần đạt.'));
    await app.settle();
    assert.equal(app.window.localStorage.getItem('neoviet_goals'), null);
  });

  it('a goal made here can be changed and deleted, and is not shown to the next person', async () => {
    await live({ 'GET /api/savings': () => ({ body: [] }) });
    go('savings');
    fill();
    app.submit('savings-form');
    await app.waitFor(() => $('[data-goal]'), 'the goal');
    app.window.Modal.close();
    click('[data-goal]');
    app.type('goal-name', 'Xe điện');
    app.type('goal-target', '40000000');
    app.submit('goal-form');
    await app.waitFor(() => app.shows('Xe điện') && app.shows(`13% của ${money(40_000_000)}`), 'the changed goal');
    assert.equal(JSON.parse(app.window.localStorage.getItem('neoviet_goals'))[0].owner, 'user-live-1');
    click('[data-goal]');
    click('#btn-goal-delete');
    assert.ok(app.shows('Bấm lần nữa để xóa'), 'asks first');
    click('#btn-goal-delete');
    await app.waitFor(() => app.shows('Chưa có mục tiêu nào'), 'the empty list');
  });

  it('live: a goal of the account is changed and deleted on the server', async () => {
    let goals = [{ id: 'g1', name: 'Mua nhà', targetAmount: '500000000', currentAmount: '125000000', deadline: '2020-01-01T00:00:00.000Z' }];
    await live({
      'GET /api/savings': () => ({ body: goals }),
      'PUT /api/savings/g1': ({ body }) => { goals = [{ ...goals[0], ...body }]; return { body: goals[0] }; },
      'DELETE /api/savings/g1': () => { goals = []; return { body: {} }; }
    });
    go('savings');
    await app.waitFor(() => $('[data-goal]'), 'the goal');
    click('[data-goal]');
    app.type('goal-name', 'Căn hộ'); // already late: the old date may stay
    app.submit('goal-form');
    await app.waitFor(() => app.shows('Căn hộ'), 'the new name');
    assert.deepEqual(app.sent('PUT', '/api/savings/g1')[0].body, { name: 'Căn hộ', targetAmount: 500000000 });
    click('[data-goal]');
    click('#btn-goal-delete');
    click('#btn-goal-delete');
    await app.waitFor(() => app.shows('Chưa có mục tiêu nào'), 'the empty list');
  });

  it('demo: a sample goal can be deleted on this device', async () => {
    await demo();
    go('savings');
    await app.waitFor(() => app.shows('Quỹ mua nhà căn hộ'), 'the sample goals');
    click('[data-goal="0"]');
    click('#btn-goal-delete');
    click('#btn-goal-delete');
    const list = () => app.byId('goals-list-container').textContent;
    await app.waitFor(() => !list().includes('Quỹ mua nhà căn hộ') && list().includes('Du lịch Nhật Bản'), 'the other goals');
  });
});

describe('cards and other switches (18)', () => {
  const card = { id: 'c1', last4: '1111', brand: 'VISA', type: 'DEBIT', limitAmount: '50000000', expiresAt: '2028-12-31T00:00:00.000Z', isFrozen: false };

  it('live: shows the card of the account and keeps the lock on the server', async () => {
    let isFrozen = false;
    await live({
      'GET /api/cards': () => ({ body: [{ ...card, isFrozen }] }),
      'PUT /api/cards/c1/freeze': ({ body }) => { ({ isFrozen } = body); return { body: { ...card, isFrozen } }; }
    });
    go('cards');
    await app.waitFor(() => $('#btn-freeze'), 'the card');
    assert.ok(app.shows('•••• 1111') && app.shows('12/28') && app.shows('Đang hoạt động'));
    click('#btn-freeze');
    await app.waitFor(() => app.shows('Đang khóa'), 'the lock');
    assert.equal(isFrozen, true);
    go('dashboard');
    go('cards');
    await app.waitFor(() => app.shows('Đang khóa'), 'the lock after coming back');
    assert.equal($('#btn-freeze').getAttribute('aria-checked'), 'true');
  });

  it('live: a lock the server refused is not shown as locked; a failed list has a retry, no sample card', async () => {
    let up = false;
    await live({ 'GET /api/cards': () => (up ? { body: [card] } : { status: 500, body: {} }), 'PUT /api/cards/c1/freeze': () => ({ status: 503, body: {} }) });
    go('cards');
    await app.waitFor(() => $('#btn-cards-retry'), 'the retry');
    assert.ok(!app.shows('1111'));
    up = true;
    click('#btn-cards-retry');
    await app.waitFor(() => $('#btn-freeze'), 'the card');
    click('#btn-freeze');
    await app.waitFor(() => app.shows('Chưa khóa được thẻ.'), 'the message');
    assert.equal($('#btn-freeze').getAttribute('aria-checked'), 'false');
  });

  it('demo: card lock, biometric switch and the signed-out sample device are still there after leaving the page', async () => {
    await demo();
    go('cards');
    await app.waitFor(() => $('#btn-freeze'), 'the card');
    click('#btn-freeze');
    await app.waitFor(() => app.shows('Đang khóa'), 'the lock');
    click('#btn-reveal');
    await app.waitFor(() => app.shows('4111 1111 1111 1111'), 'the number');
    const cvv = app.byId('card-cvv').textContent;
    go('profile');
    click('#btn-biometric');
    go('security');
    click('#btn-logout-device');
    await app.waitFor(() => app.shows('Đã đăng xuất iPhone 14 Pro Max'), 'the sign-out');
    go('cards');
    await app.waitFor(() => app.shows('Đang khóa'), 'the lock after coming back');
    click('#btn-reveal');
    await app.waitFor(() => app.byId('card-cvv').textContent !== '•••', 'the code');
    assert.equal(app.byId('card-cvv').textContent, cvv);
    go('profile');
    assert.equal($('#btn-biometric').getAttribute('aria-checked'), 'false');
    go('security');
    assert.equal($('#btn-logout-device'), null);
  });
});

it('the face check leads to the higher limit, which can then be chosen and is remembered (19)', async () => {
  await live();
  go('settings', 'muc=han-muc');
  assert.ok(dialogOpen());
  assert.equal($('[data-limit="1000000000"]').getAttribute('data-go'), 'ekyc');
  click('[data-limit="1000000000"]');
  click('#btn-scan');
  await app.waitFor(() => app.page() === 'settings?muc=han-muc' && dialogOpen(), 'the limits again');
  click('button[data-limit="1000000000"]');
  assert.ok($('#btn-limit').textContent.includes(money(1_000_000_000)) || squash($('#btn-limit').textContent).includes(money(1_000_000_000)));
  go('dashboard');
  go('settings');
  assert.ok(squash($('#btn-limit').textContent).includes(money(1_000_000_000)));
});

describe('search in the top bar (24)', () => {
  const find = (text) => {
    if ($('#nv-search').hidden) click('[data-panel="nv-search"]');
    app.type('nv-search-input', text);
    return $$('#nv-search .nv-found .nv-item').map((el) => squash(el.textContent));
  };

  it('finds pages by other words, transactions by amount, and Enter opens the first result', async () => {
    await live();
    for (const [text, page] of [['điểm thưởng', 'Điểm thưởng'], ['rewards', 'Điểm thưởng'], ['bitcoin', 'Giá tiền mã hóa'], ['carbon', 'Dấu chân carbon'], ['khoa the', 'Thẻ'], ['ekyc', 'Xác thực khuôn mặt'], ['ví điện tử', 'Ví NeoViet'], ['thông báo', 'Cài đặt thông báo']]) {
      assert.ok(find(text).includes(page), `${text}: ${find(text)}`);
    }
    assert.ok(find('320.000').some((t) => t.includes('Tiền điện tháng 11')));
    assert.ok(app.shows('Không tìm thấy') === false);
    find('zzzz');
    assert.ok(app.shows('Không tìm thấy “zzzz”.'));
    find('carbon');
    $('#nv-search-input').dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(app.page(), 'carbon');
  });
});

describe('collecting money (25, 34)', () => {
  const intent = { id: 'pi_1', referenceCode: 'NV7K2M9Q', amountVnd: 150_000, receivedAmountVnd: 60_000, status: 'UNDERPAID', qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', expiresAt: new Date(Date.now() + 900_000).toISOString() };
  const shop = async (state) => {
    await live({
      [`GET ${ME}`]: () => ({ body: { merchant: { bankName: 'Vietcombank', accountNumber: '1', accountName: 'SHOP' }, banks: [], simulatorEnabled: true, mode: 'demo' } }),
      [`GET ${ME}/payment-intents`]: () => ({ body: { data: [{ ...state }], hasMore: false } }),
      [`GET ${ME}/payment-intents/pi_1`]: () => ({ body: { ...state } }),
      [`GET ${ME}/reconciliation`]: () => ({ body: { unmatchedEvents: [
        { id: 'e1', content: 'abc', amountVnd: 1000, matchNote: 'No VietQR reference code found in transfer content', receivedAt: new Date().toISOString(), providerEventId: 'x' },
        { id: 'e2', content: 'abc', amountVnd: 1000, matchNote: 'Late transfer for cancelled intent NVABC', receivedAt: new Date().toISOString(), providerEventId: 'y' }] } }),
      [`GET ${ME}/api-keys`]: () => ({ body: { data: [] } }),
      [`POST ${ME}/payment-intents/pi_1/cancel`]: () => { state.status = 'CANCELLED'; return { body: { ...state } }; },
      [`POST ${ME}/simulate-bank-event`]: ({ body }) => { state.receivedAmountVnd += body.amountVnd; state.status = state.receivedAmountVnd === state.amountVnd ? 'PAID' : 'OVERPAID'; return { body: {} }; }
    });
    go('collect');
    await app.waitFor(() => $('[data-open-intent]'), 'the list');
    click('[data-open-intent]');
    await app.waitFor(() => $('#live-intent-status'), 'the request');
  };

  it('sends only what is missing, and offers no more payments once it is paid', async () => {
    await shop({ ...intent });
    const rest = $('[data-sim-type="exact"]');
    assert.ok(rest, 'the simulator');
    assert.equal(squash(rest.textContent), `Chuyển nốt ${money(90_000)}`);
    rest.click();
    await app.waitFor(() => app.shows('Đã thu xong'), 'the paid request');
    assert.equal(app.sent('POST', `${ME}/simulate-bank-event`)[0].body.amountVnd, 90_000);
    assert.equal($('[data-sim-type]'), null);
  });

  it('asks before cancelling and explains unmatched transfers in Vietnamese', async () => {
    await shop({ ...intent, status: 'CREATED', receivedAmountVnd: 0 });
    click('#btn-cancel-current');
    assert.ok(app.shows('Hủy yêu cầu thu tiền?'));
    assert.equal(app.sent('POST', `${ME}/payment-intents/pi_1/cancel`).length, 0);
    click('#collect-confirm');
    await app.waitFor(() => app.shows('Mã đã hủy'), 'the cancelled request');
    click('[data-collect-tab="unmatched"]');
    await app.waitFor(() => app.shows('Nội dung chuyển khoản không có mã thu tiền'), 'the unmatched transfers');
    assert.ok(app.shows('Tiền đến sau khi yêu cầu NVABC đã hủy'));
    assert.ok(!app.shows('No VietQR'));
  });
});

describe('signing in (34, 35)', () => {
  it('"Quên mật khẩu" says there is no email and every choice works', async () => {
    app = await openApp({ routes: liveBackend().routes });
    app.type('login-password', '');
    click('#btn-recover-key');
    assert.ok(app.shows('không gửi được email'));
    click('[data-recover="admin"]');
    assert.ok(!dialogOpen());
    assert.equal(app.byId('login-password').value, 'password123');
    click('#btn-recover-key');
    click('[data-recover="register"]');
    assert.ok(app.isShown(app.byId('register-form')));
  });

  it('an address typed on the sign-in page opens after signing in; signing out forgets it', async () => {
    app = await openApp({ routes: liveBackend().routes });
    app.window.location.hash = '#/settings?muc=thong-bao';
    await app.waitFor(() => app.page() === 'login', 'the sign-in page');
    app.type('login-username', 'admin@neoviet360.vn');
    app.type('login-password', 'password123');
    app.submit('spa-login-form');
    await app.waitFor(() => app.page() === 'settings?muc=thong-bao', 'the page that was asked for');
    app.window.auth.logout();
    await signIn(app);
  });
});

describe('staff view (30, 31, 37, 38, 39)', () => {
  const alerts = [
    { transaction_id: 't1', user_id: 'nv360-user-00006', timestamp: '2025-09-10T02:18:48+00:00', category: 'FOOD_DINING', category_label_vi: 'Ăn uống & Nhà hàng', currency: 'VND', amount_vnd: 9e6, risk_score: 100, severity: 'HIGH', reason_vi: 'Phát sinh lúc nửa đêm (02:00 UTC)' },
    { transaction_id: 't2', user_id: 'nv360-user-00007', timestamp: '2025-09-11T03:00:00+00:00', category: 'SHOPPING', category_label_vi: 'Mua sắm', currency: 'VND', amount_vnd: 8e6, risk_score: 99, severity: 'HIGH', reason_vi: 'Lạ' }
  ];

  it('alerts: no filter for levels nobody has, search without accents, no UTC', async () => {
    app = await openApp();
    const P = app.window.InsightsPage;
    const box = app.document.createElement('div');
    box.innerHTML = '<p id="ins-anomaly-count"></p><div id="ins-anomaly-body"></div>';
    app.document.body.append(box);
    assert.deepEqual([...P._levels(alerts)], ['HIGH']);
    P._data = { anomalies: { top_alerts: alerts.map((a) => ({ ...a, reason: a.reason_vi })) } };
    P.filterAnomalies(null, 'an uong');
    assert.equal(box.querySelectorAll('[data-triage]').length, 1);
    assert.ok(box.textContent.includes('đều ở mức cao') && box.textContent.includes('(02:00)'));
    assert.ok(!box.textContent.includes('UTC'));
    assert.equal(P._daysSince(day(-24)), 24);
    assert.equal(P._runAt('2026-12-01T18:24:56.140181+00:00'), '2/12/2026 01:24');
    assert.equal(P._runAt(''), '—');
  });

  it('answers: Vietnamese headings, names and numbers, formatted text, the right kind of source', async () => {
    app = await openApp();
    const host = app.document.createElement('div');
    app.document.body.append(host);
    const P = app.window.AiCopilotPanel;
    P._entries = [{
      id: 1, question: 'Hỏi', askedAt: '', status: 'done', tools: [], proposals: [], answer: '**Đậm** và *nghiêng* <img src=x>\n- một',
      artifacts: [{ type: 'citations', hits: [{ ref: 1, kind: 'internal_sop', title: 'Quy trình khóa thẻ', snippet: 'x' }] }],
      sqlResult: { ok: true, execution_mode: 'live_postgres', sql: 'SELECT 1', chart_spec: { type: 'table', title: 't', x_key: null, y_keys: [], labels: [{ column: 'odd_thing', label: 'Khoản lạ' }] },
        rows: [{ category_name: 'FOOD_DINING', total_spending_vnd: 1234567890.4, transaction_count: 12345, pct_of_total: 18.49, date_key: 20261105, odd_thing: 2.5 }] }
    }];
    P.render(host);
    const heads = [...host.querySelectorAll('th')].map((th) => th.textContent);
    assert.deepEqual(heads, ['Danh mục', 'Tổng chi', 'Số giao dịch', 'Tỷ trọng', 'Ngày', 'Khoản lạ']);
    assert.deepEqual([...host.querySelectorAll('td')].map((td) => squash(td.textContent)), ['Ăn uống & Nhà hàng', money(1_234_567_890), '12.345', '18,5%', '05/11/2026', '2,5']);
    assert.ok(host.textContent.includes('Quy trình nội bộ') && !host.textContent.includes('live_postgres'));
    assert.equal(host.querySelector('.nv-section b, .nv-section p b') !== null, true);
    assert.equal(host.querySelector('i').textContent, 'nghiêng');
    assert.equal(host.querySelector('img'), null);
    assert.ok(!host.textContent.includes('**'));
  });

  it('names a column nobody listed without underscores, and never adds đồng to another currency', async () => {
    app = await openApp();
    const W = app.window.SqlWords;
    assert.equal(W.heading('avg_income_per_user'), 'Trung bình thu nhập mỗi người dùng');
    assert.equal(squash(W.cell('amount', '100.5', { currency: 'USD' })), '100,50 US$');
    assert.equal(W.cell('total_amount', 1000, { currency: 'USD' }), '1.000');
    assert.equal(W.cell('month', '2026-11'), '11/2026');
    assert.equal(W.cell('year', 2026), '2026');
    assert.equal(W.cell('is_weekend', true), 'Có');
    assert.equal(W.cell('user_key', 1234), '1234');
  });
});

it('the rows of Phân tích are named after the page they open (12)', async () => {
  await live();
  go('insights');
  await app.waitFor(() => $('a.nv-row[data-go="invest"]'), 'the tools');
  assert.ok($('a.nv-row[data-go="invest"]').textContent.includes('Đầu tư'));
  assert.ok($('a.nv-row[data-go="marketplace"]').textContent.includes('Hệ sinh thái'));
  assert.ok(!app.shows('HNX30') && !app.shows('Chiến lược cổ phiếu toàn cầu'));
});
