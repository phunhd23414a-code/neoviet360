-- Daily clean-up of two tables that only grow: pg_cron's run log (the outbox job adds a row every minute) and finished
-- attempt counters. "trim-cron-logs" was created by hand in production; cron.schedule updates a job by its name.
-- Without pg_cron (CI, local databases) nothing is scheduled.
-- Migration: 20261223123000_cron_housekeeping
DO $$ BEGIN
    IF to_regnamespace('cron') IS NOT NULL THEN
        PERFORM cron.schedule('trim-cron-logs', '20 19 * * *',
            $job$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '3 days'$job$);
        PERFORM cron.schedule('trim-auth-rate-limits', '25 19 * * *',
            $job$DELETE FROM public.auth_rate_limits WHERE window_ends_at < now()$job$);
    END IF;
END $$;
