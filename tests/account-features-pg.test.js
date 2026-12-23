// Card lock, budget limits, savings goals and "read" marks over HTTP, stored by real SQL; and the demo answers when the database is down.
const { after, before, beforeEach, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-features";

const prisma = require("../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../neoviet360-backend/src/utils/dbHealth");
const { budgetWindow } = require("../neoviet360-backend/src/utils/budgetSpending");
const app = require("../neoviet360-backend/src/app");
const { migratedDb } = require("./security/pgPrisma");

const VN = 7 * 3600_000;
const vnToday = () => new Date(Date.now() + VN).toISOString().slice(0, 10);
const token = (id, mock = false) => jwt.sign({ typ: "access", sub: id, email: `${id}@example.com`, name: id, fullName: id, mock }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

let db;
let server;
const saved = [];
const put = (target, key, value) => {
  saved.push([target, key, Object.getOwnPropertyDescriptor(target, key), target[key]]);
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
};
const rows = (sql, values) => db.query(sql, values).then((r) => r.rows);
const one = (sql, values) => rows(sql, values).then((r) => r[0] || null);
const count = (sql, values) => db.query(sql, values).then((r) => ({ count: r.affectedRows }));

async function call(method, url, { user = "u1", body, mock } = {}) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
    method,
    headers: { Authorization: `Bearer ${token(user, mock)}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: res.status, mode: res.headers.get("x-neoviet-mode"), body: await res.json() };
}

before(async () => {
  db = await migratedDb();
  const card = `id, user_id AS "userId", last4, brand, type::text, is_frozen AS "isFrozen", card_number AS "cardNumber"`;
  put(prisma, "$queryRaw", async () => [{ ok: 1 }]);
  put(prisma.user, "findUnique", ({ where }) => one(`SELECT id, email, name FROM users WHERE id = $1`, [where.id]));
  put(prisma.card, "findUnique", ({ where }) => one(`SELECT ${card} FROM cards WHERE id = $1`, [where.id]));
  put(prisma.card, "update", ({ where, data }) => one(`UPDATE cards SET is_frozen = $1 WHERE id = $2 RETURNING ${card}`, [data.isFrozen, where.id]));
  put(prisma.card, "findMany", ({ where }) => rows(`SELECT ${card} FROM cards WHERE user_id = $1 ORDER BY id`, [where.userId]));
  put(prisma.savingsGoal, "findUnique", ({ where }) => one(`SELECT id, user_id AS "userId", name, deadline FROM savings_goals WHERE id = $1`, [where.id]));
  put(prisma.savingsGoal, "update", ({ where, data }) => one("UPDATE savings_goals SET name = coalesce($1, name) WHERE id = $2 RETURNING id, name", [data.name ?? null, where.id]));
  put(prisma.savingsGoal, "deleteMany", ({ where }) => count("DELETE FROM savings_goals WHERE id = $1 AND user_id = $2", [where.id, where.userId]));
  put(prisma.notification, "updateMany", ({ where, data }) => count("UPDATE notifications SET is_read = $1 WHERE user_id = $2 AND is_read = $3", [data.isRead, where.userId, where.isRead]));
  put(prisma.budget, "create", ({ data }) => one(
    `INSERT INTO budgets(id, user_id, category, limit_amount, period, start_date, end_date, updated_at) VALUES ('b-new', $1, $2, $3, $4::text::"BudgetPeriod", $5, $6, now())
     RETURNING id, category, limit_amount AS "limitAmount", period::text`,
    [data.userId, data.category, data.limitAmount, data.period, data.startDate, data.endDate]
  ).then((row) => ({ ...row, startDate: data.startDate, endDate: data.endDate })));
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
});

after(async () => {
  for (const [target, key, own, value] of saved.reverse()) {
    if (own) Object.defineProperty(target, key, own);
    else { delete target[key]; if (target[key] === undefined) target[key] = value; }
  }
  resetDbHealthCache();
  await new Promise((r) => server.close(r));
  await db.close();
});

beforeEach(async () => {
  resetDbHealthCache();
  await db.exec(`
    DELETE FROM users WHERE id IN ('u1','u2');
    INSERT INTO users(id,email,name,updated_at) VALUES ('u1','u1@example.com','Một',now()), ('u2','u2@example.com','Hai',now());
    INSERT INTO accounts(id,user_id,name,account_number,updated_at) VALUES ('a1','u1','A','1001',now());
    INSERT INTO cards(id,user_id,account_id,card_number,last4,brand,limit_amount,expires_at,updated_at) VALUES ('c1','u1','a1','card_x','1111','VISA',1,'2028-12-31',now());
    INSERT INTO savings_goals(id,user_id,name,target_amount,deadline,updated_at) VALUES ('g1','u1','Mua nhà',500000000,'2026-01-01',now());
    INSERT INTO notifications(id,user_id,title,message) VALUES ('n1','u1','Một','x'), ('n2','u1','Hai','x'), ('n3','u2','Của người khác','x');`);
});

describe("card lock", () => {
  const frozen = () => one("SELECT is_frozen AS f FROM cards WHERE id = 'c1'").then((r) => r.f);

  it("goes to the state that was asked for, however often it is sent", async () => {
    for (let i = 0; i < 2; i += 1) {
      const res = await call("PUT", "/api/cards/c1/freeze", { body: { isFrozen: true } });
      assert.equal(res.status, 200);
      assert.equal(res.body.isFrozen, true);
      assert.equal(await frozen(), true);
    }
    assert.equal((await call("GET", "/api/cards")).body[0].isFrozen, true);
    await call("PUT", "/api/cards/c1/freeze", { body: { isFrozen: false } });
    assert.equal(await frozen(), false);
  });

  it("still changes to the other state without a body, and refuses other people's cards and other fields", async () => {
    assert.equal((await call("PUT", "/api/cards/c1/freeze")).body.isFrozen, true);
    assert.equal((await call("PUT", "/api/cards/c1/freeze", { user: "u2", body: { isFrozen: false } })).status, 404);
    assert.equal((await call("PUT", "/api/cards/c1/freeze", { body: { isFrozen: false, limitAmount: 9 } })).status, 400);
    assert.equal(await frozen(), true);
  });
});

it("a new limit without dates covers the whole current month in Vietnam", async () => {
  const { status, body } = await call("POST", "/api/budgets", { body: { category: "FOOD", limitAmount: 3000000 } });
  assert.equal(status, 201);
  const month = vnToday().slice(0, 7);
  assert.equal(new Date(Date.parse(body.startDate) + VN).toISOString(), `${month}-01T00:00:00.000Z`);
  assert.ok(new Date(Date.parse(body.endDate) + VN).toISOString().startsWith(month));
  const { from, before: end } = budgetWindow(body);
  assert.equal(from.toISOString(), body.startDate);
  assert.equal(end.getTime() - 1, Date.parse(body.endDate));
});

describe("savings goals", () => {
  it("are deleted by their owner only", async () => {
    assert.equal((await call("DELETE", "/api/savings/g1", { user: "u2" })).status, 404);
    assert.equal((await rows("SELECT 1 FROM savings_goals WHERE id = 'g1'")).length, 1);
    assert.equal((await call("DELETE", "/api/savings/g1")).status, 200);
    assert.equal((await rows("SELECT 1 FROM savings_goals WHERE id = 'g1'")).length, 0);
    assert.equal((await call("DELETE", "/api/savings/g1")).status, 404);
  });

  it("cannot get a deadline in the past; a late goal can still be renamed", async () => {
    const past = await call("POST", "/api/savings", { body: { name: "Xe", targetAmount: 5000000, deadline: "2020-01-01" } });
    assert.equal(past.status, 400);
    assert.match(past.body.message, /từ hôm nay/);
    assert.equal((await call("PUT", "/api/savings/g1", { body: { deadline: "2020-01-01" } })).status, 400);
    assert.equal((await call("PUT", "/api/savings/g1", { body: { name: "Căn hộ" } })).body.name, "Căn hộ");
  });
});

it("marks every notification of this person as read, nobody else's", async () => {
  const res = await call("POST", "/api/notifications/read-all");
  assert.deepEqual([res.status, res.body.count], [200, 2]);
  assert.deepEqual(await rows("SELECT id FROM notifications WHERE NOT is_read ORDER BY id"), [{ id: "n3" }]);
});

it("answers from the sample data when the session is a demo one", async () => {
  const cards = await call("GET", "/api/cards", { mock: true });
  assert.equal(cards.mode, "demo");
  const id = cards.body[0].id;
  assert.equal((await call("PUT", `/api/cards/${id}/freeze`, { mock: true, body: { isFrozen: false } })).body.isFrozen, false);
  assert.equal((await call("PUT", `/api/cards/${id}/freeze`, { mock: true, body: { isFrozen: true } })).body.isFrozen, true);
  assert.equal((await call("POST", "/api/notifications/read-all", { mock: true })).status, 200);
  const [goal] = (await call("GET", "/api/savings", { mock: true })).body;
  assert.equal((await call("DELETE", `/api/savings/${goal.id}`, { mock: true })).status, 200);
  assert.equal((await call("DELETE", "/api/savings/unknown", { mock: true })).status, 404);
});

it("the page shows the same two demo cards as the server", async () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../banking/cards.js"), "utf8");
  const samples = new Function(`${source}; return CardsPage.SAMPLES;`)();
  const cards = (await call("GET", "/api/cards", { mock: true })).body;
  const pick = (c) => [c.id, c.last4, c.brand, c.type, Number(c.limitAmount), new Date(c.expiresAt).getTime(), c.isFrozen];
  assert.deepEqual(samples.map(pick), cards.map(pick));
});

it("the test rows of the demo shop get Vietnamese names, rows of other shops keep theirs", async () => {
  const sql = fs.readFileSync(path.resolve(__dirname, "../neoviet360-backend/prisma/migrations/20261224040000_demo_shop_labels/migration.sql"), "utf8");
  await db.exec(`
    INSERT INTO users(id,email,name,updated_at) VALUES ('shop','demo-merchant@neoviet360.local','Demo',now());
    INSERT INTO merchants(id,user_id,name,bank_bin,account_number,account_name,updated_at) VALUES ('m1','shop','Demo','970436','0','DEMO',now()), ('m2','u1','Khác','970436','1','KHAC',now());
    INSERT INTO payment_intents(id,merchant_id,amount_vnd,reference_code,description,qr_payload,expires_at,updated_at) VALUES
      ('p1','m1',150000,'R1','Don hang demo','q',now(),now()), ('p2','m1',85000,'R2','E2E tx-timeout fix','q',now(),now()),
      ('p3','m1',1,'R3','Bàn 04','q',now(),now()), ('p4','m2',1,'R4','Don hang demo','q',now(),now());`);
  for (let i = 0; i < 2; i += 1) await db.exec(sql);
  assert.deepEqual(await rows("SELECT id, description AS d, amount_vnd::int AS a FROM payment_intents ORDER BY id"), [
    { id: "p1", d: "Đơn hàng số 1 (mẫu)", a: 150000 }, { id: "p2", d: "Đơn hàng số 3 (mẫu)", a: 85000 }, { id: "p3", d: "Bàn 04", a: 1 }, { id: "p4", d: "Don hang demo", a: 1 }
  ]);
});
