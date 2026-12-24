/**
 * Stateful Guarded Text-to-SQL Agent powered by LangGraph.js (`StateGraph`) + Vercel AI SDK (`generateText` + Zod `Output.object`).
 *
 * Graph flow:
 *   START -> generate_sql -> validate_ast
 *     -> (if invalid & attempts <= maxRepairs) repair_sql -> validate_ast
 *     -> (if valid) execute_sql
 *       -> (if PG runtime error & attempts <= maxRepairs) repair_sql -> validate_ast
 *       -> (else) format_response -> END
 */

import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import {
  AI_BUDGETS,
  getGeminiApiKey,
  getGeminiModelChain,
  isRetryableModelError,
} from "../config";
import { inspectPrompt } from "../guardrails/injectionGuard";
import { redactText } from "../guardrails/piiRedactor";
import { logAiEvent, newRequestId } from "../observability/logger";
import { loadGoogleAiProvider, loadVercelAiSdk } from "../sdkLoader";
import { detectLang, guardMessage, Lang, queryFailedMessage, syntheticDataNote, warehouseMessage } from "../lang";
import { formatSchemaForPrompt } from "./schemaCatalog";
import { validateAndHardenSql } from "./sqlValidator";

export const ChartSpecSchema = z.object({
  type: z.enum(["bar", "line", "pie", "table"]),
  title: z.string(),
  x_key: z.string().nullable(),
  y_keys: z.array(z.string()),
  labels: z
    .array(z.object({ column: z.string(), label: z.string() }))
    .optional()
    .describe("A short heading for every returned column, in the user's language, without underscores."),
});

export const SqlDraftSchema = z.object({
  sql: z.string().describe("Single valid PostgreSQL SELECT query over analytics.* tables only."),
  explanation: z
    .string()
    .describe("1-2 concise sentences explaining what the query computes, in the user's language."),
  chart_spec: ChartSpecSchema.describe("Recommended visualization for the returned rows."),
});

export type SqlDraft = z.infer<typeof SqlDraftSchema>;
export type ChartSpec = z.infer<typeof ChartSpecSchema>;

export interface SqlExecutionResult {
  rows: Array<Record<string, unknown>>;
  /** no_data: the warehouse is empty; unavailable: it cannot be reached. Both come with zero rows. */
  executionMode: "live_postgres" | "no_data" | "unavailable";
  latencyMs: number;
}

export type SqlGeneratorFn = (input: {
  question: string;
  previousSql?: string;
  errorFeedback?: string;
  deadlineMs: number;
}) => Promise<{ draft: SqlDraft; model: string; totalTokens: number }>;

export type SqlExecutorFn = (sql: string) => Promise<SqlExecutionResult>;

export interface Nl2SqlRunOptions {
  question: string;
  apiKey?: string;
  model?: string;
  requestId?: string;
  lang?: Lang;
  maxRepairs?: number;
  sqlGenerator?: SqlGeneratorFn;
  sqlExecutor?: SqlExecutorFn;
}

export interface Nl2SqlResponse {
  ok: boolean;
  request_id: string;
  engine: "langgraph_vercel_ai_sdk";
  question_redacted: string;
  pii_redacted_count: number;
  blocked?: boolean;
  blocked_reason?: string;
  blocked_category?: string;
  sql: string | null;
  explanation: string;
  /** Says that the rows come from the simulated dataset. */
  dataset_note?: string;
  tables: string[];
  columns: string[];
  rows: Array<Record<string, unknown>>;
  row_count: number;
  chart_spec: ChartSpec | null;
  execution_mode: "live_postgres" | "no_data" | "unavailable" | "none";
  repaired: boolean;
  attempts: number;
  models: string[];
  total_tokens: number;
  latency_ms: number;
  trace: Array<{ node: string; status: string; detail?: string }>;
  error?: string;
}

