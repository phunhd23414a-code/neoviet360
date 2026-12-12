const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-payments-v1";
process.env.PAYMENTS_ENCRYPTION_KEY = "test-payments-encryption-key-32-chars-min";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const { _resetIdempotencyCache } = require("../../neoviet360-backend/src/utils/idempotency");
const { computeSepaySignature } = require("../../neoviet360-backend/src/payments/crypto");
const { verifyVietQrCrc } = require("../../neoviet360-backend/src/payments/vietqr");
const app = require("../../neoviet360-backend/src/app");
const { createFakePaymentsPrisma } = require("./fakePrisma");

function signJwt(userId) {
  return jwt.sign(
    { typ: "access", sub: userId, email: `${userId}@shop.vn`, name: "Shop Owner" },
    process.env.JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );
}

function sendReq(server, { method = "GET", path, headers = {}, body = undefined, rawBody = undefined }) {
  return new Promise((resolve, reject) => {
    const payloadBuf =
      rawBody !== undefined
        ? Buffer.isBuffer(rawBody)
          ? rawBody
          : Buffer.from(String(rawBody), "utf8")
        : body !== undefined
          ? Buffer.from(JSON.stringify(body), "utf8")
          : null;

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

describe("VietQR Payments v1 API, SePay Webhook, Reconciliation & Concurrency", () => {
  let server;
  let fakeDb;
  let restorePrisma;
  const userId = "user-shop-1";
  const userToken = signJwt(userId);
  let passwordHash;

  before(async () => {
    passwordHash = await bcrypt.hash("ShopSecret@2026", 10);
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
  });

  after(async () => {
    if (restorePrisma) restorePrisma();
    delete process.env.PAYMENTS_SIMULATOR;
    resetDbHealthCache();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    if (restorePrisma) restorePrisma();
    delete process.env.PAYMENTS_SIMULATOR;
    resetDbHealthCache();
    _resetIdempotencyCache();
    fakeDb = createFakePaymentsPrisma();
    fakeDb.seedUser({
      id: userId,
      email: `${userId}@shop.vn`,
      name: "Shop Owner",
      passwordHash,
      provider: "LOCAL",
      kycStatus: "VERIFIED",
      createdAt: new Date()
    });
    restorePrisma = fakeDb.installOn(prisma);
  });

  async function setupMerchantAndApiKey() {
    const mRes = await sendReq(server, {
      method: "PUT",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${userToken}` },
      body: {
        name: "Cà Phê Phố Cổ",
        bankBin: "970436",
        accountNumber: "1017588888",
        accountName: "NGUYEN VAN SHOP"
      }
    });
    assert.equal(mRes.status, 201);
    assert.ok(mRes.json.webhookSecret.startsWith("whsec_"));

    const kRes = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/api-keys",
      headers: { Authorization: `Bearer ${userToken}` },
      body: { name: "POS Main" }
    });
    assert.equal(kRes.status, 201);
    assert.ok(kRes.json.rawKey.startsWith("nv_live_"));

    return {
      merchant: mRes.json.merchant,
      webhookSecret: mRes.json.webhookSecret,
      apiKey: kRes.json.rawKey,
      apiKeyId: kRes.json.apiKey.id
    };
  }

  it("enforces API key auth, scopes, revocation, integer VND, idempotency (incl. 422), cursor pagination, and cancel", async () => {
    const { apiKey, apiKeyId } = await setupMerchantAndApiKey();

    // JWT cannot call API-key endpoint
    const jwtRejected = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${userToken}`, "Idempotency-Key": "k-jwt" },
      body: { amountVnd: 50000 }
    });
    assert.equal(jwtRejected.status, 401);

    // Missing Idempotency-Key -> 400
    const noIdem = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: { amountVnd: 50000 }
    });
    assert.equal(noIdem.status, 400);

    // Non-integer VND -> 400
    for (const badAmt of [0, -5000, 12345.5, "50000.25", "abc"]) {
      const badRes = await sendReq(server, {
        method: "POST",
        path: "/api/v1/payment-intents",
        headers: { Authorization: `Bearer ${apiKey}`, "Idempotency-Key": `bad-${String(badAmt)}` },
        body: { amountVnd: badAmt }
      });
      assert.equal(badRes.status, 400, `Expected 400 for amountVnd=${badAmt}`);
    }

    // Create payment intent -> 201 with valid VietQR payload + inline SVG
    const create1 = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${apiKey}`, "Idempotency-Key": "pi-order-1" },
      body: { amountVnd: 120000, description: "Đơn 1", metadata: { orderId: "ORD-1" } }
    });
    assert.equal(create1.status, 201);
    assert.equal(create1.json.amountVnd, 120000);
    assert.equal(create1.json.status, "CREATED");
    assert.ok(/^NV[A-Z0-9]{10}$/.test(create1.json.referenceCode));
    assert.equal(verifyVietQrCrc(create1.json.qrPayload), true);
    assert.ok(create1.json.qrSvg.startsWith("<svg "));

    // Replay same key + same body -> 201 with Idempotency-Replayed: true
    const replay1 = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${apiKey}`, "Idempotency-Key": "pi-order-1" },
      body: { description: "Đơn 1", amountVnd: 120000, metadata: { orderId: "ORD-1" } }
    });
    assert.equal(replay1.status, 201);
    assert.equal(replay1.headers["idempotency-replayed"], "true");
    assert.equal(replay1.json.id, create1.json.id);

    // Same key + different body -> 422!
    const mismatch1 = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${apiKey}`, "Idempotency-Key": "pi-order-1" },
      body: { amountVnd: 150000, description: "Đơn 1" }
    });
    assert.equal(mismatch1.status, 422);

    // Create 2 more intents for cursor pagination test
    const create2 = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${apiKey}`, "Idempotency-Key": "pi-order-2" },
      body: { amountVnd: 50000 }
    });
    const create3 = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${apiKey}`, "Idempotency-Key": "pi-order-3" },
      body: { amountVnd: 75000 }
    });
    assert.equal(create2.status, 201);
    assert.equal(create3.status, 201);

    // Cursor pagination: limit=2 -> page 1 has 2 items + nextCursor; page 2 has 1 item + hasMore=false
    const page1 = await sendReq(server, {
      method: "GET",
      path: "/api/v1/payment-intents?limit=2",
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    assert.equal(page1.status, 200);
    assert.equal(page1.json.data.length, 2);
    assert.equal(page1.json.hasMore, true);
    assert.ok(page1.json.nextCursor);

    const page2 = await sendReq(server, {
      method: "GET",
      path: `/api/v1/payment-intents?limit=2&cursor=${encodeURIComponent(page1.json.nextCursor)}`,
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    assert.equal(page2.status, 200);
    assert.equal(page2.json.data.length, 1);
    assert.equal(page2.json.hasMore, false);
    const seenIds = new Set([...page1.json.data, ...page2.json.data].map((i) => i.id));
    assert.equal(seenIds.size, 3);

    // Cancel intent 2
    const cancelRes = await sendReq(server, {
      method: "POST",
      path: `/api/v1/payment-intents/${create2.json.id}/cancel`,
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {}
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.status, "CANCELLED");

    // Read-only API key cannot create intent (403)
    const roKeyRes = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/api-keys",
      headers: { Authorization: `Bearer ${userToken}` },
      body: { name: "ReadOnly", scopes: ["payment_intents:read"] }
    });
    const forbidden = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${roKeyRes.json.rawKey}`, "Idempotency-Key": "ro-1" },
      body: { amountVnd: 10000 }
    });
    assert.equal(forbidden.status, 403);

    // Revoke main key -> subsequent request gets 401
    const revokeRes = await sendReq(server, {
      method: "DELETE",
      path: `/api/v1/merchants/me/api-keys/${apiKeyId}`,
      headers: { Authorization: `Bearer ${userToken}` }
    });
    assert.equal(revokeRes.status, 200);
    const afterRevoke = await sendReq(server, {
      method: "GET",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    assert.equal(afterRevoke.status, 401);
  });

  it("verifies SePay HMAC-SHA256 on RAW body + timestamp tolerance + Authorization: Apikey, and handles all webhook edge cases", async () => {
    const { merchant, webhookSecret, apiKey } = await setupMerchantAndApiKey();
    const webhookPath = `/api/v1/webhooks/sepay/${merchant.id}`;

    const createIntent = async (amountVnd, key, expiresInSeconds = 900) => {
      const r = await sendReq(server, {
        method: "POST",
        path: "/api/v1/payment-intents",
        headers: { Authorization: `Bearer ${apiKey}`, "Idempotency-Key": key },
        body: { amountVnd, expiresInSeconds }
      });
      assert.equal(r.status, 201);
      return r.json;
    };

    const intentExact = await createIntent(100000, "idem-exact");
    const intentPartial = await createIntent(100000, "idem-partial");
    const intentOver = await createIntent(80000, "idem-over");
    const intentExpired = await createIntent(60000, "idem-expired");

    // Force intentExpired to have already expired 10 minutes ago
    const st = fakeDb.getState();
    st.paymentIntents.get(intentExpired.id).expiresAt = new Date(Date.now() - 10 * 60 * 1000);

    // 1. Missing auth -> 401
    const noAuth = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      body: { id: 1, accountNumber: "1017588888", bankBin: "970436", transferAmount: 100000, transferType: "in", content: intentExact.referenceCode }
    });
    assert.equal(noAuth.status, 401);

    // 2. Expired HMAC timestamp (>300s) -> 401 (anti-replay)
    const oldTs = Math.floor(Date.now() / 1000) - 600;
    const rawExact = `{  "id": 1001, "transferType": "in", "accountNumber": "1017588888", "bankBin": "970436", "transferAmount": 100000, "content": "${intentExact.referenceCode} chuyen khoan"  }`;
    const staleSig = computeSepaySignature(oldTs, rawExact, webhookSecret);
    const staleRes = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { "X-SePay-Signature": staleSig, "X-SePay-Timestamp": String(oldTs) },
      rawBody: rawExact
    });
    assert.equal(staleRes.status, 401);

    // 3. Valid HMAC-SHA256 on RAW body with non-standard whitespace -> 200 {"success": true}
    const nowTs = Math.floor(Date.now() / 1000);
    const validSig = computeSepaySignature(nowTs, rawExact, webhookSecret);
    const exactRes = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { "X-SePay-Signature": validSig, "X-SePay-Timestamp": String(nowTs) },
      rawBody: rawExact
    });
    assert.equal(exactRes.status, 200);
    assert.equal(exactRes.json.success, true);
    assert.equal(exactRes.json.intentStatus, "PAID");

    // 4. Tampered raw body with same signature -> 401
    const tamperedRaw = rawExact.replace("100000", "999999");
    const tamperedRes = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { "X-SePay-Signature": validSig, "X-SePay-Timestamp": String(nowTs) },
      rawBody: tamperedRaw
    });
    assert.equal(tamperedRes.status, 401);

    // 5. Authorization: Apikey mode (wrong key -> 401, right key -> 200)
    const badApikey = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { Authorization: "Apikey wrong_secret" },
      body: { id: 1002, transferType: "in", accountNumber: "1017588888", bankBin: "970436", transferAmount: 40000, content: intentPartial.referenceCode }
    });
    assert.equal(badApikey.status, 401);

    // Out-of-order partial payments: 2nd partial arrives first (40k), 1st partial arrives second (60k) -> PAID!
    const part1 = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { Authorization: `Apikey ${webhookSecret}` },
      body: {
        id: 1002,
        transferType: "in",
        accountNumber: "1017588888", bankBin: "970436", transferAmount: 40000,
        transactionDate: "2026-12-12 00:05:00",
        content: `TT ${intentPartial.referenceCode}`
      }
    });
    assert.equal(part1.status, 200);
    assert.equal(part1.json.intentStatus, "UNDERPAID");

    const part2 = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { Authorization: `Apikey ${webhookSecret}` },
      body: {
        id: 1003,
        transferType: "in",
        accountNumber: "1017588888", bankBin: "970436", transferAmount: 60000,
        transactionDate: "2026-12-12 00:01:00",
        content: `TT ${intentPartial.referenceCode}`
      }
    });
    assert.equal(part2.status, 200);
    assert.equal(part2.json.intentStatus, "PAID");

    // 6. Overpayment (95k for 80k intent -> OVERPAID; 80k revenue + 15k overpayment liability)
    const overRes = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { Authorization: `Apikey ${webhookSecret}` },
      body: { id: 1004, transferType: "in", accountNumber: "1017588888", bankBin: "970436", transferAmount: 95000, content: intentOver.referenceCode }
    });
    assert.equal(overRes.status, 200);
    assert.equal(overRes.json.intentStatus, "OVERPAID");

    // 7. Late payment after expiry -> LATE_UNMATCHED (goes to unmatched queue)
    const lateRes = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { Authorization: `Apikey ${webhookSecret}` },
      body: { id: 1005, transferType: "in", accountNumber: "1017588888", bankBin: "970436", transferAmount: 60000, content: intentExpired.referenceCode }
    });
    assert.equal(lateRes.status, 200);
    assert.equal(lateRes.json.matchStatus, "LATE_UNMATCHED");
    assert.equal(lateRes.json.matchedIntentId, null);

    // 8. Unknown reference -> UNMATCHED
    const unkRes = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { Authorization: `Apikey ${webhookSecret}` },
      body: { id: 1006, transferType: "in", accountNumber: "1017588888", bankBin: "970436", transferAmount: 35000, content: "KHACH CHUYEN TIEN CA PHE" }
    });
    assert.equal(unkRes.status, 200);
    assert.equal(unkRes.json.matchStatus, "UNMATCHED");

    // 9. Outgoing transfer -> IGNORED_OUTGOING (no ledger entry)
    const ledgerCountBeforeOut = fakeDb.getState().ledgerEntries.size;
    const outRes = await sendReq(server, {
      method: "POST",
      path: webhookPath,
      headers: { Authorization: `Apikey ${webhookSecret}` },
      body: { id: 1007, transferType: "out", accountNumber: "1017588888", bankBin: "970436", transferAmount: 500000, content: "RUT TIEN MAT" }
    });
    assert.equal(outRes.status, 200);
    assert.equal(outRes.json.ignored, true);
    assert.equal(fakeDb.getState().ledgerEntries.size, ledgerCountBeforeOut);

    // 10. Reconciliation + Audited Manual Match
    const reconBefore = await sendReq(server, {
      method: "GET",
      path: "/api/v1/reconciliation",
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    assert.equal(reconBefore.status, 200);
    assert.equal(reconBefore.json.checks.ledgerBalanced, true);
    assert.equal(reconBefore.json.checks.openUnmatchedCount, 2);
    assert.equal(reconBefore.json.ledger.cumulative.accounts.BANK_INFLOW.displayBalanceVnd, 390000);
    assert.equal(reconBefore.json.ledger.cumulative.accounts.SALES_REVENUE.displayBalanceVnd, 280000);
    assert.equal(reconBefore.json.ledger.cumulative.accounts.OVERPAYMENT_LIABILITY.displayBalanceVnd, 15000);
    assert.equal(reconBefore.json.ledger.cumulative.accounts.UNMATCHED_SUSPENSE.displayBalanceVnd, 95000);

    // Manually match the late 60k payment to intentExpired (audited!)
    const matchRes = await sendReq(server, {
      method: "POST",
      path: `/api/v1/reconciliation/unmatched/${lateRes.json.bankEventId}/match`,
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {
        paymentIntentId: intentExpired.id,
        reason: "Khách xác nhận chuyển trễ 2 phút, chủ quán đồng ý giao hàng"
      }
    });
    assert.equal(matchRes.status, 200);
    assert.equal(matchRes.json.paymentIntent.status, "PAID");
    assert.equal(matchRes.json.bankEvent.matchStatus, "MANUALLY_MATCHED");
    assert.ok(matchRes.json.bankEvent.matchedByUserId);

    const reconAfter = await sendReq(server, {
      method: "GET",
      path: "/api/v1/reconciliation",
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    assert.equal(reconAfter.json.checks.ledgerBalanced, true);
    assert.equal(reconAfter.json.checks.openUnmatchedCount, 1);
    assert.equal(reconAfter.json.ledger.cumulative.accounts.SALES_REVENUE.displayBalanceVnd, 340000);
    assert.equal(reconAfter.json.ledger.cumulative.accounts.UNMATCHED_SUSPENSE.displayBalanceVnd, 35000);
  });

  it("handles concurrent duplicate webhooks without double-crediting or double-posting ledger entries", async () => {
    const { merchant, webhookSecret, apiKey } = await setupMerchantAndApiKey();
    const webhookPath = `/api/v1/webhooks/sepay/${merchant.id}`;

    const created = await sendReq(server, {
      method: "POST",
      path: "/api/v1/payment-intents",
      headers: { Authorization: `Bearer ${apiKey}`, "Idempotency-Key": "pi-race-1" },
      body: { amountVnd: 200000 }
    });
    assert.equal(created.status, 201);

    const payload = {
      id: 999888,
      transferType: "in",
      accountNumber: "1017588888", bankBin: "970436", transferAmount: 200000,
      content: `${created.json.referenceCode} race test`
    };

    // Fire 10 identical webhooks concurrently
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        sendReq(server, {
          method: "POST",
          path: webhookPath,
          headers: { Authorization: `Apikey ${webhookSecret}` },
          body: payload
        })
      )
    );

    for (const r of responses) {
      assert.equal(r.status, 200);
      assert.equal(r.json.success, true);
    }

    const nonDupes = responses.filter((r) => !r.json.duplicate);
    const dupes = responses.filter((r) => r.json.duplicate);
    assert.equal(nonDupes.length, 1, "Exactly one webhook delivery must commit");
    assert.equal(dupes.length, 9, "All other concurrent deliveries must report duplicate=true");

    const intentAfter = await sendReq(server, {
      method: "GET",
      path: `/api/v1/payment-intents/${created.json.id}`,
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    assert.equal(intentAfter.json.receivedAmountVnd, 200000);
    assert.equal(intentAfter.json.status, "PAID");
    assert.equal(fakeDb.getState().bankEvents.size, 1);
    assert.equal(fakeDb.getState().ledgerEntries.size, 1);
  });

  it("returns 503 PAYMENTS_NOT_ACTIVATED cleanly when payment tables are missing in DB", async () => {
    restorePrisma();
    fakeDb = createFakePaymentsPrisma({ tablesMissing: true });
    fakeDb.seedUser({
      id: userId,
      email: `${userId}@shop.vn`,
      name: "Shop Owner",
      passwordHash,
      provider: "LOCAL",
      kycStatus: "VERIFIED",
      createdAt: new Date()
    });
    restorePrisma = fakeDb.installOn(prisma);

    const res = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${userToken}` }
    });
    assert.equal(res.status, 503);
    assert.equal(res.json.code, "PAYMENTS_NOT_ACTIVATED");
  });

  it("gates the simulator endpoint behind PAYMENTS_SIMULATOR=1 and verifies password via /api/auth/verify-password", async () => {
    await setupMerchantAndApiKey();

    // Simulator disabled by default -> 404
    const simOff = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/simulate-bank-event",
      headers: { Authorization: `Bearer ${userToken}` },
      body: { amountVnd: 50000, content: "TEST" }
    });
    assert.equal(simOff.status, 404);

    // Real merchants cannot simulate even when the flag is enabled
    process.env.PAYMENTS_SIMULATOR = "1";
    const simOn = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/simulate-bank-event",
      headers: { Authorization: `Bearer ${userToken}` },
      body: { amountVnd: 50000, content: "TEST SIM" }
    });
    assert.equal(simOn.status, 403);
    assert.equal(fakeDb.getState().ledgerEntries.size, 0);

    // Password re-confirmation endpoint
    const badPw = await sendReq(server, {
      method: "POST",
      path: "/api/auth/verify-password",
      headers: { Authorization: `Bearer ${userToken}` },
      body: { password: "WrongPassword!" }
    });
    assert.equal(badPw.status, 401);

    const okPw = await sendReq(server, {
      method: "POST",
      path: "/api/auth/verify-password",
      headers: { Authorization: `Bearer ${userToken}` },
      body: { password: "ShopSecret@2026" }
    });
    assert.equal(okPw.status, 200);
    assert.equal(okPw.json.verified, true);
  });
});
