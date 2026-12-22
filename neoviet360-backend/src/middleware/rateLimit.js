const activeStores = new Set();

function registerStore(store) {
  activeStores.add(store);
  return store;
}

function getClientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || "unknown");
}

function createRateLimiter({
  windowMs = 60_000,
  max = 30,
  keyGenerator = (req) => (req.userId ? `user:${req.userId}` : `ip:${getClientIp(req)}`),
  message = "Rate limit exceeded. Please retry later.",
  maxKeys = 5000
} = {}) {
  const hits = registerStore(new Map());

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const key = keyGenerator(req);

    let timestamps = hits.get(key);
    if (!timestamps) {
      if (hits.size >= maxKeys) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey !== undefined) hits.delete(oldestKey);
      }
      timestamps = [];
      hits.set(key, timestamps);
    }

    while (timestamps.length > 0 && now - timestamps[0] >= windowMs) {
      timestamps.shift();
    }

    const limit = Math.max(1, Number(max) || 1);
    res.set("X-RateLimit-Limit", String(limit));

    if (timestamps.length >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - timestamps[0])) / 1000));
      res.set("X-RateLimit-Remaining", "0");
      res.set("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        ok: false,
        message
      });
    }

    timestamps.push(now);
    res.set("X-RateLimit-Remaining", String(Math.max(0, limit - timestamps.length)));
    return next();
  };
}

// Shared across every account so self-registered users cannot multiply the Gemini free quota.
const globalLlmRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.AI_GLOBAL_MAX_PER_MIN || 40),
  keyGenerator: () => "llm:global",
  message: "AI service is busy; retry in a minute."
});

function resetAllRateLimiters() {
  for (const store of activeStores) {
    store.clear();
  }
}

module.exports = {
  createRateLimiter,
  globalLlmRateLimiter,
  getClientIp,
  registerStore,
  resetAllRateLimiters
};
