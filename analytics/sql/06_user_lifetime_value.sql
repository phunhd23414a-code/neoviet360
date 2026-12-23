-- =============================================================================
-- 06_user_lifetime_value.sql
-- Business Question: Which customers generate the highest cumulative transaction
-- volume, multi-currency FX activity, and engagement tenure across NeoViet360?
-- =============================================================================

WITH user_activity AS (
    SELECT
        u.user_key,
        u.user_id,
        u.created_date,
        COUNT(DISTINCT (f.date_key / 100)) AS active_months,
        COUNT(*) AS total_transactions,
        SUM(f.amount_vnd) FILTER (WHERE f.transaction_type = 'INCOME' AND f.transaction_status = 'COMPLETED') AS lifetime_income,
        SUM(f.amount_vnd) FILTER (WHERE f.transaction_type = 'EXPENSE' AND f.transaction_status = 'COMPLETED') AS lifetime_expense,
        SUM(f.amount_vnd) FILTER (WHERE f.currency <> 'VND' AND f.transaction_status = 'COMPLETED') AS lifetime_fx_volume,
        COUNT(*) FILTER (WHERE f.currency <> 'VND') AS fx_transaction_count
    FROM analytics.dim_user AS u
    LEFT JOIN analytics.fact_transaction AS f ON f.user_key = u.user_key
    GROUP BY u.user_key, u.user_id, u.created_date
),
scored AS (
    SELECT
        user_id,
        created_date,
        active_months,
        total_transactions,
        COALESCE(lifetime_income, 0) AS lifetime_income,
        COALESCE(lifetime_expense, 0) AS lifetime_expense,
        COALESCE(lifetime_fx_volume, 0) AS lifetime_fx_volume,
        ROUND(
            (COALESCE(lifetime_income, 0) + COALESCE(lifetime_expense, 0)) / NULLIF(active_months, 0),
            0
        ) AS avg_monthly_volume,
        ROUND(
            100.0 * COALESCE(lifetime_fx_volume, 0)
            / NULLIF(COALESCE(lifetime_income, 0) + COALESCE(lifetime_expense, 0), 0),
            2
        ) AS fx_volume_share_pct,
        -- Estimated interchange + FX spread revenue proxy (0.35% domestic spend + 0.90% FX volume)
        ROUND(
            0.0035 * COALESCE(lifetime_expense, 0) + 0.0090 * COALESCE(lifetime_fx_volume, 0),
            0
        ) AS estimated_ltv_revenue_vnd
    FROM user_activity
)
SELECT
    NTILE(4) OVER (ORDER BY estimated_ltv_revenue_vnd DESC) AS ltv_quartile,
    user_id,
    created_date,
    active_months,
    total_transactions,
    ROUND(lifetime_income, 0) AS lifetime_income,
    ROUND(lifetime_expense, 0) AS lifetime_expense,
    avg_monthly_volume,
    fx_volume_share_pct,
    estimated_ltv_revenue_vnd
FROM scored
ORDER BY estimated_ltv_revenue_vnd DESC;
