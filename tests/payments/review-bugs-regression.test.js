const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Prisma } = require("@prisma/client");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-review-bugs-regression-32chars";
process.env.PAYMENTS_ENCRYPTION_KEY = "test-payments-encryption-key-32-chars-min";

const ROOT = path.resolve(__dirname, "..", "..");
const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const { _resetIdempotencyCache } = require("../../neoviet360-backend/src/utils/idempotency");
const {
  upsertMerchantForUser,
  createPaymentIntent,
  getPaymentIntent,
  listPaymentIntents,
  cancelPaymentIntent,
  processSepayWebhook,
  getReconciliation,
  manualMatchUnmatchedEvent
} = require("../../neoviet360-backend/src/payments/payments.service");
const {
  LEDGER_ACCOUNT_CODES,
  summarizeLedgerBalances
} = require("../../neoviet360-backend/src/payments/ledger");
const app = require("../../neoviet360-backend/src/app");
const { createFakePaymentsPrisma } = require("./fakePrisma");

function signJwt(userId, extra = {}) {
  return jwt.sign(
    { typ: "access", sub: userId, email: `${userId}@example.com`, name: userId, ...extra },
    process.env.JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );
}

function sendReq(server, { method = "GET", path: reqPath, headers = {}, body = undefined }) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : null;
    const reqHeaders = { ...(reqPath === "/api/transfer" ? { "Idempotency-Key": require("crypto").randomUUID() } : {}), ...headers };
    if (payload !== null) {
      if (!reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = payload.length;
    }
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: server.address().port,
        path: reqPath,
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
    if (payload !== null) req.write(payload);
    req.end();
  });
}

