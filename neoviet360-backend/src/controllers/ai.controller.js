const fs = require("fs");
const path = require("path");
const prisma = require("../config/prisma");
const { checkDbAvailability, DEMO_USER } = require("../utils/dbHealth");
const { seedPgVectorCorpus } = require("../utils/pgvectorSeed");

// Per-feature lazy loaders with STATIC string literals so Vercel's @vercel/nft
// file tracer bundles every compiled AI module and its npm dependencies cleanly,
// while keeping cold starts and /api/health instantaneous.
let cachedConfig = null;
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

// In-process sliding-window rate limiter so public deploys cannot drain the Gemini quota.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_CALLS = Math.max(1, Number(process.env.AI_SQL_MAX_PER_MIN || 20));
const rateHits = [];

function allowRate() {
  const now = Date.now();
  while (rateHits.length > 0 && now - rateHits[0] >= RATE_WINDOW_MS) {
    rateHits.shift();
  }
  if (rateHits.length >= RATE_MAX_CALLS) return false;
  rateHits.push(now);
  return true;
}

function loadAnalyticsSnapshot() {
  const candidates = [
    path.join(process.cwd(), "data", "analytics_snapshot.json"),
    path.resolve(__dirname, "../../../data/analytics_snapshot.json")
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function loadSnapshotRowsForFallback(sql) {
  const snap = loadAnalyticsSnapshot();
  if (!snap) return [];
  const lower = String(sql || "").toLowerCase();
  const limMatch = lower.match(/\blimit\s+(\d+)/);
  const limit = limMatch ? Math.max(1, Math.min(Number(limMatch[1]), 50)) : 20;

  if (lower.includes("category")) {
    const list = Array.isArray(snap.category_breakdown) ? snap.category_breakdown : [];
    return list.slice(0, limit);
  }
  if (lower.includes("currency") || lower.includes("fx")) {
    const list = Array.isArray(snap.fx_breakdown) ? snap.fx_breakdown : [];
    return list.slice(0, limit);
  }
  if (lower.includes("monthly") || lower.includes("month") || lower.includes("cashflow")) {
    const list = Array.isArray(snap.monthly_spending) ? snap.monthly_spending : [];
    return list.slice(0, limit);
  }
  if (lower.includes("segment") || lower.includes("dim_user")) {
    const list = Array.isArray(snap.user_segments?.groups)
      ? snap.user_segments.groups
      : Array.isArray(snap.user_segments)
        ? snap.user_segments
        : [];
    if (list.length > 0) return list.slice(0, limit);
  }
  if (lower.includes("cohort")) {
    const list = Array.isArray(snap.cohort_retention?.cohorts) ? snap.cohort_retention.cohorts : [];
    if (list.length > 0) return list.slice(0, limit);
  }
  if (lower.includes("anomal")) {
    const list = Array.isArray(snap.anomalies?.top_alerts) ? snap.anomalies.top_alerts : [];
    if (list.length > 0) return list.slice(0, limit);
  }
  return snap.summary ? [snap.summary] : [];
}

function buildSqlExecutor() {
  return async (validatedSql) => {
    const t0 = Date.now();
    const dbStatus = await checkDbAvailability();
    if (!dbStatus.available) {
      return {
        rows: loadSnapshotRowsForFallback(validatedSql),
        executionMode: "snapshot_fallback",
        latencyMs: Date.now() - t0
      };
    }

    const rows = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL TRANSACTION READ ONLY");
        await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '3000ms'");
        return tx.$queryRawUnsafe(validatedSql);
      },
      { timeout: 4500 }
    );

    const arr = Array.isArray(rows) ? rows : [];
    // If live analytics.* Star Schema tables have not been populated by ETL yet (0 rows in fact_transaction),
    // transparently serve the precomputed analytics_snapshot.json tables while keeping AST validation live.
    if (arr.length === 0) {
      try {
        const probe = await prisma.$queryRawUnsafe(
          "SELECT EXISTS(SELECT 1 FROM analytics.fact_transaction LIMIT 1) AS has_rows"
        );
        if (!probe?.[0]?.has_rows) {
          return {
            rows: loadSnapshotRowsForFallback(validatedSql),
            executionMode: "snapshot_fallback",
            latencyMs: Date.now() - t0
          };
        }
      } catch {
        // Ignore probe failure and return live empty result
      }
    }

    return {
      rows: arr,
      executionMode: "live_postgres",
      latencyMs: Date.now() - t0
    };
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
      return res.status(503).json({
        ok: false,
        message: "AI NL2SQL unavailable: GEMINI_API_KEY is not configured on the server."
      });
    }

    if (!allowRate()) {
      return res.status(429).json({
        ok: false,
        message: "AI rate limit reached; retry in a minute."
      });
    }

    const nl2sqlMod = loadNl2SqlModule();
    if (!nl2sqlMod) {
      return res.status(503).json({
        ok: false,
        message: "AI NL2SQL module is unavailable. Run `npm run build:ai`."
      });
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
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(502).json({
      ok: false,
      message: `AI upstream error: ${msg.slice(0, 180)}`
    });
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
      return res.status(503).json({ ok: false, message: "AI KB retriever module is unavailable." });
    }

    const result = await kbMod.searchBankingKb({
      query: q,
      k,
      mode,
      pgVectorQuery: buildPgVectorQuery()
    });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(502).json({ ok: false, message: msg.slice(0, 180) });
  }
}

