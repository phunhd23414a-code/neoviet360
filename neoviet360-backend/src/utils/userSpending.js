/**
 * Spending and income of one user, read from their own transactions.
 * Days and months are Vietnam time (UTC+7). Amounts are kept per currency and never added across currencies.
 */
const prisma = require("../config/prisma");
const { getDemoTransactions } = require("./dbHealth");

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 731;
// TOPUP, WITHDRAWAL and a TRANSFER between own accounts move the user's money, they do not spend it. A TRANSFER to another
// customer is read as EXPENSE below, as the Phân tích page and the budgets count it.
const SPENDING_TYPES = new Set(["EXPENSE", "PAYMENT"]);

const CATEGORY_LABELS_VI = {
  FOOD: "Ăn uống",
  TRANSPORT: "Di chuyển",
  SHOPPING: "Mua sắm",
  ENTERTAINMENT: "Giải trí",
  BILLS: "Hóa đơn",
  HEALTH: "Sức khỏe",
  EDUCATION: "Giáo dục",
  SALARY: "Lương",
  FEES: "Phí dịch vụ",
  INVESTMENT: "Đầu tư",
  TRANSFER: "Chuyển tiền"
};

const vnDate = (date) => new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);

/** Start of a Vietnam day as a UTC instant; null when the date does not exist (2026-02-30). */
function vnDayStart(iso) {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== iso) return null;
  return new Date(t - VN_OFFSET_MS);
}

/** First day of the month `back` months before the current one, and today, in Vietnam time. */
function recentMonths(back = 0, now = new Date()) {
  const today = vnDate(now);
  const [year, month] = today.split("-").map(Number);
  return { startDate: new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 10), endDate: today };
}

async function readRows({ userId, demo, from, until }) {
  if (demo) {
    return getDemoTransactions(userId)
      .filter((t) => t.status === "COMPLETED" && new Date(t.createdAt) >= from && new Date(t.createdAt) < until)
      .map((t) => ({ ...t, month: vnDate(new Date(t.createdAt)).slice(0, 7), count: 1, last_at: t.createdAt }));
  }
  // created_at is a timestamp without time zone holding UTC; text parameters avoid a session time zone conversion.
  return prisma.$queryRaw`
    SELECT to_char(t.created_at + interval '7 hours', 'YYYY-MM') AS month, t.category, t.currency,
           CASE WHEN t.type::text = 'TRANSFER' AND receiver.user_id <> t.user_id THEN 'EXPENSE' ELSE t.type::text END AS type,
           SUM(t.amount) AS amount, COUNT(*)::int AS count, MAX(t.created_at) AS last_at
    FROM public.transactions t
    LEFT JOIN public.accounts receiver ON receiver.id = t.to_account_id
    WHERE t.user_id = ${userId}
      AND t.status::text = 'COMPLETED'
      AND t.created_at >= CAST(${from.toISOString()}::text AS timestamp)
      AND t.created_at < CAST(${until.toISOString()}::text AS timestamp)
    GROUP BY 1, 2, 3, 4`;
}

