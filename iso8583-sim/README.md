# iso8583-sim — NeoViet360 card-network simulator

A small Go service (standard library only) that plays the role of a card
network + issuer for NeoViet360. It speaks ASCII ISO 8583:1987-style messages
over TCP, and offers an HTTP/JSON gateway for hosts that only expose HTTP
(Render free tier). **It is a simulator: it only knows public test card
numbers and keeps everything in memory.**

```
NeoViet360 ──HTTP JSON──▶ gateway ──build 0100/0400 bytes──▶ Unpack ──▶ issuer
                                                                         │
NeoViet360 ◀──JSON + masked hex── Unpack ◀── Pack 0110/0410 ◀────────────┘

Any ISO client ──TCP [2-byte BE length][ISO 8583 message]──▶ tcpserver ──▶ issuer
```

The HTTP path packs a real ISO 8583 message and unpacks it again before the
issuer sees it, so both paths exercise exactly the same codec.

## Layout

| Path | Purpose |
|---|---|
| `iso8583/` | Codec: MTI, binary primary/secondary bitmap, field specs, `Pack`/`Unpack`, hex + PAN-masking helpers, Luhn |
| `issuer/` | In-memory issuer: test cards, holds, reversals, idempotency, chaos (91) |
| `internal/gateway/` | HTTP gateway: `POST /authorize`, `POST /reverse`, `POST /status`, `GET /health` |
| `internal/tcpserver/` | TCP server with 2-byte big-endian length framing |
| `cmd/iso8583-sim/` | Binary wiring both listeners |

## Message format

`MTI (4 ASCII digits) | primary bitmap (8 bytes binary) | [secondary bitmap (8 bytes)] | fields (ASCII)`

Bit 1 of the primary bitmap flags the secondary bitmap; it is only emitted when a
field above 64 is present. Unknown fields, wrong lengths, wrong character
classes, truncated data and trailing bytes are all errors (never panics; covered
by `FuzzUnpack`).

| Field | Format | Meaning |
|---|---|---|
| 2 | n..19 LLVAR (12–19) | PAN |
| 3 | n6 | Processing code (`000000` purchase) |
| 4 | n12 | Amount in minor units (VND: 1 = 1 dong) |
| 7 | n10 | Transmission date/time `MMDDhhmmss`, UTC |
| 11 | n6 | STAN |
| 12 | n6 | Local time `hhmmss` (ICT) |
| 13 | n4 | Local date `MMDD` (ICT) |
| 14 | n4 | Expiry `YYMM` |
| 22 | n3 | POS entry mode (`010` manual / card-not-present) |
| 37 | an12 | RRN |
| 38 | an6 | Authorization code |
| 39 | an2 | Response code |
| 41 | ans8 | Terminal ID (space padded) |
| 42 | ans15 | Merchant ID (space padded) |
| 49 | n3 | Currency (`704` = VND, the only accepted currency) |
| 70 | n3 | Network management code (0800/0810 echo, e.g. `301`) — secondary bitmap |
| 90 | n42 | Original data elements for reversals (`0100` + original STAN + …) — secondary bitmap |

Known vector (tested): an authorization with fields 2,3,4,7,11,12,13,14,22,37,41,42,49
has primary bitmap `723C040008C08000`.

MTIs handled: `0100→0110` authorization, `0400/0401→0410/0411` reversal,
`0800→0810` network echo. Anything else is rejected (TCP connection closed,
HTTP 400).

## Test cards

All are public test numbers (Luhn-valid, never issued to real cardholders).

| PAN | Expiry | Balance (VND) | Per-txn limit | State |
|---|---|---|---|---|
| 4111111111111111 | 2912 | 50,000,000 | 20,000,000 | healthy |
| 5555555555554444 | 2812 | 1,000,000 | 5,000,000 | low balance |
| 4000000000000002 | 2912 | 10,000,000 | 10,000,000 | blocked |
| 4012888888881881 | 2401 | 10,000,000 | 10,000,000 | expired |

