-- Outbox dispatcher run counter: the topic served first rotates on every run (not on the wall clock, which
-- a 10-minute schedule would always hit on the same parity). One row, bumped once per dispatch run.
-- Migration: 20261222020000_outbox_dispatch_state

CREATE TABLE IF NOT EXISTS "outbox_dispatch_state" (
    "id"         INTEGER PRIMARY KEY CHECK ("id" = 1),
    "runs"       BIGINT NOT NULL DEFAULT 0 CHECK ("runs" >= 0),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE "outbox_dispatch_state" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "outbox_dispatch_state" FROM PUBLIC;
DO $$ BEGIN
    EXECUTE 'REVOKE ALL ON TABLE "outbox_dispatch_state" FROM anon, authenticated';
EXCEPTION
    WHEN undefined_object THEN NULL;
END $$;
