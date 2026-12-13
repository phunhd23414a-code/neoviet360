const DEFAULT_TX_TIMEOUT_MS = 15000;
const DEFAULT_TX_MAX_WAIT_MS = 10000;

function parsePositiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

/**
 * Config-driven Prisma interactive transaction options for money-moving paths.
 * Reads PRISMA_TX_TIMEOUT_MS (default 15000) and PRISMA_TX_MAX_WAIT_MS (default 10000).
 */
function getPrismaTransactionOptions(overrides = {}) {
  return {
    timeout: parsePositiveIntEnv("PRISMA_TX_TIMEOUT_MS", DEFAULT_TX_TIMEOUT_MS),
    maxWait: parsePositiveIntEnv("PRISMA_TX_MAX_WAIT_MS", DEFAULT_TX_MAX_WAIT_MS),
    ...overrides
  };
}

module.exports = {
  DEFAULT_TX_TIMEOUT_MS,
  DEFAULT_TX_MAX_WAIT_MS,
  getPrismaTransactionOptions
};
