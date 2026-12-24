// Đầu tư and Tiền mã hóa: prices, orders, holdings, and what an order does to the spending figures. Driven through the real app (see harness.js).
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, vnd, squash } = require('./harness');

let app;
afterEach(() => app?.close());

const now = () => new Date().toISOString();
const RULES = { fee: 0.0015, tax: 0.001, lot: 100, maxOrder: 500_000_000, maxDay: 1_000_000_000 };
const share = (symbol, over = {}) => ({
  symbol, name: `${symbol} Corporation`, price: 47350, priceUsd: null, change1d: -0.94, change7d: 1, change1m: 2, pricedAt: '2026-12-23T08:00:00.000Z',
  tier: 'A', score: 24.8, sector: 'Technology', status: 'trading', exchange: 'HOSE', problem: null, ...over
});
const SHARES = [
  share('ACB', { name: 'Asia Commercial Joint Stock Bank', sector: 'Financials', price: 18900 }), share('FPT'),
  share('SHS', { name: 'Saigon Hanoi Securities', sector: 'Financials', exchange: 'HNX', tier: 'E', problem: 'SHS tạm ngừng giao dịch để chuyển từ HNX sang HOSE, giao dịch lại từ ngày 28/12.' })
];
const BTC = { symbol: 'BTC', name: 'Bitcoin', price: 1_250_000_000, priceUsd: 48000, change1d: 1.5, change7d: null, pricedAt: now(), problem: null };

/** The invest API, with one holding list that orders change. */
function market({ holdings = [], watch = [], shares = SHARES, over = {} } = {}) {
  const server = { holdings, watch, coinPrice: BTC.price, orders: [] };
  const stocks = () => ({ kind: 'STOCK', source: 'vn-market-risk', fetchedAt: now(), asOf: '2026-12-23', site: 'https://risk.example', rules: RULES, quotes: shares });
  const coins = () => ({ kind: 'CRYPTO', source: 'coingecko', fetchedAt: now(), vndPerUsd: 26000, rules: { ...RULES, fee: 0.002, tax: 0, lot: null }, quotes: [{ ...BTC, price: server.coinPrice }] });
  const value = () => server.holdings.reduce((sum, h) => sum + (h.value || 0), 0);
  server.routes = {
    'GET /api/invest/market': ({ query }) => ({ body: query.kind === 'stock' ? stocks() : coins() }),
    'GET /api/invest/history': () => ({ body: { points: [['2026-12-21', 46000], ['2026-12-22', 47800], ['2026-12-23', 47350]], stats: null } }),
    'GET /api/invest/portfolio': () => ({ body: { holdings: server.holdings, watch: server.watch, orders: server.orders.length, realized: 0, value: value(), cost: value(), profit: 0, profitPercent: 0, today: 0, unpriced: [], priceDates: { STOCK: '2026-12-23', CRYPTO: now() } } }),
    'GET /api/invest/portfolio/history': () => ({ body: { points: [], missing: [] } }),
    'GET /api/invest/orders': () => ({ body: server.orders }),
    ...over
  };
  return server;
}
const holding = (over = {}) => ({ kind: 'STOCK', symbol: 'FPT', name: 'FPT Corporation', quantity: '200', cost: 9_484_205, averageCost: 47421.03, price: 47350, value: 9_470_000, profit: -14_205, profitPercent: -0.15, today: 0, ...over });

async function live(server, backend = liveBackend()) {
  app = await openApp({ routes: { ...backend.routes, ...server.routes } });
  await signIn(app);
  return backend;
}
const go = (page, query) => app.window.router.navigate(page, { query, again: true });
const run = (code) => app.window.eval(code);
const plain = (value) => JSON.parse(JSON.stringify(value));
const rows = (id) => [...app.byId(id).querySelectorAll('.nv-row')].map((r) => squash(r.textContent));
async function ticket(page, symbol, side) {
  go(page, `ma=${symbol}`);
  await app.waitFor(() => app.document.getElementById(`btn-invest-${side}`), 'the order button');
  app.byId(`btn-invest-${side}`).click();
  await app.waitFor(() => app.document.getElementById('invest-form'), 'the order box');
}

