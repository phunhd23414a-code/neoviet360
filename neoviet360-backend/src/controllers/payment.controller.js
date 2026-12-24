const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { runOnce } = require("../utils/idempotency");
const simulated = require("../payments/simulated.service");
const schedules = require("../payments/schedules");
const { changeSplitBill } = require("../payments/splitBills");
const outboxKick = require("../outbox/kick");
const {
  shouldUseDemoFallback,
  getDemoTopups,
  getDemoEwalletTransactions,
  getDemoQrPayTransactions,
  getDemoScheduledPayments,
  getDemoBills,
  getDemoSplitBills,
  getDemoAccounts,
  demoAccountId,
  findDemo
} = require("../utils/dbHealth");
const {
  validateBody,
  createTopupSchema,
  createEwalletSchema,
  createQrPaySchema,
  createScheduledPaymentSchema,
  updateScheduledPaymentSchema,
  emptyBodySchema,
  payBillSchema,
  settleSplitBillSchema
} = require("../validation/schemas");

/** The demo login: nothing is stored, the answers are samples. During an outage a signed-in session is not one. */
const isDemoSession = (req) => req.isMockToken === true || (req.isMockToken === undefined && req.user?.mock === true);

/** A signed-in session must never get a simulated success while the database is down. */
async function requireDatabase(req) {
  if (await shouldUseDemoFallback(req)) {
    throw httpError(503, "Cơ sở dữ liệu tạm thời không khả dụng; giao dịch chưa được thực hiện. Vui lòng thử lại sau.");
  }
}

/** True for the demo login, false for a signed-in session with its database; an outage is an error. */
async function answersFromSamples(req) {
  if (isDemoSession(req)) return true;
  await requireDatabase(req);
  return false;
}

/** One payment on the simulated bank: one database transaction, once per Idempotency-Key. */
async function payLive(req, res, data, { work, statusCode = 201 }) {
  await requireDatabase(req);
  const ctx = { userId: req.userId, now: new Date(), auto: false };
  const result = await runOnce({ prisma, req, data, statusCode, lock: (tx) => simulated.lockUser(tx, req.userId), work: (tx) => work(tx, ctx) });
  if (result.replayed) res.set("Idempotency-Replayed", "true");
  return res.status(result.statusCode).json(result.body);
}

async function assertAccountOwnership(accountId, userId) {
  if (!accountId) return;
  const account = await prisma.account.findFirst({
    where: { id: accountId, userId }
  });
  if (!account) throw httpError(404, "Account not found");
}

// ==================== TOPUP ====================
const getTopups = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoTopups(req.userId));
  }
  const topups = await prisma.topup.findMany({
    where: { userId: req.userId },
    orderBy: { createdAt: "desc" },
    take: 50
  });
  res.json(topups);
});

const createTopup = asyncHandler(async (req, res) => {
  const data = validateBody(createTopupSchema, req.body);
  const phone = data.phone || data.phoneNumber;
  const provider = data.provider || "VIETTEL";

  if (!isDemoSession(req)) return payLive(req, res, data, { work: (tx, ctx) => simulated.topup(tx, ctx, { ...data, phone }) });

  res.set("X-NeoViet-Mode", "demo");
  return res.status(201).json({
    id: `topup-demo-${Date.now()}`,
    userId: req.userId,
    accountId: data.accountId || "acc-main-001",
    phone,
    amount: data.amount,
    provider,
    status: "SUCCESS",
    createdAt: new Date().toISOString(),
    mode: "demo", simulated: true, label: "Mô phỏng"
  });
});

// ==================== E-WALLET ====================
const getEwalletTransactions = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoEwalletTransactions(req.userId));
  }
  const txs = await prisma.ewalletTransaction.findMany({
    where: { userId: req.userId },
    orderBy: { createdAt: "desc" },
    take: 50
  });
  res.json(txs);
});

