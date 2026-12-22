-- Outgoing merchant webhooks: the merchant's endpoint and its signing secret (AES-GCM, like the inbound one).
-- Migration: 20261222010000_merchant_outbound_webhooks
ALTER TABLE "merchants" ADD COLUMN IF NOT EXISTS "outbound_webhook_url" TEXT;
ALTER TABLE "merchants" ADD COLUMN IF NOT EXISTS "outbound_webhook_secret_encrypted" TEXT;
ALTER TABLE "merchants" ADD COLUMN IF NOT EXISTS "outbound_webhook_updated_at" TIMESTAMPTZ;
DO $$ BEGIN
    ALTER TABLE "merchants" ADD CONSTRAINT "merchants_outbound_webhook_shape" CHECK (
        ("outbound_webhook_url" IS NULL) = ("outbound_webhook_secret_encrypted" IS NULL)
        AND ("outbound_webhook_url" IS NULL OR "outbound_webhook_url" LIKE 'https://%')
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
