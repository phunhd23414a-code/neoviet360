-- Add nullable metadata without rewriting the table. Keep card_number as the
-- unique opaque token column so existing relationships and card IDs are retained.
ALTER TABLE cards ADD COLUMN last4 text, ADD COLUMN brand text;

CREATE FUNCTION strip_card_pan() RETURNS trigger AS $$
DECLARE pan text;
BEGIN
  IF NEW.card_number ~ '^[0-9]{12,19}$' THEN
    pan := NEW.card_number;
    NEW.last4 := right(pan, 4);
    NEW.brand := CASE
      WHEN pan ~ '^4' THEN 'VISA'
      WHEN pan ~ '^(5[1-5]|2[2-7])' THEN 'MASTERCARD'
      WHEN pan ~ '^3[47]' THEN 'AMEX'
      ELSE 'UNKNOWN' END;
    NEW.card_number := 'card_' || gen_random_uuid()::text;
  ELSIF NEW.card_number !~ '^card_[a-f0-9-]{36}$' THEN
    -- Historical display-only identifiers are replaced too; never retain PAN text.
    NEW.last4 := COALESCE(NEW.last4, right(regexp_replace(NEW.card_number, '[^0-9]', '', 'g'), 4));
    NEW.brand := COALESCE(NEW.brand, 'UNKNOWN');
    NEW.card_number := 'card_' || gen_random_uuid()::text;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Protect writes from older application instances during rolling deployment.
CREATE TRIGGER trg_cards_metadata_only BEFORE INSERT OR UPDATE ON cards
FOR EACH ROW EXECUTE FUNCTION strip_card_pan();

-- Targeted data sanitization, no row deletion or table rewrite. Financial fields,
-- IDs and relationships remain unchanged; only sensitive PAN material is removed.
UPDATE cards SET card_number = card_number WHERE card_number !~ '^card_[a-f0-9-]{36}$';

ALTER TABLE cards ADD CONSTRAINT cards_no_pan
  CHECK (card_number ~ '^card_[a-f0-9-]{36}$') NOT VALID;
