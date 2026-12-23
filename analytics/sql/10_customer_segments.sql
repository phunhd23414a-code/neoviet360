-- =============================================================================
-- 10_customer_segments.sql
-- Business Question: How do customer segments compare across income, spending,
-- saving rate, transaction cadence, and multi-currency FX adoption?
-- =============================================================================

WITH user_behavior AS (
    SELECT
        u.user_key,
        u.user_id,
        COUNT(DISTINCT (f.date_key / 100)) AS active_months,
        COUNT(*) AS total_tx,
        SUM(f.amount_vnd) FILTER (WHERE f.transaction_type = 'INCOME' AND f.transaction_status = 'COMPLETED') AS total_income,
        SUM(f.amount_vnd) FILTER (WHERE f.transaction_type = 'EXPENSE' AND f.transaction_status = 'COMPLETED') AS total_expense,
        COUNT(*) FILTER (WHERE f.currency <> 'VND') AS fx_tx_count
    FROM analytics.dim_user AS u
    JOIN analytics.fact_transaction AS f ON f.user_key = u.user_key
    GROUP BY u.user_key, u.user_id
),
features AS (
    SELECT
        user_id,
        active_months,
        total_tx::numeric / NULLIF(active_months, 0) AS monthly_tx_frequency,
        COALESCE(total_income, 0) / NULLIF(active_months, 0) AS avg_monthly_income,
        COALESCE(total_expense, 0) / NULLIF(active_months, 0) AS avg_monthly_expense,
        (COALESCE(total_income, 0) - COALESCE(total_expense, 0)) / NULLIF(total_income, 0) AS saving_rate,
        fx_tx_count::numeric / NULLIF(total_tx, 0) AS fx_tx_ratio
    FROM user_behavior
),
segmented AS (
    SELECT
        *,
        CASE
            WHEN fx_tx_ratio >= 0.15 THEN 'GLOBAL_PROFESSIONAL'
            WHEN saving_rate < 0.10 THEN 'BUDGET_STRAINED'
            WHEN saving_rate >= 0.30 THEN 'DISCIPLINED_SAVER'
            ELSE 'LIFESTYLE_SPENDER'
        END AS segment_persona
    FROM features
)
SELECT
    segment_persona,
    COUNT(*) AS user_count,
    ROUND(100.0 * COUNT(*) / NULLIF(SUM(COUNT(*)) OVER (), 0), 2) AS segment_share_pct,
    ROUND(AVG(avg_monthly_income), 0) AS avg_monthly_income,
    ROUND(AVG(avg_monthly_expense), 0) AS avg_monthly_expense,
    ROUND(100.0 * AVG(saving_rate), 2) AS avg_saving_rate_pct,
    ROUND(100.0 * AVG(fx_tx_ratio), 2) AS avg_fx_tx_share_pct,
    ROUND(AVG(monthly_tx_frequency), 1) AS avg_monthly_tx_frequency
FROM segmented
GROUP BY segment_persona
ORDER BY avg_monthly_income DESC;
