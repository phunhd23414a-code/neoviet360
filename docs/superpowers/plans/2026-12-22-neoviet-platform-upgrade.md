# NeoViet360 platform upgrade (2026-12-22)

## Goal
Make NeoViet360 behave like a small production payments platform. It should:
- send its money movements to the AML monitoring service;
- notify merchants reliably;
- authorize card payments through an ISO 8583 network simulator;
- be observable end to end.

## Decisions (user, verbatim, 2026-12-22)
- Scope (multi-select): "Nối với AML (Recommended), ISO 8583 simulator (Go), Observability, Webhook merchant (outbox)".
- "anti tôi có việc nên đừng sài nữa": Antigravity/Gemini is paused. Claude writes the code and dot reviews it. Codex is the fallback.
- Carried over from the AML project (inferred, not asked again):
  - at most 3 review rounds per PR;
  - fix the HIGH findings, then merge;
  - MEDIUM and LOW findings go to follow-up briefs;
  - free tiers only.

## Invariants
- **Money first.** A ledger posting is never blocked, slowed or rolled back by AML, webhooks or telemetry. Side effects leave through an outbox row written in the same database transaction as the posting. This is at-least-once delivery, with idempotency keys on the receiving side.
- **No card data.** No PAN, CVV or track data is stored or logged anywhere. ISO 8583 messages carry a test PAN that is masked in every log, and only the last 4 digits are kept.
- **Secrets in env only.** Secrets live in Vercel / Render / GitHub env. They are never committed and never printed.
- **Live tests stay off.** Tests never reach live Supabase, AML or the simulator. They use local Postgres and in-process fakes.

## Architecture
```
transfer / payment posting ──(same tx)──▶ outbox_events (topic, payload, idempotency_key, attempts, next_attempt_at, status)
                                              │
                          dispatcher (Vercel cron + on-request kick, lease with SKIP LOCKED)
                       ┌──────────────────────┴───────────────────────┐
                       ▼                                              ▼
       AML ingest (POST /api/v1/transactions,                merchant webhook (POST merchant URL,
       X-API-Key, Idempotency-Key = event batch)             X-NeoViet-Signature HMAC-SHA256, timestamped)
                       │                                              │
         aml_status / alerts shown in NeoViet                 backoff 1m→6h, dead letter after N, replay API

card payment ──▶ NeoViet card auth ──HTTP──▶ Go ISO 8583 simulator (0100/0110, 0400/0410; TCP + HTTP gateway)

OpenTelemetry: traceparent propagated NeoViet → AML / simulator / webhooks; JSON logs with trace_id; RED metrics
```

## Tasks
| # | Task | Owner | Depends on |
|---|---|---|---|
| N1 | Transactional outbox + dispatcher (generic), Prisma migration, lease/retry/dead letter | Claude | – |
| N2 | AML link: transfers and payment receipts → AML ingest via outbox; `aml_status` + alert summary in UI | Claude | N1, AML tenant + key |
| N3 | Merchant webhooks: endpoint + secret per merchant, signed deliveries, delivery log, replay API | Claude | N1 |
| N4 | ISO 8583 simulator in Go (`iso8583-sim/`): codec, rules, TCP + HTTP gateway, Docker, Render free | Claude | – |
| N5 | Card authorization in NeoViet through the simulator (auth, reversal on timeout, idempotent) | Claude | N4 |
| N6 | Observability: OpenTelemetry traces + metrics for Express (flush per serverless invocation), propagation, JSON logs | Claude | N2, N3, N5 |
| N7 | Docs, README, CV bullets, E2E on live | Claude | all |

### N1 outbox
- Table `outbox_events` with these columns:
  - `id`
  - `topic`: `aml.transaction` | `merchant.webhook`
  - `aggregate_id`
  - `payload` jsonb
  - `idempotency_key` (unique per topic)
  - `status`: pending | leased | delivered | dead
  - `attempts`
  - `next_attempt_at`
  - `leased_until`
  - `last_error`
  - `created_at`
  - `delivered_at`
