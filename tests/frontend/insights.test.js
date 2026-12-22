// Figures of the customer's own analytics, driven through the real app (see harness.js).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { openApp, liveBackend, signIn } = require('./harness');

async function app() {
  const opened = await openApp({ routes: liveBackend().routes });
  await signIn(opened);
  return opened;
}
const tx = (over) => ({ type: 'debit', status: 'success', currency: 'VND', category: 'eating', merchant: 'Quán cơm', amount: 100000, timestamp: '2026-06-10T05:00:00Z', ...over });
const riskText = (a, transactions) => {
  a.window.eval(`state.transactions = ${JSON.stringify(transactions)}; document.body.insertAdjacentHTML('beforeend', '<section id="risk-score-container"></section>'); InsightsPage.renderRiskScore();`);
  return a.window.document.getElementById('risk-score-container').textContent;
};

describe('customer analytics', () => {
  it('does not call a transfer into own savings a risk, but still flags an unusual expense', async () => {
    const a = await app();
    const usual = [1, 2, 3, 4, 5, 6].map((day) => tx({ timestamp: `2026-06-0${day}T05:00:00Z` }));
    const savings = tx({ category: 'transfer', merchant: 'Chuyển tiền tiết kiệm', amount: 15000000 });
    assert.match(riskText(a, [...usual, savings]), /Không có khoản nào bất thường/);
    a.window.document.getElementById('risk-score-container').remove();
    assert.match(riskText(a, [...usual, savings, tx({ merchant: 'Cửa hàng lạ', amount: 9000000 })]), /Cửa hàng lạ/);
    a.close();
  });

  it('uses the transport factor for the app category "travel"', async () => {
    const a = await app();
    assert.equal(a.window.eval("CarbonPage.factor({ category: 'travel' })"), 0.21);
    assert.equal(a.window.eval("CarbonPage.factor({ category: 'health' })"), 0.05);
    a.close();
  });
});