const SYSTEM_PROMPT = `You are a PostgreSQL analytics engineer for NeoViet 360 (Vietnamese multi-bank personal finance warehouse).
Generate ONE read-only PostgreSQL SELECT query over the whitelisted analytics.* Star Schema below.

Rules:
1. ONLY query tables from the schema below, ALWAYS schema-qualified as analytics.<table_name>.
2. NEVER select email, phone, password_hash, or query public.* tables.
3. NEVER use SQL comments (-- or /* */), semicolons inside queries, or any DML/DDL.
4. Always include an explicit LIMIT <= 200 and clean column aliases (snake_case).
5. For completed revenue/spending metrics, filter transaction_status = 'COMPLETED' on analytics.fact_transaction and sum amount_vnd, never amount.
6. Match the language of 'explanation' to the user's question (Vietnamese if asked in Vietnamese, English if asked in English).
7. The data is a simulated dataset of 200 synthetic users from 2025-06-01 to 2026-11-30. It has no row about the person asking: never call the result theirs.

${formatSchemaForPrompt()}`;

function createGeminiSqlGenerator(apiKey: string, preferredModel?: string): SqlGeneratorFn {
  const candidates = getGeminiModelChain(preferredModel);

  return async ({ question, previousSql, errorFeedback, deadlineMs }) => {
    const [{ generateText, Output }, { createGoogleGenerativeAI }] = await Promise.all([
      loadVercelAiSdk(),
      loadGoogleAiProvider(),
    ]);
    const google = createGoogleGenerativeAI({ apiKey });
    const prompt = errorFeedback
      ? `User question: ${question}\n\nYour previous SQL failed validation or PostgreSQL execution:\n${previousSql || ""}\n\nError:\n${errorFeedback}\n\nFix the SQL query strictly following the analytics.* schema.`
      : `User question: ${question}`;

    let lastErr: unknown = new Error("No Gemini model available.");
    for (const modelName of candidates) {
      const remaining = deadlineMs - Date.now();
      if (remaining < 1500) {
        throw new Error("AI time budget exceeded.");
      }
      const timeoutMs = Math.min(AI_BUDGETS.perCallTimeoutMs, remaining);
      try {
        const res = await generateText({
          model: google(modelName),
          system: SYSTEM_PROMPT,
          prompt,
          temperature: 0,
          maxOutputTokens: 1200,
          abortSignal: AbortSignal.timeout(timeoutMs),
          output: Output.object({ schema: SqlDraftSchema }),
        });

        const usage = res.usage as { totalTokens?: number } | undefined;
        return {
          draft: res.output,
          model: modelName,
          totalTokens: Number(usage?.totalTokens || 0),
        };
      } catch (err) {
        lastErr = err;
        if (isRetryableModelError(err)) {
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  };
}

function normalizeRows(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (typeof v === "bigint") {
        clean[k] = Number(v);
      } else if (v && typeof v === "object" && "toNumber" in v && typeof (v as { toNumber: unknown }).toNumber === "function") {
        clean[k] = (v as { toNumber: () => number }).toNumber();
      } else if (v instanceof Date) {
        clean[k] = v.toISOString();
      } else {
        clean[k] = v;
      }
    }
    return clean;
  });
}

const Nl2SqlState = Annotation.Root({
  question: Annotation<string>(),
  draftSql: Annotation<string>(),
  validatedSql: Annotation<string>(),
  explanation: Annotation<string>(),
  chartSpec: Annotation<ChartSpec | null>(),
  tables: Annotation<string[]>(),
  validationError: Annotation<string | null>(),
  executionError: Annotation<string | null>(),
  rows: Annotation<Array<Record<string, unknown>>>(),
  executionMode: Annotation<"live_postgres" | "no_data" | "unavailable" | "none">(),
  attempts: Annotation<number>(),
  repaired: Annotation<boolean>(),
  models: Annotation<string[]>(),
  totalTokens: Annotation<number>(),
  trace: Annotation<Array<{ node: string; status: string; detail?: string }>>(),
});

