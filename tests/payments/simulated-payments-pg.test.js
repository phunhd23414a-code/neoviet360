// Payments of a signed-in account on the simulated bank, through the real controllers on Postgres (PGlite) with every
// migration: the balance, the history and the feature's own row change together, once, within limits.
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-simulated-payments-secret";
const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const prisma = require("../../neoviet360-backend/src/config/prisma");
const health = require("../../neoviet360-backend/src/utils/dbHealth");
const payments = require("../../neoviet360-backend/src/controllers/payment.controller");
const features = require("../../neoviet360-backend/src/controllers/features.controller");
const outboxKick = require("../../neoviet360-backend/src/outbox/kick");
const { nextRun, runDueSchedules } = require("../../neoviet360-backend/src/payments/schedules");
const { migratedDb, usePg } = require("../security/pgPrisma");

let db;
let restore;
let keys = 0;
let kicks = 0;
const kick = outboxKick.kickDispatch;
before(async () => {
  db = await migratedDb();
  restore = usePg(prisma, db);
  health.resetDbHealthCache();
  outboxKick.kickDispatch = () => { kicks += 1; };
});
after(async () => {
  outboxKick.kickDispatch = kick;
  restore();
  health.resetDbHealthCache();
  await db.close();
});
beforeEach(async () => {
  kicks = 0;
  await db.exec(`
    DELETE FROM users; DELETE FROM idempotency_keys; DELETE FROM outbox_events;
    INSERT INTO users(id,email,name,updated_at) VALUES ('u1','admin@neoviet360.vn','A',now()), ('u2','b@test','B',now());
    INSERT INTO accounts(id,user_id,type,name,balance,account_number,is_default,updated_at) VALUES
      ('acc-main-001','u1','CHECKING','Chính',30000000,'1',true,now()), ('acc-save','u1','SAVINGS','Tiết kiệm',9000000,'2',false,now()), ('foreign','u2','CHECKING','Khác',7000000,'3',true,now());
    INSERT INTO bills(id,user_id,name,amount,category,due_date,is_recurring,status,updated_at) VALUES
      ('power','u1','Tiền điện',450000,'UTILITIES','2026-12-25 02:00',true,'PENDING','2026-12-01'), ('theirs','u2','Tiền nước',180000,'UTILITIES','2026-12-20',true,'PENDING','2026-12-01');`);
});

const rows = async (sql) => (await db.query(sql)).rows;
const balance = async (id = "acc-main-001") => Number((await rows(`SELECT balance FROM accounts WHERE id = '${id}'`))[0]?.balance);
const history = () => rows("SELECT id, type::text, category::text, amount::int, description, from_account_id AS \"from\", to_account_id AS \"to\" FROM transactions ORDER BY created_at, id");

/** Calls a controller as the signed-in user u1. */
async function call(handler, body = {}, { key = `test-key-${String(keys += 1).padStart(8, "0")}`, params = {}, userId = "u1", mock = false } = {}) {
  const out = { status: 200, headers: {} };
  const res = {
    status(n) { out.status = n; return this; }, set(k, v) { out.headers[k] = v; return this; },
    json(b) { out.body = b; return this; }
  };
  const req = { method: "POST", originalUrl: `/api/${handler.name || "x"}`, headers: key ? { "idempotency-key": key } : {}, query: {}, params, body, userId, user: { id: userId, mock }, isMockToken: false };
  await handler(req, res, (err) => { out.status = err.statusCode || 500; out.error = err; });
  return out;
}

