# NeoViet360 — VietQR Payment Collection & Reconciliation Design

## 1. Product Goal & Non-Custodial Model

NeoViet360's first production payments slice enables small Vietnamese shops (merchants) to collect bank transfers via **VietQR (EMVCo / NAPAS 247)** and reconcile them automatically.

**Strict non-custodial boundary:** NeoViet360 **never holds customer or merchant funds**.
- Buyers scan a dynamic VietQR code and transfer VND directly from their banking app into the merchant's own Vietnamese bank account.
- **SePay** monitors the merchant's bank account and delivers real-time transfer notifications to NeoViet360's webhook endpoint.
- NeoViet360 authenticates and deduplicates each bank event, matches it to a `PaymentIntent` by unique transfer reference code, posts an immutable balanced double-entry accounting record, and exposes daily reconciliation.

## 2. Domain Architecture & Data Model

```
Buyer Banking App ──(NAPAS 247 VND)──▶ Merchant Bank Account
                                               │
                                        (Bank SMS/API)
                                               ▼
Merchant POS / SPA ◀──(Poll / API)── NeoViet360 API ◀──(Webhook POST)── SePay
                                           │
                                    PostgreSQL (Prisma)
                             PaymentIntent · BankEvent · Ledger
```

### Core Models
1. **Merchant** (`merchants`): Owned by a `User` (`userId`). Stores shop `name`, 6-digit NAPAS `bankBin`, `accountNumber`, `accountName`, and the SePay webhook secret stored **encrypted at rest** with AES-256-GCM (`webhookSecretEncrypted`, key from `PAYMENTS_ENCRYPTION_KEY`) alongside its SHA-256 digest (`webhookSecretHash`) for `Authorization: Apikey` verification. Raw secrets are returned only once at creation/rotation.
2. **ApiKey** (`api_keys`): Merchant-scoped keys prefixed `nv_live_...`. Only `keyPrefix` and SHA-256 `keyHash` are persisted; supports granular `scopes` (`payment_intents:read`, `payment_intents:write`, `reconciliation:read`, `reconciliation:write`) and soft revocation (`revokedAt`).
3. **PaymentIntent** (`payment_intents`): Integer VND only (`amountVnd` and `receivedAmountVnd` as `BIGINT`). Unique `referenceCode` (format `NV` + 10 uppercase alphanumerics, e.g. `NV7K9P2M4X1Q`), lifecycle states: `CREATED`, `UNDERPAID`, `PAID`, `OVERPAID`, `EXPIRED`, `CANCELLED`, plus `expiresAt`, `qrPayload`, and `metadata`.
4. **BankEvent** (`bank_events`): Raw provider notification with `(provider, providerEventId)` **UNIQUE** constraint for strict deduplication. Stores `transferType`, integer `amountVnd`, `content`, `gateway`, `accountNumber`, `rawPayload` (JSONB), `receivedAt`, `matchedIntentId`, `matchStatus` (`MATCHED`, `UNMATCHED`, `LATE_UNMATCHED`, `MANUALLY_MATCHED`, `IGNORED_OUTGOING`), and manual-match audit fields (`matchedByUserId`, `matchedAt`, `matchNote`).
5. **Double-Entry Ledger** (`ledger_accounts`, `ledger_entries`, `ledger_lines`): Append-only accounting sub-ledger per merchant.
6. **IdempotencyKey** (`idempotency_keys`): Shared across `/api/transfer` and `POST /api/v1/payment-intents`. Stores canonical SHA-256 `requestHash`; replaying the same key with the same body returns the cached response (`Idempotency-Replayed: true`), while reusing the key with a different body is rejected with **HTTP 422**.

## 3. Double-Entry Ledger & Invariants

Every merchant automatically receives four VND `LedgerAccount` records:
- `BANK_INFLOW` (`ASSET`, debit-normal `+`): Cash confirmed into merchant's bank account.
- `SALES_REVENUE` (`REVENUE`, credit-normal `-`): Revenue recognized against matched `PaymentIntent`s.
- `UNMATCHED_SUSPENSE` (`LIABILITY`, credit-normal `-`): Incoming transfers whose reference is unknown or arrived after expiry, awaiting manual reconciliation.
- `OVERPAYMENT_LIABILITY` (`LIABILITY`, credit-normal `-`): Excess amount paid above a `PaymentIntent`'s expected `amountVnd`.

**Sign convention:** Debits are positive (`+amountVnd`), credits are negative (`-amountVnd`), and zero-value lines are forbidden (`CHECK (amount_vnd <> 0)`).

| Scenario | Ledger Lines (signed VND) | Sum |
|---|---|---|
| Exact payment (`50,000`) | `BANK_INFLOW +50,000`, `SALES_REVENUE -50,000` | `0` |
| Underpayment (`30,000` of `50,000`) | `BANK_INFLOW +30,000`, `SALES_REVENUE -30,000` | `0` |
| Overpayment (`65,000` of `50,000`) | `BANK_INFLOW +65,000`, `SALES_REVENUE -50,000`, `OVERPAYMENT_LIABILITY -15,000` | `0` |
| Unknown ref / late after expiry (`40,000`) | `BANK_INFLOW +40,000`, `UNMATCHED_SUSPENSE -40,000` | `0` |
| Manual match of suspense (`40,000` to `35,000` intent) | `UNMATCHED_SUSPENSE +40,000`, `SALES_REVENUE -35,000`, `OVERPAYMENT_LIABILITY -5,000` | `0` |