/** @param {{userId: string, demo: boolean, startDate: string, endDate: string}} query dates are inclusive, YYYY-MM-DD */
async function getUserSpending({ userId, demo, startDate, endDate }) {
  if (!userId) throw new Error("userId is required");
  const from = vnDayStart(startDate);
  const last = vnDayStart(endDate);
  if (!from || !last || last < from || last - from > MAX_RANGE_DAYS * DAY_MS) {
    throw new Error("Invalid date range");
  }
  const rows = await readRows({ userId, demo, from, until: new Date(last.getTime() + DAY_MS) });

  const spending = {};
  const income = {};
  const groups = new Map();
  let lastSpendingDay = null;
  for (const row of rows) {
    const isIncome = row.type === "INCOME";
    if (!isIncome && !SPENDING_TYPES.has(row.type)) continue;
    const amount = Number(row.amount);
    const day = row.last_at ? vnDate(new Date(row.last_at)) : null;
    if (!isIncome && day && (!lastSpendingDay || day > lastSpendingDay)) lastSpendingDay = day;
    const totals = isIncome ? income : spending;
    totals[row.currency] = (totals[row.currency] || 0) + amount;
    const key = [row.month, isIncome, row.category, row.currency].join("|");
    const group = groups.get(key) || {
      month: row.month,
      kind: isIncome ? "income" : "spending",
      category: row.category,
      label_vi: CATEGORY_LABELS_VI[row.category] || row.category,
      currency: row.currency,
      amount: 0,
      transactions: 0
    };
    group.amount += amount;
    group.transactions += Number(row.count);
    groups.set(key, group);
  }
  return {
    mode: demo ? "demo" : "live",
    start_date: startDate,
    end_date: endDate,
    total_spending: spending,
    total_income: income,
    last_spending_day: lastSpendingDay,
    by_month_and_category: [...groups.values()].sort((a, b) => b.month.localeCompare(a.month) || b.amount - a.amount)
  };
}

const vnd = (n) => `${Math.round(n).toLocaleString("vi-VN")} VND`;
const dong = (spending) => spending.total_spending.VND || 0;
const changed = (now, before) => (now === before ? "the same" : `${now < before ? "LESS" : "MORE"} this month by ${vnd(Math.abs(now - before))}`);

/**
 * Totals and differences worked out here, because a model that adds up categories itself gets them wrong ("spending rose"
 * when it fell). This month is compared with the same days of the last one, as Phân tích does.
 * @returns {Promise<string>} lines for the assistant's context
 */
async function spendingTotals({ userId, demo, history, now = new Date(), read = getUserSpending }) {
  const { startDate: start, endDate: today } = recentMonths(0, now);
  const lines = [];
  const months = new Map();
  history.by_month_and_category.filter((r) => r.kind === "spending" && r.currency === "VND")
    .forEach((r) => months.set(r.month, (months.get(r.month) || 0) + r.amount));
  if (months.size) lines.push(`Total spending by month: ${[...months].map(([m, sum]) => `${m} ${vnd(sum)}`).join("; ")}`);

  const last = history.last_spending_day >= start ? history.last_spending_day : null;
  const { startDate: prevStart } = recentMonths(1, now);
  const prevMonthEnd = vnDate(new Date(vnDayStart(start).getTime() - DAY_MS));
  const sameDay = last && `${prevStart.slice(0, 8)}${last.slice(8)}`;
  const [day, before] = await Promise.all([
    read({ userId, demo, startDate: today, endDate: today }),
    last ? read({ userId, demo, startDate: prevStart, endDate: sameDay < prevMonthEnd ? sameDay : prevMonthEnd }) : null
  ]);
  lines.push(`Spending today (${today}): ${vnd(dong(day))}`);
  if (before && dong(before)) {
    const by = (spending, month) => new Map(spending.by_month_and_category
      .filter((r) => r.kind === "spending" && r.currency === "VND" && r.month === month).map((r) => [r.label_vi, r.amount]));
    const current = by(history, today.slice(0, 7));
    const previous = by(before, prevStart.slice(0, 7));
    const total = months.get(today.slice(0, 7)) || 0;
    lines.push(
      `Same days compared, day 1 to ${Number(last.slice(8))}: ${today.slice(0, 7)} ${vnd(total)}, ${prevStart.slice(0, 7)} ${vnd(dong(before))}: ${changed(total, dong(before))}`,
      `Same days by category: ${[...new Set([...current.keys(), ...previous.keys()])]
        .map((c) => `${c} ${vnd(current.get(c) || 0)} against ${vnd(previous.get(c) || 0)}, ${changed(current.get(c) || 0, previous.get(c) || 0)}`).join("; ")}`
    );
  }
  return lines.join("\n");
}

module.exports = { getUserSpending, spendingTotals, recentMonths, vnDate, CATEGORY_LABELS_VI };
