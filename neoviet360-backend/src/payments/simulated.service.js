// Payments on the simulated bank for a signed-in account: QR, phone top-up, bills, e-wallet.
// The account balance and the history really change; no money leaves this app, and every row says "(mô phỏng)".
// No AML event: that feed is for transfers between customers (outbox/aml.js).
//
// Every function runs inside the caller's transaction, with the user row locked (lockUser). Checks and the debit
// come first: when one throws, nothing has been written, so a scheduled run can record the refusal and commit.
const crypto = require("crypto");
const { httpError } = require("../utils/httpError");
const { startOfVnDay } = require("../utils/budgetSpending");

/** The public account is shared by strangers. In đồng: one payment, one day by hand, one day by schedule; and payments per day. */
const LIMITS = Object.freeze({ payment: 5_000_000, day: 20_000_000, autoDay: 10_000_000, count: 100 });
const TAG = "(mô phỏng)";
const SIMULATED = Object.freeze({ simulated: true, label: "Mô phỏng" });

/** Payments of one user run one after the other, so the daily total and "already paid" are read safely. */
const lockUser = (tx, userId) => tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;

const maskPhone = (phone) => `${phone.slice(0, 4)}***${phone.slice(-3)}`;

/** A Vietnamese mobile number as 0xxxxxxxxx; +84 and separators are accepted. */
function normalizePhone(raw) {
  const phone = String(raw || "").replace(/[\s.()-]/g, "").replace(/^\+?84(?=\d{9}$)/, "0");
  if (!/^0[35789]\d{8}$/.test(phone)) throw httpError(400, "Số điện thoại chưa đúng. Nhập số di động 10 chữ số, bắt đầu bằng 0.");
  return phone;
}

function checkAmount(amount) {
  if (Number(amount) > LIMITS.payment) throw httpError(400, "Mỗi lần trả tối đa 5 triệu đồng (mô phỏng).");
}

/** The account to pay from, locked: the one asked for, or the default VND account. */
async function sourceAccount(tx, userId, accountId) {
  const [account] = accountId
    ? await tx.$queryRaw`SELECT id, name, type::text AS type, currency FROM accounts WHERE id = ${accountId} AND user_id = ${userId} FOR UPDATE`
    : await tx.$queryRaw`SELECT id, name, type::text AS type, currency FROM accounts WHERE user_id = ${userId} AND type::text = 'CHECKING' AND currency = 'VND'
        ORDER BY is_default DESC, created_at LIMIT 1 FOR UPDATE`;
  if (!account) throw httpError(404, "Không tìm thấy tài khoản nguồn.");
  if (account.currency !== "VND") throw httpError(422, "Chỉ trả được từ tài khoản tiền đồng.");
  return account;
}

async function checkDay(tx, { userId, now, auto }, amount) {
  const since = startOfVnDay(now).toISOString();
  const [today] = await tx.$queryRaw`
    SELECT count(*)::int AS count,
           COALESCE(sum(amount) FILTER (WHERE id LIKE 'sim-pay-%'), 0)::text AS paid,
           COALESCE(sum(amount) FILTER (WHERE id LIKE 'sim-auto-%'), 0)::text AS auto
      FROM transactions WHERE user_id = ${userId} AND id LIKE 'sim-%' AND created_at >= CAST(${since}::text AS timestamp)`;
  if (auto) {
    if (Number(today.auto) + Number(amount) > LIMITS.autoDay) throw httpError(429, "Các khoản tự động trả hôm nay đã đủ 10 triệu đồng.");
    return;
  }
  if (today.count >= LIMITS.count) throw httpError(429, "Tài khoản này đã có quá nhiều giao dịch mô phỏng hôm nay. Bạn thử lại vào ngày mai.");
  if (Number(today.paid) + Number(amount) > LIMITS.day) throw httpError(429, "Tài khoản này chỉ trả mô phỏng tối đa 20 triệu đồng mỗi ngày. Bạn chọn số tiền nhỏ hơn hoặc thử lại vào ngày mai.");
}

