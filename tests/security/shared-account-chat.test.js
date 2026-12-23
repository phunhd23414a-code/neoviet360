// The login page publishes the seeded accounts, so their chat must never be stored or read back.
const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-shared-chat";
delete process.env.GEMINI_API_KEY;

const prisma = require("../../neoviet360-backend/src/config/prisma");
const dbHealth = require("../../neoviet360-backend/src/utils/dbHealth");
const features = require("../../neoviet360-backend/src/controllers/features.controller");
const external = require("../../neoviet360-backend/src/controllers/external.controller");

const saved = { user: prisma.user, chatHistory: prisma.chatHistory, raw: prisma.$queryRaw, rawUnsafe: prisma.$queryRawUnsafe };
const set = (key, value) => Object.defineProperty(prisma, key, { value, configurable: true, writable: true });

function fakeDatabase() {
  const calls = [];
  const rows = [{ id: "c1", userId: "u1", role: "USER", content: "private to another visitor" }];
  set("$queryRaw", async () => []);
  set("$queryRawUnsafe", async () => [{ ok: 1 }]);
  set("user", { findUnique: async () => ({ id: "u1", accounts: [], budgets: [], savingsGoals: [], transactions: [] }) });
  set("chatHistory", {
    findMany: async () => (calls.push("findMany"), rows),
    create: async ({ data }) => (calls.push("create"), { id: "c2", ...data }),
    createMany: async () => (calls.push("createMany"), { count: 2 })
  });
  dbHealth.resetDbHealthCache();
  return calls;
}

function call(handler, email, body = {}) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, set() {}, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); } };
    handler({ userId: "u1", user: { id: "u1", email }, body, query: {}, headers: {}, params: {} }, res, reject);
  });
}

afterEach(() => {
  set("user", saved.user);
  set("chatHistory", saved.chatHistory);
  set("$queryRaw", saved.raw);
  set("$queryRawUnsafe", saved.rawUnsafe);
  dbHealth.resetDbHealthCache();
});

describe("chat of the public seeded accounts", () => {
  for (const email of ["admin@neoviet360.vn", "Demo@NeoViet360.vn"]) {
    it(`${email}: nothing is stored or returned from the shared user id`, async () => {
      const calls = fakeDatabase();
      const history = await call(features.getChatHistory, email);
      assert.doesNotMatch(JSON.stringify(history.body), /private to another visitor/);
      const added = await call(features.addChatMessage, email, { role: "USER", content: "xin chào" });
      assert.equal(added.status, 201);
      assert.equal(added.body.saved, false);
      const reply = await call(external.chat, email, { message: "xin chào" });
      assert.equal(reply.body.mode, "live");
      assert.ok(reply.body.reply);
      assert.deepEqual(calls, []);
    });
  }

  it("a registered customer keeps their own history", async () => {
    const calls = fakeDatabase();
    assert.equal((await call(features.getChatHistory, "khach@example.com")).body[0].id, "c1");
    await call(features.addChatMessage, "khach@example.com", { role: "USER", content: "xin chào" });
    await call(external.chat, "khach@example.com", { message: "xin chào" });
    assert.deepEqual(calls, ["findMany", "create", "createMany"]);
  });

  it("a question the app asks by itself is not put in the customer's conversation", async () => {
    const calls = fakeDatabase();
    assert.ok((await call(external.chat, "khach@example.com", { message: "Nhận xét chi tiêu", save: false })).body.reply);
    assert.deepEqual(calls, []);
  });
});
