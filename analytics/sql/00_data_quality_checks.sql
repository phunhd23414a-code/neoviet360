-- =============================================================================
-- 00_data_quality_checks.sql
-- Business Question: Is the NeoViet360 OLTP and analytics star-schema data
-- complete, unique, valid, fresh, and referentially intact before reporting/ML?
-- Expected Result: All anomaly/violation queries return 0 rows; summary row
-- reports 0 nulls, 0 future timestamps, and valid min/max coverage dates.
-- =============================================================================

-- 1. Transactions with missing ownership, NULL critical fields, or non-positive amounts
SELECT
    f.transaction_id,
    f.user_key,
    f.amount,
    f.currency,
    f.source_created_at
FROM analytics.fact_transaction AS f
LEFT JOIN analytics.dim_user AS u ON u.user_key = f.user_key
LEFT JOIN analytics.dim_category AS c ON c.category_key = f.category_key
WHERE u.user_key IS NULL
   OR c.category_key IS NULL
   OR f.amount IS NULL
   OR f.amount <= 0
   OR f.amount_vnd IS NULL
   OR f.amount_vnd <= 0
   OR (f.currency = 'VND' AND f.amount_vnd <> f.amount)
   OR f.currency IS NULL;

-- 2. Transactions dated in the future
SELECT
    transaction_id,
    user_key,
    source_created_at
FROM analytics.fact_transaction
WHERE source_created_at > CURRENT_TIMESTAMP;

-- 3. OLTP account ownership mismatch check (public schema)
SELECT
    t.id AS transaction_id,
    t.user_id,
    a.id AS account_id,
    a.user_id AS account_user_id
FROM public.transactions AS t
JOIN public.accounts AS a
  ON a.id = t.from_account_id OR a.id = t.to_account_id
WHERE a.user_id <> t.user_id;

-- 4. Duplicate transaction fingerprints review queue
SELECT
    user_key,
    source_created_at,
    amount,
    category_key,
    COUNT(*) AS duplicate_count
FROM analytics.fact_transaction
GROUP BY user_key, source_created_at, amount, category_key
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC;

-- 5. Executive Data Quality Summary Scorecard
SELECT
    COUNT(*) AS total_transactions,
    COUNT(DISTINCT user_key) AS distinct_users,
    COUNT(*) FILTER (WHERE amount IS NULL OR amount <= 0 OR amount_vnd IS NULL OR amount_vnd <= 0) AS invalid_amount_count,
    COUNT(*) FILTER (WHERE currency IS NULL) AS null_currency_count,
    COUNT(*) FILTER (WHERE source_created_at > CURRENT_TIMESTAMP) AS future_date_count,
    MIN(source_created_at)::date AS earliest_date,
    MAX(source_created_at)::date AS latest_date,
    EXTRACT(DAY FROM (CURRENT_TIMESTAMP - MAX(source_created_at)))::INTEGER AS freshness_lag_days
FROM analytics.fact_transaction;