/** Takes the money only when the balance covers it, in one statement. Returns the new balance. */
async function debit(tx, userId, accountId, amount) {
  const [row] = await tx.$queryRaw`
    UPDATE accounts SET balance = balance - CAST(${String(amount)}::text AS numeric), updated_at = now() AT TIME ZONE 'UTC'
     WHERE id = ${accountId} AND user_id = ${userId} AND balance >= CAST(${String(amount)}::text AS numeric)
     RETURNING balance::text AS balance`;
  if (!row) throw httpError(400, "Số dư không đủ để thực hiện giao dịch này.");
  return Number(row.balance);
}

/** The line in the account history. Its id also names the row of the feature's own table and counts for the daily limit. */
async function record(tx, { userId, now, auto }, { kind = "pay", from, to = null, amount, type, category, description }) {
  const id = `sim-${auto ? "auto" : kind}-${crypto.randomUUID()}`;
  const at = now.toISOString();
  await tx.$executeRaw`
    INSERT INTO transactions (id, user_id, from_account_id, to_account_id, amount, currency, category, description, type, status, created_at, updated_at)
    VALUES (${id}, ${userId}, ${from}, ${to}, CAST(${String(amount)}::text AS numeric), 'VND', ${category}, ${`${description} ${TAG}`},
            CAST(${type}::text AS "TransactionType"), 'COMPLETED', CAST(${at}::text AS timestamp), CAST(${at}::text AS timestamp))`;
  return id;
}

/** Limits, then the debit, then the history line. */
async function pay(tx, ctx, { accountId, amount, category, description }) {
  checkAmount(amount);
  const account = await sourceAccount(tx, ctx.userId, accountId);
  await checkDay(tx, ctx, amount);
  const balance = await debit(tx, ctx.userId, account.id, amount);
  const id = await record(tx, ctx, { from: account.id, amount, type: "PAYMENT", category, description });
  return { id, userId: ctx.userId, accountId: account.id, amount: Number(amount), balance, createdAt: ctx.now.toISOString(), ...SIMULATED };
}

/** The number is stored masked: other visitors of the shared account can read the history. */
async function topup(tx, ctx, { phone, amount, accountId, provider }) {
  const masked = ctx.auto ? phone : maskPhone(normalizePhone(phone)); // a schedule already holds the masked number
  const paid = await pay(tx, ctx, { accountId, amount, category: "BILLS", description: `Nạp điện thoại ${masked}` });
  const operator = provider || "VIETTEL";
  await tx.$executeRaw`
    INSERT INTO topups (id, user_id, account_id, phone, amount, status, provider, created_at)
    VALUES (${paid.id}, ${ctx.userId}, ${paid.accountId}, ${masked}, CAST(${String(amount)}::text AS numeric), 'SUCCESS', ${operator}, CAST(${paid.createdAt}::text AS timestamp))`;
  return { ...paid, phone: masked, provider: operator, status: "SUCCESS" };
}

async function qrPay(tx, ctx, { qrData, merchantName, amount, accountId }) {
  const name = merchantName || "Cửa hàng VietQR";
  const paid = await pay(tx, ctx, { accountId, amount, category: "SHOPPING", description: `Trả QR: ${name}` });
  await tx.$executeRaw`
    INSERT INTO qr_pay_transactions (id, user_id, account_id, qr_data, amount, status, merchant_name, created_at)
    VALUES (${paid.id}, ${ctx.userId}, ${paid.accountId}, ${qrData}, CAST(${String(amount)}::text AS numeric), 'SUCCESS', ${name}, CAST(${paid.createdAt}::text AS timestamp))`;
  return { ...paid, qrData, merchantName: name, status: "SUCCESS" };
}

