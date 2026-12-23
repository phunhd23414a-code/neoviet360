/**
 * Human-in-the-Loop (HITL) Anomaly Triage Agent powered by LangGraph.js (`StateGraph`) + Vercel AI SDK (`Output.object` + Zod).
 *
 * Connects NeoViet 360's Isolation Forest anomaly alerts + Ridge forecast + Hybrid pgvector SOPs
 * into a structured investigation report with PENDING human-approval action proposals.
 */

import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import {
  AI_BUDGETS,
  getGeminiApiKey,
  getGeminiModelChain,
  isRetryableModelError,
} from "../config";
import {
  ActionValidatorFn,
  defaultHitlStore,
  HitlActionProposal,
  HitlStore,
} from "../actions/hitlStore";
import { inspectPrompt } from "../guardrails/injectionGuard";
import { redactObject, redactText } from "../guardrails/piiRedactor";
import { detectLang, guardMessage, syntheticDataNote } from "../lang";
import { logAiEvent, newRequestId } from "../observability/logger";
import { KbCitation, searchBankingKb, SearchKbOptions } from "../rag/pgvectorRetriever";
import { loadGoogleAiProvider, loadVercelAiSdk } from "../sdkLoader";

export const TriageReportSchema = z.object({
  risk_level: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]),
  summary: z.string().describe("2-4 concise sentences grounded strictly in observed anomaly metrics."),
  evidence: z.array(
    z.object({
      metric: z.string(),
      observed: z.string(),
      baseline: z.string(),
      note: z.string(),
    })
  ),
  policy_refs: z.array(z.number().int().positive()).describe("Citation [ref] numbers from the retrieved SOP passages."),
  recommended_actions: z.array(
    z.object({
      action_type: z.enum(["FREEZE_CARD", "LOWER_BUDGET_LIMIT", "NOTIFY_USER", "MARK_SAFE"]),
      target_id: z.string().describe("Card ID, budget category, or transaction ID."),
      params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
      reason: z.string(),
    })
  ),
});

export type TriageReport = z.infer<typeof TriageReportSchema>;

export interface AnomalyAlertInput {
  transaction_id?: string;
  user_id?: string;
  category?: string;
  amount?: number;
  currency?: string;
  severity?: string;
  anomaly_score?: number;
  ratio_to_user_avg?: number;
  created_at?: string;
  description?: string;
  [key: string]: unknown;
}

export type TriageSynthesizerFn = (input: {
  prompt: string;
  deadlineMs: number;
}) => Promise<{ report: TriageReport; model: string; totalTokens: number }>;

export interface RunTriageOptions {
  userId: string;
  alert: AnomalyAlertInput;
  question?: string;
  forecastContext?: Record<string, unknown>;
  apiKey?: string;
  model?: string;
  requestId?: string;
  hitlStore?: HitlStore;
  /** Checks each recommended target against the user's own cards and budgets. */
  validateAction?: ActionValidatorFn;
  synthesizer?: TriageSynthesizerFn;
  kbSearch?: (opts: SearchKbOptions) => Promise<{ hits: KbCitation[]; backend: string }>;
}

export interface TriageResponse {
  ok: boolean;
  request_id: string;
  engine: "langgraph_hitl_triage";
  pii_redacted_count: number;
  blocked?: boolean;
  blocked_reason?: string;
  report: TriageReport | null;
  citations: KbCitation[];
  kb_backend: string;
  pending_actions: HitlActionProposal[];
  /** Recommendations that cannot be offered, with the reason (for example: the user has no such card). */
  skipped_actions: Array<{ action_type: string; target_id: string; message: string }>;
  dataset_note?: string;
  models: string[];
  total_tokens: number;
  latency_ms: number;
  trace: Array<{ node: string; status: string; detail?: string }>;
}

const TRIAGE_SYSTEM = `You are NeoViet 360's Fraud & Anomaly Triage Analyst.
Investigate the supplied Isolation Forest expense anomaly using ONLY the provided anomaly metrics, forecast context, and SOP passages.

Rules:
1. NEVER invent numbers or speculate beyond the facts provided.
2. Cite applicable SOP passages using their [ref] integers in policy_refs.
3. Recommend proportional actions (FREEZE_CARD only for HIGH/CRITICAL suspicious spikes; LOWER_BUDGET_LIMIT for recurring category overruns; NOTIFY_USER or MARK_SAFE for mild/expected variance).
4. Remember: every recommended action is a PENDING proposal awaiting explicit human confirmation; never claim an action has already been executed.
5. Answer in Vietnamese if the user question is in Vietnamese (or by default for NeoViet 360), otherwise match English.
6. The alert comes from a simulated dataset of synthetic users. Never say the transaction, card or money belongs to the person asking, and never offer to freeze a card or change a limit now: write such steps as advice for whoever handles the alert.
7. Every time in the alert is the simulated user's own local time. Never call it UTC or convert it, even when a passage mentions UTC.`;

