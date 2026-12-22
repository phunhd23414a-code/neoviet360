// Business rule (docs/PAYMENTS_DESIGN.md "Late payment after expiry"): a transfer made at or before `expiresAt`
// matches even if its bank notification arrives after the intent was swept to EXPIRED (delayed in transit), so
// a merchant can receive `payment_intent.expired` and then `payment_intent.paid` for the same intent. A transfer
// made after `expiresAt` never pays it (LATE_UNMATCHED, no webhook). These tests pin that sequence.
const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-expired-then-paid-32chars";
process.env.PAYMENTS_ENCRYPTION_KEY = process.env.PAYMENTS_ENCRYPTION_KEY || "test-payments-encryption-key-32-chars-min";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const { _resetIdempotencyCache } = require("../../neoviet360-backend/src/utils/idempotency");
const { upsertMerchantForUser, createPaymentIntent, processSepayWebhook } = require("../../neoviet360-backend/src/payments/payments.service");
const wh = require("../../neoviet360-backend/src/outbox/webhooks");
const { fromPrisma } = require("../../neoviet360-backend/src/outbox/outbox");
const { createFakePaymentsPrisma } = require("./fakePrisma");

describe("expired then paid: the webhook sequence for a delayed-but-timely transfer", () => {
  let fakeDb;
  let restore;

  beforeEach(() => {
    if (restore) restore();
    resetDbHealthCache();
    _resetIdempotencyCache();
    fakeDb = createFakePaymentsPrisma();
    restore = fakeDb.installOn(prisma);
  });
  after(() => { if (restore) restore(); resetDbHealthCache(); });

  async function expiredIntent(userId, amountVnd) {
    const res = await upsertMerchantForUser(userId, { name: "Shop", bankBin: "970436", accountNumber: "1017588888", accountName: "OWNER" });
    const merchant = fakeDb.getState().merchants.get(res.merchant.id);
    merchant.outboundWebhookUrl = "https://shop.example.com/hooks";
    const intent = (await createPaymentIntent({ merchant, body: { amountVnd }, idempotencyKey: `${userId}-pi` })).body;
    const row = fakeDb.getState().paymentIntents.get(intent.id);
    const expiresAt = new Date(Date.now() - 5 * 60 * 1000);
    row.expiresAt = expiresAt;
    // What the sweep (expireDueIntents) commits: status EXPIRED + its payment_intent.expired event.
    row.status = "EXPIRED";
    await wh.enqueueIntentStatus(fromPrisma(prisma), {
      merchantId: merchant.id, intent: row, status: "EXPIRED", receivedAmountVnd: 0, paidAt: null, webhookUrl: merchant.outboundWebhookUrl
    });
    return { merchant, intent, expiresAt };
  }

  const bankEvent = (merchant, intent, id, amount, at) => processSepayWebhook({
    merchantId: merchant.id, rawBody: Buffer.from("{}"), headers: {}, skipAuth: true,
    payload: { accountNumber: "1017588888", bankBin: "970436", id, transferType: "in", transferAmount: amount, transactionDate: at.toISOString(), content: intent.referenceCode }
  });
  const webhookEvents = (intentId) => [...fakeDb.getState().outboxEvents.values()]
    .filter((e) => e.topic === "merchant.webhook" && e.aggregateId === intentId)
    .map((e) => e.payload.event);

  it("a transfer made before expiresAt pays the EXPIRED intent: expired, then paid, in that order", async () => {
    const { merchant, intent, expiresAt } = await expiredIntent("u-exp-paid", 120000);
    const out = await bankEvent(merchant, intent, "ev-timely", 120000, new Date(expiresAt.getTime() - 10_000));
    assert.equal(out.matchStatus, "MATCHED");
    assert.equal(out.intentStatus, "PAID");
    assert.equal(fakeDb.getState().paymentIntents.get(intent.id).status, "PAID");
    const events = webhookEvents(intent.id);
    assert.deepEqual(events.map((e) => e.type), ["payment_intent.expired", "payment_intent.paid"]);
    assert.deepEqual(events.map((e) => e.id), [`evt_${intent.id}_EXPIRED_0`, `evt_${intent.id}_PAID_120000`]);
    assert.equal(events[1].data.status, "PAID");
    assert.ok(new Date(events[1].data.paidAt) <= expiresAt, "paidAt is the bank time, before expiry");
  });

  it("a transfer made after expiresAt never pays it: LATE_UNMATCHED, no paid webhook", async () => {
    const { merchant, intent, expiresAt } = await expiredIntent("u-exp-late", 90000);
    const out = await bankEvent(merchant, intent, "ev-late", 90000, new Date(expiresAt.getTime() + 1_000));
    assert.equal(out.matchStatus, "LATE_UNMATCHED");
    assert.equal(fakeDb.getState().paymentIntents.get(intent.id).status, "EXPIRED");
    assert.deepEqual(webhookEvents(intent.id).map((e) => e.type), ["payment_intent.expired"]);
  });
});