describe('numbers', () => {
  it('quantities are read as Vietnamese people type them', async () => {
    await live(market());
    const parse = (text) => run(`Invest.parseUnits(${JSON.stringify(text)})`);
    assert.deepEqual(['0,5', '0.5', '1.200', '1.200,25', '0.125', ' 12 ', '0,50', '00', '1.5'].map(parse), ['0.5', '0.5', '1200', '1200.25', '0.125', '12', '0.5', '0', '1.5']);
    assert.deepEqual(['', 'abc', '-1', '1,2,3', '1e5'].map(parse), ['', '', '', '', '']);
    assert.equal(run('Invest.unitsFor(1000000, 1250000000)'), '0.0008');
    assert.equal(run('Invest.unitsFor(1000000, 1237152225)'), '0.0008083');
  });

  it('the box shows the sums the server books', async () => {
    await live(market());
    const { orderSums } = require('../../neoviet360-backend/src/invest/portfolio');
    for (const [kind, side, quantity, price] of [['STOCK', 'BUY', '300', 47350], ['STOCK', 'SELL', '100', 18950], ['CRYPTO', 'BUY', '0.00812345', 1237152225], ['CRYPTO', 'SELL', '0.5', 40196248]]) {
      const shown = plain(run(`Invest.sums(${JSON.stringify(kind === 'STOCK' ? RULES : { fee: 0.002, tax: 0 })}, '${side}', '${quantity}', ${price})`));
      assert.deepEqual(shown, Object.fromEntries(Object.entries(orderSums(kind, side, quantity, price)).map(([k, v]) => [k, Number(v)])));
    }
  });
});

