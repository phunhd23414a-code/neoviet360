// The public account's sample spending goes on after the seed: every month has some, and nothing is added twice.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { migratedDb } = require("./security/pgPrisma");

let db;
const extend = async (now) => (await db.query(`SELECT ops.extend_sample_account('${now}') AS n`)).rows[0].n;
const months = async () => (await db.query(`
  SELECT to_char(created_at + interval '7 hours', 'YYYY-MM') AS m, type::text AS type, sum(amount)::int AS total, count(DISTINCT category)::int AS categories
    FROM transactions WHERE user_id = 'u1' GROUP BY 1, 2 ORDER BY 1, 2`)).rows;
before(async () => { db = await migratedDb(); });
after(() => db.close());

test("does nothing without the seeded account", async () => {
  assert.equal(await extend("2026-12-24 05:00"), 0);
});

test("fills the gap since the seed, in every category, and never twice", async () => {
  await db.exec(`
    INSERT INTO users(id,email,name,updated_at) VALUES ('u1','a@test','A',now()), ('u2','b@test','B',now());
    INSERT INTO accounts(id,user_id,type,name,balance,account_number,updated_at) VALUES ('acc-main-001','u1','CHECKING','Chính',147500000,'1',now()), ('other','u2','CHECKING','Khác',5,'2',now());
    INSERT INTO transactions(id,user_id,from_account_id,amount,category,description,type,created_at,updated_at) VALUES ('old','u1','acc-main-001',50000,'FOOD','Cà phê (mẫu)','EXPENSE','2026-11-13 07:05','2026-11-13 07:05');
    INSERT INTO transactions(id,user_id,amount,category,description,type,created_at,updated_at) VALUES ('seed-income-2026-11','u1',35000000,'SALARY','Lương tháng (mẫu)','INCOME','2026-11-05 02:00','2026-11-05 02:00');`);
  const now = "2026-12-23 17:30"; // 00:30 on the 24th in Vietnam
  assert.ok(await extend(now) > 40);
  assert.equal(await extend(now), 0);
  const december = (await months()).find((r) => r.m === "2026-12" && r.type === "EXPENSE");
  assert.ok(december.total > 4_000_000 && december.total < 18_000_000, String(december.total));
  assert.equal(december.categories, 7);
  assert.deepEqual((await months()).filter((r) => r.type === "INCOME").map((r) => [r.m, r.total]), [["2026-11", 35000000], ["2026-12", 35000000]]);
  const odd = await db.query(`SELECT id FROM transactions WHERE created_at > '${now}' OR amount <= 0 OR description NOT LIKE '%(mẫu)' OR user_id <> 'u1'`);
  assert.deepEqual(odd.rows, []);
  assert.equal(Number((await db.query("SELECT balance FROM accounts WHERE id='acc-main-001'")).rows[0].balance), 147500000);
});

test("hour by hour gives the same rows as one late run, and later months stay plausible", async () => {
  for (let hour = 0; hour < 24 * 6; hour += 1) await extend(new Date(Date.parse("2026-12-23T18:00:00Z") + hour * 3600e3).toISOString().slice(0, 19));
  const ids = () => db.query("SELECT id FROM transactions WHERE id LIKE 'seed-exp-%' ORDER BY id").then((r) => r.rows.map((x) => x.id));
  const hourly = await ids();
  await db.exec("DELETE FROM transactions WHERE id LIKE 'seed-exp-2026-12-2%'");
  await extend("2026-12-29T17:00:00");
  assert.deepEqual(await ids(), hourly);
  await extend("2028-01-01T00:00:00");
  const spent = (await months()).filter((r) => r.type === "EXPENSE" && r.m > "2026-12" && r.m < "2028-01");
  assert.equal(spent.length, 12);
  assert.ok(spent.every((r) => r.total > 4_000_000 && r.total < 18_000_000 && r.categories >= 5), JSON.stringify(spent));
  console.log(spent.map((r) => r.total).join(" "));
});
