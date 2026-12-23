-- People a customer sends money to, by NeoViet account number. The holder's name is always read from the account itself.
CREATE TABLE IF NOT EXISTS saved_recipients (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  account_number text NOT NULL REFERENCES accounts (account_number) ON DELETE CASCADE ON UPDATE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, account_number)
);

-- Same lock as 20261223010000_lock_public_tables: only the backend, which owns the table, may read it.
ALTER TABLE saved_recipients ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE saved_recipients FROM %I', r);
    END IF;
  END LOOP;
END $$;
