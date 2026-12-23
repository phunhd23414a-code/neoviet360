-- =============================================================================
-- 02_category_spending.sql
-- Business Question: Which spending categories dominate total expense volume,
-- what is their average ticket size, and how concentrated is spending?
-- =============================================================================

WITH category_agg AS (
    SELECT
        c.category_name,
        c.category_group,
        COUNT(*) AS transaction_count,
        COUNT(DISTINCT f.user_key) AS unique_users,
        SUM(f.amount_vnd) AS total_expense,
        AVG(f.amount_vnd) AS avg_ticket_size,
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY f.amount_vnd) AS median_ticket_size
    FROM analytics.fact_transaction AS f
    JOIN analytics.dim_category AS c ON c.category_key = f.category_key
    WHERE f.transaction_type = 'EXPENSE'
      AND f.transaction_status = 'COMPLETED'
    GROUP BY c.category_name, c.category_group
)
SELECT
    DENSE_RANK() OVER (ORDER BY total_expense DESC) AS spend_rank,
    category_name,
    category_group,
    transaction_count,
    unique_users,
    ROUND(total_expense, 0) AS total_expense,
    ROUND(avg_ticket_size, 0) AS avg_ticket_size,
    ROUND(median_ticket_size::numeric, 0) AS median_ticket_size,
    ROUND(
        100.0 * total_expense / NULLIF(SUM(total_expense) OVER (), 0),
        2
    ) AS expense_share_pct,
    ROUND(
        100.0 * SUM(total_expense) OVER (ORDER BY total_expense DESC)
        / NULLIF(SUM(total_expense) OVER (), 0),
        2
    ) AS cumulative_share_pct
FROM category_agg
ORDER BY total_expense DESC;
