const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { createExporter, buildPayload, parseHeaders, tracesUrl } = require("../../neoviet360-backend/src/observability/otlp");

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const span = {
  traceId: TRACE,
  spanId: "1111111111111111",
  parentSpanId: "00f067aa0ba902b7",
  name: "GET /api/accounts/:id",
  startMs: 1766400000000,
  endMs: 1766400000012.5,
  error: false,
  attributes: { "http.request.method": "GET", "http.response.status_code": 200, "http.route": "/api/accounts/:id" }
};

describe("OTLP exporter config", () => {
  it("is disabled without an endpoint", () => {
    assert.equal(createExporter({ endpoint: "" }), null);
    const saved = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    assert.equal(createExporter(), null);
    if (saved !== undefined) process.env.OTEL_EXPORTER_OTLP_ENDPOINT = saved;
  });

  it("builds the traces URL and parses OTEL headers", () => {
    assert.equal(tracesUrl("https://otlp.example.com/otlp/"), "https://otlp.example.com/otlp/v1/traces");
    assert.equal(tracesUrl("https://otlp.example.com/v1/traces"), "https://otlp.example.com/v1/traces");
    assert.deepEqual(parseHeaders("Authorization=Basic%20dXNlcjprZXk=,x-scope=team a, bad header=1,=x"), {
      Authorization: "Basic dXNlcjprZXk=",
      "x-scope": "team a"
    });
  });
});

describe("OTLP payload", () => {
  it("matches the OTLP/JSON ExportTraceServiceRequest shape", () => {
    const body = buildPayload(span, "svc");
    const rs = body.resourceSpans[0];
    assert.deepEqual(rs.resource.attributes[0], { key: "service.name", value: { stringValue: "svc" } });
    const s = rs.scopeSpans[0].spans[0];
    assert.equal(s.traceId, TRACE);
    assert.equal(s.spanId, "1111111111111111");
    assert.equal(s.parentSpanId, "00f067aa0ba902b7");
    assert.equal(s.kind, 2);
    assert.equal(s.startTimeUnixNano, "1766400000000000000");
    assert.equal(s.endTimeUnixNano, "1766400000012500000");
    assert.deepEqual(s.status, { code: 0 });
    assert.deepEqual(
      s.attributes.find((a) => a.key === "http.response.status_code"),
      { key: "http.response.status_code", value: { intValue: "200" } }
    );
    assert.equal(buildPayload({ ...span, error: true, parentSpanId: undefined }, "svc").resourceSpans[0].scopeSpans[0].spans[0].status.code, 2);
    assert.equal("parentSpanId" in buildPayload({ ...span, parentSpanId: undefined }, "svc").resourceSpans[0].scopeSpans[0].spans[0], false);
  });
});

describe("OTLP export", () => {
  it("counts a 200 answer that rejected the span (partialSuccess) as a failure", async () => {
    let failures = 0;
    let answer;
    const exporter = createExporter({
      endpoint: "https://collector.test",
      fetch: async () => ({ ok: true, status: 200, json: async () => answer }),
      onFailure: () => failures++
    });
    answer = { partialSuccess: { rejectedSpans: "1", errorMessage: "quota" } };
    assert.equal(await exporter.export(span), false);
    assert.equal(failures, 1);
    answer = { partialSuccess: {} };
    assert.equal(await exporter.export(span), true);
    assert.equal(failures, 1);
  });

  it("POSTs JSON with configured headers", async () => {
    const calls = [];
    const exporter = createExporter({
      endpoint: "https://collector.test/otlp",
      headers: "Authorization=Basic%20abc",
      serviceName: "neoviet360-test",
      fetch: async (url, init) => {
        calls.push({ url, init });
        return { ok: true, status: 200 };
      }
    });
    assert.equal(await exporter.export(span), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://collector.test/otlp/v1/traces");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.Authorization, "Basic abc");
    assert.equal(calls[0].init.headers["Content-Type"], "application/json");
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.resourceSpans[0].resource.attributes[0].value.stringValue, "neoviet360-test");
    assert.equal(body.resourceSpans[0].scopeSpans[0].spans[0].traceId, TRACE);
  });

  it("never rejects on network errors, HTTP errors or sync throws", async () => {
    let failures = 0;
    const onFailure = () => failures++;
    const make = (fetchImpl) => createExporter({ endpoint: "https://c.test", fetch: fetchImpl, onFailure, timeoutMs: 200 });
    assert.equal(await make(async () => { throw new Error("ECONNREFUSED"); }).export(span), false);
    assert.equal(await make(async () => ({ ok: false, status: 500 })).export(span), false);
    assert.equal(await make(() => { throw new Error("sync"); }).export(span), false);
    assert.equal(await make(async () => null).export(span), false);
    assert.equal(failures, 4);
  });

  it("gives up after the timeout and aborts the request", async () => {
    let aborted = false;
    const exporter = createExporter({
      endpoint: "https://c.test",
      timeoutMs: 50,
      fetch: (_url, init) =>
        new Promise(() => {
          init.signal.addEventListener("abort", () => (aborted = true));
        })
    });
    // The exporter unrefs its timeout timer on purpose (it must never keep a serverless process alive), and
    // the never-settling fetch holds nothing either, so keep the event loop alive while this test waits.
    const keepAlive = setInterval(() => {}, 1000);
    try {
      const started = Date.now();
      assert.equal(await exporter.export(span), false);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 500, `took ${elapsed}ms`);
      assert.equal(aborted, true);
      await exporter.flush();
    } finally {
      clearInterval(keepAlive);
    }
  });
});
