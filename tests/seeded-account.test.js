// The seeded live account: what a new seed writes, and the one-time SQL correction of what the old seed wrote.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-seeded-account-secret-0123456789";
const { seedDatabase } = require("../neoviet360-backend/prisma/seed");
const prisma = require("../neoviet360-backend/src/config/prisma");
const { noteDbStatus, resetDbHealthCache } = require("../neoviet360-backend/src/utils/dbHealth");
const { getBills } = require("../neoviet360-backend/src/controllers/features.controller");
const authGuard = require("../neoviet360-backend/src/middleware/authGuard");
const jwt = require("jsonwebtoken");

const demo = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "../data", `${name}.json`), "utf8"));
const backend = path.join(__dirname, "../neoviet360-backend/prisma");

async function seedAt(now) {
  const written = {};
  const table = (name) => ({
    findUnique: async () => null,
    count: async () => 0,
    upsert: async ({ create }) => { (written[name] ||= []).push(create); return { id: "u1", ...create }; },
    createMany: async ({ data }) => { (written[name] ||= []).push(...data); }
  });
  const prismaClient = new Proxy({}, { get: (_, name) => table(name) });
  await seedDatabase({ prismaClient, now, env: { ADMIN_EMAIL: "admin@example.vn", ADMIN_PASSWORD: "long-enough-1" } });
  return written;
}

test("a new seed is consistent: goals fit the savings, dates lie ahead, one salary, budgets as in the demo", async () => {
  for (const now of [new Date("2027-01-31T10:00:00Z"), new Date("2026-12-03T10:00:00Z")]) {
    const w = await seedAt(now);
    const savings = w.account.find((a) => a.type === "SAVINGS").balance;
    assert.ok(w.savingsGoal.reduce((sum, g) => sum + g.currentAmount, 0) <= savings);
    [...w.savingsGoal.map((g) => g.deadline), ...w.bill.map((b) => b.dueDate)].forEach((d) => assert.ok(d > now, String(d)));
    const income = w.transaction.filter((t) => t.type === "INCOME");
    assert.equal(income.length, 1);
    assert.ok(income[0].createdAt <= now);
    assert.ok(w.transaction.every((t) => t.description.endsWith("(mẫu)")));
    const limits = demo("budgets").budgets.filter((b) => b.enabled !== false).map((b) => b.limit).sort((a, b) => a - b);
    assert.deepEqual(w.budget.map((b) => b.limitAmount).sort((a, b) => a - b), limits);
  }
});

describe("correction of the old seed's rows", () => {
  let pg;
  const sql = fs.readFileSync(path.join(backend, "ops/20261223_correct_seeded_demo_rows.sql"), "utf8");
  const tables = ["users", "accounts", "transactions", "budgets", "savings_goals", "bills", "notifications", "rewards"];
  const dump = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await pg.query(`SELECT * FROM ${t} ORDER BY id`)).rows])));
  const one = async (query) => (await pg.query(query)).rows[0];

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    pg = new PGlite();
    const root = path.join(backend, "migrations");
    for (const name of fs.readdirSync(root).filter((n) => /^\d+_/.test(n)).sort()) await pg.exec(fs.readFileSync(path.join(root, name, "migration.sql"), "utf8"));
  });
  after(() => pg.close());

  test("does nothing on a database without the seeded account", async () => {
    await pg.exec(sql);
    assert.ok(Object.values(await dump()).every((rows) => rows.length === 0));
  });

  test("corrects the seed's rows once and leaves visitors' and other users' rows alone", async () => {
    const seedRows = (user, account, at, p) => `
      INSERT INTO savings_goals (id, user_id, name, target_amount, current_amount, deadline, created_at, updated_at) VALUES
        ('${p}g1','${user}','Mua nhà',500000000,170000000,'2027-12-31',${at},${at}), ('${p}g2','${user}','Du lịch Nhật Bản',80000000,45000000,'2026-06-30',${at},${at});
      INSERT INTO bills (id, user_id, name, amount, category, due_date, is_recurring, created_at, updated_at) VALUES
        ('${p}b1','${user}','Tiền điện',450000,'UTILITIES','2026-06-25',true,${at},${at}), ('${p}b2','${user}','Tiền nước',180000,'UTILITIES','2026-06-20',true,${at},${at}),
        ('${p}b3','${user}','Internet FPT',250000,'UTILITIES','2026-06-15',true,${at},${at});
      INSERT INTO budgets (id, user_id, category, limit_amount, start_date, end_date, created_at, updated_at) VALUES ('${p}u1','${user}','FOOD',10000000,'2026-11-01','2026-11-30',${at},${at});
      INSERT INTO notifications (id, user_id, title, message, created_at) VALUES ('${p}n1','${user}','Đăng nhập mới','Phát hiện đăng nhập từ thiết bị mới',${at}),
        ('${p}n2','${user}','Cảnh báo ngân sách','Bạn đã chi tiêu 80% ngân sách tháng này',${at});
      INSERT INTO rewards (id, user_id, points, description, created_at) VALUES ('${p}r1','${user}',150,'Welcome bonus',${at});
      INSERT INTO transactions (id, user_id, from_account_id, amount, category, description, type, created_at, updated_at) VALUES
        ('${p}t1','${user}',${account},60000,'FOOD','Giao dịch mẫu #1','EXPENSE',${at} - interval '20 days',${at}), ('${p}t2','${user}',${account},70000,'HEALTH','Giao dịch mẫu #50','EXPENSE',${at} - interval '2 days',${at}),
        ('${p}t3','${user}',${account},10000,'TRANSFER','E2E AML test','TRANSFER',${at} + interval '5 days',${at});`;
    const seededAt = "timestamp '2026-11-13 08:00'";
    await pg.exec(`
      INSERT INTO users (id, email, name, updated_at) VALUES ('admin','a@example.vn','A',now()), ('other','b@example.vn','B',now());
      INSERT INTO accounts (id, user_id, name, balance, account_number, created_at, updated_at) VALUES
        ('acc-main-001','admin','Tài khoản chính',147490000,'1234567890',${seededAt},now()), ('acc-other','other','X',5,'99',${seededAt},now());
      ${seedRows("admin", "'acc-main-001'", seededAt, "s-")}
      ${seedRows("other", "'acc-other'", seededAt, "o-")}`);
    // The same texts, but written by a visitor days later; the visitor's transfer to a friend stays too.
    await pg.exec(seedRows("admin", "'acc-main-001'", "timestamp '2026-11-20 08:00'", "v-")
      .replace("Giao dịch mẫu #1'", "Trả bạn'").replace("Giao dịch mẫu #50'", "Mua thuốc'").replace("'E2E AML test'", "'Trả tiền ăn'").replace("Bạn đã chi", "Đã chi"));
    const start = await dump();
    await pg.exec(sql);
    const fixed = await dump();

    for (const t of tables) {
      const byId = new Map(fixed[t].map((r) => [r.id, r]));
      for (const row of start[t].filter((r) => /^(o-|v-|other|admin|acc-)/.test(r.id))) assert.deepEqual(byId.get(row.id), row, `${t} ${row.id} changed`);
    }
    assert.deepEqual(fixed.savings_goals.filter((g) => g.id.startsWith("s-")).map((g) => Number(g.current_amount)), [35000000, 12000000]);
    assert.equal((await one("SELECT count(*)::int n FROM savings_goals WHERE id LIKE 's-%' AND deadline < now()")).n, 0);
    const due = fixed.bills.filter((b) => b.id.startsWith("s-"));
    assert.deepEqual(due.map((b) => b.due_date.getDate()), [25, 20, 15]);
    due.forEach((b) => assert.ok(b.due_date > new Date(Date.now() - 864e5) && b.due_date < new Date(Date.now() + 32 * 864e5)));
    assert.equal(Number((await one("SELECT limit_amount n FROM budgets WHERE id = 's-u1'")).n), 8000000);
    assert.equal(Number((await one("SELECT limit_amount n FROM budgets WHERE user_id = 'admin' AND category = 'BILLS'")).n), 2000000);
    assert.equal(fixed.notifications.filter((n) => n.id.startsWith("s-") && /thiết bị mới|80%/.test(n.message)).length, 0);
    assert.deepEqual(fixed.transactions.filter((t) => t.id.startsWith("s-")).map((t) => t.description), ["Ăn trưa (mẫu)", "Khám bệnh (mẫu)", "Chuyển khoản thử nghiệm (mẫu)"]);
    const income = fixed.transactions.filter((t) => t.type === "INCOME");
    assert.ok(income.some((t) => t.id === "seed-income-2026-11"));
    assert.ok(income.every((t) => t.user_id === "admin" && Number(t.amount) === 35000000 && t.created_at <= new Date()));

    await pg.exec(sql);
    assert.deepEqual(await dump(), fixed, "the second run must change nothing");
  });
});

