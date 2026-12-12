const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const MIGRATIONS_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "neoviet360-backend",
  "prisma",
  "migrations"
);

const readMigration = (name) =>
  fs.readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");

describe("PostgreSQL (PGlite) Real Migration, Constraints & Triggers Integration", () => {
  let db;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite();
    await db.exec(readMigration("20260619050936_init"));
    await db.exec(readMigration("20261211000000_add_idempotency_keys"));
    await db.exec(readMigration("20261212000000_vietqr_payments_ledger"));
    await db.exec(readMigration("20261213000000_ledger_posting_boundaries"));
    await db.exec(readMigration("20261213010000_card_metadata_only"));
  });

  after(async () => {
    if (db) await db.close();
  });

  it("applies migration cleanly, enforces unique merchants.user_id, per-merchant bank_events uniqueness, and FOR UPDATE SQL", async () => {
    // Seed 2 users
    await db.query(
      `INSERT INTO "users" ("id", "email", "name", "updated_at") VALUES ($1, $2, $3, NOW()), ($4, $5, $6, NOW())`,
      ["u-pg-1", "pg1@example.com", "Owner 1", "u-pg-2", "pg2@example.com", "Owner 2"]
    );

    // Verify idempotency_keys.request_hash column added
    const colRes = await db.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'idempotency_keys' AND column_name = 'request_hash'`
    );
    assert.equal(colRes.rows.length, 1);

    // Invalid bank_bin fails CHECK constraint
    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO "merchants" ("id", "user_id", "name", "bank_bin", "account_number", "account_name")
           VALUES ('m-bad', 'u-pg-1', 'Bad', '123', '1001', 'OWNER')`
        ),
      (err) => err.code === "23514"
    );

    // Create Merchant A and Merchant B
    await db.query(
      `INSERT INTO "merchants" ("id", "user_id", "name", "bank_bin", "account_number", "account_name")
       VALUES ('m-pg-a', 'u-pg-1', 'Shop A', '970436', '1017588881', 'OWNER A'),
              ('m-pg-b', 'u-pg-2', 'Shop B', '970436', '1017588882', 'OWNER B')`
    );

    // Bug 9: duplicate merchant for same user_id MUST fail with 23505 (merchants_user_id_key)
    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO "merchants" ("id", "user_id", "name", "bank_bin", "account_number", "account_name")
           VALUES ('m-pg-dup', 'u-pg-1', 'Dup Shop', '970436', '1017588889', 'OWNER A')`
        ),
      (err) => err.code === "23505"
    );

    // Create PaymentIntents and test exact SELECT ... FOR UPDATE SQL used by payments.service.js
    await db.query(
      `INSERT INTO "payment_intents" ("id", "merchant_id", "amount_vnd", "reference_code", "qr_payload", "expires_at")
       VALUES ('pi-pg-a', 'm-pg-a', 100000, 'NVPG00000001', '000201', NOW() + INTERVAL '15 minutes'),
              ('pi-pg-b', 'm-pg-b', 200000, 'NVPG00000002', '000201', NOW() + INTERVAL '15 minutes')`
    );

    // CHECK constraints on payment_intents
    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO "payment_intents" ("id", "merchant_id", "amount_vnd", "reference_code", "qr_payload", "expires_at")
           VALUES ('pi-zero', 'm-pg-a', 0, 'NVPG00000003', '000201', NOW() + INTERVAL '15 minutes')`
        ),
      (err) => err.code === "23514"
    );

    // Verify exact FOR UPDATE queries run cleanly in PostgreSQL transaction
    await db.transaction(async (tx) => {
      const piRows = await tx.query(
        `SELECT "id", "merchant_id", "amount_vnd", "received_amount_vnd", "currency",
                "reference_code", "status", "description", "qr_payload", "expires_at",
                "paid_at", "cancelled_at", "metadata", "created_at", "updated_at"
         FROM "payment_intents"
         WHERE "merchant_id" = $1 AND "reference_code" = $2
         FOR UPDATE`,
        ["m-pg-a", "NVPG00000001"]
      );
      assert.equal(piRows.rows.length, 1);
      assert.equal(piRows.rows[0].id, "pi-pg-a");
    });

    // Bug 3: same (provider, provider_event_id) across DIFFERENT merchants succeeds
    await db.query(
      `INSERT INTO "bank_events" ("id", "merchant_id", "provider", "provider_event_id", "amount_vnd", "content", "raw_payload", "received_at")
       VALUES ('be-pg-a', 'm-pg-a', 'SEPAY', '1001', 100000, 'NVPG00000001', '{}'::jsonb, NOW()),
              ('be-pg-b', 'm-pg-b', 'SEPAY', '1001', 200000, 'NVPG00000002', '{}'::jsonb, NOW())`
    );

    // Same (merchant_id, provider, provider_event_id) for SAME merchant fails with 23505
    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO "bank_events" ("id", "merchant_id", "provider", "provider_event_id", "amount_vnd", "content", "raw_payload", "received_at")
           VALUES ('be-pg-a-dup', 'm-pg-a', 'SEPAY', '1001', 100000, 'NVPG00000001', '{}'::jsonb, NOW())`
        ),
      (err) => err.code === "23505"
    );

    // Verify bank_events FOR UPDATE query runs cleanly
    await db.transaction(async (tx) => {
      const beRows = await tx.query(
        `SELECT "id", "merchant_id", "provider", "provider_event_id", "transfer_type",
                "amount_vnd", "content", "gateway", "account_number", "reference_code",
                "raw_payload", "received_at", "matched_intent_id", "match_status",
                "matched_at", "matched_by_user_id", "match_note", "created_at"
         FROM "bank_events"
         WHERE "id" = $1 AND "merchant_id" = $2
         FOR UPDATE`,
        ["be-pg-a", "m-pg-a"]
      );
      assert.equal(beRows.rows.length, 1);
      assert.equal(beRows.rows[0].id, "be-pg-a");
    });
  });

  it("enforces deferred zero-sum double-entry triggers and append-only immutability triggers in real PL/pgSQL", async () => {
    // Create chart of accounts for m-pg-a
    await db.query(
      `INSERT INTO "ledger_accounts" ("id", "merchant_id", "code", "name", "type")
       VALUES ('la-bank', 'm-pg-a', 'BANK_INFLOW', 'Bank Inflow', 'ASSET'),
              ('la-rev', 'm-pg-a', 'SALES_REVENUE', 'Sales Revenue', 'REVENUE'),
              ('la-over', 'm-pg-a', 'OVERPAYMENT_LIABILITY', 'Overpayment', 'LIABILITY')`
    );

    // 1. Balanced 2-line entry commits cleanly
    await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO "ledger_entries" ("id", "merchant_id", "entry_type", "reference_type", "reference_id")
         VALUES ('le-ok-1', 'm-pg-a', 'PAYMENT_RECEIVED', 'BANK_EVENT', 'be-pg-a')`
      );
      await tx.query(
        `INSERT INTO "ledger_lines" ("id", "entry_id", "account_id", "amount_vnd")
         VALUES ('ll-ok-1', 'le-ok-1', 'la-bank', 100000),
                ('ll-ok-2', 'le-ok-1', 'la-rev', -100000)`
      );
    });

    // 2. Balanced 3-line overpayment entry commits cleanly
    await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO "ledger_entries" ("id", "merchant_id", "entry_type", "reference_type", "reference_id")
         VALUES ('le-ok-2', 'm-pg-a', 'PAYMENT_RECEIVED', 'BANK_EVENT', 'be-pg-a')`
      );
      await tx.query(
        `INSERT INTO "ledger_lines" ("id", "entry_id", "account_id", "amount_vnd")
         VALUES ('ll-ok-3', 'le-ok-2', 'la-bank', 120000),
                ('ll-ok-4', 'le-ok-2', 'la-rev', -100000),
                ('ll-ok-5', 'le-ok-2', 'la-over', -20000)`
      );
    });

    // 3. Unbalanced entry rejected at COMMIT by deferred trigger (SQLSTATE 23514) and rolled back
    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await tx.query(
            `INSERT INTO "ledger_entries" ("id", "merchant_id", "entry_type", "reference_type", "reference_id")
             VALUES ('le-unbal', 'm-pg-a', 'BAD', 'TEST', '1')`
          );
          await tx.query(
            `INSERT INTO "ledger_lines" ("id", "entry_id", "account_id", "amount_vnd")
             VALUES ('ll-u-1', 'le-unbal', 'la-bank', 100000),
                    ('ll-u-2', 'le-unbal', 'la-rev', -90000)`
          );
        }),
      (err) => err.code === "23514" && /unbalanced/i.test(err.message)
    );
    const unbalCheck = await db.query(`SELECT id FROM "ledger_entries" WHERE id = 'le-unbal'`);
    assert.equal(unbalCheck.rows.length, 0, "Unbalanced entry must be rolled back");

    // 4. Single-line entry rejected at COMMIT by deferred trigger (SQLSTATE 23514)
    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await tx.query(
            `INSERT INTO "ledger_entries" ("id", "merchant_id", "entry_type", "reference_type", "reference_id")
             VALUES ('le-one', 'm-pg-a', 'BAD', 'TEST', '2')`
          );
          await tx.query(
            `INSERT INTO "ledger_lines" ("id", "entry_id", "account_id", "amount_vnd")
             VALUES ('ll-o-1', 'le-one', 'la-bank', 50000)`
          );
        }),
      (err) => err.code === "23514" && /at least 2 lines/i.test(err.message)
    );

    // 5. Zero-amount line rejected by CHECK constraint (SQLSTATE 23514)
    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await tx.query(
            `INSERT INTO "ledger_entries" ("id", "merchant_id", "entry_type", "reference_type", "reference_id")
             VALUES ('le-zero', 'm-pg-a', 'BAD', 'TEST', '3')`
          );
          await tx.query(
            `INSERT INTO "ledger_lines" ("id", "entry_id", "account_id", "amount_vnd")
             VALUES ('ll-z-1', 'le-zero', 'la-bank', 0),
                    ('ll-z-2', 'le-zero', 'la-rev', 0)`
          );
        }),
      (err) => err.code === "23514"
    );

    // 6. Append-only immutability triggers block UPDATE and DELETE on ledger_entries & ledger_lines (SQLSTATE 55000)
    await assert.rejects(
      () => db.query(`UPDATE "ledger_entries" SET "description" = 'tampered' WHERE "id" = 'le-ok-1'`),
      (err) => err.code === "55000" && /append-only/i.test(err.message)
    );
    await assert.rejects(
      () => db.query(`DELETE FROM "ledger_entries" WHERE "id" = 'le-ok-1'`),
      (err) => err.code === "55000" && /append-only/i.test(err.message)
    );
    await assert.rejects(
      () => db.query(`UPDATE "ledger_lines" SET "amount_vnd" = 999999 WHERE "id" = 'll-ok-1'`),
      (err) => err.code === "55000" && /append-only/i.test(err.message)
    );
    await assert.rejects(
      () => db.query(`DELETE FROM "ledger_lines" WHERE "id" = 'll-ok-1'`),
      (err) => err.code === "55000" && /append-only/i.test(err.message)
    );
  });
});
