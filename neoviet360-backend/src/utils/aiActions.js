/**
 * Actions the AI assistant proposes and the user confirms: target check, Postgres store, execution.
 * The rules of the proposal life cycle live in neoviet360-ai/src/actions/hitlStore.ts.
 */
const prisma = require("../config/prisma");
const { maskCard } = require("./cardMetadata");
const { getDemoCards, getDemoBudgets } = require("./dbHealth");
const { budgetCategory, budgetLabel } = require("./budgetSpending");

const KEEP_DAYS = 30;
const DEMO_MESSAGE = "Chế độ demo: đã mô phỏng xác nhận, không có thẻ hay hạn mức nào thay đổi.";

const lastFour = (card) => maskCard(card).last4;
const cardLabel = (card) => `${card.type} •••• ${lastFour(card)}`;
const money = (n) => `${Number(n).toLocaleString("vi-VN")} ₫`;

/** Reviews of simulated alerts: the card and the budget belong to an invented user, so the advice cannot become an action. */
function simulatedAlertValidator({ actionType, targetId }) {
  if (actionType === "FREEZE_CARD" || actionType === "LOWER_BUDGET_LIMIT") {
    return { ok: false, message: "Giao dịch này của một người dùng mô phỏng, không có thẻ hay hạn mức thật để thay đổi." };
  }
  return { ok: true, targetId: String(targetId || "").trim().slice(0, 100), params: {} };
}

/** Returns validateAction() for one user: only their own cards and budgets can become a proposal. */
function createActionValidator({ userId, demo }) {
  return async ({ actionType, targetId, params }) => {
    const target = String(targetId || "").trim();

    if (actionType === "FREEZE_CARD") {
      const cards = demo ? getDemoCards(userId) : await prisma.card.findMany({ where: { userId } });
      const options = cards.filter((c) => !c.isFrozen).map((c) => ({ target_id: c.id, label: cardLabel(c) }));
      const digits = target.replace(/\D/g, "");
      const byDigits = digits.length === 4 ? cards.filter((c) => lastFour(c) === digits) : [];
      const card = cards.find((c) => c.id === target) || (byDigits.length === 1 ? byDigits[0] : null);
      if (!card) {
        const message = options.length
          ? "Không tìm thấy thẻ này trong tài khoản của bạn. Hãy chọn một thẻ đang hoạt động."
          : "Tài khoản của bạn không có thẻ nào đang hoạt động để khóa.";
        return { ok: false, message, options };
      }
      if (card.isFrozen) return { ok: false, message: `Thẻ ${cardLabel(card)} đã được khóa từ trước.`, options };
      return { ok: true, targetId: card.id, params: { label: cardLabel(card) } };
    }

    if (actionType === "LOWER_BUDGET_LIMIT") {
      const budgets = demo
        ? getDemoBudgets(userId)
        : await prisma.budget.findMany({ where: { userId }, orderBy: { endDate: "desc" } });
      const options = budgets.map((b) => ({ target_id: b.category, label: `${budgetLabel(b.category)}: ${money(b.limitAmount)}` }));
      const category = budgetCategory(target);
      const budget = budgets.find((b) => b.id === target) || budgets.find((b) => budgetCategory(b.category) === category);
      if (!budget) return { ok: false, message: `Bạn chưa đặt hạn mức cho danh mục ${budgetLabel(category)}.`, options };
      const limitAmount = Number(params?.limitAmount);
      if (!(limitAmount > 0) || limitAmount >= Number(budget.limitAmount)) {
        return { ok: false, message: `Hạn mức mới phải lớn hơn 0 và thấp hơn hạn mức hiện tại (${money(budget.limitAmount)}).`, options };
      }
      return { ok: true, targetId: budget.category, params: { limitAmount, currentLimit: Number(budget.limitAmount), budgetId: budget.id, label: budgetLabel(budget.category) } };
    }

    return { ok: true, targetId: target.slice(0, 100), params: {} };
  };
}