describe('Đầu tư', () => {
  it('starts empty, leads to the list, and the list can be searched and filtered', async () => {
    await live(market());
    go('invest');
    await app.waitFor(() => app.shows('Bạn chưa có khoản đầu tư nào') && app.document.getElementById('invest-list')?.children.length, 'the page');
    assert.ok(app.shows('Giá đóng cửa phiên 23/12/2026'));
    assert.ok(app.shows(vnd(5_000_000)), 'the cash that can be used');
    app.byId('btn-invest-first').click();
    assert.equal(app.document.activeElement.id, 'invest-search');
    assert.equal(rows('invest-list').length, 3);
    app.type('invest-search', 'fpt');
    assert.deepEqual(rows('invest-list').length, 1);
    app.type('invest-search', '');
    app.type('invest-sector', 'Financials');
    app.type('invest-exchange', 'HNX');
    assert.match(rows('invest-list')[0], /^SHS.*Tạm chưa mua bán được/);
    app.button('Đang theo dõi').click();
    assert.ok(app.shows('Bạn chưa theo dõi mã nào'));
  });

  it('buys at the shown price, once, and the account and the holding follow', async () => {
    const server = market();
    const backend = liveBackend();
    server.routes['POST /api/invest/orders'] = ({ body }) => {
      backend.accounts[0].balance = String(5_000_000 - 4_742_103);
      server.holdings = [holding({ quantity: '100', value: 4_735_000 })];
      return { status: 201, body: { ...body, price: 47350, total: 4_742_103 } };
    };
    await live(server, backend);
    await ticket('invest', 'FPT', 'buy');
    assert.ok(app.shows(vnd(4_742_103)), 'the total with the fee');
    app.type('invest-amount', '150');
    app.byId('btn-invest-order').click();
    assert.ok(app.shows('Nhập số chia hết cho 100'));
    app.type('invest-amount', '200');
    app.byId('btn-invest-order').click();
    assert.ok(app.shows('Số dư không đủ'));
    assert.equal(app.sent('POST', '/api/invest/orders').length, 0);
    app.type('invest-amount', '100');
    app.byId('btn-invest-order').click();
    app.byId('btn-invest-order').click();
    await app.waitFor(() => app.shows('Đã mua 100 FPT'), 'the confirmation');
    await app.waitFor(() => app.shows('100 cổ phiếu'), 'the holding');
    const sent = app.sent('POST', '/api/invest/orders');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].body, { kind: 'STOCK', symbol: 'FPT', side: 'BUY', quantity: '100', price: '47350', accountId: 'acc-live-main' });
    assert.ok(sent[0].headers['Idempotency-Key']);
    assert.equal(run('state.payAccount().balance'), 257_897);
  });

  it('sells no more than there is; a halted share cannot be traded', async () => {
    await live(market({ holdings: [holding()] }));
    await ticket('invest', 'FPT', 'sell');
    assert.equal(app.byId('invest-amount').value, '200');
    app.type('invest-amount', '300');
    app.byId('btn-invest-order').click();
    assert.ok(app.shows('Bạn chỉ có 200 FPT.'));
    run('Modal.close()');
    go('invest', 'ma=SHS');
    await app.waitFor(() => app.document.getElementById('btn-invest-buy'), 'the page of SHS');
    assert.equal(app.byId('btn-invest-buy').disabled, true);
    assert.ok(app.shows('giao dịch lại từ ngày 28/12'));
  });

  it('Back goes from a share to the list, in the app and in the browser', async () => {
    await live(market());
    go('invest');
    await app.waitFor(() => app.document.querySelector('#invest-list a'), 'the list');
    app.document.querySelector('#invest-list [data-go="invest?ma=FPT"]').click();
    await app.waitFor(() => app.document.getElementById('btn-invest-buy'), 'the share');
    assert.equal(app.document.title, 'FPT - NeoViet 360');
    app.document.querySelector('.nv-back').click();
    assert.equal(app.page(), 'invest');
    await app.waitFor(() => app.document.querySelector('#invest-list a'), 'the list again');
    app.window.location.hash = '#/invest?ma=ACB';
    await app.waitFor(() => app.shows('Asia Commercial Joint Stock Bank · HOSE'), 'the share of the address');
    app.window.location.hash = '#/invest';
    await app.waitFor(() => app.document.querySelector('#invest-list a'), 'the list of the address');
  });

  it('says what is wrong when prices or tables are missing, and offers another try', async () => {
    let up = false;
    const server = market({ over: { 'GET /api/invest/portfolio': () => ({ status: 503, body: { message: 'Phần đầu tư đang được chuẩn bị nên chưa dùng được. Bạn quay lại sau nhé.' } }) } });
    const prices = server.routes['GET /api/invest/market'];
    server.routes['GET /api/invest/market'] = (req) => (up ? prices(req) : { status: 503, body: { message: 'Chưa lấy được giá cổ phiếu. Bạn thử lại sau ít phút.' } });
    await live(server);
    go('invest');
    await app.waitFor(() => app.shows('đang được chuẩn bị') && app.shows('Chưa lấy được giá cổ phiếu'), 'both messages');
    up = true;
    app.byId('btn-invest-retry').click();
    await app.waitFor(() => app.document.querySelector('#invest-list a'), 'the list');
  });

  it('a text from the source or the address is never markup', async () => {
    await live(market({ shares: [share('FPT', { name: '<img src=x onerror=alert(1)>', notice: '<b>x</b>' })] }));
    go('invest');
    await app.waitFor(() => app.document.querySelector('#invest-list a'), 'the list');
    go('invest', 'ma=FPT');
    await app.waitFor(() => app.document.getElementById('btn-invest-buy'), 'the share');
    go('invest', `ma=${encodeURIComponent('<img src=x>')}`);
    await app.waitFor(() => app.shows('Không có mã'), 'the answer');
    assert.equal(app.document.querySelector('#main-content img'), null);
  });

  it('demo sessions see prices and are told that orders need an account', async () => {
    const server = market();
    app = await openApp({ routes: { 'POST /api/auth/login': () => ({ body: { token: 'demo-token', mode: 'demo', user: { ...require('../../data/user.json'), mock: true } } }), ...server.routes } });
    await signIn(app);
    go('invest');
    await app.waitFor(() => app.document.querySelector('#invest-list a'), 'the list');
    assert.ok(app.shows('Để mua bán mô phỏng'));
    go('invest', 'ma=FPT');
    await app.waitFor(() => app.shows('Diễn biến giá'), 'the share');
    await app.settle();
    assert.equal(app.document.getElementById('btn-invest-buy'), null);
    assert.equal(app.sent('GET', '/api/invest/portfolio').length, 0);
  });
});

describe('Tiền mã hóa', () => {
  it('shows đồng and dollars with the source and the time, and buys for an amount of money', async () => {
    const server = market();
    server.routes['POST /api/invest/orders'] = ({ body }) => ({ status: 201, body: { ...body, price: BTC.price, total: 1_002_000 } });
    await live(server);
    go('crypto');
    await app.waitFor(() => app.document.querySelector('#crypto-list a'), 'the list');
    assert.ok(app.shows('Nguồn CoinGecko') && app.shows(vnd(1_250_000_000)) && app.shows('48.000,00') && app.shows('Tăng 1,5%'));
    await ticket('crypto', 'BTC', 'buy');
    app.type('invest-amount', '1000000');
    assert.ok(app.shows('0,0008 BTC') && app.shows(vnd(1_002_000)));
    app.byId('btn-invest-order').click();
    await app.waitFor(() => app.shows('Đã mua 0,0008 BTC'), 'the confirmation');
    assert.equal(app.sent('POST', '/api/invest/orders')[0].body.quantity, '0.0008');
  });

  it('a price that moved is shown again and nothing is bought at it unasked', async () => {
    const server = market();
    server.routes['POST /api/invest/orders'] = () => {
      server.coinPrice = 1_300_000_000;
      return { status: 409, body: { message: 'Giá BTC vừa thay đổi. Bạn xem lại giá mới rồi đặt lệnh lần nữa.' } };
    };
    await live(server);
    await ticket('crypto', 'BTC', 'buy');
    app.byId('btn-invest-order').click();
    await app.waitFor(() => app.shows('vừa thay đổi') && app.byId('invest-sums').textContent.includes('1.300.000.000'), 'the new price');
    assert.equal(app.sent('POST', '/api/invest/orders').length, 1);
    assert.equal(app.byId('btn-invest-order').disabled, false);
  });
});

