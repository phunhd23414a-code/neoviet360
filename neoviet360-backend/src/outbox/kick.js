"use strict";
/**
 * Best-effort "kick" of the outbox dispatcher right after a money movement commits.
 *
 * The scheduled triggers (GitHub every 10 minutes, Vercel daily) can run hours late, so the API starts a
 * short dispatch run itself once the response is on its way. On Vercel the run is handed to `waitUntil`, so
 * it does not delay the response and the instance stays alive until it settles. Correctness never depends
 * on the kick: events are already committed in the outbox and the schedules still deliver them.
 *
 * Debounced per instance (one run at a time, at most one start per `minIntervalMs`), errors are swallowed,
 * and it is off in tests and when OUTBOX_KICK=off.
 */
const { getWaitUntil } = require("../observability/otlp");

const DEFAULTS = Object.freeze({ minIntervalMs: 15_000, budgetMs: 8_000 });

let lastStart = 0;
let running = null;

function enabled(env) {
  if (String(env.OUTBOX_KICK || "").toLowerCase() === "off") return false;
  if (env.NODE_ENV === "test" && env.OUTBOX_KICK !== "on") return false;
  return true;
}

/**
 * Start a dispatch run in the background unless one is running or started recently.
 * Returns true when a run was started.
 */
function kickDispatch({
  prisma,
  env = process.env,
  now = Date.now,
  minIntervalMs = DEFAULTS.minIntervalMs,
  budgetMs = DEFAULTS.budgetMs,
  run,
  waitUntil = getWaitUntil(),
  onError,
} = {}) {
  if (!enabled(env) || !prisma) return false;
  const t = now();
  if (running || t - lastStart < minIntervalMs) return false;
  lastStart = t;
  const runDispatch = run || require("./dispatcher").runDispatch;
  const p = Promise.resolve()
    .then(() => runDispatch({ prisma, env, budgetMs, rounds: 1 }))
    .catch((err) => {
      if (onError) onError(err);
    })
    .finally(() => {
      running = null;
    });
  running = p;
  if (typeof waitUntil === "function") {
    try {
      waitUntil(p);
    } catch {
      // the run continues in the background either way
    }
  }
  return true;
}

function _resetForTests() {
  lastStart = 0;
  running = null;
}

module.exports = { DEFAULTS, kickDispatch, _resetForTests };
