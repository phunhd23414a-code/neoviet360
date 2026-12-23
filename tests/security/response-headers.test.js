const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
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

// A script the policy does not know does not run, so the whole app would stay blank.
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/\r\n/g, "\n");
const oldPage = /cdn\.tailwindcss\.com/.test(html) && "index.html is still the old page, which loads its styles from CDNs: release this policy only together with the new UI";
test("the page policy allows exactly what index.html loads", { skip: oldPage }, () => {
  const policy = Object.fromEntries(pageHeaders.get("content-security-policy").split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));
  const urls = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"[^>]*>/g)].filter((m) => !/rel="canonical"/.test(m[0])).map((m) => m[1]);
  assert.deepEqual(urls.filter((u) => /^(https?:)?\/\//.test(u)), [], "scripts, styles and fonts come from this site");
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => `'sha256-${crypto.createHash("sha256").update(m[1]).digest("base64")}'`);
  assert.deepEqual(policy["script-src"], ["'self'", ...hashes], "an inline script of index.html changed: update its hash in vercel.json");
  assert.deepEqual(policy["frame-ancestors"], ["'none'"]);
});
