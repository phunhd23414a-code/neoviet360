// The pg_cron trigger calls the dispatcher only when it has something to do, with the Vault secret.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const aml = require('../../neoviet360-backend/src/outbox/aml');
const outbox = require('../../neoviet360-backend/src/outbox/outbox');

const ROOT = path.resolve(__dirname, '../../neoviet360-backend/prisma/migrations');
const NAME = '20261223000000_outbox_pg_cron';
const sqlOf = (name) => fs.readFileSync(path.join(ROOT, name, 'migration.sql'), 'utf8');
const QUIET = '2027-01-01T00:07:00Z';
const TENTH = '2027-01-01T00:10:00Z';
let pg;

const fire = async (at) => (await pg.query('SELECT ops.dispatch_outbox_if_due($1::timestamptz) AS id', [at])).rows[0].id;
const calls = async () => (await pg.query('SELECT * FROM net.calls')).rows;
const event = () => outbox.enqueue(
  { query: async (sql, params = []) => (await pg.query(sql, params)).rows },
  { topic: aml.TOPIC, aggregateId: 't1', payload: { row: {} }, idempotencyKey: 'k1' },
);

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  pg = new PGlite();
  // Applies without pg_cron / pg_net / Vault first (as in CI), then again on stubs of the three.
  for (const name of fs.readdirSync(ROOT).filter((n) => /^\d+_/.test(n)).sort()) await pg.exec(sqlOf(name));
  await pg.exec(`
    CREATE SCHEMA cron; CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text, command text);
    CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS
      $$ INSERT INTO cron.job VALUES (n, s, c) ON CONFLICT (jobname) DO UPDATE SET schedule = s, command = c; SELECT 1::bigint $$;
    CREATE SCHEMA vault; CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
    CREATE SCHEMA net; CREATE TABLE net.calls (id bigserial, url text, headers jsonb, ms int);
    CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', params jsonb DEFAULT '{}', headers jsonb DEFAULT '{}',
      timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql AS
      $$ INSERT INTO net.calls (url, headers, ms) VALUES ($1, $4, $5) RETURNING id $$;`);
  await pg.exec(sqlOf(NAME));
  await pg.exec(sqlOf(NAME));
  await pg.exec(`CREATE TABLE cron.job_run_details (end_time timestamptz)`);
  await pg.exec(sqlOf('20261223123000_cron_housekeeping'));
  await pg.exec(sqlOf('20261223123000_cron_housekeeping'));
});
after(async () => { if (pg) await pg.close(); });
beforeEach(async () => {
  await pg.exec(`DELETE FROM outbox_events; DELETE FROM net.calls; DELETE FROM vault.decrypted_secrets;
    INSERT INTO vault.decrypted_secrets VALUES ('outbox_dispatch_secret', 'test-value');`);
});

test('schedules one job per minute, also when applied twice', async () => {
  const { rows } = await pg.query("SELECT * FROM cron.job WHERE jobname = 'outbox-dispatch'");
  assert.deepEqual(rows, [{ jobname: 'outbox-dispatch', schedule: '* * * * *', command: 'SELECT ops.dispatch_outbox_if_due()' }]);
});

test('stays quiet when nothing is due, and runs every tenth minute for the sweeps', async () => {
  assert.equal(await fire(QUIET), null);
  assert.equal((await calls()).length, 0);
  assert.notEqual(await fire(TENTH), null);
  assert.equal((await calls()).length, 1);
});

test('calls the dispatcher for a due event with the Vault secret', async () => {
  await event();
  await fire(QUIET);
  const [call] = await calls();
  assert.equal(call.url, 'https://neoviet360.vercel.app/api/internal/outbox/dispatch');
  assert.equal(call.headers.Authorization, 'Bearer test-value');
  assert.equal(call.ms, 30000);
});

test('waits for backoff and live leases, retries expired leases, ignores finished events', async () => {
  await event();
  const cases = [
    ["status='pending', next_attempt_at='2027-01-01T00:08:00Z'", false],
    ["status='leased', lease_token='x', leased_until='2027-01-01T00:08:00Z'", false],
    ["status='leased', lease_token='x', leased_until='2027-01-01T00:06:00Z'", true],
    ["status='dead', lease_token=NULL, leased_until=NULL", false],
  ];
  for (const [set, expected] of cases) {
    await pg.exec(`UPDATE outbox_events SET ${set}`);
    assert.equal((await fire(QUIET)) !== null, expected, set);
  }
});

test('fails loudly when the Vault secret is missing', async () => {
  await pg.exec('DELETE FROM vault.decrypted_secrets');
  await assert.rejects(() => fire(TENTH), /outbox_dispatch_secret is missing/);
});
test('daily jobs trim the run log and finished attempt counters, and nothing newer', async () => {
  await pg.exec(`INSERT INTO cron.job_run_details VALUES (now()), (now() - interval '4 days');
    INSERT INTO auth_rate_limits VALUES ('open', 3, now() + interval '5 minutes'), ('over', 3, now() - interval '1 minute')`);
  const { rows } = await pg.query("SELECT command FROM cron.job WHERE jobname LIKE 'trim-%' ORDER BY jobname");
  assert.equal(rows.length, 2);
  for (const { command } of rows) await pg.exec(command);
  assert.equal((await pg.query('SELECT 1 FROM cron.job_run_details')).rows.length, 1);
  assert.deepEqual((await pg.query('SELECT key FROM auth_rate_limits')).rows, [{ key: 'open' }]);
});
