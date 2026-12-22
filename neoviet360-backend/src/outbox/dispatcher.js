"use strict";
/**
 * Outbox dispatcher entry point: builds the topic handlers that are configured in this environment and
 * runs one leased batch per topic. A topic whose integration is not configured is left untouched, so its
 * events wait (pending) instead of burning retries.
 */
const crypto = require("node:crypto");
const outbox = require("./outbox");
const aml = require("./aml");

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

function buildHandlers(env = process.env, { fetchFn } = {}) {
  const handlers = {};
  const amlCfg = aml.amlConfig(env);
  if (amlCfg) handlers[aml.TOPIC] = aml.makeAmlHandler({ ...amlCfg, ...(fetchFn ? { fetchFn } : {}) });
  return handlers;
}

async function runDispatch({ prisma, env = process.env, fetchFn, rounds = 3, budgetMs = 20_000, now = Date.now, cardRecovery } = {}) {
  const deadline = now() + budgetMs; // stays well inside the 30 s Vercel function limit
  let recover = null;
  try {
    recover = cardRecovery !== undefined ? cardRecovery : buildCardRecovery(prisma, env);
  } catch (err) {
    recover = () => Promise.reject(err); // reported as a recovery error, deliveries still run
  }
  const recoveryBudget = Math.min(CARD_RECOVERY_DEFAULTS.maxShareMs, Math.floor(budgetMs * CARD_RECOVERY_DEFAULTS.shareRatio));
  const cardRecoveryResult = await runCardRecovery(recover, recoveryBudget);
  const db = outbox.fromPrisma(prisma);
  const handlers = buildHandlers(env, { fetchFn });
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
  return { topics: Object.keys(handlers), totals, card_recovery: cardRecoveryResult };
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

module.exports = { CARD_RECOVERY_DEFAULTS, buildHandlers, buildCardRecovery, runDispatch, authorize };
