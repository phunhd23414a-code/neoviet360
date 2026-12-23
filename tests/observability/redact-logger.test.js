const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const { redactString, redactValue, maskCard } = require("../../neoviet360-backend/src/observability/redact");
const { logger, setLogSink } = require("../../neoviet360-backend/src/observability/logger");
const { createRequestContext, runWithContext } = require("../../neoviet360-backend/src/observability/context");

describe("redaction", () => {
  it("masks card-like numbers to first6 + last4", () => {
    assert.equal(maskCard("4111111111111111"), "411111******1111");
    assert.equal(redactString("card 4111 1111 1111 1111 ok"), "card 411111******1111 ok");
    assert.equal(redactString("pan=5500-0000-0000-0004"), "pan=550000******0004");
    assert.equal(redactString("x 3782822463100050000 y"), "x 378282*********0000 y"); // 19 digits
    assert.equal(redactString("x 4222222222222 y"), "x 422222***2222 y"); // 13 digits
  });

  it("leaves short numbers, UUIDs and hex trace ids alone", () => {
    const keep = [
      "amount 150000 VND",
      "phone 0912345678",
      "id 550e8400-e29b-41d4-a716-446655440000",
      "trace 4bf92f3577b34da6a3ce929d0e0e4736"
    ];
    for (const s of keep) assert.equal(redactString(s), s);
  });

  it("redacts bearer tokens, JWTs and key=value secrets in text", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.abcdefSIG";
    const out = redactString(`Authorization: Bearer ${jwt} token=abc123 api_key: sk_live_x password=hunter2 raw ${jwt}`);
    for (const secret of [jwt, "abc123", "sk_live_x", "hunter2"]) assert.ok(!out.includes(secret), out);
    assert.equal(redactString("sent Bearer abc.def-123"), "sent Bearer [REDACTED]");
    for (const ours of ["Missing bearer token", "Missing bearer token.", "Valid merchant API key (Bearer nv_...) is required"]) {
      assert.equal(redactString(ours), ours);
    }
    assert.equal(redactString("Bearer token123 Bearer token.abc Bearer nv_live_9x"), "Bearer [REDACTED] Bearer [REDACTED] Bearer [REDACTED]");
  });

  it("partially masks emails", () => {
    assert.equal(redactString("user alice.nguyen@example.com logged in"), "user a***@example.com logged in");
  });

  it("drops sensitive keys at any depth and handles cycles", () => {
    const input = {
      headers: { authorization: "Bearer xyz", cookie: "sid=1", "x-api-key": "k", accept: "json" },
      body: { password: "p", newPassword: "p2", cardNumber: "4111111111111111", cvv: "123", note: "hi" },
      accessToken: "t",
      refresh_token: "r",
      webhookSecret: "whsec_1",
      list: [{ pin: "1234", amount: 5 }]
    };
    input.self = input;
    const out = redactValue(input);
    assert.equal(out.headers.authorization, "[REDACTED]");
    assert.equal(out.headers.cookie, "[REDACTED]");
    assert.equal(out.headers["x-api-key"], "[REDACTED]");
    assert.equal(out.headers.accept, "json");
    for (const k of ["password", "newPassword", "cardNumber", "cvv"]) assert.equal(out.body[k], "[REDACTED]");
    assert.equal(out.body.note, "hi");
    assert.equal(out.accessToken, "[REDACTED]");
    assert.equal(out.refresh_token, "[REDACTED]");
    assert.equal(out.webhookSecret, "[REDACTED]");
    assert.equal(out.list[0].pin, "[REDACTED]");
    assert.equal(out.list[0].amount, 5);
    assert.equal(out.self, "[Circular]");
    assert.ok(!JSON.stringify(out).includes("whsec_1"));
  });

  it("serialises errors with redacted messages", () => {
    const out = redactValue({ err: new Error("charge failed for 4111111111111111 bob@example.com") });
    assert.equal(out.err.name, "Error");
    assert.equal(out.err.message, "charge failed for 411111******1111 b***@example.com");
  });

  it("redacts the error name and code too", () => {
    const err = Object.assign(new Error("x"), { name: "Card 4111111111111111", code: "bob@example.com" });
    const out = redactValue({ err });
    assert.equal(out.err.name, "Card 411111******1111");
    assert.equal(out.err.code, "b***@example.com");
    assert.equal(redactValue({ err: Object.assign(new Error("x"), { code: "P2002" }) }).err.code, "P2002");
  });
});

describe("logger", () => {
  afterEach(() => setLogSink(null));

  it("writes one JSON line with correlation ids and redacted fields", () => {
    const lines = [];
    setLogSink((line, level) => lines.push({ line, level }));
    const ctx = createRequestContext({ "x-request-id": "req-00042" });
    runWithContext(ctx, () =>
      logger.info("paid with 4111111111111111", { userEmail: "carol@example.com", token: "secret-tok", amount: 10, request_id: "spoof" })
    );
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].line.includes("\n"));
    const event = JSON.parse(lines[0].line);
    assert.equal(event.level, "info");
    assert.equal(lines[0].level, "info");
    assert.match(event.ts, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(event.msg, "paid with 411111******1111");
    assert.equal(event.request_id, ctx.requestId, "reserved envelope fields cannot be overwritten");
    assert.equal(event.trace_id, ctx.traceId);
    assert.equal(event.span_id, ctx.spanId);
    assert.equal(event.userEmail, "c***@example.com");
    assert.equal(event.token, "[REDACTED]");
    assert.equal(event.amount, 10);
    assert.ok(!lines[0].line.includes("secret-tok"));
  });

  it("never throws on hostile input", () => {
    setLogSink(() => {
      throw new Error("sink down");
    });
    const weird = {};
    Object.defineProperty(weird, "boom", {
      enumerable: true,
      get() {
        throw new Error("getter");
      }
    });
    assert.doesNotThrow(() => logger.error("x", weird));
    assert.doesNotThrow(() => logger.warn(undefined, 10n));
  });
});

describe("redaction of personal-data keys", () => {
  const { isSensitiveKey } = require("../../neoviet360-backend/src/observability/redact");

  it("treats phone, full name, address and date of birth keys as sensitive in any casing", () => {
    for (const k of ["phone", "phoneNumber", "phone_number", "mobilePhone", "fullName", "full_name", "FULLNAME",
      "address", "homeAddress", "billing_address", "dob", "DOB", "dateOfBirth", "date_of_birth", "birthDate"]) {
      assert.equal(isSensitiveKey(k), true, k);
    }
    for (const k of ["name", "merchantName", "status", "doBefore", "amount", "rrn"]) {
      assert.equal(isSensitiveKey(k), false, k);
    }
  });

  it("removes those values from log payloads at any depth", () => {
    const out = redactValue({
      user: { id: "u1", fullName: "Nguyen Van A", phoneNumber: "0912345678", address: "1 Le Loi, Q1", dob: "1990-01-02" },
      list: [{ dateOfBirth: "1990-01-02", phone: "+84912345678" }]
    });
    assert.equal(out.user.id, "u1");
    for (const k of ["fullName", "phoneNumber", "address", "dob"]) assert.equal(out.user[k], "[REDACTED]");
    assert.deepEqual(out.list[0], { dateOfBirth: "[REDACTED]", phone: "[REDACTED]" });
    const text = JSON.stringify(out);
    for (const leaked of ["Nguyen Van A", "0912345678", "Le Loi", "1990-01-02"]) assert.ok(!text.includes(leaked), leaked);
  });
});
