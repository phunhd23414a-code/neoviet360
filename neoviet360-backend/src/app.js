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
const { getAiCapabilities } = require("./controllers/ai.controller");
const { errorHandler } = require("./middleware/errorHandler");
const { checkDbAvailability, triggerSupabaseRestore } = require("./utils/dbHealth");

const app = express();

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

    // Log blocked origins for debugging
    console.warn(`CORS blocked for origin: ${origin}`);
    return callback(new Error(`CORS blocked for origin: ${origin}`));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"]
}));

// Handle preflight OPTIONS requests
app.options("*", cors());

app.use(express.json({ limit: "2mb" }));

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
      "/api/bills",
      "/api/split-bills",
      "/api/rewards",
      "/api/notifications",
      "/api/fx-rates",
      "/api/crypto",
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
      "/api/ai/actions/:actionId/confirm"
    ]
  });
});

const healthHandler = async (req, res, next) => {
  try {
    const force = req.query.force === "true";
    const shouldWake = req.query.wake === "true";
    const dbStatus = await checkDbAvailability({ force });

    let wakeResult = null;
    if (!dbStatus.available && shouldWake) {
      wakeResult = await triggerSupabaseRestore();
    }

    return res.status(200).json({
      ok: true,
      service: "neoviet360-backend",
      db: dbStatus.available ? "connected" : "demo_fallback",
      dbLatencyMs: dbStatus.latencyMs,
      mode: dbStatus.available ? "live" : "demo",
      ...getAiCapabilities(),
      wakeTriggered: Boolean(wakeResult?.triggered),
      ...(wakeResult ? { wake: wakeResult } : {}),
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || "development"
    });
  } catch (err) {
    return next(err);
  }
};

app.get("/health", healthHandler);
app.get("/api/health", healthHandler);

app.post("/api/system/wake", async (req, res) => {
  const dbStatus = await checkDbAvailability({ force: true });
  if (dbStatus.available) {
    return res.status(200).json({
      ok: true,
      db: "connected",
      mode: "live",
      dbLatencyMs: dbStatus.latencyMs,
      wakeTriggered: false,
      message: "Database is already awake and connected",
      timestamp: new Date().toISOString()
    });
  }

  const wakeResult = await triggerSupabaseRestore();
  return res.status(200).json({
    ok: true,
    db: "demo_fallback",
    mode: "demo",
    dbLatencyMs: dbStatus.latencyMs,
    wakeTriggered: Boolean(wakeResult.triggered),
    wake: wakeResult,
    timestamp: new Date().toISOString()
  });
});

app.use("/api/auth", authRoutes);
app.use("/api/accounts", accountsRoutes);
app.use("/api/transactions", transactionsRoutes);
app.use("/api/transfer", transferRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/ai", aiRoutes);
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
