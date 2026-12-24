# NeoViet360 payments platform (2026-12)

This document describes the platform layer added in December 2026 on top of the VietQR collection slice
([`PAYMENTS_DESIGN.md`](PAYMENTS_DESIGN.md)). It covers the transactional outbox, the link to the AML
monitoring service, signed merchant webhooks, the dispatcher, the ISO 8583 card-network simulator and
card authorization. Everything here was checked against the code on `main` at commit `191a20d`
(2026-12-22). The plan is in
[`superpowers/plans/2026-12-22-neoviet-platform-upgrade.md`](superpowers/plans/2026-12-22-neoviet-platform-upgrade.md).

| Piece | Code | Status on `main` (2026-12-22) |
|---|---|---|
| N1 Transactional outbox | `neoviet360-backend/src/outbox/outbox.js`, migration `20261222000000_outbox_events` | merged |
| N2 AML link | `neoviet360-backend/src/outbox/aml.js` | merged |
| N3 Merchant webhooks | `neoviet360-backend/src/outbox/webhooks.js`, `controllers/merchantWebhooks.controller.js`, migration `20261222010000_merchant_outbound_webhooks` | merged |
| Dispatcher | `neoviet360-backend/src/outbox/dispatcher.js`, `routes/outbox.routes.js`, `.github/workflows/outbox-dispatch.yml`, migration `20261222040000_outbox_dispatch_state` | merged |
| N4 ISO 8583 simulator (Go) | `iso8583-sim/` | merged, deployed at `https://neoviet360-iso8583-sim.onrender.com` |
| N5 Card authorization | `neoviet360-backend/src/cards/`, `controllers/cardAuth.controller.js`, migrations `20261222020000`, `030000`, `050000` | merged |
| N6 Observability | `neoviet360-backend/src/observability/`, `docs/OBSERVABILITY.md` | merged; described in OBSERVABILITY.md |

