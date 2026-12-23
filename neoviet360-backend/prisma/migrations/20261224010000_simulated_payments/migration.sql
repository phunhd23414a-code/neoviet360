-- Payments on the simulated bank for the signed-in account: results of scheduled payments, a trigger that wakes the
-- dispatcher when one is due, and sample data of the public account that keeps itself usable.
-- Safe while the previous code runs (only additions), and safe to run twice.
-- Migration: 20261224010000_simulated_payments

ALTER TABLE "scheduled_payments" ADD COLUMN IF NOT EXISTS "day_of_month" INTEGER;

CREATE TABLE IF NOT EXISTS "scheduled_payment_runs" (
    "id" TEXT NOT NULL,
    "scheduled_payment_id" TEXT NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "detail" TEXT,
    "transaction_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "scheduled_payment_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "scheduled_payment_runs_status_check" CHECK ("status" IN ('PAID', 'FAILED', 'SKIPPED')),
    CONSTRAINT "scheduled_payment_runs_scheduled_payment_id_fkey" FOREIGN KEY ("scheduled_payment_id")
        REFERENCES "scheduled_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "scheduled_payment_runs_scheduled_payment_id_due_at_key" ON "scheduled_payment_runs"("scheduled_payment_id", "due_at");

ALTER TABLE "scheduled_payment_runs" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "scheduled_payment_runs" FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON TABLE public.scheduled_payment_runs FROM %I', r);
        END IF;
    END LOOP;
END $$;

-- As in 20261223000000_outbox_pg_cron, and also when a scheduled payment is due.
CREATE OR REPLACE FUNCTION "ops"."dispatch_outbox_if_due"(p_now timestamptz DEFAULT now())
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
    v_secret text;
    v_request bigint;
BEGIN
    IF extract(minute FROM p_now)::int % 10 <> 0 AND NOT EXISTS (
        SELECT 1 FROM public.outbox_events
         WHERE (status = 'pending' AND next_attempt_at <= p_now)
            OR (status = 'leased' AND leased_until < p_now)
    ) AND NOT EXISTS (
        SELECT 1 FROM public.scheduled_payments WHERE is_active AND next_run_at <= p_now AT TIME ZONE 'UTC'
    ) THEN
        RETURN NULL;
    END IF;

    SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'outbox_dispatch_secret';
    IF v_secret IS NULL THEN
        RAISE EXCEPTION 'Vault secret outbox_dispatch_secret is missing'; -- shows as failed in cron.job_run_details
    END IF;

    SELECT net.http_post(
        url := 'https://neoviet360.vercel.app/api/internal/outbox/dispatch',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
        timeout_milliseconds := 30000
    ) INTO v_request;
    RETURN v_request;
END
$fn$;
REVOKE ALL ON FUNCTION "ops"."dispatch_outbox_if_due"(timestamptz) FROM PUBLIC;

-- The public account (acc-main-001) is shared by every visitor. Two things run out: its bills, once paid, and its money.
-- * Bills: each of the seed's three monthly bills is there again in a month in which it is neither unpaid nor paid.
-- * Money: below 20 million the main account goes back to 50 million, at most once a day, as a marked history row.
-- A second run in the same month or day changes nothing. Returns the number of rows added.
CREATE OR REPLACE FUNCTION "ops"."refill_sample_account"(p_now timestamp DEFAULT (now() AT TIME ZONE 'UTC'))
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
    v_user text;
    v_balance numeric;
    v_today date := (p_now + interval '7 hours')::date; -- Vietnam's day; created_at holds UTC
    v_month date := date_trunc('month', (p_now + interval '7 hours'))::date;
    v_bills integer;
    v_added integer := 0;
BEGIN
    SELECT user_id, balance INTO v_user, v_balance FROM public.accounts WHERE id = 'acc-main-001' FOR UPDATE;
    IF v_user IS NULL THEN
        RETURN 0;
    END IF;

    INSERT INTO public.bills (id, user_id, name, amount, category, due_date, is_recurring, status, created_at, updated_at)
    SELECT 'seed-bill-' || b.key || '-' || to_char(v_month, 'YYYY-MM'), v_user, b.name, b.amount, 'UTILITIES',
           CASE WHEN v_month + b.day - 1 >= v_today THEN v_month + b.day - 1
                ELSE (v_month + interval '1 month')::date + b.day - 1 END + interval '2 hours',
           true, 'PENDING', p_now, p_now
      FROM (VALUES ('internet', 'Internet FPT', 250000, 15), ('water', 'Tiền nước', 180000, 20), ('power', 'Tiền điện', 450000, 25)) AS b(key, name, amount, day)
     WHERE NOT EXISTS (
        SELECT 1 FROM public.bills o
         WHERE o.user_id = v_user AND o.name = b.name
           AND (o.status IN ('PENDING', 'OVERDUE') OR (o.status = 'PAID' AND o.updated_at + interval '7 hours' >= v_month)))
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS v_bills = ROW_COUNT;

    IF v_balance < 20000000 THEN
        INSERT INTO public.transactions
            (id, user_id, to_account_id, amount, currency, category, description, type, status, created_at, updated_at)
        VALUES ('seed-refill-' || v_today, v_user, 'acc-main-001', 50000000 - v_balance, 'VND', 'OTHER',
                'Tự động bù số dư (mẫu)', 'INCOME', 'COMPLETED', p_now, p_now)
        ON CONFLICT (id) DO NOTHING;
        GET DIAGNOSTICS v_added = ROW_COUNT;
        IF v_added = 1 THEN
            UPDATE public.accounts SET balance = 50000000, updated_at = p_now WHERE id = 'acc-main-001';
        END IF;
    END IF;
    RETURN v_bills + v_added;
END
$fn$;
REVOKE ALL ON FUNCTION "ops"."refill_sample_account"(timestamp) FROM PUBLIC;

-- Without pg_cron (CI, local databases) the function exists but nothing is scheduled.
DO $$ BEGIN
    IF to_regnamespace('cron') IS NOT NULL THEN
        PERFORM ops.refill_sample_account();
        PERFORM cron.schedule('refill-sample-account', '12 * * * *', 'SELECT ops.refill_sample_account()'); -- upserts by name
    END IF;
END $$;
