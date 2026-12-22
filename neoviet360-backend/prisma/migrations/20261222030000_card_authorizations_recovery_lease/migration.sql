-- Recovery lease for card_authorizations (ISO 8583 reconciliation sweeper).
-- The sweeper claims an open row (PENDING / REVERSAL_PENDING -> RECOVERING) under a
-- row lock BEFORE any network call, so a concurrent approval (which only commits from
-- PENDING) can never be debited while a reversal is in flight. The lease token makes
-- the sweeper's final write conditional on still owning the row; an expired lease
-- (process killed mid-sweep) lets the next sweep take the row over.
-- Additive and idempotent: safe to run more than once, also after 20261222020000.

ALTER TABLE card_authorizations ADD COLUMN IF NOT EXISTS recovery_token text;
ALTER TABLE card_authorizations ADD COLUMN IF NOT EXISTS recovery_lease_until timestamptz;
ALTER TABLE card_authorizations ADD COLUMN IF NOT EXISTS recovery_prev_status text;

ALTER TABLE card_authorizations DROP CONSTRAINT IF EXISTS card_authorizations_status_check;
ALTER TABLE card_authorizations ADD CONSTRAINT card_authorizations_status_check
  CHECK (status IN ('PENDING', 'APPROVED', 'DECLINED', 'REVERSED', 'REVERSAL_PENDING', 'RECOVERING', 'ERROR'));

ALTER TABLE card_authorizations DROP CONSTRAINT IF EXISTS card_authorizations_recovery_prev_check;
ALTER TABLE card_authorizations ADD CONSTRAINT card_authorizations_recovery_prev_check
  CHECK (recovery_prev_status IS NULL OR recovery_prev_status IN ('PENDING', 'REVERSAL_PENDING'));

-- A RECOVERING row always carries its lease (token + expiry + the status to restore).
ALTER TABLE card_authorizations DROP CONSTRAINT IF EXISTS card_authorizations_recovering_lease_check;
ALTER TABLE card_authorizations ADD CONSTRAINT card_authorizations_recovering_lease_check
  CHECK (status <> 'RECOVERING'
         OR (recovery_token IS NOT NULL AND recovery_lease_until IS NOT NULL AND recovery_prev_status IS NOT NULL));

DROP INDEX IF EXISTS card_authorizations_open_idx;
CREATE INDEX IF NOT EXISTS card_authorizations_open_idx
  ON card_authorizations (status, updated_at)
  WHERE status IN ('PENDING', 'REVERSAL_PENDING', 'RECOVERING');
