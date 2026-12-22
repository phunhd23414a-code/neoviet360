// In a demo session the pages read data/*.json and the assistant reads the backend fixtures: both must state the same money.
const { it } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-demo-data";
const { getDemoAccounts, getDemoSavings } = require("../neoviet360-backend/src/utils/dbHealth");

const totals = (accounts) => accounts.reduce((sum, a) => ({ ...sum, [a.currency]: (sum[a.currency] || 0) + a.balance }), {});

it("demo balances are the same in the app and in the backend, per currency", () => {
  assert.deepEqual(totals(getDemoAccounts()), totals(require("../data/accounts.json")));
});

it("demo savings goals hold no more than the savings account", () => {
  const saved = getDemoSavings().reduce((sum, goal) => sum + goal.currentAmount, 0);
  assert.ok(saved <= getDemoAccounts().find((a) => a.type === "SAVINGS").balance);
});
