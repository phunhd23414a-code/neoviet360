-- Transactional outbox: side effects (AML monitoring, merchant webhooks) leave through rows written in the
-- same database transaction as the ledger posting, then a dispatcher delivers them at least once.
-- Migration: 20261222000000_outbox_events

CREATE TABLE IF NOT EXISTS "outbox_events" (
    "id"              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    "seq"             BIGINT GENERATED ALWAYS AS IDENTITY,
    "topic"           TEXT NOT NULL CHECK ("topic" IN ('aml.transaction', 'merchant.webhook')),
    "aggregate_id"    TEXT NOT NULL,
    "payload"         JSONB NOT NULL,
    "idempotency_key" TEXT NOT NULL CHECK (length("idempotency_key") BETWEEN 1 AND 200),
    "status"          TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'leased', 'delivered', 'dead')),
    "attempts"        INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
    "next_attempt_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "leased_until"    TIMESTAMPTZ,
    "lease_token"     TEXT,
    "last_error"      TEXT,
    "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now(),
    "delivered_at"    TIMESTAMPTZ,
    CONSTRAINT "outbox_events_topic_key" UNIQUE ("topic", "idempotency_key"),
    CONSTRAINT "outbox_events_lease_shape" CHECK (
        ("status" = 'leased') = ("leased_until" IS NOT NULL AND "lease_token" IS NOT NULL)
    ),
    CONSTRAINT "outbox_events_delivered_shape" CHECK (("status" = 'delivered') = ("delivered_at" IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS "outbox_events_due_idx"
    ON "outbox_events" ("topic", "status", "next_attempt_at", "seq");

-- The backend reaches Postgres as the table owner (Prisma); nobody else may read payloads through the
-- Supabase Data API, so RLS is on with no policies.
ALTER TABLE "outbox_events" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "outbox_events" FROM PUBLIC;
DO $$ BEGIN
    EXECUTE 'REVOKE ALL ON TABLE "outbox_events" FROM anon, authenticated';
EXCEPTION
    WHEN undefined_object THEN NULL;
END $$;
