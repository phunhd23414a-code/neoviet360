const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  parseTraceparent,
  formatTraceparent,
  createRequestContext,
  runWithContext,
  outgoingHeaders,
  currentTraceparent,
  isSampled
} = require("../../neoviet360-backend/src/observability/context");

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const SPAN = "00f067aa0ba902b7";
const VALID = `00-${TRACE}-${SPAN}-01`;

describe("traceparent parsing", () => {
  it("parses a valid version-00 header", () => {
    assert.deepEqual(parseTraceparent(VALID), { version: "00", traceId: TRACE, parentSpanId: SPAN, flags: "01" });
  });

  it("rejects malformed or forbidden values", () => {
    const bad = [
      undefined,
      "",
      "garbage",
      `00-${TRACE.toUpperCase()}-${SPAN}-01`, // uppercase hex
      `ff-${TRACE}-${SPAN}-01`, // forbidden version
      `00-${"0".repeat(32)}-${SPAN}-01`, // zero trace id
      `00-${TRACE}-${"0".repeat(16)}-01`, // zero span id
      `00-${TRACE}-${SPAN}-1`, // short flags
      `00-${TRACE.slice(1)}-${SPAN}-01`,
      `${VALID}-extra`, // version 00 must be exactly 55 chars
      `00-${TRACE}-${SPAN}-0g`
    ];
    for (const value of bad) assert.equal(parseTraceparent(value), null, `should reject ${value}`);
  });

  it("accepts a future version with extra fields", () => {
    const parsed = parseTraceparent(`01-${TRACE}-${SPAN}-01-future`);
    assert.equal(parsed.traceId, TRACE);
  });

  it("formats with default sampled flag", () => {
    assert.equal(formatTraceparent(TRACE, SPAN), VALID);
  });
});

describe("request context", () => {
  it("continues an incoming trace with a new span id", () => {
    const ctx = createRequestContext({ traceparent: VALID });
    assert.equal(ctx.traceId, TRACE);
    assert.equal(ctx.parentSpanId, SPAN);
    assert.notEqual(ctx.spanId, SPAN);
    assert.match(ctx.spanId, /^[0-9a-f]{16}$/);
    assert.equal(ctx.flags, "01");
    assert.equal(ctx.remoteParent, true);
  });

  it("starts a new trace when traceparent is absent or invalid", () => {
    for (const headers of [{}, { traceparent: "nope" }]) {
      const ctx = createRequestContext(headers);
      assert.match(ctx.traceId, /^[0-9a-f]{32}$/);
      assert.match(ctx.spanId, /^[0-9a-f]{16}$/);
      assert.equal(ctx.parentSpanId, undefined);
      assert.equal(ctx.flags, "01");
      assert.equal(ctx.remoteParent, false);
    }
  });

  it("never uses the client X-Request-Id, even a well-formed one", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    for (const client of ["abc-123-XyZ", uuid, "has space", "", undefined, ["a-b-c-d-e-f"]]) {
      const id = createRequestContext({ "x-request-id": client }).requestId;
      assert.notEqual(id, client);
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    const a1 = createRequestContext({ "x-request-id": uuid }).requestId;
    const a2 = createRequestContext({ "x-request-id": uuid }).requestId;
    assert.notEqual(a1, a2, "a fresh id per request");
  });

  it("rejects request ids that could carry card numbers, phone numbers or tokens", () => {
    const leaky = [
      "4111111111111111", // PAN
      "4111-1111-1111-1111", // PAN with dashes
      "card-4111111111111111",
      "0912345678", // VN phone
      "84912345678",
      "phone-0912-345-678",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.sig", // JWT (dots)
      "Bearer abcdefghijklmnop",
      ["sk", "live", "x".repeat(24)].join("_"), // underscore
      "t".repeat(65),
      "acc-77aa1b2c", // account id
      "acc-main-001",
      "+84912345678"
    ];
    for (const bad of leaky) {
      const id = createRequestContext({ "x-request-id": bad }).requestId;
      assert.notEqual(id, bad, bad);
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, bad);
    }
  });

  it("respects the sampled flag", () => {
    assert.equal(isSampled(createRequestContext({ traceparent: `00-${TRACE}-${SPAN}-00` })), false);
    assert.equal(isSampled(createRequestContext({ traceparent: VALID })), true);
  });
});

describe("outgoingHeaders()", () => {
  it("returns {} (plus extras) outside a request", () => {
    assert.deepEqual(outgoingHeaders(), {});
    assert.deepEqual(outgoingHeaders({ a: "1" }), { a: "1" });
    assert.equal(currentTraceparent(), undefined);
  });

  it("propagates the current trace across async boundaries", async () => {
    const ctx = createRequestContext({ traceparent: VALID, "x-request-id": "req-00001" });
    assert.notEqual(ctx.requestId, "req-00001");
    const headers = await runWithContext(ctx, async () => {
      await new Promise((r) => setTimeout(r, 5));
      await Promise.resolve();
      return outgoingHeaders({ "Content-Type": "application/json" });
    });
    assert.equal(headers.traceparent, `00-${TRACE}-${ctx.spanId}-01`);
    assert.equal(headers["x-request-id"], ctx.requestId);
    assert.equal(headers["Content-Type"], "application/json");
    assert.ok(parseTraceparent(headers.traceparent));
  });
});
