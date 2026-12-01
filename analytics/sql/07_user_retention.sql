-- =============================================================================
-- 07_user_retention.sql
-- Business Question: What percentage of each monthly signup cohort remains
-- actively transacting in Months 0 through 5 after onboarding?
-- =============================================================================

WITH user_cohorts AS (
    SELECT
        user_key,
        DATE_TRUNC('month', created_date)::date AS cohort_month
    FROM analytics.dim_user
    WHERE created_date IS NOT NULL
),
cohort_sizes AS (
    SELECT
        cohort_month,
        COUNT(DISTINCT user_key) AS cohort_size
    FROM user_cohorts
    GROUP BY cohort_month
),
user_months AS (
    SELECT DISTINCT
        f.user_key,
        DATE_TRUNC('month', d.full_date)::date AS activity_month
    FROM analytics.fact_monthly_spending AS f
    JOIN analytics.dim_date AS d ON d.date_key = f.month_key
),
retention_raw AS (
    SELECT
        c.cohort_month,
        (
            (EXTRACT(YEAR FROM um.activity_month) - EXTRACT(YEAR FROM c.cohort_month)) * 12
            + (EXTRACT(MONTH FROM um.activity_month) - EXTRACT(MONTH FROM c.cohort_month))
        )::INTEGER AS month_offset,
        COUNT(DISTINCT um.user_key) AS retained_users
    FROM user_cohorts AS c
    JOIN user_months AS um ON um.user_key = c.user_key
    WHERE um.activity_month >= c.cohort_month
    GROUP BY c.cohort_month, month_offset
)
SELECT
    TO_CHAR(r.cohort_month, 'YYYY-MM') AS cohort_month,
    cs.cohort_size,
    r.month_offset,
    r.retained_users,
    ROUND(100.0 * r.retained_users / NULLIF(cs.cohort_size, 0), 2) AS retention_rate_pct
FROM retention_raw AS r
JOIN cohort_sizes AS cs ON cs.cohort_month = r.cohort_month
WHERE r.month_offset BETWEEN 0 AND 5
ORDER BY r.cohort_month, r.month_offset;
