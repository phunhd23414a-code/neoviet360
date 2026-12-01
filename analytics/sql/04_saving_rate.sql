-- =============================================================================
-- 04_saving_rate.sql
-- Business Question: How does the monthly saving rate trend over time, and
-- what is the 3-month rolling average saving rate across the user base?
-- =============================================================================

WITH platform_monthly AS (
    SELECT
        TO_CHAR(d.full_date, 'YYYY-MM') AS month_str,
        d.year,
        d.month,
        SUM(f.total_income) AS total_income,
        SUM(f.total_expense) AS total_expense,
        AVG(f.saving_rate) AS mean_user_saving_rate,
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY f.saving_rate) AS median_user_saving_rate,
        COUNT(*) FILTER (WHERE f.net_cashflow < 0) AS negative_cashflow_users,
        COUNT(*) AS active_users
    FROM analytics.fact_monthly_spending AS f
    JOIN analytics.dim_date AS d ON d.date_key = f.month_key
    GROUP BY TO_CHAR(d.full_date, 'YYYY-MM'), d.year, d.month
),
with_rates AS (
    SELECT
        *,
        100.0 * (total_income - total_expense) / NULLIF(total_income, 0) AS weighted_saving_rate_pct
    FROM platform_monthly
)
SELECT
    month_str,
    active_users,
    negative_cashflow_users,
    ROUND(100.0 * negative_cashflow_users / NULLIF(active_users, 0), 2) AS deficit_user_share_pct,
    ROUND(weighted_saving_rate_pct, 2) AS weighted_saving_rate_pct,
    ROUND(
        AVG(weighted_saving_rate_pct) OVER (
            ORDER BY year, month
            ROWS BETWEEN 2 PRECEDING AND CURRENT ROW
        ),
        2
    ) AS rolling_3m_saving_rate_pct,
    ROUND(mean_user_saving_rate::numeric, 2) AS mean_user_saving_rate_pct,
    ROUND(median_user_saving_rate::numeric, 2) AS median_user_saving_rate_pct
FROM with_rates
ORDER BY year, month;