## Response codes (field 39)

Checks run in this order for an authorization (the order of
`Issuer.authorize` and `Issuer.decide` in `issuer/issuer.go`); the first that
applies decides the answer:

| # | Code | When |
|---|---|---|
| 1 | 30 | Required field missing (2,3,4,7,11,37,41,42,49) |
| 2 | — | Same RRN seen before with identical content (PAN, processing code, amount, STAN, expiry (field 14, present or absent), terminal, merchant, currency) → the original response is returned again (no second hold) |
| 3 | 94 | Same RRN with any of those fields different |
| 4 | 94 | The RRN was already reversed (tombstoned) before the authorization arrived |
| 5 | 91 | Chaos: issuer unavailable with probability `ISSUER_CHAOS_RATE` (seeded RNG; not stored, so a retry can succeed) |
| 6 | 91 | Record store full of active holds (see "Memory bounds"); not stored |
| 7 | 12 | Currency is not 704 |
| 8 | 13 | Amount is not a positive integer |
| 9 | 14 | PAN fails Luhn or is not a known test card |
| 10 | 05 | Card blocked (do not honour) |
| 11 | 54 | Card expired |
| 12 | 14 | Field 14 present and different from the card's expiry |
| 13 | 61 | Amount above the card's per-transaction limit |
| 14 | 51 | Amount above available balance (balance − holds) |
| 15 | 00 | Approved: funds are held, field 38 carries the auth code |

Declines from steps 7–14 are stored like approvals, so an identical resend
replays them.

Reversal (`0400`), located by RRN and then checked against the original
authorization: PAN (2), processing code (3), amount (4, exact n12 value),
terminal (41), merchant (42), currency (49) and, when present, field 90
(original MTI `0100` + original STAN) must all match. Field 2 may be left out
(see "Recovery without the PAN"); then field 11 must equal the original STAN
instead.

Reversal checks run in this order: 30 (missing field) → 91 (chaos) → 25
(unknown RRN; 91 instead if the record store is full of active holds and the
tombstone cannot be stored) → 12 (mismatch) → 00.

| Code | When |
|---|---|
| 00 | Hold released; repeated reversals also answer 00 without releasing twice; reversing a declined authorization answers 00 (nothing held) |
| 12 | An authorization with that RRN exists but the reversal does not match it (different PAN, amount, currency, processing code, terminal, merchant or original STAN). The hold is left unchanged and no tombstone is written; fix the data and resend. This stops, for example, a USD reversal from releasing a VND hold |
| 25 | No authorization with that RRN. The RRN is remembered, so a late-arriving authorization with it gets 94 and holds nothing |
| 91 | Chaos (retry) |
| 30 | Required field missing (3,4,7,11,37,41,42,49; field 2 is optional, see below) |

12 rather than 25 is used for a mismatch on purpose: 25 tells the acquirer
"the issuer never saw this RRN, nothing is held", which would be false.

The issuer does not keep PANs in its authorization records: it stores an
HMAC-SHA256 of the PAN (and of the idempotency fingerprint) under a random
per-process key, and the cached response it replays for identical resends has
field 2 removed (re-added from the resend itself).

All state is protected by one mutex; a concurrency test checks that exactly
`balance / amount` authorizations are approved under contention.

### Memory bounds

Authorization records and reversal tombstones are kept in memory with a TTL
and a cap (`ISSUER_RECORD_TTL`, default `24h`; `ISSUER_MAX_RECORDS`, default
100 000, counting records + tombstones together):

- An approved, unreversed authorization (active hold) expires `ISSUER_RECORD_TTL`
  after approval; its hold is then **released**, like a real authorization
  expiring. A reversal arriving after that answers 25.
- A declined or reversed record, or a tombstone, is forgotten
  `ISSUER_RECORD_TTL` after it settled (declined / reversed / tombstoned). After
  that an identical resend is treated as new, and a late authorization for a
  tombstoned RRN is no longer refused — callers must not resend or deliver
  authorizations older than the TTL.
