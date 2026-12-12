/**
 * Analytics Controller — serves the pre-computed star-schema analytics artifact
 * (data/analytics_snapshot.json) to the BI Hub, optionally enriched with a
 * fast, non-blocking live probe of the PostgreSQL `analytics.*` schema.
 *
 * Design principles:
 *  - Never fail or block because the database is paused/unreachable.
 *  - Cache the snapshot in memory, reloading only when the file mtime changes.
 *  - Tolerate slight field-name variations in the snapshot contract.
 */
const fs = require("fs");
const path = require("path");

const resolveSnapshotPath = () => {
  const candidates = [
    path.join(process.cwd(), "data", "analytics_snapshot.json"),
    path.resolve(__dirname, "../../../data/analytics_snapshot.json")
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[1];
};
const SNAPSHOT_PATH = resolveSnapshotPath();

const resolveRegistryPath = () => {
  const candidates = [
    path.join(process.cwd(), "models", "model_registry.json"),
    path.resolve(__dirname, "../../../models/model_registry.json")
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[1];
};
const MODEL_REGISTRY_PATH = resolveRegistryPath();
const registryCache = { mtimeMs: 0, data: null };

const loadCardFraudSparkov = () => {
  try {
    if (!fs.existsSync(MODEL_REGISTRY_PATH)) {
      registryCache.data = null;
      return null;
    }
    const { mtimeMs } = fs.statSync(MODEL_REGISTRY_PATH);
    if (registryCache.data !== null && registryCache.mtimeMs === mtimeMs) {
      return registryCache.data;
    }
    const parsed = JSON.parse(fs.readFileSync(MODEL_REGISTRY_PATH, "utf8"));
    const entry = parsed && parsed.models && parsed.models.card_fraud_sparkov ? parsed.models.card_fraud_sparkov : null;
    registryCache.data = entry;
    registryCache.mtimeMs = mtimeMs;
    return entry;
  } catch (err) {
    console.error("[analytics] Failed to load model registry:", err.message);
    return registryCache.data || null;
  }
};
const DB_PROBE_TIMEOUT_MS = 1500;
const DB_PROBE_TTL_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// Snapshot loading (cached by mtime)
// ---------------------------------------------------------------------------
const snapshotCache = { mtimeMs: 0, data: null, error: null };

const buildSkeleton = () => ({
  generated_at: null,
  dataset_version: "not-generated",
  data_source: "unavailable",
  row_counts: { users: 0, accounts: 0, transactions: 0, months: 0 },
  summary: {
    total_income_vnd: 0,
    total_expense_vnd: 0,
    net_cashflow_vnd: 0,
    avg_saving_rate_pct: 0,
    total_transactions: 0,
    active_users: 0,
    anomaly_count: 0,
    anomaly_rate_pct: 0,
    fx_volume_pct: 0,
    budget_overrun_users_pct: 0
  },
  data_quality: { passed_checks: 0, total_checks: 0, score_pct: 0, checks: [] },
  monthly_spending: [],
  category_breakdown: [],
  fx_breakdown: [],
  cohort_retention: { cohorts: [], months: [], matrix: [] },
  anomalies: { summary: {}, model_comparison: [], top_alerts: [] },
  forecast: { horizon_months: 0, best_model: null, model_comparison: [], feature_importance: [], history_and_forecast: [] },
  user_segments: { algorithm: null, k: 0, silhouette_score: null, segments: [] },
  business_insights: [],
  _snapshot_missing: true
});

const loadSnapshot = () => {
  try {
    if (!fs.existsSync(SNAPSHOT_PATH)) {
      snapshotCache.data = null;
      snapshotCache.error = "snapshot_not_generated";
      return buildSkeleton();
    }
    const { mtimeMs } = fs.statSync(SNAPSHOT_PATH);
    if (snapshotCache.data && snapshotCache.mtimeMs === mtimeMs) {
      return snapshotCache.data;
    }
    const raw = fs.readFileSync(SNAPSHOT_PATH, "utf8");
    const parsed = JSON.parse(raw);
    snapshotCache.data = normalizeSnapshot(parsed);
    snapshotCache.mtimeMs = mtimeMs;
    snapshotCache.error = null;
    return snapshotCache.data;
  } catch (err) {
    console.error("[analytics] Failed to load snapshot:", err.message);
    snapshotCache.error = err.message;
    // Serve last good copy if we have one, otherwise the skeleton.
    return snapshotCache.data || buildSkeleton();
  }
};

// ---------------------------------------------------------------------------
// Normalization helpers (tolerate field-name drift)
// ---------------------------------------------------------------------------
const pick = (obj, keys, fallback = undefined) => {
  if (!obj || typeof obj !== "object") return fallback;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return fallback;
};

const asArray = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const toNum = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const normalizeSnapshot = (raw) => {
  const s = asObject(raw);
  const skeleton = buildSkeleton();
  delete skeleton._snapshot_missing;

  const summary = { ...skeleton.summary, ...asObject(pick(s, ["summary", "kpis", "kpi_summary"])) };

  const dqRaw = asObject(pick(s, ["data_quality", "dq", "quality"]));
  const checks = asArray(pick(dqRaw, ["checks", "results"], [])).map((c) => {
    const passed = c.passed !== undefined ? !!c.passed : String(c.status || "").toUpperCase() === "PASS";
    return { ...c, passed, status: c.status || (passed ? "PASS" : "FAIL") };
  });
  const passedChecks = toNum(pick(dqRaw, ["passed_checks", "passed"]), checks.filter((c) => c.passed).length);
  const totalChecks = toNum(pick(dqRaw, ["total_checks", "total"]), checks.length);
  const data_quality = {
    ...dqRaw,
    passed_checks: passedChecks,
    total_checks: totalChecks,
    score_pct: toNum(
      pick(dqRaw, ["score_pct", "pass_rate_pct", "score"]),
      totalChecks ? Math.round((passedChecks / totalChecks) * 1000) / 10 : 0
    ),
    checks
  };

  const monthly_spending = asArray(pick(s, ["monthly_spending", "monthly_cashflow", "monthly"], [])).map((m) => ({
    ...m,
    month: pick(m, ["month", "year_month", "period"]),
    total_income: toNum(pick(m, ["total_income", "income", "total_income_vnd"])),
    total_expense: toNum(pick(m, ["total_expense", "expense", "total_expense_vnd"])),
    net_cashflow: toNum(pick(m, ["net_cashflow", "net", "net_cashflow_vnd"])),
    saving_rate_pct: toNum(pick(m, ["saving_rate_pct", "saving_rate"]))
  }));

  const category_breakdown = asArray(pick(s, ["category_breakdown", "categories", "category_spending"], [])).map((c) => ({
    ...c,
    category: pick(c, ["category", "category_code", "code"]),
    total_amount: toNum(pick(c, ["total_amount", "amount", "total_amount_vnd", "spend_vnd"])),
    tx_count: toNum(pick(c, ["tx_count", "transaction_count", "count"]))
  }));

  const fx_breakdown = asArray(pick(s, ["fx_breakdown", "currency_breakdown", "fx"], []));

  const cohortRaw = asObject(pick(s, ["cohort_retention", "retention", "cohorts"]));
  const cohort_retention = {
    ...cohortRaw,
    cohorts: asArray(cohortRaw.cohorts),
    months: asArray(pick(cohortRaw, ["months", "periods"], [])),
    matrix: asArray(pick(cohortRaw, ["matrix", "retention_matrix", "values"], []))
  };

  const anomRaw = asObject(pick(s, ["anomalies", "anomaly_detection"]));
  const anomalies = {
    ...anomRaw,
    summary: asObject(anomRaw.summary),
    model_comparison: asArray(anomRaw.model_comparison),
    top_alerts: asArray(pick(anomRaw, ["top_alerts", "alerts", "flagged"], [])).map((a) => ({
      ...a,
      severity: String(pick(a, ["severity", "risk_level"], "LOW")).toUpperCase(),
      risk_score: toNum(pick(a, ["risk_score", "score", "anomaly_score"])),
      amount_vnd: toNum(pick(a, ["amount_vnd", "amount", "amount_original"])),
      reason: pick(a, ["reason", "reason_vi", "reason_en"], "")
    }))
  };

  const fcRaw = asObject(pick(s, ["forecast", "forecasting"]));
  const forecast = {
    ...skeleton.forecast,
    ...fcRaw,
    model_comparison: asArray(fcRaw.model_comparison).map((m) => ({
      ...m,
      mae: toNum(pick(m, ["mae", "mae_vnd"])),
      rmse: toNum(pick(m, ["rmse", "rmse_vnd"])),
      mape: toNum(pick(m, ["mape", "mape_pct"])),
      r2: toNum(pick(m, ["r2", "r_squared"]))
    })),
    feature_importance: asArray(fcRaw.feature_importance).map((f) => {
      const pct = pick(f, ["importance_pct"]);
      return {
        ...f,
        importance: pct !== undefined ? toNum(pct) / 100 : toNum(pick(f, ["importance", "weight"]))
      };
    }),
    history_and_forecast: asArray(pick(fcRaw, ["history_and_forecast", "series", "timeline"], [])).map((p) => ({
      ...p,
      actual: pick(p, ["actual", "actual_expense"], null),
      predicted: pick(p, ["predicted", "predicted_expense", "forecast"], null),
      is_forecast: !!p.is_forecast
    }))
  };

  const segRaw = asObject(pick(s, ["user_segments", "segments", "segmentation"]));
  const user_segments = {
    ...skeleton.user_segments,
    ...segRaw,
    segments: asArray(Array.isArray(segRaw) ? segRaw : segRaw.segments).map((g) => ({
      ...g,
      recommendation: pick(g, ["recommendation", "recommendation_vi", "recommendation_en"], "")
    }))
  };

  return {
    ...s,
    generated_at: pick(s, ["generated_at", "generatedAt", "created_at"], null),
    dataset_version: pick(s, ["dataset_version", "version"], "unknown"),
    data_source: pick(s, ["data_source", "source"], "synthetic_star_schema"),
    row_counts: { ...skeleton.row_counts, ...asObject(s.row_counts) },
    summary,
    data_quality,
    monthly_spending,
    category_breakdown,
    fx_breakdown,
    cohort_retention,
    anomalies,
    forecast,
    user_segments,
    business_insights: asArray(pick(s, ["business_insights", "insights"], []))
  };
};

// ---------------------------------------------------------------------------
// Optional live Postgres probe (never blocks > 1.5s, never throws)
// ---------------------------------------------------------------------------
const dbProbeCache = { checkedAt: 0, result: null, inflight: null };

const probeLiveWarehouse = async () => {
  const now = Date.now();
  if (dbProbeCache.result && now - dbProbeCache.checkedAt < DB_PROBE_TTL_MS) {
    return dbProbeCache.result;
  }
  if (dbProbeCache.inflight) return dbProbeCache.inflight;

  const offline = (reason) => ({ live: false, fact_transaction_rows: null, reason });

  dbProbeCache.inflight = (async () => {
    let result;
    let timer;
    try {
      if (!process.env.DATABASE_URL) {
        result = offline("database_url_not_configured");
      } else {
        const prisma = require("../config/prisma");
        const query = prisma
          .$queryRawUnsafe("SELECT COUNT(*)::bigint AS n FROM analytics.fact_transaction")
          .then((rows) => ({ live: true, fact_transaction_rows: Number(rows?.[0]?.n ?? 0), reason: null }));
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => resolve(offline("timeout")), DB_PROBE_TIMEOUT_MS);
        });
        result = await Promise.race([query.catch((err) => offline(String(err?.code || err?.message || "query_failed").slice(0, 120))), timeout]);
      }
    } catch (err) {
      result = offline(String(err?.message || "probe_failed").slice(0, 120));
    } finally {
      if (timer) clearTimeout(timer);
    }
    dbProbeCache.result = result;
    dbProbeCache.checkedAt = Date.now();
    dbProbeCache.inflight = null;
    return result;
  })();

  return dbProbeCache.inflight;
};

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------
const respond = async (res, buildData) => {
  try {
    const snapshot = loadSnapshot();
    const probe = await probeLiveWarehouse();
    const source = probe.live ? "postgres_analytics_plus_snapshot" : "star_schema_snapshot";

    res.set("Cache-Control", "public, max-age=60");
    return res.json({
      ok: true,
      source,
      generated_at: snapshot.generated_at,
      meta: {
        serving_source: source,
        dataset_version: snapshot.dataset_version,
        data_source: snapshot.data_source,
        snapshot_available: !snapshot._snapshot_missing,
        snapshot_error: snapshotCache.error,
        warehouse: probe
      },
      data: buildData(snapshot)
    });
  } catch (err) {
    console.error("[analytics] handler error:", err);
    return res.status(500).json({ ok: false, error: "analytics_unavailable", message: err.message });
  }
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------
exports.getFullDashboard = (req, res) =>
  respond(res, (s) => ({
    ...s,
    card_fraud_sparkov: loadCardFraudSparkov()
  }));

exports.getSummary = (req, res) =>
  respond(res, (s) => ({
    summary: s.summary,
    data_quality: s.data_quality,
    row_counts: s.row_counts,
    fx_breakdown: s.fx_breakdown,
    business_insights: s.business_insights,
    dataset_version: s.dataset_version
  }));

exports.getMonthlySpending = (req, res) => respond(res, (s) => ({ monthly_spending: s.monthly_spending }));

exports.getCategoryBreakdown = (req, res) =>
  respond(res, (s) => ({ category_breakdown: s.category_breakdown, fx_breakdown: s.fx_breakdown }));

exports.getCashflow = (req, res) =>
  respond(res, (s) => {
    const trend = s.monthly_spending.map((m) => ({
      month: m.month,
      total_income: m.total_income,
      total_expense: m.total_expense,
      net_cashflow: m.net_cashflow,
      saving_rate_pct: m.saving_rate_pct
    }));
    const positiveMonths = trend.filter((m) => m.net_cashflow > 0).length;
    return {
      summary: {
        total_income_vnd: toNum(s.summary.total_income_vnd),
        total_expense_vnd: toNum(s.summary.total_expense_vnd),
        net_cashflow_vnd: toNum(s.summary.net_cashflow_vnd),
        avg_saving_rate_pct: toNum(s.summary.avg_saving_rate_pct),
        months: trend.length,
        positive_cashflow_months: positiveMonths,
        avg_monthly_net_cashflow_vnd: trend.length
          ? Math.round(trend.reduce((acc, m) => acc + m.net_cashflow, 0) / trend.length)
          : 0
      },
      trend,
      recurring_summary: s.recurring_summary || null
    };
  });

exports.getCohortRetention = (req, res) => respond(res, (s) => ({ cohort_retention: s.cohort_retention }));

exports.getAnomalies = (req, res) =>
  respond(res, (s) => {
    const limitRaw = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 20;
    const severity = req.query.severity ? String(req.query.severity).toUpperCase() : null;
    let alerts = s.anomalies.top_alerts;
    if (severity) alerts = alerts.filter((a) => a.severity === severity);
    return {
      anomalies: {
        ...s.anomalies,
        top_alerts: alerts.slice(0, limit),
        filter: { limit, severity, matched: alerts.length }
      },
      card_fraud_sparkov: loadCardFraudSparkov()
    };
  });

exports.getForecast = (req, res) => respond(res, (s) => ({ forecast: s.forecast }));

exports.getUserSegments = (req, res) => respond(res, (s) => ({ user_segments: s.user_segments }));

// Exposed for tests.
exports._internal = { loadSnapshot, loadCardFraudSparkov, normalizeSnapshot, probeLiveWarehouse, SNAPSHOT_PATH, MODEL_REGISTRY_PATH };
