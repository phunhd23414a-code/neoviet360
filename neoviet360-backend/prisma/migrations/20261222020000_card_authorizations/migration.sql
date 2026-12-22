-- Card authorizations sent to the ISO 8583 card network (iso8583-sim).
-- One row per payment attempt, written BEFORE the network call (status PENDING)
-- so the RRN/STAN of every attempt is on record even if the process dies mid-call.
-- NeoViet never stores a PAN: only the last 4 digits (see cards migration
-- 20261213010000_card_metadata_only). Idempotent: safe to run more than once.
-- Raw-SQL table (not in schema.prisma); the backend reads/writes it with
-- parameterised raw queries and connects as the table owner.

CREATE TABLE IF NOT EXISTS card_authorizations (
  id                     text PRIMARY KEY,
  user_id                text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_id                text NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  account_id             text REFERENCES accounts(id) ON DELETE SET NULL,
  transaction_id         text REFERENCES transactions(id) ON DELETE SET NULL,
  rrn                    text NOT NULL,
  stan                   text NOT NULL,
  amount_vnd             bigint NOT NULL,
  currency               text NOT NULL DEFAULT 'VND',
  status                 text NOT NULL DEFAULT 'PENDING',
  response_code          text,
  auth_code              text,
  pan_last4              text NOT NULL,
  idempotency_key        text NOT NULL,
  request_hash           text NOT NULL,
  http_status            integer,
  response_body          jsonb,
  reversal_attempts      integer NOT NULL DEFAULT 0,
  reversal_response_code text,
  error                  text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT card_authorizations_rrn_key UNIQUE (rrn),
  CONSTRAINT card_authorizations_user_idem_key UNIQUE (user_id, idempotency_key),
  CONSTRAINT card_authorizations_status_check
    CHECK (status IN ('PENDING', 'APPROVED', 'DECLINED', 'REVERSED', 'REVERSAL_PENDING', 'ERROR')),
  CONSTRAINT card_authorizations_amount_check CHECK (amount_vnd > 0 AND amount_vnd <= 999999999999),
  CONSTRAINT card_authorizations_rrn_format CHECK (rrn ~ '^[A-Z0-9]{12}$'),
  CONSTRAINT card_authorizations_stan_format CHECK (stan ~ '^[0-9]{6}$'),
  CONSTRAINT card_authorizations_pan_last4_format CHECK (pan_last4 ~ '^[0-9]{4}$'),
  -- Defence in depth: free-text error column must never carry a PAN-like digit run.
  CONSTRAINT card_authorizations_error_no_pan CHECK (error IS NULL OR error !~ '[0-9]{12,19}')
);

CREATE INDEX IF NOT EXISTS card_authorizations_user_created_idx
  ON card_authorizations (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS card_authorizations_open_idx
  ON card_authorizations (status, updated_at)
  WHERE status IN ('PENDING', 'REVERSAL_PENDING');

-- Supabase exposes the public schema through PostgREST: lock the table down.
-- RLS on with no policies = no rows for anon/authenticated; the backend is the owner.
ALTER TABLE card_authorizations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE card_authorizations FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE card_authorizations FROM authenticated';
  END IF;
END
$$;