- At the cap, the oldest settled entry is evicted first. **An active hold is
  never evicted before its TTL**: when every stored entry is an active hold, a
  new authorization (or a reversal that would need a new tombstone) answers 91
  and stores nothing; reversals of stored holds still work and free room.

Expiry is checked lazily on every authorization, reversal, status query and
card snapshot (two age-ordered lists, so each check only looks at the oldest
entries).

## HTTP gateway

`POST /authorize` and `POST /reverse`, JSON body (unknown keys rejected, 8 KiB max):

```json
{"pan":"4111111111111111","amount_minor":150000,"currency":"704","stan":"1",
 "rrn":"NV1","terminal_id":"NV000001","merchant_id":"NEOVIET360","expiry":"2912"}
```

`stan` is left-padded with zeros to 6 digits, `rrn` with zeros to 12, terminal and
merchant IDs right-padded with spaces. `expiry` is required for `/authorize`.
`/reverse` takes the same body (expiry optional) plus optional `original_stan`
(defaults to `stan`), and sets field 90.

Response (HTTP 200 for every ISO answer, including declines; 400 for invalid input,
413 for oversized bodies):

```json
{"mti":"0110","response_code":"00","response_text":"Approved","approved":true,
 "auth_code":"A00001","request_hex":"30313030723c04…","response_hex":"30313130…",
 "fields":{"2":"411111******1111","39":"00","38":"A00001", "…": "…"}}
```

For `/reverse`, `approved: true` means the reversal was acknowledged.

PAN handling: the PAN is masked (first 6 + last 4) in every log line and in
`fields`. `request_hex`/`response_hex` are the real wire bytes except that the
PAN's middle digits are replaced by `*` (0x2A). Invalid HTTP input is answered
400 with an error that names the field and the problem but never echoes the
value.

Messages that fail to decode (TCP) are never logged as bytes, masked or not:
the log line carries only `len`, `mti` (only when the first four bytes are
digits), `err_code` (a fixed code such as `invalid_length`, `trailing_bytes`,
`short_message`) and `field`. `iso8583.MaskPANBytes` on an undecodable message
keeps at most a 4-digit MTI and replaces everything else, bitmap included, with
`*` — a 12-digit PAN fits exactly in MTI + primary bitmap. Messages rejected for
an unsupported MTI are logged the same way (no hex).

`GET /health` → `{"status":"ok"}`.

### Shared-secret token

If `ISO_SIM_TOKEN` is set (environment only, no flag), `POST /authorize`,
`POST /reverse` and `POST /status` require `Authorization: Bearer <token>`
(scheme case-insensitive; compared in constant time over SHA-256 digests, so
neither content nor length leaks through timing). A missing or wrong token
answers 401 `{"error":"unauthorized"}` with `WWW-Authenticate: Bearer` and the
request never reaches the issuer. `GET /health` stays open for health checks.
Unset (the default) keeps every route open, as before — fine for a local demo,
not for anything reachable from the internet. Use a long random value (e.g.
`openssl rand -hex 32`) and set it as a secret, never in `render.yaml`. The TCP
listener has no authentication; keep it off (`ISO_TCP_ADDR=off`, as in
`render.yaml`) or on a private network.

**Follow-up (not done here):** the NeoViet360 Node client
(`neoviet360-backend/src/cards/issuerClient.js`) does not send this header yet.
Before setting `ISO_SIM_TOKEN` on a deployed simulator, add an
`ISO8583_SIM_TOKEN` env var to the backend and have the client send
`Authorization: Bearer $ISO8583_SIM_TOKEN` on `/authorize`, `/reverse` and
`/status`; otherwise every card call will get 401 (treated as an unknown
outcome).

### Recovery without the PAN

NeoViet360 never stores the PAN, so after a crash its recovery job cannot
repeat it. Two calls support that:

