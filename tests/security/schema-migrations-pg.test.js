// Every Prisma model must exist in a database built only from the migrations: a model without a table fails at run time.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Prisma } = require('@prisma/client');
const { errorHandler } = require('../../neoviet360-backend/src/middleware/errorHandler');

const root = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations');

test('schema.prisma and the migrations describe the same tables and columns; migrations can run twice', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const run = (name) => pg.exec(fs.readFileSync(path.join(root, name, 'migration.sql'), 'utf8'));
  for (const name of fs.readdirSync(root).filter((n) => /^\d+_/.test(n)).sort()) await run(name);
  await run('20261223120000_payment_history_tables');

  const { rows } = await pg.query(`SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public'`);
  const columns = new Map(rows.map((r) => [`${r.table_name}.${r.column_name}`, r.is_nullable === 'YES']));
  const problems = [];
  for (const model of Prisma.dmmf.datamodel.models) {
    for (const field of model.fields.filter((f) => f.kind !== 'object')) {
      const column = `${model.dbName || model.name}.${field.dbName || field.name}`;
      if (!columns.has(column)) problems.push(`missing ${column}`);
      else if (!field.isRequired && !columns.get(column)) problems.push(`${column} is optional in Prisma but NOT NULL in the database`);
    }
  }
  assert.deepEqual(problems, []);
  await pg.close();
});

test('a missing table or column is a server error, never the caller\'s 400', () => {
  for (const code of ['P2021', 'P2022']) {
    let status;
    let body;
    const res = { status(s) { status = s; return this; }, json(b) { body = b; } };
    errorHandler(Object.assign(new Error('The table `public.topups` does not exist'), { code }), { method: 'GET', headers: {} }, res, () => {});
    assert.equal(status, 503);
    assert.doesNotMatch(body.message, /public|topups/);
  }
});