/** Runs a confirmed proposal. `ok: false` means nothing was changed. */
async function executeAction(proposal, { demo, client = prisma }) {
  if (demo) return { ok: true, mode: "demo", message: DEMO_MESSAGE };
  const userId = proposal.user_id;

  if (proposal.action_type === "FREEZE_CARD") {
    const { count } = await client.card.updateMany({ where: { id: proposal.target_id, userId }, data: { isFrozen: true } });
    return count === 1
      ? { ok: true, mode: "live", message: `Đã khóa thẻ ${proposal.params.label || ""}`.trim() + "." }
      : { ok: false, mode: "live", message: "Không tìm thấy thẻ này nữa nên chưa khóa thẻ nào." };
  }

  if (proposal.action_type === "LOWER_BUDGET_LIMIT") {
    const limitAmount = Number(proposal.params.limitAmount);
    const { count } = await client.budget.updateMany({
      where: { id: String(proposal.params.budgetId || ""), userId, limitAmount: { gt: limitAmount } },
      data: { limitAmount }
    });
    return count === 1
      ? { ok: true, mode: "live", message: `Đã hạ hạn mức ${budgetLabel(proposal.target_id)} xuống ${money(limitAmount)}.` }
      : { ok: false, mode: "live", message: "Ngân sách này đã bị xóa hoặc đã thấp hơn mức đề xuất nên không có gì thay đổi." };
  }

  await client.notification.create({
    data: {
      userId,
      type: "SECURITY",
      title: proposal.action_type === "MARK_SAFE" ? "Bạn đã đánh dấu cảnh báo là an toàn" : "Lời nhắc từ trợ lý AI",
      message: proposal.reason
    }
  });
  return { ok: true, mode: "live", message: "Đã lưu vào mục Thông báo." };
}

const iso = (d) => (d ? new Date(d).toISOString() : undefined);

const toProposal = (row, now = Date.now()) =>
  row && {
    action_id: row.action_id,
    user_id: row.user_id,
    action_type: row.action_type,
    target_id: row.target_id,
    params: row.params || {},
    reason: row.reason,
    risk_level: row.risk_level,
    status: row.status === "PENDING" && now > new Date(row.expires_at).getTime() ? "EXPIRED" : row.status,
    created_at: iso(row.created_at),
    expires_at: iso(row.expires_at),
    ...(row.resolved_at ? { resolved_at: iso(row.resolved_at) } : {}),
    ...(row.execution_result ? { execution_result: row.execution_result } : {})
  };

/** Postgres store with the interface of HitlStore. `rules` is the compiled hitlStore module. */
function createPgActionStore(rules, db = prisma) {
  /** Locks the proposal, lets `work` decide the new status, and saves it in the same transaction. */
  const resolve = (actionId, actorUserId, work) =>
    db.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw`SELECT * FROM public.ai_action_proposals WHERE action_id = ${actionId} FOR UPDATE`;
        const proposal = toProposal(rows[0]);
        const blocked = rules.resolveBlocker(proposal, actorUserId);
        if (blocked) return blocked;
        const { status, result } = await work(proposal, tx);
        const saved = await tx.$queryRaw`
          UPDATE public.ai_action_proposals
          SET status = ${status}, resolved_at = now(), execution_result = CAST(${JSON.stringify(result || null)}::text AS jsonb)
          WHERE action_id = ${actionId} RETURNING *`;
        const updated = toProposal(saved[0]);
        return result ? rules.confirmOutcome(updated, result) : { ok: true, statusCode: 200, proposal: updated };
      },
      { timeout: 8000 }
    );

  return {
    async createProposal(input) {
      const p = rules.buildProposal(input);
      await db.$executeRaw`DELETE FROM public.ai_action_proposals WHERE expires_at < now() - make_interval(days => ${KEEP_DAYS}::int)`;
      await db.$executeRaw`
        INSERT INTO public.ai_action_proposals
          (action_id, user_id, action_type, target_id, params, reason, risk_level, created_at, expires_at)
        VALUES (${p.action_id}, ${p.user_id}, ${p.action_type}, ${p.target_id}, CAST(${JSON.stringify(p.params)}::text AS jsonb),
          ${p.reason}, ${p.risk_level}, CAST(${p.created_at}::text AS timestamptz), CAST(${p.expires_at}::text AS timestamptz))`;
      return p;
    },
    async listForUser(userId) {
      const rows = await db.$queryRaw`
        SELECT * FROM public.ai_action_proposals WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 50`;
      return rows.map((r) => toProposal(r));
    },
    confirmProposal: (actionId, actorUserId, executor) =>
      resolve(actionId, actorUserId, async (proposal, tx) => {
        const result = await executor(proposal, tx);
        return { status: result.ok === false ? "FAILED" : "EXECUTED", result };
      }),
    rejectProposal: (actionId, actorUserId) => resolve(actionId, actorUserId, async () => ({ status: "REJECTED" }))
  };
}

module.exports = { createActionValidator, simulatedAlertValidator, executeAction, createPgActionStore, DEMO_MESSAGE };