**`POST /status`** — read-only lookup by RRN + STAN (no PAN in or out):

```json
{"rrn":"NV1","stan":"1"}
```

```json
{"rrn":"000000000NV1","stan":"000001","state":"held","response_code":"00",
 "auth_code":"A00001","amount_minor":150000,"currency":"704"}
```

`rrn`/`stan` are padded exactly as for `/authorize`. `state` is one of:

| state | Meaning |
|---|---|
| `held` | Approved, hold in place: reverse it if the payment is not going ahead |
| `reversed` | Approved, then reversed: the hold is released |
| `declined` | Answered with a non-00 code (`response_code`); nothing held |
| `unknown` | No authorization for that RRN + STAN. `detail` may say `reversal_received_first` (a reversal already tombstoned the RRN; a late authorization will get 94) or `stan_mismatch` (the RRN exists under another STAN; no other data is returned) |

The query never changes state (it does not tombstone an unknown RRN) and
ignores `ISSUER_CHAOS_RATE`. Invalid input → 400; unknown keys (including
`pan`) are rejected.

**PAN-less `POST /reverse`** — send the reversal body without `pan`:

```json
{"amount_minor":150000,"currency":"704","stan":"1","rrn":"NV1",
 "terminal_id":"NV000001","merchant_id":"NEOVIET360"}
```

The 0400 then has no field 2. The issuer finds the authorization by RRN and
requires the STAN (field 11, and field 90's original STAN) to match it, plus
amount, currency, processing code, terminal and merchant. Outcomes are the same
as for a reversal with the PAN: `00` releases the hold once (repeats answer
`00` and release nothing), `12` means a mismatch and the hold is unchanged,
`25` means unknown RRN (tombstoned). Neither the 0410 nor its `fields` contain
field 2. A `pan` that is present but malformed is still rejected (400);
`/authorize` still requires `pan`.

Suggested recovery loop for a PENDING payment: `POST /status`; on `held`,
PAN-less `POST /reverse` (or keep the authorization if the payment completed);
on `unknown`, PAN-less `POST /reverse` anyway so the RRN is tombstoned before a
delayed authorization can land; on `reversed`/`declined`, close the row.

### How NeoViet360 calls it

1. Generate a unique RRN per payment attempt (and a STAN); store them with the payment.
2. `POST /authorize` with a client timeout (for example 5 s).
3. On `00`, mark the payment authorized and keep `auth_code`. On any other code, decline.
   `91` is retryable: resend the **same** body (same RRN/STAN); the issuer is idempotent.
4. **On timeout or network error, do not assume a result: send `POST /reverse`
   with the same PAN, amount, RRN and STAN, and retry the reversal until it answers
   `00` or `25`.** `00` means any hold was released; `25` means the issuer never saw
   the authorization, and the issuer then refuses a late-arriving authorization
   with that RRN (94), so no orphan hold can appear. `12` means the reversal's
   data differs from the authorization's (PAN, amount, currency, terminal,
   merchant, STAN): nothing was released — this is a bug on the caller's side,
   not a terminal state; resend the reversal with the original data.
5. Resending an identical authorization returns the original answer, so a retry
   after a lost response is safe — but after deciding to reverse, never resend the
   authorization.

## NeoViet360 side (card payments)

`POST /api/cards/:id/authorize` in the Express backend (auth required,
`Idempotency-Key` header required) pays from a user's card through this simulator.

```json
{"pan":"4111111111111111","expiry":"2912","amount_vnd":150000,"description":"Coffee"}
```

Code: `neoviet360-backend/src/cards/issuerClient.js` (HTTP client),
`neoviet360-backend/src/cards/cardAuth.service.js` (flow),
`neoviet360-backend/src/controllers/cardAuth.controller.js` (route). Table
`card_authorizations` (migrations `20261222020000_card_authorizations`,
`20261222030000_card_authorizations_recovery_lease` and
`20261222050000_card_authorizations_terminal_merchant`, raw SQL, additive and
idempotent, RLS on with no policies, revoked from `anon`/`authenticated`).

