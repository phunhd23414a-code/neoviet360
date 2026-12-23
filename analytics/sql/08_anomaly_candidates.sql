-- =============================================================================
-- 08_anomaly_candidates.sql
-- Business Question: Which completed expense transactions exhibit statistical
-- amount spikes (Z-score > 3.0), unusual late-night timing (01:00-04:00 UTC),
-- or high-value foreign currency risk signals?
-- =============================================================================

WITH user_category_stats AS (
    SELECT
        user_key,
        category_key,
        COUNT(*) AS cat_tx_count,
        AVG(amount_vnd) AS mean_amount,
        NULLIF(STDDEV_POP(amount_vnd), 0) AS std_amount
    FROM analytics.fact_transaction
    WHERE transaction_type = 'EXPENSE'
      AND transaction_status = 'COMPLETED'
    GROUP BY user_key, category_key
),
scored_tx AS (
    SELECT
        f.transaction_id,
        u.user_id,
        c.category_name,
        f.amount,
        f.amount_vnd,
        f.currency,
        f.source_created_at,
        EXTRACT(HOUR FROM f.source_created_at AT TIME ZONE 'UTC')::INTEGER AS tx_hour_utc,
        ROUND((f.amount_vnd - s.mean_amount) / COALESCE(s.std_amount, s.mean_amount * 0.25), 2) AS z_score,
        ROUND(f.amount_vnd / NULLIF(s.mean_amount, 0), 2) AS ratio_to_mean,
        f.is_anomaly AS model_flagged_anomaly
    FROM analytics.fact_transaction AS f
    JOIN analytics.dim_user AS u ON u.user_key = f.user_key
    JOIN analytics.dim_category AS c ON c.category_key = f.category_key
    JOIN user_category_stats AS s
      ON s.user_key = f.user_key
     AND s.category_key = f.category_key
    WHERE f.transaction_type = 'EXPENSE'
      AND f.transaction_status = 'COMPLETED'
      AND s.cat_tx_count >= 5
)
SELECT
    transaction_id,
    user_id,
    category_name,
    amount,
    amount_vnd,
    currency,
    source_created_at,
    tx_hour_utc,
    z_score,
    ratio_to_mean,
    CASE
        WHEN z_score >= 4.0 THEN 'EXTREME_AMOUNT_SPIKE'
        WHEN tx_hour_utc BETWEEN 1 AND 4 AND ratio_to_mean >= 2.5 THEN 'LATE_NIGHT_HIGH_VALUE'
        WHEN currency <> 'VND' AND ratio_to_mean >= 3.0 THEN 'HIGH_VALUE_FX_ANOMALY'
        ELSE 'STATISTICAL_OUTLIER'
    END AS candidate_reason,
    model_flagged_anomaly
FROM scored_tx
WHERE z_score > 3.0
   OR (tx_hour_utc BETWEEN 1 AND 4 AND ratio_to_mean >= 2.5)
   OR model_flagged_anomaly = TRUE
ORDER BY z_score DESC NULLS LAST, amount_vnd DESC
LIMIT 100;
