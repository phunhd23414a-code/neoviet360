const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-tx-timeout-32chars";
process.env.PAYMENTS_ENCRYPTION_KEY = "test-payments-encryption-key-32-chars-min";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { getPrismaTransactionOptions } = require("../../neoviet360-backend/src/utils/prismaTx");
const { postLedgerEntry } = require("../../neoviet360-backend/src/payments/ledger");
const { resetDbHealthCache, DEMO_USER } = require("../../neoviet360-backend/src/utils/dbHealth");
const { _resetIdempotencyCache } = require("../../neoviet360-backend/src/utils/idempotency");
const paymentsService = require("../../neoviet360-backend/src/payments/payments.service");
const app = require("../../neoviet360-backend/src/app");
const { createFakePaymentsPrisma } = require("./fakePrisma");

function sendReq(server, { method = "GET", path, headers = {}, body = undefined }) {
  return new Promise((resolve, reject) => {
    const payloadBuf = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : null;
    const reqHeaders = { ...headers };
    if (payloadBuf !== null) {
      if (!reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = payloadBuf.length;
    }

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: server.address().port,
        path,
        method,
        headers: reqHeaders
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, json, raw });
        });
      }
    );
    req.on("error", reject);
    if (payloadBuf !== null) req.write(payloadBuf);
    req.end();
  });
}