async function triageHandler(req, res) {
  try {
    if (!isGeminiKeyConfigured()) {
      return res.status(503).json({
        ok: false,
        message: "AI Triage unavailable: GEMINI_API_KEY is not configured on the server."
      });
    }
    if (!allowRate()) {
      return res.status(429).json({ ok: false, message: "AI rate limit reached; retry in a minute." });
    }

    const triageMod = loadTriageModule();
    const kbMod = loadKbModule();
    if (!triageMod || !kbMod) {
      return res.status(503).json({ ok: false, message: "AI Triage module is unavailable." });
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

    const userId = String(req.userId || req.user?.id || DEMO_USER.id);
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : undefined;

    const result = await triageMod.runAnomalyTriage({
      userId,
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
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(502).json({ ok: false, message: `AI triage error: ${msg.slice(0, 180)}` });
  }
}

async function streamCopilotHandler(req, res) {
  try {
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (question.length < 2 || question.length > 1000) {
      return res.status(400).json({ ok: false, message: "question must be 2-1000 characters." });
    }
    if (!isGeminiKeyConfigured()) {
      return res.status(503).json({
        ok: false,
        message: "AI Copilot unavailable: GEMINI_API_KEY is not configured on the server."
      });
    }
    if (!allowRate()) {
      return res.status(429).json({ ok: false, message: "AI rate limit reached; retry in a minute." });
    }

    const streamMod = loadStreamModule();
    const kbMod = loadKbModule();
    if (!streamMod || !kbMod) {
      return res.status(503).json({ ok: false, message: "AI Copilot module is unavailable." });
    }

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

    const userId = String(req.userId || req.user?.id || DEMO_USER.id);
    const history = Array.isArray(req.body?.history) ? req.body.history : [];

    try {
      await streamMod.runStreamingCopilot({
        question,
        userId,
        history,
        sqlExecutor: buildSqlExecutor(),
        kbSearch: (opts) =>
          kbMod.searchBankingKb({
            ...opts,
            pgVectorQuery: buildPgVectorQuery()
          }),
        writer
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      writer.writeEvent("error", { message: `AI stream error: ${msg.slice(0, 180)}` });
      writer.writeEvent("done", { ok: false });
    } finally {
      if (!res.writableEnded) res.end();
    }
  } catch (err) {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(502).json({ ok: false, message: `AI stream init error: ${msg.slice(0, 180)}` });
  }
}

async function listActionsHandler(req, res) {
  try {
    const hitlMod = loadHitlModule();
    if (!hitlMod) return res.status(503).json({ ok: false, message: "AI HITL module not available." });
    const userId = String(req.userId || req.user?.id || DEMO_USER.id);
    return res.status(200).json({
      ok: true,
      actions: hitlMod.defaultHitlStore.listForUser(userId)
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ ok: false, message: msg.slice(0, 180) });
  }
}

async function confirmActionHandler(req, res) {
  try {
    const hitlMod = loadHitlModule();
    if (!hitlMod) return res.status(503).json({ ok: false, message: "AI HITL module not available." });

    const actionId = String(req.params.actionId || "").trim();
    const actorUserId = String(req.userId || req.user?.id || "");
    if (!actorUserId) {
      return res.status(401).json({ ok: false, message: "Authentication required to confirm actions." });
    }

    const outcome = await hitlMod.defaultHitlStore.confirmProposal(actionId, actorUserId, async (proposal) => {
      const dbStatus = await checkDbAvailability();
      if (!dbStatus.available || req.user?.mock) {
        return {
          mode: "demo_fallback",
          executed_action: proposal.action_type,
          target_id: proposal.target_id,
          params: proposal.params,
          message: `Confirmed ${proposal.action_type} on ${proposal.target_id} (demo mode).`
        };
      }

      if (proposal.action_type === "FREEZE_CARD") {
        const card = await prisma.card.findFirst({
          where: { userId: actorUserId, id: proposal.target_id }
        });
        if (card) {
          const updated = await prisma.card.update({
            where: { id: card.id },
            data: { isFrozen: true }
          });
          return { mode: "live_postgres", card_id: updated.id, isFrozen: updated.isFrozen };
        }
        return { mode: "live_postgres", note: "Card not found in OLTP; security alert recorded." };
      }

      if (proposal.action_type === "LOWER_BUDGET_LIMIT" && Number(proposal.params?.limitAmount) > 0) {
        const budget = await prisma.budget.findFirst({
          where: { userId: actorUserId, category: proposal.target_id }
        });
        if (budget) {
          const updated = await prisma.budget.update({
            where: { id: budget.id },
            data: { limitAmount: Number(proposal.params.limitAmount) }
          });
          return { mode: "live_postgres", budget_id: updated.id, limitAmount: Number(updated.limitAmount) };
        }
      }

      await prisma.notification.create({
        data: {
          userId: actorUserId,
          type: "SECURITY",
          title: `HITL Confirmed: ${proposal.action_type}`,
          message: `${proposal.reason} (target: ${proposal.target_id})`
        }
      });
      return { mode: "live_postgres", logged_notification: true };
    });

    return res.status(outcome.statusCode).json(outcome);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ ok: false, message: msg.slice(0, 180) });
  }
}

async function rejectActionHandler(req, res) {
  try {
    const hitlMod = loadHitlModule();
    if (!hitlMod) return res.status(503).json({ ok: false, message: "AI HITL module not available." });
    const actionId = String(req.params.actionId || "").trim();
    const actorUserId = String(req.userId || req.user?.id || "");
    const outcome = hitlMod.defaultHitlStore.rejectProposal(actionId, actorUserId);
    return res.status(outcome.statusCode).json(outcome);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ ok: false, message: msg.slice(0, 180) });
  }
}

async function bootstrapKbHandler(req, res) {
  try {
    const email = String(req.user?.email || "").toLowerCase();
    if (email !== "admin@neoviet360.vn" || req.user?.mock) {
      return res.status(403).json({
        ok: false,
        message: "Admin database session required to bootstrap pgvector corpus."
      });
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
  nl2sqlHandler,
  kbSearchHandler,
  bootstrapKbHandler,
  triageHandler,
  streamCopilotHandler,
  listActionsHandler,
  confirmActionHandler,
  rejectActionHandler
};