describe('what an order does to the other pages', () => {
  const orders = [
    { id: 'sim-invest-1', type: 'TRANSFER', category: 'INVESTMENT', amount: '9484205', currency: 'VND', status: 'COMPLETED', description: 'Mua 200 FPT, giá 47.350 ₫, phí 14.205 ₫ (mô phỏng)', fromAccountId: 'acc-live-main', createdAt: now() },
    { id: 'sim-invest-2', type: 'TRANSFER', category: 'INVESTMENT', amount: '4723162', currency: 'VND', status: 'COMPLETED', description: 'Bán 100 FPT', toAccountId: 'acc-live-main', createdAt: now() }
  ];

  it('a transfer that the customer files under Đầu tư is still a transfer', async () => {
    const backend = liveBackend();
    backend.transactions.unshift({ ...orders[0], id: 'tx-9', description: 'Góp vốn cho Lan', toAccountId: 'acc-of-lan' });
    await live(market(), backend);
    assert.deepEqual(plain(run('Monthly.list(state.transactions).map((m) => m.spent)')), [9_804_205]);
  });

  it('it is money out and money in, but neither spending nor income', async () => {
    const backend = liveBackend();
    backend.transactions.unshift(...orders);
    await live(market(), backend);
    const order = plain(run("(({ merchant, note }) => ({ merchant, note }))(state.transactions.find((t) => t.id === 'sim-invest-1'))"));
    assert.deepEqual(order, { merchant: 'Mua 200 FPT', note: 'Mua 200 FPT, giá 47.350 ₫, phí 14.205 ₫ (mô phỏng)' }); // short in lists, whole in the details
    const [buy, sell] = ['1', '2'].map((n) => plain(run(`(() => { const tx = state.transactions.find((t) => t.id === 'sim-invest-${n}'); return { sign: UI.signed(tx)[0], spending: Monthly.isSpending(tx), income: Monthly.isIncome(tx), label: UI.category(tx)[0] }; })()`)));
    assert.deepEqual(buy, { sign: '−', spending: false, income: false, label: 'Đầu tư' });
    assert.deepEqual(sell, { sign: '+', spending: false, income: false, label: 'Đầu tư' });
    assert.deepEqual(plain(run('Monthly.list(state.transactions).map((m) => [m.income, m.spent])')), [[0, 320000]]);
    const exported = plain(run('advancedAnalytics.generateTaxExport(state.transactions).rows')).filter((r) => r[2] === 'Đầu tư');
    assert.deepEqual(exported.map((r) => r.slice(5)), Array(2).fill(['', '', '', 'Mua bán tài sản đầu tư, không phải thu chi']));
    go('activity');
    await app.waitFor(() => app.shows('Mua 200 FPT'), 'the history');
    app.button('Thu nhập').click();
    assert.ok(!app.shows('Bán 100 FPT'));
    app.button('Đầu tư').click();
    assert.ok(app.shows('Bán 100 FPT') && app.shows('Mua 200 FPT'));
  });

  it('net worth counts the holdings, and says so when they cannot be loaded', async () => {
    const server = market({ holdings: [holding()] });
    await live(server);
    go('insights');
    await app.waitFor(() => app.byId('insights-networth').textContent.includes('Trong đó'), 'the net worth');
    assert.ok(squash(app.byId('insights-networth').textContent).includes(squash(vnd(16_470_000))));
    app.routes['GET /api/invest/portfolio'] = () => ({ status: 503, body: {} });
    go('insights');
    await app.waitFor(() => app.byId('insights-networth').textContent.includes('Chưa tải được, chưa tính vào tổng'), 'the gap');
    assert.ok(squash(app.byId('insights-networth').textContent).includes(squash(vnd(7_000_000))));
  });
});
