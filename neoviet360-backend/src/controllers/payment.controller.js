const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const {
  shouldUseDemoFallback,
  getDemoTopups,
  getDemoEwalletTransactions,
  getDemoQrPayTransactions,
  getDemoScheduledPayments,
  getDemoBills,
  getDemoSplitBills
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

  if (await shouldUseDemoFallback(req)) {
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
      mode: "demo"
    });
  }

  await assertAccountOwnership(data.accountId, req.userId);

  const topup = await prisma.topup.create({
    data: {
      userId: req.userId,
      accountId: data.accountId || null,
      phone,
      amount: data.amount,
      provider,
      status: "SUCCESS"
    }
  });

  await prisma.transaction.create({
    data: {
      userId: req.userId,
      fromAccountId: data.accountId || null,
      amount: data.amount,
      category: "topup",
      description: `Nạp tiền điện thoại ${phone} - ${provider}`,
      type: "TOPUP",
      status: "COMPLETED"
    }
  });

  res.status(201).json(topup);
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

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.status(201).json({
      id: `ewallet-demo-${Date.now()}`,
      userId: req.userId,
      fromAccountId: data.accountId || "acc-main-001",
      toWallet: resolvedWallet,
      amount: data.amount,
      status: "SUCCESS",
      createdAt: new Date().toISOString(),
      mode: "demo"
    });
  }

  await assertAccountOwnership(data.accountId, req.userId);

  const tx = await prisma.ewalletTransaction.create({
    data: {
      userId: req.userId,
      fromAccountId: data.accountId || null,
      toWallet: resolvedWallet,
      amount: data.amount,
      status: "SUCCESS"
    }
  });

  await prisma.transaction.create({
    data: {
      userId: req.userId,
      fromAccountId: data.accountId || null,
      amount: data.amount,
      category: "ewallet",
      description: `Giao dịch ví điện tử ${resolvedWallet}`,
      type: "PAYMENT",
      status: "COMPLETED"
    }
  });

  res.status(201).json(tx);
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

  if (await shouldUseDemoFallback(req)) {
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
      mode: "demo"
    });
  }

  await assertAccountOwnership(data.accountId, req.userId);

  const tx = await prisma.qrPayTransaction.create({
    data: {
      userId: req.userId,
      accountId: data.accountId || null,
      qrData: resolvedQrData,
      amount: data.amount,
      merchantName: data.merchantName || null,
      status: "SUCCESS"
    }
  });

  await prisma.transaction.create({
    data: {
      userId: req.userId,
      fromAccountId: data.accountId || null,
      amount: data.amount,
      category: "qrpay",
      description: data.merchantName ? `Thanh toán QR tại ${data.merchantName}` : "Thanh toán QR",
      type: "PAYMENT",
      status: "COMPLETED"
    }
  });

  res.status(201).json(tx);
});

// ==================== SCHEDULED PAYMENTS ====================
const getScheduledPayments = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoScheduledPayments(req.userId));
  }
  const payments = await prisma.scheduledPayment.findMany({
    where: { userId: req.userId },
    orderBy: { nextRunAt: "asc" }
  });
  res.json(payments);
});

