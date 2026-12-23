// End to end: card authorization and its scheduled recovery through the real outbox dispatcher (runDispatch) and
// the REAL Go simulator, on PGlite with the real migrations. Needs a built simulator:
//   cd iso8583-sim && go build -o /tmp/iso8583-sim ./cmd/iso8583-sim
//   ISO8583_SIM_BIN=/tmp/iso8583-sim node --test tests/cards/card-real-simulator.test.js
// Skipped without ISO8583_SIM_BIN; CI builds it (.github/workflows/ci.yml, node-tests job).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");

const dispatcher = require("../../neoviet360-backend/src/outbox/dispatcher");
const { resolveIssuerConfig, createIssuerClient } = require("../../neoviet360-backend/src/cards/issuerClient");
const { createCardAuthService, pgliteDbAdapter } = require("../../neoviet360-backend/src/cards/cardAuth.service");

const BIN = process.env.ISO8583_SIM_BIN;
const TOKEN = crypto.randomBytes(16).toString("hex");
const PAYMENT = { pan: "4111111111111111", expiry: "2912", amount_vnd: 250_000 };
const quiet = { info() {}, warn() {}, error() {} };

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

describe("card recovery through the dispatcher and the real simulator", { skip: BIN ? false : "ISO8583_SIM_BIN is not set" }, () => {
  let pg;
  let proc;
  let env;
  let db;

  before(async () => {
    const port = await freePort();
    env = { ISO8583_SIM_URL: `http://127.0.0.1:${port}`, ISO8583_SIM_TOKEN: TOKEN };
    proc = spawn(BIN, ["-http-addr", `127.0.0.1:${port}`, "-tcp-addr", "off"], {
      env: { ...process.env, ISO_SIM_TOKEN: TOKEN, ISSUER_CHAOS_RATE: "0" },
      stdio: "ignore"
    });
    const until = Date.now() + 15_000;
    for (;;) {
      const up = await fetch(`${env.ISO8583_SIM_URL}/health`).then((r) => r.ok, () => false);
      if (up) break;
      assert.ok(Date.now() < until && proc.exitCode === null, "the simulator did not start");
      await new Promise((r) => setTimeout(r, 100));
    }

    const { PGlite } = await import("@electric-sql/pglite");
    pg = new PGlite();
    const root = path.resolve(__dirname, "../../neoviet360-backend/prisma/migrations");
    for (const name of fs.readdirSync(root).filter((n) => /^\d+_/.test(n)).sort()) {
      await pg.exec(fs.readFileSync(path.join(root, name, "migration.sql"), "utf8"));
    }
    await pg.exec(`
      INSERT INTO users(id,email,name,updated_at) VALUES ('u1','u1@test','U1',NOW());
      INSERT INTO accounts(id,user_id,type,name,account_number,balance,updated_at)
        VALUES ('a1','u1','CHECKING','Main','900001',10000000,NOW());
      INSERT INTO cards(id,user_id,account_id,card_number,last4,brand,type,expires_at,updated_at)
        VALUES ('c1','u1','a1','card_' || gen_random_uuid()::text,'1111','VISA','DEBIT',NOW() + interval '3 years',NOW());`);
    db = pgliteDbAdapter(pg);
  });
  after(async () => {
    if (proc) proc.kill();
    if (pg) await pg.close();
  });

  const raw = (conn) => ({
    $queryRawUnsafe: async (sql, ...params) => (await conn.query(sql, params)).rows,
    $executeRawUnsafe: async (sql) => { await conn.exec(sql); }
  });
  const prismaLike = () => ({ ...raw(pg), $transaction: (fn) => pg.transaction((tx) => fn(raw(tx))) });
  const issuer = (over = {}) => createIssuerClient({ config: { ...resolveIssuerConfig(env), ...over }, logger: quiet });
  const pay = (service, key = crypto.randomUUID()) =>
    service.authorize({ userId: "u1", cardId: "c1", idempotencyKey: key, body: PAYMENT });
  const balance = async () => Number((await pg.query("SELECT balance::text AS b FROM accounts WHERE id='a1'")).rows[0].b);
  const row = async (id) => (await pg.query("SELECT * FROM card_authorizations WHERE id=$1", [id])).rows[0];
  // The process "dies" after the network call: every later DB transaction (commit, claim) fails.
  const dyingDb = () => ({ query: db.query, transaction: async () => { throw Object.assign(new Error("gone"), { code: "ECONNRESET" }); } });
  async function dispatchLater() {
    await pg.query("UPDATE card_authorizations SET updated_at = now() - interval '10 minutes' WHERE status IN ('PENDING','REVERSAL_PENDING')");
    return dispatcher.runDispatch({ prisma: prismaLike(), env });
  }

  it("approves a payment and debits the account once", async () => {
    const service = createCardAuthService({ db, issuer: issuer(), logger: quiet });
    const key = crypto.randomUUID();
    const first = await pay(service, key);
    assert.equal(first.httpStatus, 201);
    assert.equal((await pay(service, key)).replayed, true);
    assert.equal(await balance(), 10_000_000 - PAYMENT.amount_vnd);
  });

  it("releases a hold whose request died before the local commit", async () => {
    const start = await balance();
    const service = createCardAuthService({ db: dyingDb(), issuer: issuer(), logger: quiet });
    const err = await pay(service).then(() => null, (e) => e);
    assert.equal(err?.statusCode, 503);
    const pending = await row(err.details.id);
    assert.equal(pending.status, "PENDING");
    const lookup = { rrn: pending.rrn, stan: pending.stan };
    assert.equal((await issuer().status(lookup)).state, "held");

    const result = await dispatchLater();
    assert.equal(result.card_recovery.reversed, 1, JSON.stringify(result.card_recovery));
    assert.equal((await row(pending.id)).status, "REVERSED");
    assert.equal((await issuer().status(lookup)).state, "reversed");
    assert.equal(await balance(), start);
  });

  it("closes an authorization the network never received", async () => {
    // Without the wake-up check, as when the network dies right after it answered: the payment row exists already.
    const start = await balance();
    const service = createCardAuthService({ db: dyingDb(), issuer: issuer({ baseUrl: "http://127.0.0.1:1", wakeTimeoutMs: 0 }), logger: quiet });
    const err = await pay(service).then(() => null, (e) => e);
    assert.equal(err?.statusCode, 503);

    const result = await dispatchLater();
    assert.equal(result.card_recovery.error, 1, JSON.stringify(result.card_recovery));
    const settled = await row(err.details.id);
    assert.equal(settled.status, "ERROR");
    assert.equal(settled.error, "NOT_SEEN_BY_NETWORK");
    assert.equal(await balance(), start);
  });
});
