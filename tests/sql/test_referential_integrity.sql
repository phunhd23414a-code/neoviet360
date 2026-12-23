-- =============================================================================
-- tests/sql/test_referential_integrity.sql
-- Automated SQL Referential Integrity assertions across analytics star schema.
-- Convention: Each query returns 0 rows on PASS; any returned row is a FAILURE.
-- =============================================================================

-- Test 1: Zero orphan user_key in fact_transaction
SELECT 'FAIL: orphan_user_key_in_fact_transaction' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction AS f
LEFT JOIN analytics.dim_user AS u ON u.user_key = f.user_key
WHERE u.user_key IS NULL
HAVING COUNT(*) > 0;

-- Test 2: Zero orphan category_key in fact_transaction
SELECT 'FAIL: orphan_category_key_in_fact_transaction' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction AS f
LEFT JOIN analytics.dim_category AS c ON c.category_key = f.category_key
WHERE c.category_key IS NULL
HAVING COUNT(*) > 0;

-- Test 3: Zero orphan date_key in fact_transaction
SELECT 'FAIL: orphan_date_key_in_fact_transaction' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction AS f
LEFT JOIN analytics.dim_date AS d ON d.date_key = f.date_key
WHERE d.date_key IS NULL
HAVING COUNT(*) > 0;

-- Test 4: Zero orphan account_key (when account_key is populated)
SELECT 'FAIL: orphan_account_key_in_fact_transaction' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction AS f
LEFT JOIN analytics.dim_account AS a ON a.account_key = f.account_key
WHERE f.account_key IS NOT NULL
  AND a.account_key IS NULL
HAVING COUNT(*) > 0;

-- Test 5: Fact monthly spending aggregates reconcile with fact_transaction totals
SELECT 'FAIL: monthly_rollup_reconciliation_mismatch' AS test_name, COUNT(*) AS violation_count
FROM (
    SELECT
        COALESCE(SUM(total_expense), 0) AS monthly_expense_sum
    FROM analytics.fact_monthly_spending
) AS m
CROSS JOIN (
    SELECT
        COALESCE(SUM(amount_vnd), 0) AS raw_expense_sum
    FROM analytics.fact_transaction
    WHERE transaction_type = 'EXPENSE'
      AND transaction_status = 'COMPLETED'
) AS raw
WHERE ABS(m.monthly_expense_sum - raw.raw_expense_sum) > 1.0
HAVING COUNT(*) > 0;
