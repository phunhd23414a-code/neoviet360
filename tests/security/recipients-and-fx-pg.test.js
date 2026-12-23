// Saved recipients and currency exchange over HTTP, on real SQL with every migration applied (see pgPrisma.js).
const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-recipients";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const { signToken } = require("../../neoviet360-backend/src/controllers/auth.controller");
const app = require("../../neoviet360-backend/src/app");
const { migratedDb, usePg } = require("./pgPrisma");

let db;
let server;
let restore;
const saved = new Map();
const replace = (key, value) => {
  if (!saved.has(key)) saved.set(key, prisma[key]);
  Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
};

/** The Prisma calls of the exchange, as SQL. */
function delegates(q) {
  const rows = (sql, values) => q.query(sql, values).then((r) => r.rows);
  const ACCOUNT = `SELECT id, user_id AS "userId", type::text, name, currency, balance::text, account_number AS "accountNumber" FROM accounts`;
  return {
    account: {
      findUnique: ({ where }) => rows(`${ACCOUNT} WHERE id = $1`, [where.id]).then(([a]) => a || null),
      findFirst: ({ where }) => rows(`${ACCOUNT} WHERE user_id = $1 AND currency = $2 ORDER BY is_default DESC, created_at LIMIT 1`, [where.userId, where.currency]).then(([a]) => a || null),
      updateMany: ({ where, data }) => q.query("UPDATE accounts SET balance = balance - $1 WHERE id = $2 AND user_id = $3 AND balance >= $4",
        [String(data.balance.decrement), where.id, where.userId, String(where.balance.gte)]).then((r) => ({ count: r.affectedRows })),
      update: ({ where, data }) => rows("UPDATE accounts SET balance = balance + $1 WHERE id = $2 RETURNING id, name", [String(data.balance.increment), where.id]).then(([a]) => a),
      create: ({ data }) => rows("INSERT INTO accounts(id,user_id,type,name,currency,balance,account_number,updated_at) VALUES ($1,$2,'CHECKING',$3,$4,$5,$6,now()) RETURNING id, name",
        [crypto.randomUUID(), data.userId, data.name, data.currency, String(data.balance), data.accountNumber]).then(([a]) => a)
    },
    transaction: {
      create: ({ data }) => rows(`INSERT INTO transactions(id,user_id,from_account_id,to_account_id,amount,currency,category,type,status,description,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()) RETURNING id`, [crypto.randomUUID(), data.userId, data.fromAccountId, data.toAccountId || null, String(data.amount), data.currency, data.category, data.type, data.status, data.description]).then(([t]) => t)
    },
    idempotencyKey: {
      findUnique: ({ where: { userId_key: k } }) => rows(`SELECT request_hash AS "requestHash", status_code AS "statusCode", response_body AS "responseBody" FROM idempotency_keys WHERE user_id = $1 AND key = $2`, [k.userId, k.key]).then(([i]) => i || null),
      create: ({ data }) => rows("INSERT INTO idempotency_keys(id,user_id,key,method,path,request_hash,status_code,response_body) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        [crypto.randomUUID(), data.userId, data.key, data.method, data.path, data.requestHash, data.statusCode, JSON.stringify(data.responseBody)])
    }
  };
}

let calls = 0;
async function call(user, method, route, body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${signToken({ id: user, email: `${user}@test`, name: user })}`, "Idempotency-Key": `test-${calls += 1}`, ...headers },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
}
const RATE = 0.00004;
let source = "exchangerate-api";

before(async () => {
  db = await migratedDb();
  restore = usePg(prisma, db);
  const pgTransaction = prisma.$transaction;
  replace("user", { findUnique: async ({ where }) => (await db.query("SELECT id, email, name FROM users WHERE id = $1", [where.id])).rows[0] || null });
  replace("fxRate", { findMany: async () => [["USD", RATE], ["JPY", 0.006]].map(([toCurrency, rate]) => ({ toCurrency, rate: String(rate), source, fetchedAt: new Date() })) });
  for (const [key, value] of Object.entries(delegates(db))) replace(key, value);
  replace("$transaction", (fn) => (typeof fn === "function" ? db.transaction((tx) => fn(delegates(tx))) : pgTransaction(fn)));
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});
beforeEach(async () => {
  resetDbHealthCache();
  source = "exchangerate-api";
  await db.exec(`
    DELETE FROM users;
    INSERT INTO users(id,email,name,updated_at) VALUES ('a','a@test','An',now()),('b','b@test','Bình',now()),('c','c@test','Chi',now());
    INSERT INTO accounts(id,user_id,type,name,balance,currency,account_number,updated_at) VALUES
      ('acc-a','a','CHECKING','Chính',2000000,'VND','100001',now()),('acc-b','b','CHECKING','Chính',0,'VND','200001',now()),('acc-c','c','CHECKING','Chính',0,'VND','300001',now());`);
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  for (const [key, value] of saved) Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
  restore();
  resetDbHealthCache();
  await db.close();
});

describe("recipients", () => {
  it("a number is checked before money is sent: holder, currency, own or not; nothing else about the person", async () => {
    assert.deepEqual((await call("a", "GET", "/transfer/recipient?accountNumber=200001")).body, { accountNumber: "200001", currency: "VND", own: false, holderName: "Bình" });
    assert.equal((await call("a", "GET", "/transfer/recipient?accountNumber=100001")).body.own, true);
    assert.equal((await call("a", "GET", "/transfer/recipient?accountNumber=999999")).status, 404);
    assert.equal((await call("a", "GET", "/transfer/recipient")).status, 400);
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/transfer/recipient?accountNumber=200001`)).status, 401);
  });

  it("are saved once per number, renamed when saved again, and only their owner sees or removes them", async () => {
    const first = await call("a", "POST", "/transfer/recipients", { accountNumber: "200001", name: "Chủ nhà" });
    assert.equal(first.status, 201);
    const second = await call("a", "POST", "/transfer/recipients", { accountNumber: "200001", name: "Bình Trần" });
    assert.equal(second.body.id, first.body.id);
    assert.deepEqual((await call("a", "GET", "/transfer/recipients")).body.saved, [{ id: first.body.id, name: "Bình Trần", accountNumber: "200001", holderName: "Bình", currency: "VND" }]);
    assert.deepEqual((await call("c", "GET", "/transfer/recipients")).body, { saved: [], recent: [] });
    assert.equal((await call("c", "DELETE", `/transfer/recipients/${first.body.id}`)).status, 404);
    assert.equal((await call("a", "DELETE", `/transfer/recipients/${first.body.id}`)).status, 200);
    assert.deepEqual((await call("a", "GET", "/transfer/recipients")).body.saved, []);
  });

  it("refuses an unknown number, an own account, a name that is empty or too long, and more than 50 people", async () => {
    const save = (accountNumber, name) => call("a", "POST", "/transfer/recipients", { accountNumber, name }).then((r) => r.status);
    assert.equal(await save("999999", "X"), 404);
    assert.equal(await save("100001", "Tôi"), 400);
    assert.equal(await save("200001", " "), 400);
    assert.equal(await save("200001", "x".repeat(61)), 400);
    await db.exec(`INSERT INTO accounts(id,user_id,type,name,account_number,updated_at) SELECT 'm'||i,'c','CHECKING','x','7000'||i,now() FROM generate_series(10,59) i;
      INSERT INTO saved_recipients(user_id,account_number,name) SELECT 'a','7000'||i,'x' FROM generate_series(10,59) i;`);
    assert.equal(await save("200001", "Người thứ 51"), 409);
    assert.equal(await save("700010", "Đổi tên"), 201);
  });

  it("people paid before are offered, without those already saved", async () => {
    await db.exec(`INSERT INTO transactions(id,user_id,from_account_id,to_account_id,amount,currency,category,type,status,updated_at) VALUES
      ('t1','a','acc-a','acc-b',1000,'VND','TRANSFER','TRANSFER','COMPLETED',now()),('t2','a','acc-a','acc-b',1000,'VND','TRANSFER','TRANSFER','COMPLETED',now()),
      ('t3','a','acc-a','acc-c',1000,'VND','TRANSFER','TRANSFER','FAILED',now())`);
    assert.deepEqual((await call("a", "GET", "/transfer/recipients")).body.recent, [{ accountNumber: "200001", holderName: "Bình", currency: "VND" }]);
    await call("a", "POST", "/transfer/recipients", { accountNumber: "200001", name: "Bình" });
    assert.deepEqual((await call("a", "GET", "/transfer/recipients")).body.recent, []);
  });

  it("the table is closed to the public API roles", async () => {
    const { rows: [table] } = await db.query("SELECT relrowsecurity AS rls, has_table_privilege('anon', oid, 'SELECT') AS anon, has_table_privilege('authenticated', oid, 'SELECT') AS auth FROM pg_class WHERE relname = 'saved_recipients'");
    assert.deepEqual(table, { rls: true, anon: false, auth: false });
  });
});