const createScheduledPayment = asyncHandler(async (req, res) => {
  const data = validateBody(createScheduledPaymentSchema, req.body);
  const nextRunAt = data.nextRunAt || new Date();

  if (await shouldUseDemoFallback(req)) {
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

  await assertAccountOwnership(data.accountId, req.userId);

  const payment = await prisma.scheduledPayment.create({
    data: {
      userId: req.userId,
      accountId: data.accountId,
      type: data.type,
      recipient: data.recipient,
      amount: data.amount,
      frequency: data.frequency || "ONCE",
      nextRunAt,
      isActive: true
    }
  });

  res.status(201).json(payment);
});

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

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = getDemoScheduledPayments(req.userId).find((p) => p.id === req.params.id) || getDemoScheduledPayments(req.userId)[0];
    return res.json({ ...base, ...updatePayload, mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  if (updatePayload.accountId) {
    await assertAccountOwnership(updatePayload.accountId, req.userId);
  }

  res.json(await prisma.scheduledPayment.update({
    where: { id: payment.id },
    data: updatePayload
  }));
});

const deleteScheduledPayment = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json({ message: "Scheduled payment deleted", mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  await prisma.scheduledPayment.delete({ where: { id: payment.id } });
  res.json({ message: "Scheduled payment deleted" });
});

const toggleScheduledPayment = asyncHandler(async (req, res) => {
  validateBody(emptyBodySchema, req.body);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = getDemoScheduledPayments(req.userId).find((p) => p.id === req.params.id) || getDemoScheduledPayments(req.userId)[0];
    return res.json({ ...base, isActive: !base.isActive, mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  res.json(await prisma.scheduledPayment.update({
    where: { id: payment.id },
    data: { isActive: !payment.isActive }
  }));
});

// ==================== BILL PAY ====================
const payBill = asyncHandler(async (req, res) => {
  const data = validateBody(payBillSchema, req.body);
  const { billId, accountId, billerCode, customerCode, amount, recurring } = data;

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    const existing = billId ? getDemoBills(req.userId).find((b) => b.id === billId) : null;
    return res.json({
      ...(existing || {
        id: billId || `bill-demo-${Date.now()}`,
        userId: req.userId,
        name: billerCode ? `${billerCode} (${customerCode || "KH"})` : "Hóa đơn dịch vụ",
        amount: amount || 1250000,
        category: "UTILITIES",
        dueDate: now,
        isRecurring: Boolean(recurring),
        createdAt: now
      }),
      status: "PAID",
      updatedAt: now,
      mode: "demo"
    });
  }

  await assertAccountOwnership(accountId, req.userId);

  if (!billId && billerCode && amount) {
    const bill = await prisma.bill.create({
      data: {
        userId: req.userId,
        name: `${billerCode} (${customerCode || "KH"})`,
        amount,
        category: "UTILITIES",
        dueDate: new Date(),
        isRecurring: Boolean(recurring),
        status: "PAID"
      }
    });

    await prisma.transaction.create({
      data: {
        userId: req.userId,
        fromAccountId: accountId || null,
        amount,
        category: "UTILITIES",
        description: `Thanh toán hóa đơn: ${bill.name}`,
        type: "PAYMENT",
        status: "COMPLETED"
      }
    });

    return res.status(201).json(bill);
  }

  const bill = await prisma.bill.findUnique({ where: { id: billId } });
  if (!bill || bill.userId !== req.userId) throw httpError(404, "Bill not found");
  if (bill.status === "PAID") throw httpError(400, "Bill already paid");

  const updatedBill = await prisma.bill.update({
    where: { id: bill.id },
    data: { status: "PAID" }
  });

  await prisma.transaction.create({
    data: {
      userId: req.userId,
      fromAccountId: accountId || null,
      amount: Number(bill.amount),
      category: bill.category,
      description: `Thanh toán hóa đơn: ${bill.name}`,
      type: "PAYMENT",
      status: "COMPLETED"
    }
  });

  res.json(updatedBill);
});

// ==================== SPLIT BILL SETTLE ====================
const settleSplitBill = asyncHandler(async (req, res) => {
  const { splitBillId, accountId } = validateBody(settleSplitBillSchema, req.body);

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = getDemoSplitBills(req.userId).find((s) => s.id === splitBillId) || getDemoSplitBills(req.userId)[0];
    return res.json({ ...base, status: "SETTLED", updatedAt: new Date().toISOString(), mode: "demo" });
  }

  await assertAccountOwnership(accountId, req.userId);

  const splitBill = await prisma.splitBill.findUnique({ where: { id: splitBillId } });
  if (!splitBill || splitBill.creatorId !== req.userId) throw httpError(404, "Split bill not found");

  const updated = await prisma.splitBill.update({
    where: { id: splitBill.id },
    data: { status: "SETTLED" }
  });

  await prisma.transaction.create({
    data: {
      userId: req.userId,
      fromAccountId: accountId || null,
      amount: Number(splitBill.totalAmount),
      category: "splitbill",
      description: `Thanh toán chia bill: ${splitBill.title}`,
      type: "PAYMENT",
      status: "COMPLETED"
    }
  });

  res.json(updated);
});

module.exports = {
  getTopups, createTopup,
  getEwalletTransactions, createEwalletTransaction,
  getQrPayTransactions, createQrPayTransaction,
  getScheduledPayments, createScheduledPayment, updateScheduledPayment, deleteScheduledPayment, toggleScheduledPayment,
  payBill,
  settleSplitBill
};
