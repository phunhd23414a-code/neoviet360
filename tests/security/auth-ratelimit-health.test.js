const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.AI_LOG_SILENT = "1";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-auth-rl";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const app = require("../../neoviet360-backend/src/app");

function signToken(userId, mock = true) {
  return jwt.sign(
    { typ: "access", sub: userId, email: `${userId}@example.com`, name: userId, ...(mock ? { mock: true } : {}) },
    process.env.JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );
}

function reqJson(server, { method = "GET", path, body = undefined, headers = {} }) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: server.address().port,
        path,
        method,
        headers: {
          Accept: "application/json",
          ...(payload
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
            : {}),
          ...headers
        }
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, json, raw });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("Auth, Rate Limiting & Public Health/Wake Hardening", () => {
  let server;
  let savedQueryRaw;

  before(async () => {
    savedQueryRaw = prisma.$queryRaw;
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
  });

  after(async () => {
    prisma.$queryRaw = savedQueryRaw;
    resetDbHealthCache();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    resetDbHealthCache();
    prisma.$queryRaw = () => Promise.reject(new Error("simulated offline"));
  });

  it("requires authentication on all AI, KB, and chat endpoints", async () => {
    const endpoints = [
      { method: "POST", path: "/api/ai/sql", body: { question: "Top spending categories" } },
      { method: "GET", path: "/api/ai/kb/search?q=thong+tu+50" },
      { method: "POST", path: "/api/ai/triage", body: { question: "Analyze alert" } },
      { method: "POST", path: "/api/ai/stream", body: { question: "Help me budget" } },
      { method: "POST", path: "/api/chat", body: { message: "Hello" } }
    ];

    for (const ep of endpoints) {
      const res = await reqJson(server, ep);
      assert.equal(res.status, 401, `Expected 401 without auth for ${ep.method} ${ep.path}, got ${res.status}`);
    }
  });

  it("allows authenticated user to call /api/ai/kb/search and /api/chat", async () => {
    const token = signToken("user-auth-ok", true);

    const kb = await reqJson(server, {
      method: "GET",
      path: "/api/ai/kb/search?q=sinh+trac+hoc&mode=fts",
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(kb.status, 200);
    assert.equal(kb.json.ok, true);

    const chat = await reqJson(server, {
      method: "POST",
      path: "/api/chat",
      headers: { Authorization: `Bearer ${token}` },
      body: { message: "Số dư của tôi bao nhiêu?" }
    });
    assert.equal(chat.status, 200);
    assert.ok(typeof chat.json.reply === "string");
  });

  it("keeps /api/health and /api/system/wake public, cheap (cached), and non-leaking", async () => {
    let probeCalls = 0;
    prisma.$queryRaw = async () => {
      probeCalls += 1;
      throw new Error("simulated offline");
    };

    const h1 = await reqJson(server, { path: "/api/health?force=true&wake=true" });
    assert.equal(h1.status, 200);
    assert.equal(h1.json.ok, true);
    assert.equal(h1.json.environment, undefined, "Health must not reveal NODE_ENV/environment");
    assert.equal(h1.json.dbLatencyMs, undefined, "Health must not reveal DB latency internals");
    assert.equal(h1.json.wake, undefined, "Health must not reveal internal wake config");

    // Second request with ?force=true must use cache (stay cheap)
    const h2 = await reqJson(server, { path: "/api/health?force=true" });
    assert.equal(h2.status, 200);
    assert.equal(probeCalls, 1, "Public /api/health must not allow ?force=true to bypass cache");

    // POST /api/system/wake stays public, does not leak SUPABASE_* config details, and is rate-limited
    const w1 = await reqJson(server, { method: "POST", path: "/api/system/wake", body: {} });
    assert.equal(w1.status, 200);
    assert.equal(w1.json.ok, true);
    assert.equal(w1.json.wake, undefined, "Wake must not leak SUPABASE_ACCESS_TOKEN configuration status");
    assert.equal(w1.json.dbLatencyMs, undefined, "Wake must not leak DB latency");
    assert.ok(!JSON.stringify(w1.json).includes("SUPABASE_ACCESS_TOKEN"));
  });

  it("rate-limits /api/system/wake per IP", async () => {
    let saw429 = false;
    for (let i = 0; i < 15; i += 1) {
      const res = await reqJson(server, { method: "POST", path: "/api/system/wake", body: {} });
      if (res.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, "Expected /api/system/wake to return 429 after exceeding per-IP rate limit");
  });

  it("rate-limits /api/chat per user independently", async () => {
    const tokenSpammer = signToken("user-spammer", true);
    const tokenInnocent = signToken("user-innocent", true);
    let saw429 = false;

    for (let i = 0; i < 30; i += 1) {
      const res = await reqJson(server, {
        method: "POST",
        path: "/api/chat",
        headers: { Authorization: `Bearer ${tokenSpammer}` },
        body: { message: "hello" }
      });
      if (res.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, "Expected /api/chat to return 429 after per-user rate limit");

    // Different authenticated user should NOT be blocked by spammer's per-user quota
    const innocentRes = await reqJson(server, {
      method: "POST",
      path: "/api/chat",
      headers: { Authorization: `Bearer ${tokenInnocent}` },
      body: { message: "hello" }
    });
    assert.equal(innocentRes.status, 200, "Per-user rate limit must not block a different user");
  });
});
