// Second browser check of 24 Dec 2026: figures given to the assistant, and the notices promised in the settings.
const { afterEach, test } = require("node:test");
const assert = require("node:assert/strict");
process.env.NODE_ENV = "test";
const prisma = require("../neoviet360-backend/src/config/prisma");
const { getUserSpending, spendingTotals } = require("../neoviet360-backend/src/utils/userSpending");
const { dueNotices } = require("../neoviet360-backend/src/utils/notices");

const saved = [];
const put = (target, key, value) => { saved.push([target, key, target[key]]); Object.defineProperty(target, key, { value, configurable: true, writable: true }); };
afterEach(() => saved.splice(0).reverse().forEach(([t, k, v]) => Object.defineProperty(t, k, { value: v, configurable: true, writable: true })));

const NOW = new Date("2026-12-24T03:00:00Z");
const PAID = [ // day (UTC noon), category, amount
  ["2026-11-05", "FOOD", 4000000], ["2026-11-20", "SHOPPING", 6000000], ["2026-11-28", "BILLS", 2000000],
  ["2026-12-04", "FOOD", 5000000], ["2026-12-23", "SHOPPING", 4000000], ["2026-12-24", "TRANSPORT", 300000]
];
/** Stands in for the grouped query: the parameters are user, from, until. */
const bank = (strings, _user, from, until) => {
  const groups = {};
  PAID.map(([day, category, amount]) => ({ at: `${day}T02:00:00.000Z`, category, amount })).filter((r) => r.at >= from && r.at < until).forEach((r) => {
    const g = (groups[r.at.slice(0, 7) + r.category] ||= { month: r.at.slice(0, 7), category: r.category, currency: "VND", type: "EXPENSE", amount: 0, count: 0, last_at: null });
    g.amount += r.amount; g.count += 1; g.last_at = new Date(r.at);
  });
  return Promise.resolve(Object.values(groups));
};

test("the assistant gets month totals and differences instead of working them out", async () => {
  put(prisma, "$queryRaw", bank);
  const history = await getUserSpending({ userId: "u", demo: false, startDate: "2026-01-01", endDate: "2026-12-24" });
  const text = await spendingTotals({ userId: "u", demo: false, history, now: NOW });
  assert.match(text, /2026-12 9\.300\.000 VND/);
  assert.match(text, /2026-11 12\.000\.000 VND/);
  assert.match(text, /day 1 to 24: 2026-12 9\.300\.000 VND, 2026-11 10\.000\.000 VND: LESS this month by 700\.000 VND/);
  assert.match(text, /Ăn uống 5\.000\.000 VND against 4\.000\.000 VND, MORE this month by 1\.000\.000 VND/);
  assert.match(text, /Spending today \(2026-12-24\): 300\.000 VND/);
});

test("the last days of a longer month are compared with the whole shorter one", async () => {
  const asked = [];
  const history = { by_month_and_category: [{ month: "2027-03", kind: "spending", currency: "VND", label_vi: "Ăn uống", amount: 5 }], last_spending_day: "2027-03-31" };
  await spendingTotals({ userId: "u", demo: false, history, now: new Date("2027-03-31T05:00:00Z"), read: async (q) => { asked.push([q.startDate, q.endDate]); return { total_spending: {}, by_month_and_category: [] }; } });
  assert.deepEqual(asked, [["2027-03-31", "2027-03-31"], ["2027-02-01", "2027-02-28"]]);
});

test("a limit nearly used up and a bill due soon each make one notice", async () => {
  const month = { startDate: new Date("2026-11-30T17:00:00Z"), endDate: new Date("2026-12-31T16:59:59Z"), period: "MONTHLY" };
  put(prisma.budget, "findMany", async () => [
    { id: "b1", category: "FOOD", limitAmount: "1000000", ...month }, { id: "b2", category: "HEALTH", limitAmount: "1000000", ...month }, { id: "b3", category: "BILLS", limitAmount: "1000000", ...month }
  ]);
  put(prisma.transaction, "groupBy", async () => [{ category: "FOOD", _sum: { amount: "990000" } }, { category: "HEALTH", _sum: { amount: "500000" } }, { category: "BILLS", _sum: { amount: "1200000" } }]);
  let asked;
  put(prisma.bill, "findMany", async ({ where }) => { asked = where; return [
    { id: "p", name: "Tiền điện", amount: "450000", dueDate: new Date("2026-12-25T02:00:00Z") }, { id: "q", name: "Tiền nước", amount: "180000", dueDate: new Date("2026-12-20T02:00:00Z") }
  ]; });
  const made = await dueNotices("u", NOW);
  assert.deepEqual(made.map((n) => n.title), ["Hạn mức gần hết", "Hóa đơn sắp đến hạn", "Hóa đơn đã quá hạn"]); // over the limit has its own notice
  assert.match(made[0].message, /990\.000 ₫ trên hạn mức 1\.000\.000 ₫ của mục Ăn uống/);
  assert.match(made[1].message, /450\.000 ₫, hạn trả 25\/12/);
  assert.equal(asked.dueDate.lt.toISOString(), "2026-12-27T17:00:00.000Z");
  assert.deepEqual((await dueNotices("u", new Date("2026-12-24T09:00:00Z"))).map((n) => n.id), made.map((n) => n.id));
});
