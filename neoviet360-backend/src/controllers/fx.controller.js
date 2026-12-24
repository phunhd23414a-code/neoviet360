// Currency exchange between the customer's own accounts: đồng out of one, the other currency into another, in one transaction.
const crypto = require("node:crypto");
const { Prisma } = require("@prisma/client");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { getPrismaTransactionOptions } = require("../utils/prismaTx");
const { validateBody, fxExchangeSchema } = require("../validation/schemas");
const { currentFxRates } = require("../services/marketData");
const { extractIdempotencyKey, computeRequestHash, lookupIdempotency, saveIdempotencyInTx, resolveIdempotencyRace } = require("../utils/idempotency");

const FEE = new Prisma.Decimal("0.005");
// The customer gets the rate the page showed while it is this close to the current one. The fee is larger, so an old rate cannot be used to gain money.
const RATE_TOLERANCE = 0.001;
const NO_DECIMALS = new Set(["JPY", "KRW"]);
const vnd = (amount) => `${Number(amount).toLocaleString("vi-VN")} ₫`;
const unitPrice = (v) => (v >= 1000 ? vnd(Math.round(v)) : `${v.toLocaleString("vi-VN", { maximumFractionDigits: 2 })} ₫`);

const exchange = asyncHandler(async (req, res) => {
  const data = validateBody(fxExchangeSchema, req.body);
  const key = extractIdempotencyKey(req, { required: true });
  const requestHash = computeRequestHash(req.method, "/api/fx/exchange", data);
  const scope = { scopeUserId: req.userId, key, requestHash };
  const replay = (hit) => {
    res.set("Idempotency-Replayed", "true");
    return res.status(hit.statusCode).json(hit.responseBody);
  };

  const before = await lookupIdempotency({ prisma, ...scope });
  if (before.hit) return replay(before);

  const quoted = (await currentFxRates()).find((row) => row.toCurrency === data.toCurrency);
  if (!quoted) throw httpError(422, `Chưa hỗ trợ đổi sang ${data.toCurrency}.`);
  if (quoted.source === "demo-fallback") throw httpError(503, "Chưa lấy được tỷ giá thị trường nên chưa đổi được. Vui lòng thử lại sau.");
  if (Math.abs(data.rate / Number(quoted.rate) - 1) > RATE_TOLERANCE) {
    throw httpError(409, "Tỷ giá vừa thay đổi. Bạn xem lại số tiền nhận rồi đổi lại nhé.");
  }

  const amount = new Prisma.Decimal(data.amount);
  const fee = amount.mul(FEE).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  const received = amount.mul(String(data.rate)).toDecimalPlaces(NO_DECIMALS.has(data.toCurrency) ? 0 : 2, Prisma.Decimal.ROUND_DOWN);
  if (received.lte(0)) throw httpError(422, "Số tiền này quá nhỏ để đổi.");
  const total = amount.add(fee);

  try {
    const result = await prisma.$transaction(async (tx) => {
      const from = await tx.account.findUnique({ where: { id: data.fromAccountId } });
      if (!from || from.userId !== req.userId) throw httpError(404, "Source account not found");
      if (from.currency !== "VND") throw httpError(422, "Chỉ đổi được từ tài khoản tiền đồng.");

      const debit = await tx.account.updateMany({
        where: { id: from.id, userId: req.userId, balance: { gte: total } },
        data: { balance: { decrement: total } }
      });
      if (debit.count !== 1) throw httpError(400, "Insufficient balance");

      const own = await tx.account.findFirst({ where: { userId: req.userId, currency: data.toCurrency }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] });
      const to = own
        ? await tx.account.update({ where: { id: own.id }, data: { balance: { increment: received } } })
        : await tx.account.create({
          data: {
            userId: req.userId, type: "CHECKING", name: `Tài khoản ${data.toCurrency}`, currency: data.toCurrency, balance: received,
            accountNumber: `36${String(crypto.randomInt(10 ** 10)).padStart(10, "0")}`
          }
        });

      const transaction = await tx.transaction.create({
        data: {
          userId: req.userId, fromAccountId: from.id, toAccountId: to.id, amount, currency: "VND", category: "FX", type: "TRANSFER", status: "COMPLETED",
          description: `Đổi ${vnd(amount)} sang ${Number(received).toLocaleString("vi-VN")} ${data.toCurrency}, tỷ giá 1 ${data.toCurrency} = ${unitPrice(1 / data.rate)}`
        }
      });
      if (fee.gt(0)) {
        await tx.transaction.create({
          data: { userId: req.userId, fromAccountId: from.id, amount: fee, currency: "VND", category: "FEES", type: "EXPENSE", status: "COMPLETED", description: `Phí đổi ngoại tệ ${data.toCurrency}` }
        });
      }

      const body = {
        id: transaction.id, fromAccountId: from.id, toAccountId: to.id, toAccountName: to.name,
        amount: Number(amount), fee: Number(fee), total: Number(total), toCurrency: data.toCurrency, received: Number(received), rate: data.rate
      };
      await saveIdempotencyInTx({ tx, ...scope, method: req.method, path: "/api/fx/exchange", statusCode: 201, responseBody: body, useDb: before.useDb });
      return body;
    }, getPrismaTransactionOptions());
    res.status(201).json(result);
  } catch (error) {
    if (error?.code !== "P2002" || !before.useDb) throw error;
    const winner = await resolveIdempotencyRace({ prisma, ...scope }); // the same request, sent twice at once
    if (!winner) throw error;
    replay(winner);
  }
});

module.exports = { exchange };
