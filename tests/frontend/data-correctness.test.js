// The figures and rows the customer reads: whole history, sample dates, market data, recipients, limits. Driven through the real app (see harness.js).
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, vnd, PASSWORD } = require('./harness');

let app;
afterEach(() => app?.close());

async function live(over, backend = liveBackend(over)) {
  app = await openApp({ routes: backend.routes });
  await signIn(app);
  return app;
}
/** The database is down: the server signs in the demo customer, whose rows come from data/*.json. */
async function demo(over = {}) {
  app = await openApp({
    routes: {
      'POST /api/auth/login': () => ({ body: { token: 'demo-token', mode: 'demo', user: { ...require('../../data/user.json'), mock: true } } }),
      'GET /api/payment/scheduled': () => ({ body: [
        { id: 'sched-1', type: 'bill', recipient: 'Internet FPT', amount: 250000, frequency: 'MONTHLY', nextRunAt: '2027-01-05T02:00:00.000Z', isActive: true },
        { id: 'sched-2', type: 'transfer', recipient: 'Tiền nhà', amount: 4500000, frequency: 'MONTHLY', nextRunAt: '2027-01-05T02:00:00.000Z', isActive: true }] }),
      ...over
    }
  });
  await signIn(app);
  return app;
}
const go = (page, opts) => app.window.router.navigate(page, opts);
const run = (code) => app.window.eval(code);
/** Objects of the page have another realm's prototypes. */
const plain = (value) => JSON.parse(JSON.stringify(value));
const agoIso = (days) => new Date(Date.now() - days * 86400000).toISOString();

describe('whole transaction history', () => {
  /** A server with `count` rows, newest first, that pages as the real one does. */
  function manyRows(count, { failFrom = 0 } = {}) {
    const rows = Array.from({ length: count }, (_, i) => ({
      id: `t${i}`, type: 'EXPENSE', category: 'FOOD', amount: '1000', currency: 'VND', status: 'COMPLETED', description: `Bữa số ${i}`, fromAccountId: 'acc-live-main', createdAt: agoIso(i / 20)
    }));
    const server = { failFrom, rows };
    server.route = ({ query }) => {
      const limit = Number(query.limit);
      const offset = Number(query.offset || 0);
      if (limit > 500) return { status: 400, body: { message: 'limit' } };
      if (server.failFrom && offset >= server.failFrom) return { status: 500, body: {} };
      return { body: rows.slice(offset, offset + limit) };
    };
    return server;
  }

  it('is loaded to the last row, while the home page opens with the newest ones', async () => {
    const server = manyRows(1230);
    await live({ 'GET /api/transactions': server.route });
    go('activity');
    await app.waitFor(() => app.shows('1.230 giao dịch') || app.shows('1230 giao dịch'), 'every transaction in the summary');
    assert.equal(run('state.transactions.length'), 1230);
    assert.equal(run('new Set(state.transactions.map((t) => t.id)).size'), 1230);
    const [first] = app.sent('GET', '/api/transactions');
    assert.equal(first.query.limit, '100');
  });

  it('is not shown as complete when the rest fails, and loads on "Thử lại"', async () => {
    const server = manyRows(730, { failFrom: 100 });
    await live({ 'GET /api/transactions': server.route });
    assert.ok(app.shows('Bữa số 0'), 'the home page works without the rest');
    go('activity');
    await app.waitFor(() => app.shows('Chưa tải được lịch sử giao dịch'), 'the error');
    server.failFrom = 0;
    app.button('Thử lại').click();
    await app.waitFor(() => app.shows('Lịch sử giao dịch') && run('state.historyComplete'), 'the page after the retry');
    assert.equal(run('state.transactions.length'), 730);
  });

  it('keeps the older rows when the newest are read again', async () => {
    const server = manyRows(150);
    await live({ 'GET /api/transactions': server.route });
    await app.waitFor(() => run('state.historyComplete'), 'the history');
    server.rows.unshift({ ...server.rows[0], id: 'new', description: 'Vừa chuyển' });
    await run('state.refreshTransactions()');
    assert.deepEqual(plain(run('[state.transactions.length, state.transactions[0].id, state.transactions.at(-1).id]')), [151, 'new', 't149']);
  });
});