Contents: [1. Architecture](#1-architecture) · [2. Money-first invariant](#2-money-first-invariant) ·
[3. Outbox semantics](#3-outbox-semantics) · [4. Dispatcher](#4-dispatcher) · [5. AML link](#5-aml-link) ·
[6. Merchant webhooks](#6-merchant-webhooks) · [7. Card authorization](#7-card-authorization) ·
[8. Environment variables](#8-environment-variables) · [9. Operations runbook](#9-operations-runbook) ·
[10. Known limits](#10-known-limits)

---

## 1. Architecture

```text
 transfer (POST /api/transfer)        SePay bank event / intent status change        card payment
          │                                          │                       POST /api/cards/:id/authorize
          ▼  one DB transaction                      ▼  one DB transaction                    │
 ┌─────────────────────────────┐      ┌──────────────────────────────────────┐                ▼
 │ debit/credit + Transaction  │      │ bank_events + ledger entry + intent  │   card_authorizations row
 │ + outbox_events row         │      │ status + outbox_events row(s)        │   (PENDING, write-ahead)
 │   topic aml.transaction     │      │   aml.transaction (SEPAY only)       │                │ HTTPS JSON
 └──────────────┬──────────────┘      │   merchant.webhook (if URL is set)   │                ▼
                │                     └──────────────────┬───────────────────┘   ┌──────────────────────────┐
                └───────────────┬────────────────────────┘                       │ iso8583-sim (Go, Render) │
                                ▼                                                │ gateway → real ISO 8583  │
                        outbox_events (Postgres)                                 │ bytes → in-memory issuer │
                                │                                                │ 0100/0110, 0400/0410,    │
   pg_cron, when events are due │  POST /api/internal/outbox/dispatch            │ POST /status             │
   (Bearer secret) ─────────────┤                                                └──────────▲───────────────┘
                                ▼                                                           │
                 dispatcher run (20 s budget, Vercel 30 s limit)                            │
                  1. card recovery sweep (≤ 8 s, ≤ 10 rows) ────────────── /status + PAN-less reversal
                  2. payment-intent expiry sweep (≤ 100 intents)
                  3. up to 3 rounds: lease per topic (SKIP LOCKED), fair time share per topic
                       ┌────────────────────┴─────────────────────┐
                       ▼                                          ▼
         AML service (aml-cycle-detection)           merchant HTTPS endpoint
         POST {AML_API_URL}/api/v1/transactions      X-NeoViet-Signature: t=…,v1=HMAC-SHA256
         X-API-Key + Idempotency-Key (UUIDv5)        X-NeoViet-Event-Id, SSRF-checked connect
```

Production: the API runs as one Vercel serverless function (`api/index.js`, `maxDuration: 30` in
`vercel.json`) at `https://neoviet360.vercel.app`, on Supabase PostgreSQL. The AML service is a separate
repository (`aml-cycle-detection`, API at `https://aml-cycle-api.onrender.com`) where NeoViet360 is a tenant.
The simulator is a Render free web service (HTTP only; the raw TCP listener is off, `ISO_TCP_ADDR=off` in
`iso8583-sim/render.yaml`).

## 2. Money-first invariant

A ledger posting is never blocked, slowed or rolled back by AML, webhooks or telemetry.

- Side effects leave through a row in `outbox_events`, written by `outbox.enqueue` **inside the same database
  transaction** as the money movement. The event exists exactly when the posting committed; a rolled-back
  posting leaves no event, and a committed one always has its event.
- Call sites: `controllers/transfer.controller.js` (`enqueueTransfer` after the `Transaction` row is created),
  `payments/payments.service.js` (`enqueueReceipt` for matched, unmatched and late receipts;
  `enqueueIntentStatus` when an intent's status changes, also on a manual match).
- No network call happens inside a posting transaction. Delivery is done later by the dispatcher.
- `enqueue` is `INSERT … ON CONFLICT (topic, idempotency_key) DO NOTHING`, so a retried posting that reaches
  the enqueue again never creates a second event.
- Card payments are the one flow that must talk to a network before money moves; there the rule is reversed:
  **the local balance is debited only after the network answered `00`** (section 7).

## 3. Outbox semantics

Table `outbox_events` (migration `20261222000000_outbox_events`):

| Column | Meaning |
|---|---|
| `id` (text uuid), `seq` (identity) | event id; `seq` gives the delivery order |
| `topic` | `aml.transaction` or `merchant.webhook` (CHECK constraint) |
| `aggregate_id`, `payload` (jsonb) | the source row and what to deliver |
| `idempotency_key` | UNIQUE per topic, 1–200 chars |
| `status` | `pending` → `leased` → `delivered`, or back to `pending`, or `dead` |
| `attempts`, `next_attempt_at`, `last_error` | retry state (error text truncated to 1,000 chars) |
| `leased_until`, `lease_token` | set exactly when `status = 'leased'` (CHECK constraint) |
| `created_at`, `delivered_at` | `delivered_at` set exactly when delivered (CHECK constraint) |

RLS is enabled with no policies and all privileges are revoked from `PUBLIC`, `anon` and `authenticated`, so
payloads are not readable through the Supabase Data API. The backend connects as the table owner.

**Delivery is at least once.** Receivers must dedupe (AML: the `Idempotency-Key`; merchants:
`X-NeoViet-Event-Id`).

**Leases.** `lease(topic)` runs one `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)` that takes, in
`seq` order, `pending` events whose `next_attempt_at` has passed and `leased` events whose lease expired (a
dispatcher that died). Each lease has a fresh random token and lasts 60 s; leasing increments `attempts`.
Every outcome write (`markDelivered`, `markDeferred`, `markFailedMany`) is guarded by
`status = 'leased' AND lease_token = <token>`, so a late worker cannot overwrite an event another worker now
owns. Concurrent dispatchers are safe.

**Outcomes.** A topic handler returns `{ delivered, failed, deferred }`:

- `delivered` → `status = 'delivered'`, `delivered_at = now()`.
- `failed` → back to `pending` with exponential backoff: `min(6 h, 1 min × 2^(attempt−1))` with ±20 % jitter
  (1, 2, 4, … 256 min, then 6 h). An event the handler does not mention counts as failed; a handler that
  throws fails the whole batch.
- `deferred` (never tried, for example the time budget ran out or the service is down) → back to `pending`
  after 60 s with the attempt given back (`attempts − 1`).
- At most three statements record a batch's outcome, whatever its size (one each for delivered, deferred and
  failed; the failed update is a single set-based `UPDATE … FROM unnest(…)`).

**Dead letters.** A failure on attempt 12 (`DEFAULTS.maxAttempts`) sets `status = 'dead'`. With the nominal
schedule that is about 20.5 h of backoff (1+2+4+…+256 min + 2 × 6 h); in practice longer, because events are
only sent when the dispatcher runs.

**Replay.** `outbox.replay(id)` moves a `dead` or `delivered` event back to `pending` with `attempts = 0`
and clears its error. Merchants replay their own webhook deliveries through the API (section 6); other
events are replayed by an operator (section 9).

## 4. Dispatcher

Entry point: `POST` (or `GET`, for a Vercel cron) `/api/internal/outbox/dispatch` with
`Authorization: Bearer <OUTBOX_DISPATCH_SECRET>` (or `CRON_SECRET`). A secret shorter than 16 characters or
unset → `503`; a wrong one → `401`. The comparison hashes both values with SHA-256 and uses `timingSafeEqual`.

Main trigger: the `pg_cron` job `outbox-dispatch` in the Supabase database (migration
`20261223000000_outbox_pg_cron`). Every minute it runs `ops.dispatch_outbox_if_due()`, which calls the
dispatcher through `pg_net` when an event or a scheduled payment is due (each run pays the due schedules first), and every tenth minute regardless, for the sweeps below. The
bearer secret comes from Supabase Vault (`outbox_dispatch_secret`); if it is missing the job fails, visible in
`cron.job_run_details`. An event that fails because the AML service was asleep is therefore retried about one
to two minutes later.

Secondary trigger: `.github/workflows/outbox-dispatch.yml`, cron `*/10 * * * *` plus manual `workflow_dispatch`. It
needs the repository secrets `OUTBOX_DISPATCH_URL` and `OUTBOX_DISPATCH_SECRET`; without them the job prints a
notice and exits 0. After a transfer commits and after a SePay webhook is processed, the API starts a short debounced dispatch
run itself (`outbox/kick.js`, handed to Vercel's `waitUntil`, 8 s budget, at most one start per 15 s per
instance, `OUTBOX_KICK=off` disables it). GitHub has been running this repo's schedules hours late, so it is
only a backstop; a Vercel cron (`vercel.json`, daily at 03:15 UTC, GET with
`Authorization: Bearer $CRON_SECRET`, same value as `OUTBOX_DISPATCH_SECRET`) is another one.

One run (`runDispatch`, budget 20 s, inside the 30 s function limit):

1. **Card recovery sweep** (when `ISO8583_SIM_URL` is set): up to 10 rows, at most
   `min(8 s, 40 % of the budget)`. Isolated: a failure is reported and never stops the rest.
2. **Payment-intent expiry sweep**: up to 100 `CREATED` intents past `expires_at` → `EXPIRED`, plus one
   `payment_intent.expired` event each for merchants with an outbound URL, in one short transaction (two
   set-based statements, Prisma timeout ≤ 5 s). A failure is reported in `expiry.error` and retried next run.
3. **Up to 3 delivery rounds** while more than 2 s remain. Each round leases a batch for every configured topic
   (AML 15 events, webhooks 20), then delivers the non-empty ones in turn. A topic may use at most
   *time left ÷ topics still to go*, minus a reserve to record its outcome (3 × the slowest statement seen +
   250 ms, at least 500 ms, at most half the share); unused time rolls over. The topic served first rotates
   per round and per run, using a one-row counter (`outbox_dispatch_state`, migration
   `20261222040000_outbox_dispatch_state`), so a slow integration cannot starve the other.

A topic whose integration is not configured (no `AML_API_URL`/`AML_API_KEY`, or no `PAYMENTS_ENCRYPTION_KEY`
for webhooks) has no handler: its events stay `pending` and spend no attempts.

Response body (`Cache-Control: no-store`):

```json
{
  "topics": ["aml.transaction", "merchant.webhook"],
  "totals": {
    "aml.transaction":  { "leased": 3, "delivered": 3, "retried": 0, "dead": 0, "deferred": 0 },
    "merchant.webhook": { "leased": 1, "delivered": 0, "retried": 1, "dead": 0, "deferred": 0 }
  },
  "expiry": { "expired": 2, "enqueued": 1 },
  "card_recovery": { "ran": true, "scanned": 0, "approved": 0, "reversed": 0, "declined": 0, "error": 0, "pending": 0, "skipped": 0 }
}
```

(The numbers are illustrative; the shape is the code's.) A topic appears in `totals` only when it leased
something. `card_recovery` is `{ "ran": false, "reason": "ISO8583_SIM_URL is not configured" }` when the
simulator is not configured, or `{ "ran": false, "reason": "error" }` when the sweep failed.

## 5. AML link

Contract: `docs/INTEGRATION.md` in the AML repository. Code: `neoviet360-backend/src/outbox/aml.js`.

**What is sent.** One `aml.transaction` event per completed transfer and per real bank receipt:

| AML field | Transfer (`transferRow`) | SePay receipt (`receiptRow`) |
|---|---|---|
| `external_id` | `nv-tx-<transaction id>` | `nv-be-<bank event id>` |
| `ts` | `createdAt`, whole seconds, `+07:00` offset | `receivedAt` (else `createdAt`), same format |
| `from_account` | sender account number | `ext:<bank event id>` |
| `to_account` | receiver account number | merchant account number |
| `amount` | decimal string, at most 4 decimals, trailing zeros trimmed, must be > 0 | same (from `amountVnd`) |
| `currency` | the transaction's currency, upper case (default `VND`) | `VND` |
| `payment_format` | `Wire` | `Wire` |

- **Per-receipt payer ids.** A SePay notification does not identify the payer. Each receipt therefore gets
  its own `ext:<bank event id>` payer; one shared "external" account would look like a fan-in hub to the AML
  typology detectors.
- **Simulator exclusion.** Only bank events with provider `SEPAY` are enqueued (`MONITORED_PROVIDERS`). Events
  from the merchant-console simulator (provider `SEPAY_SIMULATOR`) never reach the AML tenant.
- **No card data** is ever sent. Card payments are not sent to AML.
- Idempotency keys in the outbox: `transfer:<id>` and `bank-event:<id>`.

**How it is sent.** Each event is its own one-row batch:
`POST {AML_API_URL}/api/v1/transactions` with `X-API-Key: <AML_API_KEY>`,
`Idempotency-Key: UUIDv5("event:" + outbox idempotency key)` (fixed namespace) and body
`{"transactions": [row]}`. Because the key depends only on the event, every resend is an exact replay that the
AML service answers from its stored result. Redirects are not followed (`redirect: "manual"`).

**Acknowledgement.** Only `200`/`201` with a JSON body that has a non-empty string `batch_id` and
`row_count === 1` marks the event delivered; a proxy or captive page answering 200 with HTML does not.

**Failures.** Any other answer fails the event (backoff, then dead letter). A transport error, a timeout, a
3xx or a retryable status (408, 425, 429, 500, 502, 503, 504) also defers the rest of the lease untried, so an
unavailable service is not hammered. Each request has an 8 s timeout covering the body; the handler stops
starting requests 1 s before its deadline (18 s or the dispatcher's share, whichever is earlier). The AML side
allows 60 requests per 60 s per key, which is why the AML lease is 15 events.

The plan also listed an `aml_status` badge and alert summary inside NeoViet; that is **not implemented**.
Analysts work alerts and cases in the AML web app.

## 6. Merchant webhooks

Code: `neoviet360-backend/src/outbox/webhooks.js`, `controllers/merchantWebhooks.controller.js`.

**Merchant API** (JWT, merchant console, under `/api/v1`):

| Route | What it does |
|---|---|
| `PUT /merchants/me/outbound-webhook` `{ "url": "https://…" }` | sets or changes the URL; generates a new signing secret, returned **once** (stored AES-GCM encrypted with `PAYMENTS_ENCRYPTION_KEY`); `422` for a URL that fails the static checks, `503` if payments encryption is not configured |
| `DELETE /merchants/me/outbound-webhook` | removes URL and secret (`204`); queued events are then acknowledged without sending |
| `GET /merchants/me/outbound-webhook/deliveries` | the latest 50 deliveries (id, event id, type, status, attempts, last error, timestamps) |
| `POST /merchants/me/outbound-webhook/deliveries/:id/replay` | resends a `dead` or `delivered` event of this merchant: `202`; `404` if not the merchant's; `409` otherwise |

**Events.** `payment_intent.paid`, `payment_intent.overpaid`, `payment_intent.expired`, enqueued in the
transaction that changes the intent's status, and only if the merchant had an outbound URL at that moment.
`UNDERPAID` sends nothing. The body is the event object:

```json
{
  "id": "evt_<intent id>_PAID_50000",
  "type": "payment_intent.paid",
  "created": 1766390400,
  "data": { "id": "<intent id>", "referenceCode": "NV7K9P2M4X1Q", "status": "PAID",
            "amountVnd": "50000", "receivedAmountVnd": "50000", "paidAt": "2026-12-22T08:00:00.000Z" }
}
```

The event id is `evt_<intent id>_<status>_<received amount>`, so each distinct status/amount change is one
event.

**Request headers**

```
Content-Type: application/json
User-Agent: NeoViet360-Webhooks/1.0
X-NeoViet-Event-Id: <event id>          (dedupe key: delivery is at least once)
X-NeoViet-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

`t` is the time of this attempt (every retry is signed again). Receivers should reject a `t` more than 5
minutes away from their clock.

**Verifying a delivery in Node** (Express; the HMAC must be computed over the raw bytes, not re-serialized JSON):

```js
const crypto = require("node:crypto");
const express = require("express");

const app = express();
const SECRET = process.env.NEOVIET_WEBHOOK_SECRET; // the signingSecret shown once by PUT /outbound-webhook
const seen = new Set(); // use a table with a unique key in production

function verifyNeoViet(rawBody, header, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(String(header || "").split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - t) > toleranceSeconds) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1, "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

app.post("/neoviet/webhooks", express.raw({ type: "application/json" }), (req, res) => {
  const raw = req.body.toString("utf8");
  if (!verifyNeoViet(raw, req.get("X-NeoViet-Signature"), SECRET)) return res.status(400).end();
  const eventId = req.get("X-NeoViet-Event-Id");
  if (!seen.has(eventId)) {
    seen.add(eventId);
    const event = JSON.parse(raw); // handle event.type / event.data here
  }
  return res.status(204).end(); // any 2xx acknowledges
});
```

The backend's own check is `webhooks.verifySignature`, which the tests use.

**SSRF rules**

- Static checks when the URL is saved and before every send (`validateWebhookUrl`): `https:` only; default
  port only (443); no user/password; not `localhost`, `*.localhost`, `*.local` or `*.internal`; a literal IP
  must be public; at most 500 characters. A database CHECK also requires `https://`.
- Connect-time check: the POST goes through `node:https` with a custom `lookup` (`makeSafeLookup`). The host
  name is resolved once, the connection is refused if **any** resolved address is not public, and only the
  checked addresses are handed to the socket, so there is no second, unchecked DNS resolution. `agent: false`
  gives a fresh connection per request. SNI, certificate checks and the `Host` header use the host name.
- "Not public" covers IPv4 `0/8`, `10/8`, `127/8`, `100.64/10`, `169.254/16` (cloud metadata), `172.16/12`,
  `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24` and
  `224/3` and above. For IPv6, anything outside `2000::/3`, plus Teredo, documentation (`2001:db8::/32`,
  `3fff::/20`), benchmarking and ORCHID blocks; IPv4 embedded in IPv6 (mapped, translated, compatible, NAT64
  `64:ff9b::/96`, 6to4) is checked as IPv4. Anything that does not parse as an IP is treated as unsafe.
- **Redirects are never followed.** A 3xx counts as a failed attempt; the merchant must configure the final URL.

**Time budgets.** Each request gets `min(10 s, time left)` for connect plus response; the response body is read
up to 64 KiB and discarded. The merchants' endpoints for a whole lease are loaded in one query bounded by
`min(5 s, time left − 1 s)` (`SET LOCAL statement_timeout` plus a Prisma transaction timeout); if that cannot
answer in time, the lease is deferred untried. Nothing starts with less than 1 s left. After a transport
error or a retryable status (408, 425, 429, 500, 502, 503, 504) from a host, that host's remaining events in
the lease are deferred so one merchant's outage does not eat the others' time. Only a 2xx acknowledges.

## 7. Card authorization

Route: `POST /api/cards/:id/authorize` (JWT; `Idempotency-Key` header required).

```json
{ "pan": "4111111111111111", "expiry": "2912", "amount_vnd": 150000, "description": "Coffee" }
```

Code: `cards/issuerClient.js` (HTTP client for the simulator), `cards/cardAuth.service.js` (flow),
`controllers/cardAuth.controller.js` (routes). Table `card_authorizations` (raw SQL, RLS on with no
policies, revoked from `anon`/`authenticated`).

### 7.1 Flow

```text
client          NeoViet API                         card_authorizations / accounts           iso8583-sim
  │ POST authorize │                                            │                                   │
  │──────────────▶ │ validate key + body (no DB yet)            │                                   │
  │                │ card owned? frozen? last4? VND account?    │                                   │
  │                │ INSERT … PENDING ON CONFLICT DO NOTHING ──▶│ (claims the Idempotency-Key)      │
  │                │ balance / card-limit pre-check (402 ERROR) │                                   │
  │                │ POST /authorize (0100) ─────────────────────────────────────────────────────▶ │
  │                │ ◀──────────────────────────────────────────────────────────────── 0110 (rc)   │
  │                │ rc = 00: one tx: lock row, debit if balance ≥ amount,                          │
  │                │          cards.spent, Transaction ctx_…, APPROVED ─▶│                          │
  │ ◀── 201 ────── │                                            │                                   │
  │                │ rc ≠ 00: DECLINED (402, user-safe message)  │                                  │
  │                │ approved but local commit failed (funds, limit, frozen, DB):                    │
  │                │   claim PENDING → REVERSAL_PENDING, POST /reverse (0400) ───────────────────▶ │
  │                │ timeout / network error / 5xx / bad answer = outcome unknown:                  │
  │                │   claim PENDING → REVERSAL_PENDING, POST /reverse, retries ─────────────────▶ │
  │ ◀── 504 ────── │   REVERSED (or REVERSAL_PENDING if not confirmed)                              │
```

- **Write-ahead.** The `PENDING` row (RRN, STAN, amount, last 4 digits, SHA-256 of the key, request hash,
  terminal and merchant ids) is written before anything is sent, so every attempt is on record even if the
  process dies mid-call. Losing the `INSERT` race means another request owns the key: its stored result is
  replayed, or `409` while it is in flight. Same key with another body → `422`.
- **Debit only on `00`.** `commitApproval` locks the authorization row, debits with
  `UPDATE accounts … WHERE balance >= amount AND currency = 'VND'`, adds to `cards.spent` (not frozen, within
  limit), inserts `Transaction ctx_<id>` and sets `APPROVED` with HTTP 201, all in one transaction.
- **Reversal on unknown outcomes.** Timeout, network error, 5xx, unexpected status or an answer that does not
  echo the request → the row is claimed `PENDING → REVERSAL_PENDING` under a row lock (only if there is no
  local debit), then reversed with the same RRN/STAN/amount/terminal/merchant. The client retries the 0400 up
  to 3 times (backoff 250 ms × attempt) until `00` (hold released) or `25` (never seen; the RRN is
  tombstoned so a late 0100 gets `94`). A local commit failure after `00` is reversed the same way.
- **When even that cannot be decided** (the DB cannot be read, or a debit exists without an approval) the row
  stays `PENDING` and the client gets `503 CARD_AUTH_OUTCOME_UNKNOWN`; recovery settles it.
- `91` from the issuer is retried once (`ISO8583_AUTH_RETRIES_ON_91`) with the same body; the issuer is
  idempotent by RRN.
- Status transitions are conditional (`WHERE status = <expected>`), so `APPROVED` is never overwritten. Every
  settled row stores its HTTP status and response body, so a retry with the same key replays it
  (`Idempotency-Replayed: true`).
- **Statuses:** `PENDING`, `APPROVED`, `DECLINED`, `REVERSED`, `REVERSAL_PENDING`, `RECOVERING`, `ERROR`.
- `REVERSAL_PENDING` always answers with one fixed message (payment failed, account not debited, reversal not
  confirmed yet, retried automatically), never a cause-specific "already reversed" text; once recovery settles the
  row the replay keeps the stored HTTP status but no longer carries that message.
- The simulator's `/status` `detail` is reduced to an allowlist (`stan_mismatch`, `reversal_received_first`, else
  `other`) before it is logged or used, so network free text never reaches the logs.

| HTTP | When |
|---|---|
| 201 | approved and debited |
| 400 | invalid key or body (fixed messages; values are never echoed) |
| 402 | declined by the issuer; local balance/limit pre-check failed; or approved then reversed because the local commit was refused |
| 403 / 404 / 422 | card frozen / not the user's card / last 4 mismatch, non-VND account, or key reused with another body |
| 409 | same key still in progress |
| 500 | DB error while committing an approval (the hold is reversed) |
| 502 | the simulator rejected the input before any ISO exchange |
| 503 | network not configured, demo session, not enough time left (`CARD_AUTH_DEADLINE`, nothing sent) or outcome unknown (`CARD_AUTH_OUTCOME_UNKNOWN`) |
| 504 | no answer from the network; reversal sent |

### 7.2 No card data

The PAN exists only in the request body and the call to the simulator. It is not logged (first 6 + last 4
only), not stored (last 4 only), and not returned. The idempotency request hash covers the masked PAN, not
the PAN. The key itself is stored only as a SHA-256 and must not contain a run of 12+ digits; a
`description` whose NFKC-normalised, separator-stripped text has 12+ digits is refused before it is hashed or
stored; the `error` column has a CHECK against 12–19 digit runs. Demo sessions cannot pay by card.

### 7.3 Deadlines

One request deadline, 22 s by default (`CARD_AUTH_DEADLINE_MS`, capped at 25 s), counted from request entry
(`req.startedAt`, so authentication and body parsing count) and kept under Vercel's 30 s:

- network work must end 3 s before it (`CARD_AUTH_DB_RESERVE_MS`) so the final status write still fits;
- the simulator's free host sleeps after 15 idle minutes: when this instance has had no answer from it for 10
  minutes, `GET /health` is awaited first (`ISO8583_WAKE_TIMEOUT_MS`, 15 s). If it does not wake up, the answer is
  `503 CARD_NETWORK_WAKING`: no message sent, no row written, the same key can be retried;
- each simulator exchange gets `min(5 s, time left)` (`ISO8583_TIMEOUT_MS`), and nothing starts with less
  than 25 ms left;
- every DB call runs with the time left: Prisma `timeout`/`maxWait` plus `SET LOCAL statement_timeout`;
- the route's auth guard may spend at most `min(5 s, what the service can spare)` looking the user up
  (`CARD_AUTH_LOOKUP_MS`);
- too little time before the network call → `503` without contacting the network; a reversal that does not
  fit stays `REVERSAL_PENDING`.

### 7.4 Recovery (no PAN needed)

`recoverCardAuthorizations` runs inside every dispatcher run (≤ 10 rows, ≤ 8 s) and on demand via
`POST /api/internal/cards/recover` (`Authorization: Bearer <CARD_RECOVERY_SECRET or OUTBOX_DISPATCH_SECRET>`,
fails closed with 503 when unset/short; body `{"older_than_ms": 60000, "limit": 20}`, limit 1–50).

1. **Claim.** One locked statement moves up to `limit` rows to `RECOVERING` with a lease token (120 s):
   `PENDING`/`REVERSAL_PENDING` rows untouched for at least 60 s, plus `RECOVERING` rows whose lease expired.
   `FOR UPDATE SKIP LOCKED` skips a row whose approval is committing; an approval that comes later finds the
   row no longer `PENDING` and cannot debit.
2. **Ask the network.** `POST /status {rrn, stan}` (read-only, no PAN in or out). The answer must echo RRN and
   STAN, and amount/currency must match the row; otherwise the row is left for manual reconciliation (logged).
3. **Decide.**

| Network state | Local debit? | Action → result |
|---|---|---|
| `held` | yes | reconcile → `APPROVED` |
| `held` | no | PAN-less reversal: `00` → `REVERSED`; not confirmed → `REVERSAL_PENDING` |
| `unknown` (never seen) | no | PAN-less reversal (tombstones the RRN): `25` → `ERROR` (`NOT_SEEN_BY_NETWORK`); `00` → `REVERSED`; else `REVERSAL_PENDING` |
| `reversed` | no | `REVERSED` |
| `declined` | no | `DECLINED` |
| any but `held` | yes | never auto-corrected: logged, left for manual reconciliation |
| `unknown` with `stan_mismatch` | – | logged, left for manual reconciliation |

4. **Release.** Rows the sweep did not settle get their previous status back.

The PAN-less reversal is a 0400 without field 2: the simulator finds the authorization by RRN and requires
the original STAN, amount, currency, processing code, terminal and merchant (stored on the row since migration
`20261222050000_card_authorizations_terminal_merchant`; older rows fall back to the current config, logged).

### 7.5 Simulator

`iso8583-sim/` is standard-library Go: ASCII ISO 8583:1987-style codec (MTI, binary bitmaps, fields 2–49 plus
70 and 90), an in-memory issuer with four public test cards, a TCP server with 2-byte length framing, and an
HTTP gateway (`POST /authorize`, `POST /reverse`, `POST /status`, `GET /health`) that packs and unpacks real
ISO 8583 bytes before the issuer sees them. Response codes, test cards and the call contract are in
[`iso8583-sim/README.md`](../iso8583-sim/README.md). It is **a simulator, not a card network**: no scheme,
no acquirer, no real cards.

## 8. Environment variables

Set in Vercel (backend) unless noted. None of these values belong in the repository.

| Variable | Used by | Default / rule |
|---|---|---|
| `AML_API_URL` | AML link | base URL of the AML API; AML topic disabled when this or the key is unset |
| `AML_API_KEY` | AML link | tenant API key, sent as `X-API-Key` |
| `OUTBOX_DISPATCH_SECRET` | dispatch route, card recovery route (fallback) | ≥ 16 chars, else 503 |
| `CRON_SECRET` | dispatch route | accepted next to `OUTBOX_DISPATCH_SECRET`: Vercel sends it with its own cron calls |
| `CARD_RECOVERY_SECRET` | `/api/internal/cards/recover` | optional; falls back to `OUTBOX_DISPATCH_SECRET`; ≥ 16 chars |
| `PAYMENTS_ENCRYPTION_KEY` | webhook signing secrets (and SePay secrets) | ≥ 32 chars; webhook topic disabled without it |
| `ISO8583_SIM_URL` | card payments, recovery | simulator base URL; feature off when unset; must be https in production |
| `ISO8583_TIMEOUT_MS` | issuer client | 5000 per exchange |
| `AUTH_LOGIN_MAX` / `AUTH_LOGIN_IP_MAX` / `AUTH_REGISTER_IP_MAX` / `AUTH_VERIFY_MAX` | sign-in attempt limits | 10 per address and email in 15 min / 60 per address in 15 min / 20 per address in an hour / 10 per user and address in 15 min |
| `ISO8583_WAKE_TIMEOUT_MS` | issuer client | 15000; `0` turns the wake-up call off |
| `ISO8583_REVERSAL_ATTEMPTS` / `ISO8583_REVERSAL_BACKOFF_MS` | issuer client | 3 / 250 |
| `ISO8583_AUTH_RETRIES_ON_91` | issuer client | 1 |
| `ISO8583_TERMINAL_ID` / `ISO8583_MERCHANT_ID` | fields 41 / 42 | `NV000001` / `NEOVIET360` |
| `CARD_AUTH_DEADLINE_MS` / `CARD_AUTH_DB_RESERVE_MS` / `CARD_AUTH_LOOKUP_MS` | card deadlines | 22000 (max 25000) / 3000 / 5000 |
| `OUTBOX_DISPATCH_URL`, `OUTBOX_DISPATCH_SECRET` | GitHub Actions repository secrets | the full dispatch URL and the same secret as in Vercel |
| `PORT`, `ISO_TCP_ADDR`, `ISSUER_CHAOS_RATE` | simulator (Render) | 8080 / `:8583` (`off` on Render) / 0 |

Production (2026-12-22): `AML_API_URL`, `AML_API_KEY`, `OUTBOX_DISPATCH_SECRET` and `ISO8583_SIM_URL` are set
in Vercel. Whether the two GitHub repository secrets are set was not checked for this document.

## 9. Operations runbook

### Apply migrations

Order matters: apply migrations **before** merging code that uses them (Vercel deploys `main` at once and the
posting transactions write to the new tables). See also [`DEPLOY_STEPS.md`](../DEPLOY_STEPS.md).

```bash
npx prisma migrate deploy --schema=neoviet360-backend/prisma/schema.prisma
```

The platform migrations are additive and idempotent (`IF NOT EXISTS`, guarded constraint changes), so they can
also be run by hand in the Supabase SQL editor, in order: `20261222000000_outbox_events`,
`20261222010000_merchant_outbound_webhooks`, `20261222020000_card_authorizations`,
`20261222030000_card_authorizations_recovery_lease`, `20261222040000_outbox_dispatch_state`,
`20261222050000_card_authorizations_terminal_merchant`. All six are applied on production Supabase. Later ones, also in name order: `20261223000000_outbox_pg_cron`,
`20261223010000_lock_public_tables`, `20261223120000_payment_history_tables`, `20261223121000_auth_rate_limits`,
`20261223122000_crypto_price_source`, `20261223123000_cron_housekeeping`. One-time data corrections are in
`neoviet360-backend/prisma/ops/` and are run by hand after the migrations. If
`outbox_dispatch_state` is missing, the dispatcher still runs (it falls back to an in-process counter for the
topic rotation).

### Rotate secrets

| Secret | How |
|---|---|
| `OUTBOX_DISPATCH_SECRET` | generate a new random value (≥ 16 chars, 32+ recommended), set it in Vercel and redeploy, then update the GitHub secret of the same name and the Supabase Vault secret `outbox_dispatch_secret`. Runs between the two steps answer 401 and the next run catches up. If `CARD_RECOVERY_SECRET` is unset, the manual recovery route uses the new value too. |
| `AML_API_KEY` | issue a new tenant key on the AML side (operator tooling in the AML repository), set it in Vercel, redeploy, then revoke the old key. Events that fail with 401 in between back off and are retried, so nothing is lost unless the gap outlasts the ~20 h dead-letter window (then replay them). |
| Merchant webhook secret | the merchant calls `PUT /api/v1/merchants/me/outbound-webhook` again; a new secret is generated and shown once. There is no overlap window: every later attempt, including retries of older events, is signed with the new secret. |
| `PAYMENTS_ENCRYPTION_KEY` | see "Security update deployment (2026-12-13)" in the README; changing it makes stored webhook secrets undecryptable (those merchants' events fail until they set the webhook again). |

### Read the dispatch output

Run the workflow by hand (Actions → "Outbox dispatch" → Run workflow) or call the route; the workflow prints
the first 2,000 bytes of the JSON (section 4).

- `delivered` rising, `retried`/`dead` at 0: healthy.
- `deferred` > 0: the run's time ran out or a target was down; those events keep their attempts.
- `retried` > 0: look at `last_error` (below). A topic missing from `topics` is not configured.
- `dead` > 0: needs an operator (replay after fixing the cause).
- `expiry.error`: the expiry sweep failed; it retries next run.
- `card_recovery.skipped` > 0 or rows repeatedly `REVERSAL_PENDING`: check the simulator (`GET /health`) and the
  `[card-auth] recovery: … manual reconciliation` log lines.

### Inspect and replay dead events

```sql
-- what is stuck
SELECT topic, status, count(*) FROM outbox_events GROUP BY 1, 2 ORDER BY 1, 2;
SELECT id, topic, attempts, last_error, created_at
  FROM outbox_events WHERE status = 'dead' ORDER BY seq DESC LIMIT 50;

-- replay one event (same statement as outbox.replay)
UPDATE outbox_events
   SET status = 'pending', attempts = 0, next_attempt_at = now(), delivered_at = NULL,
       leased_until = NULL, lease_token = NULL, last_error = NULL
 WHERE id = '<event id>' AND status IN ('dead', 'delivered');
```

Merchants replay their own webhook events with
`POST /api/v1/merchants/me/outbound-webhook/deliveries/:id/replay`. Replaying is safe: AML answers a resend
from its stored result (same Idempotency-Key), and merchants dedupe on `X-NeoViet-Event-Id`.

### Card authorizations left open

```sql
SELECT id, status, error, rrn, amount_vnd, reversal_attempts, updated_at
  FROM card_authorizations
 WHERE status IN ('PENDING', 'REVERSAL_PENDING', 'RECOVERING') ORDER BY updated_at;
```

The dispatcher sweeps them every run; for a larger sweep call `POST /api/internal/cards/recover` with the
Bearer secret and `{"limit": 50}`. Rows that recovery logs as "manual reconciliation" (network and local state
disagree) are never auto-corrected.

## 10. Known limits

Open follow-ups recorded after review (MEDIUM/LOW findings deferred per the review policy):

**Webhooks (N3)**
- **Expired, then paid (intended).** A transfer made at or before `expiresAt` still pays the intent when its
  bank notification arrives after the sweep moved the intent to `EXPIRED` (delayed in transit, see
  [PAYMENTS_DESIGN.md](PAYMENTS_DESIGN.md) "Late payment after expiry"). The merchant then receives
  `payment_intent.expired` followed by `payment_intent.paid` for the same intent, and must treat `paid` as final
  (event ids differ: `evt_<id>_EXPIRED_0`, `evt_<id>_PAID_<amount>`). A transfer made after `expiresAt` never
  pays it: it is booked `LATE_UNMATCHED` to suspense with no webhook. Pinned by
  `tests/payments/expired-then-paid.test.js`.
- Under a long outage, deferral still spends attempts across runs; no per-host circuit breaker.
- The topic-rotation counter adds one statement per run; the outcome reserve is estimated from earlier
  statements in the same run.

**ISO 8583 simulator (N4)**
- Routes other than `/health` are open unless `ISO_SIM_TOKEN` is set on the simulator (and the same value in
  `ISO8583_SIM_TOKEN` on the backend).
- Issuer state (holds, authorizations, tombstones) is in memory, bounded by a TTL and a cap; a restart of the
  free Render service loses it, after which `/status` answers `unknown` for older RRNs.

**Card authorization (N5)**
- Request-hash collisions are possible for different PANs with the same first 6 + last 4 (the same key then
  replays the stored result; no money moves). A card row without `last4` is refused (422).
- The claim/approval race is tested on PGlite (one connection), not with two real PostgreSQL sessions.
- Rows where the network and local state disagree are logged and stay open; there is no report beyond the query
  in "Card authorizations left open" above.
- The bounded auth lookup applies only to the card route. The other routes answer a live session with demo data
  while the database is down, except money movement: transfers and simulated payments answer 503.

**Platform**
- Triggers: a best-effort kick after each posting, the `pg_cron` job every minute when events are due, and two
  backstops (the GitHub schedule, often hours late for this repo, and a daily Vercel cron).
- No `aml_status` in NeoViet's UI.
- Free tiers throughout (Vercel Hobby, Supabase free, Render free with cold starts); no SLA.
- Traffic is demo/synthetic. The simulator is not a card network, and no real card has been processed.
