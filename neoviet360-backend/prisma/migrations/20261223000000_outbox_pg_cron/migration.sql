-- In-database trigger for the outbox dispatcher. GitHub runs this repo's 10-minute schedule hours late, so an
-- event that failed once (e.g. the AML service was asleep) waited for hours. pg_cron runs every minute and
-- calls the dispatcher through pg_net only when an event is due, plus once every 10 minutes for the
-- payment-intent expiry and card recovery sweeps.
-- The bearer secret is read from Supabase Vault (name: outbox_dispatch_secret), never stored here.
-- Without pg_cron/pg_net/Vault (CI, local databases) the function exists but nothing is scheduled.
-- Migration: 20261223000000_outbox_pg_cron

CREATE SCHEMA IF NOT EXISTS "ops";
REVOKE ALL ON SCHEMA "ops" FROM PUBLIC;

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

DO $$ BEGIN
    IF to_regnamespace('cron') IS NOT NULL AND to_regnamespace('net') IS NOT NULL AND to_regnamespace('vault') IS NOT NULL THEN
        PERFORM cron.schedule('outbox-dispatch', '* * * * *', 'SELECT ops.dispatch_outbox_if_due()'); -- upserts by name
    END IF;
END $$;
