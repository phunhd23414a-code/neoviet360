const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const { createRegistry, metricsHandler, tokensMatch } = require("../../neoviet360-backend/src/observability/metrics");
const { listen, request, close } = require("./helpers");

describe("metrics registry", () => {
  it("renders RED metrics in Prometheus text format", () => {
    const reg = createRegistry();
    reg.observeRequest({ method: "get", route: "/api/accounts/:id", status: 200, durationMs: 42 });
    reg.observeRequest({ method: "GET", route: "/api/accounts/:id", status: 204, durationMs: 3 });
    reg.observeRequest({ method: "POST", route: "/api/v1/payment-intents", status: 503, durationMs: 1200 });
    reg.observeRequest({ method: "BREW", route: 'we"ird\\route', status: 404, durationMs: 1 });
    const text = reg.render();

    assert.ok(text.endsWith("\n"));
    assert.match(text, /# TYPE http_server_requests_total counter/);
    assert.match(text, /# TYPE http_server_request_duration_seconds histogram/);
    assert.match(text, /# TYPE http_server_errors_total counter/);
    assert.ok(text.includes('http_server_requests_total{method="GET",route="/api/accounts/:id",status_class="2xx"} 2'));
    assert.ok(text.includes('http_server_requests_total{method="POST",route="/api/v1/payment-intents",status_class="5xx"} 1'));
    assert.ok(text.includes('http_server_errors_total{method="POST",route="/api/v1/payment-intents"} 1'));
    assert.ok(!text.includes('http_server_errors_total{method="GET"'), "2xx is not an error");
    // unknown method collapsed, label values escaped
    assert.ok(text.includes('http_server_requests_total{method="OTHER",route="we\\"ird\\\\route",status_class="4xx"} 1'));

    // histogram: cumulative buckets, +Inf == count, sum in seconds
    assert.ok(text.includes('http_server_request_duration_seconds_bucket{method="GET",route="/api/accounts/:id",le="0.005"} 1'));
    assert.ok(text.includes('http_server_request_duration_seconds_bucket{method="GET",route="/api/accounts/:id",le="0.05"} 2'));
    assert.ok(text.includes('http_server_request_duration_seconds_bucket{method="GET",route="/api/accounts/:id",le="+Inf"} 2'));
    assert.ok(text.includes('http_server_request_duration_seconds_count{method="GET",route="/api/accounts/:id"} 2'));
    assert.ok(text.includes('http_server_request_duration_seconds_sum{method="GET",route="/api/accounts/:id"} 0.045'));
    assert.ok(text.includes('http_server_request_duration_seconds_bucket{method="POST",route="/api/v1/payment-intents",le="1"} 0'));
    assert.ok(text.includes('http_server_request_duration_seconds_bucket{method="POST",route="/api/v1/payment-intents",le="2.5"} 1'));

    // every sample line is "name{labels} number"
    for (const line of text.trim().split("\n")) {
      if (line.startsWith("#")) continue;
      assert.match(line, /^[a-z_]+(\{.*\})? -?[0-9.e+]+$/, line);
    }
  });

  it("compares tokens in constant time regardless of length", () => {
    assert.equal(tokensMatch("abc", "abc"), true);
    assert.equal(tokensMatch("abc", "abcd"), false);
    assert.equal(tokensMatch("", "abc"), false);
  });
});

describe("GET /api/metrics auth", () => {
  let server;
  const saved = process.env.METRICS_TOKEN;
  before(async () => {
    const reg = createRegistry();
    reg.observeRequest({ method: "GET", route: "/x", status: 200, durationMs: 1 });
    const app = express();
    app.get("/api/metrics", metricsHandler(reg));
    server = await listen(app);
  });
  after(async () => {
    if (saved === undefined) delete process.env.METRICS_TOKEN;
    else process.env.METRICS_TOKEN = saved;
    await close(server);
  });

  it("fails closed with 503 when METRICS_TOKEN is unset", async () => {
    delete process.env.METRICS_TOKEN;
    const res = await request(server, { path: "/api/metrics", headers: { Authorization: "Bearer anything" } });
    assert.equal(res.status, 503);
    assert.ok(!res.raw.includes("http_server_requests_total"));
    process.env.METRICS_TOKEN = "   ";
    assert.equal((await request(server, { path: "/api/metrics" })).status, 503);
  });

  it("returns 401 for missing or wrong token", async () => {
    process.env.METRICS_TOKEN = "s3cret-metrics-token";
    for (const headers of [{}, { Authorization: "Bearer wrong" }, { Authorization: "Basic s3cret-metrics-token" }]) {
      const res = await request(server, { path: "/api/metrics", headers });
      assert.equal(res.status, 401);
      assert.match(res.headers["www-authenticate"], /^Bearer/);
      assert.ok(!res.raw.includes("http_server_requests_total"));
    }
  });

  it("serves Prometheus text with the right token", async () => {
    process.env.METRICS_TOKEN = "s3cret-metrics-token";
    const res = await request(server, { path: "/api/metrics", headers: { Authorization: "Bearer s3cret-metrics-token" } });
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /^text\/plain; version=0\.0\.4/);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.ok(res.raw.includes('http_server_requests_total{method="GET",route="/x",status_class="2xx"} 1'));
  });
});
