const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { shouldUseDemoFallback, getDemoTransactions } = require("../utils/dbHealth");

const getTransactions = asyncHandler(async (req, res) => {
  const { accountId, startDate, endDate, category, limit = 50, offset = 0 } = req.query;

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    let txs = getDemoTransactions(req.userId);
    if (accountId) {
      txs = txs.filter((t) => t.fromAccountId === accountId || t.toAccountId === accountId);
    }
    if (category) {
      txs = txs.filter((t) => t.category === category);
    }
    if (startDate) {
      const start = new Date(startDate).getTime();
      txs = txs.filter((t) => new Date(t.createdAt).getTime() >= start);
    }
    if (endDate) {
      const end = new Date(endDate).getTime();
      txs = txs.filter((t) => new Date(t.createdAt).getTime() <= end);
    }
    const skip = parseInt(offset, 10) || 0;
    const take = parseInt(limit, 10) || 50;
    return res.json(txs.slice(skip, skip + take));
  }

  const where = { userId: req.userId };
  if (accountId) where.OR = [
    { fromAccountId: accountId },
    { toAccountId: accountId }
  ];
  if (startDate || endDate) {
    where.createdAt = {};
    if (startDate) where.createdAt.gte = new Date(startDate);
    if (endDate) where.createdAt.lte = new Date(endDate);
  }
  if (category) where.category = category;

  const transactions = await prisma.transaction.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: parseInt(limit, 10),
    skip: parseInt(offset, 10)
  });
  res.json(transactions);
});

const getTransaction = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const txs = getDemoTransactions(req.userId);
    const found = txs.find((t) => t.id === req.params.id) || txs[0];
    return res.json({ ...found, mode: "demo" });
  }

  const transaction = await prisma.transaction.findUnique({
    where: { id: req.params.id }
  });
  if (!transaction || transaction.userId !== req.userId) throw httpError(404, "Transaction not found");
  res.json(transaction);
});

module.exports = {
  getTransactions,
  getTransaction
};
