# NeoViet 360 — Multi-Bank AI Financial Platform & End-to-End Data/BI Portfolio

[![CI](https://github.com/phunhd23414a-code/neoviet360/actions/workflows/ci.yml/badge.svg)](https://github.com/phunhd23414a-code/neoviet360/actions/workflows/ci.yml)
[![Keep-Alive Supabase](https://github.com/phunhd23414a-code/neoviet360/actions/workflows/keep-alive-supabase.yml/badge.svg)](https://github.com/phunhd23414a-code/neoviet360/actions/workflows/keep-alive-supabase.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-neoviet360.vercel.app-000000?logo=vercel&logoColor=white)](https://neoviet360.vercel.app/#/login)

**Live Demo:** [https://neoviet360.vercel.app/#/login](https://neoviet360.vercel.app/#/login)  
**Full Project Portfolio (PDF, 7 pages):** [docs/NeoViet360_Project_Portfolio.pdf](docs/NeoViet360_Project_Portfolio.pdf)  
**Instant Recruiter Access:** Click **"Vào nhanh chế độ Demo"** on the login page, or sign in with `admin@neoviet360.vn` / `password123`.

> **NeoViet 360** is a full-stack digital banking and personal finance intelligence platform combining multi-bank multi-currency operations (NeoViet VN, GlobalBank US/EU, AsiaLink SG/JP) with an end-to-end **Data Engineering, Business Analytics, Data Analysis, and Machine Learning** stack.

---

## Why This Project Matters (DA / BA / DE Portfolio Highlights)

| Track | Implemented Capabilities | Verified Outcome |
| --- | --- | --- |
| **Data Engineering (DE)** | PostgreSQL OLTP (`public`) + OLAP Star Schema (`analytics`), reproducible synthetic financial pipeline (`seed=42`), Python ETL (`extract`/`transform`/`load`), 11 automated Data Quality checks, SQL & Python test suites, GitHub Actions CI & Supabase Keep-Alive | **99,201 transactions**, **200 users**, **571 multi-bank accounts**, **18 months** (`2025-06` to `2026-11`), **11/11 DQ checks PASS (100.0%)**, 0% null / 0% duplicate / 0 orphan FKs |
| **Data Analysis (DA)** | 10-query PostgreSQL analytical suite (`analytics/sql/01`–`10`), multi-currency FX volume analysis, seasonality & weekend lift quantification, cohort retention matrix, interactive Chart.js BI Hub | **124.04B VND** income, **94.18B VND** expense, **24.07%** saving rate, **+24.9%** weekend spend lift, **+32.2%** Holiday/Tet spend lift, **94.2%** M5 retention |
| **Business Analysis (BA)** | K-Means customer segmentation into 4 actionable banking personas, budget variance diagnostics, product cross-sell recommendations, Executive BI Hub directly embedded in the live app | **4 personas** (`Silhouette = 0.4743`); identified **18.5%** Global Multi-Currency segment driving **23.4%** FX tx share & **24.0%** Budget-Strained users needing early cashflow intervention |
| **Machine Learning (DS)** | Leak-free temporal spending forecasting (Baselines vs Ridge/RF/GB), Isolation Forest anomaly detection vs rule-based baseline, versioned `models/model_registry.json`, REST API serving | **Ridge Regression** cut MAE by **-25.37%** vs Naive (`R² = 0.6366`, `MAPE = 17.94%`); **Isolation Forest** achieved **F1 = 0.7767** (`+0.279` vs baseline, `P@50 = 100%`, `ROC-AUC = 0.9934`) |
| **Production Reliability** | 3-layer zero-downtime architecture for Free Tier (Vercel + Supabase): automated 3-day GitHub Actions Keep-Alive, optional Supabase Management API auto-wake, 2.5s DB timeout guard + instant seamless Demo Mode fallback | **Zero 504 crashes**, zero browser `alert()` popups, sub-second BI Dashboard serving even if Supabase Free pauses |

---

## System Architecture

```text
                       ┌─────────────────────────────────────────────┐
                       │   GitHub Actions Keep-Alive (Every 3 Days)  │
                       │   GET /api/health?force=true&wake=true      │
                       └─────────────────────┬───────────────────────┘
                                             ▼
┌──────────────────────────────┐     ┌────────────────────────────────────────┐
│   NeoViet 360 Web SPA        │────▶│  Vercel Serverless Express API         │
│   (Vanilla JS + Chart.js)    │     │  /api/auth, /api/accounts, /api/payment│
│   • 1-Click Recruiter Demo   │     │  /api/health, /api/system/wake         │
│   • Multi-Currency Banking   │     │  /api/analytics/* (9 BI/ML endpoints)  │
│   • 5-Tab Executive BI Hub   │     └───────────┬────────────────┬───────────┘
└──────────────────────────────┘                 │                │
                                    2.5s timeout │                │ Instant Serving
                                                 ▼                ▼
                                 ┌───────────────────────┐  ┌──────────────────────────┐
                                 │ Supabase PostgreSQL   │  │ Pre-Computed Star Schema │
                                 │ • public.* (OLTP)     │  │ & ML Serving Snapshot    │
                                 │ • analytics.* (OLAP)  │  │ data/analytics_snapshot  │
                                 └───────────▲───────────┘  │ models/model_registry    │
                                             │              └────────────▲─────────────┘
                                             │                           │
                                 ┌───────────┴───────────────────────────┴─────────────┐
                                 │  Python DE & ML Pipeline (src/pipeline/run_etl.py)  │
                                 │  Generate → Extract → 11 DQ Checks → Star Schema    │
                                 │  → Leak-Free Features → Forecast / Anomaly / KMeans │
                                 └─────────────────────────────────────────────────────┘
```

Deep-dive documentation:
- [docs/NeoViet360_Project_Portfolio.pdf](docs/NeoViet360_Project_Portfolio.pdf) — 7-page executive project portfolio (architecture, DA/BA/DE/ML results, and business impact).
- [docs/architecture.md](docs/architecture.md) — OLTP vs OLAP separation, 3-layer Supabase reliability, and API serving flow.
- [docs/data-dictionary.md](docs/data-dictionary.md) — Full OLTP + `analytics.*` Star Schema data dictionary and KPI definitions.
- [docs/business-insights.md](docs/business-insights.md) — Executive BA/DA insights, customer personas, and banking product recommendations.
- [docs/ml-methodology.md](docs/ml-methodology.md) — Feature engineering, anti-leakage time-split design, baseline vs ML benchmarks, and limitations.
- [DEPLOY_STEPS.md](DEPLOY_STEPS.md) — Vercel + Supabase deployment and automated keep-alive setup.

---

## Verified Benchmark Results (`seed=42`, `v2.0-synthetic-star-schema`)

### 1. Monthly Spending Forecasting (Strict Temporal Split: 14m Train → 4m Held-Out Test)
| Model | Type | MAE (VND) | RMSE (VND) | MAPE (%) | R² |
| --- | --- | ---: | ---: | ---: | ---: |
| Last-Month Naive | Baseline | 7,640,414 | 13,931,557 | 23.01% | 0.3767 |
| 3-Month Moving Average | Baseline | 6,560,430 | 11,813,535 | 19.58% | 0.5518 |
| **Ridge Regression (Selected)** | **ML** | **5,701,825** | **10,637,260** | **17.94%** | **0.6366** |
| Random Forest | ML | 5,762,440 | 10,665,559 | 17.89% | 0.6347 |
| Gradient Boosting | ML | 5,779,157 | 10,854,121 | 17.64% | 0.6216 |

### 2. Expense Anomaly Detection (`95,807` Expense Transactions, `1,276` Ground-Truth Anomalies)
| Model | Flagged | Precision | Recall | F1 Score | Precision@50 | ROC-AUC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Rule-Based (`Z > 3` / Late-Night) | 3,821 | 0.3319 | 0.9937 | 0.4975 | 1.0000 | 0.9995 |
| **Isolation Forest (Selected)** | **1,438** | **0.7330** | **0.8260** | **0.7767** | **1.0000** | **0.9934** |

### 3. Customer Behavioral Segmentation (`StandardScaler + K-Means`, `k=4`, `Silhouette = 0.4743`)
| Segment Persona | Users | Share | Avg Income / Mo | Saving Rate | Budget Overrun | FX Tx Share |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Global Multi-Currency Professionals** | 37 | 18.5% | 77.4M VND | 31.0% | 29.0% | 23.4% |
| **Disciplined Savers** | 58 | 29.0% | 39.3M VND | 44.1% | 12.3% | 1.4% |
| **Lifestyle Spenders** | 57 | 28.5% | 36.3M VND | 4.7% | 93.5% | 3.0% |
| **Budget-Strained** | 48 | 24.0% | 15.9M VND | -10.6% | 91.7% | 1.3% |

---

## Included Open Public Datasets (`data/external/`)

Real, free, no-login datasets used as external benchmarks next to the synthetic data. `src/pipeline/external_benchmarks.py` summarizes them into `external_benchmarks` in `data/analytics_snapshot.json`, which the BI Hub shows under **Data Engineering & Quality**.

| Dataset | File | Rows | License |
| --- | --- | ---: | --- |
| ECB Historical Daily FX Rates (Frankfurter API, base USD: EUR, GBP, JPY, SGD, AUD, CHF, CAD) | `ecb_fx_rates_daily.csv` | 746 | Public Domain / ECB Reference Rates |
| UCI Retail Bank Marketing (Full, `;`-separated) | `uci_bank_marketing_full.csv` | 41,188 | CC BY 4.0 (Moro et al., UCI ML Repository) |
| Personal Finance Purchases Log (Apress) | `apress_personal_purchases.csv` | 83 | Open GitHub Educational Dataset |

Source URLs and fetch time are recorded in `data/external/manifest.json`. To download the files again:

```bash
python -m src.pipeline.fetch_public_datasets
```

If the files are missing, the pipeline skips the benchmarks (`available: false`) and keeps running.

---

## Analytics & System REST API Endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Live DB connectivity check (2.5s timeout), latency, serving mode (`live` / `demo`), optional `?force=true&wake=true` |
| `POST /api/system/wake` | Triggers Supabase Management API project restore if configured |
| `GET /api/analytics/dashboard` | Full pre-aggregated Executive BI + ML payload in one call |
| `GET /api/analytics/summary` | Core platform KPIs, Data Quality scorecard, FX breakdown & executive insights |
| `GET /api/analytics/monthly-spending` | 18-month cashflow, saving rate, and holiday seasonality series |
| `GET /api/analytics/category-breakdown` | Category spending vs budget variance across 12 expense categories |
| `GET /api/analytics/cashflow` | Cashflow summary and monthly net trend |
| `GET /api/analytics/cohort-retention` | User signup cohort retention matrix (M0–M5) |
| `GET /api/analytics/anomalies` | Isolation Forest anomaly metrics & top risk-scored alerts (`?limit=20&severity=HIGH`) |
| `GET /api/analytics/forecast` | Baseline vs ML forecasting benchmarks, feature importance & 3-month outlook |
| `GET /api/analytics/user-segments` | K-Means customer clusters, silhouette benchmarks & BA recommendations |
| `POST /api/ai/sql` | Guarded Text-to-SQL (`LangGraph.js StateGraph` + `Vercel AI SDK` + `node-sql-parser` PostgreSQL AST sandbox over `analytics.*`, read-only TX + 1-turn self-repair + Chart.js spec) |
| `GET /api/ai/kb/search` | Hybrid `pgvector` + PostgreSQL FTS RAG search (`mode=vector\|hybrid\|fts`) over 743 chunks (8 official Vietnamese banking laws + 4 SOPs) |
| `POST /api/ai/triage` | Human-in-the-Loop Anomaly Triage (`LangGraph.js` + Zod Structured Output + Isolation Forest + SOP/law citations + `PENDING` action proposals) |
| `POST /api/ai/stream` | SSE Streaming Copilot (`Vercel AI SDK streamText` + tool calling + PII redaction + prompt-injection filter + TTL cache) |
| `POST /api/ai/actions/:actionId/confirm` | JWT-authenticated HITL confirmation executing `FREEZE_CARD` or `LOWER_BUDGET_LIMIT` (owner-bound, 5-min TTL, idempotent) |

---

## AI Layer (`neoviet360-ai/` — TypeScript on Vercel Serverless)

The `neoviet360-ai/` TypeScript package compiles to CommonJS (`npm run build:ai`) and runs directly inside the Express serverless function (`api/index.js`) with zero external AI servers:

- **Guardrails & Privacy (`src/guardrails/`):**
  - `piiRedactor.ts`: masks 16-digit card numbers, `NV/GB/AL` account numbers, emails, and Vietnamese phone numbers before any prompt leaves the server; cards stay masked as `****XXXX` on rehydration.
  - `injectionGuard.ts`: blocks prompt-injection overrides, sensitive table/secret exfiltration (`public.users`, `password_hash`, `.env`), SQL mutation commands, and HITL bypass attempts pre-LLM.
  - `logger.ts`: one-line structured JSON logs with automatic secret-key masking.
- **Guarded NL2SQL (`src/nl2sql/`):**
  - `LangGraph.js StateGraph` (`generate_sql → validate_ast → execute_sql`, with conditional `repair_sql` loop up to 1 retry) backed by Vercel AI SDK `generateText` + Zod `Output.object`.
  - `node-sql-parser` enforces a single `SELECT` statement over the 7 whitelisted `analytics.*` tables, blocks PII columns and dangerous PostgreSQL functions, and caps `LIMIT <= 200`. Live queries run inside `SET LOCAL TRANSACTION READ ONLY` (`statement_timeout = 3000ms`), falling back to `data/analytics_snapshot.json` when Supabase Free is paused.
- **Banking Regulation & SOP RAG (`src/rag/pgvectorRetriever.ts`, `analytics/sql/11_pgvector_ai_knowledge.sql`):**
  - **743 chunks** embedded with `gemini-embedding-001` (768d, L2-normalized): **719 legal chunks** parsed by `Điều / khoản` from 8 official Vietnamese Government Gazette / SBV documents (`32/2024/QH15`, `52/2024/NĐ-CP`, `40/2024/TT-NHNN`, `18/2024/TT-NHNN`, `17/2024/TT-NHNN`, `50/2024/TT-NHNN`, `15/2024/TT-NHNN`, `20/2022/TT-NHNN`, provenance in [`data/ai/sources.json`](data/ai/sources.json)) + **24 internal SOP chunks** (`data/ai/banking_kb/*.md`).
  - Queries Supabase `pgvector` (HNSW cosine) + PostgreSQL `tsvector` FTS RRF when DB is awake, with an in-memory fallback over compact float16 binary vectors (`data/ai/kb_vectors.f16`, 1.1 MB).
- **Human-in-the-Loop Triage & SSE Streaming (`src/triage/`, `src/actions/`, `src/chat/`):**
  - LLMs never mutate banking records directly; recommended `FREEZE_CARD` / `LOWER_BUDGET_LIMIT` actions create short-lived `PENDING` proposals executed only after JWT-verified owner confirmation.
  - Full measured evaluation results (RAG `Hit@1 95.8% / Hit@3 100% / MRR@10 0.979`, NL2SQL `100% AST valid` & `100% adversarial block rate`, p50 `1.11 s`): [`docs/ai-eval-report.md`](docs/ai-eval-report.md).

---

## How to Run Locally

### 1. Run Backend & Web App (Node.js)
```bash
npm install
npm run build
node neoviet360-backend/src/server.js
```
Open `index.html` via local server (or visit `http://localhost:3001/api/health`).

### 2. Re-run the Full Data Engineering & ML Pipeline (Python)
```bash
pip install -r requirements-data.txt
python -m src.pipeline.run_etl
```
This regenerates the deterministic 99,201-transaction dataset (`data/generated/`), executes all 11 Data Quality checks, builds the Star Schema aggregates, trains & evaluates all ML models, and refreshes `data/analytics_snapshot.json` and `models/model_registry.json`.

### 3. Run Automated Tests
```bash
# Node backend & frontend resilience tests
node tests/api-adapter-resilience.test.js
node tests/auth-health-fallback.test.js
node tests/api-namespace.test.js
node tests/backend-root.test.js
node tests/cors-origin.test.js
node tests/login-default-credentials.test.js
node tests/modal-contract.test.js

# AI layer tests (TypeScript guardrails, AST validator, LangGraph NL2SQL, HITL, offline RAG regression)
npm run build:ai
for f in tests/ai/*.test.js; do node "$f"; done

# Python DE, DQ & ML pipeline tests
python -m unittest discover -s tests/python -v
```

---

## Ready-to-Use CV Bullet Points (Measured & Verified)

- **Data Engineer:** *Designed a PostgreSQL OLTP-to-OLAP Star Schema (`analytics.dim_*`, `analytics.fact_*`) and modular Python ETL pipeline processing 99,201 synthetic multi-currency banking transactions across 18 months with 11 automated Data Quality checks (100% pass rate, 0% nulls/duplicates/orphans) and GitHub Actions CI/CD.*
- **Data Analyst:** *Authored a 10-query PostgreSQL analytical suite and interactive Executive BI Hub analyzing 124.04B VND cashflow, multi-currency FX flows (6.82% volume), cohort retention (94.2% at M5), and seasonal spending lifts (+24.9% weekend, +32.2% Holiday/Tet).*
- **Business Analyst:** *Segmented 200 banking customers into 4 behavioral personas via K-Means (`Silhouette = 0.4743`), identifying an 18.5% Global Multi-Currency segment driving 23.4% of FX transactions and a 24.0% Budget-Strained cohort to guide targeted FX card and cashflow coaching initiatives.*
- **Analytics / ML:** *Built leak-free temporal spending forecasting (Ridge Regression reducing MAE by 25.37% vs Naive baseline, `R² = 0.6366`) and Isolation Forest anomaly detection (`F1 = 0.7767`, `Precision@50 = 100%`, `ROC-AUC = 0.9934`), served via Express REST APIs with zero-downtime fallback on Vercel + Supabase.*

---

## Limitations & Transparency

- **Synthetic Dataset:** All 99,201 analytical records are deterministically generated (`seed=42`) to protect privacy while reflecting realistic Vietnamese & cross-border personal banking patterns (salary paydays, Tet seasonality, weekend dining spikes, FX spend, and labeled anomalies). No real customer PII is stored.
- **Supabase Free Tier Behavior:** Supabase Free pauses inactive projects after ~7 days. The repository includes a 3-day GitHub Actions Keep-Alive ping + optional Management API restore + seamless Demo Mode fallback so live CV demos never fail.
