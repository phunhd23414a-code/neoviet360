// Privacy regression tests for telemetry: raw request paths, client X-Request-Id values, error
// messages, malformed JSON bodies and rejected CORS origins must never leak PANs, phone numbers,
// account ids or tokens into logs, exported spans or API responses.

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const { requestObservability } = require("../../neoviet360-backend/src/observability/middleware");
const { createRegistry } = require("../../neoviet360-backend/src/observability/metrics");
const { createExporter } = require("../../neoviet360-backend/src/observability/otlp");
const { setLogSink } = require("../../neoviet360-backend/src/observability/logger");
const { redactUntrusted } = require("../../neoviet360-backend/src/observability/redact");
const { errorHandler } = require("../../neoviet360-backend/src/middleware/errorHandler");
const { HttpError } = require("../../neoviet360-backend/src/utils/httpError");
const { listen, request, close, tick } = require("./helpers");

const PAN = "4111111111111111";
const PHONE = "0912345678";
const TOKEN = "sk9live7Qx2Lm4Np8Rt6Vw3Yz5Ab1Cd0Ef2Gh";
const ACCOUNT_ID = "acc-77aa1b2c";
const LEAKS = [PAN, "4111 1111 1111 1111", PHONE, TOKEN, ACCOUNT_ID, "hunter2"];

function assertClean(text, label) {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `${label} leaked ${leak}: ${text}`);
}

/** Capture console.* and process.stdout/stderr writes while fn runs. */
async function captureOutput(fn) {
  const captured = [];
  const saved = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    out: process.stdout.write,
    err: process.stderr.write
  };
  console.log = console.warn = console.error = (...a) => captured.push(a.map(String).join(" "));
  process.stdout.write = (chunk, ...rest) => {
    captured.push(String(chunk));
    return saved.out.call(process.stdout, chunk, ...rest);
  };
  process.stderr.write = (chunk, ...rest) => {
    captured.push(String(chunk));
    return saved.err.call(process.stderr, chunk, ...rest);
  };
  try {
    await fn();
  } finally {
    console.log = saved.log;
    console.warn = saved.warn;
    console.error = saved.error;
    process.stdout.write = saved.out;
    process.stderr.write = saved.err;
  }
  return captured.join("\n");
}

