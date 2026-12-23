// In a demo session the pages read data/*.json and the assistant and API read the backend fixtures: one person, one story.
const { it, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-demo-data";
const prisma = require("../neoviet360-backend/src/config/prisma");
const demo = require("../neoviet360-backend/src/utils/dbHealth");
const { signToken } = require("../neoviet360-backend/src/controllers/auth.controller");
const app = require("../neoviet360-backend/src/app");
const dates = require("../utils/demo-dates");

const user = require("../data/user.json");
const files = {
  accounts: require("../data/accounts.json"),
  transactions: dates.shift(require("../data/transactions.json")), // as the pages read it
  budgets: require("../data/budgets.json").budgets.filter((b) => b.enabled)
};
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

let server;
const realQuery = prisma.$queryRaw;
before(async () => {
  prisma.$queryRaw = async () => { throw new Error("offline"); };
  demo.resetDbHealthCache();
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});
after(async () => {
  prisma.$queryRaw = realQuery;
  demo.resetDbHealthCache();
  await new Promise((resolve) => server.close(resolve));
});
let calls = 0;
async function call(method, route, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${signToken(demo.DEMO_USER, { mock: true })}`, "Idempotency-Key": `demo-story-${calls += 1}` },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}

it("both demo logins are the person of data/user.json", async () => {
  const { body } = await call("GET", "/auth/me");
  assert.deepEqual([body.user.id, body.user.email, body.user.fullName, body.user.phone, body.user.tier], [user.id, user.email, user.fullName, user.phone, user.tier]);
  assert.deepEqual([...new Set(demo.DEMO_USERS.map((u) => `${u.fullName}/${u.tier}`))], [`${user.fullName}/${user.tier}`]);
});

it("accounts and transactions are the same rows in the app and in the API", async () => {
  const accounts = (await call("GET", "/accounts")).body;
  assert.deepEqual(accounts.map((a) => [a.id, a.balance, a.currency]), files.accounts.map((a) => [a.id, a.balance, a.currency]));
  const transactions = (await call("GET", "/transactions?limit=100")).body;
  const key = (id, amount, currency, time, credit) => [id, amount, currency, new Date(time).toISOString(), credit].join("|");
  assert.deepEqual(
    transactions.map((t) => key(t.id, t.amount, t.currency, t.createdAt, t.type === "INCOME")).sort(),
    files.transactions.map((t) => key(t.id, t.amount, t.currency, t.timestamp, t.type === "credit")).sort()
  );
  assert.deepEqual([...new Set(transactions.filter((t) => t.category === "SALARY").map((t) => t.amount))], [35_000_000]);
});

it("budgets are 8/5/3/2 million, 18 million together, and spent comes from this month's transactions", async () => {
  const budgets = (await call("GET", "/budgets")).body;
  assert.deepEqual(budgets.map((b) => [b.category, b.limitAmount]), [["FOOD", 8e6], ["SHOPPING", 5e6], ["TRANSPORT", 3e6], ["BILLS", 2e6]]);
  assert.equal(sum(budgets, "limitAmount"), 18e6);
  assert.deepEqual(budgets.map((b) => b.limitAmount), files.budgets.map((b) => b.limit));
  const month = dates.vnDay().slice(0, 7);
  const spent = (category) => sum(files.transactions.filter((t) => t.category === category && t.type === "debit" && t.currency === "VND" && dates.vnDay(Date.parse(t.timestamp)).startsWith(month)), "amount");
  assert.deepEqual(budgets.map((b) => b.spent), ["food", "shopping", "travel", "bill"].map(spent));
});

it("rewards add up to the points of the profile; savings goals fit in the savings account", async () => {
  assert.equal((await call("GET", "/rewards")).body.totalPoints, user.neoPoints);
  assert.equal(user.neoPoints, 12_450);
  const goals = (await call("GET", "/savings")).body;
  assert.ok(sum(goals, "currentAmount") <= files.accounts.find((a) => a.type === "savings").balance);
});

it("every sample date fits today, and every reference points to a row that exists", async () => {
  const now = new Date().toISOString();
  const age = (date) => (Date.now() - Date.parse(date)) / 86400000;
  const newest = files.transactions.map((t) => t.timestamp).sort().at(-1);
  assert.ok(newest <= now && age(newest) < 2, `the newest sample transaction is from ${newest}`);
  assert.ok(files.transactions.every((t) => t.timestamp <= now));
  const bills = (await call("GET", "/bills")).body;
  const scheduled = (await call("GET", "/payment/scheduled")).body;
  const goals = (await call("GET", "/savings")).body;
  for (const [what, date] of [...bills.filter((b) => b.status === "PENDING").map((b) => [b.name, b.dueDate]), ...scheduled.map((s) => [s.recipient, s.nextRunAt]), ...goals.map((g) => [g.name, g.deadline])]) {
    assert.ok(date > now, `${what}: ${date}`);
  }
  const notifications = (await call("GET", "/notifications")).body;
  assert.ok(notifications.every((n) => n.createdAt <= now));
  const ids = new Set(files.transactions.map((t) => t.id));
  const used = [...(await call("GET", "/rewards")).body.rewards, ...(await call("GET", "/carbon")).body].map((r) => r.transactionId).filter(Boolean);
  assert.ok(used.length && used.every((id) => ids.has(id)));
});

it("a demo session refuses what a live session would refuse", async () => {
  for (const [method, route, body] of [
    ["GET", "/accounts/nope"], ["GET", "/transactions/nope"], ["PUT", "/accounts/nope", { name: "x" }], ["PUT", "/budgets/nope", { limitAmount: 1 }], ["DELETE", "/budgets/nope"],
    ["PUT", "/savings/nope", { name: "x" }], ["PUT", "/cards/nope/freeze", {}], ["PUT", "/bills/nope", { amount: 1 }], ["DELETE", "/bills/nope"], ["PUT", "/notifications/nope/read", {}],
    ["PUT", "/payment/scheduled/nope", { amount: 1 }], ["PATCH", "/payment/scheduled/nope/toggle", {}], ["DELETE", "/payment/scheduled/nope"],
    ["POST", "/payment/split-bill/settle", { splitBillId: "nope" }], ["POST", "/payment/bill/pay", { billId: "nope" }],
    ["POST", "/transfer", { fromAccountId: "nope", toAccountNumber: "1", amount: 1 }], ["POST", "/transfer", { fromAccountId: "ACC-001", toAccountId: "nope", amount: 1 }]
  ]) assert.equal((await call(method, route, body)).status, 404, `${method} ${route}`);

  assert.equal((await call("POST", "/transfer", { fromAccountId: "ACC-001", toAccountNumber: "1", amount: 999_999_999_999 })).status, 400);
  assert.equal((await call("POST", "/transfer", { fromAccountId: "ACC-004", toAccountId: "ACC-001", amount: 1 })).status, 422);
  assert.equal((await call("POST", "/transfer", { fromAccountId: "ACC-001", toAccountId: "ACC-002", amount: 1000 })).status, 201);
  assert.equal((await call("POST", "/budgets", { category: "FOOD", limitAmount: 1, startDate: "2026-06-30", endDate: "2026-06-01" })).status, 400);
  assert.equal((await call("PUT", "/budgets/budget-eating", { endDate: "2026-01-01" })).status, 400);
  const wallet = files.accounts.find((a) => a.type === "wallet").balance;
  const withdraw = (amount) => call("POST", "/payment/ewallet", { action: "WITHDRAW", amount });
  assert.equal((await withdraw(wallet + 1)).status, 400);
  assert.equal((await withdraw(wallet)).status, 201);
  const split = (amount) => call("POST", "/split-bills", { title: "Ăn trưa", totalAmount: 100, members: [{ name: "Lan", amount }] });
  assert.equal((await split(900)).status, 400);
  assert.equal((await split(50)).status, 201);
});

it("the default loan payment includes interest", async () => {
  const pay = async (interestRate) => (await call("POST", "/loans", { amount: 100_000_000, interestRate, termMonths: 24 })).body.monthlyPayment;
  assert.equal(await pay(7.5), 4_499_960);
  assert.equal(await pay(0), Math.ceil(100_000_000 / 24));
});
