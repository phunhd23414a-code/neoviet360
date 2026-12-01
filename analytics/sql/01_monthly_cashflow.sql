-- =============================================================================
-- 01_monthly_cashflow.sql
-- Business Question: How do platform-wide monthly income, expenses, net cashflow,
-- active users, and month-over-month (MoM) spending growth evolve over time?
-- =============================================================================

WITH monthly_totals AS (
    SELECT
        TO_CHAR(d.full_date, 'YYYY-MM') AS month_str,
        d.year,
        d.month,
        d.month IN (1, 2, 11, 12) AS is_holiday_season,
        COUNT(DISTINCT f.user_key) AS active_users,
        SUM(f.transaction_count) AS total_transactions,
        SUM(f.total_income) AS total_income,
        SUM(f.total_expense) AS total_expense,
        SUM(f.net_cashflow) AS net_cashflow
    FROM analytics.fact_monthly_spending AS f
    JOIN analytics.dim_date AS d ON d.date_key = f.month_key
    GROUP BY TO_CHAR(d.full_date, 'YYYY-MM'), d.year, d.month
)
SELECT
    month_str,
    is_holiday_season,
    active_users,
    total_transactions,
    ROUND(total_income, 0) AS total_income,
    ROUND(total_expense, 0) AS total_expense,
    ROUND(net_cashflow, 0) AS net_cashflow,
    ROUND(100.0 * net_cashflow / NULLIF(total_income, 0), 2) AS saving_rate_pct,
    ROUND(
        100.0 * (total_expense - LAG(total_expense) OVER (ORDER BY year, month))
        / NULLIF(LAG(total_expense) OVER (ORDER BY year, month), 0),
        2
    ) AS expense_mom_growth_pct
FROM monthly_totals
ORDER BY year, month;