describe("Interactive Transaction Round Trips, Config Options & P2028 Handling", () => {
  let server;
  let fakeDb;
  let restorePrisma;
  const savedEnv = {};

  before(async () => {
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
  });

  after(async () => {
    if (restorePrisma) restorePrisma();
    delete process.env.PAYMENTS_SIMULATOR;
    resetDbHealthCache();
    paymentsService._resetDemoMerchantUserCache();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    savedEnv.NODE_ENV = process.env.NODE_ENV;
    savedEnv.PRISMA_TX_TIMEOUT_MS = process.env.PRISMA_TX_TIMEOUT_MS;
    savedEnv.PRISMA_TX_MAX_WAIT_MS = process.env.PRISMA_TX_MAX_WAIT_MS;
    delete process.env.PRISMA_TX_TIMEOUT_MS;
    delete process.env.PRISMA_TX_MAX_WAIT_MS;

    if (restorePrisma) restorePrisma();
    process.env.PAYMENTS_SIMULATOR = "1";
    resetDbHealthCache();
    _resetIdempotencyCache();
    paymentsService._resetDemoMerchantUserCache();
    fakeDb = createFakePaymentsPrisma({ enforceUserFk: true });
    restorePrisma = fakeDb.installOn(prisma);
  });

  afterEach(() => {
    process.env.NODE_ENV = savedEnv.NODE_ENV;
    if (savedEnv.PRISMA_TX_TIMEOUT_MS === undefined) delete process.env.PRISMA_TX_TIMEOUT_MS;
    else process.env.PRISMA_TX_TIMEOUT_MS = savedEnv.PRISMA_TX_TIMEOUT_MS;
    if (savedEnv.PRISMA_TX_MAX_WAIT_MS === undefined) delete process.env.PRISMA_TX_MAX_WAIT_MS;
    else process.env.PRISMA_TX_MAX_WAIT_MS = savedEnv.PRISMA_TX_MAX_WAIT_MS;
  });

  async function loginAsDemo() {
    const res = await sendReq(server, {
      method: "POST",
      path: "/api/auth/login",
      body: { email: DEMO_USER.email, password: "demo123" }
    });
    assert.equal(res.status, 200);
    return res.json.token;
  }

  it("executes at most 5 DB queries inside $transaction on simulate-bank-event (exact & overpaid, including cold start)", async (t) => {
    const demoToken = await loginAsDemo();

    // Provision demo merchant and create two intents (one exact, one overpaid with 3 ledger lines)
    const intentExact = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/payment-intents",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 150000, description: "Exact payment" }
    });
    assert.equal(intentExact.status, 201);

    const intentOver = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/payment-intents",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 100000, description: "Overpaid payment" }
    });
    assert.equal(intentOver.status, 201);

    // 1. Warm simulate-bank-event (exact match -> 2 ledger lines)
    const inTxOpsExact = [];
    let txCountExact = 0;
    const origTx = prisma.$transaction;
    prisma.$transaction = function wrappedTx(fn, opts) {
      txCountExact += 1;
      return origTx.call(this, fn, opts);
    };
    fakeDb.setOnBeforeOp((info) => {
      if (info.inTx) inTxOpsExact.push(`${info.model}.${info.op}`);
    });

    const simExact = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/simulate-bank-event",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: {
        amountVnd: 150000,
        content: `DEMO ${intentExact.json.referenceCode}`
      }
    });
    assert.equal(simExact.status, 200, `Expected 200, got ${simExact.status}: ${simExact.raw}`);
    assert.equal(simExact.json.intentStatus, "PAID");
    assert.equal(txCountExact, 1, "Warm simulate-bank-event should open exactly 1 transaction");
    assert.ok(
      // The AML outbox insert (one statement) is part of the posting by design; everything else stays <= 5.
      inTxOpsExact.filter((op) => String(op).includes("$queryRawUnsafe")).length === 1 &&
        inTxOpsExact.filter((op) => !String(op).includes("$queryRawUnsafe")).length <= 5,
      `Expected 1 outbox insert + <= 5 other queries inside $transaction for exact simulate-bank-event, got ${inTxOpsExact.length}: [${inTxOpsExact.join(", ")}]`
    );
    assert.ok(inTxOpsExact.includes("ledgerEntry.create"));
    assert.ok(inTxOpsExact.includes("ledgerLine.createMany"));
    t.diagnostic(`Exact payment transaction: ${inTxOpsExact.length} queries (${inTxOpsExact.join(", ")})`);

    // 2. Cold-start simulate-bank-event (demo cache cleared, overpaid -> 3 ledger lines in single createMany)
    paymentsService._resetDemoMerchantUserCache();
    const inTxOpsColdOver = [];
    let txCountColdOver = 0;
    prisma.$transaction = function wrappedTxCold(fn, opts) {
      txCountColdOver += 1;
      return origTx.call(this, fn, opts);
    };
    fakeDb.setOnBeforeOp((info) => {
      if (info.inTx) inTxOpsColdOver.push(`${info.model}.${info.op}`);
    });

    const simOver = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/simulate-bank-event",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: {
        amountVnd: 125000,
        content: `DEMO ${intentOver.json.referenceCode}`
      }
    });
    prisma.$transaction = origTx;
    fakeDb.setOnBeforeOp(null);

    assert.equal(simOver.status, 200, `Expected 200, got ${simOver.status}: ${simOver.raw}`);
    assert.equal(simOver.json.intentStatus, "OVERPAID");
    assert.equal(
      txCountColdOver,
      1,
      "Cold-start simulate-bank-event for existing demo merchant should only open 1 transaction"
    );
    assert.ok(
      // The AML outbox insert (one statement) is part of the posting by design; everything else stays <= 5.
      inTxOpsColdOver.filter((op) => String(op).includes("$queryRawUnsafe")).length === 1 &&
        inTxOpsColdOver.filter((op) => !String(op).includes("$queryRawUnsafe")).length <= 5,
      `Expected 1 outbox insert + <= 5 other queries inside $transaction for cold-start overpaid simulate-bank-event, got ${inTxOpsColdOver.length}: [${inTxOpsColdOver.join(", ")}]`
    );
    assert.ok(inTxOpsColdOver.includes("ledgerEntry.create"));
    assert.ok(inTxOpsColdOver.includes("ledgerLine.createMany"));
    t.diagnostic(`Cold overpayment transaction: ${inTxOpsColdOver.length} queries (${inTxOpsColdOver.join(", ")})`);

    // Verify ledger accounting invariants & reconciliation still hold
    const reconRes = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me/reconciliation",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(reconRes.status, 200);
    assert.equal(reconRes.json.checks.ledgerBalanced, true);
    assert.equal(reconRes.json.ledger.cumulative.accounts.BANK_INFLOW.displayBalanceVnd, 275000);
    assert.equal(reconRes.json.ledger.cumulative.accounts.SALES_REVENUE.displayBalanceVnd, 250000);
    assert.equal(reconRes.json.ledger.cumulative.accounts.OVERPAYMENT_LIABILITY.displayBalanceVnd, 25000);
  });

  it("rolls back a failed ledger batch and safely retries the same bank event", async () => {
    fakeDb.seedUser({ id: "u-batch-retry", email: "batch@test.local", name: "Owner", provider: "LOCAL" });
    const { merchant } = await paymentsService.upsertMerchantForUser("u-batch-retry", {
      name: "Batch Retry Shop",
      bankBin: "970436",
      accountNumber: "1111222233",
      accountName: "OWNER"
    });
    const intent = await paymentsService.createPaymentIntent({ merchant, body: { amountVnd: 50000 } });
    const payload = {
      id: "batch-retry-event",
      transferType: "in",
      transferAmount: 50000,
      accountNumber: merchant.accountNumber,
      bankBin: merchant.bankBin,
      content: intent.body.referenceCode
    };
    const request = { merchantId: merchant.id, rawBody: Buffer.from(JSON.stringify(payload)), headers: {}, payload, skipAuth: true };
    fakeDb.setOnBeforeOp(({ model, op, inTx }) => {
      if (model === "ledgerLine" && op === "createMany") {
        assert.equal(inTx, true);
        throw Object.assign(new Error("Transaction expired during ledger batch"), { code: "P2028" });
      }
    });
    await assert.rejects(paymentsService.processSepayWebhook(request), { code: "P2028" });
    const state = fakeDb.getState();
    assert.equal(state.bankEvents.size, 0);
    assert.equal(state.ledgerEntries.size, 0);
    assert.equal(state.ledgerLines.size, 0);
    assert.equal(state.paymentIntents.get(intent.body.id).receivedAmountVnd, 0n);
    assert.equal(state.paymentIntents.get(intent.body.id).status, "CREATED");

    fakeDb.setOnBeforeOp(null);
    const retry = await paymentsService.processSepayWebhook(request);
    const replay = await paymentsService.processSepayWebhook(request);
    assert.equal(retry.intentStatus, "PAID");
    assert.equal(replay.duplicate, true);
    assert.equal(replay.bankEventId, retry.bankEventId);
    assert.equal(state.bankEvents.size, 1);
    assert.equal(state.ledgerEntries.size, 1);
    assert.equal(state.ledgerLines.size, 2);
    assert.equal(state.paymentIntents.get(intent.body.id).receivedAmountVnd, 50000n);
  });

  it("handles idempotent duplicate webhook replay outside $transaction (0 transactions opened)", async () => {
    const demoToken = await loginAsDemo();
    const merchantRes = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    const merchant = merchantRes.json.merchant;

    const intent = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/payment-intents",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 50000 }
    });

    const payload = {
      id: "replay-tx-001",
      transferType: "in",
      transferAmount: 50000,
      accountNumber: merchant.accountNumber,
      bankBin: merchant.bankBin,
      content: intent.json.referenceCode
    };

    const first = await paymentsService.processSepayWebhook({
      merchantId: merchant.id,
      rawBody: Buffer.from(JSON.stringify(payload)),
      headers: {},
      payload,
      skipAuth: true
    });
    assert.equal(first.duplicate, false);
    assert.equal(first.intentStatus, "PAID");

    let txCount = 0;
    const origTx = prisma.$transaction;
    prisma.$transaction = function wrappedTx(fn, opts) {
      txCount += 1;
      return origTx.call(this, fn, opts);
    };
    const replay = await paymentsService.processSepayWebhook({
      merchantId: merchant.id,
      rawBody: Buffer.from(JSON.stringify(payload)),
      headers: {},
      payload,
      skipAuth: true
    });
    prisma.$transaction = origTx;

    assert.equal(replay.duplicate, true);
    assert.equal(replay.bankEventId, first.bankEventId);
    assert.equal(txCount, 0, "Committed duplicate replay should return before opening a DB transaction");
  });

  it("passes explicit config-driven timeout & maxWait options on money-moving $transaction calls", async () => {
    const capturedOptions = [];
    const origTx = prisma.$transaction;
    prisma.$transaction = function wrappedTx(fn, opts) {
      capturedOptions.push(opts);
      return origTx.call(this, fn, opts);
    };

    const demoToken = await loginAsDemo();
    // 1. Default options (15000ms timeout, 10000ms maxWait)
    const intent1 = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/payment-intents",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 100000 }
    });
    assert.equal(intent1.status, 201);

    const intent2 = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/payment-intents",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 50000 }
    });
    assert.equal(intent2.status, 201);

    const cancelRes = await sendReq(server, {
      method: "POST",
      path: `/api/v1/merchants/me/payment-intents/${intent2.json.id}/cancel`,
      headers: { Authorization: `Bearer ${demoToken}` },
      body: {}
    });
    assert.equal(cancelRes.status, 200);

    const simUnmatched = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/simulate-bank-event",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 100000, content: "NO REF" }
    });
    assert.equal(simUnmatched.status, 200);

    const matchRes = await sendReq(server, {
      method: "POST",
      path: `/api/v1/merchants/me/unmatched/${simUnmatched.json.bankEventId}/match`,
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { paymentIntentId: intent1.json.id, reason: "Verified by cashier" }
    });
    assert.equal(matchRes.status, 200);

    assert.ok(capturedOptions.length >= 4, "Expected at least 4 money-moving transactions");
    for (const opts of capturedOptions) {
      assert.deepEqual(opts, { timeout: 15000, maxWait: 10000 });
    }

    // 2. Env overrides: PRISMA_TX_TIMEOUT_MS and PRISMA_TX_MAX_WAIT_MS
    process.env.PRISMA_TX_TIMEOUT_MS = "22000";
    process.env.PRISMA_TX_MAX_WAIT_MS = "8000";
    capturedOptions.length = 0;

    const intent3 = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/payment-intents",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 75000 }
    });
    assert.equal(intent3.status, 201);

    const simMatched = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/simulate-bank-event",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 75000, content: intent3.json.referenceCode }
    });
    assert.equal(simMatched.status, 200);

    prisma.$transaction = origTx;

    assert.equal(capturedOptions.length, 2);
    for (const opts of capturedOptions) {
      assert.deepEqual(opts, { timeout: 22000, maxWait: 8000 });
    }

    // 3. Invalid env values safely fall back to defaults (15000 / 10000)
    for (const bad of ["abc", "0", "-500", "12.5", ""]) {
      process.env.PRISMA_TX_TIMEOUT_MS = bad;
      process.env.PRISMA_TX_MAX_WAIT_MS = bad;
      assert.deepEqual(getPrismaTransactionOptions(), { timeout: 15000, maxWait: 10000 });
    }
  });

  it("rejects foreign ledger accounts in postLedgerEntry even when merchantAccounts is pre-supplied", async () => {
    fakeDb.seedUser({ id: "u-tx-a", email: "txa@test.local", name: "Owner A", provider: "LOCAL" });
    fakeDb.seedUser({ id: "u-tx-b", email: "txb@test.local", name: "Owner B", provider: "LOCAL" });
    const a = await paymentsService.upsertMerchantForUser("u-tx-a", {
      name: "Shop A",
      bankBin: "970436",
      accountNumber: "1111222233",
      accountName: "OWNER A"
    });
    const b = await paymentsService.upsertMerchantForUser("u-tx-b", {
      name: "Shop B",
      bankBin: "970436",
      accountNumber: "4444555566",
      accountName: "OWNER B"
    });
    const accounts = [...fakeDb.getState().ledgerAccounts.values()];
    const own = accounts.find((x) => x.merchantId === a.merchant.id);
    const foreign = accounts.find((x) => x.merchantId === b.merchant.id);

    await assert.rejects(
      prisma.$transaction((tx) =>
        postLedgerEntry(tx, {
          merchantId: a.merchant.id,
          entryType: "TEST",
          referenceType: "TEST",
          referenceId: "foreign-check",
          merchantAccounts: [own, foreign],
          lines: [
            { accountId: own.id, amountVnd: 1000n },
            { accountId: foreign.id, amountVnd: -1000n }
          ]
        })
      ),
      /merchant/i
    );
  });

  it("maps P2028 on simulate-bank-event and sepay webhook to HTTP 503 with retry-safe message in production", async () => {
    const demoToken = await loginAsDemo();
    const intent = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/payment-intents",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 90000 }
    });
    assert.equal(intent.status, 201);

    // Also onboard a real merchant to verify real SePay webhook path returns 503 on P2028
    fakeDb.seedUser({ id: "u-p2028-real", email: "p2028@test.local", name: "Real Owner", provider: "LOCAL" });
    const realMerchant = await paymentsService.upsertMerchantForUser("u-p2028-real", {
      name: "P2028 Real Shop",
      bankBin: "970436",
      accountNumber: "1017999999",
      accountName: "REAL OWNER"
    });

    process.env.NODE_ENV = "production";
    const origTx = prisma.$transaction;
    prisma.$transaction = async () => {
      const err = new Error(
        "Transaction API error: Transaction already closed: A query cannot be executed on an expired transaction."
      );
      err.code = "P2028";
      throw err;
    };

    try {
      const simRes = await sendReq(server, {
        method: "POST",
        path: "/api/v1/merchants/me/simulate-bank-event",
        headers: { Authorization: `Bearer ${demoToken}` },
        body: { amountVnd: 90000, content: intent.json.referenceCode }
      });
      assert.equal(simRes.status, 503, `Expected 503 on P2028, got ${simRes.status}: ${simRes.raw}`);
      assert.equal(simRes.json.code, "P2028");
      assert.match(simRes.json.message, /retry|timed out|try again/i);

      const whRes = await sendReq(server, {
        method: "POST",
        path: `/api/v1/webhooks/sepay/${realMerchant.merchant.id}`,
        headers: { Authorization: `Apikey ${realMerchant.webhookSecret}` },
        body: {
          id: "sepay-p2028-1",
          transferType: "in",
          transferAmount: 90000,
          accountNumber: "1017999999",
          bankBin: "970436",
          content: "TEST P2028"
        }
      });
      assert.equal(whRes.status, 503, `Expected 503 on SePay webhook P2028, got ${whRes.status}: ${whRes.raw}`);
      assert.equal(whRes.json.code, "P2028");
      assert.match(whRes.json.message, /retry|timed out|try again/i);
    } finally {
      prisma.$transaction = origTx;
    }
  });
});