describe('sample rows of a demo session', () => {
  it('end today or yesterday, at hours of the day', async () => {
    await demo();
    const [newest] = run('UI.newest(1)');
    assert.ok(Date.now() - Date.parse(newest.timestamp) < 2 * 86400000, newest.timestamp);
    assert.ok(run('state.transactions.every((t) => Date.parse(t.timestamp) <= Date.now())'));
    const hours = plain(run("state.transactions.map((t) => Number(new Date(t.timestamp).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Ho_Chi_Minh' })))"));
    assert.ok(hours.every((h) => h >= 6 && h <= 23), String(hours));
  });

  it('show a date on every line of the home page', async () => {
    await demo();
    const lines = [...app.document.querySelectorAll('[data-tx] small')].map((line) => line.textContent);
    assert.ok(lines.length > 0);
    for (const line of lines) assert.match(line, /Hôm nay|Hôm qua|\d+\/\d+\/\d{4}/);
  });

  it('a cancelled scheduled payment stays cancelled', async () => {
    await demo();
    go('scheduled');
    await app.waitFor(() => app.shows('Internet FPT'), 'the list');
    app.document.querySelector('[data-cancel-scheduled="sched-1"]').click();
    app.byId('btn-confirm-cancel').click();
    await app.waitFor(() => !app.shows('Internet FPT'), 'the line to go');
    go('payments');
    go('scheduled');
    await app.waitFor(() => app.shows('Tiền nhà'), 'the list again');
    assert.ok(!app.shows('Internet FPT'));
  });

  it('"Tự động trả hàng tháng" puts the bill in the scheduled payments', async () => {
    await demo();
    await run("ScheduledPage.addDemoBill('Tiền điện (PE01)', 850000, 'ACC-001')");
    go('scheduled');
    await app.waitFor(() => app.shows('Tiền điện (PE01)'), 'the new line');
    assert.ok(app.shows('Internet FPT'), 'next to the others');
  });
});

describe('money to a person', () => {
  const person = { id: 'rec-1', name: 'Chủ nhà', accountNumber: '9988776655', holderName: 'Lê Văn Nhận', currency: 'VND' };

  it('an unknown number is refused before the password', async () => {
    await live();
    go('transfer');
    await app.waitFor(() => app.document.getElementById('transfer-form'), 'the form');
    app.type('tf-target', '1111222233');
    app.type('tf-amount', '50000');
    app.submit('transfer-form');
    await app.waitFor(() => app.shows('Không tìm thấy số tài khoản này'), 'the reason');
    assert.ok(!app.isShown(app.byId('tf-confirm-password')));
    assert.equal(app.sent('POST', '/api/auth/verify-password').length, 0);
  });

  it('can be saved after a check, chosen, and removed', async () => {
    const saved = [];
    await live({
      'GET /api/transfer/recipients': () => ({ body: { saved: [...saved], recent: [] } }),
      'POST /api/transfer/recipients': ({ body }) => { saved.push({ ...person, name: body.name }); return { status: 201, body: saved.at(-1) }; },
      'DELETE /api/transfer/recipients/rec-1': () => { saved.length = 0; return { body: { ok: true } }; }
    });
    go('transfer');
    await app.waitFor(() => app.document.getElementById('transfer-form'), 'the form');
    app.type('tf-target', '9988776655');
    await app.waitFor(() => app.document.getElementById('tf-save'), 'the offer to save');
    app.byId('tf-save').click();
    app.type('rc-name', 'Chủ nhà');
    app.submit('recipient-form');
    const chip = () => app.document.querySelector('.nv-person[data-number="9988776655"]');
    await app.waitFor(chip, 'the saved person');
    assert.deepEqual(app.sent('POST', '/api/transfer/recipients')[0].body, { accountNumber: '9988776655', name: 'Chủ nhà' });
    app.type('tf-target', '');
    chip().click();
    await app.waitFor(() => app.shows('Lê Văn Nhận'), 'the name of the holder');
    app.byId('tf-remove').click();
    await app.waitFor(() => !chip(), 'the person to go');
  });

  it("offers the customer's own accounts, and the row of such a transfer has no minus sign", async () => {
    const bank = liveBackend();
    bank.transactions.push({ id: 'own', type: 'TRANSFER', category: 'TRANSFER', amount: '700000', currency: 'VND', status: 'COMPLETED', description: 'Để dành', fromAccountId: 'acc-live-main', toAccountId: 'acc-live-save', createdAt: agoIso(0.1) });
    await live(null, bank);
    assert.equal(run("UI.signed(state.transactions.find((t) => t.id === 'own'))"), vnd(700000));
    assert.equal(run("UI.signed(state.transactions.find((t) => t.id === 'tx-old'))").replace(/^[-−–]/, ''), vnd(320000));
    go('transfer');
    await app.waitFor(() => app.document.querySelector('.nv-person[data-number="0987654321"]'), 'the savings account').then((chip) => chip.click());
    await app.waitFor(() => app.shows('Tiết kiệm (tài khoản của bạn)'), 'the own account');
  });

  it('a personal QR code opens the transfer to that account', async () => {
    await live();
    assert.equal(run('QRPayPage._link()'), 'http://localhost:5500/#/transfer?to=1234567890');
    go('transfer', { query: 'to=9988776655&amount=150000' });
    await app.waitFor(() => app.shows('Lê Văn Nhận'), 'the holder of the code');
    assert.equal(app.byId('tf-amount').value, '150.000');
    app.submit('transfer-form');
    await app.waitFor(() => app.isShown(app.byId('tf-confirm-password')), 'the confirmation');
    app.type('tf-confirm-password', PASSWORD);
    app.byId('btn-submit-confirm').click();
    await app.waitFor(() => app.sent('POST', '/api/transfer').length === 1, 'the transfer');
    assert.equal(app.sent('POST', '/api/transfer')[0].body.toAccountNumber, '9988776655');
  });
});