Flow:

1. Validate the `Idempotency-Key` (a UUID, or 16–64 chars of `[A-Za-z0-9_-]` with no
   run of 12+ digits; 400 otherwise, before any query — only a SHA-256 of the key is
   stored) and the body (Luhn, `YYMM`, integer VND; a `description` that, once
   NFKC-normalised and stripped of every separator — spaces, dashes, dots, slashes,
   invisible characters, any punctuation — holds a run of 12+ digits, Luhn-valid or
   not, is refused with 400 before it is hashed or stored). Check the card belongs to
   the user (404 otherwise), is not frozen (403), that the PAN's last 4 match the
   stored `last4` (422), and that the linked account is a **VND** account (422
   `ACCOUNT_CURRENCY`).
2. **Claim the `Idempotency-Key`**: one `INSERT ... ON CONFLICT ON CONSTRAINT
   card_authorizations_user_idem_key DO NOTHING RETURNING` writes the `PENDING` row
   (fresh RRN, 12 chars `[0-9A-Z]`, `UNIQUE`; STAN, 6 digits; the terminal and merchant
   ids sent to the network) **before** the balance / limit pre-checks and before the
   network call. A request that loses the claim replays the winner's stored result
   (409 while it is in flight), so it never answers 402 from a balance the winner
   already debited. The local balance / card limit pre-check then runs for the key's
   owner only: a refusal is stored on the row (`ERROR`, HTTP 402 with `code`
   `LOCAL_INSUFFICIENT_FUNDS` / `CARD_LIMIT`, no network call) and replayed.
3. `POST /authorize` with a 5 s timeout; `91` is retried once with the same RRN/STAN.
   An answer only counts when it is HTTP 200 with MTI `0110` (`0410` for reversals),
   `response_code` equal to field 39, `approved` equal to (code == `00`), and echoes
   field 37 (RRN), field 11 (STAN), field 4 (amount, n12) and field 49 (currency
   `704`) of the request; any inconsistency is an unknown outcome (reversal path). Only the gateway's
   documented input refusal (HTTP 400/413 with exactly `{"error": "..."}`) means
   "nothing held"; every other status or malformed answer is an **unknown outcome**.
4. `00` → one DB transaction that first locks the row (`FOR UPDATE`): conditional
   debit `balance >= amount AND currency = 'VND'`, card `spent` update, a
   `Transaction` row (`PAYMENT`, category `CARD_PAYMENT`, id derived from the
   authorization id), row → `APPROVED`; HTTP 201. If that commit fails, the row is
   re-read under a lock: still `PENDING` with no `Transaction` → claimed
   `PENDING → REVERSAL_PENDING` and **reversed** (402, or 500 for a DB error);
   already `APPROVED` (the COMMIT reply was lost) → answered as approved, never
   reversed; unreadable → left `PENDING` (503 `CARD_AUTH_OUTCOME_UNKNOWN`) for the
   recovery job. Every status change is conditional on the expected current status,
   so `APPROVED` is never overwritten.
5. Any other code → `DECLINED`, HTTP 402 with a user-safe message per code.
6. Unknown outcome (timeout / network error / 5xx / unexpected answer) → claim the row
   (`REVERSAL_PENDING`), `POST /reverse` (same PAN, amount, RRN, STAN, and the
   terminal / merchant ids stored on the row), retried up to
   3 times with linear backoff until `00` or `25` → `REVERSED`; `12` (does not match
   the original) stops the retries; otherwise `REVERSAL_PENDING`; HTTP 504 either way.
   A documented input refusal (nothing held) → `ERROR`, HTTP 502.
7. Same `Idempotency-Key` + same body replays the stored status and body
   (`Idempotency-Replayed: true`); different body → 422; still in flight → 409.

