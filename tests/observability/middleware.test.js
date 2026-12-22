const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const { requestObservability } = require("../../neoviet360-backend/src/observability/middleware");
const { createRegistry } = require("../../neoviet360-backend/src/observability/metrics");
const { createExporter } = require("../../neoviet360-backend/src/observability/otlp");
const { setLogSink } = require("../../neoviet360-backend/src/observability/logger");
const { outgoingHeaders, parseTraceparent } = require("../../neoviet360-backend/src/observability/context");
const { listen, request, close, tick } = require("./helpers");

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT = "00f067aa0ba902b7";

function buildApp(options) {
  const app = express();
  app.use(requestObservability(options));
  const router = express.Router();
  router.get("/:id", async (req, res) => {
    await new Promise((r) => setTimeout(r, 5));
    res.json({ id: req.params.id, outgoing: outgoingHeaders() });
  });
  router.get("/:id/fail", async (req, res, next) => next(new Error("route failed")));
  app.use("/api/accounts", router);
  app.get("/boom", () => {
    throw new Error("kaboom");
  });
  app.use((req, res) => res.status(404).json({ ok: false }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => res.status(500).json({ ok: false }));
  return app;
}

describe("request observability middleware", () => {
  let lines;
  beforeEach(() => {
    lines = [];
    setLogSink((line) => lines.push(JSON.parse(line)));
  });
  after(() => setLogSink(null));

  describe("trace context, headers and access log", () => {
    let server;
    let registry;
    before(async () => {
      registry = createRegistry();
      server = await listen(buildApp({ registry, exporter: null }));
    });
    after(() => close(server));

    it("continues an incoming traceparent and replaces the client request id", async () => {
      const res = await request(server, {
        path: "/api/accounts/acc-1",
        headers: { traceparent: `00-${TRACE}-${PARENT}-01`, "X-Request-Id": "client-req-7" }
      });
      assert.equal(res.status, 200);
      assert.notEqual(res.headers["x-request-id"], "client-req-7");
      assert.match(res.headers["x-request-id"], /^[0-9a-f-]{36}$/);
      const tp = parseTraceparent(res.headers.traceparent);
      assert.equal(tp.traceId, TRACE);
      assert.notEqual(tp.parentSpanId, PARENT, "response carries the server span id");
      // outgoingHeaders() inside the handler (after an await) carries the same context
      const body = JSON.parse(res.raw);
      assert.equal(body.outgoing.traceparent, res.headers.traceparent);
      assert.equal(body.outgoing["x-request-id"], res.headers["x-request-id"]);
    });

    it("creates a new trace when traceparent is invalid", async () => {
      const res = await request(server, { path: "/api/accounts/acc-1", headers: { traceparent: "00-bad", "X-Request-Id": "bad id!" } });
      const tp = parseTraceparent(res.headers.traceparent);
      assert.ok(tp);
      assert.notEqual(tp.traceId, TRACE);
      assert.match(res.headers["x-request-id"], /^[0-9a-f-]{36}$/);
    });

    it("logs one access line with route template, status and duration, never the query", async () => {
      await request(server, {
        path: "/api/accounts/acc-9?token=supersecret&email=dave@example.com",
        headers: { traceparent: `00-${TRACE}-${PARENT}-01`, Authorization: "Bearer abc.def.ghi" }
      });
      await tick();
      const access = lines.filter((l) => l.type === "access");
      assert.equal(access.length, 1);
      const line = access[0];
      assert.equal(line.level, "info");
      assert.equal(line.method, "GET");
      assert.equal(line.route, "/api/accounts/:id");
      assert.equal(line.path, undefined, "raw request paths are never logged");
      assert.ok(!JSON.stringify(line).includes("acc-9"));
      assert.equal(line.status, 200);
      assert.equal(typeof line.duration_ms, "number");
      assert.ok(line.duration_ms >= 0);
      assert.equal(line.trace_id, TRACE);
      assert.match(line.span_id, /^[0-9a-f]{16}$/);
      assert.equal(line.parent_span_id, PARENT);
      assert.ok(line.request_id);
      const raw = JSON.stringify(line);
      for (const leak of ["supersecret", "dave@example.com", "abc.def.ghi", "token="]) assert.ok(!raw.includes(leak), leak);
    });

    it("keeps the mount path of a sub-router route that ended in an error", async () => {
      await request(server, { path: "/api/accounts/acc-9/fail" });
      await tick();
      const line = lines.find((l) => l.type === "access");
      assert.equal(line.status, 500);
      assert.equal(line.route, "/api/accounts/:id/fail");
    });

    it("logs 4xx as warn and 5xx as error and counts them", async () => {
      await request(server, { path: "/nope" });
      await request(server, { path: "/boom" });
      await tick();
      const access = lines.filter((l) => l.type === "access");
      assert.deepEqual(access.map((l) => [l.level, l.status, l.route]), [
        ["warn", 404, "unmatched"],
        ["error", 500, "/boom"]
      ]);
      const text = registry.render();
      assert.ok(text.includes('http_server_requests_total{method="GET",route="/api/accounts/:id",status_class="2xx"}'));
      assert.ok(text.includes('http_server_requests_total{method="GET",route="unmatched",status_class="4xx"} 1'));
      assert.ok(text.includes('http_server_errors_total{method="GET",route="/boom"} 1'));
    });
  });

  describe("OTLP export", () => {
    it("exports one SERVER span with the right ids and does not wait for the collector", async () => {
      const calls = [];
      let release;
      const exporter = createExporter({
        endpoint: "https://collector.test",
        timeoutMs: 1500,
        fetch: (url, init) => {
          calls.push({ url, body: JSON.parse(init.body) });
          return new Promise((r) => (release = () => r({ ok: true, status: 200 }))); // hangs until released
        }
      });
      const server = await listen(buildApp({ registry: createRegistry(), exporter, flushMode: "background" }));
      try {
        const res = await request(server, { path: "/api/accounts/a1", headers: { traceparent: `00-${TRACE}-${PARENT}-01` } });
        assert.equal(res.status, 200);
        assert.ok(res.elapsedMs < 1000, `response delayed ${res.elapsedMs}ms`);
        await tick();
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, "https://collector.test/v1/traces");
        const s = calls[0].body.resourceSpans[0].scopeSpans[0].spans[0];
        assert.equal(s.traceId, TRACE);
        assert.equal(s.parentSpanId, PARENT);
        assert.equal(s.spanId, parseTraceparent(res.headers.traceparent).parentSpanId);
        assert.equal(s.name, "GET /api/accounts/:id");
        assert.equal(s.kind, 2);
        assert.ok(BigInt(s.endTimeUnixNano) >= BigInt(s.startTimeUnixNano));
        release();
        await exporter.flush();
      } finally {
        await close(server);
      }
    });

    it("block mode waits for the export but never longer than the timeout", async () => {
      let failures = 0;
      const exporter = createExporter({
        endpoint: "https://collector.test",
        timeoutMs: 150,
        fetch: () => new Promise(() => {}), // collector never answers
        onFailure: () => failures++
      });
      const server = await listen(buildApp({ registry: createRegistry(), exporter, flushMode: "block" }));
      try {
        const res = await request(server, { path: "/api/accounts/a2" });
        assert.equal(res.status, 200);
        assert.equal(JSON.parse(res.raw).id, "a2");
        assert.ok(res.elapsedMs >= 140, `should have waited for flush, took ${res.elapsedMs}ms`);
        assert.ok(res.elapsedMs < 1000, `response delayed ${res.elapsedMs}ms`);
        assert.equal(failures, 1);
      } finally {
        await close(server);
      }
    });

    it("skips unsampled traces and survives a broken exporter", async () => {
      let exported = 0;
      const brokenExporter = {
        timeoutMs: 10,
        export: () => {
          exported += 1;
          throw new Error("exporter bug");
        }
      };
      for (const flushMode of ["background", "block"]) {
        const server = await listen(buildApp({ registry: createRegistry(), exporter: brokenExporter, flushMode }));
        try {
          const unsampled = await request(server, { path: "/api/accounts/u", headers: { traceparent: `00-${TRACE}-${PARENT}-00` } });
          assert.equal(unsampled.status, 200);
          assert.ok(unsampled.headers.traceparent.endsWith("-00"));
          const sampled = await request(server, { path: "/api/accounts/s" });
          assert.equal(sampled.status, 200);
          assert.equal(JSON.parse(sampled.raw).id, "s");
        } finally {
          await close(server);
        }
      }
      assert.equal(exported, 2, "one export attempt per sampled request");
    });
  });
});