/** Pays one unpaid bill in full. `amount` is what the page showed: when the bill changed since, the payer looks again. */
async function payBill(tx, ctx, { billId, accountId, amount }) {
  const [bill] = await tx.$queryRaw`
    SELECT id, name, amount::text AS amount, status::text AS status, (extract(epoch FROM due_date) * 1000)::float8 AS "dueMs"
      FROM bills WHERE id = ${billId} AND user_id = ${ctx.userId} FOR UPDATE`;
  if (!bill) throw httpError(404, "Không tìm thấy hóa đơn này.");
  if (bill.status === "PAID") throw httpError(409, "Hóa đơn này đã được trả.");
  if (bill.status === "CANCELLED") throw httpError(409, "Hóa đơn này đã hủy.");
  if (amount !== undefined && Number(amount) !== Number(bill.amount)) {
    throw httpError(409, "Số tiền của hóa đơn vừa thay đổi. Bạn tải lại trang rồi xem lại.");
  }
  const paid = await pay(tx, ctx, { accountId, amount: bill.amount, category: "BILLS", description: bill.name });
  await tx.$executeRaw`UPDATE bills SET status = 'PAID', updated_at = CAST(${paid.createdAt}::text AS timestamp) WHERE id = ${bill.id}`;
  return { ...paid, id: bill.id, transactionId: paid.id, name: bill.name, dueDate: new Date(Number(bill.dueMs)).toISOString(), status: "PAID" };
}

/** Moves money between the bank account and the user's wallet. The wallet is made at the first top-up. */
async function walletMove(tx, ctx, { action, amount, accountId }) {
  if (action !== "TOPUP" && action !== "WITHDRAW") throw httpError(400, "Chọn nạp tiền vào ví hoặc rút tiền ra.");
  checkAmount(amount);
  const bank = await sourceAccount(tx, ctx.userId, accountId);
  if (bank.type === "WALLET") throw httpError(400, "Chọn một tài khoản ngân hàng, không phải ví.");
  await checkDay(tx, ctx, ctx.auto ? amount : 0); // by hand the money stays with the user: only the number of moves counts
  const [wallet] = await tx.$queryRaw`
    SELECT id, name FROM accounts WHERE user_id = ${ctx.userId} AND type::text = 'WALLET' AND currency = 'VND' ORDER BY created_at LIMIT 1 FOR UPDATE`;
  const adding = action === "TOPUP";
  if (!adding && !wallet) throw httpError(400, "Số dư ví không đủ.");
  let walletId = wallet?.id;
  await debit(tx, ctx.userId, adding ? bank.id : walletId, amount);
  if (!walletId) {
    walletId = `wallet-${crypto.randomUUID()}`;
    await tx.$executeRaw`
      INSERT INTO accounts (id, user_id, type, name, balance, currency, account_number, is_default, updated_at)
      VALUES (${walletId}, ${ctx.userId}, 'WALLET', 'Ví NeoViet', 0, 'VND', ${`VI${crypto.randomInt(1e10, 1e11)}`}, false, now() AT TIME ZONE 'UTC')`;
  }
  await tx.$executeRaw`
    UPDATE accounts SET balance = balance + CAST(${String(amount)}::text AS numeric), updated_at = now() AT TIME ZONE 'UTC' WHERE id = ${adding ? walletId : bank.id}`;
  const [from, to] = adding ? [bank.id, walletId] : [walletId, bank.id];
  const description = adding ? "Nạp ví NeoViet" : "Rút tiền từ ví NeoViet";
  const id = await record(tx, ctx, { kind: "wallet", from, to, amount, type: "TRANSFER", category: "TRANSFER", description });
  const at = ctx.now.toISOString();
  await tx.$executeRaw`
    INSERT INTO ewallet_transactions (id, user_id, from_account_id, to_wallet, amount, status, created_at)
    VALUES (${id}, ${ctx.userId}, ${from}, ${description}, CAST(${String(amount)}::text AS numeric), 'SUCCESS', CAST(${at}::text AS timestamp))`;
  return { id, userId: ctx.userId, fromAccountId: from, toAccountId: to, toWallet: description, action, amount: Number(amount), status: "SUCCESS", createdAt: at, ...SIMULATED };
}

module.exports = { LIMITS, SIMULATED, TAG, lockUser, maskPhone, normalizePhone, checkAmount, checkDay, sourceAccount, debit, record, pay, topup, qrPay, payBill, walletMove };
