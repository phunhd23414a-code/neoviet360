# Observability (NeoViet360 backend)

Code: `neoviet360-backend/src/observability/` · Tests: `tests/observability/*.test.js` (part of `npm test`).

The backend runs as **one Vercel serverless function** (`api/index.js` wraps the Express app), so
everything here is dependency-free, in-process and cheap on cold start:

| Piece | File | What it does |
|---|---|---|
| Trace context | `context.js` | W3C `traceparent` parse/validate/propagate, request id, `AsyncLocalStorage` context, `outgoingHeaders()` |
| Logger | `logger.js` + `redact.js` | One JSON line per event, correlated by `request_id` / `trace_id` / `span_id`, secrets/PII redacted |
| Middleware | `middleware.js` | First middleware in `app.js`: sets `X-Request-Id` + `traceparent` response headers, access log, RED metrics, optional span export |
| Metrics | `metrics.js` | Prometheus text at `GET /api/metrics` (bearer `METRICS_TOKEN`) |
| Traces | `otlp.js` | Optional OTLP/HTTP JSON exporter, one SERVER span per request |

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `METRICS_TOKEN` | unset | Bearer token for `GET /api/metrics`. **Unset → 503** (fail closed). Wrong/missing → 401. Compared in constant time (SHA-256 + `timingSafeEqual`). |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset | Base OTLP/HTTP endpoint. Spans are POSTed to `${endpoint}/v1/traces`. Unset → tracing export disabled (trace ids are still generated and propagated). |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | `key=value,key2=value2`; values are URL-decoded (OTel spec), e.g. `Authorization=Basic%20<base64>`. |
| `OTEL_EXPORTER_OTLP_TIMEOUT_MS` | `1000` | Per-export timeout (capped at 10 000). The request is aborted when it elapses. |
| `OTEL_SERVICE_NAME` | `neoviet360-backend` | `service.name` resource attribute and the `service` field in logs. |
| `OTEL_FLUSH_MODE` | `auto` | `auto`: hand the export promise to Vercel `waitUntil` when the runtime exposes it, else background. `background`: fire and forget. `block`: delay the final response write until the export finishes (≤ timeout) — only for runtimes without `waitUntil`. |
| `LOG_LEVEL` | `info` (`silent` when `NODE_ENV=test`) | `debug` / `info` / `warn` / `error` / `silent`. |

No secret is required for the app to work; all of these are optional.

## Logs

Every line is a single JSON object on stdout (`warn`/`error` on stderr):

```json
{"ts":"2026-12-22T06:14:55.643Z","level":"warn","msg":"GET unmatched 404","service":"neoviet360-backend",
 "request_id":"5f0c2a8e-3b1d-4c6e-9a7f-2d4b8e1c0f93","trace_id":"d957063dec0bfd992999d1ac68002822","span_id":"79ea5626b568080a",
 "type":"access","method":"GET","route":"unmatched","status":404,"duration_ms":4.062,"response_bytes":76}
```

* Envelope: `ts`, `level`, `msg`, `service`, `request_id`, `trace_id`, `span_id` (cannot be overwritten by fields).
* Access line (`type: "access"`), one per request on `finish` (or `close` with status `499` if the client aborts):
  `method`, `route` (Express route **template**, e.g. `/api/v1/payment-intents/:id`, or `unmatched`),
  `status`, `duration_ms`, `response_bytes`, `parent_span_id` when the caller sent a traceparent.
  Level: `info` for <400, `warn` for 4xx, `error` for 5xx.
  The raw request path is **never** logged, exported or used as a metric label: path segments are
  client-controlled (account ids, card numbers, phone numbers, tokens, including on 404s), so telemetry only
  carries the route template. Spans carry `http.route`, not `url.path`.
* Error line (`type: "error"`, from `middleware/errorHandler.js`): `error_name`, `error_code`, `error_type`
  (each only if identifier-like and unchanged by strict redaction), `status`, `route`, `method`.
  `error_message` is logged **only for 5xx**, after `redactStrict()` (300 chars max). 4xx messages describe the
  client's own input (validation errors interpolate body/query values) and are never logged; the response
  still carries them, passed through `redactStrict()`. Malformed JSON bodies return
  `400 {"message":"Malformed JSON request body"}`, undecodable path parameters (Express `URIError`)
  `400 {"message":"Malformed URL parameter"}`; other body-parser errors return a fixed message per type.
