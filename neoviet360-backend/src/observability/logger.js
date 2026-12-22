"use strict";

// Structured JSON logger: one line per event, request/trace correlation from AsyncLocalStorage,
// secrets and PII redacted. Zero dependencies (Vercel captures stdout/stderr as log lines).

const { getContext } = require("./context");
const { redactValue, redactString } = require("./redact");

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const RESERVED = new Set(["ts", "level", "msg", "service", "request_id", "trace_id", "span_id"]);

let sink = null; // test hook: (line: string, level: string) => void

function thresholdLevel() {
  const configured = String(process.env.LOG_LEVEL || "").toLowerCase();
  if (LEVELS[configured] !== undefined) return LEVELS[configured];
  // Keep `npm test` output readable unless a test opts in with LOG_LEVEL.
  return process.env.NODE_ENV === "test" ? LEVELS.silent : LEVELS.info;
}

function defaultWrite(line, level) {
  const stream = level === "error" || level === "warn" ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

/** Build the event object (exported for tests). */
function buildEvent(level, msg, fields) {
  const ctx = getContext();
  const event = {
    ts: new Date().toISOString(),
    level,
    msg: redactString(msg == null ? "" : msg),
    service: process.env.OTEL_SERVICE_NAME || "neoviet360-backend",
    request_id: ctx ? ctx.requestId : undefined,
    trace_id: ctx ? ctx.traceId : undefined,
    span_id: ctx ? ctx.spanId : undefined
  };
  if (fields !== undefined && fields !== null) {
    const safe = redactValue(fields instanceof Error ? { err: fields } : fields);
    if (safe && typeof safe === "object" && !Array.isArray(safe)) {
      for (const [k, v] of Object.entries(safe)) {
        if (!RESERVED.has(k)) event[k] = v;
      }
    } else {
      event.value = safe;
    }
  }
  return event;
}

function log(level, msg, fields) {
  try {
    if ((LEVELS[level] ?? LEVELS.info) < thresholdLevel() && !sink) return;
    const line = JSON.stringify(buildEvent(level, msg, fields));
    if (sink) sink(line, level);
    else defaultWrite(line, level);
  } catch {
    // Logging must never break a request.
  }
}

const logger = {
  debug: (msg, fields) => log("debug", msg, fields),
  info: (msg, fields) => log("info", msg, fields),
  warn: (msg, fields) => log("warn", msg, fields),
  error: (msg, fields) => log("error", msg, fields),
  log
};

/** Route log lines to `fn(line, level)` instead of stdout/stderr (tests). Pass null to reset. */
function setLogSink(fn) {
  sink = typeof fn === "function" ? fn : null;
}

module.exports = { logger, setLogSink, buildEvent, LEVELS };
