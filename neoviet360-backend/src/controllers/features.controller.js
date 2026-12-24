const prisma = require("../config/prisma");
const { tokenizeCard, maskCard } = require("../utils/cardMetadata");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { writeDueNotices } = require("../utils/notices");
const { DAY, currentPeriod, startOfVnDay, withSpending } = require("../utils/budgetSpending");
const { monthlyLoanPayment } = require("../utils/loan");
const { applyChange, changeSplitBill } = require("../payments/splitBills");
const {
  shouldUseDemoFallback,
  isSharedAccount,
  getDemoBudgets,
  getDemoSavings,
  getDemoLoans,
  getDemoCards,
  getDemoBills,
  getDemoSplitBills,
  getDemoRewards,
  getDemoNotifications,
  getDemoChatHistory,
  findDemo
} = require("../utils/dbHealth");
const {
  validateBody,
  createBudgetSchema,
  updateBudgetSchema,
  createSavingsGoalSchema,
  updateSavingsGoalSchema,
  createLoanSchema,
  createCardSchema,
  emptyBodySchema,
  freezeCardSchema,
  createBillSchema,
  updateBillSchema,
  createSplitBillSchema,
  updateSplitBillSchema,
  addChatMessageSchema
} = require("../validation/schemas");

async function assertAccountOwnership(accountId, userId) {
  if (!accountId) return;
  const account = await prisma.account.findFirst({
    where: { id: accountId, userId }
  });
  if (!account) throw httpError(404, "Account not found");
}

function assertDateOrder(start, end) {
  if (new Date(end) < new Date(start)) throw httpError(400, "Ngày kết thúc phải sau ngày bắt đầu.");
}

function assertDeadlineAhead(deadline) {
  if (deadline && new Date(deadline) < startOfVnDay(new Date())) throw httpError(400, "Ngày muốn đạt được phải từ hôm nay trở đi.");
}

// Budgets
const getBudgets = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoBudgets(req.userId));
  }
  const budgets = await prisma.budget.findMany({
    where: { userId: req.userId },
    orderBy: { createdAt: "desc" }
  });
  res.json(await withSpending(prisma, req.userId, budgets));
});

const createBudget = asyncHandler(async (req, res) => {
  const data = validateBody(createBudgetSchema, req.body);
  // Without dates the limit covers the whole current week, month, quarter or year, not only what is spent from now on.
  const [periodStart, periodEnd] = currentPeriod(data.period, new Date());
  const start = data.startDate || periodStart;
  const end = data.endDate || (data.startDate ? new Date(start.getTime() + 30 * DAY) : new Date(periodEnd.getTime() - 1));
  assertDateOrder(start, end);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `budget-demo-${Date.now()}`,
      userId: req.userId,
      category: data.category,
      limitAmount: data.limitAmount,
      spent: 0,
      period: data.period || "MONTHLY",
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    });
  }

  const budget = await prisma.budget.create({
    data: {
      userId: req.userId,
      category: data.category,
      limitAmount: data.limitAmount,
      period: data.period || "MONTHLY",
      startDate: start,
      endDate: end
    }
  });
  res.status(201).json(budget);
});

const updateBudget = asyncHandler(async (req, res) => {
  const data = validateBody(updateBudgetSchema, req.body, { requireNonEmpty: true });

  const updatePayload = {};
  if (data.category !== undefined) updatePayload.category = data.category;
  if (data.limitAmount !== undefined) updatePayload.limitAmount = data.limitAmount;
  if (data.period !== undefined) updatePayload.period = data.period;
  if (data.startDate !== undefined) updatePayload.startDate = data.startDate;
  if (data.endDate !== undefined) updatePayload.endDate = data.endDate;

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = findDemo(getDemoBudgets(req.userId), req.params.id, "Budget not found");
    assertDateOrder(updatePayload.startDate ?? base.startDate, updatePayload.endDate ?? base.endDate);
    return res.json({ ...base, ...updatePayload, updatedAt: new Date().toISOString(), mode: "demo" });
  }
  const budget = await prisma.budget.findUnique({ where: { id: req.params.id } });
  if (!budget || budget.userId !== req.userId) throw httpError(404, "Budget not found");
  if (updatePayload.startDate || updatePayload.endDate) {
    assertDateOrder(updatePayload.startDate ?? budget.startDate, updatePayload.endDate ?? budget.endDate);
  }
  res.json(await prisma.budget.update({ where: { id: budget.id }, data: updatePayload }));
});

const deleteBudget = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    findDemo(getDemoBudgets(req.userId), req.params.id, "Budget not found");
    return res.json({ message: "Budget deleted", mode: "demo" });
  }
  const budget = await prisma.budget.findUnique({ where: { id: req.params.id } });
  if (!budget || budget.userId !== req.userId) throw httpError(404, "Budget not found");
  await prisma.budget.delete({ where: { id: budget.id } });
  res.json({ message: "Budget deleted" });
});

