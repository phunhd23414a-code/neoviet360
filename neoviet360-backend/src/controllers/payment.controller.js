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
  const { phone, amount, accountId, provider } = req.body;
  if (!phone || !amount) throw httpError(400, "phone and amount are required");

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.status(201).json({
      id: `topup-demo-${Date.now()}`,
      userId: req.userId,
      accountId: accountId || "acc-main-001",
      phone,
      amount: parseFloat(amount),
      provider: provider || "VIETTEL",
      status: "SUCCESS",
      createdAt: new Date().toISOString(),
      mode: "demo"
    });
  }

  const topup = await prisma.topup.create({
    data: {
      userId: req.userId,
      accountId: accountId || null,
      phone,
      amount: parseFloat(amount),
      provider: provider || "VIETTEL",
      status: "SUCCESS"
    }
  });

  await prisma.transaction.create({
    data: {
      userId: req.userId,
      fromAccountId: accountId || null,
      amount: parseFloat(amount),
      category: "topup",
      description: `Nạp tiền điện thoại ${phone} - ${provider || "VIETTEL"}`,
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
  const { toWallet, action, amount, accountId } = req.body;
  const resolvedWallet = toWallet || (action ? `VNPAY-E (${action})` : null);
  if (!resolvedWallet || !amount) throw httpError(400, "toWallet and amount are required");

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.status(201).json({
      id: `ewallet-demo-${Date.now()}`,
      userId: req.userId,
      fromAccountId: accountId || "acc-main-001",
      toWallet: resolvedWallet,
      amount: parseFloat(amount),
      status: "SUCCESS",
      createdAt: new Date().toISOString(),
      mode: "demo"
    });
  }

  const tx = await prisma.ewalletTransaction.create({
    data: {
      userId: req.userId,
      fromAccountId: accountId || null,
      toWallet: resolvedWallet,
      amount: parseFloat(amount),
      status: "SUCCESS"
    }
  });

  await prisma.transaction.create({
    data: {
      userId: req.userId,
      fromAccountId: accountId || null,
      amount: parseFloat(amount),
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
  const { qrData, qrContent, amount, accountId, merchantName } = req.body;
  const resolvedQrData = qrData || qrContent;
  if (!resolvedQrData || !amount) throw httpError(400, "qrData and amount are required");

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.status(201).json({
      id: `qr-demo-${Date.now()}`,
      userId: req.userId,
      accountId: accountId || "acc-main-001",
      qrData: resolvedQrData,
      amount: parseFloat(amount),
      merchantName: merchantName || "VietQR Merchant",
      status: "SUCCESS",
      createdAt: new Date().toISOString(),
      mode: "demo"
    });
  }

  const tx = await prisma.qrPayTransaction.create({
    data: {
      userId: req.userId,
      accountId: accountId || null,
      qrData: resolvedQrData,
      amount: parseFloat(amount),
      merchantName: merchantName || null,
      status: "SUCCESS"
    }
  });

  await prisma.transaction.create({
    data: {
      userId: req.userId,
      fromAccountId: accountId || null,
      amount: parseFloat(amount),
      category: "qrpay",
      description: merchantName ? `Thanh toán QR tại ${merchantName}` : "Thanh toán QR",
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
  const { accountId, type, recipient, amount, frequency, nextRunAt } = req.body;
  if (!accountId || !type || !recipient || !amount) {
    throw httpError(400, "accountId, type, recipient, and amount are required");
  }

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `sched-demo-${Date.now()}`,
      userId: req.userId,
      accountId,
      type,
      recipient,
      amount: parseFloat(amount),
      frequency: frequency || "ONCE",
      nextRunAt: nextRunAt || now,
      isActive: true,
      createdAt: now,
      mode: "demo"
    });
  }

  const payment = await prisma.scheduledPayment.create({
    data: {
      userId: req.userId,
      accountId,
      type,
      recipient,
      amount: parseFloat(amount),
      frequency: frequency || "ONCE",
      nextRunAt: nextRunAt ? new Date(nextRunAt) : new Date()
    }
  });

  res.status(201).json(payment);
});

const updateScheduledPayment = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = getDemoScheduledPayments(req.userId).find((p) => p.id === req.params.id) || getDemoScheduledPayments(req.userId)[0];
    return res.json({ ...base, ...req.body, mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  res.json(await prisma.scheduledPayment.update({
    where: { id: req.params.id },
    data: req.body
  }));
});

const deleteScheduledPayment = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json({ message: "Scheduled payment deleted", mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  await prisma.scheduledPayment.delete({ where: { id: req.params.id } });
  res.json({ message: "Scheduled payment deleted" });
});

const toggleScheduledPayment = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = getDemoScheduledPayments(req.userId).find((p) => p.id === req.params.id) || getDemoScheduledPayments(req.userId)[0];
    return res.json({ ...base, isActive: !base.isActive, mode: "demo" });
  }
  const payment = await prisma.scheduledPayment.findUnique({ where: { id: req.params.id } });
  if (!payment || payment.userId !== req.userId) throw httpError(404, "Scheduled payment not found");

  res.json(await prisma.scheduledPayment.update({
    where: { id: req.params.id },
    data: { isActive: !payment.isActive }
  }));
});

// ==================== BILL PAY ====================
const payBill = asyncHandler(async (req, res) => {
  const { billId, accountId, billerCode, customerCode, amount, recurring } = req.body;

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    const existing = billId ? getDemoBills(req.userId).find((b) => b.id === billId) : null;
    return res.json({
      ...(existing || {
        id: billId || `bill-demo-${Date.now()}`,
        userId: req.userId,
        name: billerCode ? `${billerCode} (${customerCode || "KH"})` : "Hóa đơn dịch vụ",
        amount: parseFloat(amount) || 1250000,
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

  if (!billId && billerCode && amount) {
    const bill = await prisma.bill.create({
      data: {
        userId: req.userId,
        name: `${billerCode} (${customerCode || "KH"})`,
        amount: parseFloat(amount),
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
        amount: parseFloat(amount),
        category: "UTILITIES",
        description: `Thanh toán hóa đơn: ${bill.name}`,
        type: "PAYMENT",
        status: "COMPLETED"
      }
    });

    return res.status(201).json(bill);
  }

  if (!billId) throw httpError(400, "billId is required");

  const bill = await prisma.bill.findUnique({ where: { id: billId } });
  if (!bill || bill.userId !== req.userId) throw httpError(404, "Bill not found");
  if (bill.status === "PAID") throw httpError(400, "Bill already paid");

  const updatedBill = await prisma.bill.update({
    where: { id: billId },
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
  const { splitBillId, accountId } = req.body;
  if (!splitBillId) throw httpError(400, "splitBillId is required");

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = getDemoSplitBills(req.userId).find((s) => s.id === splitBillId) || getDemoSplitBills(req.userId)[0];
    return res.json({ ...base, status: "SETTLED", updatedAt: new Date().toISOString(), mode: "demo" });
  }

  const splitBill = await prisma.splitBill.findUnique({ where: { id: splitBillId } });
  if (!splitBill || splitBill.creatorId !== req.userId) throw httpError(404, "Split bill not found");

  const updated = await prisma.splitBill.update({
    where: { id: splitBillId },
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
