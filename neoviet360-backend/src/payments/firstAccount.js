// The first account of a new customer: one đồng account with a simulated opening amount, so there is something to try the app with.
// The amount is an ordinary INCOME row, so history and balance add up. No AML event: no other customer is involved.
const crypto = require("crypto");
const prisma = require("../config/prisma");
const { getPrismaTransactionOptions } = require("../utils/prismaTx");
const { lockUser, record } = require("./simulated.service");

const OPENING_AMOUNT = 10_000_000;
const NUMBER_TRIES = 5;

const newNumber = () => `36${String(crypto.randomInt(10 ** 10)).padStart(10, "0")}`;

const hasAccount = async (db, userId) => {
  const [row] = await db.$queryRaw`SELECT EXISTS (SELECT 1 FROM accounts WHERE user_id = ${userId}) AS found`;
  return row?.found === true;
};

/**
 * Opens the account when the user has none, of any kind. Sign-ins at the same time wait for each other on the user row, so only
 * one opens it. Returns the new account's id, or null when there was nothing to do.
 */
async function openFirstAccount(userId, { now = new Date(), number = newNumber } = {}) {
  if (await hasAccount(prisma, userId)) return null;
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    if (await hasAccount(tx, userId)) return null;
    const at = now.toISOString();
    for (let i = 0; i < NUMBER_TRIES; i += 1) {
      const [account] = await tx.$queryRaw`
        INSERT INTO accounts (id, user_id, type, name, balance, currency, account_number, is_default, created_at, updated_at)
        VALUES (${`acc-${crypto.randomUUID()}`}, ${userId}, 'CHECKING', 'Tài khoản thanh toán', CAST(${String(OPENING_AMOUNT)}::text AS numeric), 'VND', ${number()}, true,
                CAST(${at}::text AS timestamp), CAST(${at}::text AS timestamp))
        ON CONFLICT (account_number) DO NOTHING RETURNING id`;
      if (!account) continue;
      await record(tx, { userId, now }, { kind: "open", from: null, to: account.id, amount: OPENING_AMOUNT, type: "INCOME", category: "OTHER", description: "Số dư trải nghiệm" });
      return account.id;
    }
    throw new Error("No free account number found");
  }, getPrismaTransactionOptions({ maxWait: 3000, timeout: 6000 }));
}

module.exports = { OPENING_AMOUNT, openFirstAccount };
