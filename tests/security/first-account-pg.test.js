// A new customer gets one đồng account with a simulated opening amount: at registration, at a social login, or at the next sign-in.
const { after, before, beforeEach, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-first-account";

const bcrypt = require("bcryptjs");
const { OAuth2Client } = require("google-auth-library");
const prisma = require("../../neoviet360-backend/src/config/prisma");
const { noteDbStatus, resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const { resetAllRateLimiters } = require("../../neoviet360-backend/src/middleware/rateLimit");
const { getUserSpending, recentMonths } = require("../../neoviet360-backend/src/utils/userSpending");
const { openFirstAccount, OPENING_AMOUNT } = require("../../neoviet360-backend/src/payments/firstAccount");
const app = require("../../neoviet360-backend/src/app");
const { migratedDb, usePg } = require("./pgPrisma");

let db;
let server;
let restore;
const savedUser = prisma.user;
const set = (key, value) => Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
const rows = (sql, values) => db.query(sql, values).then((r) => r.rows);
const USER = `SELECT id, email, name, password_hash AS "passwordHash", provider::text, provider_id AS "providerId" FROM users`;
const accounts = (userId) => rows(`SELECT id, name, type::text, currency, balance::float8 AS balance, account_number AS number, is_default AS "isDefault" FROM accounts WHERE user_id = $1`, [userId]);
const history = (userId) => rows(`SELECT to_account_id AS "to", from_account_id AS "from", type::text, status::text, amount::float8 AS amount, currency, description FROM transactions WHERE user_id = $1`, [userId]);
const idOf = async (email) => (await rows("SELECT id FROM users WHERE email = $1", [email]))[0].id;
const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}/api/auth/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const PASSWORD = "matkhau-dai";

async function assertOpened(userId) {
  const [account, ...more] = await accounts(userId);
  assert.equal(more.length, 0);
  assert.match(account.number, /^36\d{10}$/);
  assert.deepEqual({ ...account, id: 0, number: 0 }, { id: 0, name: "Tài khoản thanh toán", type: "CHECKING", currency: "VND", balance: OPENING_AMOUNT, number: 0, isDefault: true });
  assert.deepEqual(await history(userId), [{ to: account.id, from: null, type: "INCOME", status: "COMPLETED", amount: OPENING_AMOUNT, currency: "VND", description: "Số dư trải nghiệm (mô phỏng)" }]);
}

before(async () => {
  db = await migratedDb();
  restore = usePg(prisma, db);
  set("user", {
    findUnique: async ({ where }) => (await rows(`${USER} WHERE ${where.email ? "email" : "id"} = $1`, [where.email || where.id]))[0] || null,
    findFirst: async ({ where }) => (await rows(`${USER} WHERE provider::text = $1 AND provider_id = $2`, [where.provider, where.providerId]))[0] || null,
    update: async ({ where, data }) => (await rows("UPDATE users SET name = $1 WHERE id = $2 RETURNING id, email, name, provider::text", [data.name, where.id]))[0],
    create: async ({ data }) => (await rows(`INSERT INTO users(id,email,name,password_hash,provider,provider_id,updated_at) VALUES ($1,$2,$3,$4,$5::text::"AuthProvider",$6,now()) RETURNING id, email, name, provider::text`,
      [crypto.randomUUID(), data.email, data.name, data.passwordHash || null, data.provider, data.providerId || null]))[0]
  });
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});
beforeEach(async () => {
  resetDbHealthCache();
  resetAllRateLimiters();
  await db.exec("DELETE FROM users; DELETE FROM auth_rate_limits; DELETE FROM outbox_events;");
  await db.query("INSERT INTO users(id,email,name,password_hash,updated_at) VALUES ('old','old@test.vn','Khách cũ',$1,now()), ('admin','admin@test.vn','Admin',$1,now())", [bcrypt.hashSync(PASSWORD, 4)]);
  await db.exec("INSERT INTO accounts(id,user_id,type,name,balance,currency,account_number,updated_at) VALUES ('acc-main-001','admin','SAVINGS','Tiết kiệm',5,'USD','1',now())");
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  set("user", savedUser);
  restore();
  resetDbHealthCache();
  await db.close();
});

describe("the first account", () => {
  it("is there right after registration, with an amount that history explains", async () => {
    const res = await post("register", { email: "moi@test.vn", password: PASSWORD, name: "Khách Mới" });
    assert.equal(res.status, 201);
    const { user } = await res.json();
    await assertOpened(user.id);
    assert.deepEqual(await rows("SELECT * FROM outbox_events"), [], "nothing for the AML service");
    const { startDate, endDate } = recentMonths(0);
    const spending = await getUserSpending({ userId: user.id, demo: false, startDate, endDate });
    assert.deepEqual([spending.total_spending, spending.total_income, spending.last_spending_day], [{}, { VND: OPENING_AMOUNT }, null]);
  });

  it("is opened at sign-in for somebody who registered before, once", async () => {
    assert.equal((await post("login", { email: "old@test.vn", password: "sai-mat-khau" })).status, 401);
    assert.deepEqual(await accounts("old"), []);
    for (let i = 0; i < 2; i += 1) assert.equal((await post("login", { email: "old@test.vn", password: PASSWORD })).status, 200);
    await assertOpened("old");
  });

  it("is opened once by sign-ins at the same time", async () => {
    // Both have looked before either opens: the second look, behind the lock on the user, decides.
    const query = prisma.$queryRaw;
    let waiting = [];
    set("$queryRaw", async (...args) => {
      const found = await query(...args);
      await new Promise((resolve) => { waiting.push(resolve); if (waiting.length === 2) waiting.forEach((go) => go()); });
      return found;
    });
    const opened = await Promise.all([openFirstAccount("old"), openFirstAccount("old")]).finally(() => set("$queryRaw", query));
    assert.equal(opened.filter(Boolean).length, 1);
    await assertOpened("old");
  });

  it("is not for somebody who has an account of any kind", async () => {
    assert.equal((await post("login", { email: "admin@test.vn", password: PASSWORD })).status, 200);
    assert.deepEqual((await accounts("admin")).map((a) => [a.id, a.balance]), [["acc-main-001", 5]]);
    assert.deepEqual(await history("admin"), []);
  });

  it("takes another number when the first is in use", async () => {
    const numbers = ["1", "1", "360000000001"];
    await openFirstAccount("old", { number: () => numbers.shift() });
    assert.equal((await accounts("old"))[0].number, "360000000001");
    await db.exec("DELETE FROM accounts WHERE user_id = 'old'; DELETE FROM transactions");
    await assert.rejects(openFirstAccount("old", { number: () => "1" }), /account number/);
    assert.deepEqual([await accounts("old"), await history("old")], [[], []]);
  });

  it("a failure does not stop the sign-in, and the next one tries again", async () => {
    const run = prisma.$transaction;
    const { error } = console;
    const logged = [];
    console.error = (...args) => logged.push(args.join(" "));
    set("$transaction", async () => { throw new Error("no connection left"); });
    try {
      assert.equal((await post("register", { email: "loi@test.vn", password: PASSWORD })).status, 201);
      assert.equal((await post("login", { email: "loi@test.vn", password: PASSWORD })).status, 200);
    } finally {
      set("$transaction", run);
      console.error = error;
    }
    const id = await idOf("loi@test.vn");
    assert.deepEqual(await accounts(id), []);
    assert.equal(logged.filter((line) => /first account/.test(line)).length, 2);
    assert.equal((await post("login", { email: "loi@test.vn", password: PASSWORD })).status, 200);
    await assertOpened(id);
  });

  it("comes with a Google sign-in too", async () => {
    const env = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };
    Object.assign(process.env, env);
    const original = { getToken: OAuth2Client.prototype.getToken, verify: OAuth2Client.prototype.verifyIdToken };
    OAuth2Client.prototype.getToken = async () => ({ tokens: { id_token: "t" } });
    OAuth2Client.prototype.verifyIdToken = async () => ({ getPayload: () => ({ sub: "g1", email: "g@test.vn", email_verified: true, name: "Gia" }) });
    try {
      const base = `http://127.0.0.1:${server.address().port}/api/auth/google`;
      for (let i = 0; i < 2; i += 1) {
        const start = await fetch(base, { redirect: "manual" });
        const state = new URL(start.headers.get("location")).searchParams.get("state");
        const back = await fetch(`${base}/callback?code=c&state=${state}`, { redirect: "manual", headers: { Cookie: start.headers.get("set-cookie").split(";")[0] } });
        assert.equal(back.status, 302);
      }
      await assertOpened(await idOf("g@test.vn"));
    } finally {
      OAuth2Client.prototype.getToken = original.getToken;
      OAuth2Client.prototype.verifyIdToken = original.verify;
      Object.keys(env).forEach((name) => delete process.env[name]);
    }
  });

  it("a demo session, without the database, opens nothing", async () => {
    noteDbStatus(false);
    const res = await post("register", { email: "demo-moi@test.vn", password: PASSWORD });
    assert.equal((await res.json()).mode, "demo");
    resetDbHealthCache();
    assert.equal((await rows("SELECT count(*)::int AS n FROM accounts"))[0].n, 1);
  });
});
