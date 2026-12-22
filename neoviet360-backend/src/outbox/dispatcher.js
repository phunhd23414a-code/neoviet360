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

/**
 * `deadline(topic)`, when given, is the time (ms) by which that topic's handler must have finished starting
 * requests; the dispatcher moves it per batch to give every topic its fair share of the run.
 */
function buildHandlers(env = process.env, { fetchFn, prisma, cryptoConfigured, decrypt, deadline } = {}) {
  const handlers = {};
  const deadlineOf = (topic) => (deadline ? { deadline: () => deadline(topic) } : {});
  const amlCfg = aml.amlConfig(env);
  if (amlCfg) handlers[aml.TOPIC] = aml.makeAmlHandler({ ...amlCfg, ...(fetchFn ? { fetchFn } : {}), ...deadlineOf(aml.TOPIC) });
  if (prisma && cryptoConfigured) {
    const loadEndpoint = async (merchantId) => {
      const m = await prisma.merchant.findUnique({ where: { id: merchantId } });
      if (!m || !m.outboundWebhookUrl || !m.outboundWebhookSecretEncrypted) return null;
      return { url: m.outboundWebhookUrl, secret: decrypt(m.outboundWebhookSecretEncrypted) };
    };
    // Webhooks go out through node:https with a checked DNS lookup (see webhooks.httpsPost), never fetchFn.
    handlers[webhooks.TOPIC] = webhooks.makeWebhookHandler({ loadEndpoint, ...deadlineOf(webhooks.TOPIC) });
  }
  return handlers;
}

/** Topic lease sizes: AML is rate limited on its side; webhooks are one HTTPS request per event. */
const BATCH_SIZES = Object.freeze({ [aml.TOPIC]: 15, [webhooks.TOPIC]: 20 });

/**
 * Prisma interactive-transaction limits for the expiry sweep: explicit (Prisma's default timeout is 5 s) and
 * bounded by the run's time budget, so a slow sweep is rolled back instead of eating the deliveries' time.
 */
function sweepTxOptions(budgetMs) {
  const timeout = Math.max(1_000, Math.min(5_000, Math.floor(budgetMs / 4)));
  return { timeout, maxWait: Math.min(2_000, timeout) };
}

/**
 * Expire due payment intents (CREATED past expires_at -> EXPIRED) and enqueue their `payment_intent.expired`
 * webhooks, in one short transaction (two set-based statements). Bounded per call; the scheduled dispatch
 * sweeps the rest on its next run.
 */
async function sweepExpiredIntents(prisma, { limit = 100, now = new Date(), budgetMs = 20_000 } = {}) {
  return prisma.$transaction(
    (tx) => webhooks.expireDueIntents(outbox.fromPrisma(tx), { limit, now }),
    sweepTxOptions(budgetMs)
  );
}

/**
 * One dispatch run. Each round leases a batch for every topic first, then delivers the non-empty ones one after
 * the other, each with a fair share of the time left: a topic may use at most (time left) / (topics still to
 * go), and whatever it does not use rolls over to the next. The starting topic rotates per round (and per
 * run), so a slow integration can never starve another one.
 */
async function runDispatch({
  prisma, env = process.env, fetchFn, rounds = 3, budgetMs = 20_000, now = Date.now, expiryLimit = 100, makeHandlers,
} = {}) {
  const startedAt = now();
  const deadline = startedAt + budgetMs; // stays well inside the 30 s Vercel function limit
  const hardStop = deadline - 1_000;
  const db = outbox.fromPrisma(prisma);
  const until = {}; // per-topic end of its current share
  const deadlineFor = (topic) => Math.min(until[topic] ?? hardStop, hardStop);
  let handlers;
  if (makeHandlers) {
    handlers = makeHandlers({ deadline: deadlineFor });
  } else {
    const crypto_ = require("../payments/crypto");
    handlers = buildHandlers(env, {
      fetchFn, prisma, cryptoConfigured: crypto_.isPaymentsCryptoConfigured(), decrypt: crypto_.decryptSecret,
      deadline: deadlineFor,
    });
  }
  // Expiry first, so this run can already deliver the new payment_intent.expired events. A failing sweep must
  // not stop the deliveries; it is reported and retried on the next scheduled run.
  let expiry;
  try {
    expiry = await sweepExpiredIntents(prisma, { limit: expiryLimit, now: new Date(startedAt), budgetMs });
  } catch (err) {
    expiry = { error: String(err && err.message ? err.message : err).slice(0, 300) };
  }
  const topics = Object.keys(handlers);
  const totals = {};
  const rotation = Math.floor(startedAt / 60_000);
  // A few rounds per call drain a backlog without exceeding the serverless time limit.
  for (let i = 0; i < rounds && deadline - now() > 2_000; i += 1) {
    const start = topics.length ? (rotation + i) % topics.length : 0;
    const order = [...topics.slice(start), ...topics.slice(0, start)];
    const batches = [];
    for (const topic of order) {
      // AML: one request per event and 60 requests/minute per key on the AML side, so keep its lease small.
      batches.push({ topic, batch: await outbox.leaseFor(db, topic, { batchSizes: BATCH_SIZES }) });
    }
    const active = batches.filter((b) => b.batch.events.length);
    let leased = 0;
    for (let k = 0; k < active.length; k += 1) {
      const { topic, batch } = active[k];
      const t = now();
      until[topic] = t + Math.max(0, hardStop - t) / (active.length - k);
      const c = await outbox.deliverLeased(db, handlers[topic], batch);
      const sum = (totals[topic] ||= { leased: 0, delivered: 0, retried: 0, dead: 0, deferred: 0 });
      for (const key of Object.keys(sum)) sum[key] += c[key];
      leased += c.leased;
    }
    if (!leased) break;
  }
  return { topics, totals, expiry };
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

module.exports = { BATCH_SIZES, buildHandlers, sweepTxOptions, sweepExpiredIntents, runDispatch, authorize };