describe("telemetry never records raw path segments", () => {
  let lines;
  let spans;
  let server;
  let registry;

  before(async () => {
    spans = [];
    registry = createRegistry();
    const exporter = createExporter({
      endpoint: "https://collector.test",
      timeoutMs: 500,
      fetch: async (_url, init) => {
        spans.push(init.body);
        return { ok: true, status: 200 };
      }
    });
    const app = express();
    app.use(requestObservability({ registry, exporter, flushMode: "background" }));
    const accounts = express.Router();
    accounts.get("/:id", (req, res) => res.json({ ok: true }));
    app.use("/api/accounts", accounts);
    app.use((req, res) => res.status(404).json({ ok: false }));
    server = await listen(app);
  });
  after(() => close(server));
  beforeEach(() => {
    lines = [];
    spans.length = 0;
    setLogSink((line) => lines.push(line));
  });
  after(() => setLogSink(null));

  const paths = [
    [`/api/accounts/${ACCOUNT_ID}`, 200, "/api/accounts/:id"],
    [`/api/accounts/${PAN}`, 200, "/api/accounts/:id"],
    [`/api/accounts/${PHONE}`, 200, "/api/accounts/:id"],
    [`/api/accounts/${TOKEN}?password=hunter2`, 200, "/api/accounts/:id"],
    [`/api/cards/${PAN}/reveal`, 404, "unmatched"],
    [`/api/users/${PHONE}/token/${TOKEN}`, 404, "unmatched"],
    [`/no/such/${ACCOUNT_ID}`, 404, "unmatched"]
  ];

  for (const [path, status, route] of paths) {
    it(`${status} ${path.slice(0, 40)}... is logged and exported as ${route}`, async () => {
      const res = await request(server, { path });
      assert.equal(res.status, status);
      await tick();
      const access = lines.map((l) => JSON.parse(l)).filter((l) => l.type === "access");
      assert.equal(access.length, 1);
      assert.equal(access[0].route, route);
      assert.equal(access[0].path, undefined);
      assertClean(lines.join("\n"), "access log");

      assert.equal(spans.length, 1, "one span exported");
      const span = JSON.parse(spans[0]).resourceSpans[0].scopeSpans[0].spans[0];
      const keys = span.attributes.map((a) => a.key);
      assert.ok(keys.includes("http.route"));
      assert.ok(!keys.includes("url.path"), "raw url.path is never exported");
      assert.equal(span.attributes.find((a) => a.key === "http.route").value.stringValue, route);
      assertClean(spans[0], "exported span");

      assertClean(registry.render(), "metrics");
    });
  }

  it("never echoes, logs or exports a leaky X-Request-Id", async () => {
    for (const bad of [PAN, PHONE, TOKEN.replace(/[0-9]/g, "") + "_x", `card-${PAN}`]) {
      lines.length = 0;
      spans.length = 0;
      const res = await request(server, { path: "/api/accounts/a1", headers: { "X-Request-Id": bad } });
      assert.match(res.headers["x-request-id"], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      await tick();
      const text = lines.join("\n") + spans.join("\n");
      assert.ok(!text.includes(bad), `leaked ${bad}`);
      assert.ok(text.includes(res.headers["x-request-id"]), "the sanitized id is what gets recorded");
    }
  });
});

describe("error handler logs and responses are redacted", () => {
  let lines;
  let server;

  before(async () => {
    const app = express();
    app.use(requestObservability({ registry: createRegistry(), exporter: null }));
    app.use(express.json());
    app.post("/api/echo", (req, res) => res.json({ ok: true }));
    app.get("/api/http-error/:id", () => {
      throw new HttpError(400, `Card ${PAN} rejected for token=${TOKEN}`);
    });
    app.get("/api/crash/:id", () => {
      throw new Error(`upstream failed for ${PAN} with key ${TOKEN}`);
    });
    app.use(errorHandler);
    server = await listen(app);
  });
  after(() => close(server));
  beforeEach(() => {
    lines = [];
    setLogSink((line) => lines.push(line));
  });
  after(() => setLogSink(null));

  it("malformed JSON body containing a PAN and a token gets a fixed 400 and a clean log", async () => {
    let res;
    const output = await captureOutput(async () => {
      res = await new Promise((resolve, reject) => {
        const http = require("node:http");
        const payload = `{"card":"${PAN}","token":"${TOKEN}","password":"hunter2",`;
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: server.address().port,
            path: "/api/echo",
            method: "POST",
            headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          },
          (r) => {
            let raw = "";
            r.on("data", (c) => (raw += c));
            r.on("end", () => resolve({ status: r.statusCode, raw }));
          }
        );
        req.on("error", reject);
        req.end(payload);
      });
      await tick();
    });
    assert.equal(res.status, 400);
    assert.deepEqual(JSON.parse(res.raw), { message: "Malformed JSON request body" });
    const errorLines = lines.map((l) => JSON.parse(l)).filter((l) => l.type === "error");
    assert.equal(errorLines.length, 1);
    assert.equal(errorLines[0].msg, "Malformed JSON request body");
    assert.equal(errorLines[0].route, "unmatched", "body parsing fails before routing");
    assert.equal(errorLines[0].error_message, undefined);
    assertClean(lines.join("\n"), "log");
    assertClean(output, "console/stdout/stderr");
  });

  it("masks PANs and long tokens in HttpError responses and logs", async () => {
    const res = await request(server, { path: `/api/http-error/${ACCOUNT_ID}` });
    await tick();
    assert.equal(res.status, 400);
    assertClean(res.raw, "response");
    assert.match(JSON.parse(res.raw).message, /411111\*+1111/);
    assertClean(lines.join("\n"), "log");
    const errorLine = lines.map((l) => JSON.parse(l)).find((l) => l.type === "error");
    assert.equal(errorLine.route, "/api/http-error/:id");
  });

  it("masks PANs and long tokens in 500 responses and logs", async () => {
    const output = await captureOutput(async () => {
      const res = await request(server, { path: `/api/crash/${PHONE}` });
      await tick();
      assert.equal(res.status, 500);
      assertClean(res.raw, "response");
    });
    assertClean(lines.join("\n"), "log");
    assertClean(output, "console/stdout/stderr");
  });

  it("redactUntrusted() masks card-like runs and long tokens and limits length", () => {
    const out = redactUntrusted(`x 4111-1111-1111-1111 y ${TOKEN} z ${"a".repeat(600)}`, 100);
    assert.ok(!out.includes("4111-1111-1111-1111"));
    assert.ok(!out.includes(TOKEN));
    assert.ok(out.length <= 100 + "...[truncated]".length);
    // plain words, short ids and long letter-only runs survive
    assert.equal(redactUntrusted("request failed for order abc-123"), "request failed for order abc-123");
  });
});

describe("app.js: rejected CORS origins", () => {
  let server;
  let lines;
  const savedEnv = {};
  const ENV_KEYS = ["NODE_ENV", "ALLOW_ALL_ORIGINS", "OTEL_EXPORTER_OTLP_ENDPOINT", "JWT_SECRET"];

  before(async () => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT; // never export spans from tests
    delete process.env.ALLOW_ALL_ORIGINS;
    process.env.NODE_ENV = "test";
    process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-observability-privacy";
    server = await listen(require("../../neoviet360-backend/src/app"));
  });
  after(async () => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    setLogSink(null);
    await close(server);
  });

  it("logs a redacted, length-limited origin and never returns it", async () => {
    lines = [];
    setLogSink((line) => lines.push(line));
    const origin = `https://evil.example?token=${TOKEN}&card=${PAN}&x=${"y".repeat(400)}`;
    let res;
    const output = await captureOutput(async () => {
      process.env.NODE_ENV = "production"; // the CORS allow-list is only enforced in production
      try {
        res = await request(server, { path: "/", headers: { Origin: origin } });
      } finally {
        process.env.NODE_ENV = "test";
      }
      await tick();
    });
    assert.notEqual(res.status, 200);
    assert.equal(res.headers["access-control-allow-origin"], undefined);
    assertClean(res.raw, "response");
    assert.ok(!res.raw.includes("evil.example"));
    const cors = lines.map((l) => JSON.parse(l)).find((l) => l.type === "cors");
    assert.ok(cors, "blocked origin is logged");
    assert.ok(cors.origin.includes("evil.example"));
    assert.ok(cors.origin.length <= 200 + "...[truncated]".length);
    assertClean(lines.join("\n"), "log");
    assertClean(output, "console/stdout/stderr");
  });
});
