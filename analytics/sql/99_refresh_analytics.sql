-- =============================================================================
-- 99_refresh_analytics.sql
-- Full rebuild of the analytics star schema from analytics.staging_synthetic_*.
-- Run it in one transaction: psql -1 -f, or load_synthetic_staging.py --refresh.
--
-- The warehouse holds ONLY the simulated dataset. Rows of real app users (public.*)
-- are never copied here: every signed-in user can query this schema through the
-- AI SQL assistant, so copying them would show one customer's money to another.
-- =============================================================================

-- 0. Never replace a filled warehouse with nothing, or with amounts of unknown VND value.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM analytics.staging_synthetic_transactions)
       OR NOT EXISTS (SELECT 1 FROM analytics.staging_synthetic_users) THEN
        RAISE EXCEPTION 'Staging is empty: run src/pipeline/load_synthetic_staging.py first';
    END IF;
    IF EXISTS (SELECT 1 FROM analytics.staging_synthetic_transactions WHERE amount_vnd IS NULL) THEN
        RAISE EXCEPTION 'Staging rows without amount_vnd: reload them with load_synthetic_staging.py';
    END IF;
END $$;

TRUNCATE
    analytics.fact_transaction,
    analytics.fact_daily_cashflow,
    analytics.fact_monthly_spending,
    analytics.dim_user,
    analytics.dim_account,
    analytics.dim_category,
    analytics.dim_date
RESTART IDENTITY;

-- 1. dim_date: every day from the first day of the first month (month_key needs it). Days are UTC.
INSERT INTO analytics.dim_date (
    date_key, full_date, year, quarter, month, week, day_of_week, is_weekend, is_month_start, is_month_end
)
WITH bounds AS (
    SELECT
        DATE_TRUNC('month', MIN(created_at AT TIME ZONE 'UTC')) AS min_date,
        DATE_TRUNC('day', MAX(created_at AT TIME ZONE 'UTC')) AS max_date
    FROM analytics.staging_synthetic_transactions
)
SELECT
    TO_CHAR(calendar_date, 'YYYYMMDD')::INTEGER,
    calendar_date::date,
    EXTRACT(YEAR FROM calendar_date)::SMALLINT,
    EXTRACT(QUARTER FROM calendar_date)::SMALLINT,
    EXTRACT(MONTH FROM calendar_date)::SMALLINT,
    EXTRACT(WEEK FROM calendar_date)::SMALLINT,
    EXTRACT(DOW FROM calendar_date)::SMALLINT,
    EXTRACT(ISODOW FROM calendar_date) IN (6, 7),
    calendar_date::date = DATE_TRUNC('month', calendar_date)::date,
    calendar_date::date = (DATE_TRUNC('month', calendar_date) + INTERVAL '1 month - 1 day')::date
FROM bounds,
     GENERATE_SERIES(bounds.min_date, bounds.max_date, INTERVAL '1 day') AS dates(calendar_date);

-- 2. dim_user
INSERT INTO analytics.dim_user (user_id, email, created_date)
SELECT id, email, created_at
FROM analytics.staging_synthetic_users
ORDER BY id;

-- 3. dim_account
INSERT INTO analytics.dim_account (account_id, user_id, account_type, currency)
SELECT id, user_id, account_type, currency
FROM analytics.staging_synthetic_accounts
ORDER BY id;

-- 4. dim_category
INSERT INTO analytics.dim_category (category_name, category_group, is_income, is_expense)
SELECT
    category,
    CASE
        WHEN BOOL_OR(transaction_type = 'INCOME') AND BOOL_OR(transaction_type = 'EXPENSE') THEN 'MIXED'
        WHEN BOOL_OR(transaction_type = 'INCOME') THEN 'INCOME'
        ELSE 'EXPENSE'
    END,
    BOOL_OR(transaction_type = 'INCOME'),
    BOOL_OR(transaction_type = 'EXPENSE')
FROM analytics.staging_synthetic_transactions
GROUP BY category
ORDER BY category;

-- 5. fact_transaction: "amount" is in "currency", "amount_vnd" is its VND value.
INSERT INTO analytics.fact_transaction (
    transaction_id, user_key, date_key, account_key, category_key,
    amount, currency, amount_vnd, transaction_type, transaction_status, source_created_at
)
SELECT
    t.id,
    u.user_key,
    TO_CHAR(t.created_at AT TIME ZONE 'UTC', 'YYYYMMDD')::INTEGER,
    a.account_key,
    c.category_key,
    t.amount,
    t.currency,
    t.amount_vnd,
    t.transaction_type,
    t.status,
    t.created_at
FROM analytics.staging_synthetic_transactions AS t
JOIN analytics.dim_user AS u ON u.user_id = t.user_id
JOIN analytics.dim_category AS c ON c.category_name = t.category
LEFT JOIN analytics.dim_account AS a ON a.account_id = t.account_id;

-- 6. Daily and monthly rollups, in VND
INSERT INTO analytics.fact_daily_cashflow (
    user_key, date_key, total_income, total_expense, net_cashflow, transaction_count
)
SELECT user_key, date_key, income, expense, income - expense, transaction_count
FROM (
    SELECT
        user_key,
        date_key,
        COALESCE(SUM(amount_vnd) FILTER (WHERE transaction_type = 'INCOME' AND transaction_status = 'COMPLETED'), 0) AS income,
        COALESCE(SUM(amount_vnd) FILTER (WHERE transaction_type = 'EXPENSE' AND transaction_status = 'COMPLETED'), 0) AS expense,
        COUNT(*) AS transaction_count
    FROM analytics.fact_transaction
    GROUP BY user_key, date_key
) AS daily;

INSERT INTO analytics.fact_monthly_spending (
    user_key, month_key, total_income, total_expense, net_cashflow, saving_rate, transaction_count
)
SELECT
    user_key,
    month_key,
    income,
    expense,
    income - expense,
    ROUND(100 * (income - expense) / NULLIF(income, 0), 4),
    transaction_count
FROM (
    SELECT
        user_key,
        (date_key / 100) * 100 + 1 AS month_key,
        SUM(total_income) AS income,
        SUM(total_expense) AS expense,
        SUM(transaction_count) AS transaction_count
    FROM analytics.fact_daily_cashflow
    GROUP BY user_key, (date_key / 100) * 100 + 1
) AS monthly;
