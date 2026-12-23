-- Three rows of the public demo shop carry the English names of our own test runs, and every visitor sees them in "Danh sách".
-- Only the text changes: amounts, states and the ledger stay as they are. A second run finds nothing to do.
UPDATE "public"."payment_intents" AS p
   SET "description" = v.label, "updated_at" = now()
  FROM (VALUES
        ('E2E tx-timeout fix',        'Đơn hàng số 3 (mẫu)'),
        ('E2E after security deploy', 'Đơn hàng số 2 (mẫu)'),
        ('Don hang demo',             'Đơn hàng số 1 (mẫu)')
       ) AS v(old, label)
 WHERE p."description" = v.old
   AND p."merchant_id" IN (
        SELECT m."id" FROM "public"."merchants" AS m JOIN "public"."users" AS u ON u."id" = m."user_id"
         WHERE u."email" = 'demo-merchant@neoviet360.local');
