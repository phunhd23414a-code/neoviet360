-- Where a cached price came from. The code already wrote this field, the table lacked it, so no price was ever cached.
-- Migration: 20261223122000_crypto_price_source
ALTER TABLE "crypto_prices" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'coingecko';
