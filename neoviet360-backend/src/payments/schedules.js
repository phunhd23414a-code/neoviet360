// Scheduled payments of the simulated bank. The outbox dispatcher calls runDueSchedules (pg_cron starts it within a
// minute of a due date). One due date is paid once: the payment, the row in scheduled_payment_runs (unique per due
// date) and the next date are one database transaction, and the schedule row is locked meanwhile.
const crypto = require("crypto");
const { HttpError, httpError } = require("../utils/httpError");
const { getPrismaTransactionOptions } = require("../utils/prismaTx");
const { DAY, startOfVnDay } = require("../utils/budgetSpending");
const { lockUser, maskPhone, normalizePhone, checkAmount, sourceAccount, pay, topup, payBill, walletMove } = require("./simulated.service");

const MAX_SCHEDULES = 10;
const VN_OFFSET = 7 * 60 * 60 * 1000;
const vnDayOfMonth = (date) => new Date(date.getTime() + VN_OFFSET).getUTCDate();
const vnMonth = (date) => new Date(date.getTime() + VN_OFFSET).toISOString().slice(0, 7);

/**
 * The first date after `after` in the rhythm that starts at `due`; null when there is none (ONCE).
 * Dates missed while the database was away are not charged one by one. A 31st becomes the last day of a short month.
 */
function nextRun(due, frequency, dayOfMonth, after) {
  if (frequency === "DAILY" || frequency === "WEEKLY") {
    const step = frequency === "DAILY" ? DAY : 7 * DAY;
    return new Date(due.getTime() + Math.max(1, Math.floor((after - due) / step) + 1) * step);
  }
  if (frequency !== "MONTHLY") return null;
  const local = new Date(due.getTime() + VN_OFFSET);
  const [year, month, day] = [local.getUTCFullYear(), local.getUTCMonth(), dayOfMonth || local.getUTCDate()];
  for (let n = 1; ; n += 1) {
    const last = new Date(Date.UTC(year, month + n + 1, 0)).getUTCDate();
    const date = new Date(Date.UTC(year, month + n, Math.min(day, last), local.getUTCHours(), local.getUTCMinutes()) - VN_OFFSET);
    if (date > after) return date;
  }
}

/** What a schedule may hold; the same rules for a new one and a changed one. Returns the fields as they are stored. */
function checkSchedule(data, now) {
  const out = { ...data };
  if (data.type === "transfer") throw httpError(400, "Chưa đặt lịch chuyển tiền được. Bạn chọn hóa đơn, nạp điện thoại hoặc nạp ví.");
  if (data.amount !== undefined) checkAmount(data.amount);
  if (data.nextRunAt !== undefined) {
    if (data.nextRunAt < startOfVnDay(now)) throw httpError(400, "Ngày trả đầu tiên không được ở quá khứ.");
    if (data.nextRunAt.getTime() > now.getTime() + 366 * DAY) throw httpError(400, "Ngày trả đầu tiên phải trong vòng một năm.");
    out.dayOfMonth = vnDayOfMonth(data.nextRunAt);
  }
  return out;
}

const storedRecipient = (type, recipient) => (type === "topup" ? maskPhone(normalizePhone(recipient)) : recipient);

async function createSchedule(tx, { userId, now }, data) {
  const { type, recipient, amount, frequency = "ONCE", nextRunAt, dayOfMonth } = checkSchedule({ nextRunAt: now, ...data }, now);
  const account = await sourceAccount(tx, userId, data.accountId);
  const name = storedRecipient(type, recipient);
  // Paused ones count too (they can be resumed); only a finished single payment does not.
  const kept = await tx.$queryRaw`
    SELECT id, type, recipient FROM scheduled_payments WHERE user_id = ${userId} AND (is_active OR frequency <> 'ONCE' OR last_run_at IS NULL)`;
  if (type === "bill" && kept.some((row) => row.type === "bill" && row.recipient === name)) throw httpError(409, "Hóa đơn này đã có lịch tự động trả.");
  if (kept.length >= MAX_SCHEDULES) throw httpError(409, `Mỗi tài khoản có tối đa ${MAX_SCHEDULES} khoản định kỳ. Bạn hủy bớt rồi thêm khoản mới.`);
  const id = crypto.randomUUID();
  await tx.$executeRaw`
    INSERT INTO scheduled_payments (id, user_id, account_id, type, recipient, amount, frequency, next_run_at, day_of_month, is_active, created_at)
    VALUES (${id}, ${userId}, ${account.id}, ${type}, ${name}, CAST(${String(amount)}::text AS numeric), ${frequency},
            CAST(${nextRunAt.toISOString()}::text AS timestamp), ${dayOfMonth}::int, true, CAST(${now.toISOString()}::text AS timestamp))`;
  return {
    id, userId, accountId: account.id, type, recipient: name, amount: Number(amount), frequency, nextRunAt: nextRunAt.toISOString(),
    isActive: true, lastRunAt: null, createdAt: now.toISOString(), runs: [], simulated: true, label: "Mô phỏng"
  };
}

/**
 * "Pay this bill every month": the next one is due on the same day of next month, at 8:00. The bill itself is paid either
 * way, so a schedule that cannot be made is reported next to it: { scheduled } or { scheduleProblem }.
 */
