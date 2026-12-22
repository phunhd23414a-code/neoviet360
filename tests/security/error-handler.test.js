const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const { errorHandler } = require("../../neoviet360-backend/src/middleware/errorHandler");

function invokeErrorHandler(err, { path = "/api/v1/merchants", method = "POST" } = {}) {
  let statusCode = null;
  let body = null;
  const req = { path, method };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    }
  };
  errorHandler(err, req, res, () => {});
  return { statusCode, body };
}

describe("errorHandler — Prisma Error Classification & Production Sanitization", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  it("classifies Prisma connection error codes P1001, P1002, P1008, P1017 as 503 DB_UNAVAILABLE", () => {
    for (const code of ["P1001", "P1002", "P1008", "P1017"]) {
      const err = new Error("Database connection problem");
      err.code = code;
      const { statusCode, body } = invokeErrorHandler(err);
      assert.equal(statusCode, 503, `Expected 503 for ${code}, got ${statusCode}`);
      assert.equal(body.code, "DB_UNAVAILABLE");
      assert.equal(body.message, "Database service temporarily unavailable");
    }

    // PrismaClientInitializationError uses errorCode
    const initErr = new Error("Initialization failed");
    initErr.errorCode = "P1001";
    const initRes = invokeErrorHandler(initErr);
    assert.equal(initRes.statusCode, 503);
    assert.equal(initRes.body.code, "DB_UNAVAILABLE");
  });

  it("classifies real connection failure messages as 503 DB_UNAVAILABLE even without a P-code", () => {
    const messages = [
      "Can't reach database server at `aws-0-ap-southeast-1.pooler.supabase.com:6543`",
      "connect ECONNREFUSED 127.0.0.1:5432",
      "Connection refused",
      "Server has closed the connection"
    ];

    for (const msg of messages) {
      const { statusCode, body } = invokeErrorHandler(new Error(msg));
      assert.equal(statusCode, 503, `Expected 503 for "${msg}", got ${statusCode}`);
      assert.equal(body.code, "DB_UNAVAILABLE");
    }
  });

  it("maps P2002 -> 409, P2003 -> 409, P2025 -> 404 even when message contains 'prisma.' or 'query failed', with safe generic messages", () => {
    process.env.NODE_ENV = "production";

    const p2002 = new Error(
      "Invalid `prisma.user.create()` invocation:\n\nUnique constraint failed on the fields: (`email`)"
    );
    p2002.code = "P2002";
    const r2002 = invokeErrorHandler(p2002);
    assert.equal(r2002.statusCode, 409);
    assert.equal(r2002.body.code, "P2002");
    assert.ok(!/prisma\.|email|users/i.test(r2002.body.message), "Must not leak internals in production");

    const p2003 = new Error(
      "Invalid `prisma.merchant.create()` invocation:\n\nForeign key constraint failed on the field: `merchants_user_id_fkey` (query failed)"
    );
    p2003.code = "P2003";
    const r2003 = invokeErrorHandler(p2003);
    assert.equal(r2003.statusCode, 409);
    assert.equal(r2003.body.code, "P2003");
    assert.ok(!/prisma\.|merchants_user_id_fkey/i.test(r2003.body.message), "Must not leak FK internals in production");

    const p2025 = new Error(
      "Invalid `prisma.merchant.update()` invocation:\n\nAn operation failed because it depends on one or more records that were required but not found."
    );
    p2025.code = "P2025";
    const r2025 = invokeErrorHandler(p2025);
    assert.equal(r2025.statusCode, 404);
    assert.equal(r2025.body.code, "P2025");
    assert.ok(!/prisma\.|merchant/i.test(r2025.body.message), "Must not leak model names in production");
  });

  it("does not misclassify errors containing 'prisma.' or 'query failed' as 503 DB_UNAVAILABLE and hides internals in production", () => {
    process.env.NODE_ENV = "production";

    const prismaOther = new Error("Invalid `prisma.paymentIntent.create()` invocation: query failed on column amount_vnd");
    prismaOther.code = "P2000";
    const resOther = invokeErrorHandler(prismaOther);
    assert.equal(resOther.statusCode, 400);
    assert.equal(resOther.body.code, "P2000");
    assert.notEqual(resOther.body.code, "DB_UNAVAILABLE");
    assert.ok(!/prisma\.|amount_vnd/i.test(resOther.body.message));

    const genericQueryFailed = new Error("Unexpected prisma.user query failed at line 42");
    const resGeneric = invokeErrorHandler(genericQueryFailed);
    assert.equal(resGeneric.statusCode, 500);
    assert.equal(resGeneric.body.message, "Internal server error");
  });

  it("maps Prisma P2028 interactive-transaction timeout to HTTP 503 with a retry-safe message", () => {
    for (const env of ["production", "test"]) {
      process.env.NODE_ENV = env;
      const p2028 = new Error(
        "Transaction API error: Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 8123 ms passed since the start of the transaction."
      );
      p2028.code = "P2028";

      const res = invokeErrorHandler(p2028, {
        path: "/api/v1/merchants/me/simulate-bank-event",
        method: "POST"
      });
      assert.equal(res.statusCode, 503, `Expected 503 for P2028 in ${env}, got ${res.statusCode}`);
      assert.equal(res.body.code, "P2028");
      assert.match(res.body.message, /retry|timed out|try again/i);
      assert.ok(
        !/prisma\.|5000 ms|8123 ms|expired transaction/i.test(res.body.message),
        "Must not leak internal Prisma transaction timing details"
      );
    }
  });
});

