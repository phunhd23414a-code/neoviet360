// neoviet360/utils/monthly.js
// The customer's own income and spending by month, Vietnam time, always from the newest month that has data.
// VND only (foreign amounts are never added to đồng). Moving money into savings is not spending; buying and selling
// shares or coins (tx.isOrder) is neither spending nor income.
const Monthly = {
  _day: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }),

  /** '2026-06-14', or '' when the date is not readable. */
  day(tx) {
    const date = new Date(tx.timestamp || tx.date || '');
    return Number.isNaN(date.getTime()) ? '' : this._day.format(date);
  },

  /** Between two accounts of the same customer: the money did not leave. */
  isOwnTransfer(tx) {
    return Boolean(tx.toAccountId) && tx.toAccountId !== tx.accountId
      && (state.accounts || []).some((account) => account.id === tx.toAccountId);
  },

  isSpending(tx) {
    return tx.type === 'debit' && !tx.isOrder && tx.status !== 'failed' && (tx.currency || 'VND') === 'VND'
      && tx.category !== 'savings' && !/tiết kiệm/i.test(tx.merchant || '') && !this.isOwnTransfer(tx);
  },

  isIncome(tx) {
    return tx.type === 'credit' && !tx.isOrder && tx.status !== 'failed' && (tx.currency || 'VND') === 'VND';
  },

  /** 'tháng 6/2026' */
  name(month) {
    const [year, m] = month.split('-');
    return `tháng ${Number(m)}/${year}`;
  },

  /** 'ngày 14/6' */
  dayName(day) {
    const [, m, d] = day.split('-');
    return `ngày ${Number(d)}/${Number(m)}`;
  },

  /** One entry per month that has transactions, oldest first; months between them are not invented. */
  list(transactions = []) {
    const months = {};
    transactions.forEach((tx) => {
      const day = this.day(tx);
      const spent = this.isSpending(tx);
      if (!day || (!spent && !this.isIncome(tx))) return;
      const key = day.slice(0, 7);
      const m = months[key] ||= { month: key, name: this.name(key), income: 0, spent: 0, count: 0, lastDay: day, categories: {}, transactions: [] };
      if (day > m.lastDay) m.lastDay = day;
      m.transactions.push(tx);
      if (!spent) {
        m.income += tx.amount || 0;
        return;
      }
      m.spent += tx.amount || 0;
      m.count += 1;
      const label = UI.category(tx)[0];
      const c = m.categories[label] ||= { label, icon: UI.category(tx)[1], amount: 0, count: 0 };
      c.amount += tx.amount || 0;
      c.count += 1;
    });
    return Object.keys(months).sort().map((key) => {
      const m = months[key];
      const days = Number(m.lastDay.slice(8));
      return {
        ...m,
        net: m.income - m.spent,
        days, // up to the last transaction, so an unfinished month is not averaged over 30 days
        perDay: m.spent / days,
        categories: Object.values(m.categories)
          .map((c) => ({ ...c, share: m.spent ? (c.amount / m.spent) * 100 : 0 }))
          .sort((a, b) => b.amount - a.amount)
      };
    });
  },

  /** The newest month with data, with .previous (or null). Null when there is nothing. */
  latest(transactions = []) {
    const list = this.list(transactions);
    return list.length ? { ...list.at(-1), previous: list.at(-2) || null } : null;
  },

  /** Spending per day for the `count` days that end on the newest transaction: [['2026-06-14', 150000], ...]. */
  daily(transactions = [], count = 30) {
    const days = transactions.map((tx) => this.day(tx)).filter(Boolean).sort();
    if (!days.length) return [];
    const totals = {};
    transactions.filter((tx) => this.isSpending(tx)).forEach((tx) => { totals[this.day(tx)] = (totals[this.day(tx)] || 0) + tx.amount; });
    const end = Date.parse(`${days.at(-1)}T00:00:00Z`);
    return Array.from({ length: count }, (_, i) => new Date(end - (count - 1 - i) * 86400000).toISOString().slice(0, 10)).map((day) => [day, totals[day] || 0]);
  }
};

window.Monthly = Monthly;
