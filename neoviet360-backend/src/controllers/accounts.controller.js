const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { shouldUseDemoFallback, getDemoAccounts } = require("../utils/dbHealth");

const getAccounts = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoAccounts(req.userId));
  }
  const accounts = await prisma.account.findMany({
    where: { userId: req.userId },
    orderBy: { createdAt: "asc" }
  });
  res.json(accounts);
});

const getAccount = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const accounts = getDemoAccounts(req.userId);
    const found = accounts.find((a) => a.id === req.params.id) || accounts[0];
    return res.json({ ...found, mode: "demo" });
  }
  const account = await prisma.account.findUnique({
    where: { id: req.params.id }
  });
  if (!account || account.userId !== req.userId) throw httpError(404, "Account not found");
  res.json(account);
});

const createAccount = asyncHandler(async (req, res) => {
  const { type, name, accountNumber, currency } = req.body;
  if (!name || !accountNumber) throw httpError(400, "Name and accountNumber are required");

  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    return res.status(201).json({
      id: `acc-demo-${Date.now()}`,
      userId: req.userId,
      type: type || "CHECKING",
      name,
      balance: 0,
      accountNumber,
      currency: currency || "VND",
      isDefault: false,
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    });
  }

  const account = await prisma.account.create({
    data: {
      userId: req.userId,
      type: type || "CHECKING",
      name,
      accountNumber,
      currency: currency || "VND",
      isDefault: false
    }
  });
  res.status(201).json(account);
});

const updateAccount = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    const base = getDemoAccounts(req.userId).find((a) => a.id === req.params.id) || getDemoAccounts(req.userId)[0];
    return res.json({ ...base, ...req.body, updatedAt: new Date().toISOString(), mode: "demo" });
  }

  const account = await prisma.account.findUnique({
    where: { id: req.params.id }
  });
  if (!account || account.userId !== req.userId) throw httpError(404, "Account not found");

  const updated = await prisma.account.update({
    where: { id: req.params.id },
    data: req.body
  });
  res.json(updated);
});

module.exports = {
  getAccounts,
  getAccount,
  createAccount,
  updateAccount
};