describe('market data', () => {
  const coins = [{ symbol: 'BTC', name: 'Bitcoin', priceUsd: '91234.5', change24h: '1.5', source: 'coingecko', fetchedAt: '2026-12-24T01:30:00.000Z' }];

  it('comes from the API, with its source', async () => {
    await live({ 'GET /api/crypto': () => ({ body: coins }) });
    go('crypto');
    await app.waitFor(() => app.shows('CoinGecko'), 'the source');
    assert.ok(app.shows('91.234'));
  });

  it('is called a sample when the server has only samples, and a live balance cannot be exchanged at it', async () => {
    await live({ 'GET /api/fx-rates': () => ({ body: [{ toCurrency: 'USD', rate: '0.00004', source: 'demo-fallback', fetchedAt: '2026-06-15T00:00:00.000Z' }] }) });
    go('fx-exchange');
    await app.waitFor(() => app.document.getElementById('fx-form'), 'the form');
    assert.ok(app.shows('Tỷ giá mẫu ngày 15/6/2026'));
    assert.ok(app.byId('btn-fx-confirm').disabled);
  });

  it('a rate that moved is shown again instead of being used', async () => {
    let rate = 0.00004;
    await live({
      'GET /api/fx-rates': () => ({ body: [{ toCurrency: 'USD', rate: String(rate), source: 'exchangerate-api', fetchedAt: agoIso(0) }] }),
      'POST /api/fx/exchange': () => ({ status: 409, body: { message: 'Tỷ giá vừa thay đổi. Bạn xem lại số tiền nhận rồi đổi lại nhé.' } })
    });
    go('fx-exchange');
    await app.waitFor(() => app.document.getElementById('fx-form'), 'the form');
    app.submit('fx-form');
    rate = 0.00005;
    app.byId('btn-fx-execute').click();
    await app.waitFor(() => app.document.getElementById('fx-live-rate')?.textContent.includes('20.000'), 'the new rate');
    assert.equal(run('state.accounts[0].balance'), 5000000);
  });

  it('yen and won have no decimals', async () => {
    await live();
    assert.equal(run("UI.money(12345.67, 'JPY')"), new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 }).format(12346));
    assert.equal(run("FxExchangePage.payout(1999.99, 'KRW')"), 1999);
  });
});

describe('limits of the payment forms', () => {
  it('a top-up needs a Vietnamese mobile number, and a masked one is not filled in', async () => {
    await live();
    const phone = (text) => run(`TopupPage._phone(${JSON.stringify(text)})`);
    assert.deepEqual(['0912 345 678', '+84912345678', '123', '0901***567', '0212345678', ''].map(phone), ['0912345678', '0912345678', '', '', '', '']);
  });

  it('a wallet cannot give more than it holds', async () => {
    await demo();
    go('ewallet');
    await app.waitFor(() => app.document.getElementById('ewallet-amount-input'), 'the form');
    app.type('ewallet-amount-input', '999000000');
    app.byId('btn-ewallet-withdraw').click();
    await app.waitFor(() => app.shows('Số dư không đủ. Ví còn'), 'the reason');
  });

  it('pasted amounts are read as one amount', async () => {
    await live();
    assert.deepEqual(plain(run("['-5000', '1000.5', '1.500.000,00 đ', '2000000'].map(MoneyInput.clean)")), ['', '1000', '1500000', '2000000']);
  });
});