describe("app.js wiring", () => {
  let server;
  const saved = process.env.METRICS_TOKEN;
  const savedOtlp = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  before(async () => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT; // the real app must not export spans from tests
    process.env.NODE_ENV = "test";
    process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-observability";
    delete process.env.METRICS_TOKEN;
    server = await listen(require("../../neoviet360-backend/src/app"));
  });
  after(async () => {
    if (saved === undefined) delete process.env.METRICS_TOKEN;
    else process.env.METRICS_TOKEN = saved;
    if (savedOtlp !== undefined) process.env.OTEL_EXPORTER_OTLP_ENDPOINT = savedOtlp;
    await close(server);
  });

  it("adds X-Request-Id and traceparent to existing routes without changing them", async () => {
    const res = await request(server, { path: "/", headers: { traceparent: `00-${TRACE}-${PARENT}-01` } });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.raw).service, "neoviet360-backend");
    assert.ok(res.headers["x-request-id"]);
    assert.equal(parseTraceparent(res.headers.traceparent).traceId, TRACE);
  });

  it("exposes /api/metrics fail-closed", async () => {
    assert.equal((await request(server, { path: "/api/metrics" })).status, 503);
    process.env.METRICS_TOKEN = "wiring-test-token";
    assert.equal((await request(server, { path: "/api/metrics", headers: { Authorization: "Bearer nope" } })).status, 401);
    const ok = await request(server, { path: "/api/metrics", headers: { Authorization: "Bearer wiring-test-token" } });
    assert.equal(ok.status, 200);
    assert.ok(ok.raw.includes('route="/"'));
  });
});
