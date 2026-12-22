// Balances in different currencies must never be added into the VND total the assistant states.
const { it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-chat-currency";
delete process.env.GEMINI_API_KEY;

const axios = require("axios");
const prisma = require("../../neoviet360-backend/src/config/prisma");
const dbHealth = require("../../neoviet360-backend/src/utils/dbHealth");
const { chat } = require("../../neoviet360-backend/src/controllers/external.controller");

const saved = { user: prisma.user, chatHistory: prisma.chatHistory, raw: prisma.$queryRaw, rawUnsafe: prisma.$queryRawUnsafe, post: axios.post };
const set = (key, value) => Object.defineProperty(prisma, key, { value, configurable: true, writable: true });

function withAccounts(accounts) {
  set("$queryRaw", async () => [{ ok: 1 }]);
  set("$queryRawUnsafe", async () => [{ ok: 1 }]);
  set("user", { findUnique: async () => ({ id: "u1", name: "Lan", accounts, budgets: [], savingsGoals: [], transactions: [] }) });
  set("chatHistory", { createMany: async () => ({ count: 2 }) });
  dbHealth.resetDbHealthCache();
}

const ask = (message) => new Promise((resolve, reject) => {
  const res = { set() {}, status() { return this; }, json: resolve };
  chat({ userId: "u1", user: { id: "u1", email: "khach@example.com" }, body: { message }, query: {}, headers: {}, params: {} }, res, reject);
});

afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  axios.post = saved.post;
  set("user", saved.user);
  set("chatHistory", saved.chatHistory);
  set("$queryRaw", saved.raw);
  set("$queryRawUnsafe", saved.rawUnsafe);
  dbHealth.resetDbHealthCache();
});

const mixed = [
  { balance: "45230000", currency: "VND" },
  { balance: "100000000" },
  { balance: "2450.50", currency: "USD" },
  { balance: "1200", currency: "eur" },
  { balance: "0", currency: "JPY" }
];

it("states the VND total and lists foreign currency separately", async () => {
  withAccounts(mixed);
  const body = await ask("số dư của tôi");
  assert.equal(body.context.totalBalance, 145230000);
  assert.match(body.reply, /145\.230\.000 ₫, ngoài ra có 2\.450,5 USD, 1\.200 EUR \(chưa cộng vào tổng\)/);
  assert.doesNotMatch(body.reply, /JPY/);
});

it("says nothing about foreign currency when there is none", async () => {
  withAccounts([{ balance: "5000000", currency: "VND" }]);
  assert.doesNotMatch((await ask("số dư")).reply, /ngoài ra/);
});

it("gives the model the same separated figures", async () => {
  withAccounts(mixed);
  process.env.GEMINI_API_KEY = "test-key";
  let prompt = "";
  axios.post = async (url, payload) => {
    prompt = payload.contents[0].parts[0].text;
    return { data: { candidates: [{ content: { parts: [{ text: "ok" }] } }] } };
  };
  assert.equal((await ask("số dư")).source, "gemini");
  assert.match(prompt, /Total VND Balance: 145[.,]230[.,]000 VND/);
  assert.match(prompt, /2\.450,5 USD, 1\.200 EUR/);
});