const createEwalletTransaction = asyncHandler(async (req, res) => {
  const data = validateBody(createEwalletSchema, req.body);
  const resolvedWallet = data.toWallet || `VNPAY-E (${data.action})`;

  if (!isDemoSession(req)) return payLive(req, res, data, { work: (tx, ctx) => simulated.walletMove(tx, ctx, data) });

  res.set("X-NeoViet-Mode", "demo");
  const accounts = getDemoAccounts(req.userId);
  const payer = data.action === "WITHDRAW" ? accounts.find((a) => a.type === "WALLET") : accounts.find((a) => a.id === demoAccountId(data.accountId)) || accounts[0];
  if (data.amount > payer.balance) throw httpError(400, "Insufficient balance");
  return res.status(201).json({
    id: `ewallet-demo-${Date.now()}`,
    userId: req.userId,
    fromAccountId: data.accountId || "acc-main-001",
    toWallet: resolvedWallet,
    amount: data.amount,
    status: "SUCCESS",
    createdAt: new Date().toISOString(),
    mode: "demo", simulated: true, label: "Mô phỏng"
  });
});

// ==================== QR PAY ====================
const getQrPayTransactions = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoQrPayTransactions(req.userId));
  }
  const txs = await prisma.qrPayTransaction.findMany({
    where: { userId: req.userId },
    orderBy: { createdAt: "desc" },
    take: 50
  });
  res.json(txs);
});

const createQrPayTransaction = asyncHandler(async (req, res) => {
  const data = validateBody(createQrPaySchema, req.body);
  const resolvedQrData = data.qrData || data.qrContent;

  if (!isDemoSession(req)) return payLive(req, res, data, { work: (tx, ctx) => simulated.qrPay(tx, ctx, { ...data, qrData: resolvedQrData }) });

  res.set("X-NeoViet-Mode", "demo");
  return res.status(201).json({
    id: `qr-demo-${Date.now()}`,
    userId: req.userId,
    accountId: data.accountId || "acc-main-001",
    qrData: resolvedQrData,
    amount: data.amount,
    merchantName: data.merchantName || "VietQR Merchant",
    status: "SUCCESS",
    createdAt: new Date().toISOString(),
    mode: "demo", simulated: true, label: "Mô phỏng"
  });
});

// ==================== SCHEDULED PAYMENTS ====================
const getScheduledPayments = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoScheduledPayments(req.userId));
  }
  const payments = await prisma.scheduledPayment.findMany({
    where: { userId: req.userId },
    include: { runs: { orderBy: { dueAt: "desc" }, take: 1 } }, // the result of the last due date
    orderBy: [{ isActive: "desc" }, { nextRunAt: "asc" }]
  });
  res.json(payments);
});

const createScheduledPayment = asyncHandler(async (req, res) => {
  const data = validateBody(createScheduledPaymentSchema, req.body);
  const nextRunAt = data.nextRunAt || new Date();

  if (await answersFromSamples(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `sched-demo-${Date.now()}`,
      userId: req.userId,
      accountId: data.accountId,
      type: data.type,
      recipient: data.recipient,
      amount: data.amount,
      frequency: data.frequency || "ONCE",
      nextRunAt: nextRunAt.toISOString(),
      isActive: true,
      createdAt: now,
      mode: "demo"
    });
  }

  await payLive(req, res, data, { work: (tx, ctx) => schedules.createSchedule(tx, ctx, data) });
  if (nextRunAt <= new Date()) outboxKick.kickDispatch({ prisma }); // due today: do not wait for the next minute
});

/** Dates that passed during a pause are not paid afterwards: running again starts at the next one. */
function resume(payment, change, now) {
  const due = change.nextRunAt || new Date(payment.nextRunAt);
  if (change.nextRunAt || payment.isActive || !(due <= now)) return;
  const next = schedules.nextRun(due, change.frequency || payment.frequency, payment.dayOfMonth, now);
  if (!next) throw httpError(409, "Khoản này chỉ trả một lần và đã qua ngày. Bạn tạo khoản mới.");
  change.nextRunAt = next;
}

