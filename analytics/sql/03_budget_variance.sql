-- =============================================================================
-- 03_budget_variance.sql
-- Business Question: Which users and categories consistently exceed their
-- monthly budgets, and what is the variance between actual spend and limits?
-- =============================================================================

WITH monthly_cat_actual AS (
    SELECT
        u.user_id,
        (f.date_key / 100) * 100 + 1 AS month_key,
        c.category_name,
        SUM(f.amount_vnd) AS actual_spend,
        COUNT(*) AS tx_count
    FROM analytics.fact_transaction AS f
    JOIN analytics.dim_user AS u ON u.user_key = f.user_key
    JOIN analytics.dim_category AS c ON c.category_key = f.category_key
    WHERE f.transaction_type = 'EXPENSE'
      AND f.transaction_status = 'COMPLETED'
    GROUP BY u.user_id, (f.date_key / 100) * 100 + 1, c.category_name
),
budget_comparison AS (
    SELECT
        a.user_id,
        a.month_key,
        a.category_name,
        a.actual_spend,
        COALESCE(
            b.limit_amount,
            AVG(a.actual_spend) OVER (PARTITION BY a.user_id, a.category_name)
        ) AS budget_limit
    FROM monthly_cat_actual AS a
    LEFT JOIN public.budgets AS b
      ON b.user_id = a.user_id
     AND b.category = a.category_name
)
SELECT
    category_name,
    COUNT(*) AS user_months_evaluated,
    COUNT(*) FILTER (WHERE actual_spend > budget_limit) AS over_budget_months,
    ROUND(
        100.0 * COUNT(*) FILTER (WHERE actual_spend > budget_limit) / NULLIF(COUNT(*), 0),
        2
    ) AS breach_rate_pct,
    ROUND(SUM(actual_spend), 0) AS total_actual_spend,
    ROUND(SUM(budget_limit), 0) AS total_budget_limit,
    ROUND(
        100.0 * (SUM(actual_spend) - SUM(budget_limit)) / NULLIF(SUM(budget_limit), 0),
        2
    ) AS budget_variance_pct
FROM budget_comparison
GROUP BY category_name
ORDER BY budget_variance_pct DESC;
