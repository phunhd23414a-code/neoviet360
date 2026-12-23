const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-sdk-suite";
process.env.PAYMENTS_ENCRYPTION_KEY = "test-payments-encryption-key-32-chars-min";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const { _resetIdempotencyCache } = require("../../neoviet360-backend/src/utils/idempotency");
const app = require("../../neoviet360-backend/src/app");
const { createFakePaymentsPrisma } = require("./fakePrisma");
const { NeoVietPayments, NeoVietPaymentsError, verifyWebhook } = require("../../sdk/js");

describe("@neoviet360/payments-sdk (sdk/js)", () => {
  let server;
  let baseUrl;
  let fakeDb;
  let restorePrisma;
  const userId = "sdk-owner-1";
  const userToken = jwt.sign(
    { typ: "access", sub: userId, email: "sdk@shop.vn", name: "SDK Shop" },
    process.env.JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );

  before(async () => {
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (restorePrisma) restorePrisma();
    resetDbHealthCache();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    if (restorePrisma) restorePrisma();
    resetDbHealthCache();
    _resetIdempotencyCache();
    fakeDb = createFakePaymentsPrisma();
    fakeDb.seedUser({
      id: userId,
      email: "sdk@shop.vn",
      name: "SDK Shop",
      provider: "LOCAL",
      kycStatus: "VERIFIED",
      createdAt: new Date()
    });
    restorePrisma = fakeDb.installOn(prisma);
  });

  it("talks to the deployed service unless told otherwise", async () => {
    const urls = [];
    const client = new NeoVietPayments({ apiKey: "nv_live_x", fetch: async (url) => { urls.push(url); return new Response("{}", { status: 200 }); } });
    await client.getPaymentIntent("pi_1");
    assert.equal(new URL(urls[0]).origin, "https://neoviet360.vercel.app");
  });

  it("supports createPaymentIntent, getPaymentIntent, listPaymentIntents, cancelPaymentIntent, getReconciliation, matchUnmatchedEvent", async () => {
    // Provision merchant & API key via JWT
    const mRes = await fetch(`${baseUrl}/api/v1/merchants/me`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        name: "SDK Coffee",
        bankBin: "970407",
        accountNumber: "1903000111222",
        accountName: "SDK COFFEE"
      })
    });
    const mJson = await mRes.json();
    const webhookSecret = mJson.webhookSecret;
    const merchantId = mJson.merchant.id;

    const kRes = await fetch(`${baseUrl}/api/v1/merchants/me/api-keys`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ name: "SDK Test Key" })
    });
    const kJson = await kRes.json();

    const client = new NeoVietPayments({ apiKey: kJson.rawKey, baseUrl });

    // Rejects invalid integer locally
    await assert.rejects(() => client.createPaymentIntent({ amountVnd: 12.5 }), TypeError);

    // Create + Get + List + Cancel
    const pi1 = await client.createPaymentIntent({
      amountVnd: 85000,
      description: "SDK Order 1",
      idempotencyKey: "sdk-idem-1"
    });
    assert.equal(pi1.amountVnd, 85000);
    assert.ok(pi1.qrSvg.startsWith("<svg "));

    // Idempotency mismatch surfaces NeoVietPaymentsError with status 422
    await assert.rejects(
      () => client.createPaymentIntent({ amountVnd: 99000, idempotencyKey: "sdk-idem-1" }),
      (err) => err instanceof NeoVietPaymentsError && err.status === 422
    );

    const fetched = await client.getPaymentIntent(pi1.id);
    assert.equal(fetched.id, pi1.id);

    const pi2 = await client.createPaymentIntent({ amountVnd: 45000 });
    const listed = await client.listPaymentIntents({ limit: 10 });
    assert.equal(listed.data.length, 2);

    const cancelled = await client.cancelPaymentIntent(pi2.id);
    assert.equal(cancelled.status, "CANCELLED");

    // Send unmatched webhook, then reconcile + manual match via SDK
    const whRes = await fetch(`${baseUrl}/api/v1/webhooks/sepay/${merchantId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Apikey ${webhookSecret}` },
      body: JSON.stringify({ id: 77701, transferType: "in", accountNumber: "1903000111222", bankBin: "970407", transferAmount: 85000, content: "NO CODE" })
    });
    const whJson = await whRes.json();
    assert.equal(whJson.matchStatus, "UNMATCHED");

    const recon = await client.getReconciliation();
    assert.equal(recon.unmatchedEvents.length, 1);

    const matched = await client.matchUnmatchedEvent(whJson.bankEventId, {
      paymentIntentId: pi1.id,
      reason: "Matched via SDK"
    });
    assert.equal(matched.paymentIntent.status, "PAID");
  });

  it("verifyWebhook validates HMAC-SHA256 + timestamp tolerance and Authorization: Apikey", () => {
    const secret = "whsec_test_sdk_secret_123456";
    const rawBody = Buffer.from('{"id":42,"transferAmount":50000,"transferType":"in"}', "utf8");
    const nowMs = 1765490000000;
    const ts = Math.floor(nowMs / 1000);
    const sig = `sha256=${crypto.createHmac("sha256", secret).update(`${ts}.${rawBody.toString("utf8")}`).digest("hex")}`;

    // Valid HMAC
    assert.deepEqual(
      verifyWebhook({
        rawBody,
        headers: { "X-SePay-Signature": sig, "X-SePay-Timestamp": String(ts) },
        secret,
        nowMs
      }),
      { ok: true, method: "HMAC" }
    );

    // Tampered body
    assert.equal(
      verifyWebhook({
        rawBody: Buffer.from('{"id":42,"transferAmount":99999,"transferType":"in"}', "utf8"),
        headers: { "X-SePay-Signature": sig, "X-SePay-Timestamp": String(ts) },
        secret,
        nowMs
      }).ok,
      false
    );

    // Expired timestamp
    assert.equal(
      verifyWebhook({
        rawBody,
        headers: { "X-SePay-Signature": sig, "X-SePay-Timestamp": String(ts - 301) },
        secret,
        nowMs
      }).ok,
      false
    );

    // Valid Apikey
    assert.deepEqual(
      verifyWebhook({
        rawBody,
        headers: { Authorization: `Apikey ${secret}` },
        secret
      }),
      { ok: true, method: "APIKEY" }
    );

    // Invalid Apikey
    assert.equal(
      verifyWebhook({
        rawBody,
        headers: { Authorization: "Apikey bad_secret" },
        secret
      }).ok,
      false
    );
  });
});