// Savings Goals
const getSavingsGoals = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoSavings(req.userId));
  }
  const goals = await prisma.savingsGoal.findMany({
    where: { userId: req.userId },
    include: { account: true }
  });
  res.json(goals);
});

const createSavingsGoal = asyncHandler(async (req, res) => {
  const data = validateBody(createSavingsGoalSchema, req.body);
  assertDeadlineAhead(data.deadline);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `goal-demo-${Date.now()}`,
      userId: req.userId,
      accountId: data.accountId || "acc-savings-001",
      name: data.name,
      targetAmount: data.targetAmount,
      currentAmount: 0,
      deadline: data.deadline ? data.deadline.toISOString() : null,
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    });
  }

  await assertAccountOwnership(data.accountId, req.userId);

  const goal = await prisma.savingsGoal.create({
    data: {
      userId: req.userId,
      accountId: data.accountId ?? null,
      name: data.name,
      targetAmount: data.targetAmount,
      deadline: data.deadline ?? null
    }
  });
  res.status(201).json(goal);
});

const updateSavingsGoal = asyncHandler(async (req, res) => {
  const data = validateBody(updateSavingsGoalSchema, req.body, { requireNonEmpty: true });

  const updatePayload = {};
  if (data.accountId !== undefined) updatePayload.accountId = data.accountId;
  if (data.name !== undefined) updatePayload.name = data.name;
  if (data.targetAmount !== undefined) updatePayload.targetAmount = data.targetAmount;
  if (data.deadline !== undefined) updatePayload.deadline = data.deadline;
  // A goal that is already late can still be renamed.
  const assertNewDeadline = (goal) => {
    if (data.deadline && new Date(goal.deadline).getTime() !== data.deadline.getTime()) assertDeadlineAhead(data.deadline);
  };

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = findDemo(getDemoSavings(req.userId), req.params.id, "Savings goal not found");
    assertNewDeadline(base);
    return res.json({ ...base, ...updatePayload, updatedAt: new Date().toISOString(), mode: "demo" });
  }
  const goal = await prisma.savingsGoal.findUnique({ where: { id: req.params.id } });
  if (!goal || goal.userId !== req.userId) throw httpError(404, "Savings goal not found");
  assertNewDeadline(goal);
  if (updatePayload.accountId) {
    await assertAccountOwnership(updatePayload.accountId, req.userId);
  }
  res.json(await prisma.savingsGoal.update({ where: { id: goal.id }, data: updatePayload }));
});

const deleteSavingsGoal = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    findDemo(getDemoSavings(req.userId), req.params.id, "Savings goal not found");
    return res.json({ message: "Savings goal deleted", mode: "demo" });
  }
  const { count } = await prisma.savingsGoal.deleteMany({ where: { id: req.params.id, userId: req.userId } });
  if (count === 0) throw httpError(404, "Savings goal not found");
  res.json({ message: "Savings goal deleted" });
});

// Loans
const getLoans = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoLoans(req.userId));
  }
  res.json(await prisma.loan.findMany({ where: { userId: req.userId } }));
});

const createLoan = asyncHandler(async (req, res) => {
  const data = validateBody(createLoanSchema, req.body);
  const termMonths = data.termMonths || 12;
  const monthlyPayment = data.monthlyPayment || monthlyLoanPayment({ ...data, termMonths });

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `loan-demo-${Date.now()}`,
      userId: req.userId,
      amount: data.amount,
      interestRate: data.interestRate,
      termMonths,
      monthlyPayment,
      remaining: data.amount,
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    });
  }

  const loan = await prisma.loan.create({
    data: {
      userId: req.userId,
      amount: data.amount,
      interestRate: data.interestRate,
      termMonths,
      monthlyPayment,
      remaining: data.amount,
      status: "ACTIVE"
    }
  });
  res.status(201).json(loan);
});

// Cards
const getCards = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoCards(req.userId).map(maskCard));
  }
  res.json((await prisma.card.findMany({ where: { userId: req.userId }, include: { account: true } })).map(maskCard));
});

