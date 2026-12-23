const axios = require("axios");
const prisma = require("../config/prisma");
const demoData = require("./demoData");

const { DEMO_USER, ADMIN_DEMO_USER } = demoData;

const CACHE_TTL_MS = 60 * 1000;
// A failed check is believed for less time, so one slow answer does not hold everybody in demo mode.
const FAILURE_TTL_MS = 10 * 1000;
const RESTORE_COOLDOWN_MS = 5 * 60 * 1000;
const DEFAULT_DB_HEALTH_TIMEOUT_MS = 8000;

let cachedStatus = null;
let cachedAtMs = 0;
let lastRestoreAttemptMs = 0;

const DEMO_USERS = [ADMIN_DEMO_USER, DEMO_USER];

const DEMO_PASSWORDS = {
  "admin@neoviet360.vn": "password123",
  "demo@neoviet360.vn": "demo123"
};

const resetDbHealthCache = () => {
  cachedStatus = null;
  cachedAtMs = 0;
  lastRestoreAttemptMs = 0;
};

/** The last known state while it is still valid, else null. */
const cachedDbStatus = () => {
  const ttl = cachedStatus?.available ? CACHE_TTL_MS : FAILURE_TTL_MS;
  return cachedStatus && Date.now() - cachedAtMs < ttl ? cachedStatus : null;
};

/** A query that answered (or could not reach the database) is as good as a separate check. */
const noteDbStatus = (available, reason = available ? "connected" : "Database unavailable") => {
  cachedStatus = { available, ok: available, latencyMs: null, checkedAt: new Date().toISOString(), reason };
  cachedAtMs = Date.now();
};

const checkDbAvailability = async ({ force = false, timeoutMs = DEFAULT_DB_HEALTH_TIMEOUT_MS } = {}) => {
  const cached = !force && cachedDbStatus();
  if (cached) return { ...cached, cached: true };

  const startedAt = Date.now();
  let timer = null;

  try {
    const queryPromise = prisma.$queryRaw`SELECT 1`;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Database health check timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
    });

    await Promise.race([queryPromise, timeoutPromise]);

    const result = {
      available: true,
      ok: true,
      latencyMs: Date.now() - startedAt,
      checkedAt: new Date().toISOString(),
      reason: "connected"
    };

    cachedStatus = result;
    cachedAtMs = Date.now();
    return { ...result, cached: false };
  } catch (error) {
    const result = {
      available: false,
      ok: false,
      latencyMs: Date.now() - startedAt,
      checkedAt: new Date().toISOString(),
      reason: error?.message || "Database unavailable"
    };

    cachedStatus = result;
    cachedAtMs = Date.now();
    return { ...result, cached: false };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
};

const triggerSupabaseRestore = async () => {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const projectRef = process.env.SUPABASE_PROJECT_REF;

  if (!token || !projectRef) {
    return {
      triggered: false,
      configured: false,
      message: "SUPABASE_ACCESS_TOKEN or SUPABASE_PROJECT_REF is not configured"
    };
  }

  const now = Date.now();
  if (now - lastRestoreAttemptMs < RESTORE_COOLDOWN_MS) {
    const retryAfterSec = Math.ceil((RESTORE_COOLDOWN_MS - (now - lastRestoreAttemptMs)) / 1000);
    return {
      triggered: false,
      configured: true,
      rateLimited: true,
      retryAfterSec,
      message: `Supabase restore was already triggered recently (retry in ${retryAfterSec}s)`
    };
  }

  lastRestoreAttemptMs = now;

  try {
    const url = `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/restore`;
    const response = await axios.post(
      url,
      {},
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        timeout: 5000,
        validateStatus: () => true
      }
    );

    const ok = response.status >= 200 && response.status < 300;
    return {
      triggered: ok,
      configured: true,
      status: response.status,
      message: ok
        ? "Supabase project restore triggered successfully"
        : `Supabase restore API responded with status ${response.status}`
    };
  } catch (error) {
    return {
      triggered: false,
      configured: true,
      message: `Failed to trigger Supabase restore: ${error?.message || "unknown error"}`
    };
  }
};

const shouldUseDemoFallback = async (req) => {
  if (req?.user?.mock) {
    return true;
  }
  const health = await checkDbAvailability();
  return !health.available;
};

// Fixed samples for when no source answers: they carry the date of the sample month, never the time of the request.
const getDemoFxRates = () => {
  const fetchedAt = demoData.DEMO_NOW.toISOString();
  return [
    { fromCurrency: "VND", toCurrency: "USD", rate: 0.0000393, source: "demo-fallback", fetchedAt },
    { fromCurrency: "VND", toCurrency: "EUR", rate: 0.0000364, source: "demo-fallback", fetchedAt },
    { fromCurrency: "VND", toCurrency: "JPY", rate: 0.00612, source: "demo-fallback", fetchedAt },
    { fromCurrency: "VND", toCurrency: "GBP", rate: 0.0000311, source: "demo-fallback", fetchedAt },
    { fromCurrency: "VND", toCurrency: "SGD", rate: 0.0000531, source: "demo-fallback", fetchedAt }
  ];
};

const getDemoCryptoPrices = () => {
  const fetchedAt = demoData.DEMO_NOW.toISOString();
  return [
    { symbol: "BTC", name: "Bitcoin", priceUsd: 68450, change24h: 2.34, marketCap: 1348000000000, source: "demo-fallback", fetchedAt },
    { symbol: "ETH", name: "Ethereum", priceUsd: 3580, change24h: 1.82, marketCap: 430000000000, source: "demo-fallback", fetchedAt },
    { symbol: "SOL", name: "Solana", priceUsd: 168.5, change24h: 4.15, marketCap: 78000000000, source: "demo-fallback", fetchedAt },
    { symbol: "ADA", name: "Cardano", priceUsd: 0.46, change24h: -0.92, marketCap: 16400000000, source: "demo-fallback", fetchedAt },
    { symbol: "DOT", name: "Polkadot", priceUsd: 7.15, change24h: 1.12, marketCap: 10200000000, source: "demo-fallback", fetchedAt }
  ];
};

// The login page publishes the seeded accounts' passwords, so many visitors share one user id.
// Anything private to a visitor (chat) must not be stored under, or read back from, that id.
const isSharedAccount = (user) => {
  const email = String(user?.email || "").trim().toLowerCase();
  return DEMO_USERS.some((u) => u.email.toLowerCase() === email);
};

module.exports = {
  isSharedAccount,
  DEFAULT_DB_HEALTH_TIMEOUT_MS,
  DEMO_USER,
  DEMO_USERS,
  DEMO_PASSWORDS,
  checkDbAvailability,
  cachedDbStatus,
  noteDbStatus,
  triggerSupabaseRestore,
  shouldUseDemoFallback,
  resetDbHealthCache,
  ...demoData,
  getDemoFxRates,
  getDemoCryptoPrices
};
