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

// Card authorization recovery runs inside each dispatch (the scheduled path; the
// /api/internal/cards/recover route is the manual one). It gets its own bounded share
// of the dispatch budget and a small row limit; outbox delivery always runs after it,
// whatever it does.
const CARD_RECOVERY_DEFAULTS = Object.freeze({ limit: 10, maxShareMs: 8_000, shareRatio: 0.4 });

/** The recovery function for this environment, or null when ISO8583_SIM_URL is not configured. */
function buildCardRecovery(prisma, env = process.env) {
  const { resolveIssuerConfig, createIssuerClient } = require("../cards/issuerClient");
  const cfg = resolveIssuerConfig(env);
  if (!cfg.enabled) return null;
  const { createCardAuthService, prismaDbAdapter } = require("../cards/cardAuth.service");
  const { getPrismaTransactionOptions } = require("../utils/prismaTx");
  const service = createCardAuthService({
    db: prismaDbAdapter(prisma, getPrismaTransactionOptions()),
    issuer: createIssuerClient({ config: cfg })
  });
  return (opts) => service.recoverCardAuthorizations(opts);
}

async function runCardRecovery(recover, budgetMs) {
  if (!recover) return { ran: false, reason: "ISO8583_SIM_URL is not configured" };
  try {
    const summary = await recover({ limit: CARD_RECOVERY_DEFAULTS.limit, budgetMs });
    return { ran: true, ...summary };
  } catch (err) {
    // Isolated: a failing recovery never stops outbox delivery.
    console.error("[outbox] card recovery failed", JSON.stringify({ code: err && (err.statusCode || err.code || err.name) }));
    return { ran: false, reason: "error" };
  }
}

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
    const loadEndpoints = (merchantIds, { timeoutMs = 5_000 } = {}) => loadMerchantEndpoints(prisma, merchantIds, { timeoutMs, decrypt });
    // Webhooks go out through node:https with a checked DNS lookup (see webhooks.httpsPost), never fetchFn.
    handlers[webhooks.TOPIC] = webhooks.makeWebhookHandler({ loadEndpoints, ...deadlineOf(webhooks.TOPIC) });
  }
  return handlers;
}

/**
 * The outbound endpoints of the merchants of one leased batch, in ONE query bounded on the database side: a short
 * transaction with `SET LOCAL statement_timeout` and a Prisma transaction timeout just above it (the webhook
 * handler also races it against the same limit). Returns a Map merchantId -> { url, secret } | null | Error
 * (a secret that cannot be decrypted fails only that merchant's events).
 */
