const express = require("express");
const authGuard = require("../middleware/authGuard");
const { requireApiKey } = require("../middleware/apiKeyAuth");
const ctrl = require("../controllers/paymentsV1.controller");
const outboundWebhooks = require("../controllers/merchantWebhooks.controller");

const router = express.Router();

// ==================== EXTERNAL API-KEY ROUTES (/api/v1) ====================
router.post("/payment-intents", requireApiKey("payment_intents:write"), ctrl.createIntentApi);
router.get("/payment-intents", requireApiKey("payment_intents:read"), ctrl.listIntentsApi);
router.get("/payment-intents/:id", requireApiKey("payment_intents:read"), ctrl.getIntentApi);
router.post("/payment-intents/:id/cancel", requireApiKey("payment_intents:write"), ctrl.cancelIntentApi);

router.get("/reconciliation", requireApiKey("reconciliation:read"), ctrl.getReconciliationApi);
router.post(
  "/reconciliation/unmatched/:bankEventId/match",
  requireApiKey("reconciliation:write"),
  ctrl.manualMatchApi
);

// ==================== SEPAY WEBHOOK ROUTE ====================
router.post("/webhooks/sepay/:merchantId", ctrl.sepayWebhook);

// ==================== MERCHANT MANAGEMENT & SPA CONSOLE (JWT) ====================
router.get("/merchants/banks", authGuard, ctrl.listBanks);
router.get("/merchants/me", authGuard, ctrl.getMyMerchant);
router.post("/merchants", authGuard, ctrl.upsertMyMerchant);
router.put("/merchants/me", authGuard, ctrl.upsertMyMerchant);
router.post("/merchants/me/webhook-secret/rotate", authGuard, ctrl.rotateMyWebhookSecret);
router.put("/merchants/me/outbound-webhook", authGuard, outboundWebhooks.setOutboundWebhook);
router.delete("/merchants/me/outbound-webhook", authGuard, outboundWebhooks.deleteOutboundWebhook);
router.get("/merchants/me/outbound-webhook/deliveries", authGuard, outboundWebhooks.listDeliveries);
router.post("/merchants/me/outbound-webhook/deliveries/:id/replay", authGuard, outboundWebhooks.replayDelivery);

router.get("/merchants/me/api-keys", authGuard, ctrl.listMyApiKeys);
router.post("/merchants/me/api-keys", authGuard, ctrl.createMyApiKey);
router.delete("/merchants/me/api-keys/:keyId", authGuard, ctrl.revokeMyApiKey);

router.post("/merchants/me/payment-intents", authGuard, ctrl.createMyIntent);
router.get("/merchants/me/payment-intents", authGuard, ctrl.listMyIntents);
router.get("/merchants/me/payment-intents/:id", authGuard, ctrl.getMyIntent);
router.post("/merchants/me/payment-intents/:id/cancel", authGuard, ctrl.cancelMyIntent);
router.get("/merchants/me/reconciliation", authGuard, ctrl.getMyReconciliation);
router.post("/merchants/me/unmatched/:bankEventId/match", authGuard, ctrl.manualMatchMyUnmatched);
router.post("/merchants/me/simulate-bank-event", authGuard, ctrl.simulateBankEvent);

module.exports = router;
