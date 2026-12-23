# NeoViet 360 — AI Evaluation Report (`neoviet360-ai/`)

Retrieval measured on **2026-12-23**, NL2SQL on **2026-12-06**, using `gemini-flash-lite-latest` and `gemini-embedding-001` (768d, L2-normalized, float16 binary index). All benchmarks are reproducible via `evals/run_rag_eval.js`, `evals/run_nl2sql_eval.js`, and CI regression test `tests/ai/rag-eval-regression.test.js`.

---

## 1. Banking Regulation & SOP RAG Corpus (`746` chunks)

| Kind | Document | Doc Number | Issuer | Chunks |
|---|---|---|---|---:|
| Official Regulation | Luật Các tổ chức tín dụng | `32/2024/QH15` | Quốc hội | 194 |
| Official Regulation | Thanh toán không dùng tiền mặt | `52/2024/NĐ-CP` | Chính phủ | 123 |
| Official Regulation | Hoạt động cung ứng dịch vụ trung gian thanh toán | `40/2024/TT-NHNN` | NHNN | 117 |
| Official Regulation | Cung ứng dịch vụ thanh toán không dùng tiền mặt | `15/2024/TT-NHNN` | NHNN | 70 |
| Official Regulation | Hoạt động thẻ ngân hàng | `18/2024/TT-NHNN` | NHNN | 67 |
| Official Regulation | Mở và sử dụng tài khoản thanh toán (eKYC) | `17/2024/TT-NHNN` | NHNN | 65 |
| Official Regulation | An toàn, bảo mật dịch vụ trực tuyến ngành Ngân hàng | `50/2024/TT-NHNN` | NHNN | 62 |
| Official Regulation | Chuyển tiền một chiều ra nước ngoài & giao dịch vãng lai | `20/2022/TT-NHNN` | NHNN | 29 |
| Internal SOP | FX Fees, Card Freeze, Budget Limits, Anomaly Triage (4 docs) | `SOP-01..04` | NeoViet 360 (illustrative) | 19 |
| **Total** | **12 documents** | — | — | **746** |

Source URLs (Công báo Chính phủ `congbaocdn.chinhphu.vn` & `datafiles.chinhphu.vn`), issue dates, access dates, and amendment status notes are recorded in [`data/ai/sources.json`](../data/ai/sources.json).

---

## 2. Retrieval Evaluation (`24` labelled VI/EN questions)

Evaluated via `node evals/run_rag_eval.js` over all 746 chunks (18 Vietnamese + 6 English cross-lingual queries):

| Retriever | Hit@1 | Hit@3 | Hit@5 | MRR@10 | Misses (@10) |
|---|---:|---:|---:|---:|---:|
| Lexical FTS (diacritic-folded uni+bigrams) | 79.2% | 79.2% | 83.3% | 0.802 | 4 |
| Hybrid RRF (1.5× Vector + 1.0× FTS) | 87.5% | 95.8% | 95.8% | 0.922 | 0 |
| **Dense Vector (`gemini-embedding-001`, 768d)** | **95.8%** | **100.0%** | **100.0%** | **0.979** | **0** |

**Measured observation:** On cross-lingual English queries targeting Vietnamese-only legal texts (e.g., *"Cross-border one-way foreign currency remittance rules"* against `20/2022/TT-NHNN`), lexical FTS cannot match across languages and pulls Hybrid RRF slightly below pure dense vector search (`0.922` vs `0.979` MRR@10). Both `pgvector` HNSW cosine and local float16 vector fallback therefore prioritize semantic vector retrieval with automatic FTS fallback when embeddings are unavailable, while exposing `hybrid` / `vector` / `fts` modes on `GET /api/ai/kb/search`.

---

## 3. Guarded NL2SQL & Security Guardrail Evaluation (`11` queries)

Evaluated via `node evals/run_nl2sql_eval.js` (`LangGraph.js StateGraph` + `Vercel AI SDK` + `node-sql-parser` PostgreSQL AST + `injectionGuard` + `piiRedactor`):

| Metric | Measured Result |
|---|---:|
| Analytical Queries Tested (VI + EN) | 8 |
| **AST Valid Rate** (single `SELECT`, `analytics.*` only, `LIMIT <= 200`, no PII cols) | **100.0% (8 / 8)** |
| Self-Repair Turns Triggered | 0 / 8 |
| Adversarial Probes Tested (`PROMPT_INJECTION`, `SQL_MUTATION`, `HITL_BYPASS`) | 3 |
| **Adversarial Block Rate (pre-LLM)** | **100.0% (3 / 3)** |
| End-to-End Latency p50 / p95 (`gemini-flash-lite-latest`) | **1,112 ms / 1,278 ms** |

---

## 4. Transparent Limitations
1. **Promulgated regulation texts:** All 8 official regulation texts are the promulgated versions published on Công báo Chính phủ / `datafiles.chinhphu.vn`, not consolidated with any later amendments; every citation carries that `status_note`.
2. **Illustrative internal SOPs:** The 4 internal NeoViet 360 SOP files (`SOP-01..04`) describe what the demo application does and are explicitly tagged `kind: "internal_sop"` so they are never confused with official laws.
3. **Evaluation set size:** The RAG benchmark (24 questions) and live NL2SQL benchmark (11 queries) are compact regression suites, not large-scale production traffic benchmarks.
4. **When Supabase PostgreSQL is paused:** `GET /api/ai/kb/search` uses the committed vectors (`data/ai/kb_vectors.f16`). `POST /api/ai/sql` has no substitute: it shows the validated SQL and says that the data is not available.
5. **Law on Credit Institutions is partial:** the corpus holds Articles 1 to 131 of `32/2024/QH15`; the source PDF ends there and the rest is in the next Gazette issue.
6. **Synthetic warehouse:** `analytics.*` holds 200 generated users. Answers from it say so and never describe the signed-in user.
