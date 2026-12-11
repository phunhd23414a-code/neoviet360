const { Prisma } = require("@prisma/client");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { shouldUseDemoFallback } = require("../utils/dbHealth");
const { validateBody, transferSchema } = require("../validation/schemas");

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 1000;
const memoryIdempotencyStore = new Map();

function _resetIdempotencyCache() {
  memoryIdempotencyStore.clear();
}

function isIdempotencyTableMissing(err) {
  if (!err) return false;
  if (err.code === "P2021" || err.code === "P2022") return true;
  const msg = String(err.message || "");
  return /idempotency_keys.*does not exist|42P01|no such table/i.test(msg);
}

function getMemoryIdempotency(cacheKey) {
  const entry = memoryIdempotencyStore.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > IDEMPOTENCY_TTL_MS) {
    memoryIdempotencyStore.delete(cacheKey);
    return null;
  }
  return entry;
}

function setMemoryIdempotency(cacheKey, statusCode, responseBody) {
  if (memoryIdempotencyStore.size >= IDEMPOTENCY_MAX_ENTRIES) {
    const oldestKey = memoryIdempotencyStore.keys().next().value;
    if (oldestKey !== undefined) memoryIdempotencyStore.delete(oldestKey);
  }
  memoryIdempotencyStore.set(cacheKey, {
    statusCode,
    responseBody,
    createdAt: Date.now()
  });
}

function extractIdempotencyKey(req) {
  const raw = req.headers["idempotency-key"];
  if (raw === undefined) return null;
  const key = String(raw).trim();
  if (!key || key.length > 128) {
    throw httpError(400, "Idempotency-Key header must be 1 to 128 characters");
  }
  return key;
}

function serializeTransaction(txObj) {
  return JSON.parse(
    JSON.stringify(txObj, (_k, value) => {
      if (value instanceof Prisma.Decimal) return value.toString();
      return value;
    })
  );
}

