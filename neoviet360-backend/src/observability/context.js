"use strict";

// Request-scoped trace context (W3C Trace Context) carried through async work with
// AsyncLocalStorage, so loggers and outbound HTTP clients can read it without plumbing.

const { AsyncLocalStorage } = require("node:async_hooks");
const crypto = require("node:crypto");

const storage = new AsyncLocalStorage();

const HEX_32 = /^[0-9a-f]{32}$/;
const HEX_16 = /^[0-9a-f]{16}$/;
const HEX_2 = /^[0-9a-f]{2}$/;
const ZERO_TRACE = "0".repeat(32);
const ZERO_SPAN = "0".repeat(16);
// Incoming X-Request-Id is client-controlled and ends up in every log line, span and outbound
// header, so it must not be able to carry a card number, phone number or token. Accept only a
// canonical UUID or a short opaque id with no long digit run (dashes ignored when counting).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const LONG_DIGIT_RUN_RE = /[0-9]{9,}/;

function randomHex(bytes) {
  let hex;
  do {
    hex = crypto.randomBytes(bytes).toString("hex");
  } while (/^0+$/.test(hex));
  return hex;
}

const newTraceId = () => randomHex(16);
const newSpanId = () => randomHex(8);

/**
 * Parse a W3C traceparent header. Returns { version, traceId, parentSpanId, flags } or null.
 * Rules (https://www.w3.org/TR/trace-context/#traceparent-header):
 *  - lowercase hex only; version "ff" is invalid; all-zero trace/span ids are invalid;
 *  - version 00 must be exactly 55 chars; higher versions may append "-..." fields.
 */
function parseTraceparent(header) {
  if (typeof header !== "string") return null;
  const value = header.trim();
  if (value.length < 55 || value.length > 512) return null;
  const parts = value.split("-");
  if (parts.length < 4) return null;
  const [version, traceId, spanId, flags] = parts;
  if (!HEX_2.test(version) || version === "ff") return null;
  if (version === "00" && (parts.length !== 4 || value.length !== 55)) return null;
  if (version !== "00" && value.length > 55 && value[55] !== "-") return null;
  if (!HEX_32.test(traceId) || traceId === ZERO_TRACE) return null;
  if (!HEX_16.test(spanId) || spanId === ZERO_SPAN) return null;
  if (!HEX_2.test(flags)) return null;
  return { version, traceId, parentSpanId: spanId, flags };
}

function formatTraceparent(traceId, spanId, flags = "01") {
  return `00-${traceId}-${spanId}-${flags}`;
}

function isValidRequestId(value) {
  if (typeof value !== "string") return false;
  if (UUID_RE.test(value)) return true;
  return REQUEST_ID_RE.test(value) && !LONG_DIGIT_RUN_RE.test(value.replace(/-/g, ""));
}

/** Build the context for an incoming request from its headers. */
function createRequestContext(headers = {}) {
  const incoming = parseTraceparent(headers.traceparent);
  const rawRequestId = headers["x-request-id"];
  const requestId = isValidRequestId(rawRequestId) ? rawRequestId : crypto.randomUUID();
  return {
    requestId,
    traceId: incoming ? incoming.traceId : newTraceId(),
    spanId: newSpanId(),
    parentSpanId: incoming ? incoming.parentSpanId : undefined,
    flags: incoming ? incoming.flags : "01",
    remoteParent: Boolean(incoming)
  };
}

const getContext = () => storage.getStore();
const runWithContext = (ctx, fn) => storage.run(ctx, fn);

function currentTraceparent() {
  const ctx = getContext();
  return ctx ? formatTraceparent(ctx.traceId, ctx.spanId, ctx.flags) : undefined;
}

/**
 * Headers to attach to outbound HTTP calls (AML, merchant webhooks, ISO 8583 simulator...)
 * so the downstream service joins the same trace. Returns {} outside a request.
 */
function outgoingHeaders(extra = {}) {
  const ctx = getContext();
  if (!ctx) return { ...extra };
  return {
    ...extra,
    traceparent: formatTraceparent(ctx.traceId, ctx.spanId, ctx.flags),
    "x-request-id": ctx.requestId
  };
}

const isSampled = (ctx) => Boolean(ctx) && (parseInt(ctx.flags, 16) & 1) === 1;

module.exports = {
  parseTraceparent,
  formatTraceparent,
  createRequestContext,
  getContext,
  runWithContext,
  currentTraceparent,
  outgoingHeaders,
  isValidRequestId,
  isSampled,
  newTraceId,
  newSpanId
};
