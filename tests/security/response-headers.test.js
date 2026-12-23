const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-response-headers-secret-0123456789";
const app = require("../../neoviet360-backend/src/app");

const root = path.join(__dirname, "../..");
const pageRule = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")).headers[0];
const pageHeaders = new Map(pageRule.headers.map((h) => [h.key.toLowerCase(), h.value]));

test("API answers are not stored, framed or sniffed, and do not name the server", async () => {
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const route of ["/api/accounts", "/api/auth/me", "/api/nothing-here"]) {
      const { headers } = await fetch(base + route);
      assert.equal(headers.get("cache-control"), "private, no-store", route);
      assert.equal(headers.get("x-content-type-options"), "nosniff");
      assert.equal(headers.get("x-frame-options"), "DENY");
      assert.match(headers.get("content-security-policy"), /default-src 'none'/);
      assert.equal(headers.get("x-powered-by"), null);
    }
    // Public sample figures may be cached for a minute.
    assert.equal((await fetch(`${base}/api/analytics/summary`)).headers.get("cache-control"), "public, max-age=60");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("pages get their headers from vercel.json; API paths keep their own", () => {
  const source = new RegExp(`^${pageRule.source}$`);
  ["/", "/index.html", "/utils/auth.js"].forEach((p) => assert.match(p, source));
  assert.doesNotMatch("/api/accounts", source);
  assert.equal(pageHeaders.get("x-content-type-options"), "nosniff");
  assert.equal(pageHeaders.get("x-frame-options"), "DENY");
  assert.ok(pageHeaders.get("referrer-policy"));
});
