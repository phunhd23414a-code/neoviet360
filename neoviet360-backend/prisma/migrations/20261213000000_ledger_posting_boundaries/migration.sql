-- Nullable metadata addition: existing committed entries stay closed (NULL).
-- Full transaction IDs avoid xid wraparound and remain stable across savepoints.
ALTER TABLE "ledger_entries" ADD COLUMN "posting_transaction_id" text;

CREATE FUNCTION stamp_ledger_posting_transaction() RETURNS trigger AS $$
BEGIN
  NEW.posting_transaction_id := pg_current_xact_id()::text;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ledger_posting_transaction
BEFORE INSERT ON ledger_entries FOR EACH ROW
EXECUTE FUNCTION stamp_ledger_posting_transaction();

CREATE FUNCTION enforce_ledger_line_boundary() RETURNS trigger AS $$
DECLARE entry_merchant text; account_merchant text; posting_tx text;
BEGIN
  SELECT merchant_id, posting_transaction_id INTO entry_merchant, posting_tx
    FROM ledger_entries WHERE id = NEW.entry_id;
  IF posting_tx IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'Cannot append lines to an already posted ledger entry' USING ERRCODE = '55000';
  END IF;
  SELECT merchant_id INTO account_merchant FROM ledger_accounts WHERE id = NEW.account_id FOR SHARE;
  IF account_merchant IS NULL OR account_merchant IS DISTINCT FROM entry_merchant THEN
    RAISE EXCEPTION 'Ledger account and entry must belong to the same merchant' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ledger_line_boundary
BEFORE INSERT ON ledger_lines FOR EACH ROW
EXECUTE FUNCTION enforce_ledger_line_boundary();

CREATE FUNCTION forbid_ledger_account_reassignment() RETURNS trigger AS $$
BEGIN
  IF NEW.merchant_id IS DISTINCT FROM OLD.merchant_id THEN
    RAISE EXCEPTION 'Ledger account merchant is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ledger_account_merchant_immutable
BEFORE UPDATE ON ledger_accounts FOR EACH ROW
EXECUTE FUNCTION forbid_ledger_account_reassignment();
