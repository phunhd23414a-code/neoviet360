const fs = require("fs");
const path = require("path");
const prisma = require("../config/prisma");
const crypto = require("crypto");
const { checkDbAvailability, isSharedAccount, DEMO_USER } = require("../utils/dbHealth");
const { getUserSpending } = require("../utils/userSpending");
const { createActionValidator, simulatedAlertValidator, executeAction, createPgActionStore } = require("../utils/aiActions");
const { redactUntrusted } = require("../observability/redact");
const { logger } = require("../observability/logger");
const { seedPgVectorCorpus } = require("../utils/pgvectorSeed");

// Per-feature lazy loaders with STATIC string literals so Vercel's @vercel/nft
// file tracer bundles every compiled AI module and its npm dependencies cleanly,
// while keeping cold starts and /api/health instantaneous.
let cachedConfig = null;
let cachedLang = null;
let cachedKb = null;
let cachedHitl = null;
let cachedNl2Sql = null;
let cachedTriage = null;
let cachedStream = null;

function safeLoad(cacheGetter, cacheSetter, loaderFn) {
  const existing = cacheGetter();
  if (existing) return existing;
  try {
    const mod = loaderFn();
    cacheSetter(mod);
    return mod;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : "LOAD_ERROR";
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[ai.controller] Failed to load AI module (${code}): ${msg}`);
    return null;
  }
}

function loadConfigModule() {
  return safeLoad(
    () => cachedConfig,
    (m) => {
      cachedConfig = m;
    },
    () => require("../../../neoviet360-ai/dist/config")
  );
}

function loadLangModule() {
  return safeLoad(
    () => cachedLang,
    (m) => {
      cachedLang = m;
    },
    () => require("../../../neoviet360-ai/dist/lang")
  );
}

/** 503 in the language of the question; the reason is only in the server log. */
function sendUnavailable(res, question, reason) {
  logger.warn("AI request refused", { type: "ai", reason });
  const lang = loadLangModule();
  return res.status(503).json({
    ok: false,
    message: lang
      ? lang.aiUnavailableMessage(lang.detectLang(question))
      : "Trợ lý AI chưa được bật trên máy chủ này. Vui lòng thử lại sau."
  });
}

/** Text for an upstream failure; provider errors (model names, quotas, urls) stay in the server log. */
function upstreamMessage(err, question) {
  logger.error("AI upstream error", {
    type: "ai",
    error_message: redactUntrusted(err instanceof Error ? err.message : String(err), 300)
  });
  const lang = loadLangModule();
  return lang
    ? lang.aiErrorMessage(lang.detectLang(question))
    : "Trợ lý AI đang gặp sự cố hoặc quá tải. Vui lòng thử lại sau ít phút.";
}

const sessionUserId = (req) => String(req.userId || req.user?.id || DEMO_USER.id);

/** Demo sessions, and every session while the database is down, work on demo data. */
async function sessionContext(req) {
  const databaseUp = (await checkDbAvailability()).available;
  return { userId: sessionUserId(req), databaseUp, demo: Boolean(req.user?.mock) || !databaseUp };
}

/** Proposals are shared by all server instances through Postgres; memory is only for running without a database. */
function actionStore(hitlMod, databaseUp) {
  return databaseUp ? createPgActionStore(hitlMod) : hitlMod.defaultHitlStore;
}

function loadKbModule() {
  return safeLoad(
    () => cachedKb,
    (m) => {
      cachedKb = m;
    },
    () => require("../../../neoviet360-ai/dist/rag/pgvectorRetriever")
  );
}

function loadHitlModule() {
  return safeLoad(
    () => cachedHitl,
    (m) => {
      cachedHitl = m;
    },
    () => require("../../../neoviet360-ai/dist/actions/hitlStore")
  );
}

function loadNl2SqlModule() {
  return safeLoad(
    () => cachedNl2Sql,
    (m) => {
      cachedNl2Sql = m;
    },
    () => require("../../../neoviet360-ai/dist/nl2sql/nl2sqlGraph")
  );
}

function loadTriageModule() {
  return safeLoad(
    () => cachedTriage,
    (m) => {
      cachedTriage = m;
    },
    () => require("../../../neoviet360-ai/dist/triage/triageAgent")
  );
}

function loadStreamModule() {
  return safeLoad(
    () => cachedStream,
    (m) => {
      cachedStream = m;
    },
    () => require("../../../neoviet360-ai/dist/chat/streamCopilot")
  );
}

function hasBuiltAiDist() {
  return fs.existsSync(path.resolve(__dirname, "../../../neoviet360-ai/dist/index.js"));
}

function hasKbCorpus() {
  const candidates = [
    path.join(process.cwd(), "data", "ai", "kb_chunks.json"),
    path.resolve(__dirname, "../../../data/ai/kb_chunks.json"),
    path.join(process.cwd(), "data", "ai", "kb_index.json"),
    path.resolve(__dirname, "../../../data/ai/kb_index.json")
  ];
  return candidates.some((p) => fs.existsSync(p));
}

function isGeminiKeyConfigured() {
  const cfg = loadConfigModule();
  if (cfg && typeof cfg.isAiConfigured === "function") {
    return cfg.isAiConfigured();
  }
  return Boolean(String(process.env.GEMINI_API_KEY || "").trim());
}

// Per-user/IP rate limiting is enforced by Express middleware in routes/ai.routes.js.

function loadAnalyticsSnapshot() {
  const candidates = [
    path.join(process.cwd(), "data", "analytics_snapshot.json"),
    path.resolve(__dirname, "../../../data/analytics_snapshot.json")
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

const WAREHOUSE_FILLED_TTL_MS = 5 * 60 * 1000;
let warehouseFilledAt = 0;

/** Rows always come from the validated SQL. An empty or unreachable warehouse is reported as such, never filled in. */
function buildSqlExecutor() {
  return async (validatedSql) => {
    const t0 = Date.now();
    const noRows = (executionMode) => ({ rows: [], executionMode, latencyMs: Date.now() - t0 });
    if (!(await checkDbAvailability()).available) return noRows("unavailable");

    if (Date.now() - warehouseFilledAt > WAREHOUSE_FILLED_TTL_MS) {
      let probe;
      try {
        probe = await prisma.$queryRawUnsafe("SELECT EXISTS(SELECT 1 FROM analytics.fact_transaction) AS has_rows");
      } catch {
        return noRows("unavailable");
      }
      if (!probe?.[0]?.has_rows) return noRows("no_data");
      warehouseFilledAt = Date.now();
    }

    const rows = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL TRANSACTION READ ONLY");
        await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '3000ms'");
        return tx.$queryRawUnsafe(validatedSql);
      },
      { timeout: 4500 }
    );
    return { rows: Array.isArray(rows) ? rows : [], executionMode: "live_postgres", latencyMs: Date.now() - t0 };
  };
}

function buildPgVectorQuery() {
  return async (embeddingLiteral, queryText, k, mode) => {
    const dbStatus = await checkDbAvailability();
    if (!dbStatus.available) return [];

    if (mode === "fts" || !embeddingLiteral) {
      return prisma.$queryRawUnsafe(
        `SELECT chunk_id, doc_id, doc_number, title, section, citation, category, kind, url, status_note, content,
                (SELECT COUNT(*)::int FROM analytics.ai_knowledge_chunks) AS corpus_size,
                ts_rank_cd(tsv, plainto_tsquery('simple', $1))::float8 AS score,
                NULL::int AS vector_rank,
                ROW_NUMBER() OVER (ORDER BY ts_rank_cd(tsv, plainto_tsquery('simple', $1)) DESC)::int AS fts_rank
         FROM analytics.ai_knowledge_chunks
         WHERE tsv @@ plainto_tsquery('simple', $1)
         ORDER BY score DESC
         LIMIT $2`,
        queryText,
        k
      );
    }

    if (mode === "vector") {
      return prisma.$queryRawUnsafe(
        `SELECT chunk_id, doc_id, doc_number, title, section, citation, category, kind, url, status_note, content,
                (SELECT COUNT(*)::int FROM analytics.ai_knowledge_chunks) AS corpus_size,
                (1 - (embedding <=> $1::vector))::float8 AS score,
                ROW_NUMBER() OVER (ORDER BY embedding <=> $1::vector ASC)::int AS vector_rank,
                NULL::int AS fts_rank
         FROM analytics.ai_knowledge_chunks
         WHERE embedding IS NOT NULL
         ORDER BY embedding <=> $1::vector ASC
         LIMIT $2`,
        embeddingLiteral,
        k
      );
    }

    // Hybrid RRF in PostgreSQL: weighted 1.5x pgvector cosine rank + 1.0x tsvector FTS rank
    return prisma.$queryRawUnsafe(
      `WITH vec AS (
         SELECT chunk_id, ROW_NUMBER() OVER (ORDER BY embedding <=> $1::vector ASC)::int AS v_rank
         FROM analytics.ai_knowledge_chunks
         WHERE embedding IS NOT NULL
         LIMIT 40
       ),
       fts AS (
         SELECT chunk_id, ROW_NUMBER() OVER (ORDER BY ts_rank_cd(tsv, plainto_tsquery('simple', $2)) DESC)::int AS f_rank
         FROM analytics.ai_knowledge_chunks
         WHERE tsv @@ plainto_tsquery('simple', $2)
         LIMIT 40
       )
       SELECT c.chunk_id, c.doc_id, c.doc_number, c.title, c.section, c.citation, c.category, c.kind, c.url, c.status_note, c.content,
              (SELECT COUNT(*)::int FROM analytics.ai_knowledge_chunks) AS corpus_size,
              (COALESCE(1.5 / (60 + v.v_rank), 0) + COALESCE(1.0 / (60 + f.f_rank), 0))::float8 AS score,
              v.v_rank AS vector_rank,
              f.f_rank AS fts_rank
       FROM analytics.ai_knowledge_chunks c
       LEFT JOIN vec v ON v.chunk_id = c.chunk_id
       LEFT JOIN fts f ON f.chunk_id = c.chunk_id
       WHERE v.v_rank IS NOT NULL OR f.f_rank IS NOT NULL
       ORDER BY score DESC
       LIMIT $3`,
      embeddingLiteral,
      queryText,
      k
    );
  };
}

function getAiCapabilities() {
  const distBuilt = hasBuiltAiDist();
  const hasKey = Boolean(String(process.env.GEMINI_API_KEY || "").trim());
  const kbExists = hasKbCorpus();
  const ready = Boolean(distBuilt && hasKey);
  return {
    ai_ready: ready,
    ai_nl2sql_ready: ready,
    ai_langgraph_ready: ready,
    ai_pgvector_ready: Boolean(distBuilt && kbExists),
    ai_triage_ready: ready,
    ai_stream_ready: ready,
    ai_dist_loaded: distBuilt
  };
}

async function nl2sqlHandler(req, res) {
  try {
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (question.length < 3 || question.length > 1000) {
      return res.status(400).json({
        ok: false,
        message: "question must be a string between 3 and 1000 characters."
      });
    }

    if (!isGeminiKeyConfigured()) {
      return sendUnavailable(res, question, "GEMINI_API_KEY is not configured");
    }

    const nl2sqlMod = loadNl2SqlModule();
    if (!nl2sqlMod) {
      return sendUnavailable(res, question, "AI build output is missing");
    }

    const result = await nl2sqlMod.runGuardedNl2Sql({
      question,
      sqlExecutor: buildSqlExecutor()
    });
    if (result.blocked) {
      return res.status(400).json(result);
    }
    return res.status(200).json(result);
  } catch (err) {
    return res.status(502).json({ ok: false, message: upstreamMessage(err, req.body?.question) });
  }
}

async function kbSearchHandler(req, res) {
  try {
    const q = typeof req.query?.q === "string" ? req.query.q.trim() : "";
    const k = Math.max(1, Math.min(Number(req.query?.k || 4), 10));
    const mode = ["hybrid", "vector", "fts"].includes(String(req.query?.mode || "hybrid"))
      ? String(req.query?.mode || "hybrid")
      : "hybrid";
    if (q.length < 2 || q.length > 300) {
      return res.status(400).json({ ok: false, message: "q must be 2-300 characters." });
    }

    const kbMod = loadKbModule();
    if (!kbMod) {
      return sendUnavailable(res, q, "AI build output is missing");
    }

    const result = await kbMod.searchBankingKb({
      query: q,
      k,
      mode,
      pgVectorQuery: buildPgVectorQuery()
    });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    return res.status(502).json({ ok: false, message: upstreamMessage(err, req.query?.q) });
  }
}

async function triageHandler(req, res) {
  try {
    if (!isGeminiKeyConfigured()) {
      return sendUnavailable(res, req.body?.question, "GEMINI_API_KEY is not configured");
    }

    const triageMod = loadTriageModule();
    const kbMod = loadKbModule();
    if (!triageMod || !kbMod || !loadHitlModule()) {
      return sendUnavailable(res, req.body?.question, "AI build output is missing");
    }

    const snap = loadAnalyticsSnapshot();
    const topAlerts = Array.isArray(snap?.anomalies?.top_alerts) ? snap.anomalies.top_alerts : [];
    let alert = req.body?.alert && typeof req.body.alert === "object" ? req.body.alert : null;

    if (!alert && req.body?.transaction_id) {
      alert =
        topAlerts.find(
          (a) =>
            String(a.transaction_id || a.id || "") === String(req.body.transaction_id)
        ) || null;
    }
    if (!alert) {
      alert = topAlerts[0] || {
        transaction_id: "tx_demo_anomaly_01",
        category: "TRAVEL",
        amount: 28500000,
        currency: "VND",
        severity: "HIGH",
        anomaly_score: 0.91
      };
    }

    const session = await sessionContext(req);
    const hitlMod = loadHitlModule();
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : undefined;

    const result = await triageMod.runAnomalyTriage({
      userId: session.userId,
      hitlStore: actionStore(hitlMod, session.databaseUp),
      validateAction: async (action) => simulatedAlertValidator(action),
      alert,
      question,
      forecastContext: snap?.forecast
        ? { best_model: snap.forecast.best_model, horizon_months: snap.forecast.horizon_months }
        : undefined,
      kbSearch: (opts) =>
        kbMod.searchBankingKb({
          ...opts,
          pgVectorQuery: buildPgVectorQuery()
        })
    });
    if (result.blocked) {
      return res.status(400).json(result);
    }
    return res.status(200).json(result);
  } catch (err) {
    return res.status(502).json({ ok: false, message: upstreamMessage(err, req.body?.question) });
  }
}

async function streamCopilotHandler(req, res) {
  try {
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (question.length < 2 || question.length > 1000) {
      return res.status(400).json({ ok: false, message: "question must be 2-1000 characters." });
    }
    if (!isGeminiKeyConfigured()) {
      return sendUnavailable(res, question, "GEMINI_API_KEY is not configured");
    }

    const streamMod = loadStreamModule();
    const kbMod = loadKbModule();
    const hitlMod = loadHitlModule();
    if (!streamMod || !kbMod || !hitlMod) {
      return sendUnavailable(res, question, "AI build output is missing");
    }

    const session = await sessionContext(req);

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();

    const writer = {
      writeEvent(event, data) {
        if (res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    const history = (Array.isArray(req.body?.history) ? req.body.history : [])
      .filter((m) => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string")
      .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));

    try {
      await streamMod.runStreamingCopilot({
        question,
        userId: session.userId,
        history,
        hitlStore: actionStore(hitlMod, session.databaseUp),
        validateAction: createActionValidator(session),
        // The user comes from the verified session, never from the model or the request body.
        userSpending: (range) => getUserSpending({ ...range, userId: session.userId, demo: session.demo }),
        sqlExecutor: buildSqlExecutor(),
        kbSearch: (opts) =>
          kbMod.searchBankingKb({
            ...opts,
            pgVectorQuery: buildPgVectorQuery()
          }),
        writer
      });
    } catch (err) {
      writer.writeEvent("error", { message: upstreamMessage(err, question) });
      writer.writeEvent("done", { ok: false });
    } finally {
      if (!res.writableEnded) res.end();
    }
  } catch (err) {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    return res.status(502).json({ ok: false, message: upstreamMessage(err, req.body?.question) });
  }
}

async function listActionsHandler(req, res) {
  try {
    const hitlMod = loadHitlModule();
    if (!hitlMod) return sendUnavailable(res, "", "AI build output is missing");
    const { userId, databaseUp } = await sessionContext(req);
    // The published demo accounts are used by many visitors: do not show one visitor's requests to another.
    const actions =
      req.user?.mock || isSharedAccount(req.user) ? [] : await actionStore(hitlMod, databaseUp).listForUser(userId);
    return res.status(200).json({ ok: true, actions });
  } catch (err) {
    return res.status(500).json({ ok: false, message: actionErrorMessage(err) });
  }
}

function actionErrorMessage(err) {
  logger.error("AI action failed", {
    type: "ai",
    error_message: redactUntrusted(err instanceof Error ? err.message : String(err), 300)
  });
  return "Chưa xử lý được đề xuất do lỗi hệ thống, không có gì thay đổi. Vui lòng thử lại.";
}

/** Shared by confirm and reject: who is asking, and the store that holds their proposals. */
async function resolveAction(req, res, work) {
  try {
    const hitlMod = loadHitlModule();
    if (!hitlMod) return sendUnavailable(res, "", "AI build output is missing");
    const actorUserId = String(req.userId || req.user?.id || "");
    if (!actorUserId) {
      return res.status(401).json({ ok: false, message: "Bạn cần đăng nhập để xử lý đề xuất này." });
    }
    const session = await sessionContext(req);
    const store = actionStore(hitlMod, session.databaseUp);
    const outcome = await work(store, String(req.params.actionId || "").trim(), actorUserId, session);
    return res.status(outcome.statusCode).json({ ...outcome, message: outcome.message || outcome.error });
  } catch (err) {
    return res.status(500).json({ ok: false, message: actionErrorMessage(err) });
  }
}

const confirmActionHandler = (req, res) =>
  resolveAction(req, res, (store, actionId, userId, { demo }) =>
    store.confirmProposal(actionId, userId, (proposal, client) => executeAction(proposal, { demo, client }))
  );

const rejectActionHandler = (req, res) =>
  resolveAction(req, res, (store, actionId, userId) => store.rejectProposal(actionId, userId));

/** AI_OPERATOR_SECRET in the x-operator-secret header; closed when the variable is unset or short. */
function isOperator(req) {
  const secret = String(process.env.AI_OPERATOR_SECRET || "");
  const given = String(req.headers?.["x-operator-secret"] || "");
  if (secret.length < 16 || !given) return false;
  const digest = (v) => crypto.createHash("sha256").update(v).digest();
  return crypto.timingSafeEqual(digest(given), digest(secret));
}

async function bootstrapKbHandler(req, res) {
  try {
    // Not tied to the admin account: its password is published on the login page.
    if (!isOperator(req)) {
      return res.status(403).json({ ok: false, message: "Chỉ người vận hành hệ thống được nạp lại kho tri thức." });
    }
    const dbStatus = await checkDbAvailability({ force: true });
    if (!dbStatus.available) {
      return res.status(503).json({
        ok: false,
        message: "PostgreSQL database is currently unavailable."
      });
    }
    const result = await seedPgVectorCorpus(prisma, { force: Boolean(req.body?.force) });
    return res.status(200).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ ok: false, message: `pgvector bootstrap failed: ${msg.slice(0, 200)}` });
  }
}

module.exports = {
  getAiCapabilities,
  buildSqlExecutor,
  nl2sqlHandler,
  kbSearchHandler,
  bootstrapKbHandler,
  triageHandler,
  streamCopilotHandler,
  listActionsHandler,
  confirmActionHandler,
  rejectActionHandler
};
