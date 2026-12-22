"use strict";

// Express middleware: trace context + request id, access log, RED metrics and optional OTLP span.

const { createRequestContext, runWithContext, formatTraceparent, isSampled } = require("./context");
const { logger: defaultLogger } = require("./logger");
const { registry: defaultRegistry } = require("./metrics");
const { createExporter, getWaitUntil } = require("./otlp");

/**
 * Route template like "/api/v1/payment-intents/:id"; "unmatched" when no route handled it.
 * Telemetry (access log, metrics, spans) only ever records this template, never the raw
 * request path: path segments are client-controlled and can carry account ids, card numbers,
 * phone numbers or tokens, including on 404s.
 */
function routeTemplate(req) {
  if (!req.route || req.route.path === undefined) return "unmatched";
  const routePath = req.route.path instanceof RegExp ? "(regex)" : String(req.route.path);
  // Express restores req.baseUrl to "" when a sub-router passes an error (or falls through) to the app, so
  // the mount path is the one recorded when the route matched (trackMatchedRoute).
  const base = req.matchedBaseUrl ?? req.baseUrl ?? "";
  const joined = `${base}${routePath === "/" && base ? "" : routePath}`;
  return joined || "/";
}

/** Remember the mount path at the moment Express assigns `req.route` (it does so on every route match). */
function trackMatchedRoute(req) {
  let route;
  Object.defineProperty(req, "route", {
    configurable: true,
    enumerable: true,
    get: () => route,
    set(value) {
      route = value;
      req.matchedBaseUrl = req.baseUrl || "";
    }
  });
}

function resolveFlushMode() {
  const mode = String(process.env.OTEL_FLUSH_MODE || "auto").toLowerCase();
  return ["auto", "block", "background"].includes(mode) ? mode : "auto";
}

/**
 * options:
 *  - logger, registry: injectable for tests
 *  - exporter: OTLP exporter (default: createExporter() from env; null disables)
 *  - flushMode: "auto" (Vercel waitUntil if present, else background) | "block" | "background"
 */
function requestObservability(options = {}) {
  const logger = options.logger || defaultLogger;
  const registry = options.registry || defaultRegistry;
  const exporter =
    options.exporter !== undefined
      ? options.exporter
      : createExporter({ onFailure: () => registry.recordExportFailure() });
  const flushMode = options.flushMode || resolveFlushMode();

  return function observabilityMiddleware(req, res, next) {
    const ctx = createRequestContext(req.headers);
    const startMs = Date.now();
    const startHr = process.hrtime.bigint();
    req.requestId = ctx.requestId;
    req.traceContext = ctx;
    trackMatchedRoute(req);

    res.setHeader("X-Request-Id", ctx.requestId);
    res.setHeader("traceparent", formatTraceparent(ctx.traceId, ctx.spanId, ctx.flags));

    let finished = false;
    let blockedExport = null;

    function complete(statusOverride) {
      if (finished) return null;
      finished = true;
      const durationMs = Number(process.hrtime.bigint() - startHr) / 1e6;
      const status = statusOverride ?? res.statusCode;
      const route = routeTemplate(req);
      const method = req.method;

      try {
        registry.observeRequest({ method, route, status, durationMs });
      } catch {
        // metrics must never affect the response
      }

      const fields = {
        type: "access",
        method,
        route,
        status,
        duration_ms: Math.round(durationMs * 1000) / 1000,
        ...(res.getHeader("content-length") ? { response_bytes: Number(res.getHeader("content-length")) } : {}),
        ...(ctx.remoteParent ? { parent_span_id: ctx.parentSpanId } : {})
      };
      const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
      runWithContext(ctx, () => logger.log(level, `${method} ${route} ${status}`, fields));

      if (!exporter || !isSampled(ctx)) return null;
      try {
        return exporter.export({
          traceId: ctx.traceId,
          spanId: ctx.spanId,
          parentSpanId: ctx.parentSpanId,
          name: `${method} ${route}`,
          startMs,
          endMs: startMs + durationMs,
          error: status >= 500,
          attributes: {
            "http.request.method": method,
            "http.route": route,
            "http.response.status_code": status,
            "request.id": ctx.requestId
          }
        });
      } catch {
        return null;
      }
    }

    function scheduleBackground(promise) {
      if (!promise) return;
      const waitUntil = flushMode === "auto" ? getWaitUntil() : null;
      if (waitUntil) {
        try {
          waitUntil(promise);
        } catch {
          // ignore
        }
      }
      // otherwise: fire-and-forget; export() never rejects and is bounded by its timeout
    }

    if (exporter && flushMode === "block") {
      // Hold the final write until the span is exported (bounded by exporter.timeoutMs), for
      // serverless runtimes without waitUntil. Adds at most timeoutMs to response latency.
      const originalEnd = res.end;
      res.end = function patchedEnd(...args) {
        res.end = originalEnd;
        blockedExport = complete();
        if (!blockedExport) return originalEnd.apply(this, args);
        blockedExport.then(
          () => originalEnd.apply(this, args),
          () => originalEnd.apply(this, args)
        );
        return this;
      };
    }

    res.on("finish", () => scheduleBackground(complete()));
    res.on("close", () => {
      // client aborted before the response finished
      if (!finished && !res.writableFinished) scheduleBackground(complete(499));
    });

    runWithContext(ctx, next);
  };
}

module.exports = { requestObservability, routeTemplate };