describe("errorHandler — HttpError details are strictly redacted for clients", () => {
  const { HttpError } = require("../../neoviet360-backend/src/utils/httpError");

  it("redacts every string in details recursively and keeps the structure", () => {
    const err = new HttpError(400, "Invalid request payload", [
      { path: "toAccountNumber", code: "custom", message: "Account 0912345678 not found for acc-abc123" },
      { path: "email", code: "invalid", message: "bad value nguyen.van.a@example.com", nested: { list: ["4111 1111 1111 1111", 3, true, null] } }
    ]);
    const { statusCode, body } = invokeErrorHandler(err);
    assert.equal(statusCode, 400);
    assert.ok(Array.isArray(body.details));
    assert.equal(body.details.length, 2);
    assert.equal(body.details[0].path, "toAccountNumber");
    assert.equal(body.details[0].code, "custom");
    const text = JSON.stringify(body.details);
    for (const leaked of ["0912345678", "acc-abc123", "nguyen.van.a@", "4111 1111 1111 1111"]) {
      assert.ok(!text.includes(leaked), `details leaked ${leaked}: ${text}`);
    }
    assert.match(body.details[0].message, /\[REDACTED\]/);
    assert.deepEqual(body.details[1].nested.list.slice(1), [3, true, null]);
  });

  it("replaces values under sensitive keys and drops functions; cycles do not throw", () => {
    const details = { code: "X", password: "hunter2", token: "abc", fn() {} };
    details.self = details;
    const { body } = invokeErrorHandler(new HttpError(422, "nope", details));
    assert.equal(body.details.code, "X");
    assert.equal(body.details.password, "[REDACTED]");
    assert.equal(body.details.token, "[REDACTED]");
    assert.equal("fn" in body.details, false);
    assert.equal(body.details.self, "[Circular]");
  });

  it("keeps machine codes and server-generated prefixed ids the client needs; no details stays absent", () => {
    const id = "cauth_123e4567-e89b-42d3-a456-426614174000";
    const { body } = invokeErrorHandler(new HttpError(503, "outcome unknown", { code: "CARD_AUTH_OUTCOME_UNKNOWN", id }));
    assert.deepEqual(body.details, { code: "CARD_AUTH_OUTCOME_UNKNOWN", id });
    // A bare UUID or client-looking id under `id` is still redacted.
    const other = invokeErrorHandler(new HttpError(404, "x", { id: "123e4567-e89b-42d3-a456-426614174000" }));
    assert.equal(other.body.details.id, "[REDACTED]");
    const none = invokeErrorHandler(new HttpError(400, "plain"));
    assert.equal(JSON.parse(JSON.stringify(none.body)).details, undefined);
  });
});
