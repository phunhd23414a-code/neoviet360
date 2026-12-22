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

function buildHandlers(env = process.env, { fetchFn, prisma, cryptoConfigured, decrypt, deadline } = {}) {
  const handlers = {};
  const amlCfg = aml.amlConfig(env);
  if (amlCfg) handlers[aml.TOPIC] = aml.makeAmlHandler({ ...amlCfg, ...(fetchFn ? { fetchFn } : {}), ...(deadline ? { deadline } : {}) });
  if (prisma && cryptoConfigured) {
    const loadEndpoint = async (merchantId) => {
      const m = await prisma.merchant.findUnique({ where: { id: merchantId } });
      if (!m || !m.outboundWebhookUrl || !m.outboundWebhookSecretEncrypted) return null;
      return { url: m.outboundWebhookUrl, secret: decrypt(m.outboundWebhookSecretEncrypted) };
    };
    // Webhooks go out through node:https with a checked DNS lookup (see webhooks.httpsPost), never fetchFn.
    handlers[webhooks.TOPIC] = webhooks.makeWebhookHandler({ loadEndpoint, ...(deadline ? { deadline } : {}) });
  }
  return handlers;
}

/** Topic lease sizes: AML is rate limited on its side; webhooks are one HTTPS request per event. */
const BATCH_SIZES = Object.freeze({ [aml.TOPIC]: 15, [webhooks.TOPIC]: 20 });

/**
 * Expire due payment intents (CREATED past expires_at -> EXPIRED) and enqueue their `payment_intent.expired`
 * webhooks, in one transaction. Bounded per call; the scheduled dispatch sweeps the rest on its next run.
 */
async function sweepExpiredIntents(prisma, { limit = 100, now = new Date() } = {}) {
  return prisma.$transaction((tx) => webhooks.expireDueIntents(outbox.fromPrisma(tx), { limit, now }));
}

async function runDispatch({ prisma, env = process.env, fetchFn, rounds = 3, budgetMs = 20_000, now = Date.now, expiryLimit = 100 } = {}) {
  const startedAt = now();
  const deadline = startedAt + budgetMs; // stays well inside the 30 s Vercel function limit
  const db = outbox.fromPrisma(prisma);
  const crypto_ = require("../payments/crypto");
  // Every handler also stops at the overall deadline, so AML + webhooks together still fit in it.
  const handlers = buildHandlers(env, {
    fetchFn, prisma, cryptoConfigured: crypto_.isPaymentsCryptoConfigured(), decrypt: crypto_.decryptSecret,
    deadline: () => deadline - 1_000,
  });
  // Expiry first, so this run can already deliver the new payment_intent.expired events. A failing sweep must
  // not stop the deliveries; it is reported and retried on the next scheduled run.
  let expiry;
  try {
    expiry = await sweepExpiredIntents(prisma, { limit: expiryLimit, now: new Date(startedAt) });
  } catch (err) {
    expiry = { error: String(err && err.message ? err.message : err).slice(0, 300) };
  }
  const totals = {};
  // A few rounds per call drain a backlog without exceeding the serverless time limit.
  for (let i = 0; i < rounds && deadline - now() > 2_000; i += 1) {
    // AML: one request per event and 60 requests/minute per key on the AML side, so keep its lease small.
    const summary = await outbox.dispatch(db, handlers, { batchSizes: BATCH_SIZES });
    let leased = 0;
    for (const [topic, c] of Object.entries(summary)) {
      const t = (totals[topic] ||= { leased: 0, delivered: 0, retried: 0, dead: 0, deferred: 0 });
      for (const k of Object.keys(t)) t[k] += c[k];
      leased += c.leased;
    }
    if (!leased) break;
  }
  return { topics: Object.keys(handlers), totals, expiry };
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

module.exports = { BATCH_SIZES, buildHandlers, sweepExpiredIntents, runDispatch, authorize };