/** The generator wrote the users' local times but tagged them UTC. Drops the wrong tag from every text of the alert. */
export function withLocalTimes(alert: AnomalyAlertInput): AnomalyAlertInput {
  return Object.fromEntries(
    Object.entries(alert).map(([key, value]) => [
      key,
      typeof value === "string"
        ? value.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(?:Z|\+00:00)$/, "$1").replace(/(\d{1,2}:\d{2}) UTC\b/g, "$1")
        : value,
    ])
  );
}

function createGeminiTriageSynthesizer(apiKey: string, preferredModel?: string): TriageSynthesizerFn {
  const candidates = getGeminiModelChain(preferredModel);

  return async ({ prompt, deadlineMs }) => {
    const [{ generateText, Output }, { createGoogleGenerativeAI }] = await Promise.all([
      loadVercelAiSdk(),
      loadGoogleAiProvider(),
    ]);
    const google = createGoogleGenerativeAI({ apiKey });
    let lastErr: unknown = new Error("No Gemini model available.");
    for (const modelName of candidates) {
      const remaining = deadlineMs - Date.now();
      if (remaining < 1500) throw new Error("AI triage time budget exceeded.");
      const timeoutMs = Math.min(AI_BUDGETS.perCallTimeoutMs, remaining);
      try {
        const res = await generateText({
          model: google(modelName),
          system: TRIAGE_SYSTEM,
          prompt,
          temperature: 0,
          maxOutputTokens: 1600,
          abortSignal: AbortSignal.timeout(timeoutMs),
          output: Output.object({ schema: TriageReportSchema }),
        });
        const usage = res.usage as { totalTokens?: number } | undefined;
        return {
          report: res.output,
          model: modelName,
          totalTokens: Number(usage?.totalTokens || 0),
        };
      } catch (err) {
        lastErr = err;
        if (isRetryableModelError(err)) continue;
        throw err;
      }
    }
    throw lastErr;
  };
}

const TriageState = Annotation.Root({
  redactedAlert: Annotation<Record<string, unknown>>(),
  redactedQuestion: Annotation<string>(),
  citations: Annotation<KbCitation[]>(),
  kbBackend: Annotation<string>(),
  report: Annotation<TriageReport | null>(),
  pendingActions: Annotation<HitlActionProposal[]>(),
  skippedActions: Annotation<TriageResponse["skipped_actions"]>(),
  models: Annotation<string[]>(),
  totalTokens: Annotation<number>(),
  trace: Annotation<Array<{ node: string; status: string; detail?: string }>>(),
});

