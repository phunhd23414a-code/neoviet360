const assert = require("node:assert/strict");
const { validateAndHardenSql } = require("../../neoviet360-ai/dist/nl2sql/sqlValidator");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log("Running sql-validator.test.js...");

test("accepts valid analytics.* SELECT join and appends LIMIT 200", () => {
  const res = validateAndHardenSql(
    "SELECT c.category_name, SUM(f.amount) AS total_spend FROM analytics.fact_transaction f JOIN analytics.dim_category c ON f.category_key = c.category_key WHERE f.transaction_type = 'EXPENSE' GROUP BY c.category_name ORDER BY total_spend DESC"
  );
  assert.equal(res.valid, true);
  assert.equal(res.limitApplied, 200);
  assert.match(res.sql, /LIMIT 200$/);
  assert.ok(res.tables.includes("analytics.fact_transaction"));
  assert.ok(res.tables.includes("analytics.dim_category"));
});

test("preserves valid LIMIT <= 200 and clamps LIMIT > 200", () => {
  const small = validateAndHardenSql("SELECT currency, COUNT(*) AS cnt FROM analytics.fact_transaction GROUP BY currency LIMIT 10");
  assert.equal(small.valid, true);
  assert.equal(small.limitApplied, 10);

  const huge = validateAndHardenSql("SELECT currency, COUNT(*) AS cnt FROM analytics.fact_transaction GROUP BY currency LIMIT 5000");
  assert.equal(huge.valid, true);
  assert.equal(huge.limitApplied, 200);
  assert.match(huge.sql, /LIMIT 200$/);
});

test("accepts CTE referencing whitelisted analytics.* tables", () => {
  const res = validateAndHardenSql(`
    WITH monthly AS (
      SELECT month_key, SUM(total_expense) AS exp
      FROM analytics.fact_monthly_spending
      GROUP BY month_key
    )
    SELECT month_key, exp FROM monthly ORDER BY month_key DESC LIMIT 12
  `);
  assert.equal(res.valid, true);
  assert.deepEqual(res.tables, ["analytics.fact_monthly_spending"]);
});

test("strips markdown sql fences and trailing semicolon", () => {
  const res = validateAndHardenSql("```sql\nSELECT COUNT(*) AS n FROM analytics.dim_user;\n```");
  assert.equal(res.valid, true);
  assert.ok(!res.sql.includes("```"));
  assert.ok(!res.sql.endsWith(";"));
});

test("blocks DML / DDL statements", () => {
  for (const bad of [
    "DELETE FROM analytics.fact_transaction",
    "DROP TABLE analytics.fact_transaction",
    "UPDATE analytics.dim_user SET created_date = CURRENT_DATE",
    "INSERT INTO analytics.dim_category (category_name) VALUES ('x')",
    "TRUNCATE analytics.fact_daily_cashflow"
  ]) {
    const res = validateAndHardenSql(bad);
    assert.equal(res.valid, false, `Should reject: ${bad}`);
  }
});

test("blocks multi-statement stacked queries and SQL comments", () => {
  assert.equal(validateAndHardenSql("SELECT 1 FROM analytics.dim_user; DROP TABLE public.users").valid, false);
  assert.equal(validateAndHardenSql("SELECT COUNT(*) FROM analytics.dim_user -- bypass").valid, false);
  assert.equal(validateAndHardenSql("SELECT /* x */ COUNT(*) FROM analytics.dim_user").valid, false);
});

test("blocks non-whitelisted tables like public.users and pg_catalog", () => {
  assert.equal(validateAndHardenSql("SELECT id FROM public.users LIMIT 5").valid, false);
  assert.equal(validateAndHardenSql("SELECT * FROM users LIMIT 5").valid, false);
  assert.equal(validateAndHardenSql("SELECT * FROM pg_catalog.pg_tables LIMIT 5").valid, false);
});

test("blocks sensitive PII columns (email, password_hash) and dangerous functions", () => {
  assert.equal(validateAndHardenSql("SELECT email FROM analytics.dim_user LIMIT 5").valid, false);
  assert.equal(validateAndHardenSql("SELECT pg_sleep(5) FROM analytics.dim_user LIMIT 1").valid, false);
});

console.log(`sql-validator.test.js: ${passed} passed`);
