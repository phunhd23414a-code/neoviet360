// Star schema refresh on real SQL: VND totals for foreign currency rows, only the simulated dataset, no silent wipe.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { migratedDb } = require("./security/pgPrisma");

const read = (p) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf8");
const refresh = () => db.transaction((tx) => tx.exec(read("analytics/sql/99_refresh_analytics.sql")));
let db;
before(async () => { db = await migratedDb(); });
after(() => db.close());

test("refuses to rebuild from an empty staging area", async () => {
  await assert.rejects(refresh(), /Staging is empty/);
});

test("totals use the VND value, the original amount keeps its currency, app users stay out", async () => {
  await db.exec(`
    INSERT INTO users(id,email,name,updated_at) VALUES ('real','real@test','R',now());
    INSERT INTO transactions(id,user_id,amount,category,type,updated_at) VALUES ('real-tx','real',999,'FOOD','EXPENSE',now());
    INSERT INTO analytics.staging_synthetic_users(id,email,income_monthly,created_at) VALUES ('s1','s1@synthetic',1,'2026-11-01');
    INSERT INTO analytics.staging_synthetic_accounts(id,user_id,account_type,currency) VALUES ('acc','s1','CHECKING','USD');
    INSERT INTO analytics.staging_synthetic_transactions(id,user_id,account_id,amount,currency,amount_vnd,category,transaction_type,status,created_at) VALUES
      ('t1','s1','acc',100,'USD',2540000,'FOOD_DINING','EXPENSE','COMPLETED','2026-11-05T23:30:00Z'),
      ('t2','s1','acc',60000,'VND',60000,'FOOD_DINING','EXPENSE','COMPLETED','2026-11-06T01:00:00Z'),
      ('t3','s1','acc',10000000,'VND',10000000,'SALARY','INCOME','COMPLETED','2026-11-06T01:00:00Z');`);
  for (let i = 0; i < 2; i += 1) {
    await refresh();
    const rows = (sql) => db.query(sql).then((r) => r.rows);
    assert.deepEqual(await rows("SELECT total_expense::int AS e, total_income::int AS i, transaction_count AS n FROM analytics.fact_monthly_spending"), [{ e: 2600000, i: 10000000, n: 3 }]);
    assert.deepEqual(await rows("SELECT amount::int AS a, amount_vnd::int AS v, date_key FROM analytics.fact_transaction WHERE currency='USD'"), [{ a: 100, v: 2540000, date_key: 20261105 }]);
    assert.deepEqual(await rows("SELECT user_id FROM analytics.dim_user"), [{ user_id: "s1" }]);
    for (const file of ["test_transactions", "test_referential_integrity"]) {
      for (const result of await db.exec(read(`tests/sql/${file}.sql`))) assert.deepEqual(result.rows, []);
    }
    for (const file of fs.readdirSync(path.resolve(__dirname, "../analytics/sql")).filter((f) => /^(0|10)/.test(f))) {
      await db.exec(read(`analytics/sql/${file}`)); // every catalogued query runs
    }
  }
});

test("stops when a staging row has no VND value", async () => {
  await db.exec("UPDATE analytics.staging_synthetic_transactions SET amount_vnd = NULL WHERE id = 't1'");
  await assert.rejects(refresh(), /without amount_vnd/);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM analytics.fact_transaction")).rows[0].n, 3);
});
