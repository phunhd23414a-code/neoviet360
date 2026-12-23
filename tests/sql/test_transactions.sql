-- =============================================================================
-- tests/sql/test_transactions.sql
-- Automated SQL Data Quality assertions for analytics.fact_transaction.
-- Convention: Each query returns 0 rows on PASS; any returned row is a FAILURE.
-- =============================================================================

-- Test 1: No NULL or non-positive amounts
SELECT 'FAIL: non_positive_or_null_amount' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction
WHERE amount IS NULL OR amount <= 0
HAVING COUNT(*) > 0;

-- Test 1b: "amount" is in "currency" and "amount_vnd" is its VND value (a USD amount is far below its VND value)
SELECT 'FAIL: amount_vnd_inconsistent' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction
WHERE amount_vnd IS NULL
   OR amount_vnd <= 0
   OR (currency = 'VND' AND amount_vnd <> amount)
   OR (currency <> 'VND' AND amount_vnd <= amount * 10)
HAVING COUNT(*) > 0;

-- Test 2: No duplicate transaction_id primary business keys
SELECT 'FAIL: duplicate_transaction_id' AS test_name, COUNT(*) AS violation_count
FROM (
    SELECT transaction_id
    FROM analytics.fact_transaction
    GROUP BY transaction_id
    HAVING COUNT(*) > 1
) AS dups
HAVING COUNT(*) > 0;

-- Test 3: All transaction types must be valid enum values
SELECT 'FAIL: invalid_transaction_type' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction
WHERE transaction_type NOT IN ('INCOME', 'EXPENSE', 'TRANSFER')
HAVING COUNT(*) > 0;

-- Test 4: All currencies must belong to the supported NeoViet360 FX set
SELECT 'FAIL: unsupported_currency' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction
WHERE currency NOT IN ('VND', 'USD', 'EUR', 'SGD', 'JPY')
HAVING COUNT(*) > 0;

-- Test 5: No future transaction timestamps
SELECT 'FAIL: future_transaction_timestamp' AS test_name, COUNT(*) AS violation_count
FROM analytics.fact_transaction
WHERE source_created_at > CURRENT_TIMESTAMP
HAVING COUNT(*) > 0;
