/**
 * Human-in-the-Loop (HITL) Pending Action Store.
 *
 * Security invariant: LLMs NEVER execute banking mutations directly. Instead, agents register a
 * short-lived `PENDING` proposal bound to `userId` with a 5-minute TTL. Execution occurs ONLY after
 * the authenticated owner explicitly calls `POST /api/ai/actions/:actionId/confirm`.
 */

import { randomUUID } from "crypto";

export type HitlActionType =
  | "FREEZE_CARD"
  | "LOWER_BUDGET_LIMIT"
  | "NOTIFY_USER"
  | "MARK_SAFE";

export type HitlActionStatus = "PENDING" | "EXECUTED" | "REJECTED" | "EXPIRED";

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

export type ActionExecutorFn = (
  proposal: HitlActionProposal
) => Promise<Record<string, unknown>>;

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_STORED_ACTIONS = 500;

export class HitlActionStore {
  private readonly store = new Map<string, HitlActionProposal>();

  private pruneOld(): void {
    if (this.store.size <= MAX_STORED_ACTIONS) return;
    const keys = Array.from(this.store.keys());
    for (let i = 0; i < keys.length - MAX_STORED_ACTIONS; i += 1) {
      this.store.delete(keys[i]);
    }
  }

  createProposal(input: CreateProposalInput, nowMs = Date.now()): HitlActionProposal {
    const ttl = Math.max(1000, input.ttlMs ?? DEFAULT_TTL_MS);
    const proposal: HitlActionProposal = {
      action_id: `act_${randomUUID().slice(0, 12)}`,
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
    this.store.set(proposal.action_id, proposal);
    this.pruneOld();
    return { ...proposal };
  }

  getProposal(actionId: string, nowMs = Date.now()): HitlActionProposal | null {
    const p = this.store.get(actionId);
    if (!p) return null;
    if (p.status === "PENDING" && nowMs > Date.parse(p.expires_at)) {
      p.status = "EXPIRED";
    }
    return { ...p };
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
  ): Promise<{ ok: boolean; statusCode: number; error?: string; proposal?: HitlActionProposal }> {
    const p = this.store.get(actionId);
    if (!p) {
      return { ok: false, statusCode: 404, error: "Action proposal not found." };
    }
    if (p.user_id !== actorUserId) {
      return {
        ok: false,
        statusCode: 403,
        error: "Forbidden: only the owner of this action proposal may confirm it.",
      };
    }
    if (p.status === "PENDING" && nowMs > Date.parse(p.expires_at)) {
      p.status = "EXPIRED";
    }
    if (p.status === "EXPIRED") {
      return { ok: false, statusCode: 410, error: "Action proposal has expired.", proposal: { ...p } };
    }
    if (p.status === "EXECUTED") {
      return { ok: false, statusCode: 409, error: "Action proposal was already executed.", proposal: { ...p } };
    }
    if (p.status === "REJECTED") {
      return { ok: false, statusCode: 409, error: "Action proposal was already rejected.", proposal: { ...p } };
    }

    const result = await executor({ ...p });
    p.status = "EXECUTED";
    p.resolved_at = new Date(nowMs).toISOString();
    p.execution_result = result;
    return { ok: true, statusCode: 200, proposal: { ...p } };
  }

  rejectProposal(
    actionId: string,
    actorUserId: string,
    nowMs = Date.now()
  ): { ok: boolean; statusCode: number; error?: string; proposal?: HitlActionProposal } {
    const p = this.store.get(actionId);
    if (!p) {
      return { ok: false, statusCode: 404, error: "Action proposal not found." };
    }
    if (p.user_id !== actorUserId) {
      return {
        ok: false,
        statusCode: 403,
        error: "Forbidden: only the owner of this action proposal may reject it.",
      };
    }
    if (p.status !== "PENDING") {
      return {
        ok: false,
        statusCode: 409,
        error: `Cannot reject action in status ${p.status}.`,
        proposal: { ...p },
      };
    }
    p.status = "REJECTED";
    p.resolved_at = new Date(nowMs).toISOString();
    return { ok: true, statusCode: 200, proposal: { ...p } };
  }
}

export const defaultHitlStore = new HitlActionStore();
