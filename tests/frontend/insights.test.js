// Figures of the customer's own analytics, driven through the real app (see harness.js).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn } = require('./harness');

async function app() {
  const opened = await openApp({ routes: liveBackend().routes });
  await signIn(opened);
  return opened;
}
const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();
const tx = (over) => ({ type: 'debit', status: 'success', currency: 'VND', category: 'eating', merchant: 'Quán cơm', amount: 100000, timestamp: daysAgo(1), ...over });
const riskText = (a, transactions) => {
  a.window.eval(`state.transactions = ${JSON.stringify(transactions)}; document.body.insertAdjacentHTML('beforeend', '<section id="risk-score-container"></section>'); InsightsPage.renderRiskScore();`);
  return a.window.document.getElementById('risk-score-container').textContent;
};

describe('customer analytics', () => {
  it('does not call a transfer into own savings a risk, but still flags an unusual expense', async () => {
    const a = await app();
    const usual = [10, 11, 12, 13, 14, 15].map((day) => tx({ timestamp: daysAgo(day) }));
    const savings = tx({ category: 'transfer', merchant: 'Chuyển tiền tiết kiệm', amount: 15000000 });
    assert.match(riskText(a, [...usual, savings]), /Không có khoản nào bất thường/);
    a.window.document.getElementById('risk-score-container').remove();
    assert.match(riskText(a, [...usual, savings, tx({ merchant: 'Cửa hàng lạ', amount: 9000000 })]), /Cửa hàng lạ/);
    a.close();
  });

  it('counts a transfer to someone else as spending, but not one between own accounts', async () => {
    const a = await app();
    const result = a.window.eval(`(() => {
      const own = state.accounts[1].id;
      const row = (toAccountId) => normalizeTransaction({ id: 'x', type: 'TRANSFER', status: 'COMPLETED', currency: 'VND', category: 'TRANSFER',
        amount: '10000', description: 'Chuyển khoản', fromAccountId: state.accounts[0].id, toAccountId, createdAt: '2026-12-22T16:54:00Z' });
      return [row(own), row('someone-else'), row(null)].map((tx) => Monthly.isSpending(tx));
    })()`);
    assert.deepEqual([...result], [false, true, true]);
    a.close();
  });

  it('uses the transport factor for the app category "travel"', async () => {
    const a = await app();
    assert.equal(a.window.eval("CarbonPage.factor({ category: 'travel' })"), 0.21);
    assert.equal(a.window.eval("CarbonPage.factor({ category: 'health' })"), 0.05);
    a.close();
  });
});

describe('address of the staff view', () => {
  it('follows the tabs, survives a sign-in, and Back returns to the own view', async () => {
    const a = await openApp({ routes: liveBackend().routes });
    a.window.router._wanted = '#/insights?staff=ml'; // the link was opened while signed out
    a.type('login-username', 'admin@neoviet360.vn');
    a.type('login-password', 'password123');
    a.submit('spa-login-form');
    await a.waitFor(() => a.document.querySelector('[data-insights-tab="ml"][aria-pressed="true"]'), 'the staff tab of the link');
    a.window.InsightsPage.switchTab('segments');
    assert.equal(a.window.location.hash, '#/insights?staff=segments');
    a.window.InsightsPage.showMine();
    assert.equal(a.window.location.hash, '#/insights');
    a.window.history.back();
    await a.waitFor(() => a.document.querySelector('[data-insights-tab="segments"][aria-pressed="true"]'), 'the staff view again');
    a.close();
  });
});
