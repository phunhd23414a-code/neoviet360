-- VietQR Payment Collection, SePay Reconciliation & Append-Only Double-Entry Ledger
-- Migration: 20261212000000_vietqr_payments_ledger

-- 1. Extend idempotency_keys to support body-mismatch detection (HTTP 422)
ALTER TABLE "idempotency_keys"
    ADD COLUMN IF NOT EXISTS "request_hash" TEXT;

-- 2. Create Enums
DO $$ BEGIN
    CREATE TYPE "PaymentIntentStatus" AS ENUM (
        'CREATED',
        'UNDERPAID',
        'PAID',
        'OVERPAID',
        'EXPIRED',
        'CANCELLED'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "LedgerAccountType" AS ENUM (
        'ASSET',
        'LIABILITY',
        'REVENUE',
        'EXPENSE',
        'EQUITY'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- 3. Create Tables
CREATE TABLE IF NOT EXISTS "merchants" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "bank_bin" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "webhook_secret_hash" TEXT,
    "webhook_secret_encrypted" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "merchants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "merchants_bank_bin_format_chk" CHECK ("bank_bin" ~ '^[0-9]{6}$')
);

CREATE TABLE IF NOT EXISTS "api_keys" (
    "id" TEXT NOT NULL,
    "merchant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "payment_intents" (
    "id" TEXT NOT NULL,
    "merchant_id" TEXT NOT NULL,
    "amount_vnd" BIGINT NOT NULL,
    "received_amount_vnd" BIGINT NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'VND',
    "reference_code" TEXT NOT NULL,
    "status" "PaymentIntentStatus" NOT NULL DEFAULT 'CREATED',
    "description" TEXT,
    "qr_payload" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "paid_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_intents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_intents_amount_positive_chk" CHECK ("amount_vnd" > 0),
    CONSTRAINT "payment_intents_received_nonneg_chk" CHECK ("received_amount_vnd" >= 0),
    CONSTRAINT "payment_intents_currency_vnd_chk" CHECK ("currency" = 'VND')
);

CREATE TABLE IF NOT EXISTS "bank_events" (
    "id" TEXT NOT NULL,
    "merchant_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'SEPAY',
    "provider_event_id" TEXT NOT NULL,
    "transfer_type" TEXT NOT NULL DEFAULT 'in',
    "amount_vnd" BIGINT NOT NULL,
    "content" TEXT NOT NULL,
    "gateway" TEXT,
    "account_number" TEXT,
    "reference_code" TEXT,
    "raw_payload" JSONB NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,
    "matched_intent_id" TEXT,
    "match_status" TEXT NOT NULL DEFAULT 'UNMATCHED',
    "matched_at" TIMESTAMP(3),
    "matched_by_user_id" TEXT,
    "match_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bank_events_amount_positive_chk" CHECK ("amount_vnd" > 0)
);

CREATE TABLE IF NOT EXISTS "ledger_accounts" (
    "id" TEXT NOT NULL,
    "merchant_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "LedgerAccountType" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'VND',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ledger_accounts_currency_vnd_chk" CHECK ("currency" = 'VND')
);

CREATE TABLE IF NOT EXISTS "ledger_entries" (
    "id" TEXT NOT NULL,
    "merchant_id" TEXT NOT NULL,
    "entry_type" TEXT NOT NULL,
    "reference_type" TEXT NOT NULL,
    "reference_id" TEXT NOT NULL,
    "description" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ledger_lines" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "amount_vnd" BIGINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ledger_lines_nonzero_chk" CHECK ("amount_vnd" <> 0)
);

-- 4. Indexes & Unique Constraints
CREATE UNIQUE INDEX IF NOT EXISTS "merchants_user_id_key" ON "merchants"("user_id");

CREATE UNIQUE INDEX IF NOT EXISTS "api_keys_key_hash_key" ON "api_keys"("key_hash");
CREATE INDEX IF NOT EXISTS "api_keys_merchant_id_idx" ON "api_keys"("merchant_id");

CREATE UNIQUE INDEX IF NOT EXISTS "payment_intents_reference_code_key" ON "payment_intents"("reference_code");
CREATE INDEX IF NOT EXISTS "payment_intents_merchant_id_created_at_idx" ON "payment_intents"("merchant_id", "created_at");
CREATE INDEX IF NOT EXISTS "payment_intents_merchant_id_status_idx" ON "payment_intents"("merchant_id", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "bank_events_merchant_id_provider_provider_event_id_key" ON "bank_events"("merchant_id", "provider", "provider_event_id");
CREATE INDEX IF NOT EXISTS "bank_events_merchant_id_received_at_idx" ON "bank_events"("merchant_id", "received_at");
CREATE INDEX IF NOT EXISTS "bank_events_merchant_id_match_status_idx" ON "bank_events"("merchant_id", "match_status");
CREATE INDEX IF NOT EXISTS "bank_events_matched_intent_id_idx" ON "bank_events"("matched_intent_id");

CREATE UNIQUE INDEX IF NOT EXISTS "ledger_accounts_merchant_id_code_key" ON "ledger_accounts"("merchant_id", "code");
CREATE INDEX IF NOT EXISTS "ledger_accounts_merchant_id_idx" ON "ledger_accounts"("merchant_id");

CREATE INDEX IF NOT EXISTS "ledger_entries_merchant_id_created_at_idx" ON "ledger_entries"("merchant_id", "created_at");
CREATE INDEX IF NOT EXISTS "ledger_entries_reference_type_reference_id_idx" ON "ledger_entries"("reference_type", "reference_id");

CREATE INDEX IF NOT EXISTS "ledger_lines_entry_id_idx" ON "ledger_lines"("entry_id");
CREATE INDEX IF NOT EXISTS "ledger_lines_account_id_created_at_idx" ON "ledger_lines"("account_id", "created_at");

-- 5. Foreign Keys
ALTER TABLE "merchants"
    ADD CONSTRAINT "merchants_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "api_keys"
    ADD CONSTRAINT "api_keys_merchant_id_fkey"
    FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "payment_intents"
    ADD CONSTRAINT "payment_intents_merchant_id_fkey"
    FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "bank_events"
    ADD CONSTRAINT "bank_events_merchant_id_fkey"
    FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "bank_events"
    ADD CONSTRAINT "bank_events_matched_intent_id_fkey"
    FOREIGN KEY ("matched_intent_id") REFERENCES "payment_intents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ledger_accounts"
    ADD CONSTRAINT "ledger_accounts_merchant_id_fkey"
    FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ledger_entries"
    ADD CONSTRAINT "ledger_entries_merchant_id_fkey"
    FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ledger_lines"
    ADD CONSTRAINT "ledger_lines_entry_id_fkey"
    FOREIGN KEY ("entry_id") REFERENCES "ledger_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ledger_lines"
    ADD CONSTRAINT "ledger_lines_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 6. Ledger Immutability Triggers (Append-Only: Block UPDATE and DELETE)
CREATE OR REPLACE FUNCTION forbid_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Ledger table % is append-only; % operations are forbidden', TG_TABLE_NAME, TG_OP
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON "ledger_entries";
CREATE TRIGGER trg_ledger_entries_immutable
    BEFORE UPDATE OR DELETE ON "ledger_entries"
    FOR EACH ROW
    EXECUTE FUNCTION forbid_ledger_mutation();

DROP TRIGGER IF EXISTS trg_ledger_lines_immutable ON "ledger_lines";
CREATE TRIGGER trg_ledger_lines_immutable
    BEFORE UPDATE OR DELETE ON "ledger_lines"
    FOR EACH ROW
    EXECUTE FUNCTION forbid_ledger_mutation();

-- 7. Deferred Zero-Sum Double-Entry Constraint Triggers
-- Verified at COMMIT time so multi-row INSERTs into ledger_entries + ledger_lines
-- must always have at least 2 lines and sum(amount_vnd) = 0.
CREATE OR REPLACE FUNCTION verify_ledger_entry_balanced()
RETURNS TRIGGER AS $$
DECLARE
    target_entry_id TEXT;
    line_count INTEGER;
    entry_sum BIGINT;
BEGIN
    IF TG_TABLE_NAME = 'ledger_entries' THEN
        target_entry_id := NEW.id;
    ELSE
        target_entry_id := NEW.entry_id;
    END IF;

    SELECT COUNT(*), COALESCE(SUM(amount_vnd), 0)
      INTO line_count, entry_sum
      FROM "ledger_lines"
     WHERE "entry_id" = target_entry_id;

    IF line_count < 2 THEN
        RAISE EXCEPTION 'Ledger entry % must have at least 2 lines (found %)', target_entry_id, line_count
            USING ERRCODE = '23514';
    END IF;

    IF entry_sum <> 0 THEN
        RAISE EXCEPTION 'Ledger entry % is unbalanced: sum(amount_vnd) = % (must be 0)', target_entry_id, entry_sum
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_entries_balanced ON "ledger_entries";
CREATE CONSTRAINT TRIGGER trg_ledger_entries_balanced
    AFTER INSERT ON "ledger_entries"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION verify_ledger_entry_balanced();

DROP TRIGGER IF EXISTS trg_ledger_lines_balanced ON "ledger_lines";
CREATE CONSTRAINT TRIGGER trg_ledger_lines_balanced
    AFTER INSERT ON "ledger_lines"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION verify_ledger_entry_balanced();
