"use strict";

// Minimal OTLP/HTTP JSON span exporter (one SERVER span per request).
// Deliberately not the @opentelemetry SDK: this keeps the single Vercel function small and its
// cold start fast, and lets us flush per request (serverless instances freeze after the response).
// Enabled only when OTEL_EXPORTER_OTLP_ENDPOINT is set. Export failures are swallowed.

const SCOPE = { name: "neoviet360-observability", version: "1.0.0" };
const DEFAULT_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 10_000;
const SPAN_KIND_SERVER = 2;
const STATUS_UNSET = 0;
const STATUS_ERROR = 2;

/** Parse OTEL_EXPORTER_OTLP_HEADERS ("k1=v1,k2=v2", values URL-encoded per the OTel spec). */
function parseHeaders(raw) {
  const headers = {};
  if (!raw) return headers;
  for (const pair of String(raw).split(",")) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    let value = pair.slice(idx + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep raw value
    }
    if (key && /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) headers[key] = value;
  }
  return headers;
}

function tracesUrl(endpoint) {
  const base = String(endpoint).trim().replace(/\/+$/, "");
  return base.endsWith("/v1/traces") ? base : `${base}/v1/traces`;
}

function attr(key, value) {
  if (value === undefined || value === null) return null;
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { key, value: { intValue: String(value) } }
      : { key, value: { doubleValue: value } };
  }
  if (typeof value === "boolean") return { key, value: { boolValue: value } };
  return { key, value: { stringValue: String(value) } };
}

const msToNanos = (ms) => (BigInt(Math.round(ms * 1000)) * 1000n).toString();

/**
 * Build an OTLP JSON ExportTraceServiceRequest for one span.
 * span: { traceId, spanId, parentSpanId?, name, startMs, endMs, attributes: {}, error?: bool }
 */
function buildPayload(span, serviceName) {
  const otlpSpan = {
    traceId: span.traceId,
    spanId: span.spanId,
    name: span.name,
    kind: SPAN_KIND_SERVER,
    startTimeUnixNano: msToNanos(span.startMs),
    endTimeUnixNano: msToNanos(span.endMs),
    attributes: Object.entries(span.attributes || {})
      .map(([k, v]) => attr(k, v))
      .filter(Boolean),
    status: { code: span.error ? STATUS_ERROR : STATUS_UNSET }
  };
  if (span.parentSpanId) otlpSpan.parentSpanId = span.parentSpanId;
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            attr("service.name", serviceName),
            attr("deployment.environment", process.env.VERCEL_ENV || process.env.NODE_ENV || "development"),
            attr("telemetry.sdk.name", "neoviet360-otlp-lite"),
            attr("telemetry.sdk.language", "nodejs")
          ].filter(Boolean)
        },
        scopeSpans: [{ scope: SCOPE, spans: [otlpSpan] }]
      }
    ]
  };
}

/**
 * Create an exporter from env (or explicit options). Returns null when no endpoint is configured.
 * exporter.export(span) -> Promise<boolean> that always resolves (never rejects) within timeoutMs.
 */
function createExporter(options = {}) {
  const endpoint = options.endpoint ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint || !String(endpoint).trim()) return null;
  const url = tracesUrl(endpoint);
  const headers = {
    ...parseHeaders(options.headers ?? process.env.OTEL_EXPORTER_OTLP_HEADERS),
    "Content-Type": "application/json"
  };
  const requested = Number(options.timeoutMs ?? process.env.OTEL_EXPORTER_OTLP_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(requested) && requested > 0 ? Math.min(requested, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const serviceName = options.serviceName ?? process.env.OTEL_SERVICE_NAME ?? "neoviet360-backend";
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const onFailure = typeof options.onFailure === "function" ? options.onFailure : () => {};
  const pending = new Set();

  function exportSpan(span) {
    let timer;
    const controller = new AbortController();
    const attempt = (async () => {
      const body = JSON.stringify(buildPayload(span, serviceName));
      const res = await fetchImpl(url, { method: "POST", headers, body, signal: controller.signal });
      if (!res || !res.ok) throw new Error(`OTLP export HTTP ${res ? res.status : "no response"}`);
      // A 200 may still reject the span (ExportTraceServiceResponse.partialSuccess.rejectedSpans, int64 as string).
      const answer = typeof res.json === "function" ? await res.json().catch(() => null) : null;
      if (Number(answer?.partialSuccess?.rejectedSpans) > 0) throw new Error("OTLP collector rejected the span");
      return true;
    })();
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(false);
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    });
    const result = Promise.race([attempt.catch(() => false), timeout])
      .then((ok) => {
        if (!ok) onFailure();
        return ok;
      })
      .catch(() => false)
      .finally(() => {
        clearTimeout(timer);
        pending.delete(result);
      });
    pending.add(result);
    return result;
  }

  return {
    url,
    timeoutMs,
    export: (span) => {
      try {
        return exportSpan(span);
      } catch {
        onFailure();
        return Promise.resolve(false);
      }
    },
    /** Wait for in-flight exports (graceful shutdown / tests). */
    flush: () => Promise.all([...pending]).then(() => undefined)
  };
}

/**
 * Vercel's Node runtime exposes waitUntil through this well-known global (the same hook
 * @vercel/functions uses). It keeps the instance alive after the response until the promise settles.
 */
function getWaitUntil() {
  try {
    const ctx = globalThis[Symbol.for("@vercel/request-context")];
    const fn = ctx && typeof ctx.get === "function" ? ctx.get()?.waitUntil : undefined;
    return typeof fn === "function" ? fn : null;
  } catch {
    return null;
  }
}

module.exports = { createExporter, buildPayload, parseHeaders, tracesUrl, getWaitUntil };