describe('figures about the customer', () => {
  const row = (over) => ({ id: Math.random(), type: 'debit', status: 'success', currency: 'VND', category: 'eating', merchant: 'Quán cơm', amount: 100000, timestamp: agoIso(1), ...over });

  it('an ordinary bill is no risk; three times the usual bill of that provider is', async () => {
    await live();
    const alerts = (rows) => plain(run(`aiAnalytics.detectAnomalies(${JSON.stringify(rows)}).map((a) => a.merchant || a.type)`));
    const bill = (days, amount) => row({ category: 'bill', merchant: 'EVN', amount, timestamp: agoIso(days) });
    const meals = [3, 6, 9, 12, 15].map((d) => row({ timestamp: agoIso(d) }));
    assert.deepEqual(alerts([...meals, bill(2, 1250000), bill(33, 1200000), bill(63, 1500000)]), []);
    assert.deepEqual(alerts([...meals, bill(2, 4500000), bill(33, 1200000), bill(63, 1500000)]), ['EVN']);
    assert.deepEqual(alerts([...meals, row({ merchant: 'Lạ', amount: 9000000, timestamp: agoIso(40) })]), [], 'too long ago');
  });

  it('the estimate is the average of whole months, and nothing when there is too little', async () => {
    await live();
    const now = Date.UTC(2026, 11, 24, 5);
    const forecast = (rows) => plain(run(`aiAnalytics.forecast(${JSON.stringify(rows)}, ${now})`));
    const at = (date, amount) => row({ timestamp: `${date}T05:00:00Z`, amount });
    const three = forecast([at('2026-08-30', 9000000), at('2026-09-10', 3000000), at('2026-10-10', 6000000), at('2026-11-10', 6000000), at('2026-12-20', 50000000)]);
    assert.equal(three.amount, 5000000);
    assert.match(three.basis, /3 tháng/);
    assert.equal(forecast([at('2026-12-20', 5000000)]), null);
    assert.equal(forecast([]), null);
  });

  it('AI Coach shows the words of the model, and never a template in their place', async () => {
    let up = false;
    await live({ 'POST /api/chat': () => ({ body: up ? { reply: 'Bạn nên **giảm ăn ngoài**.', source: 'gemini' } : { reply: 'Câu trả lời mẫu', source: 'fallback' } }) });
    run('AICoachModal.open()');
    await app.waitFor(() => app.shows('AI chưa trả lời được'), 'the honest message');
    assert.ok(!app.shows('Câu trả lời mẫu'));
    assert.equal(app.sent('POST', '/api/chat')[0].body.save, false);
    up = true;
    app.byId('btn-coach-retry').click();
    await app.waitFor(() => app.shows('giảm ăn ngoài'), 'the comment');
    assert.ok(app.shows('Do AI viết từ số liệu của bạn'));
  });

  it('the points decide the tier', async () => {
    await live();
    const tier = (points) => plain(run(`RewardsPage.tierOf(${points})`));
    assert.deepEqual([0, 1999, 2000, 12450, 15000].map((p) => tier(p).tier), ['Thành viên', 'Thành viên', 'Bạc', 'Vàng', 'Bạch kim']);
    assert.deepEqual(tier(180), { tier: 'Thành viên', next: 'Bạc', target: 2000 });
    assert.equal(tier(20000).next, undefined);
  });

  it('the sample portfolio ends this month', async () => {
    await live();
    assert.deepEqual(plain(run(`InvestPage.months(${Date.UTC(2026, 1, 3)})`)), ['T9/2025', 'T10/2025', 'T11/2025', 'T12/2025', 'T1/2026', 'T2/2026']);
    assert.equal(run('InvestPage.months().length === InvestPage.VALUES.length'), true);
  });

  it('the CSV has Vietnamese words and the date in Vietnam', async () => {
    await live();
    go('activity');
    await app.waitFor(() => app.document.getElementById('btn-export-statement'), 'the button');
    run('advancedAnalytics.exportToCSV = (headers, rows, name) => { window.csv = { headers, rows, name }; }');
    app.byId('btn-export-statement').click();
    const { headers, rows, name } = plain(app.window.csv);
    assert.deepEqual(headers.slice(0, 3), ['Mã giao dịch', 'Thời gian', 'Nội dung']);
    assert.ok(rows[0].includes('Hóa đơn') && rows[0].includes('Tiền ra') && rows[0].includes('Thành công'), rows[0].join('|'));
    assert.equal(name, `NeoViet_SaoKe_${new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)}.csv`);
  });

  it('a message makes room when a panel of the top bar opens', async () => {
    await live();
    run("Toast.info('Xin chào')");
    assert.ok(app.shows('Xin chào'));
    app.document.querySelector('[data-panel]').click();
    assert.ok(!app.shows('Xin chào'));
  });
});