const transfer = asyncHandler(async (req, res) => {
  const data = validateBody(transferSchema, req.body);
  const { fromAccountId, toAccountId, toAccountNumber, description, category } = data;
  const amountDecimal = new Prisma.Decimal(data.amount);

  if (amountDecimal.lte(0)) {
    throw httpError(400, "Amount must be positive");
  }
  if (toAccountId && toAccountId === fromAccountId) {
    throw httpError(400, "Cannot transfer to the same account");
  }

  const idempotencyKey = extractIdempotencyKey(req);
  const cacheKey = idempotencyKey ? `${req.userId}:${idempotencyKey}` : null;

  if (await shouldUseDemoFallback(req)) {
    if (cacheKey) {
      const cached = getMemoryIdempotency(cacheKey);
      if (cached) {
        res.set("X-NeoViet-Mode", "demo");
        res.set("Idempotency-Replayed", "true");
        return res.status(cached.statusCode).json(cached.responseBody);
      }
    }

    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    const demoTx = {
      id: `tx-demo-transfer-${Date.now()}`,
      userId: req.userId,
      fromAccountId,
      toAccountId: toAccountId || `ext-${toAccountNumber}`,
      amount: Number(amountDecimal.toFixed(2)),
      currency: "VND",
      category: category || "TRANSFER",
      description: description || `Chuyển tiền đến ${toAccountNumber || toAccountId}`,
      type: "TRANSFER",
      status: "COMPLETED",
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    };
    if (cacheKey) {
      setMemoryIdempotency(cacheKey, 201, demoTx);
    }
    return res.status(201).json(demoTx);
  }

  // Pre-check idempotency outside $transaction so a missing table never aborts a PG transaction
  let useDbIdempotency = Boolean(idempotencyKey && prisma.idempotencyKey);
  if (idempotencyKey) {
    if (useDbIdempotency) {
      try {
        const existing = await prisma.idempotencyKey.findUnique({
          where: { userId_key: { userId: req.userId, key: idempotencyKey } }
        });
        if (existing) {
          res.set("Idempotency-Replayed", "true");
          return res.status(existing.statusCode || 201).json(existing.responseBody);
        }
      } catch (err) {
        if (isIdempotencyTableMissing(err)) {
          useDbIdempotency = false;
        } else {
          throw err;
        }
      }
    }

    if (!useDbIdempotency) {
      const memExisting = getMemoryIdempotency(cacheKey);
      if (memExisting) {
        res.set("Idempotency-Replayed", "true");
        return res.status(memExisting.statusCode).json(memExisting.responseBody);
      }
    }
  }

  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      const from = await tx.account.findUnique({ where: { id: fromAccountId } });
      if (!from || from.userId !== req.userId) {
        throw httpError(404, "Source account not found");
      }

      const to = toAccountId
        ? await tx.account.findUnique({ where: { id: toAccountId } })
        : await tx.account.findFirst({ where: { accountNumber: toAccountNumber } });
      if (!to) {
        throw httpError(404, "Destination account not found");
      }

      if (to.id === from.id) {
        throw httpError(400, "Cannot transfer to the same account");
      }

      const fromCurrency = String(from.currency || "VND").toUpperCase();
      const toCurrency = String(to.currency || "VND").toUpperCase();
      if (fromCurrency !== toCurrency) {
        throw httpError(
          422,
          `Cross-currency transfer is not supported (${fromCurrency} to ${toCurrency})`
        );
      }

      // Atomic conditional debit: verifies ownership and balance >= amount in a single SQL UPDATE
      const debit = await tx.account.updateMany({
        where: {
          id: from.id,
          userId: req.userId,
          balance: { gte: amountDecimal }
        },
        data: {
          balance: { decrement: amountDecimal }
        }
      });
      if (debit.count !== 1) {
        throw httpError(400, "Insufficient balance");
      }

      await tx.account.update({
        where: { id: to.id },
        data: { balance: { increment: amountDecimal } }
      });

      const transaction = await tx.transaction.create({
        data: {
          userId: req.userId,
          fromAccountId: from.id,
          toAccountId: to.id,
          amount: amountDecimal,
          currency: fromCurrency,
          category: category || "TRANSFER",
          description: description || "Transfer",
          type: "TRANSFER",
          status: "COMPLETED"
        }
      });

      const rewardPoints = amountDecimal.div(1000).floor().toNumber();
      if (rewardPoints > 0) {
        await tx.reward.create({
          data: {
            userId: req.userId,
            transactionId: transaction.id,
            points: rewardPoints,
            type: "EARN",
            description: `Transfer reward: ${rewardPoints} NeoPoints`
          }
        });
      }

      const budgets = await tx.budget.findMany({
        where: { userId: req.userId, category: category || "TRANSFER" }
      });
      for (const budget of budgets) {
        const spent = await tx.transaction.aggregate({
          where: {
            userId: req.userId,
            category: budget.category,
            createdAt: { gte: budget.startDate, lte: budget.endDate || new Date() }
          },
          _sum: { amount: true }
        });
        const totalSpent = new Prisma.Decimal(spent._sum.amount || 0);
        const limitDec = new Prisma.Decimal(budget.limitAmount);
        if (totalSpent.gt(limitDec)) {
          await tx.notification.create({
            data: {
              userId: req.userId,
              type: "BUDGET",
              title: "Budget Exceeded",
              message: `You have exceeded your ${budget.category} budget of ${Number(limitDec.toFixed(2)).toLocaleString()} ${fromCurrency}`
            }
          });
        }
      }

      if (useDbIdempotency && tx.idempotencyKey) {
        await tx.idempotencyKey.create({
          data: {
            key: idempotencyKey,
            userId: req.userId,
            method: req.method,
            path: req.baseUrl || "/api/transfer",
            statusCode: 201,
            responseBody: serializeTransaction(transaction)
          }
        });
      }

      return transaction;
    });
  } catch (err) {
    // Handle concurrent duplicate Idempotency-Key race cleanly by returning committed response
    if (useDbIdempotency && err && err.code === "P2002" && prisma.idempotencyKey) {
      const existing = await prisma.idempotencyKey.findUnique({
        where: { userId_key: { userId: req.userId, key: idempotencyKey } }
      });
      if (existing) {
        res.set("Idempotency-Replayed", "true");
        return res.status(existing.statusCode || 201).json(existing.responseBody);
      }
    }
    throw err;
  }

  if (cacheKey && !useDbIdempotency) {
    setMemoryIdempotency(cacheKey, 201, serializeTransaction(result));
  }

  res.status(201).json(result);
});

module.exports = { transfer, _resetIdempotencyCache };
