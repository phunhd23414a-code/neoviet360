# NeoViet 360

[![CI](https://github.com/phunhd23414a-code/neoviet360/actions/workflows/ci.yml/badge.svg)](https://github.com/phunhd23414a-code/neoviet360/actions/workflows/ci.yml)
[![Keep-Alive Supabase](https://github.com/phunhd23414a-code/neoviet360/actions/workflows/keep-alive-supabase.yml/badge.svg)](https://github.com/phunhd23414a-code/neoviet360/actions/workflows/keep-alive-supabase.yml)
[![Live App](https://img.shields.io/badge/Live-neoviet360.vercel.app-000000?logo=vercel&logoColor=white)](https://neoviet360.vercel.app/#/login)

**NeoViet 360** is a full-stack multi-currency digital banking web application with a PostgreSQL analytics star schema, a Python ML pipeline (forecasting, anomaly detection, clustering), and a TypeScript GenAI layer (`Vercel AI SDK` + `LangGraph.js` + Supabase `pgvector`).

- **Live App:** [https://neoviet360.vercel.app/#/login](https://neoviet360.vercel.app/#/login)
- **Demo Account:** `demo@neoviet360.vn` / `demo123` (or click **Vào nhanh chế độ Demo** on the login page)

---

## Payments platform (2026-12)

In December 2026 the backend gained a small payments-platform layer. Money movements now feed an external
AML monitoring service, merchants get signed webhooks, and card payments are authorized through an ISO 8583
network simulator written in Go. Full design and runbook: **[docs/PLATFORM.md](docs/PLATFORM.md)**.

```text
 transfer / SePay receipt / intent status ──(same DB transaction)──▶ outbox_events
                                                                          │
     pg_cron every minute, if work is due ──Bearer──▶ POST /api/internal/outbox/dispatch (20 s budget)
     (backstops: GitHub Actions every 10 min, Vercel cron once a day)
                                                                          │
              ┌───────────────────────────────┬───────────────────────────┴──────────────┐
              ▼                               ▼                                          ▼
  card recovery sweep               AML service (separate repo)               merchant HTTPS endpoint
  (/status + PAN-less reversal)     POST /api/v1/transactions                 X-NeoViet-Signature (HMAC-SHA256)
              │                     X-API-Key + UUIDv5 Idempotency-Key        SSRF-checked connect, no redirects
              ▼
 card payment ──▶ POST /api/cards/:id/authorize ──▶ iso8583-sim (Go, Render): 0100/0110, 0400/0410, /status
                  PENDING row first · debit only on 00 · reversal on unknown outcome
```

| Piece | What it does |
|---|---|
| Transactional outbox (`neoviet360-backend/src/outbox/outbox.js`) | Side effects are rows written in the posting's own transaction. At-least-once delivery: `SKIP LOCKED` leases with tokens, exponential backoff (1 min → 6 h), dead letter after 12 attempts, replay. |
| AML link (`outbox/aml.js`) | Completed transfers and real SePay receipts go to the [AML monitoring service](https://github.com/DucPhu-802911/aml-cycle-detection), where NeoViet360 is a tenant. Each receipt gets its own `ext:<bank event id>` payer id; simulator receipts are never sent. No card data is sent. |
| Merchant webhooks (`outbox/webhooks.js`) | `payment_intent.paid` / `.overpaid` / `.expired`, signed `t=<unix>,v1=<HMAC>`, with a delivery log and a replay API. DNS-pinned SSRF guard; redirects are not followed. |
| Dispatcher (`outbox/dispatcher.js`) | One run: card recovery, then the intent-expiry sweep, then up to 3 delivery rounds with a fair time share per topic. All of it fits in Vercel's 30 s limit. |
| ISO 8583 simulator (`iso8583-sim/`) | Standard-library Go codec and in-memory issuer with public test cards, behind an HTTP gateway. Deployed at `https://neoviet360-iso8583-sim.onrender.com`. |
| Card authorization (`neoviet360-backend/src/cards/`) | Write-ahead `PENDING` row, debit only on `00`, reversal on timeouts, recovery without the PAN, 22 s request deadline. The PAN is never stored or logged. |

**Status (2026-12-22, `main` at `431199d`):** N1–N6 are merged and production has the migrations and the
Vercel env (`AML_API_URL`, `AML_API_KEY`, `OUTBOX_DISPATCH_SECRET`, `ISO8583_SIM_URL`). Observability (N6): redacted
JSON logs, W3C trace context and a token-protected `/api/metrics` are live; no OTLP collector is configured
([docs/OBSERVABILITY.md](docs/OBSERVABILITY.md)). The traffic is demo/synthetic, the simulator is **not** a real card network, no real card
has gone through it, and everything runs on free tiers. Known limits:
[PLATFORM.md §10](docs/PLATFORM.md#10-known-limits).

**Tests:**
- `npm test` and the AI suites (2026-12-24): **751 tests, 750 pass, 0 fail, 1 skipped** (it needs the ISO 8583 simulator binary).
  The database tests run on in-process PGlite with the real migrations, never against live services.
- `cd iso8583-sim; go test ./...` (2026-12-22, Go 1.27.5): `ok` for `internal/gateway`, `internal/tcpserver`, `iso8583` and
  `issuer`. That is 40 top-level tests, 54 with subtests (`go test -v`), 0 failures.

Docs: [PLATFORM.md](docs/PLATFORM.md) · [PAYMENTS_DESIGN.md](docs/PAYMENTS_DESIGN.md) (VietQR collection) ·
[iso8583-sim/README.md](iso8583-sim/README.md) · [openapi-payments.yaml](docs/openapi-payments.yaml) ·
[CV bullets](docs/cv_bullets.md)

---

## Screenshots

### Multi-Bank Dashboard & Analytics BI Hub
![NeoViet 360 Main Dashboard](docs/screenshots/01-dashboard.jpg)

![NeoViet 360 Analytics and BI Hub](docs/screenshots/02-bi-hub-overview.jpg)

### Investing in Shares and Crypto (real prices, simulated money)
![A share with its price history, key figures and risk tier](docs/screenshots/06-invest.jpg)

![Twenty coins with prices in dong and seven-day charts](docs/screenshots/07-crypto.jpg)

### Guarded Text-to-SQL (`LangGraph.js` + PostgreSQL AST Sandbox + Chart.js)
![Guarded NL2SQL with AST validation and Chart.js output](docs/screenshots/03-ai-nl2sql-chart.jpg)

### Vietnamese Banking Regulation RAG (`pgvector` HNSW + FTS Hybrid RRF · 746 Chunks)
![Hybrid pgvector Regulation RAG with official citations](docs/screenshots/04-ai-rag-pgvector.jpg)

### Human-in-the-Loop Anomaly Triage (Isolation Forest + SOP Citations + Approval Cards)
![HITL Anomaly Triage report and pending action cards](docs/screenshots/05-ai-hitl-triage.jpg)

---

## Key Features

- **Multi-Currency Digital Banking SPA:** Multi-bank accounts (`VND`, `USD`, `EUR`, `SGD`, `JPY`), transfers, bill payments, cards, savings goals, budgets, FX rates, and two-tier JWT authentication (Express + Prisma on Supabase PostgreSQL).
- **Simulated Investing at Real Prices:** 100 HOSE and HNX shares at the last closing price from the [VN Market Risk](https://github.com/DucPhu-802911/vn-market-risk-platform) project, and 20 coins from CoinGecko (Binance and CoinLore as fallbacks). Orders, fees, sales tax, average cost, profit and loss and a watchlist; one database transaction per order with an idempotency key. The money is the app's simulated balance and no order reaches a market.
- **Analytics Warehouse & BI Hub (6 Tabs):** PostgreSQL OLTP (`public.*`) separated from an OLAP Star Schema (`analytics.dim_*`, `analytics.fact_*`) over 99,201 transactions across 18 months (`2025-06` to `2026-11`), with 11 automated Data Quality checks (`100.0%` pass) and interactive Chart.js views.
- **Machine Learning Pipeline (`src/pipeline/`):**
  - **Spending Forecasting:** Strict temporal split (14 months train → 4 months held-out test); Ridge Regression selected over Naive, 3-Month Moving Average, Random Forest, and Gradient Boosting.
  - **Anomaly Detection:** Isolation Forest compared against a rule-based `Z > 3` / late-night baseline over 95,807 expense transactions.
  - **Customer Segmentation:** `StandardScaler + K-Means` (`k = 4`) behavioral clustering.
- **TypeScript GenAI Layer (`neoviet360-ai/`):**
  - **Guardrails & Observability:** Pre-LLM PII redaction (16-digit cards, `NV/GB/AL` account IDs, emails, VN phone numbers), prompt-injection & exfiltration filter, and structured JSON logging with secret masking.
  - **Guarded NL2SQL:** `LangGraph.js StateGraph` (`generate_sql → validate_ast → execute_sql` with 1-turn `repair_sql` loop) + Vercel AI SDK `generateText` / Zod `Output.object` + PostgreSQL-only `node-sql-parser` AST validator whitelisting 7 `analytics.*` tables, enforcing `LIMIT <= 200`, and running inside `SET LOCAL TRANSACTION READ ONLY`. Every row shown comes from the SQL shown; while the warehouse is empty or offline the answer says there is no data yet. The warehouse holds 200 synthetic users, and answers from it say so.
  - **Banking Regulation & SOP RAG:** 746 chunks embedded with `gemini-embedding-001` (768d) — 727 legal chunks parsed by `Điều / khoản` from 8 official Vietnamese Government Gazette / SBV texts (`32/2024/QH15`, `52/2024/NĐ-CP`, `40/2024/TT-NHNN`, `18/2024/TT-NHNN`, `17/2024/TT-NHNN`, `50/2024/TT-NHNN`, `15/2024/TT-NHNN`, `20/2022/TT-NHNN`, provenance in [`data/ai/sources.json`](data/ai/sources.json)) + 19 internal SOP chunks. Served via Supabase `pgvector` (HNSW cosine) + PostgreSQL `tsvector` FTS RRF, with a compact float16 binary fallback (`data/ai/kb_vectors.f16`, 1.1 MB).
  - **HITL Anomaly Triage & SSE Copilot:** Structured investigation reports grounded in Isolation Forest alerts and retrieved SOPs. Sensitive actions (`FREEZE_CARD`, `LOWER_BUDGET_LIMIT`) are never auto-executed — they register short-lived `PENDING` proposals requiring JWT-verified owner confirmation, stored in PostgreSQL. Questions about the signed-in user's own spending use a tool bound to that user by the server. Real-time streaming chat via `POST /api/ai/stream` (`Vercel AI SDK streamText` + tool calling + TTL cache).

---

## Architecture

```text
                       ┌─────────────────────────────────────────────┐
                       │   GitHub Actions Keep-Alive (Every 3 Days)  │
                       │   GET /api/health; if the database is away, │
                       │   POST /api/system/wake and check again     │
                       └─────────────────────┬───────────────────────┘
                                             ▼
┌──────────────────────────────┐     ┌────────────────────────────────────────┐
│   NeoViet 360 Web SPA        │────▶│  Vercel Serverless Express API         │
│   (Vanilla JS + Chart.js)    │     │  /api/auth, /api/accounts, /api/payment│
│   • Multi-Currency Banking   │     │  /api/analytics/* (9 BI/ML endpoints)  │
│   • 6-Tab Analytics BI Hub   │     │  /api/ai/* (NL2SQL, RAG, Triage, SSE)  │
│   • AI Copilot & HITL Panel  │     └───────────┬────────────────┬───────────┘
└──────────────────────────────┘                 │                │
                                    8 s timeout  │                │ Fallback
                                                 ▼                ▼
                                 ┌───────────────────────┐  ┌──────────────────────────┐
                                 │ Supabase PostgreSQL   │  │ Pre-Computed Snapshots   │
                                 │ • public.* (OLTP)     │  │ • analytics_snapshot.json│
                                 │ • analytics.* (OLAP)  │  │ • kb_chunks + vectors.f16│
                                 │ • pgvector (743x768d) │  │ • model_registry.json    │
                                 └───────────▲───────────┘  └────────────▲─────────────┘
                                             │                           │
                                 ┌───────────┴───────────────────────────┴─────────────┐
                                 │  Python ETL & ML Pipeline (src/pipeline/run_etl.py) │
                                 │  Generate → 11 DQ Checks → Star Schema → ML Models  │
                                 └─────────────────────────────────────────────────────┘
```

---

## Evaluation & Benchmarks

### AI Evaluations ([full report](docs/ai-eval-report.md))

| Benchmark | Metric | Measured Result |
| --- | --- | --- |
| **RAG Retrieval (24 VI/EN queries, 746 chunks)** | Dense Vector (`gemini-embedding-001`, 768d) | **95.8% Hit@1**, **100.0% Hit@3**, **100.0% Hit@5**, **0.979 MRR@10** |
| **RAG Retrieval (24 VI/EN queries, 746 chunks)** | Hybrid RRF (1.5× Vector + 1.0× FTS) | **87.5% Hit@1**, **95.8% Hit@3**, **95.8% Hit@5**, **0.922 MRR@10** |
| **RAG Retrieval (24 VI/EN queries, 746 chunks)** | Lexical FTS Baseline | **79.2% Hit@1**, **79.2% Hit@3**, **83.3% Hit@5**, **0.802 MRR@10** |
| **Guarded NL2SQL (8 analytical + 3 adversarial)** | AST Valid / Adversarial Block / Latency | **100.0% (8/8)** / **100.0% (3/3)** / **p50 1,112 ms, p95 1,278 ms** |

### ML Pipeline (`seed=42`, `v2.0-synthetic-star-schema`)

**Monthly Spending Forecasting (14m Train → 4m Held-Out Test)**
| Model | Type | MAE (VND) | RMSE (VND) | MAPE (%) | R² |
| --- | --- | ---: | ---: | ---: | ---: |
| Last-Month Naive | Baseline | 7,640,414 | 13,931,557 | 23.01% | 0.3767 |
| 3-Month Moving Average | Baseline | 6,560,430 | 11,813,535 | 19.58% | 0.5518 |
| **Ridge Regression (Selected)** | **ML** | **5,701,825** | **10,637,260** | **17.94%** | **0.6366** |
| Random Forest | ML | 5,762,440 | 10,665,559 | 17.89% | 0.6347 |
| Gradient Boosting | ML | 5,779,157 | 10,854,121 | 17.64% | 0.6216 |

**Expense Anomaly Detection (95,807 Expense Transactions, 1,276 Labeled Anomalies)**
| Model | Flagged | Precision | Recall | F1 Score | Precision@50 | ROC-AUC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Rule-Based (`Z > 3` / Late-Night) | 3,821 | 0.3319 | 0.9937 | 0.4975 | 1.0000 | 0.9995 |
| **Isolation Forest (Selected)** | **1,438** | **0.7330** | **0.8260** | **0.7767** | **1.0000** | **0.9934** |

**Customer Segmentation (`StandardScaler + K-Means`, `k = 4`, `Silhouette = 0.4743`)**
| Segment | Users | Share | Avg Income / Mo | Saving Rate | Budget Overrun | FX Tx Share |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Global Multi-Currency Professionals | 37 | 18.5% | 77.4M VND | 31.0% | 29.0% | 23.4% |
| Disciplined Savers | 58 | 29.0% | 39.3M VND | 44.1% | 12.3% | 1.4% |
| Lifestyle Spenders | 57 | 28.5% | 36.3M VND | 4.7% | 93.5% | 3.0% |
| Budget-Strained | 48 | 24.0% | 15.9M VND | -10.6% | 91.7% | 1.3% |

---

## API Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | Database reachable or not (checked at most once a minute), serving mode (`live` / `demo`), and AI module readiness flags |
| `POST /api/system/wake` | When the database is away: asks the Supabase Management API to restore it (needs `SUPABASE_ACCESS_TOKEN` and `SUPABASE_PROJECT_REF`) |
| `GET /api/analytics/dashboard` | Full BI Hub + ML summary payload |
| `GET /api/analytics/{summary,monthly-spending,category-breakdown,cashflow}` | Core KPIs, 18-month cashflow, category variance, FX breakdown |
| `GET /api/analytics/{cohort-retention,anomalies,forecast,user-segments}` | Retention matrix, Isolation Forest alerts, forecasts, K-Means clusters |
| `POST /api/ai/sql` | Guarded Text-to-SQL (`LangGraph.js` + PostgreSQL AST sandbox + Chart.js spec) |
| `GET /api/ai/kb/search` | Hybrid `pgvector` + FTS RAG search (`?q=...&mode=hybrid\|vector\|fts&k=5`) |
| `POST /api/ai/triage` | HITL Anomaly Triage report + `PENDING` action proposals |
| `POST /api/ai/stream` | SSE Streaming Copilot with tool calling (`get_my_spending`, `search_banking_kb`, `run_analytics_sql`, `propose_action`) |
| `POST /api/ai/actions/:actionId/{confirm,reject}` | JWT-gated HITL approval / rejection (owner-bound, 5-min TTL, idempotent) |
| `POST /api/ai/kb/bootstrap` | Operator-only (`x-operator-secret` header checked against `AI_OPERATOR_SECRET`), idempotent `pgvector` DDL + corpus seeder |

---

## Project Structure

```text
├── api/index.js                # Vercel Serverless entrypoint
├── neoviet360-ai/              # TypeScript AI layer (guardrails, NL2SQL, RAG, HITL, SSE)
├── neoviet360-backend/         # Express + Prisma REST API & pgvector seeder utility
├── pages/ & components/        # Vanilla JS SPA views (Dashboard, 6-Tab BI Hub, AI Copilot)
├── src/pipeline/               # Python synthetic data generator, 11 DQ checks, ETL & ML models
├── analytics/sql/              # Star Schema DDL, 10 analytical queries, pgvector schema (11_*.sql)
├── data/ai/                    # 746-chunk banking regulation & SOP index (kb_chunks.json + .f16)
├── data/external/              # Public benchmark datasets (ECB FX, UCI Bank Marketing, Apress)
├── evals/                      # Offline RAG & live NL2SQL evaluation harnesses
├── scripts/                    # Build, KB index builder, pgvector seeder, secret scanner
├── iso8583-sim/                # Go ISO 8583 card-network simulator (Render)
├── tests/                      # node:test suites (npm test), AI suites and Python unittest suite
└── docs/                       # Architecture, AI eval report, data dictionary, ML methodology
```

---

## Local Setup & Commands

### 1. Install, Build & Run API
```bash
npm install
npm run build
node neoviet360-backend/src/server.js
```
`npm install` also compiles Tailwind to `styles/tailwind.css` (git-ignored). After adding Tailwind classes run `npm run build:css` (or `npm run build:css -- --watch`).

Configure `DATABASE_URL`, `JWT_SECRET`, and `GEMINI_API_KEY` in `neoviet360-backend/.env` (see [`neoviet360-backend/.env.example`](neoviet360-backend/.env.example)).

### 2. Seed `pgvector` Corpus to PostgreSQL / Supabase
```bash
node scripts/seed-pgvector-supabase.js
```
Applies [`analytics/sql/11_pgvector_ai_knowledge.sql`](analytics/sql/11_pgvector_ai_knowledge.sql) and upserts the committed 768d vectors into `analytics.ai_knowledge_chunks` without re-calling the embedding API, then deletes chunks that are no longer in the corpus.

After editing `data/ai/banking_kb` or `data/ai/regulations`, run `node scripts/build-ai-kb-index.js` first (needs `GEMINI_API_KEY`; only new or changed chunks are embedded, `--check` lists what is out of date).

### 3. Re-run Python ETL & ML Pipeline
```bash
pip install -r requirements-data.txt
python -m src.pipeline.run_etl
```
To refresh the external public benchmark datasets (`data/external/` — ECB daily FX, UCI Bank Marketing, Apress purchases):
```bash
python -m src.pipeline.fetch_public_datasets
```

### 4. Run Tests & Evaluations
```bash
# Node API, payments, outbox, webhooks and card suites
npm run build:ai
npm test

# TypeScript AI suites (not part of npm test)
for f in tests/ai/*.test.js; do node "$f"; done

# ISO 8583 simulator (Go)
cd iso8583-sim && go test ./... && cd ..

# Offline RAG benchmark & secret scan
node evals/run_rag_eval.js
python scripts/secret_scan.py

# Python DE, DQ & ML pipeline tests
python -m unittest discover -s tests/python -v
```

---

## Documentation & Notes

- [Architecture](docs/architecture.md) · [AI Evaluation Report](docs/ai-eval-report.md) · [Data Dictionary](docs/data-dictionary.md) · [ML Methodology](docs/ml-methodology.md) · [Business Insights](docs/business-insights.md) · [Deployment Guide](DEPLOY_STEPS.md)
- **Licence:** [MIT](LICENSE).
- **Synthetic Data:** Analytical transactions (99,201 rows, `seed=42`) are deterministically generated with realistic Vietnamese/FX spending patterns; no real customer PII is stored.
- **Legal Texts:** The 8 Vietnamese banking laws/circulars in `data/ai/` are parsed from publicly promulgated Government Gazette / SBV PDFs (`congbao.chinhphu.vn` / `datafiles.chinhphu.vn`) at issuance; cross-check consolidated or amending circulars for formal legal compliance.


## Security update deployment (2026-12-13)

Configure the following in the deployment environment before starting the backend:

```dotenv
PAYMENTS_ENCRYPTION_KEY=<independent-random-secret-at-least-32-characters>
JWT_EXPIRES_IN=2h
```

`PAYMENTS_ENCRYPTION_KEY` is required for payment-secret encryption in every mode.
Production and Vercel startup fail closed if it is absent or shorter than 32
characters. Generate it independently of `JWT_SECRET`; there is no JWT fallback.
The old `PAYMENTS_SECRET_ENCRYPTION_KEY` name is no longer read. If an independent
payment key was already configured under that name, configure the same dedicated
key under the new name to preserve existing ciphertext. Otherwise rotate merchant
webhook secrets through the merchant console after deploying and update the
provider configuration; existing JWT-fallback ciphertext will not decrypt with
an independent key. Back up the dedicated key securely. No real secret belongs in
this README or in version control.

Apply the new migrations using the normal deployment migration step, then generate
the Prisma client before building:

- `20261213000000_ledger_posting_boundaries`: merchant ownership and transaction-bound
  ledger posting; existing committed entries cannot receive additional lines.
- `20261213010000_card_metadata_only`: nullable card metadata and an insert/update
  sanitization trigger. Historical PAN values are replaced by opaque tokens;
  card rows, IDs, balances, and relationships are retained. No table is rewritten.
  This intentional removal of sensitive card numbers cannot be reversed.

Access tokens now expire after two hours by default. Existing untyped login tokens
require a fresh login. The shared demo login and labelled simulations remain
available. For a signed-in account, QR payment, top-up, bill payment, e-wallet and
scheduled payments run on the simulated bank (`src/payments/simulated.service.js`,
`schedules.js`): the balance and the history change, no real money moves, and every
row says "(mô phỏng)". Limits: 5 million VND a payment, 20 million a day by hand and
10 million a day by schedule. They need an `Idempotency-Key`, and answer 503 while
the database is down.
Legacy transfers require `Idempotency-Key`; the UI already supplies one. Missing
idempotency storage returns HTTP 503 outside `NODE_ENV=test`.

`PAYMENTS_SIMULATOR=1` enables bank-event simulation only for signed mock sessions
and the public admin account, both using the shared, locked demo merchant. Real merchant ledgers cannot use this endpoint.
Bank callbacks must contain the merchant's exact receiving `accountNumber`;
when `bankBin` is supplied, it must also match. Amounts must be integer VND values,
provided as digit strings or safe JavaScript integers.

## ISO 8583 card-network simulator (`iso8583-sim/`)

A standard-library Go service that simulates a card network and test issuer.
It encodes and decodes ASCII ISO 8583:1987-style messages: an MTI, binary
bitmaps, and fields 2–49 plus 70 and 90. It speaks TCP with 2-byte length
framing. It also has an HTTP gateway (`POST /authorize`, `POST /reverse`,
`POST /status`, `GET /health`) for HTTP-only hosts such as Render. The simulator holds funds on
approval and releases them on reversal. Authorizations are idempotent by RRN.
It returns response codes 00/05/14/25/51/54/61/91/94 and masks PANs everywhere.
The simulator only knows public test cards. If a call times out, NeoViet sends
a reversal with the same RRN.

```bash
cd iso8583-sim && go test ./... && go run ./cmd/iso8583-sim
```

Details, test cards and the call contract are in `iso8583-sim/README.md`.
Deployment uses `iso8583-sim/Dockerfile` and `iso8583-sim/render.yaml`.
How NeoViet360 uses it (card authorization, reversal, recovery): [docs/PLATFORM.md §7](docs/PLATFORM.md#7-card-authorization).

## License

The code is released under the [MIT License](LICENSE). Third-party packages and fonts keep their own terms.