test("QR and phone top-up take the money, write the history and keep the number masked", async () => {
  const qr = await call(payments.createQrPayTransaction, { qrData: "DON-1", merchantName: "Phở Lý", amount: 25000, accountId: "acc-main-001" });
  assert.equal(qr.status, 201, qr.error?.message);
  assert.equal(qr.body.balance, 29_975_000);
  assert.equal(qr.body.label, "Mô phỏng");
  const top = await call(payments.createTopup, { phoneNumber: "+84 912 345 678", amount: 100000, accountId: "acc-main-001" });
  assert.equal(top.status, 201, top.error?.message);
  assert.equal(await balance(), 29_875_000);
  const lines = await history();
  assert.deepEqual(lines.map((l) => [l.type, l.category, l.amount, l.description, l.from]).sort(), [
    ["PAYMENT", "BILLS", 100000, "Nạp điện thoại 0912***678 (mô phỏng)", "acc-main-001"],
    ["PAYMENT", "SHOPPING", 25000, "Trả QR: Phở Lý (mô phỏng)", "acc-main-001"]
  ]);
  assert.deepEqual(await rows("SELECT phone, amount::int, status::text FROM topups"), [{ phone: "0912***678", amount: 100000, status: "SUCCESS" }]);
  assert.equal((await rows("SELECT id FROM qr_pay_transactions"))[0].id, qr.body.id);
  assert.equal((await rows("SELECT 1 FROM outbox_events")).length, 0, "no AML event: nothing went to another customer");
});

test("one Idempotency-Key pays once; the same key with another payment is refused; no key, no payment", async () => {
  const key = "same-key-0000000001";
  const body = { phoneNumber: "0912345678", amount: 50000, accountId: "acc-main-001" };
  const [first, again] = [await call(payments.createTopup, body, { key }), await call(payments.createTopup, body, { key })];
  assert.equal(again.headers["Idempotency-Replayed"], "true");
  assert.equal(again.body.id, first.body.id);
  assert.equal((await call(payments.createTopup, { ...body, amount: 60000 }, { key })).status, 422);
  assert.equal((await call(payments.createTopup, body, { key: null })).status, 400);
  assert.equal(await balance(), 29_950_000);
  assert.equal((await history()).length, 1);
});

test("refused payments change nothing: short balance, someone else's account, wrong number, over the limits", async () => {
  await db.exec("UPDATE accounts SET balance = 40000 WHERE id = 'acc-main-001'");
  const top = (over) => call(payments.createTopup, { phoneNumber: "0912345678", amount: 50000, accountId: "acc-main-001", ...over });
  const short = await top();
  assert.equal(short.status, 400);
  assert.match(short.error.message, /Số dư không đủ/);
  assert.equal((await top({ accountId: "foreign" })).status, 404);
  assert.equal((await top({ phoneNumber: "0901***567" })).status, 400);
  assert.equal((await top({ amount: 5_000_001 })).status, 400);
  assert.equal(await balance(), 40000);
  assert.equal(await balance("foreign"), 7_000_000);
  assert.deepEqual(await history(), []);
  assert.equal((await rows("SELECT 1 FROM idempotency_keys")).length, 0, "a refused payment can be sent again");
});

test("a day has a total: 20 million by hand", async () => {
  await db.exec("UPDATE accounts SET balance = 90000000 WHERE id = 'acc-main-001'");
  const qr = (amount) => call(payments.createQrPayTransaction, { qrData: "x", amount, accountId: "acc-main-001" });
  for (let i = 0; i < 4; i += 1) assert.equal((await qr(5_000_000)).status, 201);
  assert.equal((await qr(1000)).status, 429);
  await db.exec("UPDATE transactions SET created_at = created_at - interval '1 day'");
  assert.equal((await qr(1000)).status, 201);
  assert.equal(await balance(), 69_999_000);
});

test("the wallet is made at the first top-up; money in and out adds up and is never spending", async () => {
  const move = (action, amount) => call(payments.createEwalletTransaction, { toWallet: "w", action, amount, accountId: "acc-main-001" });
  assert.equal((await move("WITHDRAW", 10000)).status, 400);
  assert.equal((await move("TOPUP", 70000)).status, 201);
  const [wallet] = await rows("SELECT id, balance::int FROM accounts WHERE type = 'WALLET'");
  assert.equal(wallet.balance, 70000);
  assert.equal((await move("WITHDRAW", 70001)).status, 400);
  assert.equal((await move("WITHDRAW", 20000)).status, 201);
  assert.equal(await balance(wallet.id), 50000);
  assert.equal(await balance(), 29_950_000);
  assert.deepEqual((await history()).map((l) => [l.type, l.from, l.to]).sort(), [["TRANSFER", "acc-main-001", wallet.id], ["TRANSFER", wallet.id, "acc-main-001"]].sort());
});

