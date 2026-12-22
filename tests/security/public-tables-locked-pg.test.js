// Supabase serves schema "public" over HTTP: every table must have row level security and no grant for the public roles.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations');

test('no public table is reachable with the publishable key, also with Supabase default grants', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  await pg.exec(`CREATE ROLE anon; CREATE ROLE authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;`);
  for (const name of fs.readdirSync(root).filter((n) => /^\d+_/.test(n)).sort()) {
    await pg.exec(fs.readFileSync(path.join(root, name, 'migration.sql'), 'utf8'));
  }
  const open = await pg.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') AND NOT relrowsecurity`);
  assert.deepEqual(open.rows, []);
  const grants = `SELECT table_name, grantee FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')`;
  assert.deepEqual((await pg.query(grants)).rows, []);
  await pg.exec('CREATE TABLE public.added_later (id int)');
  assert.deepEqual((await pg.query(grants)).rows, []);
  await pg.close();
});