describe("Independent Review Bugs — Regression Suite (Bugs 1–11)", () => {
  let fakeDb;
  let restorePrisma;

  beforeEach(() => {
    if (restorePrisma) restorePrisma();
    resetDbHealthCache();
    _resetIdempotencyCache();
    fakeDb = createFakePaymentsPrisma();
    restorePrisma = fakeDb.installOn(prisma);
  });

  after(() => {
    if (restorePrisma) restorePrisma();
    resetDbHealthCache();
  });

  async function createMerchant(userId = "u-1", name = "Shop 1") {
    const res = await upsertMerchantForUser(userId, {
      name,
      bankBin: "970436",
      accountNumber: "1017588888",
      accountName: "MERCHANT OWNER"
    });
    return fakeDb.getState().merchants.get(res.merchant.id);
  }

  it("Bug 1: concurrent partial webhooks serialize via FOR UPDATE with no lost update or misbooked revenue/overpayment", async () => {
    const merchant = await createMerchant("u-bug1");
    const created = await createPaymentIntent({
      merchant,
      body: { amountVnd: 100000 },
      idempotencyKey: "bug1-pi"
    });
    const intent = created.body;

    const [r1, r2] = await Promise.all([
      processSepayWebhook({
        merchantId: merchant.id,
        rawBody: Buffer.from("{}"),
        headers: {},
        payload: { accountNumber: "1017588888", bankBin: "970436",
          id: "ev-b1-1",
          transferType: "in",
          transferAmount: 60000,
          content: `${intent.referenceCode} part 1`
        },
        skipAuth: true
      }),
      processSepayWebhook({
        merchantId: merchant.id,
        rawBody: Buffer.from("{}"),
        headers: {},
        payload: { accountNumber: "1017588888", bankBin: "970436",
          id: "ev-b1-2",
          transferType: "in",
          transferAmount: 60000,
          content: `${intent.referenceCode} part 2`
        },
        skipAuth: true
      })
    ]);

    assert.equal(r1.success, true);
    assert.equal(r2.success, true);

    const stored = fakeDb.getState().paymentIntents.get(intent.id);
    assert.equal(BigInt(stored.receivedAmountVnd), 120000n, "receivedAmountVnd must be 120000 (no lost update)");
    assert.equal(stored.status, "OVERPAID", "intent status must be OVERPAID");

    const st = fakeDb.getState();
    const summary = summarizeLedgerBalances([...st.ledgerAccounts.values()], [...st.ledgerLines.values()]);
    assert.equal(summary.balanced, true);
    assert.equal(summary.accounts[LEDGER_ACCOUNT_CODES.BANK_INFLOW].signedBalanceVnd, 120000n);
    assert.equal(-summary.accounts[LEDGER_ACCOUNT_CODES.SALES_REVENUE].signedBalanceVnd, 100000n);
    assert.equal(-summary.accounts[LEDGER_ACCOUNT_CODES.OVERPAYMENT_LIABILITY].signedBalanceVnd, 20000n);
  });

  it("Bug 2: concurrent manualMatchUnmatchedEvent claims BankEvent once and never drives UNMATCHED_SUSPENSE negative", async () => {
    const merchant = await createMerchant("u-bug2");
    const created = await createPaymentIntent({
      merchant,
      body: { amountVnd: 100000 },
      idempotencyKey: "bug2-pi"
    });

    const unmatched = await processSepayWebhook({
      merchantId: merchant.id,
      rawBody: Buffer.from("{}"),
      headers: {},
      payload: { accountNumber: "1017588888", bankBin: "970436",
        id: "ev-b2-unmatched",
        transferType: "in",
        transferAmount: 50000,
        content: "NO REF CODE"
      },
      skipAuth: true
    });
    assert.equal(unmatched.matchStatus, "UNMATCHED");

    const results = await Promise.allSettled([
      manualMatchUnmatchedEvent({
        merchantId: merchant.id,
        bankEventId: unmatched.bankEventId,
        paymentIntentId: created.body.id,
        actorId: "operator-1",
        reason: "Match attempt 1"
      }),
      manualMatchUnmatchedEvent({
        merchantId: merchant.id,
        bankEventId: unmatched.bankEventId,
        paymentIntentId: created.body.id,
        actorId: "operator-2",
        reason: "Match attempt 2"
      })
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1, "Exactly one concurrent manual match may succeed");
    assert.equal(rejected.length, 1, "Second concurrent manual match must be rejected");
    assert.equal(rejected[0].reason.statusCode, 409);

    const st = fakeDb.getState();
    const storedIntent = st.paymentIntents.get(created.body.id);
    assert.equal(BigInt(storedIntent.receivedAmountVnd), 50000n);

    const summary = summarizeLedgerBalances([...st.ledgerAccounts.values()], [...st.ledgerLines.values()]);
    assert.equal(summary.balanced, true);
    assert.equal(-summary.accounts[LEDGER_ACCOUNT_CODES.UNMATCHED_SUSPENSE].signedBalanceVnd, 0n);
    assert.equal(-summary.accounts[LEDGER_ACCOUNT_CODES.SALES_REVENUE].signedBalanceVnd, 50000n);
  });

  it("Bug 3: BankEvent uniqueness is scoped per (merchant_id, provider, provider_event_id) with zero cross-tenant leak", async () => {
    const merchantA = await createMerchant("u-bug3-a", "Merchant A");
    const merchantB = await createMerchant("u-bug3-b", "Merchant B");

    const intentA = (
      await createPaymentIntent({ merchant: merchantA, body: { amountVnd: 100000 }, idempotencyKey: "b3-a" })
    ).body;
    const intentB = (
      await createPaymentIntent({ merchant: merchantB, body: { amountVnd: 200000 }, idempotencyKey: "b3-b" })
    ).body;

    const resA = await processSepayWebhook({
      merchantId: merchantA.id,
      rawBody: Buffer.from("{}"),
      headers: {},
      payload: { accountNumber: "1017588888", bankBin: "970436", id: "1001", transferType: "in", transferAmount: 100000, content: intentA.referenceCode },
      skipAuth: true
    });
    assert.equal(resA.duplicate, false);
    assert.equal(resA.matchedIntentId, intentA.id);

    const resB = await processSepayWebhook({
      merchantId: merchantB.id,
      rawBody: Buffer.from("{}"),
      headers: {},
      payload: { accountNumber: "1017588888", bankBin: "970436", id: "1001", transferType: "in", transferAmount: 200000, content: intentB.referenceCode },
      skipAuth: true
    });
    assert.equal(resB.duplicate, false, "Merchant B must not collide with Merchant A provider_event_id");
    assert.notEqual(resB.matchedIntentId, intentA.id, "Must not leak Merchant A intentId");
    assert.equal(resB.matchedIntentId, intentB.id);
    assert.equal(resB.intentStatus, "PAID");

    // Verify schema.prisma and migration.sql scope uniqueness to (merchant_id, provider, provider_event_id)
    const schemaSrc = fs.readFileSync(
      path.join(ROOT, "neoviet360-backend/prisma/schema.prisma"),
      "utf8"
    );
    const migSrc = fs.readFileSync(
      path.join(ROOT, "neoviet360-backend/prisma/migrations/20261212000000_vietqr_payments_ledger/migration.sql"),
      "utf8"
    );
    assert.match(schemaSrc, /@@unique\(\[merchantId,\s*provider,\s*providerEventId\]\)/);
    assert.match(migSrc, /ON "bank_events"\("merchant_id",\s*"provider",\s*"provider_event_id"\)/);
  });

  it("Bug 4: concurrent cancelPaymentIntent vs webhook never overwrites a PAID intent to CANCELLED", async () => {
    const merchant = await createMerchant("u-bug4");
    const intent = (
      await createPaymentIntent({ merchant, body: { amountVnd: 150000 }, idempotencyKey: "b4-pi" })
    ).body;

    // Force the exact race: pause cancelPaymentIntent's update until the webhook finishes committing PAID
    let releaseCancelWrite;
    const webhookDone = new Promise((r) => {
      releaseCancelWrite = r;
    });
    let pausedOnce = false;
    fakeDb.setOnBeforeOp(async (info) => {
      if (
        !pausedOnce &&
        info.model === "paymentIntent" &&
        (info.op === "update" || info.op === "updateMany") &&
        info.data?.status === "CANCELLED" &&
        !info.inTx
      ) {
        pausedOnce = true;
        await webhookDone;
      }
    });

    const cancelPromise = cancelPaymentIntent(merchant.id, intent.id).then(
      (v) => ({ status: "fulfilled", value: v }),
      (e) => ({ status: "rejected", reason: e })
    );
    const webhookPromise = processSepayWebhook({
      merchantId: merchant.id,
      rawBody: Buffer.from("{}"),
      headers: {},
      payload: { accountNumber: "1017588888", bankBin: "970436",
        id: "ev-b4-1",
        transferType: "in",
        transferAmount: 150000,
        content: intent.referenceCode
      },
      skipAuth: true
    }).finally(() => releaseCancelWrite());

    const [cancelOutcome, webhookOutcome] = await Promise.all([cancelPromise, webhookPromise]);
    const finalIntent = fakeDb.getState().paymentIntents.get(intent.id);

    if (webhookOutcome.matchStatus === "MATCHED") {
      assert.equal(finalIntent.status, "PAID", "PAID intent must NEVER be overwritten to CANCELLED");
      assert.equal(cancelOutcome.status, "rejected", "Cancel must fail with 409 once paid");
      assert.equal(cancelOutcome.reason.statusCode, 409);
    } else {
      assert.equal(finalIntent.status, "CANCELLED");
      assert.equal(webhookOutcome.matchStatus, "LATE_UNMATCHED");
    }

    // Also test reverse order while webhook holds FOR UPDATE lock: cancel blocks until webhook commits PAID and gets 409
    const intent2 = (
      await createPaymentIntent({ merchant, body: { amountVnd: 180000 }, idempotencyKey: "b4-pi-2" })
    ).body;
    let releaseWebhookAfterLock;
    const cancelStarted = new Promise((r) => {
      releaseWebhookAfterLock = r;
    });
    let webhookPaused = false;
    fakeDb.setOnBeforeOp(async (info) => {
      if (!webhookPaused && info.model === "paymentIntent" && info.op === "updateMany" && info.data?.status === "PAID") {
        webhookPaused = true;
        await cancelStarted;
      }
    });

    const wh2 = processSepayWebhook({
      merchantId: merchant.id,
      rawBody: Buffer.from("{}"),
      headers: {},
      payload: { accountNumber: "1017588888", bankBin: "970436", id: "ev-b4-2", transferType: "in", transferAmount: 180000, content: intent2.referenceCode },
      skipAuth: true
    });
    // Yield so webhook acquires payment_intents FOR UPDATE lock and pauses before commit
    await new Promise((r) => setTimeout(r, 10));
    const cancel2 = cancelPaymentIntent(merchant.id, intent2.id).then(
      (v) => ({ status: "fulfilled", value: v }),
      (e) => ({ status: "rejected", reason: e })
    );
    await new Promise((r) => setTimeout(r, 10));
    releaseWebhookAfterLock();

    const [wh2Res, cancel2Res] = await Promise.all([wh2, cancel2]);
    assert.equal(wh2Res.intentStatus, "PAID");
    assert.equal(cancel2Res.status, "rejected");
    assert.equal(cancel2Res.reason.statusCode, 409);
    assert.equal(fakeDb.getState().paymentIntents.get(intent2.id).status, "PAID");
  });

  it("Bug 5: getPaymentIntent does not mutate DB status to EXPIRED, allowing delayed-but-timely webhooks", async () => {
    const merchant = await createMerchant("u-bug5");
    const intent = (
      await createPaymentIntent({ merchant, body: { amountVnd: 80000 }, idempotencyKey: "b5-pi" })
    ).body;

    // Expire intent 2 minutes ago in DB (status remains CREATED)
    const expiredAt = new Date(Date.now() - 2 * 60 * 1000);
    fakeDb.getState().paymentIntents.get(intent.id).expiresAt = expiredAt;

    // Polling GET projects EXPIRED in response, but MUST NOT mutate DB status
    const polled = await getPaymentIntent(merchant.id, intent.id);
    assert.equal(polled.status, "EXPIRED");
    assert.equal(
      fakeDb.getState().paymentIntents.get(intent.id).status,
      "CREATED",
      "Read path getPaymentIntent must never mutate DB row"
    );

    // Delayed webhook for a transfer made 10s BEFORE expiresAt must still match as PAID
    const onTimeTxDate = new Date(expiredAt.getTime() - 10 * 1000);
    const wh = await processSepayWebhook({
      merchantId: merchant.id,
      rawBody: Buffer.from("{}"),
      headers: {},
      payload: { accountNumber: "1017588888", bankBin: "970436",
        id: "ev-b5-timely",
        transferType: "in",
        transferAmount: 80000,
        transactionDate: onTimeTxDate.toISOString(),
        content: intent.referenceCode
      },
      skipAuth: true
    });
    assert.equal(wh.matchStatus, "MATCHED");
    assert.equal(wh.intentStatus, "PAID");
  });

  it("Bug 6: daily reconciliation bankMatchesLedgerDaily holds across UTC+7 midnight", async () => {
    const merchant = await createMerchant("u-bug6");
    const intent = (
      await createPaymentIntent({ merchant, body: { amountVnd: 100000 }, idempotencyKey: "b6-pi" })
    ).body;
    // Set expiresAt after the transfer time
    fakeDb.getState().paymentIntents.get(intent.id).expiresAt = new Date("2026-12-12T01:00:00+07:00");

    // Transfer occurred at 23:59:55 UTC+7 on 2026-12-11
    await processSepayWebhook({
      merchantId: merchant.id,
      rawBody: Buffer.from("{}"),
      headers: {},
      payload: { accountNumber: "1017588888", bankBin: "970436",
        id: "ev-b6-midnight",
        transferType: "in",
        transferAmount: 100000,
        transactionDate: "2026-12-11 23:59:55",
        content: intent.referenceCode
      },
      skipAuth: true
    });

    // Simulate webhook arriving & DB inserting rows at 00:00:02 UTC+7 on 2026-12-12
    const insertedAt = new Date("2026-12-12T00:00:02.000+07:00");
    for (const ev of fakeDb.getState().bankEvents.values()) ev.createdAt = insertedAt;
    for (const e of fakeDb.getState().ledgerEntries.values()) e.createdAt = insertedAt;
    for (const l of fakeDb.getState().ledgerLines.values()) l.createdAt = insertedAt;

    const reconDay1 = await getReconciliation(merchant.id, { date: "2026-12-11" });
    const reconDay2 = await getReconciliation(merchant.id, { date: "2026-12-12" });

    assert.equal(reconDay1.bankEvents.incomingVnd, 100000);
    assert.equal(reconDay1.checks.bankMatchesLedgerDaily, true, "Day 1 bankMatchesLedgerDaily must be true");
    assert.equal(reconDay1.checks.ledgerBalanced, true);

    assert.equal(reconDay2.bankEvents.incomingVnd, 0);
    assert.equal(reconDay2.checks.bankMatchesLedgerDaily, true, "Day 2 bankMatchesLedgerDaily must be true");
    assert.equal(reconDay2.checks.ledgerBalanced, true);
  });

  it("Bug 9: concurrent upsertMerchantForUser creates only 1 Merchant row and schema/migration enforce unique user_id", async () => {
    const [r1, r2] = await Promise.all([
      upsertMerchantForUser("u-bug9", {
        name: "Shop Alpha",
        bankBin: "970436",
        accountNumber: "1017588881",
        accountName: "OWNER ALPHA"
      }),
      upsertMerchantForUser("u-bug9", {
        name: "Shop Beta",
        bankBin: "970436",
        accountNumber: "1017588882",
        accountName: "OWNER BETA"
      })
    ]);

    assert.ok(r1.merchant.id);
    assert.equal(r1.merchant.id, r2.merchant.id, "Both concurrent upserts must converge to the same merchant");
    const merchantsForUser = [...fakeDb.getState().merchants.values()].filter((m) => m.userId === "u-bug9");
    assert.equal(merchantsForUser.length, 1, "Must never create duplicate Merchant rows for same userId");

    const schemaSrc = fs.readFileSync(
      path.join(ROOT, "neoviet360-backend/prisma/schema.prisma"),
      "utf8"
    );
    const migSrc = fs.readFileSync(
      path.join(ROOT, "neoviet360-backend/prisma/migrations/20261212000000_vietqr_payments_ledger/migration.sql"),
      "utf8"
    );
    assert.match(schemaSrc, /userId\s+String\s+@unique\s+@map\("user_id"\)|@@unique\(\[userId\]\)/);
    assert.match(migSrc, /CREATE UNIQUE INDEX IF NOT EXISTS "merchants_user_id_key" ON "merchants"\("user_id"\)/);
  });

  it("Bug 10: listPaymentIntents status=EXPIRED includes expired CREATED rows and status=CREATED excludes them", async () => {
    const merchant = await createMerchant("u-bug10");
    const active = (
      await createPaymentIntent({ merchant, body: { amountVnd: 50000 }, idempotencyKey: "b10-active" })
    ).body;
    const expired = (
      await createPaymentIntent({ merchant, body: { amountVnd: 60000 }, idempotencyKey: "b10-expired" })
    ).body;

    // Expire without mutating DB status (still CREATED in DB)
    fakeDb.getState().paymentIntents.get(expired.id).expiresAt = new Date(Date.now() - 60_000);

    const expiredList = await listPaymentIntents(merchant.id, { status: "EXPIRED" });
    assert.equal(expiredList.data.length, 1, "status=EXPIRED must include CREATED intents with expiresAt <= now");
    assert.equal(expiredList.data[0].id, expired.id);
    assert.equal(expiredList.data[0].status, "EXPIRED");

    const createdList = await listPaymentIntents(merchant.id, { status: "CREATED" });
    assert.equal(createdList.data.length, 1, "status=CREATED must exclude expired intents");
    assert.equal(createdList.data[0].id, active.id);
    assert.equal(createdList.data[0].status, "CREATED");
  });

  it("Bug 8: ewallet.js and qr-pay.js show 'Mô phỏng' badge, remove hardcoded balance, and do not claim real success", () => {
    const ewalletSrc = fs.readFileSync(path.join(ROOT, "payment/ewallet.js"), "utf8");
    const qrPaySrc = fs.readFileSync(path.join(ROOT, "payment/qr-pay.js"), "utf8");

    assert.ok(ewalletSrc.includes("Mô phỏng"), "payment/ewallet.js must display 'Mô phỏng' badge");
    assert.ok(qrPaySrc.includes("Mô phỏng"), "payment/qr-pay.js must display 'Mô phỏng' badge");
    assert.ok(!ewalletSrc.includes("2.500.000"), "payment/ewallet.js must not contain hardcoded 2.500.000 balance");
    assert.ok(
      !/Thanh Toán QR Thành Công/.test(qrPaySrc),
      "payment/qr-pay.js must not claim real 'Thanh Toán QR Thành Công'"
    );
    assert.ok(
      !/\$\{titleVerb\}\s+Thành Công/.test(ewalletSrc),
      "payment/ewallet.js must not claim real '${titleVerb} Thành Công'"
    );
    assert.ok(
      !/đã hoàn tất\./.test(ewalletSrc) && !/đã hoàn tất\./.test(qrPaySrc),
      "Simulated ewallet/qr-pay confirmations must not claim real transaction completion"
    );
  });

  it("Bug 11: CollectPage simulator button re-enables on unknown transfer & unmatched tab loads unfiltered matchable intents", async () => {
    const collectSrc = fs.readFileSync(path.join(ROOT, "pages/CollectPage.js"), "utf8");

    // Minimal DOM / event harness for CollectPage
    const listeners = new Map();
    const elements = new Map();

    function makeEl(id, html = "") {
      const el = {
        id,
        innerHTML: html,
        className: "",
        disabled: false,
        value: "",
        attrs: {},
        getAttribute(k) {
          return this.attrs[k] ?? null;
        },
        addEventListener(evt, fn) {
          if (!listeners.has(this)) listeners.set(this, new Map());
          const m = listeners.get(this);
          if (!m.has(evt)) m.set(evt, []);
          m.get(evt).push(fn);
        },
        async click() {
          const fns = listeners.get(this)?.get("click") || [];
          for (const fn of fns) await fn({ preventDefault() {} });
        },
        querySelectorAll(selector) {
          if (selector === "[data-sim-type]") {
            return [...this.innerHTML.matchAll(/data-sim-type="([^"]+)"/g)].map((m) => {
              const b = makeEl(`sim-${m[1]}`);
              b.attrs["data-sim-type"] = m[1];
              elements.set(b.id, b);
              return b;
            });
          }
          if (selector === "[data-collect-tab]") {
            return [...this.innerHTML.matchAll(/data-collect-tab="([^"]+)"/g)].map((m) => {
              const b = makeEl(`tab-${m[1]}`);
              b.attrs["data-collect-tab"] = m[1];
              elements.set(b.id, b);
              return b;
            });
          }
          return [];
        }
      };
      if (id) elements.set(id, el);
      return el;
    }

    const rootEl = makeEl("collect-root");
    const badgeEl = makeEl("collect-mode-badge");
    const bodyEl = makeEl("collect-tab-body");

    let unmatchedCount = 0;
    const allIntents = [
      { id: "pi-active", referenceCode: "NVACTIVE0001", amountVnd: 100000, receivedAmountVnd: 0, status: "CREATED", expiresAt: new Date(Date.now() + 600000).toISOString() },
      { id: "pi-cancelled", referenceCode: "NVCANCEL0002", amountVnd: 50000, receivedAmountVnd: 0, status: "CANCELLED", expiresAt: new Date(Date.now() + 600000).toISOString() }
    ];

    const sandbox = {
      console,
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Promise,
      setInterval: () => 123,
      clearInterval: () => {},
      navigator: { clipboard: { writeText: async () => {} } },
      window: {
        state: { currentPage: "collect" },
        Toast: { success() {}, error() {}, info() {} },
        lucide: { createIcons() {} }
      },
      state: { currentPage: "collect" },
      Toast: { success() {}, error() {}, info() {} },
      lucide: { createIcons() {} },
      BackButton: { render: () => "" },
      document: {
        getElementById(id) {
          if (id === "collect-root") return rootEl;
          if (id === "collect-mode-badge") return badgeEl;
          if (id === "collect-tab-body") return bodyEl;
          return elements.get(id) || null;
        }
      },
      api: {
        getBaseUrl: () => "http://localhost:3001",
        collect: {
          getMerchant: async () => ({
            merchant: { id: "m1", name: "Shop", bankBin: "970436", accountNumber: "123456", accountName: "OWNER", webhookPath: "/api/v1/webhooks/sepay/m1" },
            banks: [],
            simulatorEnabled: true
          }),
          listIntents: async (params = {}) => ({
            data: params.status ? allIntents.filter((i) => i.status === params.status) : allIntents,
            nextCursor: null,
            hasMore: false
          }),
          getIntent: async (id) => allIntents.find((i) => i.id === id),
          getReconciliation: async () => ({
            unmatchedEvents: Array.from({ length: unmatchedCount }, (_, idx) => ({
              id: `be-${idx + 1}`,
              providerEventId: `sim-${idx + 1}`,
              amountVnd: 100000,
              content: "NO REF",
              receivedAt: new Date().toISOString()
            }))
          }),
          listApiKeys: async () => ({ data: [] }),
          simulateBankEvent: async () => {
            unmatchedCount += 1;
            return { success: true, matchStatus: "UNMATCHED" };
          }
        }
      }
    };

    vm.runInNewContext(`${collectSrc}\nthis.CollectPage = CollectPage;`, sandbox);
    const CollectPage = sandbox.CollectPage;

    await CollectPage._loadBootstrap();
    CollectPage._state.currentIntent = allIntents[0];
    CollectPage._state.activeTab = "charge";
    CollectPage._renderRoot();

    // 1. Click "unknown" simulator button -> must re-enable and update Chưa khớp (1)
    const unknownBtn = elements.get("sim-unknown");
    assert.ok(unknownBtn, "sim-unknown button must exist");
    await unknownBtn.click();

    assert.equal(unknownBtn.disabled, false, "Simulator button must NOT stay permanently disabled");
    assert.ok(rootEl.innerHTML.includes("Chưa khớp (1)"), "Unmatched counter must update to Chưa khớp (1)");

    // 2. Filter Danh sách thu by CANCELLED, then switch to Chưa khớp tab -> dropdown must still contain pi-active!
    CollectPage._state.statusFilter = "CANCELLED";
    await CollectPage._loadIntents(true);
    assert.equal(CollectPage._state.intents.length, 1);
    assert.equal(CollectPage._state.intents[0].status, "CANCELLED");

    const unmatchedTabBtn = elements.get("tab-unmatched");
    assert.ok(unmatchedTabBtn, "tab-unmatched button must exist");
    await unmatchedTabBtn.click();

    assert.ok(
      bodyEl.innerHTML.includes('value="pi-active"'),
      "Manual-match dropdown must include active non-CANCELLED intents even when list tab was filtered to CANCELLED"
    );
  });
});

