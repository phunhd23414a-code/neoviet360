// Budget, savings goals, tax export and the live notices of QR and wallet pages, driven through the real app.
const { afterEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn, squash, LIVE_USER } = require('./harness');
const demoBudgets = require('../../data/budgets.json').budgets.filter((b) => b.enabled !== false);

let app;
afterEach(() => app?.close());
const money = (n) => squash(`${Number(n).toLocaleString('vi-VN')} ₫`);
const live = async (over) => {
  app = await openApp({ routes: liveBackend(over).routes });
  await signIn(app);
};
const go = (page) => app.window.router.navigate(page);
const tx = (over) => ({ id: over.description, type: 'EXPENSE', category: 'FOOD', amount: '100000', currency: 'VND', status: 'COMPLETED', fromAccountId: 'acc-live-main', createdAt: '2026-12-10T03:00:00.000Z', ...over });

describe('budget', () => {
  it('live: limits come from the server, the total is the sum of the rows, spending from the transactions', async () => {
    await live({
      'GET /api/budgets': () => ({ body: [
        { id: 'b1', category: 'FOOD', limitAmount: '9000000', spent: '1' },
        { id: 'b2', category: 'TRANSPORT', limitAmount: '2000000', spent: '1' },
        { id: 'b3', category: 'FOOD', limitAmount: '4000000', spent: '1' } // an older limit for the same category
      ] }),
      'GET /api/transactions': () => ({ body: [
        tx({ description: 'Bữa trưa', amount: '1500000' }),
        tx({ description: 'Taxi', category: 'TRANSPORT', amount: '500000' }),
        tx({ description: 'Áo khoác', category: 'SHOPPING', amount: '700000' })
      ] })
    });
    go('spending');
    await app.waitFor(() => app.shows(`trên ${money(11_000_000)}`), 'the total of the limits');
    assert.ok(app.shows(`đã tiêu ${money(2_000_000)}`));
    assert.ok(app.shows(`Cả tháng đã tiêu ${money(2_700_000)}`));
    assert.ok(app.shows(`Đã tiêu ${money(1_500_000)} trên ${money(9_000_000)}`));
    assert.ok(!app.shows(money(4_000_000)));
  });

  it('demo: the total is the sum of the enabled limits of the demo file', async () => {
    app = await openApp();
    await app.window.state.initData();
    app.window.state.currentPage = 'spending';
    const box = app.document.createElement('div');
    app.document.body.append(box);
    await app.window.SpendingPage.render(box);
    const total = demoBudgets.reduce((sum, b) => sum + b.limit, 0);
    assert.ok(squash(box.textContent).includes(`trên ${money(total)}`), squash(box.textContent).slice(0, 400));
  });

  it('says so when the limits cannot be loaded', async () => {
    await live({ 'GET /api/budgets': () => ({ status: 500, body: {} }) });
    go('spending');
    await app.waitFor(() => app.shows('Chưa tải được hạn mức chi.'), 'the error');
    assert.ok(app.document.getElementById('btn-budget-retry'));
  });
});

describe('savings goals', () => {
  const goal = { id: 'g1', name: 'Mua nhà', targetAmount: '500000000', currentAmount: '125000000', deadline: '2030-12-31T00:00:00.000Z' };

  it('shows the goals of the account and the ones saved in this browser', async () => {
    await live({ 'GET /api/savings': () => ({ body: [goal] }) });
    app.window.localStorage.setItem('neoviet_goals', JSON.stringify([{ id: 'y', name: 'Của người khác', owner: 'user-2', targetAmount: 1, currentAmount: 1, deadline: '2030-01-01' }, { id: 'z', name: 'Không rõ của ai', targetAmount: 1, currentAmount: 1, deadline: '2030-01-01' }, { id: 'x', owner: LIVE_USER.id, name: 'Máy tính', targetAmount: 20_000_000, currentAmount: 5_000_000, deadline: '2030-01-01' }]));
    go('savings');
    await app.waitFor(() => app.shows('Mua nhà'), 'the goal of the account');
    assert.ok(app.shows(`25% của ${money(500_000_000)}`));
    assert.ok(app.shows('Máy tính'));
    assert.ok(app.shows('Lưu trên trình duyệt này'));
    assert.ok(!app.shows('Của người khác') && !app.shows('Không rõ của ai'));
  });

  it('live: an error is shown with a retry that works, not an empty list', async () => {
    let up = false;
    await live({ 'GET /api/savings': () => (up ? { body: [goal] } : { status: 500, body: {} }) });
    go('savings');
    const retry = await app.waitFor(() => app.document.getElementById('btn-goals-retry'), 'the retry button');
    assert.ok(!app.shows('Chưa có mục tiêu nào'));
    up = true;
    retry.click();
    await app.waitFor(() => app.shows('Mua nhà'), 'the goal after the retry');
  });
});

describe('tax export', () => {
  it('keeps foreign money, savings and failed payments out of the đồng columns', async () => {
    app = await openApp();
    const at = '2026-06-10T03:00:00.000Z';
    const { headers, rows } = app.window.advancedAnalytics.generateTaxExport([
      { type: 'credit', amount: 35_000_000, category: 'salary', merchant: 'Lương', status: 'success', timestamp: at },
      { type: 'debit', amount: 15.99, currency: 'USD', category: 'entertainment', merchant: 'Netflix', status: 'success', timestamp: at },
      { type: 'debit', amount: 5_000_000, category: 'transfer', merchant: 'Gửi tiết kiệm', status: 'success', timestamp: at },
      { type: 'debit', amount: 90_000, category: 'food', merchant: 'Lỗi', status: 'failed', timestamp: at },
      { type: 'debit', amount: 80_000, category: 'food', merchant: 'Phở', status: 'success', timestamp: at }
    ]);
    const col = (name) => rows.map((r) => r[headers.indexOf(name)]);
    assert.deepEqual([...col('Loại tiền')], ['VND', 'USD', 'VND', 'VND', 'VND']);
    assert.deepEqual([...col('Thu nhập (VND)')], [35_000_000, '', '', '', '']);
    assert.deepEqual([...col('Chi tiêu (VND)')], ['', '', '', '', 80_000]);
    assert.deepEqual([...col('Số tiền gốc')], [35_000_000, -15.99, -5_000_000, -90_000, -80_000]);
    assert.equal(rows[0][0], '10/06/2026');
  });
});

describe('payments without a live service', () => {
  for (const [page, form, notice] of [['qr-pay', 'qr-pay-form', 'qr-pay-unavailable-notice'], ['ewallet', 'ewallet-form', 'ewallet-unavailable-notice']]) {
    it(`${page}: a live session is told at once instead of after filling in the form`, async () => {
      await live();
      go(page);
      await app.waitFor(() => app.document.getElementById(notice), 'the notice');
      assert.equal(app.document.getElementById(form), null);
    });
  }
});