const updateScheduledPayment = asyncHandler(async (req, res) => {
  const data = validateBody(updateScheduledPaymentSchema, req.body, { requireNonEmpty: true });

  const updatePayload = {};
  if (data.accountId !== undefined) updatePayload.accountId = data.accountId;
  if (data.type !== undefined) updatePayload.type = data.type;
  if (data.recipient !== undefined) updatePayload.recipient = data.recipient;
  if (data.amount !== undefined) updatePayload.amount = data.amount;
  if (data.frequency !== undefined) updatePayload.frequency = data.frequency;
  if (data.nextRunAt !== undefined) updatePayload.nextRunAt = data.nextRunAt;
  if (data.isActive !== undefined) updatePayload.isActive = data.isActive;

  if (await answersFromSamples(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = findDemo(getDemoScheduledPayments(req.userId), req.params.id, "Scheduled payment not found");
    return res.json({ ...base, ...updatePayload, mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  if (updatePayload.accountId) {
    await assertAccountOwnership(updatePayload.accountId, req.userId);
  }

  const now = new Date();
  const change = schedules.checkSchedule(updatePayload, now);
  if (change.recipient !== undefined) change.recipient = schedules.storedRecipient(change.type || payment.type, change.recipient);
  if (change.isActive) resume(payment, change, now);
  res.json(await prisma.scheduledPayment.update({ where: { id: payment.id }, data: change }));
});

const deleteScheduledPayment = asyncHandler(async (req, res) => {
  if (await answersFromSamples(req)) {
    res.set("X-NeoViet-Mode", "demo");
    findDemo(getDemoScheduledPayments(req.userId), req.params.id, "Scheduled payment not found");
    return res.json({ message: "Scheduled payment deleted", mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  await prisma.scheduledPayment.delete({ where: { id: payment.id } });
  res.json({ message: "Scheduled payment deleted" });
});

const toggleScheduledPayment = asyncHandler(async (req, res) => {
  validateBody(emptyBodySchema, req.body);

  if (await answersFromSamples(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = findDemo(getDemoScheduledPayments(req.userId), req.params.id, "Scheduled payment not found");
    return res.json({ ...base, isActive: !base.isActive, mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  const change = { isActive: !payment.isActive };
  if (change.isActive) resume(payment, change, new Date());
  res.json(await prisma.scheduledPayment.update({ where: { id: payment.id }, data: change }));
});

// ==================== BILL PAY ====================
const payBill = asyncHandler(async (req, res) => {
  const data = validateBody(payBillSchema, req.body);
  const { billId, accountId, billerCode, customerCode, amount, recurring } = data;

  if (!isDemoSession(req)) {
    if (!billId) throw httpError(400, "Chọn hóa đơn cần trả.");
    return payLive(req, res, data, {
      statusCode: 200,
      work: async (tx, ctx) => {
        const bill = await simulated.payBill(tx, ctx, { billId, accountId, amount });
        return recurring ? { ...bill, ...(await schedules.scheduleBill(tx, ctx, bill)) } : bill;
      }
    });
  }

  res.set("X-NeoViet-Mode", "demo");
  const now = new Date().toISOString();
  const existing = billId ? findDemo(getDemoBills(req.userId), billId, "Bill not found") : null;
  return res.json({
    ...(existing || {
      id: `bill-demo-${Date.now()}`,
      userId: req.userId,
      name: `${billerCode} (${customerCode || "KH"})`,
      amount,
      category: "UTILITIES",
      dueDate: now,
      isRecurring: Boolean(recurring),
      createdAt: now
    }),
    status: "PAID",
    updatedAt: now,
    mode: "demo", simulated: true, label: "Mô phỏng"
  });
});

// ==================== SPLIT BILL SETTLE ====================
const settleSplitBill = asyncHandler(async (req, res) => {
  const { splitBillId } = validateBody(settleSplitBillSchema, req.body);

  if (!isDemoSession(req)) {
    await requireDatabase(req);
    return res.json(await changeSplitBill(prisma, req.userId, splitBillId, { all: true }));
  }

  res.set("X-NeoViet-Mode", "demo");
  const base = findDemo(getDemoSplitBills(req.userId), splitBillId, "Split bill not found");
  return res.json({ ...base, status: "SETTLED", updatedAt: new Date().toISOString(), mode: "demo", simulated: true, label: "Mô phỏng" });
});

module.exports = {
  getTopups, createTopup,
  getEwalletTransactions, createEwalletTransaction,
  getQrPayTransactions, createQrPayTransaction,
  getScheduledPayments, createScheduledPayment, updateScheduledPayment, deleteScheduledPayment, toggleScheduledPayment,
  payBill,
  settleSplitBill
};