describe("Bug 7: Transfer Step-Up Token & verify-password (Live, OAuth, Demo)", () => {
  let server;
  const saved = {};
  let pwHash;

  before(async () => {
    pwHash = await bcrypt.hash("LiveSecret@2026", 10);
    saved.$queryRaw = prisma.$queryRaw;
    saved.$transaction = prisma.$transaction;
    saved.userFindUnique = prisma.user.findUnique;
    saved.idempotencyKey = prisma.idempotencyKey;

    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
  });

  after(async () => {
    prisma.$queryRaw = saved.$queryRaw;
    prisma.$transaction = saved.$transaction;
    prisma.user.findUnique = saved.userFindUnique;
    prisma.idempotencyKey = saved.idempotencyKey;
    resetDbHealthCache();
    await new Promise((resolve) => server.close(resolve));
  });

  function setupTransferMock({ usersById, dbAvailable = true }) {
    resetDbHealthCache();
    _resetIdempotencyCache();

    const accounts = new Map([
      ["acc-live", { id: "acc-live", userId: "u-live", accountNumber: "100001", balance: new Prisma.Decimal("500000.00"), currency: "VND" }],
      ["acc-oauth", { id: "acc-oauth", userId: "u-oauth", accountNumber: "100002", balance: new Prisma.Decimal("500000.00"), currency: "VND" }],
      ["acc-dest", { id: "acc-dest", userId: "u-dest", accountNumber: "200001", balance: new Prisma.Decimal("100000.00"), currency: "VND" }]
    ]);

    prisma.$queryRaw = dbAvailable
      ? async () => [{ "?column?": 1 }]
      : async () => {
          throw new Error("DB unreachable");
        };

    prisma.user.findUnique = async ({ where }) => usersById[where.id] || null;
    prisma.idempotencyKey = {
      findUnique: async () => null,
      create: async ({ data }) => data
    };
    prisma.$transaction = async (fn) => {
      const tx = {
        // Outbox inserts (AML events) are raw SQL; record them like a database would.
        $queryRawUnsafe: async (sql, ...params) => {
          (globalThis.__outboxInserts ||= []).push({ sql, params });
          return [{ id: `ob-${globalThis.__outboxInserts.length}` }];
        },
        account: {
          findUnique: async ({ where }) => (accounts.get(where.id) ? { ...accounts.get(where.id) } : null),
          findFirst: async ({ where }) => {
            for (const a of accounts.values()) {
              if (where.accountNumber && a.accountNumber === where.accountNumber) return { ...a };
            }
            return null;
          },
          updateMany: async (args) => {
            const acc = accounts.get(args.where.id);
            if (!acc || acc.userId !== args.where.userId) return { count: 0 };
            if (acc.balance.lt(new Prisma.Decimal(args.where.balance.gte))) return { count: 0 };
            acc.balance = acc.balance.sub(new Prisma.Decimal(args.data.balance.decrement));
            return { count: 1 };
          },
          update: async (args) => {
            const acc = accounts.get(args.where.id);
            acc.balance = acc.balance.add(new Prisma.Decimal(args.data.balance.increment));
            return { ...acc };
          }
        },
        transaction: {
          create: async ({ data }) => ({ id: "tx-1", ...data, createdAt: new Date().toISOString() }),
          aggregate: async () => ({ _sum: { amount: new Prisma.Decimal("0") } })
        },
        reward: { create: async ({ data }) => data },
        budget: { findMany: async () => [] },
        notification: { create: async ({ data }) => data },
        idempotencyKey: prisma.idempotencyKey
      };
      return fn(tx);
    };
    return { accounts };
  }

  it("enforces 5-min user+purpose bound step-up token on /api/transfer for live password users", async () => {
    const { accounts } = setupTransferMock({
      usersById: {
        "u-live": { id: "u-live", email: "live@example.com", name: "Live", passwordHash: pwHash, provider: "LOCAL" },
        "u-other": { id: "u-other", email: "other@example.com", name: "Other", passwordHash: pwHash, provider: "LOCAL" }
      }
    });

    const tokenLive = signJwt("u-live");
    const tokenOther = signJwt("u-other");

    // 1. Direct /api/transfer without step-up token -> rejected (403)
    const noStepUp = await sendReq(server, {
      method: "POST",
      path: "/api/transfer",
      headers: { Authorization: `Bearer ${tokenLive}` },
      body: { fromAccountId: "acc-live", toAccountId: "acc-dest", amount: 50000 }
    });
    assert.equal(noStepUp.status, 403, "Live user with password must be rejected without step-up token");
    assert.equal(accounts.get("acc-live").balance.toFixed(2), "500000.00");

    // 2. verify-password returns 5-minute signed stepUpToken bound to user & purpose 'transfer'
    const verifyRes = await sendReq(server, {
      method: "POST",
      path: "/api/auth/verify-password",
      headers: { Authorization: `Bearer ${tokenLive}` },
      body: { password: "LiveSecret@2026" }
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(typeof verifyRes.json.stepUpToken, "string");
    const decoded = jwt.verify(verifyRes.json.stepUpToken, process.env.JWT_SECRET, { algorithms: ["HS256"] });
    assert.equal(decoded.sub, "u-live");
    assert.equal(decoded.purpose, "transfer");
    assert.equal(decoded.exp - decoded.iat, 300, "Step-up token TTL must be 5 minutes (300s)");

    // 3. Regular session JWT or another user's step-up token or wrong purpose is rejected (403)
    const otherVerify = await sendReq(server, {
      method: "POST",
      path: "/api/auth/verify-password",
      headers: { Authorization: `Bearer ${tokenOther}` },
      body: { password: "LiveSecret@2026" }
    });
    const wrongPurposeToken = jwt.sign(
      { typ: "step_up", sub: "u-live", purpose: "profile" },
      process.env.JWT_SECRET,
      { algorithm: "HS256", expiresIn: "5m" }
    );

    for (const badToken of [tokenLive, otherVerify.json.stepUpToken, wrongPurposeToken, "not-a-jwt"]) {
      const badRes = await sendReq(server, {
        method: "POST",
        path: "/api/transfer",
        headers: { Authorization: `Bearer ${tokenLive}`, "X-Step-Up-Token": badToken },
        body: { fromAccountId: "acc-live", toAccountId: "acc-dest", amount: 50000 }
      });
      assert.equal(badRes.status, 403, "Invalid/mismatched step-up token must be rejected with 403");
    }

    // 4. Valid step-up token -> 201 and funds move
    const okTransfer = await sendReq(server, {
      method: "POST",
      path: "/api/transfer",
      headers: { Authorization: `Bearer ${tokenLive}`, "X-Step-Up-Token": verifyRes.json.stepUpToken },
      body: { fromAccountId: "acc-live", toAccountId: "acc-dest", amount: 50000 }
    });
    assert.equal(okTransfer.status, 201);
    assert.equal(accounts.get("acc-live").balance.toFixed(2), "450000.00");
    assert.equal(accounts.get("acc-dest").balance.toFixed(2), "150000.00");
  });

  it("allows OAuth live users without a password via plain confirmation, and keeps demo sessions unaffected", async () => {
    // 1. OAuth user without passwordHash -> /api/transfer allowed without step-up token
    setupTransferMock({
      usersById: {
        "u-oauth": { id: "u-oauth", email: "oauth@gmail.com", name: "OAuth", passwordHash: null, provider: "GOOGLE" }
      }
    });
    const oauthRes = await sendReq(server, {
      method: "POST",
      path: "/api/transfer",
      headers: { Authorization: `Bearer ${signJwt("u-oauth")}` },
      body: { fromAccountId: "acc-oauth", toAccountId: "acc-dest", amount: 25000 }
    });
    assert.equal(oauthRes.status, 201, "OAuth user without password must not be blocked on /api/transfer");

    // 2. Instant-demo-registered user works with verify-password AND demo /api/transfer stays unaffected
    setupTransferMock({ usersById: {}, dbAvailable: false });
    const regRes = await sendReq(server, {
      method: "POST",
      path: "/api/auth/register",
      body: { email: "newdemo@example.com", password: "MyDemoPass!9", name: "New Demo" }
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.json.mode, "demo");

    const badDemoPw = await sendReq(server, {
      method: "POST",
      path: "/api/auth/verify-password",
      headers: { Authorization: `Bearer ${regRes.json.token}` },
      body: { password: "WrongPassword" }
    });
    assert.equal(badDemoPw.status, 401);

    const okDemoPw = await sendReq(server, {
      method: "POST",
      path: "/api/auth/verify-password",
      headers: { Authorization: `Bearer ${regRes.json.token}` },
      body: { password: "MyDemoPass!9" }
    });
    assert.equal(okDemoPw.status, 200, "Demo-registered user must succeed on verify-password");
    assert.equal(typeof okDemoPw.json.stepUpToken, "string");

    const demoTransfer = await sendReq(server, {
      method: "POST",
      path: "/api/transfer",
      headers: { Authorization: `Bearer ${regRes.json.token}` },
      body: { fromAccountId: "acc-main-001", toAccountNumber: "200001", amount: 20000 }
    });
    assert.equal(demoTransfer.status, 201, "Demo session transfer must remain unaffected");

    // 3. Frontend transfer.js wires X-Step-Up-Token and OAuth plain confirmation
    const transferUiSrc = fs.readFileSync(path.join(ROOT, "banking/transfer.js"), "utf8");
    assert.ok(transferUiSrc.includes("X-Step-Up-Token"), "banking/transfer.js must forward X-Step-Up-Token");
    assert.ok(transferUiSrc.includes("hasPassword") || transferUiSrc.includes("provider"), "banking/transfer.js must handle OAuth users without a password");
  });
});
