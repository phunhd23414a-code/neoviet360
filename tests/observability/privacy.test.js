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
const PHONE_INTL = "+84 912 345 678";
const PHONE_84 = "84987654321";
// Built at runtime so no secret-looking literal sits in the source.
const TOKEN = ["sk", "9live7Qx2Lm4Np8", "Rt6Vw3Yz5Ab1Cd0Ef2Gh"].join("");
const ACCOUNT_ID = "acc-77aa1b2c";
const ACCOUNT_NUMBER = "1234567890";
const CUID = ["c", "lx9k2m3n4", "p5q6r7s8t9u0v1"].join("");
const LEAKS = [PAN, "4111 1111 1111 1111", PHONE, PHONE_INTL, "912 345 678", PHONE_84, TOKEN, ACCOUNT_ID, ACCOUNT_NUMBER, CUID, "hunter2"];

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

  it("never echoes, logs or exports a client X-Request-Id (token, account id, phone, PAN)", async () => {
    const wellFormed = "550e8400-e29b-41d4-a716-446655440000";
    for (const bad of [TOKEN, ACCOUNT_ID, PHONE, PHONE_84, PAN, `card-${PAN}`, CUID, wellFormed]) {
      lines.length = 0;
      spans.length = 0;
      const res = await request(server, { path: "/api/accounts/a1", headers: { "X-Request-Id": bad } });
      assert.match(res.headers["x-request-id"], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.notEqual(res.headers["x-request-id"], bad);
      await tick();
      assert.equal(spans.length, 1);
      const text = lines.join("\n") + spans.join("\n") + JSON.stringify(res.headers);
      assert.ok(!text.includes(bad), `leaked ${bad}`);
      assert.ok(text.includes(res.headers["x-request-id"]), "the internal id is what gets recorded");
      const access = lines.map((l) => JSON.parse(l)).find((l) => l.type === "access");
      assert.equal(access.request_id, res.headers["x-request-id"]);
      const span = JSON.parse(spans[0]).resourceSpans[0].scopeSpans[0].spans[0];
      const attr = span.attributes.find((x) => x.key === "request.id");
      assert.equal(attr.value.stringValue, res.headers["x-request-id"]);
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
    app.get("/api/crash-ids/:id", () => {
      throw new Error(
        `ledger failed for ${ACCOUNT_ID} / ${ACCOUNT_NUMBER} / ${CUID}, phone ${PHONE_INTL}, ${PHONE_84}, ${PHONE}`
      );
    });
    // Validation errors that interpolate client-supplied body / query values (like the payments
    // service's "Unsupported API key scope: ${s}" and "Invalid status filter: ${status}").
    app.post("/api/validate", (req) => {
      throw new HttpError(400, `Unsupported API key scope: ${req.body.scope}`);
    });
    app.get("/api/filter", (req) => {
      throw new HttpError(400, `Invalid status filter: ${req.query.status}`);
    });
    app.get("/api/decode/:id", (req, res) => res.json({ id: req.params.id }));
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
    assert.deepEqual(JSON.parse(res.raw), { message: "Malformed JSON request body", code: "INVALID_REQUEST_BODY" });
    const errorLines = lines.map((l) => JSON.parse(l)).filter((l) => l.type === "error");
    assert.equal(errorLines.length, 1);
    assert.equal(errorLines[0].msg, "Malformed JSON request body");
    assert.equal(errorLines[0].route, "unmatched", "body parsing fails before routing");
    assert.equal(errorLines[0].error_message, undefined);
    assertClean(lines.join("\n"), "log");
    assertClean(output, "console/stdout/stderr");
  });

  const errorLines = () => lines.map((l) => JSON.parse(l)).filter((l) => l.type === "error");

  it("never logs the message of a 4xx HttpError and redacts it in the response", async () => {
    const res = await request(server, { path: `/api/http-error/${ACCOUNT_ID}` });
    await tick();
    assert.equal(res.status, 400);
    assertClean(res.raw, "response");
    assert.match(JSON.parse(res.raw).message, /^Card \[REDACTED\] rejected for token=\[REDACTED\]$/);
    assertClean(lines.join("\n"), "log");
    const [errorLine] = errorLines();
    assert.equal(errorLine.route, "/api/http-error/:id");
    assert.equal(errorLine.status, 400);
    assert.equal(errorLine.error_message, undefined);
  });

  it("validation errors echoing body values (phone, account id, token) stay out of logs", async () => {
    const http = require("node:http");
    for (const scope of [PHONE, PHONE_INTL, ACCOUNT_ID, ACCOUNT_NUMBER, CUID, TOKEN]) {
      lines.length = 0;
      const payload = JSON.stringify({ scope });
      const res = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: server.address().port,
            path: "/api/validate",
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
      assert.equal(res.status, 400);
      assert.equal(JSON.parse(res.raw).message, "Unsupported API key scope: [REDACTED]", scope);
      assertClean(res.raw, "response");
      assertClean(lines.join("\n"), "log");
      assert.equal(errorLines()[0].error_message, undefined);
    }
  });

  it("validation errors echoing query values stay out of logs", async () => {
    for (const status of [PHONE, encodeURIComponent(PHONE_INTL), ACCOUNT_ID, PHONE_84]) {
      lines.length = 0;
      const res = await request(server, { path: `/api/filter?status=${status}` });
      await tick();
      assert.equal(res.status, 400);
      assertClean(res.raw, "response");
      assertClean(lines.join("\n"), "log");
      const [errorLine] = errorLines();
      assert.equal(errorLine.route, "/api/filter");
      assert.equal(errorLine.error_message, undefined);
    }
  });

  it("an undecodable path parameter gets a fixed 400 and is never echoed or logged", async () => {
    for (const raw of [`${PHONE}%E0%A4%A`, `${ACCOUNT_ID}%`, `%30%39%31%32%33%34%35%36%37%38%ZZ`]) {
      lines.length = 0;
      const res = await request(server, { path: `/api/decode/${raw}` });
      await tick();
      assert.equal(res.status, 400);
      assert.deepEqual(JSON.parse(res.raw), { message: "Malformed URL parameter" });
      const text = lines.join("\n");
      assertClean(text, "log");
      assert.ok(!text.includes("%30%39"), "percent-encoded digits are not logged");
      const [errorLine] = errorLines();
      assert.equal(errorLine.error_name, "URIError");
      assert.equal(errorLine.status, 400);
      assert.equal(errorLine.error_message, undefined);
    }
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
    const [errorLine] = errorLines();
    assert.equal(errorLine.status, 500);
    assert.match(errorLine.error_message, /^upstream failed for \[REDACTED\]/);
  });

  it("5xx messages are logged only after masking phones, account ids and digit runs", async () => {
    const res = await request(server, { path: "/api/crash-ids/x" });
    await tick();
    assert.equal(res.status, 500);
    assertClean(res.raw, "response");
    assertClean(lines.join("\n"), "log");
    const [errorLine] = errorLines();
    assert.equal(
      errorLine.error_message,
      "ledger failed for [REDACTED] / [REDACTED] / [REDACTED], phone [REDACTED], [REDACTED], [REDACTED]"
    );
  });

  it("error name and code are dropped when they carry identifiers", async () => {
    const app = express();
    app.use(requestObservability({ registry: createRegistry(), exporter: null }));
    app.get("/x", () => {
      const err = new Error("boom");
      err.name = PHONE;
      err.code = ACCOUNT_ID;
      throw err;
    });
    app.use(errorHandler);
    const s2 = await listen(app);
    try {
      await request(s2, { path: "/x" });
      await tick();
    } finally {
      await close(s2);
    }
    assertClean(lines.join("\n"), "log");
    const [errorLine] = errorLines();
    assert.equal(errorLine.error_name, "Error");
    assert.equal(errorLine.error_code, undefined);
  });

  it("redactStrict() masks VN phone formats, account ids, cuids, UUIDs and 6+ digit runs", () => {
    const { redactStrict } = require("../../neoviet360-backend/src/observability/redact");
    for (const v of [PHONE, PHONE_INTL, PHONE_84, "+84912345678", "0912.345.678", "0912-345-678", ACCOUNT_ID,
      "acc-main-001", ACCOUNT_NUMBER, CUID, PAN, "4111 1111 1111 1111", "123456", "550e8400-e29b-41d4-a716-446655440000"]) {
      const out = redactStrict(`value ${v} end`);
      assert.equal(out, "value [REDACTED] end", v);
    }
    assert.equal(redactStrict("limit must be an integer between 1 and 100"), "limit must be an integer between 1 and 100");
    assert.equal(redactStrict("code 12345 ok"), "code 12345 ok");
    assert.equal(redactStrict(`token=${TOKEN}`), "token=[REDACTED]");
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

  it("never logs the rejected origin, only a reason code, its length and a fingerprint", async () => {
    const origins = [
      `https://evil.example?token=${TOKEN}&card=${PAN}&x=${"y".repeat(400)}`,
      `https://${PHONE}.evil.example`,
      `https://${PHONE_84}-${ACCOUNT_ID}.evil.example`,
      `https://${ACCOUNT_NUMBER}.${CUID}.evil.example`
    ];
    const fingerprints = [];
    for (const origin of origins) {
      lines = [];
      setLogSink((line) => lines.push(line));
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
      const text = lines.join("\n");
      assert.ok(!text.includes("evil.example"), "origin host is never logged");
      assertClean(text, "log");
      assertClean(output, "console/stdout/stderr");
      const cors = lines.map((l) => JSON.parse(l)).find((l) => l.type === "cors");
      assert.ok(cors, "blocked origin is logged");
      assert.equal(cors.origin, undefined);
      assert.equal(cors.reason, "origin_not_allowed");
      assert.equal(cors.origin_length, origin.length);
      assert.match(cors.origin_fingerprint, /^[0-9a-f]{12}$/);
      fingerprints.push(cors.origin_fingerprint);
    }
    assert.equal(new Set(fingerprints).size, origins.length, "distinct origins get distinct fingerprints");
  });
});
