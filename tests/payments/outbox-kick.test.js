const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const kick = require('../../neoviet360-backend/src/outbox/kick');

const ENV = { OUTBOX_KICK: 'on' };
beforeEach(() => kick._resetForTests());

test('a kick starts one background run, hands it to waitUntil and never throws', async () => {
  const runs = []; const handed = [];
  const started = kick.kickDispatch({ prisma: {}, env: ENV, run: async (o) => { runs.push(o); }, waitUntil: (p) => handed.push(p) });
  assert.equal(started, true);
  await handed[0];
  assert.equal(runs.length, 1);
  assert.equal(runs[0].budgetMs, kick.DEFAULTS.budgetMs);
  assert.equal(runs[0].rounds, 1);
});

test('kicks are debounced: one run at a time and at most one start per interval', async () => {
  let t = 1_000_000; let release; const handed = [];
  const run = () => new Promise((r) => { release = r; });
  assert.equal(kick.kickDispatch({ prisma: {}, env: ENV, run, now: () => t, waitUntil: (p) => handed.push(p) }), true);
  assert.equal(kick.kickDispatch({ prisma: {}, env: ENV, run, now: () => t + 20_000 }), false, 'still running');
  await new Promise((r) => setImmediate(r)); release(); await handed[0];
  assert.equal(kick.kickDispatch({ prisma: {}, env: ENV, run: async () => {}, now: () => t + 5_000 }), false, 'too soon');
  assert.equal(kick.kickDispatch({ prisma: {}, env: ENV, run: async () => {}, now: () => t + 16_000 }), true);
});

test('errors are swallowed and reported to onError; a failed run does not block the next kick', async () => {
  const errors = []; const handed = [];
  let t = 5_000_000;
  kick.kickDispatch({ prisma: {}, env: ENV, now: () => t, run: async () => { throw new Error('db down'); }, onError: (e) => errors.push(e.message), waitUntil: (p) => handed.push(p) });
  await handed[0];
  assert.deepEqual(errors, ['db down']);
  t += 20_000;
  assert.equal(kick.kickDispatch({ prisma: {}, env: ENV, now: () => t, run: async () => {} }), true);
});

test('off in tests by default and when OUTBOX_KICK=off; no prisma means no run', () => {
  let ran = false; const run = async () => { ran = true; };
  assert.equal(kick.kickDispatch({ prisma: {}, env: { NODE_ENV: 'test' }, run }), false);
  assert.equal(kick.kickDispatch({ prisma: {}, env: { OUTBOX_KICK: 'off' }, run }), false);
  assert.equal(kick.kickDispatch({ env: ENV, run }), false);
  assert.equal(ran, false);
});