const createCard = asyncHandler(async (req, res) => {
  const data = validateBody(createCardSchema, req.body);
  const cardMetadata = tokenizeCard(data.cardNumber);
  const expiresAt = data.expiresAt || new Date("2029-12-31T00:00:00.000Z");

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `card-demo-${Date.now()}`,
      userId: req.userId,
      accountId: data.accountId,
      ...maskCard(cardMetadata),
      type: data.type || "DEBIT",
      limitAmount: data.limitAmount || 0,
      spent: 0,
      isFrozen: false,
      expiresAt: expiresAt.toISOString(),
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    });
  }

  await assertAccountOwnership(data.accountId, req.userId);

  const card = await prisma.card.create({
    data: {
      userId: req.userId,
      accountId: data.accountId,
      ...cardMetadata,
      type: data.type || "DEBIT",
      limitAmount: data.limitAmount || 0,
      spent: 0,
      isFrozen: false,
      expiresAt
    }
  });
  res.status(201).json(maskCard(card));
});

const toggleCardFreeze = asyncHandler(async (req, res) => {
  const { isFrozen } = validateBody(freezeCardSchema, req.body);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const card = findDemo(getDemoCards(req.userId), req.params.id, "Card not found");
    return res.json({ ...maskCard(card), isFrozen: isFrozen ?? !card.isFrozen, updatedAt: new Date().toISOString(), mode: "demo" });
  }
  const card = await prisma.card.findUnique({ where: { id: req.params.id } });
  if (!card || card.userId !== req.userId) throw httpError(404, "Card not found");
  res.json(maskCard(await prisma.card.update({ where: { id: card.id }, data: { isFrozen: isFrozen ?? !card.isFrozen } })));
});

// Bills
const nextDue = (bill, now = new Date()) => {
  if (!bill.isRecurring || bill.status !== "PENDING") return bill;
  const first = new Date(bill.dueDate);
  const due = new Date(first);
  // Counted from the first date, and never past the end of a short month.
  for (let months = 1; startOfVnDay(due).getTime() + DAY <= now.getTime(); months += 1) {
    const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + months + 1, 0)).getUTCDate();
    due.setTime(first.getTime());
    due.setUTCMonth(first.getUTCMonth() + months, Math.min(first.getUTCDate(), lastDay));
  }
  return { ...bill, dueDate: due };
};
const getBills = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoBills(req.userId));
  }
  const bills = await prisma.bill.findMany({ where: { userId: req.userId } });
  // Nobody pays the monthly sample bills of the shared account, so they show their next due date, not months of arrears.
  res.json(isSharedAccount(req.user) ? bills.map((bill) => nextDue(bill)) : bills);
});

const createBill = asyncHandler(async (req, res) => {
  const data = validateBody(createBillSchema, req.body);
  const resolvedName = data.name || `${data.billerCode} (${data.customerCode || "KH"})`;
  const isRecurring = Boolean(data.isRecurring || data.recurring);
  const dueDate = data.dueDate || new Date();

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `bill-demo-${Date.now()}`,
      userId: req.userId,
      name: resolvedName,
      amount: data.amount,
      category: data.category || "UTILITIES",
      dueDate: dueDate.toISOString(),
      isRecurring,
      status: "PENDING",
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    });
  }

  // Any visitor of the shared account can add bills.
  const unpaid = await prisma.bill.count({ where: { userId: req.userId, status: { in: ["PENDING", "OVERDUE"] } } });
  if (unpaid >= 20) throw httpError(409, "Bạn đang có 20 hóa đơn chưa trả. Trả bớt rồi thêm hóa đơn mới.");

  const bill = await prisma.bill.create({
    data: {
      userId: req.userId,
      name: resolvedName,
      amount: data.amount,
      category: data.category || "UTILITIES",
      dueDate,
      isRecurring,
      status: "PENDING"
    }
  });
  res.status(201).json(bill);
});

const updateBill = asyncHandler(async (req, res) => {
  const data = validateBody(updateBillSchema, req.body, { requireNonEmpty: true });

  const updatePayload = {};
  if (data.name !== undefined) updatePayload.name = data.name;
  if (data.amount !== undefined) updatePayload.amount = data.amount;
  if (data.category !== undefined) updatePayload.category = data.category;
  if (data.dueDate !== undefined) updatePayload.dueDate = data.dueDate;
  if (data.isRecurring !== undefined) updatePayload.isRecurring = data.isRecurring;

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = findDemo(getDemoBills(req.userId), req.params.id, "Bill not found");
    return res.json({ ...base, ...updatePayload, updatedAt: new Date().toISOString(), mode: "demo" });
  }
  const bill = await prisma.bill.findUnique({ where: { id: req.params.id } });
  if (!bill || bill.userId !== req.userId) throw httpError(404, "Bill not found");
  res.json(await prisma.bill.update({ where: { id: bill.id }, data: updatePayload }));
});

const deleteBill = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    findDemo(getDemoBills(req.userId), req.params.id, "Bill not found");
    return res.json({ message: "Bill deleted", mode: "demo" });
  }
  const bill = await prisma.bill.findUnique({ where: { id: req.params.id } });
  if (!bill || bill.userId !== req.userId) throw httpError(404, "Bill not found");
  await prisma.bill.delete({ where: { id: bill.id } });
  res.json({ message: "Bill deleted" });
});