Deadline: one request deadline (`CARD_AUTH_DEADLINE_MS`, default 22 s, capped at
25 s; Vercel stops the function at 30 s), counted from request entry (`req.startedAt`,
stamped by the first middleware, so auth middleware time counts). The route's auth
guard looks the user up within that deadline too: one Prisma interactive transaction
(`maxWait` + `timeout`, `SET LOCAL statement_timeout`) raced against a timer, with at
most min(`CARD_AUTH_LOOKUP_MS`, default 5 s; time left minus the service's own minimum)
— no time left, a slow lookup → 503 `CARD_AUTH_DEADLINE`; a failing lookup → 503 (never
the demo fallback, and the 8 s DB health probe is not consulted). Every DB call —
idempotency lookup, card lookup, `PENDING` insert, error note, recovery queries —
runs with the time left (Prisma `timeout`/`maxWait` + `SET LOCAL statement_timeout`);
a DB timeout or too little time left before the network call → 503
`CARD_AUTH_DEADLINE`, nothing sent. Network calls must finish
`CARD_AUTH_DB_RESERVE_MS` (3 s) before it: every call gets min(`ISO8583_TIMEOUT_MS`,
time left), no reversal attempt or backoff starts when it would not fit (the row is
then left `REVERSAL_PENDING` for the recovery job), and each Prisma transaction gets
`timeout` + `maxWait` bounded by the time left (never above `PRISMA_TX_TIMEOUT_MS` /
`PRISMA_TX_MAX_WAIT_MS`).

Recovery: `recoverCardAuthorizations({ olderThanMs, limit, budgetMs })` first
**claims** up to `limit` rows in one locked statement (`FOR UPDATE SKIP LOCKED`):
`PENDING` / `REVERSAL_PENDING` rows untouched for max(`olderThanMs`, 60 s) — the
60 s floor is enforced by the service and the route, whatever the caller asks — and
`RECOVERING` rows whose lease expired, all → `RECOVERING` with this sweep's lease
token (2 min lease). Approvals only commit from `PENDING`, so a claimed row can never
be debited while recovery talks to the network. Then, per row, `POST /status
{rrn, stan}` — the answer must echo the RRN and STAN and, for held/reversed/declined,
carry the row's amount, currency `704` and a code consistent with the state, or the
row is left alone (logged for manual reconciliation) — and:
`held` + local `Transaction` → `APPROVED`; `held` without one → **PAN-less**
`POST /reverse` (same RRN/STAN/amount/currency, the terminal / merchant ids **stored
on the row** — not the current `ISO8583_TERMINAL_ID` / `ISO8583_MERCHANT_ID`, which may
have changed; rows from before migration `20261222050000` have none and fall back to
the config, logged — and the `pan` key left out entirely, never `""` or `null`):
`00`/`25` → `REVERSED`, otherwise `REVERSAL_PENDING`; `reversed` → `REVERSED`;
`declined` → `DECLINED`; `unknown` → PAN-less reversal: `25` (the network now
records the RRN, a late authorization is refused) → `ERROR`, `00` → `REVERSED`,
anything else (not sent in time, retries exhausted, `12`) → `REVERSAL_PENDING` for
the next sweep; `unknown` with `stan_mismatch` → manual. Final writes are
conditional on still holding the lease; rows the sweep did not settle get their
previous status back. Settled rows carry an HTTP status and response, so a retry
with the same `Idempotency-Key` replays them instead of 409.

Schedule: the outbox dispatcher (`runDispatch`, run every 10 min by
`.github/workflows/outbox-dispatch.yml` → `POST /api/internal/outbox/dispatch`)
runs a recovery sweep first when `ISO8583_SIM_URL` is configured (limit 10, at most
8 s / 40 % of the dispatch budget, errors isolated so outbox delivery always runs)
and reports it as `card_recovery` in its result. Manual trigger:
`POST /api/internal/cards/recover` (`Authorization: Bearer $CARD_RECOVERY_SECRET`, or
`OUTBOX_DISPATCH_SECRET`; unset or shorter than 16 chars → 503, wrong bearer → 401;
optional body `{"older_than_ms": 60000, "limit": 20}`).

The PAN is only in the request body and the call to the simulator: logs carry
`first6******last4`, the DB stores `pan_last4` only, responses never echo it, and the
idempotency hash covers the masked PAN, not the full one. A malformed JSON body gets
a fixed 400 (`Malformed JSON request body`) and nothing from the raw body or the
parser's message is logged; the error handler masks 13+ digit runs in whatever it
logs or returns. The test suite (`tests/cards/card-auth.test.js`, fake simulator +
PGlite with the real migrations) scans every DB table, every log line and every
response for the test PANs.

Environment: `ISO8583_SIM_URL` (unset → endpoint answers 503 `card network
unavailable`; must be `https` when `NODE_ENV=production`), optional
`ISO8583_TIMEOUT_MS` (5000), `ISO8583_REVERSAL_ATTEMPTS` (3),
`ISO8583_REVERSAL_BACKOFF_MS` (250), `ISO8583_AUTH_RETRIES_ON_91` (1),
`ISO8583_TERMINAL_ID` (`NV000001`), `ISO8583_MERCHANT_ID` (`NEOVIET360`),
`CARD_AUTH_DEADLINE_MS` (22000), `CARD_AUTH_DB_RESERVE_MS` (3000),
`CARD_AUTH_LOOKUP_MS` (5000, auth lookup cap),
`CARD_RECOVERY_SECRET` (recovery route).

Known gaps: rows whose network answer differs from the local row (amount, currency,
STAN), or that are debited locally while the network holds nothing, are only logged
for manual reconciliation; the recovery race tests run on PGlite (one connection), so
the claim/approval interleavings are tested in both orders but not with two real
concurrent PostgreSQL sessions.

## Running

```bash
go test ./...                       # unit + HTTP + TCP tests
go test ./iso8583 -run '^$' -fuzz=FuzzUnpack -fuzztime=20s
go run ./cmd/iso8583-sim            # HTTP :8080, TCP :8583
```

| Env / flag | Default | Meaning |
|---|---|---|
| `PORT` / `-http-addr` | `8080` / `:$PORT` | HTTP gateway |
| `ISO_TCP_ADDR` / `-tcp-addr` | `:8583` | TCP listener, `off` to disable |
| `ISSUER_CHAOS_RATE` / `-chaos-rate` | `0` | Probability of answering 91 |
| `ISSUER_SEED` / `-seed` | current time | Chaos RNG seed |
| `ISSUER_RECORD_TTL` / `-record-ttl` | `24h` | Lifetime of authorization records and tombstones (Go duration) |
| `ISSUER_MAX_RECORDS` / `-max-records` | `100000` | Cap on records + tombstones (oldest settled evicted first) |
| `ISO_SIM_TOKEN` | unset | Shared secret required as `Authorization: Bearer` on `/authorize`, `/reverse`, `/status` |

HTTP server timeouts: read-header 5 s, read 10 s, write 10 s, idle 60 s. TCP: 60 s
idle deadline per connection, 4096-byte max frame; malformed frames close the
connection without an answer.

## Deploying

`Dockerfile` builds a static binary (`CGO_ENABLED=0`) into a distroless
`nonroot` image. `render.yaml` describes a free Render web service with the TCP
listener off (Render free services expose HTTP only). Point a Render Blueprint at
`iso8583-sim/render.yaml`, or create a Docker web service manually with root
directory `iso8583-sim` and health check `/health`. The Dockerfile has not been
built locally (no Docker on the development machine).

## Limitations

- In-memory only: restarting the service forgets holds, idempotency records and
  tombstones; records also expire after `ISSUER_RECORD_TTL` (see "Memory bounds").
- No MAC/PIN blocks, no track data, no EMV (field 55), no partial reversals or captures.
- Amounts are checked as integers; the simulator does not settle or post to a ledger.