test("a bill is paid once and leaves the unpaid list; 'every month' makes one schedule", async () => {
  const pay = (over) => call(payments.payBill, { billId: "power", amount: 450000, accountId: "acc-main-001", ...over });
  assert.equal((await pay({ amount: 1000 })).status, 409, "the page showed another amount");
  assert.equal((await pay({ billId: "theirs", amount: 180000 })).status, 404);
  const paid = await pay({ recurring: true });
  assert.equal(paid.status, 200, paid.error?.message);
  assert.equal(paid.body.status, "PAID");
  assert.equal(paid.body.scheduled.recipient, "Tiền điện");
  const next = new Date(new Date(paid.body.scheduled.nextRunAt).getTime() + 7 * 3600e3);
  assert.deepEqual([next.getUTCDate(), next.getUTCHours()], [25, 8]);
  assert.equal((await pay()).status, 409);
  assert.equal(await balance(), 29_550_000);
  assert.deepEqual(await rows("SELECT status::text FROM bills WHERE id = 'power'"), [{ status: "PAID" }]);

  await db.exec("UPDATE bills SET status = 'PENDING' WHERE id = 'power'");
  const second = await pay({ recurring: true });
  assert.equal(second.status, 200, "a schedule that exists does not undo the payment");
  assert.match(second.body.scheduleProblem, /đã có lịch/);
  assert.equal((await rows("SELECT 1 FROM scheduled_payments")).length, 1);
});

const NOW = new Date("2026-12-24T03:00:00Z");
const schedule = (over = {}) => {
  const s = { id: "s1", type: "topup", recipient: "0912***678", amount: 20000, frequency: "DAILY", due: "2026-12-24 01:00", day: 24, ...over };
  return db.query(`INSERT INTO scheduled_payments(id,user_id,account_id,type,recipient,amount,frequency,next_run_at,day_of_month,is_active) VALUES ($1,'u1','acc-main-001',$2,$3,$4,$5,$6::timestamp,$7,true)`,
    [s.id, s.type, s.recipient, s.amount, s.frequency, s.due, s.day]);
};
const stored = async (id = "s1") => (await rows(`SELECT is_active AS active, to_char(next_run_at, 'YYYY-MM-DD HH24:MI') AS next FROM scheduled_payments WHERE id = '${id}'`))[0];
const runs = () => rows("SELECT scheduled_payment_id AS id, status, detail FROM scheduled_payment_runs ORDER BY created_at, id");

test("a schedule is paid once per due date, and missed days are not charged together", async () => {
  await schedule({ due: "2026-12-20 01:00" });
  assert.deepEqual(await runDueSchedules(prisma, { now: NOW }), { paid: 1, skipped: 0, failed: 0, errors: 0 });
  assert.deepEqual(await runDueSchedules(prisma, { now: NOW }), { paid: 0, skipped: 0, failed: 0, errors: 0 });
  assert.equal(await balance(), 29_980_000);
  assert.deepEqual(await stored(), { active: true, next: "2026-12-25 01:00" });
  // Even if the date were put back, the same due date cannot be paid twice.
  await db.exec("UPDATE scheduled_payments SET next_run_at = '2026-12-20 01:00'");
  assert.equal((await runDueSchedules(prisma, { now: NOW })).errors, 1);
  assert.equal(await balance(), 29_980_000);
});

