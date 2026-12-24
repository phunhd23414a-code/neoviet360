-- Simulated investing in Vietnamese shares and crypto at real market prices: quotes, price history, orders, holdings, watchlist.
-- One set of tables for both kinds of asset. Only additions: the previous code keeps working. Safe to run twice.
-- Migration: 20261224150000_investments

-- One row per upstream answer that is kept as it is: the state of a feed ('stocks', 'crypto') or a price history ('history/STOCK/FPT/d1').
-- retry_at is a lease: until then no other instance asks the source.
CREATE TABLE IF NOT EXISTS "market_feeds" (
    "feed"       TEXT PRIMARY KEY,
    "data"       JSONB NOT NULL DEFAULT '{}',
    "source"     TEXT,
    "fetched_at" TIMESTAMPTZ,
    "retry_at"   TIMESTAMPTZ
);

-- The newest price of an asset, in đồng for one unit. Crypto keeps the price in US dollars too.
CREATE TABLE IF NOT EXISTS "market_quotes" (
    "kind"       TEXT NOT NULL CHECK ("kind" IN ('STOCK', 'CRYPTO')),
    "symbol"     TEXT NOT NULL CHECK ("symbol" ~ '^[A-Z0-9]{1,12}$'),
    "name"       TEXT NOT NULL,
    "price"      DECIMAL(24,8) NOT NULL CHECK ("price" > 0),
    "price_usd"  DECIMAL(24,10) CHECK ("price_usd" > 0),
    "change_1d"  DOUBLE PRECISION,
    "change_7d"  DOUBLE PRECISION,
    "priced_at"  TIMESTAMPTZ NOT NULL,
    "source"     TEXT NOT NULL,
    "details"    JSONB NOT NULL DEFAULT '{}',
    PRIMARY KEY ("kind", "symbol")
);

-- "id" is also the id of the row in "transactions" that moved the money. "cost" is what the sold units had cost; NULL when buying.
CREATE TABLE IF NOT EXISTS "invest_orders" (
    "id"         TEXT PRIMARY KEY,
    "user_id"    TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "account_id" TEXT REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "kind"       TEXT NOT NULL CHECK ("kind" IN ('STOCK', 'CRYPTO')),
    "symbol"     TEXT NOT NULL,
    "side"       TEXT NOT NULL CHECK ("side" IN ('BUY', 'SELL')),
    "quantity"   DECIMAL(28,8) NOT NULL CHECK ("quantity" > 0),
    "price"      DECIMAL(24,8) NOT NULL CHECK ("price" > 0),
    "priced_at"  TIMESTAMPTZ NOT NULL,
    "amount"     DECIMAL(18,2) NOT NULL CHECK ("amount" > 0),
    "fee"        DECIMAL(18,2) NOT NULL DEFAULT 0 CHECK ("fee" >= 0),
    "tax"        DECIMAL(18,2) NOT NULL DEFAULT 0 CHECK ("tax" >= 0),
    "cost"       DECIMAL(18,2) CHECK ("cost" >= 0),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "invest_orders_sold_cost_check" CHECK (("side" = 'SELL') = ("cost" IS NOT NULL)),
    CONSTRAINT "invest_orders_whole_shares_check" CHECK ("kind" <> 'STOCK' OR "quantity" = trunc("quantity"))
);
CREATE INDEX IF NOT EXISTS "invest_orders_user_id_created_at_idx" ON "invest_orders"("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "invest_orders_account_id_idx" ON "invest_orders"("account_id");

-- What a customer holds now. "cost" is the total paid for these units, buying fees included.
CREATE TABLE IF NOT EXISTS "invest_holdings" (
    "user_id"    TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "kind"       TEXT NOT NULL CHECK ("kind" IN ('STOCK', 'CRYPTO')),
    "symbol"     TEXT NOT NULL,
    "quantity"   DECIMAL(28,8) NOT NULL CHECK ("quantity" >= 0),
    "cost"       DECIMAL(18,2) NOT NULL CHECK ("cost" >= 0),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY ("user_id", "kind", "symbol")
);

CREATE TABLE IF NOT EXISTS "invest_watchlist" (
    "user_id"    TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "kind"       TEXT NOT NULL CHECK ("kind" IN ('STOCK', 'CRYPTO')),
    "symbol"     TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY ("user_id", "kind", "symbol")
);

-- Same lock as 20261223010000_lock_public_tables: only the backend, which owns the tables, may read them.
DO $$
DECLARE
    t text;
    r text;
BEGIN
    FOREACH t IN ARRAY ARRAY['market_feeds', 'market_quotes', 'invest_orders', 'invest_holdings', 'invest_watchlist'] LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
        FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
                EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
            END IF;
        END LOOP;
    END LOOP;
END $$;
