// neoviet360/utils/aiAnalytics.js
// Computed figures about the customer's own spending: payments that stand out, and an estimate for the next month.
// The words written by a model come from POST /api/chat (see components/AICoachModal.js), never from here.
const aiAnalytics = {
  DAYS: 30, // how far back a payment still counts as recent
  TIMES: 3, // how many times the usual amount
  MIN_AMOUNT: 500000, // below this nothing is worth a warning

  _median: (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  },

  /** What the customer usually pays there (2 other payments), or in that category (4). A bill is compared only with its own provider. 0 = not known. */
  _usual: (tx, spending) => {
    const others = (key) => spending.filter((other) => other !== tx && other[key] === tx[key]).map((other) => other.amount);
    const there = others('merchant');
    if (there.length >= 2) return aiAnalytics._median(there);
    const similar = tx.category === 'bill' ? [] : others('category');
    return similar.length >= 4 ? aiAnalytics._median(similar) : 0;
  },

  /**
   * Payments of the last 30 days that stand out, newest first. Pass spending only (Monthly.isSpending).
   * unusual_amount: at least 3 times the usual amount. rapid_spending: three payments (no bills) within an hour, together more than 10 usual payments.
   */
  detectAnomalies: (spending = [], now = Date.now()) => {
    const time = (tx) => Date.parse(tx.timestamp || tx.date) || 0;
    const recent = spending.filter((tx) => time(tx) > now - aiAnalytics.DAYS * 86400000).sort((a, b) => time(b) - time(a));

    const alerts = recent.filter((tx) => tx.amount >= aiAnalytics.MIN_AMOUNT)
      .map((tx) => ({ tx, usual: aiAnalytics._usual(tx, spending) }))
      .filter(({ tx, usual }) => usual > 0 && tx.amount >= usual * aiAnalytics.TIMES)
      .slice(0, 3)
      .map(({ tx, usual }) => ({ type: 'unusual_amount', tx, usual, times: tx.amount / usual, amount: tx.amount, merchant: tx.merchant, timestamp: tx.timestamp }));

    const chosen = recent.filter((tx) => tx.category !== 'bill');
    const typical = aiAnalytics._median(spending.map((tx) => tx.amount)) || 0;
    const start = chosen.findIndex((tx, i) => {
      const three = chosen.slice(i, i + 3);
      const total = three.reduce((sum, item) => sum + item.amount, 0);
      return three.length === 3 && time(tx) - time(three[2]) < 3600000 && total >= aiAnalytics.MIN_AMOUNT * 3 && total > typical * 10;
    });
    if (start >= 0) {
      const amount = chosen.slice(start, start + 3).reduce((sum, tx) => sum + tx.amount, 0);
      alerts.push({ type: 'rapid_spending', amount, timestamp: chosen[start].timestamp });
    }
    return alerts;
  },

  /**
   * Spending to expect in a month: the average of the last three whole months, or fewer when the history is shorter.
   * Before there is one whole month: the pace of this month, once it covers 14 days. Null when there is too little to go on.
   */
  forecast: (transactions = [], now = Date.now()) => {
    const days = transactions.map((tx) => Monthly.day(tx)).filter(Boolean).sort();
    if (!days.length) return null;
    const today = DemoDates.vnDay(now);
    const [year, month] = today.split('-').map(Number);
    const spent = Object.fromEntries(Monthly.list(transactions).map((m) => [m.month, m.spent]));
    const whole = [3, 2, 1].map((back) => new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 7)).filter((key) => days[0] <= `${key}-01`);
    if (whole.length) {
      const names = whole.map((key) => Monthly.name(key));
      return {
        amount: Math.round(whole.reduce((sum, key) => sum + (spent[key] || 0), 0) / whole.length),
        basis: whole.length === 1 ? `Bằng mức chi của cả ${names[0]}, tháng trọn vẹn duy nhất có trong lịch sử.` : `Trung bình ${whole.length} tháng trọn vẹn gần nhất, từ ${names[0]} đến ${names.at(-1)}.`
      };
    }
    const first = days[0] > `${today.slice(0, 7)}-01` ? days[0] : `${today.slice(0, 7)}-01`;
    const count = Number(today.slice(8)) - Number(first.slice(8)) + 1;
    if (count < 14) return null;
    return {
      amount: Math.round(((spent[today.slice(0, 7)] || 0) / count) * 30),
      basis: `Theo mức chi mỗi ngày từ ${Monthly.dayName(first)} đến nay, nhân 30 ngày.`
    };
  }
};

window.aiAnalytics = aiAnalytics;
