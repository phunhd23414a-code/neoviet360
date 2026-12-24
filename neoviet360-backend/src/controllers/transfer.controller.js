const outboxKick = require("../outbox/kick");
const { fromPrisma } = require("../outbox/outbox");
const { enqueueTransfer: enqueueAmlTransfer } = require("../outbox/aml");
const { Prisma } = require("@prisma/client");
const prisma = require("../config/prisma");
const { getPrismaTransactionOptions } = require("../utils/prismaTx");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { budgetWindow, spendingWhere, budgetLabel } = require("../utils/budgetSpending");
const { shouldUseDemoFallback, getDemoAccounts, demoAccountId, findDemo } = require("../utils/dbHealth");
const { validateBody, transferSchema } = require("../validation/schemas");
const { verifyStepUpToken } = require("./auth.controller");
const {
  extractIdempotencyKey,
  computeRequestHash,
  serializeJsonSafe,
  getMemoryIdempotency,
  setMemoryIdempotency,
  assertMatchingHash,
  lookupIdempotency,
  saveIdempotencyInTx,
  resolveIdempotencyRace,
  _resetIdempotencyCache
} = require("../utils/idempotency");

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

  const idempotencyKey = extractIdempotencyKey(req, { required: true });
  const routePath = req.baseUrl || "/api/transfer";
  const requestHash = idempotencyKey ? computeRequestHash(req.method, routePath, data) : null;

  if (await shouldUseDemoFallback(req)) {
    // The demo fallback answers 201 without moving money. A real (live) session must never get that
    // during a database outage: it would read as a completed transfer.
    if (req.isMockToken === false) {
      throw httpError(503, "Cơ sở dữ liệu tạm thời không khả dụng; giao dịch chưa được thực hiện. Vui lòng thử lại sau.");
    }
    if (idempotencyKey) {
      const cached = getMemoryIdempotency(req.userId, idempotencyKey);
      if (cached) {
        assertMatchingHash(cached.requestHash, requestHash);
        res.set("X-NeoViet-Mode", "demo");
        res.set("Idempotency-Replayed", "true");
        return res.status(cached.statusCode).json(cached.responseBody);
      }
    }

    // Nothing moves, but the answer follows the same rules as a real transfer.
    const accounts = getDemoAccounts(req.userId);
    const from = findDemo(accounts, demoAccountId(fromAccountId), "Source account not found");
    const to = toAccountId
      ? findDemo(accounts, demoAccountId(toAccountId), "Destination account not found")
      : accounts.find((a) => a.accountNumber === toAccountNumber);
    if (to?.id === from.id) throw httpError(400, "Cannot transfer to the same account");
    if (from.currency !== (to?.currency || "VND")) {
      throw httpError(422, `Cross-currency transfer is not supported (${from.currency} to ${to?.currency || "VND"})`);
    }
    if (amountDecimal.gt(from.balance)) throw httpError(400, "Insufficient balance");

    res.set("X-NeoViet-Mode", "demo");
    const now = new Date().toISOString();
    const demoTx = {
      id: `tx-demo-transfer-${Date.now()}`,
      userId: req.userId,
      fromAccountId,
      toAccountId: toAccountId || `ext-${toAccountNumber}`,
      amount: Number(amountDecimal.toFixed(2)),
      currency: from.currency,
      category: category || "TRANSFER",
      description: description || `Chuyển tiền đến ${toAccountNumber || toAccountId}`,
      type: "TRANSFER",
      status: "COMPLETED",
      createdAt: now,
      updatedAt: now,
      mode: "demo"
    };
    if (idempotencyKey) {
      setMemoryIdempotency(req.userId, idempotencyKey, requestHash, 201, demoTx);
    }
    return res.status(201).json(demoTx);
  }

  // Enforce 5-minute signed step-up token for live sessions whose user has a local password.
  // OAuth users without a passwordHash use plain confirmation; demo sessions returned above.
  if (req.user && req.user.passwordHash) {
    const stepUpToken = req.headers["x-step-up-token"];
    verifyStepUpToken(stepUpToken, { userId: req.userId, purpose: "transfer" });
  }

  // Pre-check idempotency outside $transaction so a missing table never aborts a PG transaction
  const idemCheck = await lookupIdempotency({
    prisma,
    scopeUserId: req.userId,
    key: idempotencyKey,
    requestHash
  });
  if (idemCheck.hit) {
    res.set("Idempotency-Replayed", "true");
    return res.status(idemCheck.statusCode).json(idemCheck.responseBody);
  }
  const useDbIdempotency = idemCheck.useDb;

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

      // The receiver's own row, or their balance would rise with nothing in the history to explain it.
      if (to.userId !== req.userId) {
        const sender = (req.user && req.user.name) || "khách hàng NeoViet";
        await tx.transaction.create({
          data: {
            userId: to.userId,
            toAccountId: to.id,
            amount: amountDecimal,
            currency: fromCurrency,
            category: "TRANSFER",
            description: `Nhận từ ${sender}${description ? `: ${description}` : ""}`,
            type: "INCOME",
            status: "COMPLETED"
          }
        });
      }

      // AML monitoring event, committed with the transfer itself (transactional outbox). Delivery happens
      // later in the dispatcher, so the AML service can never block or slow a transfer.
      await enqueueAmlTransfer(fromPrisma(tx), { transaction, from, to });

      // Money between one's own accounts earns nothing, or points could be made by moving it back and forth.
      const rewardPoints = to.userId === req.userId ? 0 : amountDecimal.div(1000).floor().toNumber();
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

      // Limits are in đồng, and money moved to one's own account is not spent.
      const countsAsSpending = fromCurrency === "VND" && to.userId !== req.userId;
      const budgets = countsAsSpending
        ? await tx.budget.findMany({ where: { userId: req.userId, category: category || "TRANSFER" } })
        : [];
      for (const budget of budgets) {
        const spent = await tx.transaction.aggregate({
          where: { ...spendingWhere(req.userId, budgetWindow(budget)), category: budget.category },
          _sum: { amount: true }
        });
        const totalSpent = new Prisma.Decimal(spent._sum.amount || 0);
        const limitDec = new Prisma.Decimal(budget.limitAmount);
        if (totalSpent.gt(limitDec)) {
          await tx.notification.create({
            data: {
              userId: req.userId,
              type: "BUDGET",
              title: "Vượt hạn mức chi tiêu",
              message: `Bạn đã chi vượt hạn mức ${Number(limitDec.toFixed(0)).toLocaleString("vi-VN")} ₫ của mục ${budgetLabel(budget.category)}.`
            }
          });
        }
      }

      await saveIdempotencyInTx({
        tx,
        scopeUserId: req.userId,
        key: idempotencyKey,
        method: req.method,
        path: routePath,
        requestHash,
        statusCode: 201,
        responseBody: transaction,
        useDb: useDbIdempotency
      });

      return transaction;
    }, getPrismaTransactionOptions());
  } catch (err) {
    // Handle concurrent duplicate Idempotency-Key race cleanly by returning committed response (or 422 on mismatch)
    if (useDbIdempotency && err && err.code === "P2002") {
      const winner = await resolveIdempotencyRace({
        prisma,
        scopeUserId: req.userId,
        key: idempotencyKey,
        requestHash
      });
      if (winner) {
        res.set("Idempotency-Replayed", "true");
        return res.status(winner.statusCode).json(winner.responseBody);
      }
    }
    throw err;
  }

  if (idempotencyKey && !useDbIdempotency) {
    setMemoryIdempotency(req.userId, idempotencyKey, requestHash, 201, serializeJsonSafe(result));
  }

  res.status(201).json(result);
  // Deliver the committed AML event now instead of waiting for a (possibly late) schedule.
  outboxKick.kickDispatch({ prisma });
});

module.exports = { transfer, _resetIdempotencyCache };
