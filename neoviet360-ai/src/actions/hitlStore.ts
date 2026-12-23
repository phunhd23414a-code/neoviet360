/**
 * Human-in-the-Loop (HITL) Pending Action Store.
 *
 * Security invariant: LLMs NEVER execute banking mutations directly. Instead, agents register a
 * short-lived `PENDING` proposal bound to `userId` with a 5-minute TTL. Execution occurs ONLY after
 * the authenticated owner explicitly calls `POST /api/ai/actions/:actionId/confirm`.
 *
 * The backend stores proposals in Postgres (utils/aiActions.js). The in-memory store here serves the
 * demo without a database, and the tests.
 */

import { randomUUID } from "crypto";

export type HitlActionType =
  | "FREEZE_CARD"
  | "LOWER_BUDGET_LIMIT"
  | "NOTIFY_USER"
  | "MARK_SAFE";

/** FAILED: the owner confirmed, but nothing was changed (for example the card no longer exists). */
export type HitlActionStatus = "PENDING" | "EXECUTED" | "REJECTED" | "EXPIRED" | "FAILED";

export interface HitlActionProposal {
  action_id: string;
  user_id: string;
  action_type: HitlActionType;
  target_id: string;
  params: Record<string, unknown>;
  reason: string;
  risk_level: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  status: HitlActionStatus;
  created_at: string;
  expires_at: string;
  resolved_at?: string;
  execution_result?: Record<string, unknown>;
}

export interface CreateProposalInput {
  userId: string;
  actionType: HitlActionType;
  targetId: string;
  params?: Record<string, unknown>;
  reason: string;
  riskLevel?: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  ttlMs?: number;
}

/** `ok: false` means nothing was changed: the proposal becomes FAILED and the caller gets a 404. */
export type ActionExecutorFn = (
  proposal: HitlActionProposal
) => Promise<Record<string, unknown> & { ok?: boolean; message?: string }>;

export interface ActionOutcome {
  ok: boolean;
  statusCode: number;
  error?: string;
  message?: string;
  proposal?: HitlActionProposal;
}

type MaybePromise<T> = T | Promise<T>;

export interface HitlStore {
  createProposal(input: CreateProposalInput): MaybePromise<HitlActionProposal>;
  listForUser(userId: string): MaybePromise<HitlActionProposal[]>;
  confirmProposal(actionId: string, actorUserId: string, executor: ActionExecutorFn): Promise<ActionOutcome>;
  rejectProposal(actionId: string, actorUserId: string): MaybePromise<ActionOutcome>;
}

/** Checks a proposed target against the user's own cards and budgets before it is offered to them. */
export type ActionValidatorFn = (input: {
  actionType: HitlActionType;
  targetId: string;
  params: Record<string, unknown>;
}) => Promise<
  | { ok: true; targetId: string; params: Record<string, unknown> }
  | { ok: false; message: string; options?: Array<Record<string, unknown>> }
>;

export const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_STORED_ACTIONS = 500;

export function buildProposal(input: CreateProposalInput, nowMs = Date.now()): HitlActionProposal {
  const ttl = Math.max(1000, input.ttlMs ?? DEFAULT_TTL_MS);
  return {
    action_id: `act_${randomUUID()}`,
    user_id: String(input.userId),
    action_type: input.actionType,
    target_id: String(input.targetId),
    params: input.params ? { ...input.params } : {},
    reason: String(input.reason || "").slice(0, 400),
    risk_level: input.riskLevel || "MEDIUM",
    status: "PENDING",
    created_at: new Date(nowMs).toISOString(),
    expires_at: new Date(nowMs + ttl).toISOString(),
  };
}

/** Why the actor may not resolve this proposal, or null when they may. */
export function resolveBlocker(
  p: HitlActionProposal | null | undefined,
  actorUserId: string,
  nowMs = Date.now()
): ActionOutcome | null {
  if (!p) {
    return { ok: false, statusCode: 404, error: "Không tìm thấy đề xuất này." };
  }
  if (p.user_id !== actorUserId) {
    return { ok: false, statusCode: 403, error: "Chỉ chủ tài khoản nhận đề xuất mới được xác nhận hoặc từ chối." };
  }
  if (p.status === "EXPIRED" || (p.status === "PENDING" && nowMs > Date.parse(p.expires_at))) {
    return {
      ok: false,
      statusCode: 410,
      error: "Đề xuất đã hết hạn. Hãy hỏi lại trợ lý để tạo đề xuất mới.",
      proposal: { ...p, status: "EXPIRED" },
    };
  }
  if (p.status !== "PENDING") {
    return { ok: false, statusCode: 409, error: "Đề xuất này đã được xử lý trước đó.", proposal: { ...p } };
  }
  return null;
}

export class HitlActionStore implements HitlStore {
  private readonly store = new Map<string, HitlActionProposal>();

  private pruneOld(): void {
    if (this.store.size <= MAX_STORED_ACTIONS) return;
    const keys = Array.from(this.store.keys());
    for (let i = 0; i < keys.length - MAX_STORED_ACTIONS; i += 1) {
      this.store.delete(keys[i]);
    }
  }

  createProposal(input: CreateProposalInput, nowMs = Date.now()): HitlActionProposal {
    const proposal = buildProposal(input, nowMs);
    this.store.set(proposal.action_id, proposal);
    this.pruneOld();
    return { ...proposal };
  }

  listForUser(userId: string, nowMs = Date.now()): HitlActionProposal[] {
    const out: HitlActionProposal[] = [];
    for (const p of this.store.values()) {
      if (p.user_id !== userId) continue;
      if (p.status === "PENDING" && nowMs > Date.parse(p.expires_at)) {
        p.status = "EXPIRED";
      }
      out.push({ ...p });
    }
    return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async confirmProposal(
    actionId: string,
    actorUserId: string,
    executor: ActionExecutorFn,
    nowMs = Date.now()
  ): Promise<ActionOutcome> {
    const p = this.store.get(actionId);
    const blocked = resolveBlocker(p, actorUserId, nowMs);
    if (blocked || !p) return blocked as ActionOutcome;

    p.status = "EXECUTED"; // claimed before the await, so a double click cannot run it twice
    let result: Awaited<ReturnType<ActionExecutorFn>>;
    try {
      result = await executor({ ...p });
    } catch (err) {
      p.status = "PENDING";
      throw err;
    }
    p.status = result.ok === false ? "FAILED" : "EXECUTED";
    p.resolved_at = new Date(nowMs).toISOString();
    p.execution_result = result;
    return confirmOutcome({ ...p }, result);
  }

  rejectProposal(actionId: string, actorUserId: string, nowMs = Date.now()): ActionOutcome {
    const p = this.store.get(actionId);
    const blocked = resolveBlocker(p, actorUserId, nowMs);
    if (blocked || !p) return blocked as ActionOutcome;
    p.status = "REJECTED";
    p.resolved_at = new Date(nowMs).toISOString();
    return { ok: true, statusCode: 200, proposal: { ...p } };
  }
}

export function confirmOutcome(
  proposal: HitlActionProposal,
  result: Awaited<ReturnType<ActionExecutorFn>>
): ActionOutcome {
  return result.ok === false
    ? { ok: false, statusCode: 404, error: result.message, message: result.message, proposal }
    : { ok: true, statusCode: 200, message: result.message, proposal };
}

export const defaultHitlStore = new HitlActionStore();
