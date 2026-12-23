-- Actions the AI assistant proposes (freeze a card, lower a budget limit) wait here for the user's confirmation.
-- They were kept in the memory of one server instance, so confirming on another instance answered "not found".
-- No foreign key to users: demo sessions have user ids that are not in the users table.
CREATE TABLE IF NOT EXISTS "ai_action_proposals" (
    "action_id"        TEXT PRIMARY KEY,
    "user_id"          TEXT NOT NULL,
    "action_type"      TEXT NOT NULL CHECK ("action_type" IN ('FREEZE_CARD', 'LOWER_BUDGET_LIMIT', 'NOTIFY_USER', 'MARK_SAFE')),
    "target_id"        TEXT NOT NULL,
    "params"           JSONB NOT NULL DEFAULT '{}'::jsonb,
    "reason"           TEXT NOT NULL DEFAULT '',
    "risk_level"       TEXT NOT NULL CHECK ("risk_level" IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    "status"           TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING', 'EXECUTED', 'REJECTED', 'FAILED')),
    "created_at"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    "expires_at"       TIMESTAMPTZ NOT NULL,
    "resolved_at"      TIMESTAMPTZ,
    "execution_result" JSONB,
    CONSTRAINT "ai_action_proposals_resolved_shape" CHECK (("status" = 'PENDING') = ("resolved_at" IS NULL))
);

CREATE INDEX IF NOT EXISTS "ai_action_proposals_user_idx" ON "ai_action_proposals" ("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "ai_action_proposals_expires_idx" ON "ai_action_proposals" ("expires_at");

ALTER TABLE "ai_action_proposals" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "ai_action_proposals" FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON TABLE "ai_action_proposals" FROM %I', r);
        END IF;
    END LOOP;
END $$;
