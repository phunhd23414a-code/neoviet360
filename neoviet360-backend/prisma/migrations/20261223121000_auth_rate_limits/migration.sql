-- Shared counters for sign-in, registration and password checks: serverless instances do not share memory.
-- Keys are keyed hashes, so no address or email is stored.
-- Migration: 20261223121000_auth_rate_limits

CREATE TABLE IF NOT EXISTS "auth_rate_limits" (
    "key"            TEXT PRIMARY KEY,
    "hits"           INTEGER NOT NULL CHECK ("hits" > 0),
    "window_ends_at" TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS "auth_rate_limits_window_ends_at_idx" ON "auth_rate_limits"("window_ends_at");

ALTER TABLE "auth_rate_limits" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "auth_rate_limits" FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE "auth_rate_limits" FROM %I', r);
    END IF;
  END LOOP;
END $$;
