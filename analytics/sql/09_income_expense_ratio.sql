-- =============================================================================
-- 09_income_expense_ratio.sql
-- Business Question: How are users distributed across financial health bands
-- (Expense-to-Income ratio), and which users experience chronic negative cashflow?
-- =============================================================================

WITH user_cashflow AS (
    SELECT
        u.user_id,
        COUNT(*) AS active_months,
        AVG(f.total_income) AS avg_monthly_income,
        AVG(f.total_expense) AS avg_monthly_expense,
        AVG(f.net_cashflow) AS avg_net_cashflow,
        COUNT(*) FILTER (WHERE f.net_cashflow < 0) AS deficit_months,
        AVG(f.total_expense) / NULLIF(AVG(f.total_income), 0) AS expense_to_income_ratio
    FROM analytics.fact_monthly_spending AS f
    JOIN analytics.dim_user AS u ON u.user_key = f.user_key
    GROUP BY u.user_id
),
banded AS (
    SELECT
        *,
        CASE
            WHEN expense_to_income_ratio IS NULL THEN 'NO_INCOME_DATA'
            WHEN expense_to_income_ratio < 0.70 THEN 'HEALTHY_SAVER (<70%)'
            WHEN expense_to_income_ratio < 0.90 THEN 'BALANCED (70%-90%)'
            WHEN expense_to_income_ratio <= 1.00 THEN 'STRAINED (90%-100%)'
            ELSE 'DEFICIT (>100%)'
        END AS health_band
    FROM user_cashflow
)
SELECT
    health_band,
    COUNT(*) AS user_count,
    ROUND(100.0 * COUNT(*) / NULLIF(SUM(COUNT(*)) OVER (), 0), 2) AS user_share_pct,
    ROUND(AVG(avg_monthly_income), 0) AS avg_monthly_income,
    ROUND(AVG(avg_monthly_expense), 0) AS avg_monthly_expense,
    ROUND(AVG(avg_net_cashflow), 0) AS avg_net_cashflow,
    ROUND(AVG(100.0 * deficit_months / NULLIF(active_months, 0)), 1) AS avg_deficit_month_pct
FROM banded
GROUP BY health_band
ORDER BY AVG(expense_to_income_ratio) ASC NULLS LAST;