describe("currency exchange", () => {
  const exchange = (over, headers) => call("a", "POST", "/fx/exchange", { fromAccountId: "acc-a", toCurrency: "USD", amount: 1000000, rate: RATE, ...over }, headers);
  const balances = async () => Object.fromEntries((await db.query("SELECT currency, balance::float8 AS balance FROM accounts WHERE user_id = 'a'")).rows.map((r) => [r.currency, r.balance]));

  it("takes the amount and 0.5%, opens the account once, and writes both rows", async () => {
    const first = await exchange();
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual([first.body.amount, first.body.fee, first.body.received], [1000000, 5000, 40]);
    assert.deepEqual(await balances(), { VND: 995000, USD: 40 });
    assert.equal((await exchange({ amount: 100000 })).body.toAccountId, first.body.toAccountId);
    assert.deepEqual(await balances(), { VND: 894500, USD: 44 });
    const { rows } = await db.query("SELECT category, type::text, sum(amount)::float8 AS amount FROM transactions WHERE user_id = 'a' GROUP BY 1, 2 ORDER BY 1");
    assert.deepEqual(rows, [{ category: "FEES", type: "EXPENSE", amount: 5500 }, { category: "FX", type: "TRANSFER", amount: 1100000 }]);
  });

  it("the same key moves the money once", async () => {
    const key = { "Idempotency-Key": "same" };
    const [first, again] = [await exchange({}, key), await exchange({}, key)];
    assert.equal(again.headers.get("idempotency-replayed"), "true");
    assert.deepEqual(again.body, first.body);
    assert.deepEqual(await balances(), { VND: 995000, USD: 40 });
  });

  it("moves nothing when the balance, the rate, the source or the account is not right", async () => {
    const status = async (over) => (await exchange(over)).status;
    assert.equal(await status({ amount: 2000000 }), 400); // the fee does not fit
    assert.equal(await status({ rate: RATE * 1.01 }), 409);
    assert.equal(await status({ fromAccountId: "acc-b" }), 404);
    assert.equal(await status({ toCurrency: "XYZ" }), 422);
    assert.equal(await status({ toCurrency: "JPY", rate: 0.006, amount: 100 }), 422); // less than one yen
    for (const bad of [{ amount: -5 }, { amount: 1000.5 }, { rate: 0 }, { extra: 1 }]) assert.equal(await status(bad), 400, JSON.stringify(bad));
    source = "demo-fallback";
    assert.equal(await status({}), 503);
    assert.deepEqual(await balances(), { VND: 2000000 });
    assert.equal((await db.query("SELECT count(*)::int AS n FROM transactions")).rows[0].n, 0);
  });

  it("pays whole yen, never rounded up", async () => {
    assert.equal((await exchange({ toCurrency: "JPY", rate: 0.006, amount: 100100 })).body.received, 600);
  });
});
