/**
 * Structured one-line JSON logger for the NeoViet 360 AI layer.
 * Any field whose key looks sensitive is masked so secrets never reach logs.
 */

import { randomUUID } from 'crypto';

const SENSITIVE_KEY_RE = /key|secret|token|password|auth/i;
const SAFE_METRIC_KEY_RE = /^(?:total|prompt|output|input|completion|cached|estimated_context)_tokens$/i;
const MASK = '[REDACTED]';
const MAX_DEPTH = 6;

export function newRequestId(): string {
  return `req_${randomUUID()}`;
}

function sanitize(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (depth >= MAX_DEPTH || seen.has(value)) return '[Truncated]';
  seen.add(value);

  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1, seen));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY_RE.test(k) && !SAFE_METRIC_KEY_RE.test(k) ? MASK : sanitize(v, depth + 1, seen);
  }
  return out;
}

export function logAiEvent(event: string, fields: Record<string, unknown> = {}): void {
  if (process.env.AI_LOG_SILENT === '1') return;
  const safeFields = sanitize(fields ?? {}, 0, new WeakSet()) as Record<string, unknown>;
  // Reserved keys last so callers cannot spoof them.
  const line = JSON.stringify({ ...safeFields, ts: new Date().toISOString(), event });
  process.stdout.write(`${line}\n`);
}
