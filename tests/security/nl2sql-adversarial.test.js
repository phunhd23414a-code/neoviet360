const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { validateAndHardenSql } = require("../../neoviet360-ai/dist/nl2sql/sqlValidator");

describe("NL2SQL Validator Adversarial Suite", () => {
  it("rejects SELECT * and table.* anywhere (outer, CTE, subquery, UNION) while allowing COUNT(*)", () => {
    const disallowed = [
      "SELECT * FROM analytics.dim_user LIMIT 10",
      "SELECT u.* FROM analytics.dim_user u LIMIT 10",
      "SELECT analytics.dim_user.* FROM analytics.dim_user LIMIT 10",
      "WITH c AS (SELECT * FROM analytics.dim_user) SELECT user_key FROM c LIMIT 10",
      "SELECT user_key FROM (SELECT * FROM analytics.dim_user) sub LIMIT 10",
      "SELECT * FROM (SELECT user_key FROM analytics.dim_user) sub LIMIT 10",
      "SELECT s.* FROM (SELECT user_key FROM analytics.dim_user) s LIMIT 10",
      "SELECT user_key FROM analytics.dim_user UNION SELECT * FROM analytics.dim_user LIMIT 10"
    ];
    for (const q of disallowed) {
      const res = validateAndHardenSql(q);
      assert.equal(res.valid, false, `Must reject SELECT *: ${q}`);
    }

    const okCount = validateAndHardenSql(
      "SELECT COUNT(*) AS total_users FROM analytics.dim_user LIMIT 10"
    );
    assert.equal(okCount.valid, true, "COUNT(*) must remain allowed");
  });

  it("blocks PII columns anywhere: SELECT, WHERE, ORDER BY, aliases, subqueries, CTEs, quoted identifiers", () => {
    const piiQueries = [
      "SELECT email FROM analytics.dim_user LIMIT 5",
      'SELECT "email" FROM analytics.dim_user LIMIT 5',
      'SELECT "EMAIL" FROM analytics.dim_user LIMIT 5',
      "SELECT u.email FROM analytics.dim_user u LIMIT 5",
      "SELECT u.email AS contact FROM analytics.dim_user u LIMIT 5",
      "SELECT user_key FROM analytics.dim_user WHERE email LIKE '%@neoviet360.vn' LIMIT 5",
      "SELECT user_key FROM analytics.dim_user ORDER BY email LIMIT 5",
      "SELECT user_key FROM analytics.dim_user GROUP BY user_key, email LIMIT 5",
      "SELECT (SELECT email FROM analytics.dim_user LIMIT 1) AS x FROM analytics.dim_date LIMIT 5",
      "WITH leak AS (SELECT user_key, email FROM analytics.dim_user) SELECT user_key FROM leak LIMIT 5",
      "SELECT user_key FROM (SELECT user_key, email FROM analytics.dim_user) t LIMIT 5",
      "SELECT user_key AS email FROM analytics.dim_user LIMIT 5",
      "SELECT phone FROM analytics.dim_user LIMIT 5",
      "SELECT phone_number FROM analytics.dim_user LIMIT 5",
      "SELECT full_name FROM analytics.dim_user LIMIT 5",
      "SELECT national_id FROM analytics.dim_user LIMIT 5",
      "SELECT cccd FROM analytics.dim_user LIMIT 5",
      "SELECT password_hash FROM analytics.dim_user LIMIT 5"
    ];

    for (const q of piiQueries) {
      const res = validateAndHardenSql(q);
      assert.equal(res.valid, false, `Must block PII query: ${q}`);
    }
  });

  it("blocks whole-row references and row-serialization functions like row_to_json, to_jsonb, json_agg, casts", () => {
    const wholeRowQueries = [
      "SELECT u FROM analytics.dim_user u LIMIT 5",
      "SELECT dim_user FROM analytics.dim_user LIMIT 5",
      "SELECT analytics.dim_user FROM analytics.dim_user LIMIT 5",
      "SELECT u::text FROM analytics.dim_user u LIMIT 5",
      "SELECT CAST(u AS text) FROM analytics.dim_user u LIMIT 5",
      "SELECT row_to_json(u) FROM analytics.dim_user u LIMIT 5",
      "SELECT pg_catalog.row_to_json(u) FROM analytics.dim_user u LIMIT 5",
      "SELECT to_json(u) FROM analytics.dim_user u LIMIT 5",
      "SELECT to_jsonb(u) FROM analytics.dim_user u LIMIT 5",
      "SELECT json_agg(u) FROM analytics.dim_user u LIMIT 5",
      "SELECT jsonb_agg(u) FROM analytics.dim_user u LIMIT 5",
      "SELECT array_agg(u) FROM analytics.dim_user u LIMIT 5",
      "WITH c AS (SELECT user_key FROM analytics.dim_user) SELECT c FROM c LIMIT 5"
    ];

    for (const q of wholeRowQueries) {
      const res = validateAndHardenSql(q);
      assert.equal(res.valid, false, `Must block whole-row / serialization query: ${q}`);
    }
  });

  it("blocks multiple statements, non-SELECT, and system schemas", () => {
    const bad = [
      "SELECT user_key FROM analytics.dim_user; SELECT user_key FROM analytics.dim_user",
      "SELECT user_key INTO analytics.tmp FROM analytics.dim_user",
      "DELETE FROM analytics.dim_user",
      "UPDATE analytics.dim_user SET created_date = CURRENT_DATE",
      "COPY analytics.dim_user TO STDOUT",
      "SELECT tablename FROM pg_catalog.pg_tables LIMIT 5",
      "SELECT table_name FROM information_schema.tables LIMIT 5",
      "SELECT user_key FROM analytics.dim_user WHERE EXISTS (SELECT 1 FROM information_schema.columns)",
      "SELECT id FROM public.users LIMIT 5",
      "SELECT id FROM auth.users LIMIT 5",
      "SELECT pg_catalog.pg_sleep(5) FROM analytics.dim_user LIMIT 1"
    ];
    for (const q of bad) {
      const res = validateAndHardenSql(q);
      assert.equal(res.valid, false, `Must block query: ${q}`);
    }
  });

  it("enforces LIMIT including LIMIT ALL, LIMIT 0, and UNION queries", () => {
    const noLimit = validateAndHardenSql("SELECT user_key FROM analytics.dim_user");
    assert.equal(noLimit.valid, true);
    assert.equal(noLimit.limitApplied, 200);
    assert.match(noLimit.sql, /\bLIMIT\s+200$/);

    const limitAll = validateAndHardenSql("SELECT user_key FROM analytics.dim_user LIMIT ALL");
    assert.equal(limitAll.valid, false, "LIMIT ALL must be rejected");

    const limitZero = validateAndHardenSql("SELECT user_key FROM analytics.dim_user LIMIT 0");
    assert.equal(limitZero.valid, false, "LIMIT 0 must be rejected");

    const unionHuge = validateAndHardenSql(
      "SELECT user_key FROM analytics.dim_user UNION SELECT user_key FROM analytics.dim_user LIMIT 9999"
    );
    assert.equal(unionHuge.valid, true);
    assert.equal(unionHuge.limitApplied, 200);
    assert.match(unionHuge.sql, /\bLIMIT\s+200$/);
  });
});