async function scheduleBill(tx, ctx, bill) {
  const due = new Date(startOfVnDay(new Date(bill.dueDate)).getTime() + 8 * 60 * 60 * 1000);
  const local = new Date(ctx.now.getTime() + VN_OFFSET);
  const endOfMonth = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - VN_OFFSET - 1);
  const after = due > endOfMonth ? due : endOfMonth;
  try {
    return {
      scheduled: await createSchedule(tx, ctx, {
        accountId: bill.accountId, type: "bill", recipient: bill.name, amount: bill.amount, frequency: "MONTHLY",
        nextRunAt: nextRun(due, "MONTHLY", vnDayOfMonth(due), after)
      })
    };
  } catch (err) {
    if (err instanceof HttpError) return { scheduleProblem: err.message };
    throw err;
  }
}

/** This month's unpaid bill of that name; none when it was already paid by hand; else the fixed amount of the schedule. */
async function autoBill(tx, ctx, row) {
  const bills = await tx.$queryRaw`
    SELECT id, status::text AS status, (extract(epoch FROM updated_at) * 1000)::float8 AS "changedMs"
      FROM bills WHERE user_id = ${ctx.userId} AND name = ${row.recipient} ORDER BY due_date`;
  const open = bills.find((b) => b.status === "PENDING" || b.status === "OVERDUE");
  if (open) return payBill(tx, ctx, { billId: open.id, accountId: row.accountId });
  const paid = bills.some((b) => b.status === "PAID" && vnMonth(new Date(Number(b.changedMs))) === vnMonth(ctx.now));
  return paid ? null : pay(tx, ctx, { accountId: row.accountId, amount: row.amount, category: "BILLS", description: row.recipient });
}

function execute(tx, ctx, row) {
  switch (row.type) {
    case "topup": return topup(tx, ctx, { ...row, phone: row.recipient });
    case "bill": return autoBill(tx, ctx, row);
    case "ewallet": return walletMove(tx, ctx, { ...row, action: "TOPUP" });
    default: throw httpError(400, "Loại thanh toán này chưa chạy tự động được.");
  }
}

/** Runs the most overdue schedule that no other dispatcher holds. Returns its id and result, or null when nothing is due. */
async function runNext(tx, now, skip) {
  const at = now.toISOString();
  const [row] = await tx.$queryRaw`
    SELECT id, user_id AS "userId", account_id AS "accountId", type, recipient, amount::text AS amount, frequency,
           day_of_month AS "dayOfMonth", (extract(epoch FROM next_run_at) * 1000)::float8 AS "dueMs"
      FROM scheduled_payments
     WHERE is_active AND next_run_at <= CAST(${at}::text AS timestamp) AND NOT (id = ANY(${skip}::text[]))
     ORDER BY next_run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`;
  if (!row) return null;
  skip.push(row.id); // when this throws, the next round takes another one
  await lockUser(tx, row.userId);
  const due = new Date(Number(row.dueMs));

  let status = "PAID";
  let detail = null;
  let transactionId = null;
  try {
    const result = await execute(tx, { userId: row.userId, now, auto: true }, row);
    if (result) transactionId = result.transactionId || result.id;
    else [status, detail] = ["SKIPPED", "Hóa đơn tháng này đã được trả."];
  } catch (err) {
    if (!(err instanceof HttpError)) throw err; // a refusal is a result; anything else rolls back and is tried again
    [status, detail] = ["FAILED", err.message];
  }
  // Unique per due date: a second payment for the same date cannot be committed.
  await tx.$executeRaw`
    INSERT INTO scheduled_payment_runs (id, scheduled_payment_id, due_at, status, amount, detail, transaction_id, created_at)
    VALUES (${crypto.randomUUID()}, ${row.id}, CAST(${due.toISOString()}::text AS timestamp), ${status}, CAST(${row.amount}::text AS numeric), ${detail}, ${transactionId}, CAST(${at}::text AS timestamp))`;
  const next = nextRun(due, row.frequency, row.dayOfMonth, now);
  await tx.$executeRaw`
    UPDATE scheduled_payments SET last_run_at = CAST(${at}::text AS timestamp), is_active = ${Boolean(next)},
           next_run_at = CAST(${(next || due).toISOString()}::text AS timestamp) WHERE id = ${row.id}`;
  if (status === "FAILED") {
    await tx.$executeRaw`
      INSERT INTO notifications (id, user_id, type, title, message, is_read, created_at)
      VALUES (${crypto.randomUUID()}, ${row.userId}, 'BILL', 'Khoản định kỳ chưa trả được', ${`${row.recipient}: ${detail} (mô phỏng)`}, false, CAST(${at}::text AS timestamp))`;
  }
  return { id: row.id, status };
}

async function runDueSchedules(prisma, { now = new Date(), limit = 20, budgetMs = 5_000, txOptions = getPrismaTransactionOptions() } = {}) {
  const until = Date.now() + budgetMs;
  const counts = { paid: 0, skipped: 0, failed: 0, errors: 0 };
  const seen = [];
  for (let i = 0; i < limit && Date.now() < until; i += 1) {
    const before = seen.length;
    try {
      const result = await prisma.$transaction((tx) => runNext(tx, now, seen), txOptions);
      if (!result) break;
      counts[result.status.toLowerCase()] += 1;
    } catch (err) {
      counts.errors += 1;
      console.error("[schedules] run failed", JSON.stringify({ code: err && (err.code || err.name) }));
      if (seen.length === before) break; // failed before a schedule was chosen: the database, not one schedule
    }
  }
  return counts;
}

module.exports = { MAX_SCHEDULES, nextRun, checkSchedule, storedRecipient, createSchedule, scheduleBill, runDueSchedules };