export async function runAnomalyTriage(options: RunTriageOptions): Promise<TriageResponse> {
  const requestId = options.requestId || newRequestId();
  const t0 = Date.now();
  const deadlineMs = t0 + AI_BUDGETS.nl2sqlTotalMs;
  const hitlStore = options.hitlStore || defaultHitlStore;

  const qRaw = (options.question || "Điều tra giao dịch bất thường và đề xuất hướng xử lý theo SOP.").trim();
  const qPii = redactText(qRaw);
  const alertPii = redactObject(withLocalTimes(options.alert || {}));
  const totalRedacted = qPii.count + alertPii.count;

  const lang = detectLang(qPii.redacted);
  const guard = inspectPrompt(qPii.redacted);
  if (!guard.safe) {
    return {
      ok: false,
      request_id: requestId,
      engine: "langgraph_hitl_triage",
      pii_redacted_count: totalRedacted,
      blocked: true,
      blocked_reason: guardMessage(guard.category, lang),
      report: null,
      citations: [],
      kb_backend: "none",
      pending_actions: [],
      skipped_actions: [],
      models: [],
      total_tokens: 0,
      latency_ms: Date.now() - t0,
      trace: [{ node: "injection_guard", status: "blocked", detail: guard.category }],
    };
  }

  const synthesizer =
    options.synthesizer ||
    (() => {
      const key = (options.apiKey || getGeminiApiKey()).trim();
      if (!key) throw new Error("GEMINI_API_KEY is not configured on the server.");
      return createGeminiTriageSynthesizer(key, options.model);
    })();

  const kbSearchFn = options.kbSearch || ((opts: SearchKbOptions) => searchBankingKb(opts));

  const graph = new StateGraph(TriageState)
    .addNode("retrieve_sop", async (state) => {
      const cat = String(state.redactedAlert.category || "");
      const cur = String(state.redactedAlert.currency || "VND");
      const query = `quy trình xử lý giao dịch bất thường khóa thẻ hạn mức ngân sách ${cat} ${cur}`.trim();
      const res = await kbSearchFn({ query, k: 4, mode: "vector" });
      return {
        citations: res.hits,
        kbBackend: res.backend,
        trace: [
          ...state.trace,
          { node: "retrieve_sop", status: "ok", detail: `${res.backend} hits=${res.hits.length}` },
        ],
      };
    })
    .addNode("synthesize_triage", async (state) => {
      const sopText = state.citations
        .map((c) => `[${c.ref}] ${c.title} — ${c.section}: ${c.snippet}`)
        .join("\n\n");
      const prompt = [
        `USER REQUEST: ${state.redactedQuestion}`,
        `ANOMALY ALERT (PII-REDACTED JSON):\n${JSON.stringify(state.redactedAlert, null, 2)}`,
        options.forecastContext
          ? `FORECAST CONTEXT:\n${JSON.stringify(redactObject(options.forecastContext).redacted, null, 2)}`
          : "",
        `SOP PASSAGES:\n${sopText || "No SOP passages retrieved."}`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const out = await synthesizer({ prompt, deadlineMs });
      return {
        report: out.report,
        models: [...state.models, out.model],
        totalTokens: state.totalTokens + out.totalTokens,
        trace: [
          ...state.trace,
          {
            node: "synthesize_triage",
            status: "ok",
            detail: `model=${out.model} risk=${out.report.risk_level}`,
          },
        ],
      };
    })
    .addNode("register_hitl_actions", async (state) => {
      const created: HitlActionProposal[] = [];
      const skipped: TriageResponse["skipped_actions"] = [];
      if (state.report) {
        for (const rec of state.report.recommended_actions) {
          const check = options.validateAction
            ? await options.validateAction({
                actionType: rec.action_type,
                targetId: rec.target_id,
                params: rec.params || {},
              })
            : { ok: true as const, targetId: rec.target_id, params: rec.params || {} };
          if (!check.ok) {
            skipped.push({ action_type: rec.action_type, target_id: rec.target_id, message: check.message });
            continue;
          }
          created.push(
            await hitlStore.createProposal({
              userId: options.userId,
              actionType: rec.action_type,
              targetId: check.targetId,
              params: check.params,
              reason: rec.reason,
              riskLevel: state.report.risk_level,
            })
          );
        }
      }
      return {
        pendingActions: created,
        skippedActions: skipped,
        trace: [
          ...state.trace,
          { node: "register_hitl_actions", status: "ok", detail: `pending=${created.length}` },
        ],
      };
    })
    .addEdge(START, "retrieve_sop")
    .addEdge("retrieve_sop", "synthesize_triage")
    .addEdge("synthesize_triage", "register_hitl_actions")
    .addEdge("register_hitl_actions", END)
    .compile();

  const finalState = await graph.invoke({
    redactedAlert: alertPii.redacted as Record<string, unknown>,
    redactedQuestion: qPii.redacted,
    citations: [],
    kbBackend: "none",
    report: null,
    pendingActions: [],
    skippedActions: [],
    models: [],
    totalTokens: 0,
    trace: [],
  });

  const latencyMs = Date.now() - t0;
  logAiEvent("ai.triage.final", {
    request_id: requestId,
    risk_level: finalState.report?.risk_level,
    pending_actions: finalState.pendingActions.length,
    citations: finalState.citations.length,
    kb_backend: finalState.kbBackend,
    pii_redacted_count: totalRedacted,
    models: finalState.models,
    total_tokens: finalState.totalTokens,
    latency_ms: latencyMs,
  });

  return {
    ok: Boolean(finalState.report),
    request_id: requestId,
    engine: "langgraph_hitl_triage",
    pii_redacted_count: totalRedacted,
    report: finalState.report,
    citations: finalState.citations,
    kb_backend: finalState.kbBackend,
    pending_actions: finalState.pendingActions,
    skipped_actions: finalState.skippedActions,
    dataset_note: syntheticDataNote(lang),
    models: finalState.models,
    total_tokens: finalState.totalTokens,
    latency_ms: latencyMs,
    trace: finalState.trace,
  };
}
