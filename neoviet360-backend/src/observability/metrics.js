"use strict";

// In-process RED metrics (Rate, Errors, Duration) rendered in Prometheus text format 0.0.4.
// On serverless every warm instance keeps its own counters; see docs/OBSERVABILITY.md.

const crypto = require("node:crypto");

const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const KNOWN_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]);
const MAX_SERIES = 2000; // hard cap against label-cardinality blowups

function escapeLabel(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function labelString(labels) {
  const keys = Object.keys(labels);
  if (!keys.length) return "";
  return `{${keys.map((k) => `${k}="${escapeLabel(labels[k])}"`).join(",")}}`;
}

function normalizeMethod(method) {
  const m = String(method || "").toUpperCase();
  return KNOWN_METHODS.has(m) ? m : "OTHER";
}

function statusClass(status) {
  const n = Number(status);
  return n >= 100 && n < 600 ? `${Math.floor(n / 100)}xx` : "unknown";
}

function createRegistry() {
  const requests = new Map(); // key -> { labels, value }
  const errors = new Map();
  const durations = new Map(); // key -> { labels, buckets[], sum, count }
  const exportFailures = { value: 0 };
  const startedAt = Date.now();
  let droppedSeries = 0;

  function bump(map, labels, init, update) {
    const key = JSON.stringify(labels);
    let entry = map.get(key);
    if (!entry) {
      if (map.size >= MAX_SERIES) {
        droppedSeries += 1;
        return;
      }
      entry = init(labels);
      map.set(key, entry);
    }
    update(entry);
  }

  function observeRequest({ method, route, status, durationMs }) {
    const m = normalizeMethod(method);
    const r = route || "unmatched";
    const seconds = Math.max(0, Number(durationMs) || 0) / 1000;
    bump(requests, { method: m, route: r, status_class: statusClass(status) }, (labels) => ({ labels, value: 0 }), (e) => {
      e.value += 1;
    });
    if (Number(status) >= 500) {
      bump(errors, { method: m, route: r }, (labels) => ({ labels, value: 0 }), (e) => {
        e.value += 1;
      });
    }
    bump(
      durations,
      { method: m, route: r },
      (labels) => ({ labels, buckets: DURATION_BUCKETS.map(() => 0), sum: 0, count: 0 }),
      (e) => {
        DURATION_BUCKETS.forEach((le, i) => {
          if (seconds <= le) e.buckets[i] += 1;
        });
        e.sum += seconds;
        e.count += 1;
      }
    );
  }

  function recordExportFailure() {
    exportFailures.value += 1;
  }

  function render() {
    const lines = [];
    lines.push("# HELP http_server_requests_total Total HTTP requests by method, route template and status class.");
    lines.push("# TYPE http_server_requests_total counter");
    for (const { labels, value } of requests.values()) lines.push(`http_server_requests_total${labelString(labels)} ${value}`);

    lines.push("# HELP http_server_errors_total HTTP requests that completed with a 5xx status.");
    lines.push("# TYPE http_server_errors_total counter");
    for (const { labels, value } of errors.values()) lines.push(`http_server_errors_total${labelString(labels)} ${value}`);

    lines.push("# HELP http_server_request_duration_seconds HTTP request duration in seconds.");
    lines.push("# TYPE http_server_request_duration_seconds histogram");
    for (const e of durations.values()) {
      DURATION_BUCKETS.forEach((le, i) => {
        lines.push(`http_server_request_duration_seconds_bucket${labelString({ ...e.labels, le: String(le) })} ${e.buckets[i]}`);
      });
      lines.push(`http_server_request_duration_seconds_bucket${labelString({ ...e.labels, le: "+Inf" })} ${e.count}`);
      lines.push(`http_server_request_duration_seconds_sum${labelString(e.labels)} ${Number(e.sum.toFixed(6))}`);
      lines.push(`http_server_request_duration_seconds_count${labelString(e.labels)} ${e.count}`);
    }

    lines.push("# HELP otel_span_export_failures_total OTLP span exports that failed or timed out.");
    lines.push("# TYPE otel_span_export_failures_total counter");
    lines.push(`otel_span_export_failures_total ${exportFailures.value}`);

    lines.push("# HELP observability_dropped_series_total Metric series dropped by the cardinality cap.");
    lines.push("# TYPE observability_dropped_series_total counter");
    lines.push(`observability_dropped_series_total ${droppedSeries}`);

    lines.push("# HELP process_uptime_seconds Seconds since this (serverless) instance started.");
    lines.push("# TYPE process_uptime_seconds gauge");
    lines.push(`process_uptime_seconds ${((Date.now() - startedAt) / 1000).toFixed(3)}`);

    lines.push("# HELP nodejs_heap_used_bytes V8 heap used by this instance.");
    lines.push("# TYPE nodejs_heap_used_bytes gauge");
    lines.push(`nodejs_heap_used_bytes ${process.memoryUsage().heapUsed}`);

    return `${lines.join("\n")}\n`;
  }

  function reset() {
    requests.clear();
    errors.clear();
    durations.clear();
    exportFailures.value = 0;
    droppedSeries = 0;
  }

  return { observeRequest, recordExportFailure, render, reset };
}

const registry = createRegistry();

function sha256(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest();
}

/** Constant-time token comparison (hashing first equalises lengths). */
function tokensMatch(provided, expected) {
  return crypto.timingSafeEqual(sha256(provided), sha256(expected));
}

/**
 * GET /api/metrics handler. Fails closed: 503 when METRICS_TOKEN is not configured,
 * 401 when the bearer token is missing or wrong.
 */
function metricsHandler(reg = registry) {
  return (req, res) => {
    res.set("Cache-Control", "no-store");
    const expected = String(process.env.METRICS_TOKEN || "").trim();
    if (!expected) {
      return res.status(503).json({ ok: false, message: "Metrics endpoint is not configured" });
    }
    const header = String(req.headers.authorization || "");
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match || !tokensMatch(match[1].trim(), expected)) {
      res.set("WWW-Authenticate", 'Bearer realm="metrics"');
      return res.status(401).json({ ok: false, message: "Unauthorized" });
    }
    // res.end (not res.send) keeps the exact Prometheus content type Express would rewrite.
    res.status(200);
    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    return res.end(reg.render());
  };
}

module.exports = {
  registry,
  createRegistry,
  metricsHandler,
  tokensMatch,
  statusClass,
  normalizeMethod,
  DURATION_BUCKETS
};