async function loadMerchantEndpoints(prisma, merchantIds, { timeoutMs = 5_000, decrypt } = {}) {
  const ms = Math.max(100, Math.floor(timeoutMs));
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${ms}`);
    return tx.merchant.findMany({
      where: { id: { in: merchantIds } },
      select: { id: true, outboundWebhookUrl: true, outboundWebhookSecretEncrypted: true },
    });
  }, { timeout: ms + 250, maxWait: Math.min(1_000, ms) });
  const out = new Map(merchantIds.map((id) => [String(id), null]));
  for (const m of rows) {
    if (!m.outboundWebhookUrl || !m.outboundWebhookSecretEncrypted) continue;
    try {
      out.set(String(m.id), { url: m.outboundWebhookUrl, secret: decrypt(m.outboundWebhookSecretEncrypted) });
    } catch (err) {
      out.set(String(m.id), err instanceof Error ? err : new Error(String(err)));
    }
  }
  return out;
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

/** Scheduled payments that are due. Isolated: a failure never stops the deliveries. */
async function runSchedules(prisma, startedAt, budgetMs) {
  try {
    const { runDueSchedules } = require("../payments/schedules");
    const txOptions = sweepTxOptions(budgetMs);
    return await runDueSchedules(prisma, { now: new Date(startedAt), budgetMs: txOptions.timeout, txOptions });
  } catch (err) {
    return { error: String((err && (err.code || err.name)) || "error") };
  }
}

let localRuns = 0; // fallback when the run counter cannot be read (e.g. migration not applied yet)

/**
 * Number of this dispatch run, from a one-row counter in the database, so the topic served first alternates on
 * every run whatever the schedule (a 10-minute cron would always hit the same parity of the minute).
 */
async function nextRunNumber(db, startedAt) {
  try {
    const rows = await db.query(
      `INSERT INTO outbox_dispatch_state (id, runs, updated_at) VALUES (1, 1, now())
       ON CONFLICT (id) DO UPDATE SET runs = outbox_dispatch_state.runs + 1, updated_at = now()
       RETURNING runs`
    );
    if (rows.length) return Number(rows[0].runs);
  } catch {
    // fall through
  }
  localRuns += 1;
  return localRuns + Math.floor(startedAt / 60_000);
}

/**
 * Time kept back at the end of a topic's share to record its outcome (at most OUTCOME_STATEMENTS statements),
 * from the slowest statement seen in this run; never more than half the share.
 */
function outcomeReserveMs(slowestStatementMs, shareMs) {
  const want = Math.max(500, outbox.OUTCOME_STATEMENTS * slowestStatementMs + 250);
  return Math.min(Math.max(0, shareMs) / 2, want);
}

/**
 * One dispatch run. Each round leases a batch for every topic first, then delivers the non-empty ones one after
 * the other, each with a fair share of the time left: a topic may use at most (time left) / (topics still to
 * go), and whatever it does not use rolls over to the next. That share includes recording the outcome: the handler's
 * deadline keeps back time for the (constant number of) outcome statements. The starting topic rotates per round
 * and per run (a run counter in the database), so a slow integration can never starve another one.
 */
async function runDispatch({
  prisma, env = process.env, fetchFn, rounds = 3, budgetMs = 20_000, now = Date.now, expiryLimit = 100, makeHandlers, cardRecovery,
} = {}) {
  const startedAt = now();
  const deadline = startedAt + budgetMs; // stays well inside the 30 s Vercel function limit
  // Card authorization recovery first, with its own bounded share of the budget; isolated so a failure never
  // stops the expiry sweep or the outbox deliveries.
  let recover = null;
  try {
    recover = cardRecovery !== undefined ? cardRecovery : buildCardRecovery(prisma, env);
  } catch (err) {
    recover = () => Promise.reject(err); // reported as a recovery error, deliveries still run
  }
  const recoveryBudget = Math.min(CARD_RECOVERY_DEFAULTS.maxShareMs, Math.floor(budgetMs * CARD_RECOVERY_DEFAULTS.shareRatio));
  const cardRecoveryResult = await runCardRecovery(recover, recoveryBudget);
  const scheduled = await runSchedules(prisma, startedAt, budgetMs);
  const hardStop = deadline - 1_000;
  const rawDb = outbox.fromPrisma(prisma);
  let slowestStatementMs = 0;
  const db = {
    query: async (sql, params) => {
      const t0 = now();
      try {
        return await rawDb.query(sql, params);
      } finally {
        slowestStatementMs = Math.max(slowestStatementMs, now() - t0);
      }
    },
  };
  const until = {}; // per-topic end of its current share, minus the time kept back to record its outcome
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
  const rotation = topics.length > 1 ? await nextRunNumber(db, startedAt) : 0;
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
      const share = Math.max(0, hardStop - t) / (active.length - k);
      until[topic] = t + share - outcomeReserveMs(slowestStatementMs, share);
      const c = await outbox.deliverLeased(db, handlers[topic], batch);
      const sum = (totals[topic] ||= { leased: 0, delivered: 0, retried: 0, dead: 0, deferred: 0 });
      for (const key of Object.keys(sum)) sum[key] += c[key];
      leased += c.leased;
    }
    if (!leased) break;
  }
  return { topics, totals, expiry, scheduled, card_recovery: cardRecoveryResult };
}

/** Bearer secret check: OUTBOX_DISPATCH_SECRET (pg_cron, GitHub) or CRON_SECRET (Vercel cron); fails closed when neither is set. */
function authorize(header, env = process.env) {
  const secrets = [env.OUTBOX_DISPATCH_SECRET, env.CRON_SECRET].map((s) => String(s || "")).filter((s) => s.length >= 16);
  if (!secrets.length) return { ok: false, status: 503, error: "Outbox dispatch is not configured." };
  const given = String(header || "").replace(/^Bearer\s+/i, "");
  const digest = (value) => crypto.createHash("sha256").update(value).digest();
  const matches = secrets.map((secret) => crypto.timingSafeEqual(digest(given), digest(secret)));
  return matches.includes(true) ? { ok: true } : { ok: false, status: 401, error: "Unauthorized." };
}

module.exports = { BATCH_SIZES, CARD_RECOVERY_DEFAULTS, buildHandlers, buildCardRecovery, loadMerchantEndpoints, outcomeReserveMs, nextRunNumber, sweepTxOptions, sweepExpiredIntents, runDispatch, authorize };
