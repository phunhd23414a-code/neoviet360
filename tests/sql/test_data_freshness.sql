-- =============================================================================
-- tests/sql/test_data_freshness.sql
-- Automated SQL Data Freshness & Coverage assertions for analytics warehouse.
-- Convention: Each query returns 0 rows on PASS; any returned row is a FAILURE.
-- =============================================================================

-- Test 1: fact_transaction must not be empty
SELECT 'FAIL: empty_fact_transaction' AS test_name, COUNT(*) AS row_count
FROM analytics.fact_transaction
HAVING COUNT(*) = 0;

-- Test 2: Latest transaction must be within 90 days of CURRENT_TIMESTAMP
SELECT
    'FAIL: stale_transaction_data' AS test_name,
    MAX(source_created_at) AS latest_tx,
    EXTRACT(DAY FROM (CURRENT_TIMESTAMP - MAX(source_created_at)))::INTEGER AS lag_days
FROM analytics.fact_transaction
HAVING MAX(source_created_at) < CURRENT_TIMESTAMP - INTERVAL '90 days';

-- Test 3: Dataset must cover at least 300 days for meaningful seasonal/ML modeling
SELECT
    'FAIL: insufficient_date_coverage' AS test_name,
    MIN(source_created_at)::date AS earliest_date,
    MAX(source_created_at)::date AS latest_date
FROM analytics.fact_transaction
HAVING (MAX(source_created_at)::date - MIN(source_created_at)::date) < 300;

-- Test 4: fact_monthly_spending must have been refreshed within the last 30 days
SELECT
    'FAIL: stale_monthly_rollup' AS test_name,
    MAX(loaded_at) AS last_loaded_at
FROM analytics.fact_monthly_spending
HAVING MAX(loaded_at) IS NULL
    OR MAX(loaded_at) < CURRENT_TIMESTAMP - INTERVAL '30 days';