// Split Bills
const getSplitBills = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoSplitBills(req.userId));
  }
  res.json(await prisma.splitBill.findMany({ where: { creatorId: req.userId }, orderBy: { createdAt: "desc" }, take: 50 }));
});

/** Marks one share as received (or not), or cancels the request. */
const updateSplitBill = asyncHandler(async (req, res) => {
  const change = validateBody(updateSplitBillSchema, req.body);
  if (await shouldUseDemoFallback(req)) {
    if (req.isMockToken === false) throw httpError(503, "Cơ sở dữ liệu tạm thời không khả dụng. Vui lòng thử lại sau.");
    res.set("X-NeoViet-Mode", "demo");
    return res.json({ ...applyChange(findDemo(getDemoSplitBills(req.userId), req.params.id, "Split bill not found"), change), mode: "demo" });
  }
  res.json(await changeSplitBill(prisma, req.userId, req.params.id, change));
});

const createSplitBill = asyncHandler(async (req, res) => {
  const data = validateBody(createSplitBillSchema, req.body);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `split-demo-${Date.now()}`,
      creatorId: req.userId,
      title: data.title,
      totalAmount: data.totalAmount,
      members: data.members || [],
      status: "OPEN",
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    });
  }

  const splitBill = await prisma.splitBill.create({
    data: {
      creatorId: req.userId,
      transactionId: data.transactionId ?? null,
      title: data.title,
      totalAmount: data.totalAmount,
      members: data.members || [],
      status: "OPEN"
    }
  });
  res.status(201).json(splitBill);
});

// Rewards
const getRewards = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json({ ...getDemoRewards(req.userId), mode: "demo" });
  }
  const rewards = await prisma.reward.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "desc" } });
  const total = rewards.reduce((sum, r) => sum + r.points, 0);
  res.json({ rewards, totalPoints: total });
});

// Notifications
const getNotifications = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoNotifications(req.userId));
  }
  await writeDueNotices(req.userId);
  res.json(await prisma.notification.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "desc" }, take: 50 }));
});

const markNotificationRead = asyncHandler(async (req, res) => {
  validateBody(emptyBodySchema, req.body);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    findDemo(getDemoNotifications(req.userId), req.params.id, "Notification not found");
    return res.json({ message: "Notification marked as read", mode: "demo" });
  }
  const result = await prisma.notification.updateMany({
    where: { id: req.params.id, userId: req.userId },
    data: { isRead: true }
  });
  if (result.count === 0) throw httpError(404, "Notification not found");
  res.json({ message: "Notification marked as read" });
});

const markAllNotificationsRead = asyncHandler(async (req, res) => {
  validateBody(emptyBodySchema, req.body);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json({ message: "Notifications marked as read", count: getDemoNotifications(req.userId).filter((n) => !n.isRead).length, mode: "demo" });
  }
  const { count } = await prisma.notification.updateMany({ where: { userId: req.userId, isRead: false }, data: { isRead: true } });
  res.json({ message: "Notifications marked as read", count });
});

// Chat History
const getChatHistory = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoChatHistory(req.userId));
  }
  if (isSharedAccount(req.user)) return res.json(getDemoChatHistory(req.userId));
  res.json(await prisma.chatHistory.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "asc" }, take: 100 }));
});

const addChatMessage = asyncHandler(async (req, res) => {
  const data = validateBody(addChatMessageSchema, req.body);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.status(201).json({
      id: `chat-demo-${Date.now()}`,
      userId: req.userId,
      role: data.role,
      content: data.content,
      createdAt: new Date().toISOString(),
      mode: "demo"
    });
  }

  if (isSharedAccount(req.user)) {
    return res.status(201).json({
      id: `chat-unsaved-${Date.now()}`,
      userId: req.userId,
      role: data.role,
      content: data.content,
      createdAt: new Date().toISOString(),
      saved: false
    });
  }

  const message = await prisma.chatHistory.create({
    data: { userId: req.userId, role: data.role, content: data.content }
  });
  res.status(201).json(message);
});

module.exports = {
  getBudgets, createBudget, updateBudget, deleteBudget,
  getSavingsGoals, createSavingsGoal, updateSavingsGoal, deleteSavingsGoal,
  getLoans, createLoan,
  getCards, createCard, toggleCardFreeze,
  getBills, createBill, updateBill, deleteBill,
  getSplitBills, createSplitBill, updateSplitBill,
  getRewards,
  getNotifications, markNotificationRead, markAllNotificationsRead,
  getChatHistory, addChatMessage
};
