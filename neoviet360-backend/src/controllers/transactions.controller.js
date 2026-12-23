const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { validateBody, listTransactionsSchema } = require("../validation/schemas");
const { shouldUseDemoFallback, getDemoTransactions, findDemo } = require("../utils/dbHealth");

const getTransactions = asyncHandler(async (req, res) => {
  // An empty filter ("?category=") means no filter.
  const query = Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== ""));
  const { accountId, startDate, endDate, category, limit, offset } = validateBody(listTransactionsSchema, query);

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
      txs = txs.filter((t) => new Date(t.createdAt) >= startDate);
    }
    if (endDate) {
      txs = txs.filter((t) => new Date(t.createdAt) <= endDate);
    }
    return res.json(txs.slice(offset, offset + limit));
  }

  const where = { userId: req.userId };
  if (accountId) where.OR = [
    { fromAccountId: accountId },
    { toAccountId: accountId }
  ];
  if (startDate || endDate) {
    where.createdAt = {};
    if (startDate) where.createdAt.gte = startDate;
    if (endDate) where.createdAt.lte = endDate;
  }
  if (category) where.category = category;

  const transactions = await prisma.transaction.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], // the id keeps pages apart when times are equal
    take: limit,
    skip: offset
  });
  res.json(transactions);
});

const getTransaction = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const found = findDemo(getDemoTransactions(req.userId), req.params.id, "Transaction not found");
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