export async function runGuardedNl2Sql(options: Nl2SqlRunOptions): Promise<Nl2SqlResponse> {
  const requestId = options.requestId || newRequestId();
  const t0 = Date.now();
  const maxRepairs = options.maxRepairs ?? AI_BUDGETS.maxRepairAttempts;
  const deadlineMs = t0 + AI_BUDGETS.nl2sqlTotalMs;

  // Step 0a: PII Redaction BEFORE any prompt leaves our boundary
  const pii = redactText(options.question || "");
  const safeQuestion = pii.redacted;
  const lang = options.lang || detectLang(safeQuestion);

  // Step 0b: Prompt-Injection & Exfiltration Guard
  const guard = inspectPrompt(safeQuestion);
  if (!guard.safe) {
    const latency = Date.now() - t0;
    logAiEvent("ai.nl2sql.blocked", {
      request_id: requestId,
      category: guard.category,
      matched_rule: guard.matchedRule,
      pii_redacted_count: pii.count,
      latency_ms: latency,
    });
    return {
      ok: false,
      request_id: requestId,
      engine: "langgraph_vercel_ai_sdk",
      question_redacted: safeQuestion,
      pii_redacted_count: pii.count,
      blocked: true,
      blocked_reason: guardMessage(guard.category, lang),
      blocked_category: guard.category,
      sql: null,
      explanation: guardMessage(guard.category, lang),
      tables: [],
      columns: [],
      rows: [],
      row_count: 0,
      chart_spec: null,
      execution_mode: "none",
      repaired: false,
      attempts: 0,
      models: [],
      total_tokens: 0,
      latency_ms: latency,
      trace: [{ node: "injection_guard", status: "blocked", detail: guard.category }],
    };
  }

  const sqlGenerator =
    options.sqlGenerator ||
    (() => {
      const key = (options.apiKey || getGeminiApiKey()).trim();
      if (!key) {
        throw new Error("GEMINI_API_KEY is not configured on the server.");
      }
      return createGeminiSqlGenerator(key, options.model);
    })();

  const sqlExecutor: SqlExecutorFn =
    options.sqlExecutor ||
    (async () => ({
      rows: [],
      executionMode: "unavailable",
      latencyMs: 0,
    }));

  const graph = new StateGraph(Nl2SqlState)
    .addNode("generate_sql", async (state) => {
      const gen = await sqlGenerator({
        question: state.question,
        deadlineMs,
      });
      return {
        draftSql: gen.draft.sql,
        explanation: gen.draft.explanation,
        chartSpec: gen.draft.chart_spec,
        attempts: state.attempts + 1,
        models: state.models.includes(gen.model) ? state.models : [...state.models, gen.model],
        totalTokens: state.totalTokens + gen.totalTokens,
        trace: [
          ...state.trace,
          { node: "generate_sql", status: "ok", detail: `model=${gen.model}` },
        ],
      };
    })
    .addNode("validate_ast", async (state) => {
      const v = validateAndHardenSql(state.draftSql, AI_BUDGETS.maxSqlRows);
      if (!v.valid || !v.sql) {
        return {
          validatedSql: "",
          tables: v.tables,
          validationError: v.reason || "Invalid SQL",
          trace: [
            ...state.trace,
            { node: "validate_ast", status: "rejected", detail: v.reason },
          ],
        };
      }
      return {
        validatedSql: v.sql,
        tables: v.tables,
        validationError: null,
        trace: [
          ...state.trace,
          {
            node: "validate_ast",
            status: "ok",
            detail: `tables=${v.tables.join(",")} limit=${v.limitApplied}`,
          },
        ],
      };
    })
    .addNode("execute_sql", async (state) => {
      try {
        const res = await sqlExecutor(state.validatedSql);
        const normalized = normalizeRows(res.rows || []);
        return {
          rows: normalized,
          executionMode: res.executionMode,
          executionError: null,
          trace: [
            ...state.trace,
            {
              node: "execute_sql",
              status: "ok",
              detail: `${res.executionMode} rows=${normalized.length} (${res.latencyMs}ms)`,
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          rows: [],
          executionError: msg.slice(0, 260),
          trace: [
            ...state.trace,
            { node: "execute_sql", status: "error", detail: msg.slice(0, 140) },
          ],
        };
      }
    })
    .addNode("repair_sql", async (state) => {
      const feedback = state.validationError || state.executionError || "Query failed";
      const gen = await sqlGenerator({
        question: state.question,
        previousSql: state.draftSql,
        errorFeedback: feedback,
        deadlineMs,
      });
      return {
        draftSql: gen.draft.sql,
        explanation: gen.draft.explanation,
        chartSpec: gen.draft.chart_spec,
        validationError: null,
        executionError: null,
        attempts: state.attempts + 1,
        repaired: true,
        models: state.models.includes(gen.model) ? state.models : [...state.models, gen.model],
        totalTokens: state.totalTokens + gen.totalTokens,
        trace: [
          ...state.trace,
          { node: "repair_sql", status: "ok", detail: `retry #${state.attempts}` },
        ],
      };
    })
    .addEdge(START, "generate_sql")
    .addEdge("generate_sql", "validate_ast")
    .addConditionalEdges("validate_ast", (state) => {
      if (!state.validationError) return "execute_sql";
      if (state.attempts <= maxRepairs && Date.now() < deadlineMs) return "repair_sql";
      return END;
    })
    .addConditionalEdges("execute_sql", (state) => {
      if (!state.executionError) return END;
      if (state.attempts <= maxRepairs && Date.now() < deadlineMs) return "repair_sql";
      return END;
    })
    .addEdge("repair_sql", "validate_ast")
    .compile();

  const finalState = await graph.invoke({
    question: safeQuestion,
    draftSql: "",
    validatedSql: "",
    explanation: "",
    chartSpec: null,
    tables: [],
    validationError: null,
    executionError: null,
    rows: [],
    executionMode: "none",
    attempts: 0,
    repaired: false,
    models: [],
    totalTokens: 0,
    trace: [],
  });

  const latencyMs = Date.now() - t0;
  const finalError = finalState.validationError || finalState.executionError || undefined;
  const mode = finalState.executionMode;
  const noAnswer = !finalError && (mode === "no_data" || mode === "unavailable") ? warehouseMessage(mode, lang) : null;
  const ok = !finalError && !noAnswer && Boolean(finalState.validatedSql);
  // The model wrote its explanation before the query ran: it may only stand next to rows that query returned.
  const explanation = ok
    ? `${finalState.explanation} ${syntheticDataNote(lang)}`.trim()
    : noAnswer || queryFailedMessage(lang);
  const columns =
    finalState.rows.length > 0 ? Object.keys(finalState.rows[0]) : [];

  logAiEvent("ai.nl2sql.final", {
    request_id: requestId,
    ok,
    execution_mode: finalState.executionMode,
    tables: finalState.tables,
    row_count: finalState.rows.length,
    repaired: finalState.repaired,
    attempts: finalState.attempts,
    pii_redacted_count: pii.count,
    models: finalState.models,
    total_tokens: finalState.totalTokens,
    latency_ms: latencyMs,
  });

  return {
    ok,
    request_id: requestId,
    engine: "langgraph_vercel_ai_sdk",
    question_redacted: safeQuestion,
    pii_redacted_count: pii.count,
    sql: finalState.validatedSql || finalState.draftSql || null,
    explanation,
    ...(ok ? { dataset_note: syntheticDataNote(lang) } : {}),
    tables: finalState.tables,
    columns,
    rows: finalState.rows,
    row_count: finalState.rows.length,
    chart_spec: ok ? finalState.chartSpec : null,
    execution_mode: finalState.executionMode,
    repaired: finalState.repaired,
    attempts: finalState.attempts,
    models: finalState.models,
    total_tokens: finalState.totalTokens,
    latency_ms: latencyMs,
    trace: finalState.trace,
    ...(finalError || noAnswer ? { error: finalError || noAnswer || "" } : {}),
  };
}
