"use strict";
/**
 * Outbox dispatcher entry point: builds the topic handlers that are configured in this environment and
 * runs one leased batch per topic. A topic whose integration is not configured is left untouched, so its
 * events wait (pending) instead of burning retries.
 */
const crypto = require("node:crypto");
const outbox = require("./outbox");
const aml = require("./aml");
const webhooks = require("./webhooks");

function buildHandlers(env = process.env, { fetchFn, prisma, cryptoConfigured, decrypt } = {}) {
  const handlers = {};
  const amlCfg = aml.amlConfig(env);
  if (amlCfg) handlers[aml.TOPIC] = aml.makeAmlHandler({ ...amlCfg, ...(fetchFn ? { fetchFn } : {}) });
  if (prisma && cryptoConfigured) {
    const loadEndpoint = async (merchantId) => {
      const m = await prisma.merchant.findUnique({ where: { id: merchantId } });
      if (!m || !m.outboundWebhookUrl || !m.outboundWebhookSecretEncrypted) return null;
      return { url: m.outboundWebhookUrl, secret: decrypt(m.outboundWebhookSecretEncrypted) };
    };
    handlers[webhooks.TOPIC] = webhooks.makeWebhookHandler({ loadEndpoint, ...(fetchFn ? { fetchFn } : {}) });
  }
  return handlers;
}

async function runDispatch({ prisma, env = process.env, fetchFn, rounds = 3, budgetMs = 20_000, now = Date.now } = {}) {
  const deadline = now() + budgetMs; // stays well inside the 30 s Vercel function limit
  const db = outbox.fromPrisma(prisma);
  const crypto_ = require("../payments/crypto");
  const handlers = buildHandlers(env, {
    fetchFn, prisma, cryptoConfigured: crypto_.isPaymentsCryptoConfigured(), decrypt: crypto_.decryptSecret,
  });
  const totals = {};
  // A few rounds per call drain a backlog without exceeding the serverless time limit.
  for (let i = 0; i < rounds && deadline - now() > 2_000; i += 1) {
    // AML: one request per event and 60 requests/minute per key on the AML side, so keep its lease small.
    const summary = await outbox.dispatch(db, handlers, { batchSizes: { [aml.TOPIC]: 15 } });
    let leased = 0;
    for (const [topic, c] of Object.entries(summary)) {
      const t = (totals[topic] ||= { leased: 0, delivered: 0, retried: 0, dead: 0, deferred: 0 });
      for (const k of Object.keys(t)) t[k] += c[k];
      leased += c.leased;
    }
    if (!leased) break;
  }
  return { topics: Object.keys(handlers), totals };
}

/** Bearer secret check (OUTBOX_DISPATCH_SECRET, or Vercel's CRON_SECRET); fails closed when unset. */
function authorize(header, env = process.env) {
  const secret = String(env.OUTBOX_DISPATCH_SECRET || env.CRON_SECRET || "");
  if (secret.length < 16) return { ok: false, status: 503, error: "Outbox dispatch is not configured." };
  const given = String(header || "").replace(/^Bearer\s+/i, "");
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(a, b) && given.length > 0 ? { ok: true } : { ok: false, status: 401, error: "Unauthorized." };
}

module.exports = { buildHandlers, runDispatch, authorize };