test("a short balance is a clear result, tells the user, and the next date still comes", async () => {
  await db.exec("UPDATE accounts SET balance = 100 WHERE id = 'acc-main-001'");
  await schedule({ frequency: "MONTHLY" });
  await schedule({ id: "s2", frequency: "ONCE" });
  assert.equal((await runDueSchedules(prisma, { now: NOW })).failed, 2);
  assert.equal(await balance(), 100);
  assert.deepEqual((await runs()).map((r) => [r.status, r.detail]), Array(2).fill(["FAILED", "Số dư không đủ để thực hiện giao dịch này."]));
  assert.deepEqual(await stored(), { active: true, next: "2027-01-24 01:00" });
  assert.equal((await stored("s2")).active, false);
  const notes = await rows("SELECT title, message FROM notifications WHERE user_id = 'u1'");
  assert.equal(notes.length, 2);
  assert.match(notes[0].message, /Số dư không đủ/);
});

test("a scheduled bill pays the open bill, skips a month already paid by hand, and stops at 10 million a day", async () => {
  await schedule({ type: "bill", recipient: "Tiền điện", amount: 450000, frequency: "MONTHLY" });
  assert.equal((await runDueSchedules(prisma, { now: NOW })).paid, 1);
  assert.deepEqual(await rows("SELECT status::text FROM bills WHERE id = 'power'"), [{ status: "PAID" }]);
  await db.exec("UPDATE scheduled_payments SET next_run_at = '2026-12-24 02:00'");
  assert.equal((await runDueSchedules(prisma, { now: NOW })).skipped, 1);
  assert.equal(await balance(), 29_550_000);
  for (const id of ["a", "b", "c"]) await schedule({ id, amount: 5_000_000 });
  const result = await runDueSchedules(prisma, { now: NOW });
  assert.deepEqual([result.paid, result.failed], [1, 2]);
  assert.equal(await balance(), 24_550_000);
});

test("month ends: the 31st becomes the last day and comes back", () => {
  const at = (iso) => new Date(iso);
  const feb = nextRun(at("2027-01-31T01:00:00Z"), "MONTHLY", 31, at("2027-01-31T02:00:00Z"));
  assert.equal(feb.toISOString(), "2027-02-28T01:00:00.000Z");
  assert.equal(nextRun(feb, "MONTHLY", 31, at("2027-02-28T02:00:00Z")).toISOString(), "2027-03-31T01:00:00.000Z");
  assert.equal(nextRun(at("2026-12-24T01:00:00Z"), "WEEKLY", null, NOW).toISOString(), "2026-12-31T01:00:00.000Z");
  assert.equal(nextRun(at("2026-12-24T01:00:00Z"), "ONCE", null, NOW), null);
});

test("create, pause, resume: due today starts at once, days of a pause are not paid, transfers are refused, at most 10", async () => {
  const create = (over = {}) => call(payments.createScheduledPayment, { accountId: "acc-main-001", type: "topup", recipient: "0912345678", amount: 20000, frequency: "DAILY", ...over });
  const made = await create();
  assert.equal(made.status, 201, made.error?.message);
  assert.equal(made.body.recipient, "0912***678");
  assert.equal(kicks, 1);
  assert.equal((await create({ type: "transfer", recipient: "x" })).status, 400);
  assert.equal((await create({ nextRunAt: "2020-01-01T00:00:00Z" })).status, 400);
  const id = made.body.id;
  assert.equal((await call(payments.toggleScheduledPayment, {}, { params: { id } })).body.isActive, false);
  await db.exec("UPDATE scheduled_payments SET next_run_at = now() - interval '3 days'");
  assert.equal((await runDueSchedules(prisma)).paid, 0);
  assert.equal((await call(payments.updateScheduledPayment, { isActive: true }, { params: { id }, userId: "u2" })).status, 404);
  const resumed = await call(payments.updateScheduledPayment, { isActive: true }, { params: { id } });
  assert.equal(resumed.body.isActive, true);
  assert.ok(new Date(resumed.body.nextRunAt) > new Date());
  assert.equal(await balance(), 30_000_000);

  await db.exec("UPDATE scheduled_payments SET is_active = false"); // paused ones still count
  for (let i = 1; i < 10; i += 1) assert.equal((await create()).status, 201);
  assert.equal((await create()).status, 409);
});

