// Outbound calls (AML ingest, merchant webhooks, ISO 8583 simulator) carry the W3C traceparent and the
// internal x-request-id of the request they run in, and work unchanged (no trace headers, no throw) outside one.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createRequestContext, runWithContext, formatTraceparent } = require("../../neoviet360-backend/src/observability/context");
const aml = require("../../neoviet360-backend/src/outbox/aml");
const wh = require("../../neoviet360-backend/src/outbox/webhooks");
const { createIssuerClient } = require("../../neoviet360-backend/src/cards/issuerClient");

const ctx = () => createRequestContext({ traceparent: `00-${"a".repeat(32)}-${"b".repeat(16)}-01` });
const expectTrace = (c, headers) => {
  assert.equal(headers.traceparent, formatTraceparent(c.traceId, c.spanId, c.flags));
  assert.equal(headers.traceparent.split("-")[1], "a".repeat(32)); // same trace as the incoming request
  assert.equal(headers["x-request-id"], c.requestId);
};
const expectNoTrace = (headers) => {
  assert.equal(headers.traceparent, undefined);
  assert.equal(headers["x-request-id"], undefined);
};

// ----------------------------------------------------------------- AML
async function amlHeaders(inContext) {
  let seen;
  const fetchFn = async (_url, init) => { seen = init.headers; return new Response(JSON.stringify({ batch_id: "b", row_count: 1 }), { status: 201 }); };
  const deliver = aml.makeAmlHandler({ apiUrl: "https://aml.example", apiKey: "k", fetchFn });
  const events = [{ id: "e1", idempotency_key: "transfer:t1", payload: { row: { external_id: "nv-tx-t1" } } }];
  const out = inContext ? await runWithContext(inContext, () => deliver(events)) : await deliver(events);
  assert.deepEqual(out.delivered, ["e1"]);
  return seen;
}

test("AML ingest carries traceparent and x-request-id inside a request", async () => {
  const c = ctx();
  const h = await amlHeaders(c);
  expectTrace(c, h);
  assert.equal(h["X-API-Key"], "k");
  assert.ok(h["Idempotency-Key"]);
});

test("AML ingest outside a request sends no trace headers and does not throw", async () => {
  const h = await amlHeaders(null);
  expectNoTrace(h);
  assert.equal(h["Content-Type"], "application/json");
});

// ----------------------------------------------------------------- merchant webhooks
async function webhookHeaders(inContext) {
  let seen;
  const transport = async (_url, req) => { seen = req.headers; return { status: 200 }; };
  const deliver = wh.makeWebhookHandler({
    loadEndpoint: async () => ({ url: "https://shop.example.com/h", secret: "s" }),
    transport, lookup: async () => [{ address: "93.184.216.34" }], now: () => 1_700_000_000_000,
  });
  const events = [{ id: "a", payload: { merchantId: "m1", event: { id: "evt_a", type: "payment_intent.paid" } } }];
  const out = inContext ? await runWithContext(inContext, () => deliver(events)) : await deliver(events);
  assert.deepEqual(out.delivered, ["a"]);
  return seen;
}

test("merchant webhooks carry traceparent and x-request-id inside a request, signature headers intact", async () => {
  const c = ctx();
  const h = await webhookHeaders(c);
  expectTrace(c, h);
  assert.equal(h["X-NeoViet-Event-Id"], "evt_a");
  assert.ok(h["X-NeoViet-Signature"]);
});

test("merchant webhooks outside a request send no trace headers and do not throw", async () => {
  expectNoTrace(await webhookHeaders(null));
});

test("httpsPost puts the trace headers on the wire", async () => {
  const http = require("node:http");
  let got;
  const server = http.createServer((req, res) => { got = req.headers; req.resume(); req.on("end", () => res.end("ok")); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const c = ctx();
    const { outgoingHeaders } = require("../../neoviet360-backend/src/observability/context");
    const resp = await runWithContext(c, () => wh.httpsPost("https://shop.example.com/h", {
      headers: outgoingHeaders({ "Content-Type": "application/json" }), body: "{}",
      lookup: (_h, _o, cb) => cb(null, [{ address: "127.0.0.1", family: 4 }]),
      requestFn: http.request, port: server.address().port,
    }));
    assert.equal(resp.status, 200);
    expectTrace(c, got);
  } finally {
    server.close();
  }
});

// ----------------------------------------------------------------- ISO 8583 simulator
const silent = { info() {}, warn() {}, error() {} };
function issuerWith(fetchImpl) {
  return createIssuerClient({
    config: {
      enabled: true, baseUrl: "http://sim.local", timeoutMs: 500, reversalAttempts: 1, reversalBackoffMs: 0,
      authRetriesOn91: 0, terminalId: "NV000001", merchantId: "NEOVIET360",
    },
    fetchImpl, logger: silent, sleepImpl: async () => {},
  });
}

async function issuerHeaders(inContext) {
  let seen;
  const issuer = issuerWith(async (_url, init) => {
    seen = init.headers;
    return new Response(JSON.stringify({ rrn: "R1", stan: "000001", state: "unknown" }), { status: 200 });
  });
  const call = () => issuer.status({ rrn: "R1", stan: "000001" });
  const out = inContext ? await runWithContext(inContext, call) : await call();
  assert.equal(out.outcome, "RESPONSE");
  return seen;
}

test("ISO simulator calls carry traceparent and x-request-id inside a request", async () => {
  const c = ctx();
  const h = await issuerHeaders(c);
  expectTrace(c, h);
  assert.equal(h.Accept, "application/json");
});

test("ISO simulator calls outside a request send no trace headers and do not throw", async () => {
  expectNoTrace(await issuerHeaders(null));
});
