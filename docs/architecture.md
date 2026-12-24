# NeoViet 360 — System & Data Architecture

## 1. High-Level Architecture (OLTP + OLAP + Zero-Downtime Serving)

NeoViet 360 separates **transactional banking operations (OLTP)** from **analytical reporting and ML workloads (OLAP)** while ensuring a recruiter opening the live URL never encounters a database timeout or broken login screen.

```text
[Browser SPA: index.html + pages/* + utils/api-adapter.js]
        │
        ├── Auth & Banking Ops (/api/auth, /api/accounts, /api/transactions, /api/payment)
        ├── System Health & Wake (/api/health, /api/system/wake)
        └── Executive BI & ML Hub (/api/analytics/*)
        │
        ▼
[Vercel Serverless Function: api/index.js -> neoviet360-backend/src/app.js]
        │
        ├── Fast DB Probe (8s timeout; success cached 60s, failure 10s; dbHealth.js)
        │       ├── DB Connected  ──▶ Prisma Client -> Supabase PostgreSQL (public.* & analytics.*)
        │       └── DB Paused     ──▶ Instant Demo Fallback + Async Supabase Restore Trigger
        │
        └── Analytics Serving (analytics.controller.js)
                ├── Serves pre-computed Star Schema + ML snapshot (data/analytics_snapshot.json, ~53 KB)
                └── Optionally probes analytics.fact_transaction (1.5s guard) to annotate live warehouse status
```

## 2. Three-Layer Free-Tier Reliability Design (Vercel + Supabase)

Supabase Free pauses inactive PostgreSQL projects after ~7 days. Previously, an unguarded `prisma.$queryRaw` query hung until Vercel's 10-second Hobby timeout returned an empty HTTP `504`, causing `response.json()` to throw `Unexpected end of JSON input`.

The upgraded architecture solves this across three layers:

1. **Layer 1 — Proactive Keep-Alive (`.github/workflows/keep-alive-supabase.yml`)**
   - Runs every 3 days (`0 8 */3 * *`) and supports manual `workflow_dispatch`.
   - Calls `GET https://neoviet360.vercel.app/api/health?force=true&wake=true` to execute a lightweight `SELECT 1` heartbeat on PostgreSQL so the 7-day inactivity timer resets continuously.
   - If `SUPABASE_ACCESS_TOKEN` and `SUPABASE_PROJECT_REF` are configured as repository/Vercel secrets and the database is ever found paused, the workflow and `/api/system/wake` invoke `POST https://api.supabase.com/v1/projects/{ref}/restore`.

2. **Layer 2 — Backend Timeout Guard & Graceful Demo Fallback**
   - `neoviet360-backend/src/config/prisma.js` uses a global singleton (`globalThis.__neovietPrisma`) across warm serverless invocations.
   - `neoviet360-backend/src/utils/dbHealth.js` enforces a strict `2500ms` timeout on `SELECT 1` and caches DB reachability for `30s`.
   - `auth.controller.js`, `authGuard.js`, and all banking controllers transparently serve Prisma-compatible demo sessions (`X-NeoViet-Mode: demo`) when Supabase is paused or waking, while preserving strict `401` errors for invalid passwords.

3. **Layer 3 — Frontend Resilience & 1-Click Recruiter Experience**
   - `utils/api-adapter.js` parses all responses via `safeParseResponse()` (reading `.text()` first with safe JSON parsing) and enforces an `8000ms` `AbortController` timeout.
   - `utils/toast.js` replaces blocking `alert()` calls with non-blocking dark-theme toast notifications.
   - `pages/LoginPage.js` surfaces live system status and provides a 1-click **"Vào nhanh chế độ Demo"** entry button that works even offline or during a Supabase cold-wake.

## 3. Data Engineering & ML Pipeline Architecture

```text
src/data_generation/generate_dataset.py (seed=42)
        │  outputs: users.csv, accounts.csv, budgets.csv, transactions.csv (99,201 rows)
        ▼
src/pipeline/extract.py  ──▶  src/pipeline/data_quality.py (11 DQ assertions, 100% pass)
        │
        ▼
src/pipeline/transform.py  (Star Schema: dim_user, dim_date, dim_category, dim_account,
        │                   fact_transaction, fact_daily_cashflow, fact_monthly_spending,
        │                   cohort_retention, budget_variance, fx_breakdown)
        ▼
src/features/build_features.py  (Leak-free lag/rolling features, anomaly ratios, user profiles)
        │
        ▼
src/models/train_all.py  (Ridge/RF/GB Forecasting, Isolation Forest Anomaly, K-Means k=4)
        │
        ├──▶ models/model_registry.json  (4.8 KB — versioned hyperparameters & benchmark metrics)
        ├──▶ data/analytics_snapshot.json (53.1 KB — fast BI/API serving artifact)
        └──▶ PostgreSQL analytics.* via src/pipeline/load_synthetic_staging.py + analytics/sql/99_refresh_analytics.sql
```

## 4. Separation of Responsibilities in PostgreSQL

- **`public` schema (OLTP)**: 18 Prisma-managed operational tables (`users`, `accounts`, `transactions`, `budgets`, `savings_goals`, `loans`, `cards`, `bills`, `split_bills`, `notifications`, `rewards`, `fx_rates`, `chat_history`, `carbon_tracks`, `topups`, `ewallet_transactions`, `qr_pay_transactions`, `scheduled_payments`), plus tables read with SQL, among them the investing tables `market_quotes`, `market_feeds`, `invest_orders`, `invest_holdings`, `invest_watchlist`.
- **`analytics` schema (OLAP)**: Staging tables (`staging_synthetic_users`, `staging_synthetic_transactions`), dimensional star schema (`dim_date`, `dim_user`, `dim_category`, `dim_account`, `fact_transaction`, `fact_daily_cashflow`, `fact_monthly_spending`) refreshed via `analytics/sql/99_refresh_analytics.sql`, and `analytics.ai_knowledge_chunks` (`vector(768)` HNSW + `tsvector` GIN) via `analytics/sql/11_pgvector_ai_knowledge.sql`.

## 5. TypeScript AI Layer (`neoviet360-ai/`)

- Compiled to CommonJS (`npm run build:ai`) and packaged into `api/index.js` via `vercel.json` (`includeFiles`).
- **Guardrails**: `piiRedactor.ts` + `injectionGuard.ts` run before every LLM call; `logger.ts` outputs structured JSON with secret-key redaction.
- **Guarded NL2SQL**: `LangGraph.js StateGraph` (`generate_sql -> validate_ast -> execute_sql`, with 1-turn `repair_sql`) + `Vercel AI SDK` (`generateText` + Zod `Output.object`) + `node-sql-parser` PostgreSQL AST sandbox (`SELECT`-only over 7 `analytics.*` tables, `LIMIT <= 200`, read-only TX `3000ms`).
- **Banking Regulation & SOP RAG**: 746 chunks (8 official Vietnamese Government Gazette/SBV laws + 4 internal SOPs) embedded with `gemini-embedding-001` (768d), served via Supabase `pgvector` + FTS or committed float16 binary fallback (`data/ai/kb_vectors.f16`, 1.1 MB).
- **HITL Triage & SSE Streaming**: `POST /api/ai/triage` and `POST /api/ai/stream` (`streamText`) register `PENDING` proposals (`public.ai_action_proposals`; in memory for demo sessions without a database); mutations execute only on JWT-authenticated `POST /api/ai/actions/:actionId/confirm`. Evaluation metrics: `docs/ai-eval-report.md`.