test("an outage is a 503 for a signed-in user, never a simulated success", async () => {
  for (const [handler, body] of [
    [payments.createQrPayTransaction, { qrData: "x", amount: 1000 }],
    [payments.createScheduledPayment, { accountId: "a", type: "topup", recipient: "0912345678", amount: 20000 }],
    [payments.payBill, { billId: "power", amount: 450000 }],
    [features.updateSplitBill, { cancel: true }]
  ]) {
    const out = await call(handler, body, { mock: true, params: { id: "split-demo-001" } });
    assert.equal(out.status, 503);
    assert.equal(out.body, undefined);
  }
});

test("split bill: shares are ticked one by one, settled when all are in, cancelled only while open", async () => {
  const members = JSON.stringify([{ name: "A", amount: 100 }, { name: "B", amount: 100 }]);
  await db.query("INSERT INTO split_bills(id,creator_id,title,total_amount,members,status,updated_at) VALUES ('x','u1','Lẩu',300,$1,'OPEN',now()), ('y','u1','Cà phê',300,$1,'OPEN',now())", [members]);
  const change = (id, body, opts) => call(features.updateSplitBill, body, { params: { id }, ...opts });
  assert.equal((await change("x", { member: 0, paid: true })).body.status, "OPEN");
  const all = await change("x", { member: 1, paid: true });
  assert.equal(all.body.status, "SETTLED");
  assert.ok(all.body.members.every((m) => m.paid));
  assert.equal((await change("x", { cancel: true })).status, 409);
  assert.equal((await change("x", { member: 1, paid: false })).body.status, "OPEN");
  assert.equal((await change("x", { member: 7, paid: true })).status, 400);
  assert.equal((await change("y", { cancel: true }, { userId: "u2" })).status, 404);
  assert.equal((await change("y", { cancel: true })).body.status, "CANCELLED");
  assert.equal((await change("y", { member: 0, paid: true })).status, 409);
  assert.equal(await balance(), 30_000_000, "ticking a share moves no money");
});

test("the sample account refills: bills once a month, money once a day and only when it is low", async () => {
  const refill = async (at) => (await rows(`SELECT ops.refill_sample_account('${at}') AS n`))[0].n;
  const open = async () => (await rows("SELECT name FROM bills WHERE user_id = 'u1' AND status = 'PENDING' ORDER BY name")).map((r) => r.name);
  await refill("2026-12-24 03:00");
  assert.deepEqual(await open(), ["Internet FPT", "Tiền nước", "Tiền điện"].sort());
  assert.equal(await refill("2026-12-24 04:00"), 0);
  await db.exec("UPDATE bills SET status = 'PAID', updated_at = '2026-12-24 04:00' WHERE user_id = 'u1'");
  assert.equal(await refill("2026-12-31 16:59"), 0, "paid this month: not asked again");
  assert.equal(await refill("2026-12-31 17:00"), 3, "January has started in Vietnam");
  assert.deepEqual(await rows("SELECT to_char(due_date, 'YYYY-MM-DD') AS due FROM bills WHERE user_id = 'u1' AND status = 'PENDING' ORDER BY 1"), [{ due: "2027-01-15" }, { due: "2027-01-20" }, { due: "2027-01-25" }]);

  await db.exec("UPDATE accounts SET balance = 1500000 WHERE id = 'acc-main-001'");
  assert.equal(await refill("2027-01-02 03:00"), 1);
  assert.equal(await balance(), 50_000_000);
  assert.deepEqual((await history()).map((l) => [l.type, l.amount, l.description]), [["INCOME", 48_500_000, "Tự động bù số dư (mẫu)"]]);
  await db.exec("UPDATE accounts SET balance = 0 WHERE id = 'acc-main-001'");
  assert.equal(await refill("2027-01-02 09:00"), 0);
  assert.equal(await balance(), 0);
  assert.equal(await balance("foreign"), 7_000_000);
});