test("a monthly sample bill of the shared account shows its next due date; a customer's own late bill stays late", async () => {
  const bills = [
    { id: "b1", isRecurring: true, status: "PENDING", dueDate: new Date("2026-01-31T00:00:00Z") },
    { id: "b2", isRecurring: false, status: "PENDING", dueDate: new Date("2026-01-31T00:00:00Z") }
  ];
  const saved = prisma.bill;
  Object.defineProperty(prisma, "bill", { value: { findMany: async () => bills }, configurable: true, writable: true });
  noteDbStatus(true);
  const read = (email) => new Promise((resolve, reject) => getBills({ userId: "u", user: { email } }, { set() {}, json: resolve }, reject));
  try {
    const shared = await read("admin@neoviet360.vn");
    assert.ok(shared[0].dueDate > new Date(Date.now() - 2 * 864e5) && shared[0].dueDate < new Date(Date.now() + 32 * 864e5));
    assert.equal(shared[1].dueDate, bills[1].dueDate);
    assert.deepEqual(await read("someone@example.vn"), bills);
  } finally {
    Object.defineProperty(prisma, "bill", { value: saved, configurable: true, writable: true });
    resetDbHealthCache();
  }
});

test("a signed-in request asks the database once: the user lookup is the health check", async () => {
  const token = jwt.sign({ sub: "u1", typ: "access" }, process.env.JWT_SECRET, { algorithm: "HS256" });
  const saved = [["user", prisma.user], ["$queryRaw", prisma.$queryRaw]];
  const set = (key, value) => Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
  let lookups = 0;
  let probes = 0;
  let down = false;
  set("user", { findUnique: async () => { lookups += 1; if (down) throw new Error("unreachable"); return { id: "u1" }; } });
  set("$queryRaw", async () => { probes += 1; return [{ ok: 1 }]; });
  const pass = async () => {
    const req = { headers: { authorization: `Bearer ${token}` } };
    await new Promise((resolve, reject) => authGuard(req, {}, (err) => (err ? reject(err) : resolve())));
    return req;
  };
  try {
    resetDbHealthCache();
    assert.equal((await pass()).user.mock, undefined);
    assert.deepEqual([lookups, probes], [1, 0]);
    down = true;
    assert.equal((await pass()).user.mock, true);
    await pass(); // the failure is remembered briefly: no new wait for a database that just failed
    assert.deepEqual([lookups, probes], [2, 0]);
  } finally {
    saved.forEach(([key, value]) => set(key, value));
    resetDbHealthCache();
  }
});