* Blocked CORS origin (`type: "cors"`): the Origin value is **never** logged, only `reason: "origin_not_allowed"`,
  `origin_length` and `origin_fingerprint` (first 12 hex of an HMAC-SHA256 with a per-process random key, so
  repeats can be correlated within an instance but the value cannot be recovered by hashing a dictionary).
* Application code: `const { logger } = require("./observability"); logger.info("msg", { ...fields })`.
  Inside a request the correlation ids are added automatically.

### Redaction rules (`redact.js`)

Applied to the message and every field, at any depth (max depth 6, strings truncated at 4 KB, arrays at 50 items, cycles → `[Circular]`):

| Rule | Result |
|---|---|
| Keys containing `authorization`, `cookie`, `password`/`passwd`/`passphrase`, `secret`, `token`, `apikey`/`api_key`/`x-api-key`, `privatekey`, `accesskey`, `signature`, `credential`, `cardnumber`, `accountnumber`, `phone`, `fullname`, `address`, `dateofbirth`, `birthdate`; or exactly `pin`, `cvv`, `cvc`, `cvv2`, `pan`, `jwt`, `session`, `sessionid`, `key`, `otp`, `otpcode`, `dob` (case/punctuation-insensitive) | value → `[REDACTED]` |
| `Bearer …` / `Basic …` in text | `Bearer [REDACTED]` |
| JWT-looking strings (`eyJ….….…`) | `[REDACTED]` |
| `token=…`, `password: …`, `api_key=…`, `secret=…`, `signature=…`, `authorization=…` in text | value → `[REDACTED]` |
| 13–19 digit runs (spaces/dashes allowed) not glued to letters | first 6 + `*` + last 4, e.g. `411111******1111` |
| Emails | first character + `***@domain`, e.g. `a***@example.com` |
| `Error` objects | `name`, redacted `message`, `code` (stack only outside production) |

Card masking is intentionally aggressive (no Luhn check): a 13-digit millisecond timestamp written *as a string*
inside a message will also be masked. Numbers stored as JSON numbers are never touched.
UUIDs and hex trace ids are not masked.

`redactUntrusted()` adds: runs of 32+ token characters mixing letters and digits become `[REDACTED]`, and the
result is length-limited.

Error messages (logged 5xx messages, all error-handler responses) go through `redactStrict()`, which on top of
the secret rules replaces with `[REDACTED]`: any run of 6+ digits (single space/dot/dash/slash separators and a
leading `+` allowed; covers VN phones `0xx…`/`+84…`/`84…`, 10-digit account numbers, PANs), `acc-…` account ids,
Prisma `cuid()` ids, UUIDs, and long letter+digit tokens. It is lossy on purpose: a 6+ digit amount written
without separators is masked too.

`HttpError` `details` returned to clients go through `redactDetails()`: the structure is kept (objects, arrays,
numbers, booleans), every string is passed through `redactStrict()`, values under sensitive keys become
`[REDACTED]`, functions are dropped and cycles become `[Circular]`. The only exception is an `id` field holding a
server-generated, type-prefixed id (`cauth_<uuid>`), which the client needs to follow up.

## Trace context

* Incoming `traceparent` is validated per W3C Trace Context (lowercase hex, version ≠ `ff`, non-zero ids,
  version `00` exactly 55 chars). Valid → same `trace_id`, caller's span becomes `parent_span_id`, flags kept.
  Absent/invalid → new random trace id, flags `01` (sampled).
* Each request gets a new server `span_id`. Response header: `traceparent: 00-<trace_id>-<server span_id>-<flags>`.
* `X-Request-Id`: the client value is **ignored**. No syntax filter can tell an opaque id from an account id,
  token or phone number, so every request gets an internal UUID v4, which is returned in the response header,
  logged, exported and forwarded by `outgoingHeaders()`. Clients correlate via the response header.
* CORS allows `traceparent` and `X-Request-Id` request headers and exposes both response headers to the browser.

### Outbound propagation

```js
const { outgoingHeaders } = require("../observability");
await fetch(amlUrl, { method: "POST", headers: outgoingHeaders({ "Content-Type": "application/json" }), body });
```

