-- Terminal (ISO 8583 field 41) and merchant (field 42) ids each card authorization was
-- sent with. A reversal must repeat the original ids or the network refuses it (12),
-- so reversals and the recovery sweeper use these stored values instead of the current
-- ISO8583_TERMINAL_ID / ISO8583_MERCHANT_ID config (which may have changed since).
-- Rows written before this migration keep NULL and fall back to the config (logged).
-- Additive and idempotent: safe to run more than once, also after 20261222030000.

ALTER TABLE card_authorizations ADD COLUMN IF NOT EXISTS terminal_id text;
ALTER TABLE card_authorizations ADD COLUMN IF NOT EXISTS merchant_id text;

-- Same limits as the simulator's fields (ans8 / ans15); NULL only for legacy rows.
ALTER TABLE card_authorizations DROP CONSTRAINT IF EXISTS card_authorizations_terminal_id_check;
ALTER TABLE card_authorizations ADD CONSTRAINT card_authorizations_terminal_id_check
  CHECK (terminal_id IS NULL OR (length(terminal_id) BETWEEN 1 AND 8));
ALTER TABLE card_authorizations DROP CONSTRAINT IF EXISTS card_authorizations_merchant_id_check;
ALTER TABLE card_authorizations ADD CONSTRAINT card_authorizations_merchant_id_check
  CHECK (merchant_id IS NULL OR (length(merchant_id) BETWEEN 1 AND 15));
