-- =============================================================================
-- 05_recurring_transactions.sql
-- Business Question: How much of total expense is committed to recurring bills
-- (rent, utilities, subscriptions), and which user-category pairs show a
-- consistent ~30-day payment cadence?
-- =============================================================================

WITH expense_cadence AS (
    SELECT
        f.user_key,
        c.category_name,
        d.full_date,
        f.amount_vnd AS amount,
        f.is_recurring,
        d.full_date - LAG(d.full_date) OVER (
            PARTITION BY f.user_key, c.category_name
            ORDER BY d.full_date
        ) AS days_between_tx
    FROM analytics.fact_transaction AS f
    JOIN analytics.dim_category AS c ON c.category_key = f.category_key
    JOIN analytics.dim_date AS d ON d.date_key = f.date_key
    WHERE f.transaction_type = 'EXPENSE'
      AND f.transaction_status = 'COMPLETED'
),
detected_recurring AS (
    SELECT
        user_key,
        category_name,
        COUNT(*) AS occurrences,
        AVG(amount) AS avg_amount,
        STDDEV_POP(amount) / NULLIF(AVG(amount), 0) AS amount_cv,
        AVG(days_between_tx) AS avg_gap_days,
        BOOL_OR(is_recurring) AS flagged_recurring
    FROM expense_cadence
    GROUP BY user_key, category_name
    HAVING BOOL_OR(is_recurring)
        OR (COUNT(*) >= 4 AND AVG(days_between_tx) BETWEEN 25 AND 35 AND COALESCE(STDDEV_POP(amount) / NULLIF(AVG(amount), 0), 1) < 0.20)
)
SELECT
    category_name,
    COUNT(DISTINCT user_key) AS recurring_users,
    SUM(occurrences) AS total_recurring_tx,
    ROUND(AVG(avg_amount), 0) AS avg_monthly_commitment,
    ROUND(AVG(avg_gap_days)::numeric, 1) AS avg_cycle_days,
    ROUND(SUM(occurrences * avg_amount), 0) AS total_recurring_volume
FROM detected_recurring
GROUP BY category_name
ORDER BY total_recurring_volume DESC;