Returns `{ ...extra, traceparent, "x-request-id" }` inside a request (works across `await`s via
`AsyncLocalStorage`) and just `{ ...extra }` outside one. Used by the AML ingest (`outbox/aml.js`), merchant
webhooks (`outbox/webhooks.js`, through `httpsPost`) and the ISO 8583 simulator client (`cards/issuerClient.js`).
The outbox dispatcher runs inside the internal dispatch request, so its deliveries join that request's trace; a
call made outside any request simply sends no trace headers. The outbound `traceparent` uses the server span as parent (no separate client span yet).

## Metrics (`GET /api/metrics`)

```bash
curl -H "Authorization: Bearer $METRICS_TOKEN" https://<host>/api/metrics
```

Content type `text/plain; version=0.0.4; charset=utf-8`, `Cache-Control: no-store`.

| Metric | Type | Labels |
|---|---|---|
| `http_server_requests_total` | counter | `method`, `route`, `status_class` (`2xx`…`5xx`) |
| `http_server_errors_total` | counter | `method`, `route` (5xx responses) |
| `http_server_request_duration_seconds` | histogram | `method`, `route`; buckets 5 ms, 10, 25, 50, 100, 250, 500 ms, 1, 2.5, 5, 10 s |
| `otel_span_export_failures_total` | counter | — |
| `observability_dropped_series_total` | counter | — (series beyond the 2 000-per-metric cardinality cap) |
| `process_uptime_seconds` | gauge | — (age of this instance) |
| `nodejs_heap_used_bytes` | gauge | — |

Cardinality is bounded: routes are templates (`unmatched` for 404s), unknown methods become `OTHER`.

## Grafana Cloud (free tier)

1. **Traces (Tempo):** Grafana Cloud → *Connections → OpenTelemetry (OTLP)* gives an endpoint like
   `https://otlp-gateway-prod-<region>.grafana.net/otlp`, an instance id and a token. Set on Vercel:
   ```
   OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp-gateway-prod-<region>.grafana.net/otlp
   OTEL_EXPORTER_OTLP_HEADERS=Authorization=Basic%20<base64(instanceId:token)>
   OTEL_SERVICE_NAME=neoviet360-backend
   ```
   Spans arrive in Tempo; enable *span metrics / service graph* in Tempo to get fleet-wide RED metrics that do not
   depend on a single serverless instance.
2. **Logs (Loki):** add a Vercel log drain (or the Grafana Cloud Vercel integration) and parse lines with `| json`;
   query by `request_id` or `trace_id`, and jump from a Tempo trace to its logs with the `trace_id` field.
3. **Metrics (Prometheus):** Grafana Cloud *Metrics Endpoint* integration can scrape `https://<host>/api/metrics`
   with bearer auth = `METRICS_TOKEN`. Read the serverless caveat below first.

## Serverless caveats

* **Per-instance counters.** Each warm Vercel instance has its own in-memory registry; counters reset on cold start
  and a scrape hits whichever instance serves it. Treat `/api/metrics` as a per-instance health/debug view
  (use `rate()`/`increase()` and expect resets). For accurate aggregate RED numbers use Tempo span metrics or
  log-derived metrics from the access log.
* **Span flushing.** Vercel may freeze an instance once the response is sent. In `auto` mode the export promise is
  passed to the runtime's `waitUntil` (looked up through `globalThis[Symbol.for("@vercel/request-context")]`, the
  hook `@vercel/functions` uses) so the function stays alive until the export settles, without delaying the response.
  If that hook is missing, export is best-effort; set `OTEL_FLUSH_MODE=block` to trade ≤ `OTEL_EXPORTER_OTLP_TIMEOUT_MS`
  of latency for guaranteed delivery attempts.
* **Failures never affect responses.** Export errors/timeouts are swallowed and counted in
  `otel_span_export_failures_total`; logging and metrics errors are caught.
* **Sampling.** Spans are exported only when the trace flags have the sampled bit (`-01`); an upstream `-00`
  is respected.

## Why not the OpenTelemetry SDK?

`@opentelemetry/sdk-node` + auto-instrumentations add many megabytes and noticeable cold-start time to the single
serverless function, and the batch span processor's background flush is exactly what serverless freezing breaks.
The app needs one server span per request, W3C propagation and OTLP/HTTP JSON — about 150 lines with no
dependencies. The payload follows the OTLP/JSON `ExportTraceServiceRequest` schema, so switching to the official SDK
later only means replacing `otlp.js` and the span creation in `middleware.js`; the `traceparent` headers and log
fields stay the same.
