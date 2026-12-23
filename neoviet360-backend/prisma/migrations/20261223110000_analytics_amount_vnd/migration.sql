-- The warehouse kept one amount per row. Staging loaded VND amounts under the original currency label
-- (a USD row held millions), so totals per currency were wrong. Now "amount" is the original amount in
-- "currency" and "amount_vnd" is its VND value; totals always use "amount_vnd".

ALTER TABLE analytics.staging_synthetic_transactions
    ADD COLUMN IF NOT EXISTS amount_vnd NUMERIC(18, 2),
    ADD COLUMN IF NOT EXISTS account_id TEXT;
ALTER TABLE analytics.fact_transaction ADD COLUMN IF NOT EXISTS amount_vnd NUMERIC(18, 2);

-- Only VND rows have a known VND value; the next refresh rebuilds the others.
UPDATE analytics.fact_transaction SET amount_vnd = amount WHERE amount_vnd IS NULL AND currency = 'VND';

CREATE TABLE IF NOT EXISTS analytics.staging_synthetic_accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    account_type TEXT NOT NULL,
    currency TEXT NOT NULL,
    loaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE analytics.staging_synthetic_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE analytics.staging_synthetic_accounts FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON TABLE analytics.staging_synthetic_accounts FROM %I', r);
        END IF;
    END LOOP;
END $$;
