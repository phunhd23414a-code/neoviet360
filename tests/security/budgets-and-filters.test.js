// What counts against a budget, which days it covers, and the filters of the transaction list.
const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-budgets";
const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const { budgetWindow, withSpending } = require("../../neoviet360-backend/src/utils/budgetSpending");
const { getTransactions } = require("../../neoviet360-backend/src/controllers/transactions.controller");

const iso = ({ from, before }) => [from.toISOString(), before.toISOString()];

describe("budget window", () => {
  const seeded = (startDate, endDate, period = "MONTHLY") => ({ startDate: new Date(startDate), endDate: new Date(endDate), period });

  it("includes the whole last day, whichever midnight was stored", () => {
    const now = new Date("2026-11-30T16:30:00Z"); // 23:30 on 30 November in Vietnam
    const expected = ["2026-10-31T17:00:00.000Z", "2026-11-30T17:00:00.000Z"];
    assert.deepEqual(iso(budgetWindow(seeded("2026-11-01T00:00:00Z", "2026-11-30T00:00:00Z"), now)), expected);
    assert.deepEqual(iso(budgetWindow(seeded("2026-10-31T17:00:00Z", "2026-11-29T17:00:00Z"), now)), expected);
  });

  it("renews for the current period once the stored dates are over", () => {
    const old = (period) => seeded("2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z", period);
    const now = new Date("2026-12-23T03:00:00Z"); // a Wednesday
    assert.deepEqual(iso(budgetWindow(old("MONTHLY"), now)), ["2026-11-30T17:00:00.000Z", "2026-12-31T17:00:00.000Z"]);
    assert.deepEqual(iso(budgetWindow(old("WEEKLY"), now)), ["2026-12-20T17:00:00.000Z", "2026-12-27T17:00:00.000Z"]);
    assert.deepEqual(iso(budgetWindow(old("QUARTERLY"), now)), ["2026-09-30T17:00:00.000Z", "2026-12-31T17:00:00.000Z"]);
    assert.deepEqual(iso(budgetWindow(old("YEARLY"), now)), ["2025-12-31T17:00:00.000Z", "2026-12-31T17:00:00.000Z"]);
  });
});

it("counts completed VND spending only: no income, foreign currency, failed rows or moves between own accounts", async () => {
  const owners = { mine: "me", mine2: "me", theirs: "you" };
  const row = (over) => ({ userId: "me", category: "FOOD", currency: "VND", status: "COMPLETED", type: "EXPENSE", toAccountId: null, amount: 1, createdAt: new Date("2026-12-31T16:59:00Z"), ...over });
  const rows = [
    row({ amount: 100 }), row({ type: "PAYMENT", amount: 20 }), row({ type: "TRANSFER", toAccountId: "theirs", amount: 3 }),
    row({ type: "INCOME", amount: 1000 }), row({ currency: "USD", amount: 1000 }), row({ status: "FAILED", amount: 1000 }), row({ status: "CANCELLED", amount: 1000 }),
    row({ type: "TRANSFER", toAccountId: "mine2", amount: 1000 }), row({ createdAt: new Date("2026-12-31T17:00:00Z"), amount: 1000 }), row({ userId: "you", amount: 1000 })
  ];
  let queries = 0;
  const client = { transaction: { groupBy: async ({ where }) => {
    queries += 1;
    const typeMatches = (r) => where.OR.some((o) => (o.type.in ? o.type.in.includes(r.type) : o.type === r.type)
      && (o.toAccountId === undefined || r.toAccountId === o.toAccountId)
      && (o.toAccount === undefined || (r.toAccountId && owners[r.toAccountId] !== o.toAccount.is.userId.not)));
    const amount = rows.filter((r) => r.userId === where.userId && r.currency === where.currency && r.status === where.status
      && r.createdAt >= where.createdAt.gte && r.createdAt < where.createdAt.lt && where.category.in.includes(r.category) && typeMatches(r))
      .reduce((sum, r) => sum + r.amount, 0);
    return [{ category: "FOOD", _sum: { amount } }];
  } } };
  const budget = (category) => ({ category, period: "MONTHLY", startDate: new Date("2026-11-01"), endDate: new Date("2026-11-30") });
  const result = await withSpending(client, "me", [budget("FOOD"), budget("SHOPPING")], new Date("2026-12-23T00:00:00Z"));
  assert.deepEqual(result.map((b) => b.spent), [123, 0]);
  assert.equal(result[0].endDate.toISOString(), "2026-12-31T16:59:59.999Z");
  assert.equal(queries, 1, "budgets with the same dates share one query");
});

describe("GET /api/transactions filters", () => {
  const saved = { raw: prisma.$queryRaw, transaction: prisma.transaction };
  const set = (key, value) => Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
  afterEach(() => { set("$queryRaw", saved.raw); set("transaction", saved.transaction); resetDbHealthCache(); });

  const list = async (query) => {
    let args;
    set("$queryRaw", async () => [{ ok: 1 }]);
    set("transaction", { findMany: async (a) => { args = a; return []; } });
    resetDbHealthCache();
    const error = await new Promise((resolve) => getTransactions({ userId: "me", user: {}, query }, { set() {}, json: () => resolve(null) }, resolve));
    return { status: error ? error.statusCode || 500 : 200, args };
  };

  it("answers 400 to values that cannot be used, without asking the database", async () => {
    for (const query of [{ limit: "abc" }, { limit: "-3" }, { limit: "0" }, { limit: "101" }, { limit: "1.5" }, { offset: "-1" }, { startDate: "foo" }, { endDate: "2026-13-40" },
      { category: ["FOOD", "BILLS"] }, { accountId: { a: "1" } }, { startDate: "2026-06-02", endDate: "2026-06-01" }]) {
      const { status, args } = await list(query);
      assert.deepEqual([status, args], [400, undefined], JSON.stringify(query));
    }
  });

  it("keeps the defaults, and a date without a time covers the whole Vietnam day", async () => {
    const { args } = await list({ category: "" });
    assert.deepEqual([args.take, args.skip, args.where], [50, 0, { userId: "me" }]);
    const day = await list({ startDate: "2026-06-30", endDate: "2026-06-30", limit: "100", offset: "20" });
    assert.equal(day.args.where.createdAt.gte.toISOString(), "2026-06-29T17:00:00.000Z");
    assert.equal(day.args.where.createdAt.lte.toISOString(), "2026-06-30T16:59:59.999Z");
    assert.deepEqual([day.args.take, day.args.skip], [100, 20]);
  });
});
