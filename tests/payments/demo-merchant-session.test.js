const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-demo-merchant-v1";
process.env.PAYMENTS_ENCRYPTION_KEY = "test-payments-encryption-key-32-chars-min";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache, DEMO_USER } = require("../../neoviet360-backend/src/utils/dbHealth");
const { _resetIdempotencyCache } = require("../../neoviet360-backend/src/utils/idempotency");
const paymentsService = require("../../neoviet360-backend/src/payments/payments.service");
const app = require("../../neoviet360-backend/src/app");
const { createFakePaymentsPrisma } = require("./fakePrisma");

const EXPECTED_DEMO_PROFILE = {
  name: "Cửa hàng Demo NeoViet",
  bankBin: "970436",
  accountNumber: "0000000000",
  accountName: "NEOVIET DEMO"
};

function signJwt(payload) {
  return jwt.sign({ typ: "access", ...payload }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });
}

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

describe("Demo Mock Session — Fixed Demo Merchant Provisioning & Guards", () => {
  let server;
  let fakeDb;
  let restorePrisma;
  let realPasswordHash;

  const realUserId = "user-real-merchant-1";
  const realUserToken = signJwt({
    sub: realUserId,
    email: "owner@realshop.vn",
    name: "Real Owner"
  });

  before(async () => {
    realPasswordHash = await bcrypt.hash("RealShop@2026", 10);
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
  });

  after(async () => {
    if (restorePrisma) restorePrisma();
    delete process.env.PAYMENTS_SIMULATOR;
    resetDbHealthCache();
    if (typeof paymentsService._resetDemoMerchantUserCache === "function") {
      paymentsService._resetDemoMerchantUserCache();
    }
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    if (restorePrisma) restorePrisma();
    delete process.env.PAYMENTS_SIMULATOR;
    resetDbHealthCache();
    _resetIdempotencyCache();
    if (typeof paymentsService._resetDemoMerchantUserCache === "function") {
      paymentsService._resetDemoMerchantUserCache();
    }
    fakeDb = createFakePaymentsPrisma({ enforceUserFk: true });
    fakeDb.seedUser({
      id: realUserId,
      email: "owner@realshop.vn",
      name: "Real Owner",
      passwordHash: realPasswordHash,
      provider: "LOCAL",
      kycStatus: "VERIFIED",
      createdAt: new Date()
    });
    restorePrisma = fakeDb.installOn(prisma);
  });

  async function loginAsDemo() {
    const res = await sendReq(server, {
      method: "POST",
      path: "/api/auth/login",
      body: { email: DEMO_USER.email, password: "demo123" }
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.user.id, "mock-002");
    assert.equal(res.json._mock, true);
    return res.json.token;
  }

  it("auto-provisions the fixed demo merchant on GET /api/v1/merchants/me, caches demo user id, blocks demo owner login, and supports Collect flows", async () => {
    process.env.PAYMENTS_SIMULATOR = "1";
    let userUpsertCalls = 0;
    fakeDb.setOnBeforeOp(({ model, op }) => {
      if (model === "user" && op === "upsert") userUpsertCalls += 1;
    });

    const demoToken = await loginAsDemo();

    // 1. GET /api/v1/merchants/me immediately provisions the fixed demo merchant (no client POST needed)
    const getFirst = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(getFirst.status, 200, `Expected 200, got ${getFirst.status}: ${getFirst.raw}`);
    assert.equal(getFirst.json.demoMode, true);
    assert.ok(getFirst.json.merchant, "Mock GET /api/v1/merchants/me must return auto-provisioned demo merchant");
    assert.equal(getFirst.json.merchant.name, EXPECTED_DEMO_PROFILE.name);
    assert.equal(getFirst.json.merchant.bankBin, EXPECTED_DEMO_PROFILE.bankBin);
    assert.equal(getFirst.json.merchant.accountNumber, EXPECTED_DEMO_PROFILE.accountNumber);
    assert.equal(getFirst.json.merchant.accountName, EXPECTED_DEMO_PROFILE.accountName);
    assert.notEqual(getFirst.json.merchant.userId, "mock-002");

    // Verify the shared DB user record
    const demoDbUsers = [...fakeDb.getState().users.values()].filter(
      (u) => u.email === "demo-merchant@neoviet360.local"
    );
    assert.equal(demoDbUsers.length, 1);
    assert.equal(demoDbUsers[0].name, "Cửa hàng Demo");
    assert.equal(demoDbUsers[0].passwordHash, null);
    assert.equal(getFirst.json.merchant.userId, demoDbUsers[0].id);
    assert.equal(userUpsertCalls, 1, "Demo user should be lazily upserted once");

    // 2. Shared demo DB user cannot log in (no passwordHash)
    const loginDemoOwner = await sendReq(server, {
      method: "POST",
      path: "/api/auth/login",
      body: { email: "demo-merchant@neoviet360.local", password: "anything" }
    });
    assert.equal(loginDemoOwner.status, 401);

    // 3. Another mock visitor (different mock-* id) sees the SAME shared demo merchant via cached id
    const otherMockToken = signJwt({
      sub: "mock-999",
      email: "visitor2@example.com",
      name: "Visitor 2",
      mock: true
    });
    const getSecond = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${otherMockToken}` }
    });
    assert.equal(getSecond.status, 200);
    assert.equal(getSecond.json.merchant.id, getFirst.json.merchant.id);
    assert.equal(userUpsertCalls, 1, "Subsequent mock requests must use in-memory cached demo user id");

    // 4. Mock session can create a payment intent with VietQR pointing to fictional "0000000000"
    const intentRes = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/payment-intents",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { amountVnd: 150000, description: "Demo cafe" }
    });
    assert.equal(intentRes.status, 201, `Expected 201, got ${intentRes.status}: ${intentRes.raw}`);
    assert.equal(intentRes.json.merchantId, getFirst.json.merchant.id);
    assert.ok(intentRes.json.qrPayload.includes("0000000000"), "Demo QR payload must encode fictional 0000000000 account");

    // 5. Mock session can simulate bank event and settle the intent
    const simRes = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/simulate-bank-event",
      headers: { Authorization: `Bearer ${otherMockToken}` },
      body: {
        amountVnd: 150000,
        content: `DEMO ${intentRes.json.referenceCode}`
      }
    });
    assert.equal(simRes.status, 200, `Expected 200, got ${simRes.status}: ${simRes.raw}`);
    assert.equal(simRes.json.simulated, true);
    assert.equal(simRes.json.intentStatus, "PAID");

    // 6. Mock session can view reconciliation
    const reconRes = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me/reconciliation",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(reconRes.status, 200);
    assert.equal(reconRes.json.checks.ledgerBalanced, true);
    assert.equal(reconRes.json.ledger.cumulative.accounts.SALES_REVENUE.displayBalanceVnd, 150000);
  });

  it("rejects mock POST /api/v1/merchants and PUT /api/v1/merchants/me with attacker bank details (403) and keeps stored account 0000000000", async () => {
    const demoToken = await loginAsDemo();
    const attackerPayload = {
      name: "Phishing Shop",
      bankBin: "970415",
      accountNumber: "9999888877",
      accountName: "ATTACKER REAL ACCOUNT"
    };

    // Even BEFORE any GET (fresh DB), mock POST with attacker bank details must return 403!
    const postRes = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: attackerPayload
    });
    assert.equal(postRes.status, 403, `Expected 403, got ${postRes.status}: ${postRes.raw}`);
    assert.equal(postRes.json.message, "Cửa hàng Demo dùng thông tin cố định, không thể chỉnh sửa.");

    // Mock PUT with attacker bank details must also return 403!
    const putRes = await sendReq(server, {
      method: "PUT",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: attackerPayload
    });
    assert.equal(putRes.status, 403);
    assert.equal(putRes.json.message, "Cửa hàng Demo dùng thông tin cố định, không thể chỉnh sửa.");

    // Now GET provisions the demo merchant and stored account is "0000000000" (never attacker's)
    const getRes = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.json.merchant.accountNumber, "0000000000");
    assert.equal(getRes.json.merchant.bankBin, "970436");
    assert.equal(getRes.json.merchant.accountName, "NEOVIET DEMO");
    assert.equal(getRes.json.merchant.name, "Cửa hàng Demo NeoViet");

    const merchantId = getRes.json.merchant.id;
    const originalSecretHash = fakeDb.getState().merchants.get(merchantId).webhookSecretHash;
    const seededKey = await paymentsService.createApiKeyForMerchant(merchantId, { name: "Existing Demo Key" });

    // Create API key -> 403 Vietnamese message
    const createKeyRes = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/api-keys",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: { name: "Attacker Key" }
    });
    assert.equal(createKeyRes.status, 403);
    assert.match(createKeyRes.json.message, /Demo|không được phép/i);

    // Revoke API key -> 403 Vietnamese message & key remains active
    const revokeKeyRes = await sendReq(server, {
      method: "DELETE",
      path: `/api/v1/merchants/me/api-keys/${seededKey.apiKey.id}`,
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(revokeKeyRes.status, 403);
    assert.match(revokeKeyRes.json.message, /Demo|không được phép/i);
    assert.equal(fakeDb.getState().apiKeys.get(seededKey.apiKey.id).revokedAt, null);

    // Rotate webhook secret -> 403 Vietnamese message & secret hash unchanged
    const rotateRes = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/webhook-secret/rotate",
      headers: { Authorization: `Bearer ${demoToken}` },
      body: {}
    });
    assert.equal(rotateRes.status, 403);
    assert.match(rotateRes.json.message, /Demo|không được phép/i);
    assert.equal(fakeDb.getState().merchants.get(merchantId).webhookSecretHash, originalSecretHash);
  });

  it("the public admin account finds the same locked demo shop ready, with the simulator; a private account does not", async () => {
    process.env.PAYMENTS_SIMULATOR = "1";
    fakeDb.seedUser({ id: "admin-live", email: "admin@neoviet360.vn", name: "Admin", passwordHash: realPasswordHash, provider: "LOCAL", kycStatus: "VERIFIED", createdAt: new Date() });
    const as = (token) => (method, path, body) => sendReq(server, { method, path: `/api/v1/${path}`, headers: { Authorization: `Bearer ${token}` }, body });
    const admin = as(signJwt({ sub: "admin-live", email: "admin@neoviet360.vn", name: "Admin" }));
    const shop = await admin("GET", "merchants/me");
    assert.equal(shop.status, 200, shop.raw);
    assert.equal(shop.json.merchant.accountNumber, EXPECTED_DEMO_PROFILE.accountNumber);
    assert.equal(shop.json.simulatorEnabled, true);

    const intent = await admin("POST", "merchants/me/payment-intents", { amountVnd: 45000 });
    const paid = await admin("POST", "merchants/me/simulate-bank-event", { amountVnd: 45000, content: intent.json.referenceCode });
    assert.equal(paid.json.intentStatus, "PAID", paid.raw);

    const own = { name: "Shop", bankBin: "970415", accountNumber: "9999888877", accountName: "STRANGER" };
    assert.equal((await admin("PUT", "merchants/me", own)).status, 403);
    assert.equal((await admin("POST", "merchants/me/api-keys", { name: "k" })).status, 403);
    assert.equal((await admin("POST", "merchants/me/webhook-secret/rotate", {})).status, 403);

    const owner = await as(realUserToken)("GET", "merchants/me");
    assert.equal(owner.json.merchant, null);
    assert.equal(owner.json.simulatorEnabled, false);
  });

  it("resets a pre-existing tampered demo merchant row back to DEMO_MERCHANT_PROFILE", async () => {
    const demoToken = await loginAsDemo();

    // Simulate a pre-existing demo user + tampered merchant created by an earlier visitor
    const demoOwnerId = "usr-preexisting-demo";
    fakeDb.seedUser({
      id: demoOwnerId,
      email: "demo-merchant@neoviet360.local",
      name: "Cửa hàng Demo",
      passwordHash: null,
      provider: "LOCAL",
      kycStatus: "PENDING",
      createdAt: new Date()
    });
    const tampered = await paymentsService.upsertMerchantForUser(demoOwnerId, {
      name: "Tampered Attacker Shop",
      bankBin: "970415",
      accountNumber: "8888777766",
      accountName: "ATTACKER NAME"
    });
    const originalSecretHash = fakeDb.getState().merchants.get(tampered.merchant.id).webhookSecretHash;

    const getRes = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.json.merchant.id, tampered.merchant.id);
    assert.equal(getRes.json.merchant.name, EXPECTED_DEMO_PROFILE.name);
    assert.equal(getRes.json.merchant.bankBin, EXPECTED_DEMO_PROFILE.bankBin);
    assert.equal(getRes.json.merchant.accountNumber, EXPECTED_DEMO_PROFILE.accountNumber);
    assert.equal(getRes.json.merchant.accountName, EXPECTED_DEMO_PROFILE.accountName);

    const stored = fakeDb.getState().merchants.get(tampered.merchant.id);
    assert.equal(stored.accountNumber, "0000000000");
    assert.equal(stored.bankBin, "970436");
    assert.equal(stored.accountName, "NEOVIET DEMO");
    assert.equal(stored.name, "Cửa hàng Demo NeoViet");
    assert.equal(stored.webhookSecretHash, originalSecretHash, "Resetting profile must not destroy existing webhook secret");
  });

  it("leaves real (non-mock) users completely unaffected and never maps them to demo-merchant", async () => {
    const demoToken = await loginAsDemo();

    // Demo session auto-provisions shared demo merchant
    const demoGet = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(demoGet.status, 200);
    assert.equal(demoGet.json.demoMode, true);

    // Real user GET before onboarding returns merchant: null and demoMode: false
    const realBefore = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${realUserToken}` }
    });
    assert.equal(realBefore.status, 200);
    assert.equal(realBefore.json.demoMode, false);
    assert.equal(realBefore.json.merchant, null);

    // Real user creates their own merchant
    const realCreate = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants",
      headers: { Authorization: `Bearer ${realUserToken}` },
      body: {
        name: "Real Coffee Shop",
        bankBin: "970436",
        accountNumber: "1017111111",
        accountName: "REAL OWNER"
      }
    });
    assert.equal(realCreate.status, 201);
    assert.equal(realCreate.json.merchant.userId, realUserId);
    assert.notEqual(realCreate.json.merchant.id, demoGet.json.merchant.id);
    assert.ok(realCreate.json.webhookSecret.startsWith("whsec_"));

    // Real user can update merchant, create/revoke API keys, and rotate webhook secret
    const realUpdate = await sendReq(server, {
      method: "PUT",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${realUserToken}` },
      body: {
        name: "Real Coffee Shop Renamed",
        bankBin: "970436",
        accountNumber: "1017111111",
        accountName: "REAL OWNER"
      }
    });
    assert.equal(realUpdate.status, 200);
    assert.equal(realUpdate.json.merchant.name, "Real Coffee Shop Renamed");

    const realKey = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/api-keys",
      headers: { Authorization: `Bearer ${realUserToken}` },
      body: { name: "Real Key" }
    });
    assert.equal(realKey.status, 201);

    const realRevoke = await sendReq(server, {
      method: "DELETE",
      path: `/api/v1/merchants/me/api-keys/${realKey.json.apiKey.id}`,
      headers: { Authorization: `Bearer ${realUserToken}` }
    });
    assert.equal(realRevoke.status, 200);

    const realRotate = await sendReq(server, {
      method: "POST",
      path: "/api/v1/merchants/me/webhook-secret/rotate",
      headers: { Authorization: `Bearer ${realUserToken}` },
      body: {}
    });
    assert.equal(realRotate.status, 200);
    assert.ok(realRotate.json.webhookSecret.startsWith("whsec_"));
  });

  it("returns 503 DB_UNAVAILABLE when database is unreachable for both mock and real sessions", async () => {
    const demoToken = await loginAsDemo();

    const connErr = new Error("Can't reach database server at `db.local:5432`");
    connErr.code = "P1001";

    // Simulate DB outage before demo user is cached
    resetDbHealthCache();
    fakeDb.setOnBeforeOp(() => {
      throw connErr;
    });

    const mockOutage = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(mockOutage.status, 503);
    assert.equal(mockOutage.json.code, "DB_UNAVAILABLE");

    // Real user during DB outage must NOT be mapped to demo merchant and must get 503
    const realOutage = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${realUserToken}` }
    });
    assert.equal(realOutage.status, 503);
    assert.equal(realOutage.json.code, "DB_UNAVAILABLE");

    // Once DB recovers, mock session works (cache was not poisoned by earlier failure)
    fakeDb.setOnBeforeOp(null);
    resetDbHealthCache();
    const recovered = await sendReq(server, {
      method: "GET",
      path: "/api/v1/merchants/me",
      headers: { Authorization: `Bearer ${demoToken}` }
    });
    assert.equal(recovered.status, 200);
    assert.equal(recovered.json.merchant.accountNumber, "0000000000");
  });
});
