// Attempt limits on the real migration (PGlite), registration input checks, and social login that never takes over an account.
const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-only-sign-in-protection-secret-0123456789";
process.env.PAYMENTS_ENCRYPTION_KEY = process.env.PAYMENTS_ENCRYPTION_KEY || "test-only-sign-in-protection-encryption-key";
const ENV = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CALLBACK_URL", "ZALO_APP_ID", "ZALO_APP_SECRET", "ZALO_CALLBACK_URL", "FRONTEND_AUTH_REDIRECT"];
ENV.forEach((name) => delete process.env[name]);

const bcrypt = require("bcryptjs");
const { OAuth2Client } = require("google-auth-library");
const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const { resetAllRateLimiters } = require("../../neoviet360-backend/src/middleware/rateLimit");
const { clientNetwork } = require("../../neoviet360-backend/src/middleware/authRateLimit");
const app = require("../../neoviet360-backend/src/app");

const set = (key, value) => Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
const saved = ["user", "$queryRaw", "$queryRawUnsafe", "$executeRawUnsafe"].map((key) => [key, prisma[key]]);

describe("sign-in protection", () => {
  let pg;
  let base;
  let server;
  let users;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    pg = new PGlite();
    await pg.exec(fs.readFileSync(path.resolve(__dirname, "../../neoviet360-backend/prisma/migrations/20261223121000_auth_rate_limits/migration.sql"), "utf8"));
    server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}/api/auth`;
  });
  after(async () => {
    saved.forEach(([key, value]) => set(key, value));
    ENV.forEach((name) => delete process.env[name]);
    resetDbHealthCache();
    await new Promise((resolve) => server.close(resolve));
    await pg.close();
  });
  beforeEach(async () => {
    await pg.exec("DELETE FROM auth_rate_limits");
    resetAllRateLimiters();
    resetDbHealthCache();
    users = [{ id: "admin", email: "admin@neoviet360.vn", name: "Admin", provider: "LOCAL", passwordHash: bcrypt.hashSync("password123", 4) }];
    set("$queryRaw", async () => [{ ok: 1, found: true }]); // the database answers, and everybody has an account
    set("$queryRawUnsafe", async (sql, ...params) => (await pg.query(sql, params)).rows);
    set("$executeRawUnsafe", async (sql, ...params) => (await pg.query(sql, params)).affectedRows);
    set("user", {
      findUnique: async ({ where }) => users.find((u) => (where.email ? u.email === where.email : u.id === where.id)) || null,
      findFirst: async ({ where }) => users.find((u) => u.provider === where.provider && u.providerId === where.providerId) || null,
      update: async ({ where, data }) => Object.assign(users.find((u) => u.id === where.id), data),
      create: async ({ data }) => {
        if (users.some((u) => u.email === data.email)) throw Object.assign(new Error("unique"), { code: "P2002" });
        const user = { id: `u${users.length}`, ...data };
        users.push(user);
        return user;
      }
    });
  });

  const post = (route, body, { ip = "203.0.113.7", token } = {}) => fetch(`${base}/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  });
  const login = (password, options) => post("login", { email: "admin@neoviet360.vn", password }, options);

  it("blocks one address after 10 wrong passwords and leaves the shared account open to everybody else", async () => {
    const statuses = await Promise.all(Array.from({ length: 14 }, async () => (await login("wrong")).status));
    assert.equal(statuses.filter((s) => s === 401).length, 10);
    assert.equal(statuses.filter((s) => s === 429).length, 4);
    const blocked = await login("password123");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.match((await blocked.json()).message, /thử lại sau \d+ phút/);
    assert.equal((await login("password123", { ip: "198.51.100.9" })).status, 200);
    const { rows } = await pg.query("SELECT key FROM auth_rate_limits");
    assert.ok(rows.every((r) => /^[0-9a-f]{64}$/.test(r.key)), "no address or email in the table");
  });

  it("the counter is shared: a fresh instance (empty memory) still refuses", async () => {
    for (let i = 0; i < 10; i += 1) await login("wrong");
    resetAllRateLimiters();
    assert.equal((await login("wrong")).status, 429);
  });

  it("a correct password forgives earlier mistakes; the window ends by itself", async () => {
    for (let i = 0; i < 9; i += 1) await login("wrong");
    assert.equal((await login("password123")).status, 200);
    for (let i = 0; i < 10; i += 1) assert.equal((await login("wrong")).status, 401);
    assert.equal((await login("wrong")).status, 429);
    await pg.exec("UPDATE auth_rate_limits SET window_ends_at = now() - interval '1 second'");
    assert.equal((await login("password123")).status, 200);
  });

  it("one address cannot try many emails, nor open accounts without end", async () => {
    const tries = [];
    for (let i = 0; i < 61; i += 1) tries.push((await post("login", { email: `a${i}@example.com`, password: "x" })).status);
    assert.deepEqual([tries.at(-2), tries.at(-1)], [401, 429]);
    let last;
    for (let i = 0; i < 21; i += 1) last = await post("register", { email: "bad", password: "x" });
    assert.equal(last.status, 429);
  });

  it("limits password checks of a signed-in user, and still limits when the shared store fails", async () => {
    const { token } = await (await login("password123")).json();
    set("$queryRawUnsafe", async () => { throw Object.assign(new Error("no table"), { code: "P2010" }); });
    const statuses = [];
    for (let i = 0; i < 11; i += 1) statuses.push((await post("verify-password", { password: "wrong" }, { token })).status);
    assert.deepEqual(statuses, [...Array(10).fill(401), 429]);
  });

  it("counts an IPv6 customer by /64", () => {
    const network = (ip) => clientNetwork({ ip });
    assert.equal(network("2001:db8:1:2:aaaa::1"), network("2001:db8:1:2:bbbb:0:0:9"));
    assert.notEqual(network("2001:db8:1:2::1"), network("2001:db8:1:3::1"));
    assert.equal(network("::ffff:203.0.113.7"), "::ffff:203.0.113.7");
  });

  it("registration refuses malformed input with 400 and creates nothing", async () => {
    for (const body of [
      { email: "x", password: "long enough" }, { email: "a@example.com", password: "1" }, { email: "a@example.com", password: 12345678 },
      { email: { a: 1 }, password: "long enough" }, { email: "a@example.com", password: "é".repeat(40) }, { email: "a@example.com", password: "long enough", name: 5 }, {}
    ]) {
      const res = await post("register", body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal(users.length, 1);
    const ok = await post("register", { email: " Lan@Example.com ", password: "long enough" });
    assert.equal(ok.status, 201);
    assert.deepEqual([users[1].email, users[1].name], ["lan@example.com", "lan"]);
    assert.equal((await post("login", { email: "lan@example.com", password: 12345678 })).status, 400);
  });

  it("a failed insert is an error, not a pretended demo account; an unreachable database still opens the demo", async () => {
    prisma.user.create = async () => { throw Object.assign(new Error("column missing"), { code: "P2022" }); };
    assert.equal((await post("register", { email: "b@example.com", password: "long enough" })).status, 503);
    prisma.user.create = async () => { throw Object.assign(new Error("Can't reach database server"), { code: "P1001" }); };
    const demo = await post("register", { email: "b@example.com", password: "long enough" });
    assert.equal(demo.status, 201);
    assert.equal((await demo.json()).mode, "demo");
  });

  it("Google and Zalo answer 503 until they are configured", async () => {
    for (const route of ["google", "google/callback?code=1&state=1", "zalo", "zalo/callback?code=1&state=1"]) {
      const res = await fetch(`${base}/${route}`, { redirect: "manual" });
      assert.equal(res.status, 503, route);
      assert.equal((await res.json()).code, "OAUTH_NOT_CONFIGURED");
    }
    process.env.GOOGLE_CLIENT_ID = "id";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.VERCEL = "1"; // in production a missing callback address must not become localhost
    try {
      assert.equal((await fetch(`${base}/google`, { redirect: "manual" })).status, 503);
    } finally {
      delete process.env.VERCEL;
    }
  });

  it("Google login never links to an account somebody registered with that email", async () => {
    Object.assign(process.env, { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" });
    const original = { getToken: OAuth2Client.prototype.getToken, verify: OAuth2Client.prototype.verifyIdToken };
    let profile;
    OAuth2Client.prototype.getToken = async () => ({ tokens: { id_token: "t" } });
    OAuth2Client.prototype.verifyIdToken = async () => ({ getPayload: () => profile });
    const signIn = async (payload) => {
      profile = payload;
      const start = await fetch(`${base}/google`, { redirect: "manual" });
      const state = new URL(start.headers.get("location")).searchParams.get("state");
      return fetch(`${base}/google/callback?code=c&state=${state}`, { redirect: "manual", headers: { Cookie: start.headers.get("set-cookie").split(";")[0] } });
    };
    try {
      const before = structuredClone(users);
      assert.equal((await signIn({ sub: "g1", email: "admin@neoviet360.vn", email_verified: true, name: "Mallory" })).status, 409);
      assert.equal((await signIn({ sub: "g2", email: "new@example.com", email_verified: false })).status, 403);
      assert.deepEqual(users, before);
      assert.equal((await signIn({ sub: "g3", email: "new@example.com", email_verified: true, name: "New" })).status, 302);
      assert.equal((await signIn({ sub: "g3", email: "changed@example.com", email_verified: true, name: "Renamed" })).status, 302);
      assert.deepEqual(users.slice(1).map((u) => [u.email, u.name]), [["new@example.com", "Renamed"]]);
    } finally {
      OAuth2Client.prototype.getToken = original.getToken;
      OAuth2Client.prototype.verifyIdToken = original.verify;
    }
  });
});