- Writers insert inside the existing Prisma `$transaction` that posts the ledger.
- The dispatcher leases a batch with `FOR UPDATE SKIP LOCKED`. It calls the topic handler, and on failure applies exponential backoff with jitter. A row becomes `dead` after the maximum number of attempts.
- The dispatcher is safe to run concurrently.
- Triggers:
  - Vercel cron (Hobby plan: once a day);
  - GitHub Actions every 10 min;
  - a best-effort kick after a posting response.
- Tests (local PG):
  - an outbox row exists only if the ledger committed;
  - concurrent dispatchers never deliver twice;
  - backoff schedule;
  - dead letter, then replay.

### N2 AML link
- Map each transfer and payment receipt to the AML contract (`docs/INTEGRATION.md` in the AML repo), whose §5 mapping already covers NeoViet360:
  - VND amounts as decimal strings;
  - whole-second `+07:00` timestamps;
  - `payment_format = "Wire"` for VietQR/NAPAS.
- Batch per dispatcher run. The Idempotency-Key is a UUIDv5 of the sorted event ids.
- Store per transaction: `aml_status` (`sent` / `flagged` / `clear`), the model score and any sanctions hit. Show a badge in the transaction list. Analysts work cases in the AML web app, not in NeoViet.
- Onboarding:
  - run `scripts/aml_onboard.py --tenant NeoViet360`;
  - the API key goes to the Vercel env `AML_API_KEY`;
  - `AML_API_URL` points at the AML Render API.

### N3 merchant webhooks
- Each merchant gets:
  - `webhook_url` (https only; private and loopback addresses are rejected, to prevent SSRF);
  - `webhook_secret`, shown once and stored encrypted with the existing crypto helper.
- Events: `payment_intent.paid`, `payment_intent.overpaid`, `payment_intent.expired`.
- Signature: `X-NeoViet-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`. Receivers reject requests more than 5 minutes old.
- Delivery log API, plus `POST /api/v1/webhooks/deliveries/:id/replay`.

### N4 ISO 8583 simulator (Go)
- Codec:
  - MTI, primary and secondary bitmap;
  - fields 2, 3, 4, 7, 11, 12, 13, 14, 22, 37, 38, 39, 41, 42, 49;
  - ASCII encoding, LLVAR/LLLVAR;
  - round-trip tests and fuzz tests.
- Issuer rules: response code 00 approve; 05 do not honour; 51 insufficient funds; 54 expired; 14 invalid card (Luhn); 61 over limit; 91 issuer unavailable (configurable chaos rate). Reversal 0400 → 0410.
- Interfaces:
  - TCP with a 2-byte length header, for local demos;
  - an HTTP gateway `POST /authorize` and `/reverse` that builds real ISO 8583 bytes and returns hex plus parsed fields (Render free exposes HTTP only).
- Build:
  - Dockerfile;
  - `render.yaml`;
  - Go installed portably under the user folder (no admin rights).

### N5 card authorization in NeoViet
- A card payment calls the simulator with STAN, RRN and an idempotency key.
- On a timeout, NeoViet sends a reversal.
- The ledger posts only on 00.

### N6 observability
- Instrumentation:
  - `@opentelemetry/sdk-node` with HTTP, Express and Prisma instrumentation;
  - a forced flush at the end of each serverless invocation.
- Export:
  - OTLP/HTTP to Grafana Cloud free, if the user signs up;
  - otherwise JSON logs with `trace_id` and `span_id`, plus a `/api/metrics` Prometheus text endpoint protected by a token.
- `traceparent` is forwarded to AML, the simulator and webhooks.

## Review and merge
- Each task gets its own PR on `phunhd23414a-code/neoviet360`.
- Reviews: dot (codex fallback), at most 3 rounds.
- Merge after CI is green.
- BEFORE the merge (Vercel deploys main at once; the posting transactions write to the new tables): apply migrations to live Supabase and check the backend role can write them (inferred from the earlier pre-approval for Supabase migrations; earlier NeoViet migrations were applied the same way). Vercel/Render env changes are stated to the user before they are made.
