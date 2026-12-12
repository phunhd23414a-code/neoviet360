const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let db;
before(async () => {
  const { PGlite } = await import('@electric-sql/pglite'); db = new PGlite();
  const root = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations');
  for (const name of ['20260619050936_init', '20261211000000_add_idempotency_keys', '20261212000000_vietqr_payments_ledger', '20261213000000_ledger_posting_boundaries']) {
    const file = path.join(root, name, 'migration.sql');
    await db.exec(fs.readFileSync(file, 'utf8'));
  }
  await db.exec(`INSERT INTO users(id,email,name,updated_at) VALUES ('a','a@test','A',NOW()),('b','b@test','B',NOW());
    INSERT INTO merchants(id,user_id,name,bank_bin,account_number,account_name) VALUES ('a','a','A','970436','111','A'),('b','b','B','970436','222','B');
    INSERT INTO ledger_accounts(id,merchant_id,code,name,type) VALUES ('aa','a','BANK','Bank','ASSET'),('ar','a','REV','Rev','REVENUE'),('ba','b','BANK','Bank','ASSET');`);
});
after(async () => { if (db) await db.close(); });
test('SQL rejects balanced cross-merchant lines', async () => {
  await assert.rejects(db.transaction(async tx => {
    await tx.exec(`INSERT INTO ledger_entries(id,merchant_id,entry_type,reference_type,reference_id) VALUES ('cross','a','TEST','TEST','1');
      INSERT INTO ledger_lines(id,entry_id,account_id,amount_vnd) VALUES ('x1','cross','aa',100),('x2','cross','ba',-100);`);
  }), /merchant/i);
});
test('SQL permits atomic posting but rejects balanced appends after commit', async () => {
  await db.transaction(tx => tx.exec(`INSERT INTO ledger_entries(id,merchant_id,entry_type,reference_type,reference_id) VALUES ('posted','a','TEST','TEST','2');
    INSERT INTO ledger_lines(id,entry_id,account_id,amount_vnd) VALUES ('p1','posted','aa',100),('p2','posted','ar',-100);`));
  await assert.rejects(db.transaction(tx => tx.exec(`INSERT INTO ledger_lines(id,entry_id,account_id,amount_vnd) VALUES ('p3','posted','aa',200),('p4','posted','ar',-200);`)), /posted|posting|append/i);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM ledger_lines WHERE entry_id='posted'`)).rows[0].n, 2);
});
test('SQL prevents moving a ledger account to another merchant', async () => {
  await assert.rejects(db.exec(`UPDATE ledger_accounts SET merchant_id='b' WHERE id='ar'`), /merchant|immutable/i);
});
test('card migration preserves rows and metadata while removing PAN, including old-client writes', async () => {
  await db.exec(`INSERT INTO accounts(id,user_id,type,name,account_number,updated_at) VALUES ('card-account','a','CHECKING','Test','333',NOW());
    INSERT INTO cards(id,user_id,account_id,card_number,type,expires_at,updated_at) VALUES ('card-old','a','card-account','4111111111111111','DEBIT',NOW(),NOW());`);
  const file = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations/20261213010000_card_metadata_only/migration.sql');
  await db.exec(fs.readFileSync(file, 'utf8'));
  const old = (await db.query(`SELECT * FROM cards WHERE id='card-old'`)).rows[0];
  assert.equal(old.last4, '1111'); assert.equal(old.brand, 'VISA'); assert.match(old.card_number, /^card_/);
  await db.exec(`INSERT INTO cards(id,user_id,account_id,card_number,type,expires_at,updated_at) VALUES ('card-new','a','card-account','5500000000000004','CREDIT',NOW(),NOW());`);
  const fresh = (await db.query(`SELECT * FROM cards WHERE id='card-new'`)).rows[0];
  assert.equal(fresh.last4, '0004'); assert.equal(fresh.brand, 'MASTERCARD'); assert.match(fresh.card_number, /^card_/);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM cards`)).rows[0].n, 2);
});
