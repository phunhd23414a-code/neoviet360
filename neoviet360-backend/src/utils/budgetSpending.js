// Which days a budget covers now, and which transactions count against it. Days are Vietnam days (UTC+7, no DST).
const DAY = 24 * 60 * 60 * 1000;
const VN_OFFSET = 7 * 60 * 60 * 1000;

/** Year, month (0-11), day of month and weekday (0 = Monday) in Vietnam. */
function vnParts(date) {
  const d = new Date(date.getTime() + VN_OFFSET);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), weekday: (d.getUTCDay() + 6) % 7 };
}
const vnMidnight = (y, m, d) => new Date(Date.UTC(y, m, d) - VN_OFFSET);
const startOfVnDay = (date) => {
  const { y, m, d } = vnParts(date);
  return vnMidnight(y, m, d);
};

function currentPeriod(period, now) {
  const { y, m, d, weekday } = vnParts(now);
  switch (period) {
    case "WEEKLY": return [vnMidnight(y, m, d - weekday), vnMidnight(y, m, d - weekday + 7)];
    case "QUARTERLY": return [vnMidnight(y, m - (m % 3), 1), vnMidnight(y, m - (m % 3) + 3, 1)];
    case "YEARLY": return [vnMidnight(y, 0, 1), vnMidnight(y + 1, 0, 1)];
    default: return [vnMidnight(y, m, 1), vnMidnight(y, m + 1, 1)];
  }
}

/**
 * The window a budget covers at `now`. The stored dates apply until their last day is over (that day included);
 * after that the limit renews every calendar week, month, quarter or year, as its period says.
 * @returns {{ from: Date, before: Date }} `before` is exclusive.
 */
function budgetWindow(budget, now = new Date()) {
  const from = startOfVnDay(new Date(budget.startDate));
  const before = budget.endDate ? new Date(startOfVnDay(new Date(budget.endDate)).getTime() + DAY) : null;
  if (before && before > now) return { from, before };
  const [periodFrom, periodBefore] = currentPeriod(budget.period, now);
  return { from: periodFrom > from ? periodFrom : from, before: periodBefore };
}

/** Prisma filter: completed VND spending. Income and moves between the customer's own accounts are not spending. */
const spendingWhere = (userId, { from, before }) => ({
  userId,
  currency: "VND",
  status: "COMPLETED",
  createdAt: { gte: from, lt: before },
  OR: [
    { type: { in: ["EXPENSE", "PAYMENT", "TOPUP", "WITHDRAWAL"] } },
    { type: "TRANSFER", toAccountId: null },
    { type: "TRANSFER", toAccount: { is: { userId: { not: userId } } } }
  ]
});

/** The budgets with the dates they cover now and what was spent, in one query per distinct window. */
async function withSpending(client, userId, budgets, now = new Date()) {
  const windows = new Map();
  const rows = budgets.map((budget) => {
    const window = budgetWindow(budget, now);
    const key = `${window.from.getTime()}-${window.before.getTime()}`;
    if (!windows.has(key)) windows.set(key, { ...window, categories: new Set() });
    windows.get(key).categories.add(budget.category);
    return { budget, window, key };
  });
  const spent = new Map();
  await Promise.all([...windows].map(async ([key, window]) => {
    const sums = await client.transaction.groupBy({
      by: ["category"],
      where: { ...spendingWhere(userId, window), category: { in: [...window.categories] } },
      _sum: { amount: true }
    });
    sums.forEach((row) => spent.set(`${key}/${row.category}`, row._sum.amount));
  }));
  return rows.map(({ budget, window, key }) => ({
    ...budget,
    startDate: window.from,
    endDate: new Date(window.before.getTime() - 1),
    spent: spent.get(`${key}/${budget.category}`) || 0
  }));
}

const LABELS = {
  FOOD: "Ăn uống", SHOPPING: "Mua sắm", TRANSPORT: "Di chuyển", BILLS: "Hóa đơn", ENTERTAINMENT: "Giải trí",
  HEALTH: "Sức khỏe", EDUCATION: "Giáo dục", TRANSFER: "Chuyển tiền"
};
const budgetLabel = (category) => LABELS[String(category).toUpperCase()] || category;

module.exports = { DAY, budgetLabel, startOfVnDay, budgetWindow, spendingWhere, withSpending };
