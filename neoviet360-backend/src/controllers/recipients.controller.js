// Who a customer can send money to: people saved by the customer, people paid before, and a check of one account number.
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { validateBody, recipientNumberSchema, saveRecipientSchema } = require("../validation/schemas");

const MAX_SAVED = 50;
const RECENT = 6;

/** The account behind a number, with the name of its holder. */
async function findAccount(accountNumber, userId) {
  const [row] = await prisma.$queryRaw`
    SELECT a.account_number AS "accountNumber", a.currency, a.user_id = ${userId} AS own, u.name AS "holderName"
    FROM accounts a JOIN users u ON u.id = a.user_id
    WHERE a.account_number = ${accountNumber}`;
  if (!row) throw httpError(404, "Không tìm thấy số tài khoản này ở NeoViet. Bạn kiểm tra lại số nhé.");
  return row;
}

const lookup = asyncHandler(async (req, res) => {
  const { accountNumber } = validateBody(recipientNumberSchema, req.query);
  res.json(await findAccount(accountNumber, req.userId));
});

const list = asyncHandler(async (req, res) => {
  const [saved, recent] = await Promise.all([
    prisma.$queryRaw`
      SELECT s.id, s.name, s.account_number AS "accountNumber", u.name AS "holderName", a.currency
      FROM saved_recipients s JOIN accounts a ON a.account_number = s.account_number JOIN users u ON u.id = a.user_id
      WHERE s.user_id = ${req.userId} ORDER BY s.created_at DESC, s.id LIMIT ${MAX_SAVED}`,
    prisma.$queryRaw`
      SELECT a.account_number AS "accountNumber", u.name AS "holderName", a.currency
      FROM transactions t JOIN accounts a ON a.id = t.to_account_id JOIN users u ON u.id = a.user_id
      WHERE t.user_id = ${req.userId} AND t.type = 'TRANSFER' AND t.status = 'COMPLETED' AND a.user_id <> ${req.userId}
        AND NOT EXISTS (SELECT 1 FROM saved_recipients s WHERE s.user_id = ${req.userId} AND s.account_number = a.account_number)
      GROUP BY a.account_number, u.name, a.currency ORDER BY max(t.created_at) DESC LIMIT ${RECENT}`
  ]);
  res.json({ saved, recent });
});

const save = asyncHandler(async (req, res) => {
  const { accountNumber, name } = validateBody(saveRecipientSchema, req.body);
  const account = await findAccount(accountNumber, req.userId);
  if (account.own) throw httpError(400, "Đây là tài khoản của bạn, không cần lưu.");
  // The count is inside the statement, and saving the same number again only renames it.
  const [row] = await prisma.$queryRaw`
    INSERT INTO saved_recipients (user_id, account_number, name)
    SELECT ${req.userId}, ${accountNumber}, ${name}
    WHERE (SELECT count(*) FROM saved_recipients WHERE user_id = ${req.userId} AND account_number <> ${accountNumber}) < ${MAX_SAVED}
    ON CONFLICT (user_id, account_number) DO UPDATE SET name = EXCLUDED.name
    RETURNING id, name`;
  if (!row) throw httpError(409, `Bạn đã lưu ${MAX_SAVED} người nhận. Hãy xóa bớt trước khi thêm.`);
  res.status(201).json({ ...row, accountNumber, holderName: account.holderName, currency: account.currency });
});

const remove = asyncHandler(async (req, res) => {
  const rows = await prisma.$queryRaw`DELETE FROM saved_recipients WHERE id = ${req.params.id} AND user_id = ${req.userId} RETURNING id`;
  if (!rows.length) throw httpError(404, "Không tìm thấy người nhận này.");
  res.json({ ok: true });
});

module.exports = { lookup, list, save, remove };
