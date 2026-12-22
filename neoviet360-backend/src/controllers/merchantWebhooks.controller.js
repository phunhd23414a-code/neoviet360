const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { isPaymentsCryptoConfigured, generateWebhookSecret } = require("../payments/crypto");
const { validateWebhookUrl, TOPIC } = require("../outbox/webhooks");
const outbox = require("../outbox/outbox");

async function myMerchant(userId) {
  const merchant = await prisma.merchant.findFirst({ where: { userId } });
  if (!merchant) throw httpError(404, "Merchant profile not found");
  return merchant;
}

/** PUT /merchants/me/outbound-webhook { url }: set or change the endpoint; a new signing secret is shown once. */
const setOutboundWebhook = asyncHandler(async (req, res) => {
  if (!isPaymentsCryptoConfigured()) throw httpError(503, "Payments encryption is not configured");
  let url;
  try {
    url = validateWebhookUrl(req.body && req.body.url);
  } catch (err) {
    throw httpError(422, err.message);
  }
  const merchant = await myMerchant(req.userId);
  const secret = generateWebhookSecret();
  await prisma.merchant.update({
    where: { id: merchant.id },
    data: { outboundWebhookUrl: url, outboundWebhookSecretEncrypted: secret.secretEncrypted, outboundWebhookUpdatedAt: new Date() },
  });
  res.set("Cache-Control", "no-store");
  return res.json({
    url,
    signingSecret: secret.rawSecret,
    note: "Shown once. Verify X-NeoViet-Signature (t=<unix>,v1=<HMAC-SHA256 of '<t>.<body>'>) and reject requests older than 5 minutes.",
  });
});

/** DELETE /merchants/me/outbound-webhook: stop sending (queued events are acknowledged without sending). */
const deleteOutboundWebhook = asyncHandler(async (req, res) => {
  const merchant = await myMerchant(req.userId);
  await prisma.merchant.update({
    where: { id: merchant.id },
    data: { outboundWebhookUrl: null, outboundWebhookSecretEncrypted: null, outboundWebhookUpdatedAt: new Date() },
  });
  return res.status(204).end();
});

/** GET /merchants/me/outbound-webhook/deliveries: the latest 50 deliveries of this merchant. */
const listDeliveries = asyncHandler(async (req, res) => {
  const merchant = await myMerchant(req.userId);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT id, status, attempts, last_error, created_at, delivered_at, next_attempt_at,
            payload->'event'->>'id' AS event_id, payload->'event'->>'type' AS event_type
       FROM outbox_events
      WHERE topic = $1 AND payload->>'merchantId' = $2
      ORDER BY seq DESC
      LIMIT 50`,
    TOPIC,
    merchant.id
  );
  return res.json({
    url: merchant.outboundWebhookUrl || null,
    deliveries: rows.map((r) => ({
      id: r.id, eventId: r.event_id, type: r.event_type, status: r.status, attempts: Number(r.attempts),
      lastError: r.last_error, createdAt: r.created_at, deliveredAt: r.delivered_at, nextAttemptAt: r.next_attempt_at,
    })),
  });
});

/** POST /merchants/me/outbound-webhook/deliveries/:id/replay: resend a dead or delivered event. */
const replayDelivery = asyncHandler(async (req, res) => {
  const merchant = await myMerchant(req.userId);
  const owned = await prisma.$queryRawUnsafe(
    "SELECT id FROM outbox_events WHERE id = $1 AND topic = $2 AND payload->>'merchantId' = $3",
    String(req.params.id),
    TOPIC,
    merchant.id
  );
  if (!owned.length) throw httpError(404, "Delivery not found");
  const ok = await outbox.replay(outbox.fromPrisma(prisma), owned[0].id);
  if (!ok) throw httpError(409, "Only dead or delivered events can be replayed");
  return res.status(202).json({ id: owned[0].id, status: "pending" });
});

module.exports = { setOutboundWebhook, deleteOutboundWebhook, listDeliveries, replayDelivery };
