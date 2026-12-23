/**
 * Central AI runtime configuration for NeoViet 360 (Vercel Serverless + Gemini Free Tier).
 * Reads GEMINI_API_KEY from environment variables only (never logs or exposes secrets).
 */

// Tried in this order. Free quotas and overloads differ per model, so more models means fewer missing answers.
export const DEFAULT_GEMINI_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-flash-latest",
  "gemini-3.6-flash",
] as const;

export const AI_BUDGETS = {
  nl2sqlTotalMs: 25_000,
  perCallTimeoutMs: 9_000,
  sqlStatementTimeoutMs: 3_000,
  maxSqlRows: 200,
  maxRepairAttempts: 1,
} as const;

export function getGeminiApiKey(): string {
  return String(process.env.GEMINI_API_KEY || "").trim();
}

export function isAiConfigured(): boolean {
  return getGeminiApiKey().length > 0;
}

export function getGeminiModelChain(preferred?: string): string[] {
  const first = (preferred || process.env.GEMINI_MODEL || "").trim();
  const chain: string[] = [];
  for (const name of [first, ...DEFAULT_GEMINI_MODELS]) {
    if (name && !chain.includes(name)) {
      chain.push(name);
    }
  }
  return chain;
}

export function isRetryableModelError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err || "");
  return /429|RESOURCE_EXHAUSTED|404|NOT_FOUND|500|502|503|504|DEADLINE_EXCEEDED|UNAVAILABLE|timed out|abort/i.test(
    msg
  );
}