**Enforcement at two layers:**
1. **Application layer:** `postLedgerEntry()` validates `>= 2` lines, integer non-zero `BigInt` amounts, and exact zero sum before writing inside `prisma.$transaction`.
2. **PostgreSQL migration layer:** `BEFORE UPDATE OR DELETE` triggers block all mutations on `ledger_entries` and `ledger_lines`; `DEFERRABLE INITIALLY DEFERRED` constraint triggers verify at `COMMIT` that every entry has `>= 2` lines summing to `0`.

## 4. VietQR Generation (Self-Contained)

NeoViet360 builds the EMVCo / NAPAS 247 Merchant-Presented QR string directly without third-party QR APIs:
- Tag `00` (`01`), Tag `01` (`12` dynamic / `11` static), Tag `38` (GUID `A000000727`, sub-tag `01` containing BIN + account number, sub-tag `02` service code `QRIBFTTA`), Tag `53` (`704` VND), Tag `54` (integer VND amount), Tag `58` (`VN`), Tag `62` sub-tag `08` (`referenceCode`), and Tag `63` (CRC16-CCITT-FALSE, poly `0x1021`, init `0xFFFF`).
- QR matrices (ISO/IEC 18004 Byte Mode, EC Level M, versions 1–10) are encoded in-process and rendered as crisp inline `<svg>` with zero external network calls or dependencies.

## 5. SePay Webhook Processing & Edge Cases

Endpoint: `POST /api/v1/webhooks/sepay/:merchantId`.

- **Authentication:** Supports both SePay mechanisms:
  1. **HMAC-SHA256** (`X-SePay-Signature: sha256=<hex>` + `X-SePay-Timestamp`): computes `HMAC_SHA256(secret, "${timestamp}.${rawBody}")` over the exact raw request bytes captured before JSON parsing, compares with `crypto.timingSafeEqual`, and enforces a ±300s timestamp window against replay attacks.
  2. **API Key** (`Authorization: Apikey <secret>`): compares SHA-256 digest with `crypto.timingSafeEqual`.
- **Single-transaction atomicity & edge cases:**
  - **Duplicate delivery / race:** Unique `(provider, providerEventId)` deduplicates safely; returns `200 {"success": true, "duplicate": true}`.
  - **Outgoing transfers (`transferType !== "in"`):** Recorded as `IGNORED_OUTGOING` with no ledger entry or intent mutation.
  - **Under/over-payment & out-of-order partials:** `receivedAmountVnd` accumulates atomically; revenue vs overpayment split is commutative across any arrival order.
  - **Late payment after expiry:** If the bank `transactionDate` (UTC+7) is after `expiresAt` (or intent is `CANCELLED`), the transfer is booked to `UNMATCHED_SUSPENSE` (`LATE_UNMATCHED`) so funds are never lost and the merchant can manually match or refund. If `transactionDate <= expiresAt` (webhook delayed slightly in transit), it matches normally.
  - **Response contract:** Returns HTTP `200` with `{"success": true}` quickly per SePay's retry contract.

## 6. Reconciliation, API Surface & Graceful Degradation

- **External API (`/api/v1/*`, API key `Bearer nv_...`):** `POST /payment-intents` (requires `Idempotency-Key`), `GET /payment-intents/:id`, `GET /payment-intents` (cursor pagination), `POST /payment-intents/:id/cancel`, `GET /reconciliation?date=YYYY-MM-DD`, `POST /reconciliation/unmatched/:bankEventId/match`.
- **Merchant Console API (`/api/v1/merchants/me/*`, JWT):** Shop onboarding, webhook secret rotation, API key lifecycle, charge management, reconciliation, manual match, and a gated simulator (`PAYMENTS_SIMULATOR=1` only).
- **Unmigrated DB safety:** If the new tables are absent (`P2021`/`42P01`), payment endpoints return HTTP `503` with `code: "PAYMENTS_NOT_ACTIVATED"`, and the SPA `"Thu tiền"` page renders a clear activation guide instead of crashing.

## 7. Next Phase

Status as of 2026-12-22 (`main` at `191a20d`). The platform work is described in [`PLATFORM.md`](PLATFORM.md).

- **Outgoing merchant webhooks: done** (N3). Built on a generic transactional outbox (`outbox_events`, not
  the `merchant_webhook_deliveries` table first sketched here). Merchants get a per-merchant HTTPS URL and a
  signing secret shown once (`X-NeoViet-Signature: t=<unix>,v1=<HMAC-SHA256>`). Delivery has exponential
  backoff (1 min → 6 h), a dead letter after 12 attempts, a delivery log
  (`GET /api/v1/merchants/me/outbound-webhook/deliveries`) and replay
  (`POST /api/v1/merchants/me/outbound-webhook/deliveries/:id/replay`). There is an API, no console UI. See
  [PLATFORM.md §6](PLATFORM.md#6-merchant-webhooks).
- **Automated expiry sweeper: done.** Each outbox dispatcher run (GitHub Actions, every 10 minutes) moves up
  to 100 due `CREATED` intents to `EXPIRED` and enqueues their `payment_intent.expired` webhooks in the same
  transaction. Lazy evaluation on read still applies between runs. See
  [PLATFORM.md §4](PLATFORM.md#4-dispatcher).
- **Also added (not in the original list):** SePay receipts and transfers now feed the AML monitoring service
  through the outbox ([§5](PLATFORM.md#5-aml-link)), and card payments are authorized through the ISO 8583
  simulator ([§7](PLATFORM.md#7-card-authorization)).
- **Still open:** refund tracking (structured refund ledger entries against `OVERPAYMENT_LIABILITY`) and
  multiple receiving bank accounts per merchant.
- **By design:** a transfer made before `expiresAt` whose notification arrives after the sweep still pays the
  intent (the late-payment rule above), so a merchant may receive `payment_intent.expired` and then
  `payment_intent.paid`; `paid` is final ([PLATFORM.md §10](PLATFORM.md#10-known-limits)).
