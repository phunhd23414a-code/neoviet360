require("dotenv").config();

const express = require("express");
const cors = require("cors");

const authRoutes = require("./routes/auth.routes");
const accountsRoutes = require("./routes/accounts.routes");
const transactionsRoutes = require("./routes/transactions.routes");
const transferRoutes = require("./routes/transfer.routes");
const featuresRoutes = require("./routes/features.routes");
const externalRoutes = require("./routes/external.routes");
const paymentRoutes = require("./routes/payment.routes");
const analyticsRoutes = require("./routes/analytics.routes");
const aiRoutes = require("./routes/ai.routes");
const paymentsV1Routes = require("./routes/paymentsV1.routes");
const internalRoutes = require("./routes/internal.routes");
const outboxRoutes = require("./routes/outbox.routes");
const investRoutes = require("./routes/invest.routes");
const { getAiCapabilities } = require("./controllers/ai.controller");
const { errorHandler } = require("./middleware/errorHandler");
const { createRateLimiter, getClientIp } = require("./middleware/rateLimit");
const { checkDbAvailability, triggerSupabaseRestore } = require("./utils/dbHealth");
const { isProductionRuntime } = require("./config/jwt");
const { isPaymentsCryptoConfigured } = require("./payments/crypto");
const { requestObservability, metricsHandler, logger } = require("./observability");
const { fingerprint } = require("./observability/redact");

const app = express();

// Vercel terminates TLS one hop in front of the function; req.ip must be the real client for rate limits.
app.set("trust proxy", 1);
app.disable("x-powered-by");

// Answers are JSON for one customer: never stored by a browser or proxy, framed, or run as a page.
// A public route sets its own Cache-Control. The pages get their headers from vercel.json.
app.use((_req, res, next) => {
  res.set({
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY"
  });
  next();
});

// Request entry time: time-boxed handlers (card authorization) count their deadline
// from here, so auth middleware and body parsing are inside the serverless budget.
app.use((req, _res, next) => {
  req.startedAt = Date.now();
  next();
});
// Observability first: request id + W3C traceparent, JSON access log, RED metrics, optional OTLP span.
app.use(requestObservability());

// Parse allowed origins from env var - support multiple origins for different deployments
const allowedOrigins = (process.env.FRONTEND_ORIGIN || "http://localhost:5500,http://127.0.0.1:5500")
  .split(",")
  .map((origin) => origin.trim());

// Additional trusted origins for production deployments
const trustedOrigins = (process.env.TRUSTED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const allAllowedOrigins = [...new Set([...allowedOrigins, ...trustedOrigins])];
const isTrustedVercelOrigin = (origin) =>
  /^https:\/\/neoviet360(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin);

// CORS configuration - secure by default
app.use(cors({
  origin(origin, callback) {
    // Allow requests with no origin (mobile apps, curl, etc.)
    if (!origin) return callback(null, true);

    // Allow all origins in development or if explicitly configured
    if (process.env.NODE_ENV !== "production" || process.env.ALLOW_ALL_ORIGINS === "true") {
      return callback(null, true);
    }

    // Check against allowed list
    if (allAllowedOrigins.includes(origin) || isTrustedVercelOrigin(origin)) {
      return callback(null, true);
    }

    // The Origin header is client-controlled and can carry phone numbers, account ids or tokens
    // (even in the host name), so it is never logged: only a fixed reason code, its length and a
    // keyed fingerprint for correlating repeats. It is also kept out of the error message.
    logger.warn("CORS origin blocked", {
      type: "cors",
      reason: "origin_not_allowed",
      origin_length: String(origin).length,
      origin_fingerprint: fingerprint(origin)
    });
    const corsError = new Error("CORS origin not allowed");
    corsError.code = "CORS_ORIGIN_NOT_ALLOWED";
    return callback(corsError);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Idempotency-Key", "X-SePay-Signature", "X-SePay-Timestamp", "X-Step-Up-Token", "X-Request-Id", "traceparent"],
  exposedHeaders: ["X-Request-Id", "traceparent"]
}));

// Handle preflight OPTIONS requests
app.options("*", cors());

app.use(
  express.json({
    limit: "2mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    }
  })
);

app.get("/", (req, res) => {
  res.json({
    ok: true,
    service: "neoviet360-backend",
    message: "NeoViet360 backend API is running",
    docs: "See /api/health, /health, and /api/* endpoints",
    environment: process.env.NODE_ENV || "development",
    endpoints: [
      "/health",
      "/api/health",
      "/api/system/wake",
      "/api/auth/login",
      "/api/auth/register",
      "/api/auth/me",
      "/api/accounts",
      "/api/transactions",
      "/api/transfer",
      "/api/budgets",
      "/api/savings",
      "/api/loans",
      "/api/cards",
      "/api/cards/:id/authorize",
      "/api/bills",
      "/api/split-bills",
      "/api/rewards",
      "/api/notifications",
      "/api/fx-rates",
      "/api/fx/exchange",
      "/api/crypto",
      "/api/invest/market",
      "/api/invest/history",
      "/api/invest/portfolio",
      "/api/invest/orders",
      "/api/invest/watchlist/:kind/:symbol",
      "/api/chat",
      "/api/carbon",
      "/api/payment/topups",
      "/api/payment/ewallet",
      "/api/payment/qrpay",
      "/api/payment/scheduled",
      "/api/analytics/dashboard",
      "/api/analytics/summary",
      "/api/analytics/monthly-spending",
      "/api/analytics/category-breakdown",
      "/api/analytics/cashflow",
      "/api/analytics/cohort-retention",
      "/api/analytics/anomalies",
      "/api/analytics/forecast",
      "/api/analytics/user-segments",
      "/api/ai/sql",
      "/api/ai/kb/search",
      "/api/ai/triage",
      "/api/ai/stream",
      "/api/ai/actions/:actionId/confirm",
      "/api/v1/payment-intents",
      "/api/v1/reconciliation",
      "/api/v1/webhooks/sepay/:merchantId",
      "/api/v1/merchants/me"
    ]
  });
});

const healthRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.HEALTH_RATE_LIMIT_MAX || 60),
  keyGenerator: (req) => `health:ip:${getClientIp(req)}`,
  message: "Too many health check requests; retry shortly."
});

const wakeRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.WAKE_RATE_LIMIT_MAX || 5),
  keyGenerator: (req) => `wake:ip:${getClientIp(req)}`,
  message: "Too many wake requests; retry in a minute."
});

const healthHandler = async (req, res, next) => {
  try {
    // Public health probe stays cheap by using the cached DB status and never triggers
    // unauthenticated external restore calls or leaks internal config/latency/environment.
    const dbStatus = await checkDbAvailability({ force: false });
    const paymentsCrypto = isPaymentsCryptoConfigured()
      ? "ok"
      : isProductionRuntime()
        ? "misconfigured"
        : "unconfigured";

    return res.status(200).json({
      ok: true,
      service: "neoviet360-backend",
      db: dbStatus.available ? "connected" : "demo_fallback",
      mode: dbStatus.available ? "live" : "demo",
      payments_crypto: paymentsCrypto,
      ...getAiCapabilities(),
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    return next(err);
  }
};

// Prometheus text exposition; bearer METRICS_TOKEN required (503 when unset, 401 when wrong).
app.get("/api/metrics", metricsHandler());

app.get("/health", healthRateLimiter, healthHandler);
app.get("/api/health", healthRateLimiter, healthHandler);

app.post("/api/system/wake", wakeRateLimiter, async (req, res) => {
  const dbStatus = await checkDbAvailability({ force: false });
  if (dbStatus.available) {
    return res.status(200).json({
      ok: true,
      db: "connected",
      mode: "live",
      wakeTriggered: false,
      timestamp: new Date().toISOString()
    });
  }

  const wakeResult = await triggerSupabaseRestore();
  return res.status(200).json({
    ok: true,
    db: "demo_fallback",
    mode: "demo",
    wakeTriggered: Boolean(wakeResult?.triggered),
    timestamp: new Date().toISOString()
  });
});

app.use("/api/auth", authRoutes);
app.use("/api/accounts", accountsRoutes);
app.use("/api/transactions", transactionsRoutes);
app.use("/api/transfer", transferRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/internal/outbox", outboxRoutes);
app.use("/api/v1", paymentsV1Routes);
app.use("/api/internal", internalRoutes);
app.use("/api/invest", investRoutes);
app.use("/api", featuresRoutes);
app.use("/api", externalRoutes);
app.use("/api/payment", paymentRoutes);

app.use("/api/*", (req, res) => {
  res.status(404).json({ ok: false, message: "API route not found", path: req.originalUrl });
});

app.use((req, res) => {
  res.status(404).json({ ok: false, message: "Route not found" });
});

app.use(errorHandler);

module.exports = app;
