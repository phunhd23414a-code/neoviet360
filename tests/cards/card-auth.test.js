// Card authorization through the ISO 8583 simulator: service + HTTP route tests.
// Uses PGlite with the real Prisma migrations and an in-process fake simulator.
const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-card-auth-suite";
delete process.env.ISO8583_SIM_URL;

const {
  createIssuerClient,
  resolveIssuerConfig,
  maskPan,
  generateRrn,
  generateStan
} = require("../../neoviet360-backend/src/cards/issuerClient");
const {
  createCardAuthService,
  pgliteDbAdapter,
  prismaDbAdapter,
  hashIdempotencyKey,
  txIdFor,
  DECLINE_MESSAGES,
  REVERSAL_PENDING_MESSAGE,
  MIN_RECOVERY_AGE_MS
} = require("../../neoviet360-backend/src/cards/cardAuth.service");

const MIGRATIONS = path.resolve(__dirname, "../../neoviet360-backend/prisma/migrations");
const readMigration = (name) => fs.readFileSync(path.join(MIGRATIONS, name, "migration.sql"), "utf8");
const CARD_AUTH_MIGRATION = "20261222020000_card_authorizations";
const CARD_AUTH_LEASE_MIGRATION = "20261222030000_card_authorizations_recovery_lease";
const CARD_AUTH_IDS_MIGRATION = "20261222050000_card_authorizations_terminal_merchant";

const PAN_VISA = "4111111111111111"; // card c1 (user u1), last4 1111
const PAN_MC = "5555555555554444"; // card c3 (user u1, small account), last4 4444
const PAN_U2 = "4000000000000002"; // card c2 (user u2)
const ALL_PANS = [PAN_VISA, PAN_MC, PAN_U2];

// Everything the code under test writes to logs/console is captured here.
const captured = [];
const logger = {
  info: (msg, meta) => captured.push(JSON.stringify({ msg, meta })),
  warn: (msg, meta) => captured.push(JSON.stringify({ msg, meta })),
  error: (msg, meta) => captured.push(JSON.stringify({ msg, meta }))
};
const responses = [];
// Also capture console output (error handler, default loggers) for the PAN check.
for (const level of ["log", "info", "warn", "error"]) {
  const orig = console[level].bind(console);
  console[level] = (...args) => {
    captured.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    if (level !== "log" && level !== "info") orig(...args);
  };
}

// ---------------------------------------------------------------- fake simulator
function startFakeSim() {
  const sim = {
    calls: [],
    // handler(path, body, callIndexForPath) -> {status, json} | {hang: true} | Promise of same
    handler: null,
    hanging: []
  };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      const body = JSON.parse(raw || "{}");
      const p = req.url;
      const idx = sim.calls.filter((c) => c.path === p).length;
      sim.calls.push({ path: p, body });
      const out = await sim.handler(p, body, idx);
      // Like the real gateway, ISO answers echo amount (4), STAN (11), RRN (37) and
      // currency (49) and carry the response code in field 39, unless the test
      // overrides them (or sets noEcho); /status echoes rrn + stan the same way.
      if (out.json && typeof out.json.mti === "string" && !out.noEcho) {
        const echo = {
          4: String(body.amount_minor).padStart(12, "0"),
          11: body.stan,
          37: body.rrn,
          39: out.json.response_code,
          49: body.currency
        };
        out.json = { ...out.json, fields: { ...echo, ...(out.json.fields || {}) } };
      }
      if (p === "/status" && out.json && !out.noEcho) {
        out.json = { rrn: body.rrn, stan: body.stan, ...out.json };
      }
      if (out.hang) {
        sim.hanging.push(res);
        return;
      }
      res.writeHead(out.status || 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out.json || {}));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      sim.url = `http://127.0.0.1:${server.address().port}`;
      sim.close = async () => {
        for (const r of sim.hanging) r.destroy();
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
      };
      resolve(sim);
    });
  });
}

const iso = (rc, extra = {}) => ({
  status: 200,
  json: {
    mti: "0110",
    response_code: rc,
    response_text: "x",
    approved: rc === "00",
    auth_code: rc === "00" ? "A00001" : "",
    request_hex: "30313030",
    response_hex: "30313130",
    fields: { 2: "411111******1111", 39: rc },
    ...extra
  }
});
const revIso = (rc) => ({ status: 200, json: { mti: "0410", response_code: rc, approved: rc === "00" } });

// ---------------------------------------------------------------- fixtures
let pg;
let db;
let sim;
let service;
let issuer;

function makeService(overrides = {}) {
  issuer = createIssuerClient({
    config: {
      enabled: true,
      baseUrl: sim.url,
      timeoutMs: 1000, // long enough for a loaded machine: 150 ms failed at random in full runs
      reversalAttempts: 3,
      reversalBackoffMs: 0,
      authRetriesOn91: 1,
      terminalId: "NV000001",
      merchantId: "NEOVIET360",
      ...overrides
    },
    logger
  });
  return createCardAuthService({ db, issuer, logger });
}

async function balance(accountId) {
  const r = await pg.query(`SELECT balance::text AS b FROM accounts WHERE id=$1`, [accountId]);
  return Number(r.rows[0].b);
}
async function txCount(userId = "u1") {
  const r = await pg.query(`SELECT count(*)::int AS n FROM transactions WHERE user_id=$1`, [userId]);
  return r.rows[0].n;
}
async function authRow(id) {
  return (await pg.query(`SELECT * FROM card_authorizations WHERE id=$1`, [id])).rows[0];
}

async function authorize(body, { userId = "u1", cardId = "c1", key = crypto.randomUUID() } = {}) {
  const result = await service.authorize({ userId, cardId, idempotencyKey: key, body });
  responses.push(JSON.stringify(result));
  return result;
}

async function expectHttpError(promise, status) {
  const err = await promise.then(
    () => null,
    (e) => e
  );
  assert.ok(err, `expected an HttpError ${status}`);
  assert.equal(err.statusCode, status, err.message);
  responses.push(JSON.stringify({ message: err.message, details: err.details }));
  return err;
}

before(async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  pg = new PGlite();
  for (const name of [
    "20260619050936_init",
    "20261211000000_add_idempotency_keys",
    "20261212000000_vietqr_payments_ledger",
    "20261213000000_ledger_posting_boundaries",
    "20261213010000_card_metadata_only",
    CARD_AUTH_MIGRATION,
    CARD_AUTH_LEASE_MIGRATION,
    CARD_AUTH_IDS_MIGRATION
  ]) {
    await pg.exec(readMigration(name));
  }
  await pg.exec(`
    INSERT INTO users(id,email,name,updated_at) VALUES ('u1','u1@test','U1',NOW()),('u2','u2@test','U2',NOW());
    INSERT INTO accounts(id,user_id,type,name,account_number,balance,updated_at) VALUES
      ('a1','u1','CHECKING','Main','900001',10000000,NOW()),
      ('a3','u1','CHECKING','Small','900003',100000,NOW()),
      ('a2','u2','CHECKING','Other','900002',5000000,NOW());
    INSERT INTO cards(id,user_id,account_id,card_number,last4,brand,type,expires_at,updated_at) VALUES
      ('c1','u1','a1','card_' || gen_random_uuid()::text,'1111','VISA','DEBIT',NOW() + interval '3 years',NOW()),
      ('c3','u1','a3','card_' || gen_random_uuid()::text,'4444','MASTERCARD','DEBIT',NOW() + interval '3 years',NOW()),
      ('c2','u2','a2','card_' || gen_random_uuid()::text,'0002','VISA','DEBIT',NOW() + interval '3 years',NOW());
  `);
  db = pgliteDbAdapter(pg);
  sim = await startFakeSim();
});

after(async () => {
  if (sim) await sim.close();
  if (pg) await pg.close();
});

beforeEach(() => {
  sim.calls.length = 0;
  sim.handler = async (p) => (p === "/authorize" ? iso("00") : revIso("00"));
  service = makeService();
});

// ---------------------------------------------------------------- migration
describe("card_authorizations migration (PGlite)", () => {
  it("is idempotent, enables RLS and enforces its constraints", async () => {
    await pg.exec(readMigration(CARD_AUTH_MIGRATION)); // second run must be a no-op
    await pg.exec(readMigration(CARD_AUTH_LEASE_MIGRATION));
    await pg.exec(readMigration(CARD_AUTH_IDS_MIGRATION));
    const rls = await pg.query(`SELECT relrowsecurity FROM pg_class WHERE relname='card_authorizations'`);
    assert.equal(rls.rows[0].relrowsecurity, true);
    const policies = await pg.query(`SELECT count(*)::int AS n FROM pg_policies WHERE tablename='card_authorizations'`);
    assert.equal(policies.rows[0].n, 0);
    const base = (over) => ({
      id: crypto.randomUUID(), rrn: generateRrn(), stan: "000001", status: "PENDING", last4: "1111", key: crypto.randomUUID(), ...over
    });
    const insert = (r) => pg.query(
      `INSERT INTO card_authorizations(id,user_id,card_id,rrn,stan,amount_vnd,status,pan_last4,idempotency_key,request_hash)
       VALUES ($1,'u1','c1',$2,$3,1000,$4,$5,$6,'h')`, [r.id, r.rrn, r.stan, r.status, r.last4, r.key]);
    await assert.rejects(insert(base({ status: "WHATEVER" })), /status_check/);
    await assert.rejects(insert(base({ last4: PAN_VISA })), /pan_last4/);
    await assert.rejects(insert(base({ stan: "12" })), /stan_format/);
    // RECOVERING is allowed only together with its lease (token, expiry, status to restore).
    await assert.rejects(insert(base({ status: "RECOVERING" })), /recovering_lease_check/);
    // terminal_id / merchant_id: nullable (legacy rows), bounded like ISO fields 41 / 42.
    const cols = await pg.query(`SELECT column_name, is_nullable FROM information_schema.columns
                                  WHERE table_name='card_authorizations' AND column_name IN ('terminal_id','merchant_id')
                                  ORDER BY column_name`);
    assert.deepEqual(cols.rows, [{ column_name: "merchant_id", is_nullable: "YES" }, { column_name: "terminal_id", is_nullable: "YES" }]);
    const legacy = base();
    await insert(legacy);
    await assert.rejects(
      pg.query(`UPDATE card_authorizations SET terminal_id='TOO-LONG-ID' WHERE id=$1`, [legacy.id]),
      /terminal_id_check/
    );
    await pg.query(`DELETE FROM card_authorizations WHERE id=$1`, [legacy.id]);
    const dupRrn = generateRrn();
    const dupKey = crypto.randomUUID();
    await insert(base({ rrn: dupRrn, key: dupKey }));
    await assert.rejects(insert(base({ rrn: dupRrn })), /rrn_key/);
    await assert.rejects(insert(base({ key: dupKey })), /user_idem_key/);
    await assert.rejects(
      pg.query(`UPDATE card_authorizations SET error=$1 WHERE rrn=$2`, [`oops ${PAN_VISA}`, dupRrn]),
      /error_no_pan/
    );
    await pg.query(`DELETE FROM card_authorizations WHERE rrn=$1`, [dupRrn]);
  });
});

// ---------------------------------------------------------------- client helpers
describe("issuer client configuration and helpers", () => {
  it("is disabled when ISO8583_SIM_URL is unset and requires https in production", () => {
    assert.equal(resolveIssuerConfig({}).enabled, false);
    assert.equal(resolveIssuerConfig({ ISO8583_SIM_URL: "not a url" }).enabled, false);
    assert.equal(resolveIssuerConfig({ ISO8583_SIM_URL: "http://sim.local", NODE_ENV: "production" }).enabled, false);
    assert.equal(resolveIssuerConfig({ ISO8583_SIM_URL: "https://u:p@sim.local" }).enabled, false);
    const ok = resolveIssuerConfig({ ISO8583_SIM_URL: "https://sim.example.com/", NODE_ENV: "production" });
    assert.equal(ok.enabled, true);
    assert.equal(ok.baseUrl, "https://sim.example.com");
    assert.equal(ok.timeoutMs, 5000);
    assert.equal(resolveIssuerConfig({ ISO8583_SIM_URL: "http://localhost:8080" }).enabled, true);
  });

  it("generates 6-digit STANs, unique 12-char RRNs and masks PANs as first6+last4", () => {
    const rrns = new Set();
    for (let i = 0; i < 2000; i++) {
      assert.match(generateStan(), /^[0-9]{6}$/);
      const r = generateRrn();
      assert.match(r, /^[A-Z0-9]{12}$/);
      rrns.add(r);
    }
    assert.equal(rrns.size, 2000);
    assert.equal(maskPan(PAN_VISA), "411111******1111");
    assert.equal(maskPan("garbage"), "****");
  });

  it("service answers 503 'card network unavailable' when the feature is off", async () => {
    const off = createCardAuthService({ db, issuer: createIssuerClient({ config: resolveIssuerConfig({}) }), logger });
    assert.equal(off.enabled, false);
    const err = await expectHttpError(
      off.authorize({ userId: "u1", cardId: "c1", idempotencyKey: "k", body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 1 } }),
      503
    );
    assert.equal(err.message, "card network unavailable");
  });
});

// ---------------------------------------------------------------- service flows
describe("card authorization service", () => {
  it("approves: debits the linked account once, writes a Transaction and returns 201", async () => {
    const before = await balance("a1");
    const txBefore = await txCount();
    const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 150000, description: "Coffee" });
    assert.equal(r.httpStatus, 201);
    assert.equal(r.body.status, "APPROVED");
    assert.equal(r.body.approved, true);
    assert.equal(r.body.response_code, "00");
    assert.equal(r.body.auth_code, "A00001");
    assert.equal(r.body.pan_last4, "1111");
    assert.match(r.body.rrn, /^[A-Z0-9]{12}$/);
    assert.match(r.body.stan, /^[0-9]{6}$/);
    assert.equal(await balance("a1"), before - 150000);
    assert.equal(await txCount(), txBefore + 1);
    const tx = (await pg.query(`SELECT * FROM transactions WHERE id=$1`, [r.body.transaction_id])).rows[0];
    assert.equal(tx.type, "PAYMENT");
    assert.equal(tx.status, "COMPLETED");
    assert.equal(Number(tx.amount), 150000);
    assert.equal(tx.from_account_id, "a1");
    const row = await authRow(r.body.id);
    assert.equal(row.status, "APPROVED");
    assert.equal(row.http_status, 201);
    // The simulator got exactly one authorization carrying the real PAN, amount, RRN and STAN.
    assert.equal(sim.calls.length, 1);
    assert.deepEqual(sim.calls[0], {
      path: "/authorize",
      body: {
        pan: PAN_VISA, amount_minor: 150000, currency: "704", stan: r.body.stan, rrn: r.body.rrn,
        terminal_id: "NV000001", merchant_id: "NEOVIET360", expiry: "2912"
      }
    });
    const spent = (await pg.query(`SELECT spent::text AS s FROM cards WHERE id='c1'`)).rows[0].s;
    assert.ok(Number(spent) >= 150000);
  });

  for (const rc of ["05", "12", "13", "14", "30", "51", "54", "61", "91", "94", "Q1"]) {
    it(`declines with 402 and never debits on response code ${rc}`, async () => {
      sim.handler = async () => iso(rc);
      const before = await balance("a1");
      const txBefore = await txCount();
      const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 20000 });
      assert.equal(r.httpStatus, 402);
      assert.equal(r.body.status, "DECLINED");
      assert.equal(r.body.approved, false);
      assert.equal(r.body.response_code, rc);
      assert.equal(r.body.message, DECLINE_MESSAGES[rc] || "Thẻ bị từ chối.");
      assert.equal(r.body.transaction_id, null);
      assert.equal(await balance("a1"), before);
      assert.equal(await txCount(), txBefore);
      assert.equal((await authRow(r.body.id)).status, "DECLINED");
      // 91 is retried once with the same RRN/STAN; no reversal for a clean decline.
      const auths = sim.calls.filter((c) => c.path === "/authorize");
      assert.equal(auths.length, rc === "91" ? 2 : 1);
      assert.equal(new Set(auths.map((c) => `${c.body.rrn}/${c.body.stan}`)).size, 1);
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
    });
  }

  it("retries 91 with the same RRN and approves when the issuer recovers", async () => {
    sim.handler = async (p, _b, i) => (i === 0 ? iso("91") : iso("00"));
    const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 });
    assert.equal(r.httpStatus, 201);
    assert.equal(sim.calls.length, 2);
    assert.equal(sim.calls[0].body.rrn, sim.calls[1].body.rrn);
  });

  it("timeout -> sends a reversal with the same PAN/amount/RRN/STAN -> 504 REVERSED, no debit", async () => {
    sim.handler = async (p) => (p === "/authorize" ? { hang: true } : revIso("00"));
    const before = await balance("a1");
    const txBefore = await txCount();
    const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 30000 });
    assert.equal(r.httpStatus, 504);
    assert.equal(r.body.status, "REVERSED");
    assert.deepEqual(r.body.reversal, { attempts: 1, response_code: "00" });
    assert.equal(await balance("a1"), before);
    assert.equal(await txCount(), txBefore);
    const rev = sim.calls.find((c) => c.path === "/reverse");
    assert.ok(rev);
    assert.equal(rev.body.pan, PAN_VISA);
    assert.equal(rev.body.amount_minor, 30000);
    assert.equal(rev.body.rrn, r.body.rrn);
    assert.equal(rev.body.stan, r.body.stan);
    assert.equal(rev.body.original_stan, r.body.stan);
    const row = await authRow(r.body.id);
    assert.equal(row.status, "REVERSED");
    assert.equal(row.error, "TIMEOUT");
  });

  it("timeout -> reversal answered 25 (never seen) also counts as REVERSED", async () => {
    sim.handler = async (p) => (p === "/authorize" ? { hang: true } : revIso("25"));
    const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 30000 });
    assert.equal(r.httpStatus, 504);
    assert.equal(r.body.status, "REVERSED");
    assert.equal(r.body.reversal.response_code, "25");
  });

  it("5xx from the network is an unknown outcome -> reversal; retried reversals succeed on the 3rd try", async () => {
    sim.handler = async (p, _b, i) => {
      if (p === "/authorize") return { status: 502, json: { error: "bad gateway" } };
      return i < 2 ? revIso("91") : revIso("00");
    };
    const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 30000 });
    assert.equal(r.httpStatus, 504);
    assert.equal(r.body.status, "REVERSED");
    assert.deepEqual(r.body.reversal, { attempts: 3, response_code: "00" });
    assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 3);
  });

  it("reversal retry exhaustion -> 504 REVERSAL_PENDING after a bounded number of attempts", async () => {
    sim.handler = async (p) => (p === "/authorize" ? { hang: true } : { status: 500, json: {} });
    const before = await balance("a1");
    const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 30000 });
    assert.equal(r.httpStatus, 504);
    assert.equal(r.body.status, "REVERSAL_PENDING");
    assert.equal(r.body.reversal.attempts, 3);
    assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 3);
    assert.equal(await balance("a1"), before);
    const row = await authRow(r.body.id);
    assert.equal(row.status, "REVERSAL_PENDING");
    assert.equal(row.reversal_attempts, 3);
  });

  it("network refusal (connection error) is treated like a timeout", async () => {
    const dead = createCardAuthService({
      db,
      issuer: createIssuerClient({
        config: { ...issuer.config, baseUrl: "http://127.0.0.1:1", reversalAttempts: 2 },
        logger
      }),
      logger
    });
    const r = await dead.authorize({
      userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(),
      body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 5000 }
    });
    responses.push(JSON.stringify(r));
    assert.equal(r.httpStatus, 504);
    assert.equal(r.body.status, "REVERSAL_PENDING");
    assert.equal(r.body.reversal.attempts, 2);
  });

  it("simulator 400 (input rejected, nothing held) -> 502 ERROR without reversal", async () => {
    sim.handler = async () => ({ status: 400, json: { error: "bad input" } });
    const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 5000 });
    assert.equal(r.httpStatus, 502);
    assert.equal(r.body.status, "ERROR");
    assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
  });

  it("approval whose local debit fails (balance drained meanwhile) is reversed and nothing is debited", async () => {
    await pg.query(`UPDATE accounts SET balance=100000 WHERE id='a3'`);
    sim.handler = async (p) => {
      if (p === "/authorize") {
        // A concurrent spend drains the account between the pre-check and the approval.
        await pg.query(`UPDATE accounts SET balance=10 WHERE id='a3'`);
        return iso("00");
      }
      return revIso("00");
    };
    const txBefore = await txCount();
    const r = await authorize({ pan: PAN_MC, expiry: "2812", amount_vnd: 50000 }, { cardId: "c3" });
    assert.equal(r.httpStatus, 402);
    assert.equal(r.body.status, "REVERSED");
    assert.equal(r.body.response_code, "00");
    assert.equal(r.body.transaction_id, null);
    assert.equal(await balance("a3"), 10);
    assert.equal(await txCount(), txBefore);
    const rev = sim.calls.find((c) => c.path === "/reverse");
    assert.equal(rev.body.rrn, r.body.rrn);
    assert.equal((await authRow(r.body.id)).error, "INSUFFICIENT_FUNDS");
    await pg.query(`UPDATE accounts SET balance=100000 WHERE id='a3'`);
  });

  it("local pre-check: insufficient balance or card limit -> 402 without contacting the network", async () => {
    const k1 = crypto.randomUUID();
    const body1 = { pan: PAN_MC, expiry: "2812", amount_vnd: 100001 };
    const r1 = await authorize(body1, { cardId: "c3", key: k1 });
    assert.equal(r1.httpStatus, 402);
    assert.equal(r1.body.code, "LOCAL_INSUFFICIENT_FUNDS");
    assert.equal(r1.body.status, "ERROR");
    assert.equal(r1.body.approved, false);
    // The refusal is stored on the claimed row and replayed for the same key.
    const row1 = await authRow(r1.body.id);
    assert.equal(row1.status, "ERROR");
    assert.equal(row1.http_status, 402);
    assert.equal(row1.error, "LOCAL_INSUFFICIENT_FUNDS");
    const again = await authorize(body1, { cardId: "c3", key: k1 });
    assert.equal(again.replayed, true);
    assert.deepEqual(again.body, r1.body);
    await pg.query(`UPDATE cards SET limit_amount=1000, spent=900 WHERE id='c3'`);
    const r2 = await authorize({ pan: PAN_MC, expiry: "2812", amount_vnd: 200 }, { cardId: "c3" });
    assert.equal(r2.httpStatus, 402);
    assert.equal(r2.body.code, "CARD_LIMIT");
    await pg.query(`UPDATE cards SET limit_amount=0, spent=0 WHERE id='c3'`);
    assert.equal(sim.calls.length, 0);
  });

  it("idempotent replay: same key + same body returns the stored result without a second network call", async () => {
    const key = crypto.randomUUID();
    const body = { pan: PAN_VISA, expiry: "2912", amount_vnd: 7000 };
    const before = await balance("a1");
    const first = await authorize(body, { key });
    const second = await authorize({ ...body }, { key });
    assert.equal(first.httpStatus, 201);
    assert.equal(second.httpStatus, 201);
    assert.equal(second.replayed, true);
    assert.deepEqual(second.body, first.body);
    assert.equal(sim.calls.length, 1);
    assert.equal(await balance("a1"), before - 7000);
    // A replayed decline is replayed as a decline too.
    sim.handler = async () => iso("51");
    const k2 = crypto.randomUUID();
    const d1 = await authorize(body, { key: k2 });
    const d2 = await authorize(body, { key: k2 });
    assert.equal(d2.httpStatus, 402);
    assert.deepEqual(d2.body, d1.body);
  });

  it("idempotency: same key + different body -> 422; in-flight key -> 409", async () => {
    const key = crypto.randomUUID();
    await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 7000 }, { key });
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 7001 }, { key }), 422);
    // In-flight: hold the network until a concurrent duplicate has been answered.
    let release;
    const gate = new Promise((r) => (release = r));
    sim.handler = async (p) => {
      if (p === "/authorize") await gate;
      return iso("00");
    };
    const slowService = makeService({ timeoutMs: 5000 });
    service = slowService;
    const k2 = crypto.randomUUID();
    const body = { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 };
    const first = authorize(body, { key: k2 });
    while (!sim.calls.some((c) => c.path === "/authorize" && c.body.amount_minor === 1000)) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await expectHttpError(authorize(body, { key: k2 }), 409);
    release();
    assert.equal((await first).httpStatus, 201);
  });

  it("foreign card -> 404, frozen card -> 403, last4 mismatch -> 422, bad input -> 400; no network call", async () => {
    await expectHttpError(authorize({ pan: PAN_U2, expiry: "2912", amount_vnd: 1000 }, { cardId: "c2" }), 404);
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, { cardId: "nope" }), 404);
    await expectHttpError(authorize({ pan: PAN_MC, expiry: "2812", amount_vnd: 1000 }, { cardId: "c1" }), 422);
    // A card row without last4 must not accept any PAN.
    await pg.query(`UPDATE cards SET last4=NULL WHERE id='c1'`);
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }), 422);
    await pg.query(`UPDATE cards SET last4='1111' WHERE id='c1'`);
    await pg.query(`UPDATE cards SET is_frozen=true WHERE id='c1'`);
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }), 403);
    await pg.query(`UPDATE cards SET is_frozen=false WHERE id='c1'`);
    const bad = await expectHttpError(authorize({ pan: "4111111111111112", expiry: "2912", amount_vnd: 1000 }), 400);
    assert.ok(!bad.message.includes("4111111111111112"));
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2913", amount_vnd: 1000 }), 400);
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 10.5 }), 400);
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 0 }), 400);
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 1, cvv: "123" }), 400);
    await expectHttpError(authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 1, description: `card ${PAN_VISA}` }), 400);
    assert.equal(sim.calls.length, 0);
  });
});

// ---------------------------------------------------------------- review hardening
describe("card authorization hardening", () => {
  const dbError = () => Object.assign(new Error("Connection terminated unexpectedly"), { code: "ECONNRESET" });

  // Wraps the PGlite adapter: transaction #n can fail before running (rolled back) or
  // after committing (COMMIT reply lost); alwaysFailTx fails every transaction.
  function flakyDb({ beforeFail = [], afterCommitFail = [], alwaysFailTx = false, onTx } = {}) {
    let n = 0;
    return {
      query: db.query,
      transaction: async (fn, opts) => {
        n++;
        if (onTx) onTx(opts);
        if (alwaysFailTx || beforeFail.includes(n)) throw dbError();
        const r = await db.transaction(fn, opts);
        if (afterCommitFail.includes(n)) throw dbError();
        return r;
      }
    };
  }

  function serviceWith(dbImpl, extra = {}) {
    makeService(extra.issuerConfig || {});
    return createCardAuthService({ db: dbImpl, issuer, logger, ...(extra.service || {}) });
  }

  // Close every open row left by earlier tests so recovery sweeps only see this test's rows.
  async function closeOpenRows() {
    await pg.query(`UPDATE card_authorizations SET status='ERROR', http_status=COALESCE(http_status,500),
                            recovery_token=NULL, recovery_lease_until=NULL, recovery_prev_status=NULL
                     WHERE status IN ('PENDING','REVERSAL_PENDING','RECOVERING')`);
  }

  // Approved on the network, but no DB transaction works: the row is left PENDING.
  async function strandPending(amount = 4000) {
    const key = crypto.randomUUID();
    const body = { pan: PAN_VISA, expiry: "2912", amount_vnd: amount };
    const svc = serviceWith(flakyDb({ alwaysFailTx: true }));
    const err = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: key, body }).then(() => null, (e) => e);
    assert.ok(err && err.statusCode === 503, "expected 503 outcome unknown");
    responses.push(JSON.stringify({ message: err.message, details: err.details }));
    assert.equal(err.details.code, "CARD_AUTH_OUTCOME_UNKNOWN");
    const row = (await pg.query(`SELECT * FROM card_authorizations WHERE id=$1`, [err.details.id])).rows[0];
    assert.equal(row.status, "PENDING");
    return { key, body, row };
  }

  // Recovery never looks at rows younger than 60 s: age every open row, then sweep.
  async function sweep(opts = {}, svc = service) {
    await pg.query(`UPDATE card_authorizations SET updated_at = now() - interval '10 minutes'
                     WHERE status IN ('PENDING','REVERSAL_PENDING')`);
    return svc.recoverCardAuthorizations(opts);
  }

  const statusAnswer = (state, rc, amount) => ({
    status: 200,
    json: { state, response_code: rc, amount_minor: amount, currency: "704" }
  });

  describe("finding 1: unknown commit outcome never overwrites APPROVED", () => {
    it("a committed approval whose COMMIT reply is lost is returned as APPROVED and never reversed", async () => {
      const before = await balance("a1");
      const txBefore = await txCount();
      const svc = serviceWith(flakyDb({ afterCommitFail: [1] }));
      const key = crypto.randomUUID();
      const r = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: key, body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 2500 } });
      responses.push(JSON.stringify(r));
      assert.equal(r.httpStatus, 201);
      assert.equal(r.body.status, "APPROVED");
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
      assert.equal(await balance("a1"), before - 2500);
      assert.equal(await txCount(), txBefore + 1);
      const row = await authRow(r.body.id);
      assert.equal(row.status, "APPROVED");
      assert.equal(row.transaction_id, txIdFor(row));
      // The replay is the approval too.
      const again = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 2500 }, { key });
      assert.equal(again.httpStatus, 201);
      assert.equal(again.replayed, true);
    });

    it("a commit that failed before COMMIT (verified: still PENDING, no Transaction) is reversed -> 500 REVERSED", async () => {
      const before = await balance("a1");
      const txBefore = await txCount();
      const svc = serviceWith(flakyDb({ beforeFail: [1] }));
      const r = await svc.authorize({
        userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(),
        body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 2600 }
      });
      responses.push(JSON.stringify(r));
      assert.equal(r.httpStatus, 500);
      assert.equal(r.body.status, "REVERSED");
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 1);
      assert.equal(await balance("a1"), before);
      assert.equal(await txCount(), txBefore);
      assert.equal((await authRow(r.body.id)).error, "LOCAL_COMMIT_FAILED");
    });

    it("when the outcome cannot be read, the row stays PENDING (503) with no reversal; a retry gets 409", async () => {
      const before = await balance("a1");
      const { key, body, row } = await strandPending(2700);
      assert.equal(row.error, "COMMIT_OUTCOME_UNKNOWN");
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
      assert.equal(await balance("a1"), before);
      await expectHttpError(authorize(body, { key }), 409);
    });

    it("finalize is conditional: a recovery sweep never touches an APPROVED row", async () => {
      await closeOpenRows();
      const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 2800 });
      assert.equal(r.httpStatus, 201);
      await pg.query(`UPDATE card_authorizations SET updated_at = now() - interval '1 hour' WHERE id=$1`, [r.body.id]);
      sim.handler = async () => statusAnswer("reversed", "00", 2800);
      const summary = await sweep();
      assert.equal(summary.scanned, 0);
      assert.equal((await authRow(r.body.id)).status, "APPROVED");
    });
  });

  describe("finding 2: VND-only accounts", () => {
    it("refuses a card linked to a foreign-currency account before any network call", async () => {
      await pg.query(`UPDATE accounts SET currency='USD' WHERE id='a3'`);
      try {
        const err = await expectHttpError(authorize({ pan: PAN_MC, expiry: "2812", amount_vnd: 1000 }, { cardId: "c3" }), 422);
        assert.equal(err.details.code, "ACCOUNT_CURRENCY");
        assert.equal(sim.calls.length, 0);
      } finally {
        await pg.query(`UPDATE accounts SET currency='VND' WHERE id='a3'`);
      }
    });

    it("the debit itself requires currency = 'VND' (account switched mid-flight -> reversed, no debit)", async () => {
      const before = await balance("a3");
      sim.handler = async (p) => {
        if (p === "/authorize") {
          await pg.query(`UPDATE accounts SET currency='USD' WHERE id='a3'`);
          return iso("00");
        }
        return revIso("00");
      };
      try {
        const r = await authorize({ pan: PAN_MC, expiry: "2812", amount_vnd: 1000 }, { cardId: "c3" });
        assert.equal(r.httpStatus, 402);
        assert.equal(r.body.status, "REVERSED");
        assert.equal((await authRow(r.body.id)).error, "ACCOUNT_CURRENCY");
        assert.equal(await balance("a3"), before);
      } finally {
        await pg.query(`UPDATE accounts SET currency='VND' WHERE id='a3'`);
      }
    });
  });

  describe("finding 3: strict Idempotency-Key, stored hashed", () => {
    it("rejects PAN-like and malformed keys before any query; stores only a hash", async () => {
      let queries = 0;
      const counting = { query: (...a) => { queries++; return db.query(...a); }, transaction: (...a) => { queries++; return db.transaction(...a); } };
      const svc = serviceWith(counting);
      const body = { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 };
      for (const key of [PAN_VISA, "4111-1111-1111-1111", `ord_${PAN_VISA}`, "short", "has space in it 123", "x".repeat(65), "", null]) {
        const err = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: key, body }).then(() => null, (e) => e);
        assert.ok(err && err.statusCode === 400, `key should be rejected`);
        responses.push(JSON.stringify({ message: err.message }));
        assert.ok(!String(err.message).includes(PAN_VISA.slice(0, 12)));
      }
      assert.equal(queries, 0);
      assert.equal(sim.calls.length, 0);
      const key = "order_ABCDEFGH-1234";
      const r = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: key, body });
      responses.push(JSON.stringify(r));
      assert.equal(r.httpStatus, 201);
      const row = await authRow(r.body.id);
      assert.equal(row.idempotency_key, hashIdempotencyKey(key));
      assert.notEqual(row.idempotency_key, key);
    });
  });

  describe("finding 5: only well-formed answers to this request decide", () => {
    const cases = [
      ["wrong MTI (0210)", () => iso("00", { mti: "0210" })],
      ["RRN not echoed", () => ({ ...iso("00"), json: { ...iso("00").json, fields: { 37: "ZZZZZZZZZZZZ" } } })],
      ["STAN not echoed", () => ({ ...iso("00"), json: { ...iso("00").json, fields: { 11: "999999" } } })],
      ["no fields at all", () => ({ ...iso("00"), noEcho: true })],
      ["HTTP 404", () => ({ status: 404, json: { error: "not found" } })],
      ["HTTP 409", () => ({ status: 409, json: { error: "conflict" } })],
      ["HTTP 429", () => ({ status: 429, json: {} })],
      ["HTTP 400 not in the simulator's error shape", () => ({ status: 400, json: { message: "bad", detail: 1 } })]
    ];
    for (const [name, answer] of cases) {
      it(`${name} -> unknown outcome -> reversal (504), never approved or plainly declined`, async () => {
        const before = await balance("a1");
        sim.handler = async (p) => (p === "/authorize" ? answer() : revIso("00"));
        const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 3100 });
        assert.equal(r.httpStatus, 504);
        assert.equal(r.body.status, "REVERSED");
        assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 1);
        assert.equal(await balance("a1"), before);
      });
    }

    it("a reversal answer with the wrong MTI is not an acknowledgement (retried)", async () => {
      sim.handler = async (p, _b, i) => {
        if (p === "/authorize") return { hang: true };
        return i === 0 ? { ...revIso("00"), json: { ...revIso("00").json, mti: "0110" } } : revIso("00");
      };
      const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 3200 });
      assert.equal(r.body.status, "REVERSED");
      assert.deepEqual(r.body.reversal, { attempts: 2, response_code: "00" });
    });

    it("reversal answered 12 (does not match the original) stops retrying -> REVERSAL_PENDING", async () => {
      sim.handler = async (p) => (p === "/authorize" ? { hang: true } : revIso("12"));
      const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 3300 });
      assert.equal(r.body.status, "REVERSAL_PENDING");
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 1);
    });
  });

  describe("finding 6: recoverCardAuthorizations", () => {
    beforeEach(closeOpenRows);

    it("PENDING + held + no local debit -> PAN-less reversal -> REVERSED; the key then replays", async () => {
      const { key, body, row } = await strandPending(4100);
      sim.calls.length = 0;
      sim.handler = async (p) => (p === "/status" ? statusAnswer("held", "00", 4100) : revIso("00"));
      const summary = await sweep();
      assert.deepEqual(summary, { scanned: 1, approved: 0, reversed: 1, declined: 0, error: 0, pending: 0, skipped: 0 });
      assert.deepEqual(sim.calls[0], { path: "/status", body: { rrn: row.rrn, stan: row.stan } });
      const rev = sim.calls.find((c) => c.path === "/reverse");
      assert.deepEqual(rev.body, {
        amount_minor: 4100, currency: "704", stan: row.stan, rrn: row.rrn,
        terminal_id: "NV000001", merchant_id: "NEOVIET360", original_stan: row.stan
      });
      assert.ok(!("pan" in rev.body));
      const after = await authRow(row.id);
      assert.equal(after.status, "REVERSED");
      assert.equal(after.http_status, 504);
      const replay = await authorize(body, { key });
      assert.equal(replay.replayed, true);
      assert.equal(replay.httpStatus, 504);
      assert.equal(replay.body.status, "REVERSED");
    });

    it("status reversed -> REVERSED without sending anything", async () => {
      const { row } = await strandPending(4200);
      sim.calls.length = 0;
      sim.handler = async () => statusAnswer("reversed", "00", 4200);
      const s = await sweep();
      assert.equal(s.reversed, 1);
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
      assert.equal((await authRow(row.id)).status, "REVERSED");
    });

    it("status declined -> DECLINED (402 replay with the decline message)", async () => {
      const { key, body, row } = await strandPending(4300);
      sim.handler = async () => statusAnswer("declined", "51", 4300);
      const s = await sweep();
      assert.equal(s.declined, 1);
      const after = await authRow(row.id);
      assert.equal(after.status, "DECLINED");
      assert.equal(after.response_code, "51");
      const replay = await authorize(body, { key });
      assert.equal(replay.httpStatus, 402);
      assert.equal(replay.body.message, DECLINE_MESSAGES["51"]);
    });

    it("status unknown -> ERROR (a PAN-less reversal poisons the RRN against late copies)", async () => {
      const { key, body, row } = await strandPending(4400);
      sim.calls.length = 0;
      sim.handler = async (p) => (p === "/status" ? statusAnswer("unknown", "", 0) : revIso("25"));
      const s = await sweep();
      assert.equal(s.error, 1);
      const rev = sim.calls.find((c) => c.path === "/reverse");
      assert.ok(rev && !("pan" in rev.body));
      const after = await authRow(row.id);
      assert.equal(after.status, "ERROR");
      assert.equal(after.error, "NOT_SEEN_BY_NETWORK");
      assert.equal((await authorize(body, { key })).httpStatus, 502);
    });

    it("held + local debit exists -> APPROVED (reconciled), no reversal", async () => {
      const { key, body, row } = await strandPending(4500);
      await pg.query(
        `INSERT INTO transactions (id, user_id, from_account_id, amount, currency, category, type, status, updated_at)
         VALUES ($1,'u1','a1',4500,'VND','CARD_PAYMENT','PAYMENT','COMPLETED',NOW())`,
        [txIdFor(row)]
      );
      sim.calls.length = 0;
      sim.handler = async () => statusAnswer("held", "00", 4500);
      const s = await sweep();
      assert.equal(s.approved, 1);
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
      const after = await authRow(row.id);
      assert.equal(after.status, "APPROVED");
      assert.equal(after.transaction_id, txIdFor(row));
      const replay = await authorize(body, { key });
      assert.equal(replay.httpStatus, 201);
      assert.equal(replay.body.approved, true);
    });

    it("REVERSAL_PENDING + held -> reversed by the sweeper; the original 504 response is kept", async () => {
      sim.handler = async (p) => (p === "/authorize" ? { hang: true } : { status: 500, json: {} });
      const key = crypto.randomUUID();
      const body = { pan: PAN_VISA, expiry: "2912", amount_vnd: 4600 };
      const first = await authorize(body, { key });
      assert.equal(first.body.status, "REVERSAL_PENDING");
      sim.handler = async (p) => (p === "/status" ? statusAnswer("held", "00", 4600) : revIso("00"));
      const s = await sweep();
      assert.equal(s.reversed, 1);
      const after = await authRow(first.body.id);
      assert.equal(after.status, "REVERSED");
      assert.equal(after.reversal_attempts, 4);
      const replay = await authorize(body, { key });
      assert.equal(replay.httpStatus, 504);
      assert.equal(replay.body.status, "REVERSED");
    });

    it("held but the reversal is still refused -> stays REVERSAL_PENDING for the next sweep", async () => {
      const { row } = await strandPending(4700);
      sim.handler = async (p) => (p === "/status" ? statusAnswer("held", "00", 4700) : revIso("12"));
      const s = await sweep();
      assert.equal(s.pending, 1);
      assert.equal((await authRow(row.id)).status, "REVERSAL_PENDING");
    });

    it("REVERSAL_PENDING answers carry the fixed message, whatever the cause; once REVERSED the replay says so", async () => {
      // Cause 1: authorization timeout, reversal never confirmed.
      sim.handler = async (p) => (p === "/authorize" ? { hang: true } : { status: 500, json: {} });
      const key = crypto.randomUUID();
      const body = { pan: PAN_VISA, expiry: "2912", amount_vnd: 4650 };
      const first = await authorize(body, { key });
      assert.equal(first.body.status, "REVERSAL_PENDING");
      assert.equal(first.body.message, REVERSAL_PENDING_MESSAGE);
      assert.doesNotMatch(first.body.message, /đã được hoàn/); // never claims a refund that is not confirmed
      const replay = await authorize(body, { key });
      assert.equal(replay.body.message, REVERSAL_PENDING_MESSAGE);
      // Still unconfirmed after a sweep: the same fixed text.
      sim.handler = async (p) => (p === "/status" ? statusAnswer("held", "00", 4650) : revIso("12"));
      assert.equal((await sweep()).pending, 1);
      assert.equal((await authorize(body, { key })).body.message, REVERSAL_PENDING_MESSAGE);
      // Settled: status code kept (504), message no longer says "not confirmed".
      sim.handler = async (p) => (p === "/status" ? statusAnswer("held", "00", 4650) : revIso("00"));
      assert.equal((await sweep()).reversed, 1);
      const settled = await authorize(body, { key });
      assert.equal(settled.httpStatus, 504);
      assert.equal(settled.body.status, "REVERSED");
      assert.notEqual(settled.body.message, REVERSAL_PENDING_MESSAGE);
      assert.match(settled.body.message, /hoàn \(reversal\)/);
    });

    it("status call failing or a mismatching amount leaves the row untouched", async () => {
      const { row } = await strandPending(4800);
      sim.handler = async () => ({ status: 500, json: {} });
      assert.equal((await sweep()).skipped, 1);
      sim.handler = async () => statusAnswer("held", "00", 999);
      assert.equal((await sweep()).skipped, 1);
      assert.equal((await authRow(row.id)).status, "PENDING");
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
    });

    it("is bounded: honours limit, and never sweeps rows younger than 60 s whatever olderThanMs says", async () => {
      await strandPending(4900);
      await strandPending(4901);
      sim.handler = async () => statusAnswer("reversed", "00", 4900);
      assert.equal(MIN_RECOVERY_AGE_MS, 60_000);
      for (const olderThanMs of [0, 1, 59_999, -5, "0"]) {
        assert.equal((await service.recoverCardAuthorizations({ olderThanMs })).scanned, 0);
      }
      await pg.query(`UPDATE card_authorizations SET updated_at = now() - interval '30 seconds' WHERE status='PENDING'`);
      assert.equal((await service.recoverCardAuthorizations({ olderThanMs: 0 })).scanned, 0);
      assert.equal(sim.calls.filter((c) => c.path === "/status").length, 0);
      const s = await sweep({ olderThanMs: 0, limit: 1 });
      assert.equal(s.scanned, 1);
    });
  });

  describe("finding 7: one request deadline", () => {
    it("issuer client (fake clock): stops reversals that no longer fit before the deadline", async () => {
      let nowMs = 1_000_000;
      let fetches = 0;
      const client = createIssuerClient({
        config: { ...issuer.config, timeoutMs: 10_000, reversalAttempts: 3, reversalBackoffMs: 0 },
        logger,
        now: () => nowMs,
        fetchImpl: async () => {
          fetches++;
          nowMs += 10_000; // every call uses its whole timeout
          return { status: 500, json: async () => ({}) };
        }
      });
      const deadline = nowMs + 22_000;
      const auth = await client.authorize({ pan: PAN_VISA, amountMinor: 1, stan: "000001", rrn: "ABCDEFGHIJKL", deadline });
      assert.equal(auth.outcome, "SERVER_ERROR");
      const rev = await client.reverse({ pan: PAN_VISA, amountMinor: 1, stan: "000001", rrn: "ABCDEFGHIJKL", deadline });
      assert.equal(rev.reversed, false);
      assert.equal(rev.deadlineExceeded, true);
      assert.equal(rev.attempts, 2);
      assert.equal(fetches, 3);
      // Nothing is sent at all once the deadline has passed.
      const late = await client.authorize({ pan: PAN_VISA, amountMinor: 1, stan: "000002", rrn: "ABCDEFGHIJKM", deadline });
      assert.equal(late.outcome, "DEADLINE");
      assert.equal(late.sent, false);
      assert.equal(fetches, 3);
    });

    it("service (real time, short budget): timeouts shrink to the deadline and the row is left REVERSAL_PENDING", async () => {
      sim.handler = async (p) => (p === "/authorize" ? { hang: true } : { hang: true });
      const svc = serviceWith(db, {
        issuerConfig: { timeoutMs: 300, reversalAttempts: 3 },
        service: { timing: { deadlineMs: 500, dbReserveMs: 50, minDbTxMs: 50, minNetworkMs: 50 } }
      });
      const t0 = Date.now();
      const r = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(), body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 5100 } });
      const elapsed = Date.now() - t0;
      responses.push(JSON.stringify(r));
      assert.equal(r.httpStatus, 504);
      assert.equal(r.body.status, "REVERSAL_PENDING");
      // Without the deadline: 300 ms authorize + 3 x 300 ms reversals = 1200 ms.
      assert.ok(sim.calls.filter((c) => c.path === "/reverse").length <= 2);
      assert.ok(elapsed < 1000, `took ${elapsed} ms`);
    });

    it("DB transactions get the remaining budget; the Prisma adapter bounds timeout + maxWait by it", async () => {
      const seen = [];
      const svc = serviceWith(flakyDb({ onTx: (o) => seen.push(o) }));
      const r = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(), body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 5200 } });
      responses.push(JSON.stringify(r));
      assert.equal(r.httpStatus, 201);
      assert.ok(seen.length >= 1);
      for (const o of seen) assert.ok(o.timeoutMs > 0 && o.timeoutMs <= 22_000);

      const calls = [];
      const executed = [];
      const fakePrisma = {
        $transaction: async (fn, options) => {
          calls.push(options);
          return fn({ $queryRawUnsafe: async () => [], $executeRawUnsafe: async (sql) => { executed.push(sql); return 0; } });
        }
      };
      const adapter = prismaDbAdapter(fakePrisma, { timeout: 15_000, maxWait: 10_000 });
      await adapter.transaction(async () => null, { timeoutMs: 3000 });
      await adapter.transaction(async () => null, { timeoutMs: 60_000 });
      await adapter.transaction(async () => null);
      assert.deepEqual(calls[0], { timeout: 2000, maxWait: 1000 });
      assert.ok(calls[0].timeout + calls[0].maxWait <= 3000);
      assert.deepEqual(calls[1], { timeout: 15_000, maxWait: 10_000 });
      assert.deepEqual(calls[2], { timeout: 15_000, maxWait: 10_000 });
      // The database itself stops a slow statement: SET LOCAL statement_timeout = the tx timeout.
      assert.deepEqual(executed, ["SET LOCAL statement_timeout = 2000", "SET LOCAL statement_timeout = 15000"]);
    });
  });
  // ------------------------------------------------------------ review round 2
  describe("r2 finding 1: recovery claims the row before any network call", () => {
    beforeEach(closeOpenRows);

    it("an approval arriving after the sweeper claimed the row cannot debit; the sweeper then reverses it", async () => {
      const before = await balance("a1");
      const txBefore = await txCount();
      let releaseStatus;
      const statusGate = new Promise((r) => (releaseStatus = r));
      let sweepPromise = null;
      // Long timeouts for both the request and the sweeper (they wait on each other).
      const svc = makeService({ timeoutMs: 3000 });
      sim.handler = async (p, b) => {
        if (p === "/authorize") {
          // The request is (artificially) old: the sweeper claims its row while the
          // network is still answering, and is itself held on its /status call.
          await pg.query(`UPDATE card_authorizations SET updated_at = now() - interval '10 minutes' WHERE rrn=$1`, [b.rrn]);
          sweepPromise = svc.recoverCardAuthorizations({});
          while (!sim.calls.some((c) => c.path === "/status")) await new Promise((r) => setTimeout(r, 5));
          const claimed = (await pg.query(`SELECT status, recovery_token FROM card_authorizations WHERE rrn=$1`, [b.rrn])).rows[0];
          assert.equal(claimed.status, "RECOVERING");
          assert.ok(claimed.recovery_token);
          return iso("00");
        }
        if (p === "/status") {
          await statusGate;
          return statusAnswer("held", "00", 6100);
        }
        return revIso("00");
      };
      const key = crypto.randomUUID();
      const body = { pan: PAN_VISA, expiry: "2912", amount_vnd: 6100 };
      const err = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: key, body }).then(() => null, (e) => e);
      // The approval could not commit (row no longer PENDING) and was not reversed by
      // the request either: the sweeper owns the row.
      assert.ok(err && err.statusCode === 409, `expected 409, got ${err && err.statusCode}`);
      responses.push(JSON.stringify({ message: err.message }));
      assert.equal(await balance("a1"), before);
      assert.equal(await txCount(), txBefore);
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
      releaseStatus();
      const summary = await sweepPromise;
      assert.equal(summary.reversed, 1);
      const revs = sim.calls.filter((c) => c.path === "/reverse");
      assert.equal(revs.length, 1);
      assert.ok(!("pan" in revs[0].body));
      const row = (await pg.query(`SELECT * FROM card_authorizations WHERE idempotency_key=$1`, [hashIdempotencyKey(key)])).rows[0];
      assert.equal(row.status, "REVERSED");
      assert.equal(row.recovery_token, null);
      assert.equal(await balance("a1"), before);
      assert.equal(await txCount(), txBefore);
      const replay = await authorize(body, { key });
      assert.equal(replay.httpStatus, 504);
      assert.equal(replay.body.status, "REVERSED");
    });

    it("an approval committed first is never claimed, never queried and never reversed", async () => {
      const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 6200 });
      assert.equal(r.httpStatus, 201);
      await pg.query(`UPDATE card_authorizations SET updated_at = now() - interval '1 hour' WHERE id=$1`, [r.body.id]);
      sim.calls.length = 0;
      sim.handler = async (p) => (p === "/status" ? statusAnswer("held", "00", 6200) : revIso("00"));
      const s = await sweep();
      assert.equal(s.scanned, 0);
      assert.equal(sim.calls.length, 0);
      assert.equal((await authRow(r.body.id)).status, "APPROVED");
    });

    it("a live lease is never stolen; an expired one (sweeper killed) is taken over and settled", async () => {
      const { row } = await strandPending(6300);
      await pg.query(
        `UPDATE card_authorizations SET status='RECOVERING', recovery_token='rcv_other', recovery_prev_status='PENDING',
                recovery_lease_until = now() + interval '5 minutes' WHERE id=$1`,
        [row.id]
      );
      const before = await balance("a1");
      sim.calls.length = 0;
      const s = await sweep();
      assert.equal(s.scanned, 0);
      assert.equal(sim.calls.length, 0);
      assert.equal((await authRow(row.id)).status, "RECOVERING");
      // A lease that expired (sweeper killed) is taken over and settled.
      await pg.query(`UPDATE card_authorizations SET recovery_lease_until = now() - interval '1 second' WHERE id=$1`, [row.id]);
      sim.handler = async () => statusAnswer("reversed", "00", 6300);
      const s2 = await sweep();
      assert.equal(s2.scanned, 1);
      assert.equal(s2.reversed, 1);
      const after = await authRow(row.id);
      assert.equal(after.status, "REVERSED");
      assert.equal(after.recovery_token, null);
      assert.equal(await balance("a1"), before);
    });

    it("a sweeper that lost its lease cannot write its result", async () => {
      const { row } = await strandPending(6400);
      sim.handler = async (p) => {
        if (p === "/status") {
          // Another sweeper took the row over meanwhile.
          await pg.query(`UPDATE card_authorizations SET recovery_token='rcv_other' WHERE id=$1`, [row.id]);
          return statusAnswer("reversed", "00", 6400);
        }
        return revIso("00");
      };
      const s = await sweep();
      assert.equal(s.reversed, 0);
      assert.equal(s.skipped, 1);
      const after = await authRow(row.id);
      assert.equal(after.status, "RECOVERING");
      assert.equal(after.recovery_token, "rcv_other");
      // Same for a row that already has a stored response (REVERSAL_PENDING, 504).
      await closeOpenRows();
      sim.handler = async (p) => (p === "/authorize" ? { hang: true } : { status: 500, json: {} });
      const first = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 6450 });
      assert.equal(first.body.status, "REVERSAL_PENDING");
      sim.handler = async (p) => {
        if (p === "/status") {
          await pg.query(`UPDATE card_authorizations SET recovery_token='rcv_other' WHERE id=$1`, [first.body.id]);
          return statusAnswer("reversed", "00", 6450);
        }
        return revIso("00");
      };
      const s2 = await sweep();
      assert.equal(s2.reversed, 0);
      assert.equal(s2.skipped, 1);
      assert.equal((await authRow(first.body.id)).status, "RECOVERING");
    });

    it("rows the sweep could not settle get their previous status back", async () => {
      const { row } = await strandPending(6500);
      sim.handler = async () => ({ status: 503, json: {} });
      const s = await sweep();
      assert.equal(s.skipped, 1);
      const after = await authRow(row.id);
      assert.equal(after.status, "PENDING");
      assert.equal(after.recovery_token, null);
      assert.equal(after.recovery_prev_status, null);
    });
  });

  describe("r2 finding 2: status unknown settles only on a confirmed reversal", () => {
    beforeEach(closeOpenRows);
    const unknownAnswer = () => ({ status: 200, json: { state: "unknown" } });

    it("unknown + reversal 25 -> ERROR (RRN recorded by the network)", async () => {
      const { row } = await strandPending(6600);
      sim.handler = async (p) => (p === "/status" ? unknownAnswer() : revIso("25"));
      assert.equal((await sweep()).error, 1);
      const after = await authRow(row.id);
      assert.equal(after.status, "ERROR");
      assert.equal(after.reversal_response_code, "25");
    });

    it("unknown + reversal 00 (the authorization landed meanwhile and was released) -> REVERSED", async () => {
      const { row } = await strandPending(6700);
      sim.handler = async (p) => (p === "/status" ? unknownAnswer() : revIso("00"));
      assert.equal((await sweep()).reversed, 1);
      assert.equal((await authRow(row.id)).status, "REVERSED");
    });

    it("unknown + reversal not acknowledged -> REVERSAL_PENDING, settled by the next sweep", async () => {
      const { key, body, row } = await strandPending(6800);
      sim.handler = async (p) => (p === "/status" ? unknownAnswer() : { status: 500, json: {} });
      const s1 = await sweep();
      assert.equal(s1.pending, 1);
      assert.equal(s1.error, 0);
      let after = await authRow(row.id);
      assert.equal(after.status, "REVERSAL_PENDING");
      assert.equal(after.reversal_attempts, 3);
      await expectHttpError(authorize(body, { key }), 409);
      sim.handler = async (p) => (p === "/status" ? unknownAnswer() : revIso("25"));
      const s2 = await sweep();
      assert.equal(s2.error, 1);
      after = await authRow(row.id);
      assert.equal(after.status, "ERROR");
      assert.equal((await authorize(body, { key })).httpStatus, 502);
    });

    it("unknown + reversal answered 12 -> REVERSAL_PENDING (never ERROR)", async () => {
      const { row } = await strandPending(6900);
      sim.handler = async (p) => (p === "/status" ? unknownAnswer() : revIso("12"));
      assert.equal((await sweep()).pending, 1);
      assert.equal((await authRow(row.id)).status, "REVERSAL_PENDING");
    });

    it("unknown + no time left to send the reversal -> REVERSAL_PENDING (never ERROR)", async () => {
      const { row } = await strandPending(7000);
      const stub = {
        enabled: true,
        now: Date.now,
        authorize: async () => { throw new Error("not used"); },
        status: async () => ({ outcome: "RESPONSE", state: "unknown", detail: null, responseCode: null, amountMinor: null, currency: null }),
        reverse: async () => ({ reversed: false, responseCode: null, attempts: 0, deadlineExceeded: true })
      };
      const svc = createCardAuthService({ db, issuer: stub, logger });
      assert.equal((await sweep({}, svc)).pending, 1);
      const after = await authRow(row.id);
      assert.equal(after.status, "REVERSAL_PENDING");
      assert.equal(after.reversal_attempts, 0);
    });

    it("unknown with detail stan_mismatch is left for manual reconciliation (no reversal)", async () => {
      const { row } = await strandPending(7100);
      sim.calls.length = 0;
      sim.handler = async () => ({ status: 200, json: { state: "unknown", detail: "stan_mismatch" } });
      assert.equal((await sweep()).skipped, 1);
      assert.equal((await authRow(row.id)).status, "PENDING");
      assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
    });
  });

  describe("r2 finding 3: /status answers must match the local row", () => {
    beforeEach(closeOpenRows);
    const held = (amount, extra = {}) => ({ status: 200, json: { state: "held", response_code: "00", amount_minor: amount, currency: "704", ...extra } });
    const cases = [
      ["rrn omitted", () => held(7200, { rrn: undefined })],
      ["stan omitted", () => held(7200, { stan: undefined })],
      ["another rrn", () => held(7200, { rrn: "ZZZZZZZZZZZZ" })],
      ["another stan", () => held(7200, { stan: "999999" })],
      ["amount omitted", () => held(7200, { amount_minor: undefined })],
      ["amount differs", () => held(7201)],
      ["currency omitted", () => held(7200, { currency: undefined })],
      ["currency differs", () => held(7200, { currency: "840" })],
      ["held with a non-00 code", () => held(7200, { response_code: "05" })],
      ["held without a code", () => held(7200, { response_code: undefined })],
      ["declined with code 00", () => held(7200, { state: "declined" })],
      ["unknown state name", () => held(7200, { state: "approved" })]
    ];
    for (const [name, answer] of cases) {
      it(`${name} -> row untouched (back to PENDING), nothing reversed`, async () => {
        const { row } = await strandPending(7200);
        sim.calls.length = 0;
        sim.handler = async () => answer();
        const s = await sweep();
        assert.equal(s.skipped, 1);
        const after = await authRow(row.id);
        assert.equal(after.status, "PENDING");
        assert.equal(after.recovery_token, null);
        assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 0);
      });
    }

    it("the client reports the mismatch as INVALID_RESPONSE with the reason", async () => {
      sim.handler = async () => held(1, { stan: "000009" });
      const st = await issuer.status({ rrn: "ABCDEFGHIJKL", stan: "000001" });
      assert.equal(st.outcome, "INVALID_RESPONSE");
      assert.equal(st.problem, "STAN");
      sim.handler = async () => ({ status: 200, json: { state: "unknown", detail: "reversal_received_first" } });
      const ok = await issuer.status({ rrn: "ABCDEFGHIJKL", stan: "000001" });
      assert.equal(ok.outcome, "RESPONSE");
      assert.equal(ok.state, "unknown");
      assert.equal(ok.detail, "reversal_received_first");
    });
  });

  describe("r2 finding 5: the deadline starts at request entry and bounds every DB call", () => {
    // A database whose every statement takes `delayMs`; like Prisma with
    // timeout/statement_timeout, a statement that would outlive opts.timeoutMs fails
    // with a timeout error at that point.
    function slowDb(delayMs, { hang = false } = {}) {
      const seen = [];
      const bounded = (opts, work) => {
        seen.push(opts && opts.timeoutMs);
        return new Promise((resolve, reject) => {
          const limit = opts && Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : Infinity;
          const timer = setTimeout(() => reject(Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" })), Math.min(limit, 60_000));
          if (hang) return;
          setTimeout(() => {
            if (delayMs >= limit) return;
            clearTimeout(timer);
            Promise.resolve().then(work).then(resolve, reject);
          }, delayMs);
        });
      };
      return {
        seen,
        query: (sql, params, opts) => bounded(opts, () => db.query(sql, params)),
        transaction: (fn, opts) => bounded(opts, () => db.transaction(fn))
      };
    }

    it("slow DB before the network call -> 503 CARD_AUTH_DEADLINE, nothing sent, nothing written", async () => {
      const slow = slowDb(400);
      const svc = serviceWith(slow, { service: { timing: { deadlineMs: 1000, dbReserveMs: 100, minDbTxMs: 50, minNetworkMs: 200 } } });
      const key = crypto.randomUUID();
      const t0 = Date.now();
      const err = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: key, body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 7300 } }).then(() => null, (e) => e);
      const elapsed = Date.now() - t0;
      assert.ok(err && err.statusCode === 503, `expected 503, got ${err && err.statusCode}`);
      assert.equal(err.details.code, "CARD_AUTH_DEADLINE");
      responses.push(JSON.stringify({ message: err.message }));
      assert.equal(sim.calls.length, 0);
      assert.ok(elapsed < 1200, `took ${elapsed} ms`);
      const rows = await pg.query(`SELECT 1 FROM card_authorizations WHERE idempotency_key=$1`, [hashIdempotencyKey(key)]);
      assert.equal(rows.rows.length, 0);
      for (const ms of slow.seen) assert.ok(ms > 0 && ms <= 1000, `query budget ${ms}`);
    });

    it("a hanging DB statement is cut at the remaining budget -> 503, never past the deadline", async () => {
      const slow = slowDb(0, { hang: true });
      const svc = serviceWith(slow, { service: { timing: { deadlineMs: 600, dbReserveMs: 100, minDbTxMs: 50, minNetworkMs: 100 } } });
      const t0 = Date.now();
      const err = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(), body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 7400 } }).then(() => null, (e) => e);
      const elapsed = Date.now() - t0;
      assert.ok(err && err.statusCode === 503);
      assert.equal(err.details.code, "CARD_AUTH_DEADLINE");
      assert.ok(elapsed < 800, `took ${elapsed} ms`);
      assert.equal(sim.calls.length, 0);
    });

    it("time already spent before the service (auth middleware) counts: startedAt near the deadline -> 503, no query", async () => {
      let queries = 0;
      const counting = { query: (...a) => { queries++; return db.query(...a); }, transaction: (...a) => { queries++; return db.transaction(...a); } };
      const svc = serviceWith(counting);
      const err = await svc.authorize({
        userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(),
        body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 7500 },
        startedAt: Date.now() - 21_500
      }).then(() => null, (e) => e);
      assert.ok(err && err.statusCode === 503);
      assert.equal(err.details.code, "CARD_AUTH_DEADLINE");
      assert.equal(queries, 0);
      assert.equal(sim.calls.length, 0);
      // With 19 s used, the lookups still run but there is no room for the network call.
      const err2 = await svc.authorize({
        userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(),
        body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 7500 },
        startedAt: Date.now() - 19_000
      }).then(() => null, (e) => e);
      assert.ok(err2 && err2.statusCode === 503);
      assert.equal(sim.calls.length, 0);
    });

    it("every DB call of a normal authorization carries a budget within the deadline", async () => {
      const seen = [];
      const recording = {
        query: (sql, params, opts) => { seen.push(opts && opts.timeoutMs); return db.query(sql, params); },
        transaction: (fn, opts) => { seen.push(opts && opts.timeoutMs); return db.transaction(fn); }
      };
      const svc = serviceWith(recording);
      const r = await svc.authorize({ userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(), body: { pan: PAN_VISA, expiry: "2912", amount_vnd: 7600 } });
      responses.push(JSON.stringify(r));
      assert.equal(r.httpStatus, 201);
      assert.ok(seen.length >= 4);
      for (const ms of seen) assert.ok(Number.isFinite(ms) && ms > 0 && ms <= 22_000, `budget ${ms}`);
    });

    it("the Prisma adapter runs a bounded single query in a transaction with statement_timeout", async () => {
      const calls = [];
      const executed = [];
      let plain = 0;
      const fakePrisma = {
        $queryRawUnsafe: async () => { plain++; return []; },
        $transaction: async (fn, options) => {
          calls.push(options);
          return fn({ $queryRawUnsafe: async () => [{ ok: 1 }], $executeRawUnsafe: async (sql) => { executed.push(sql); return 0; } });
        }
      };
      const adapter = prismaDbAdapter(fakePrisma, { timeout: 15_000, maxWait: 10_000 });
      assert.deepEqual(await adapter.query("SELECT 1", [], { timeoutMs: 900 }), [{ ok: 1 }]);
      assert.deepEqual(calls[0], { timeout: 600, maxWait: 300 });
      assert.deepEqual(executed, ["SET LOCAL statement_timeout = 600"]);
      await adapter.query("SELECT 1", []);
      assert.equal(plain, 1);
    });

    it("recovery queries are bounded too", async () => {
      await closeOpenRows();
      const seen = [];
      const recording = {
        query: (sql, params, opts) => { seen.push(opts && opts.timeoutMs); return db.query(sql, params); },
        transaction: (fn, opts) => { seen.push(opts && opts.timeoutMs); return db.transaction(fn); }
      };
      await strandPending(7700);
      sim.handler = async (p) => (p === "/status" ? statusAnswer("held", "00", 7700) : revIso("00"));
      const svc = serviceWith(recording);
      const s = await sweep({ budgetMs: 5000 }, svc);
      assert.equal(s.reversed, 1);
      assert.ok(seen.length >= 3);
      for (const ms of seen) assert.ok(Number.isFinite(ms) && ms > 0 && ms <= 5000, `budget ${ms}`);
    });
  });

  describe("r2 finding 6: an ISO answer must be consistent with itself and the request", () => {
    const withFields = (rc, fields, extra = {}) => () => ({ ...iso(rc, extra), json: { ...iso(rc, extra).json, fields } });
    const cases = [
      ["response_code 00 but field 39 = 05", withFields("00", { 39: "05" })],
      ["response_code 00 but field 39 missing", withFields("00", { 39: undefined })],
      ["response_code 00 but approved = false", () => iso("00", { approved: false })],
      ["response_code 00 but approved missing", () => iso("00", { approved: undefined })],
      ["decline 51 but approved = true", () => iso("51", { approved: true })],
      ["field 4 (amount) differs", withFields("00", { 4: "000000000001" })],
      ["field 4 (amount) missing", withFields("00", { 4: undefined })],
      ["field 49 (currency) differs", withFields("00", { 49: "840" })],
      ["field 49 (currency) missing", withFields("00", { 49: undefined })],
      ["MTI 0110 missing", () => iso("00", { mti: undefined })]
    ];
    for (const [name, answer] of cases) {
      it(`${name} -> unknown outcome -> reversal, no debit`, async () => {
        const before = await balance("a1");
        const txBefore = await txCount();
        sim.handler = async (p) => (p === "/authorize" ? answer() : revIso("00"));
        const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 7800 });
        assert.equal(r.httpStatus, 504);
        assert.equal(r.body.status, "REVERSED");
        assert.equal(r.body.approved, false);
        assert.equal(sim.calls.filter((c) => c.path === "/reverse").length, 1);
        assert.equal(await balance("a1"), before);
        assert.equal(await txCount(), txBefore);
      });
    }

    const revCases = [
      ["field 39 disagrees", () => ({ ...revIso("00"), json: { ...revIso("00").json, fields: { 39: "91" } } })],
      ["RRN not echoed", () => ({ ...revIso("00"), json: { ...revIso("00").json, fields: { 37: "ZZZZZZZZZZZZ" } } })],
      ["STAN not echoed", () => ({ ...revIso("00"), json: { ...revIso("00").json, fields: { 11: "999999" } } })],
      ["wrong MTI 0110", () => ({ ...revIso("00"), json: { ...revIso("00").json, mti: "0110" } })]
    ];
    for (const [name, answer] of revCases) {
      it(`reversal answer: ${name} -> not an acknowledgement (retried)`, async () => {
        sim.handler = async (p, _b, i) => {
          if (p === "/authorize") return { hang: true };
          return i === 0 ? answer() : revIso("00");
        };
        const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 7900 });
        assert.equal(r.body.status, "REVERSED");
        assert.deepEqual(r.body.reversal, { attempts: 2, response_code: "00" });
      });
    }

    it("the gateway's real shape (all echoed fields, approved flag) is accepted", async () => {
      const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 8000 });
      assert.equal(r.httpStatus, 201);
      assert.equal(r.body.status, "APPROVED");
    });
  });
});

// ---------------------------------------------------------------- HTTP route
// ---------------------------------------------------------------- review round 3
describe("card authorization review round 3", () => {
  async function closeOpen() {
    await pg.query(`UPDATE card_authorizations SET status='ERROR', http_status=COALESCE(http_status,500),
                            recovery_token=NULL, recovery_lease_until=NULL, recovery_prev_status=NULL
                     WHERE status IN ('PENDING','REVERSAL_PENDING','RECOVERING')`);
  }

  // A db adapter that pauses ONE request right after the statement matching `pattern`
  // returned, until `release()` is called: lets a test interleave two requests.
  function pausingDb(pattern) {
    let release;
    const gate = new Promise((r) => (release = r));
    let reached;
    const atPause = new Promise((r) => (reached = r));
    let used = false;
    return {
      release: () => release(),
      atPause,
      query: async (sql, params, opts) => {
        const rows = await db.query(sql, params, opts);
        if (!used && pattern.test(sql)) {
          used = true;
          reached();
          await gate;
        }
        return rows;
      },
      transaction: (fn, opts) => db.transaction(fn, opts)
    };
  }

  describe("r3 finding 1: the Idempotency-Key is claimed before the balance/limit pre-checks", () => {
    beforeEach(async () => {
      await closeOpen();
      // Just enough for ONE payment of 60 000.
      await pg.query(`UPDATE accounts SET balance=100000 WHERE id='a3'`);
      await pg.query(`UPDATE cards SET limit_amount=0, spent=0 WHERE id='c3'`);
    });

    async function race(pattern) {
      const key = crypto.randomUUID();
      const body = { pan: PAN_MC, expiry: "2812", amount_vnd: 60000 };
      const gated = pausingDb(pattern);
      const loserSvc = createCardAuthService({ db: gated, issuer, logger });
      const loser = loserSvc.authorize({ userId: "u1", cardId: "c3", idempotencyKey: key, body });
      await gated.atPause;
      const winner = await authorize(body, { cardId: "c3", key });
      gated.release();
      const lost = await loser;
      responses.push(JSON.stringify(lost));
      return { winner, lost };
    }

    it("the loser missed the key, then the winner debited: the loser replays 201 (never 402)", async () => {
      const { winner, lost } = await race(/idempotency_key = \$2/);
      assert.equal(winner.httpStatus, 201);
      assert.equal(lost.httpStatus, 201);
      assert.equal(lost.replayed, true);
      assert.deepEqual(lost.body, winner.body);
      assert.equal(await balance("a3"), 40000);
      assert.equal(sim.calls.filter((c) => c.path === "/authorize").length, 1);
    });

    it("the loser read the balance before the winner debited: still a replay of the winner", async () => {
      const { winner, lost } = await race(/FROM cards c JOIN accounts/);
      assert.equal(winner.httpStatus, 201);
      assert.equal(lost.httpStatus, 201);
      assert.equal(lost.replayed, true);
      assert.equal(lost.body.id, winner.body.id);
      assert.equal(await balance("a3"), 40000);
      assert.equal(sim.calls.filter((c) => c.path === "/authorize").length, 1);
    });

    it("the winner still in flight: the loser gets 409, then a retry replays the approval", async () => {
      const key = crypto.randomUUID();
      const body = { pan: PAN_MC, expiry: "2812", amount_vnd: 60000 };
      let releaseNet;
      const net = new Promise((r) => (releaseNet = r));
      sim.handler = async (p) => {
        if (p === "/authorize") await net;
        return p === "/authorize" ? iso("00") : revIso("00");
      };
      service = makeService({ timeoutMs: 5000 });
      const gated = pausingDb(/idempotency_key = \$2/);
      const loserSvc = createCardAuthService({ db: gated, issuer, logger });
      const loser = loserSvc.authorize({ userId: "u1", cardId: "c3", idempotencyKey: key, body }).then(() => null, (e) => e);
      await gated.atPause;
      const winner = authorize(body, { cardId: "c3", key });
      while (!sim.calls.some((c) => c.path === "/authorize" && c.body.amount_minor === 60000)) {
        await new Promise((r) => setTimeout(r, 5));
      }
      gated.release();
      const err = await loser;
      assert.ok(err, "expected the loser to be refused");
      assert.equal(err.statusCode, 409);
      releaseNet();
      assert.equal((await winner).httpStatus, 201);
      const retry = await authorize(body, { cardId: "c3", key });
      assert.equal(retry.replayed, true);
      assert.equal(retry.httpStatus, 201);
      assert.equal(await balance("a3"), 40000);
    });

    it("a stored pre-check refusal replays as 402 even after the balance was topped up", async () => {
      const key = crypto.randomUUID();
      const body = { pan: PAN_MC, expiry: "2812", amount_vnd: 150000 };
      const r1 = await authorize(body, { cardId: "c3", key });
      assert.equal(r1.httpStatus, 402);
      await pg.query(`UPDATE accounts SET balance=1000000 WHERE id='a3'`);
      const r2 = await authorize(body, { cardId: "c3", key });
      assert.equal(r2.httpStatus, 402);
      assert.equal(r2.replayed, true);
      assert.equal(sim.calls.length, 0);
      await pg.query(`UPDATE accounts SET balance=100000 WHERE id='a3'`);
    });
  });

  describe("r3 finding 3: card numbers hidden behind separators in the description", () => {
    const { containsCardNumberLike } = require("../../neoviet360-backend/src/cards/cardAuth.service");
    const spaced = (pan) => pan.replace(/(\d{4})(?=\d)/g, "$1 ");
    const dashed = (pan) => pan.replace(/(\d{4})(?=\d)/g, "$1-");
    const dotted = (pan) => pan.replace(/(\d{4})(?=\d)/g, "$1.");
    const fullWidth = (pan) => pan.replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d)));
    const variants = [
      ["spaces", spaced(PAN_VISA)],
      ["dashes", dashed(PAN_MC)],
      ["dots", dotted(PAN_VISA)],
      ["mixed / and _", "4111/1111_1111.1111"],
      ["zero-width spaces", PAN_MC.split("").join("\u200b")],
      ["full-width digits", fullWidth(PAN_VISA)],
      ["not Luhn-valid, 13 digits", "1234 5678 9012 3"]
    ];

    for (const [name, value] of variants) {
      it(`refuses a description carrying a card number with ${name}; nothing stored or hashed`, async () => {
        const before = (await pg.query(`SELECT count(*)::int AS n FROM card_authorizations`)).rows[0].n;
        const txBefore = await txCount();
        const err = await expectHttpError(
          authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 1000, description: `Thanh toan ${value}` }),
          400
        );
        assert.equal(err.message, "description must not contain card numbers");
        assert.ok(!err.message.includes(value));
        assert.equal((await pg.query(`SELECT count(*)::int AS n FROM card_authorizations`)).rows[0].n, before);
        assert.equal(await txCount(), txBefore);
        assert.equal(sim.calls.length, 0);
      });
    }

    it("the check itself: separators and Unicode folding, short numbers allowed", () => {
      for (const [, value] of variants) assert.equal(containsCardNumberLike(value), true, value);
      assert.equal(containsCardNumberLike("Hoa don 2026-12 so 4471"), false);
      assert.equal(containsCardNumberLike("Ca phe x2"), false);
      assert.equal(containsCardNumberLike("Ref 1234-5678-901"), false); // 11 digits
    });

    it("an ordinary description is stored on the Transaction as sent (trimmed)", async () => {
      const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 1000, description: "  Hoa don 2026-12 so 4471 " });
      assert.equal(r.httpStatus, 201);
      const tx = (await pg.query(`SELECT description FROM transactions WHERE id=$1`, [r.body.transaction_id])).rows[0];
      assert.equal(tx.description, "Hoa don 2026-12 so 4471");
    });
  });

  describe("r3 finding 4: reversals repeat the original terminal and merchant ids", () => {
    beforeEach(closeOpen);

    const ORIGINAL = { terminalId: "NVTERM01", merchantId: "NEOVIET-SHOP-A" };
    const CHANGED = { terminalId: "NVTERM99", merchantId: "NEOVIET-SHOP-Z" };

    // Like the gateway: a reversal whose terminal/merchant differ from the original is refused with 12.
    function simRemembering() {
      const originals = new Map();
      sim.handler = async (p, b) => {
        if (p === "/authorize") {
          originals.set(b.rrn, { t: b.terminal_id, m: b.merchant_id, amount: b.amount_minor });
          return iso("00");
        }
        if (p === "/status") {
          const held = originals.get(b.rrn);
          return { status: 200, json: { state: "held", response_code: "00", amount_minor: held ? held.amount : 1, currency: "704" } };
        }
        const o = originals.get(b.rrn);
        return revIso(o && o.t === b.terminal_id && o.m === b.merchant_id ? "00" : "12");
      };
      return originals;
    }

    async function strand(cfg, amount) {
      makeService(cfg);
      const failingTx = { query: db.query, transaction: async () => { throw Object.assign(new Error("Connection terminated unexpectedly"), { code: "ECONNRESET" }); } };
      const svc = createCardAuthService({ db: failingTx, issuer, logger });
      const err = await svc.authorize({
        userId: "u1", cardId: "c1", idempotencyKey: crypto.randomUUID(), body: { pan: PAN_VISA, expiry: "2912", amount_vnd: amount }
      }).then(() => null, (e) => e);
      assert.equal(err && err.statusCode, 503);
      responses.push(JSON.stringify({ message: err.message, details: err.details }));
      return authRow(err.details.id);
    }

    async function sweepWith(cfg) {
      await pg.query(`UPDATE card_authorizations SET updated_at = now() - interval '10 minutes'
                       WHERE status IN ('PENDING','REVERSAL_PENDING')`);
      return makeAndRecover(cfg);
    }
    function makeAndRecover(cfg) {
      makeService(cfg);
      return createCardAuthService({ db, issuer, logger }).recoverCardAuthorizations({});
    }

    it("the PENDING row stores the ids it was sent with", async () => {
      const originals = simRemembering();
      const row = await strand(ORIGINAL, 5100);
      assert.equal(row.terminal_id, ORIGINAL.terminalId);
      assert.equal(row.merchant_id, ORIGINAL.merchantId);
      assert.deepEqual(originals.get(row.rrn), { t: ORIGINAL.terminalId, m: ORIGINAL.merchantId, amount: 5100 });
    });

    it("config changed between authorize and recovery: the sweeper reverses with the stored ids -> REVERSED", async () => {
      simRemembering();
      const row = await strand(ORIGINAL, 5200);
      sim.calls.length = 0;
      const summary = await sweepWith(CHANGED);
      assert.equal(summary.reversed, 1);
      const rev = sim.calls.find((c) => c.path === "/reverse");
      assert.equal(rev.body.terminal_id, ORIGINAL.terminalId);
      assert.equal(rev.body.merchant_id, ORIGINAL.merchantId);
      assert.ok(!("pan" in rev.body), "PAN-less reversal omits the pan key");
      assert.equal((await authRow(row.id)).status, "REVERSED");
    });

    it("a request-time reversal (timeout) also uses the stored ids", async () => {
      service = makeService(ORIGINAL);
      sim.handler = async (p) => (p === "/authorize" ? { hang: true } : revIso("00"));
      const r = await authorize({ pan: PAN_VISA, expiry: "2912", amount_vnd: 5300 });
      assert.equal(r.body.status, "REVERSED");
      const rev = sim.calls.find((c) => c.path === "/reverse");
      assert.equal(rev.body.terminal_id, ORIGINAL.terminalId);
      assert.equal(rev.body.merchant_id, ORIGINAL.merchantId);
    });

    it("legacy rows without stored ids fall back to the current config, and say so in the log", async () => {
      simRemembering();
      const row = await strand(ORIGINAL, 5400);
      await pg.query(`UPDATE card_authorizations SET terminal_id=NULL, merchant_id=NULL WHERE id=$1`, [row.id]);
      const mark = captured.length;
      sim.calls.length = 0;
      await sweepWith(CHANGED);
      const rev = sim.calls.find((c) => c.path === "/reverse");
      assert.equal(rev.body.terminal_id, CHANGED.terminalId);
      assert.ok(captured.slice(mark).some((l) => l.includes("no stored terminal/merchant id")));
      // The network refused (12): the hold is kept open for the next sweep, never closed.
      assert.equal((await authRow(row.id)).status, "REVERSAL_PENDING");
    });
  });
});

describe("POST /api/cards/:id/authorize (Express)", () => {
  let server;
  let prisma;
  let controller;
  const saved = {};
  const token = (sub) =>
    jwt.sign({ typ: "access", sub, email: `${sub}@t`, name: sub }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

  function post(pathname, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          path: pathname,
          method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), ...headers }
        },
        (res) => {
          let raw = "";
          res.on("data", (c) => (raw += c));
          res.on("end", () => {
            responses.push(raw);
            resolve({ status: res.statusCode, headers: res.headers, json: raw ? JSON.parse(raw) : null });
          });
        }
      );
      req.on("error", reject);
      req.end(payload);
    });
  }

  before(async () => {
    prisma = require("../../neoviet360-backend/src/config/prisma");
    controller = require("../../neoviet360-backend/src/controllers/cardAuth.controller");
    saved.$queryRaw = prisma.$queryRaw;
    saved.userFindUnique = prisma.user.findUnique;
    saved.$transaction = prisma.$transaction;
    prisma.$queryRaw = async () => [{ "?column?": 1 }];
    // The card route's guard looks the user up in a bounded interactive transaction.
    prisma.$transaction = async (fn) => fn({
      $executeRawUnsafe: async () => 0,
      user: { findUnique: (args) => prisma.user.findUnique(args) }
    });
    prisma.user.findUnique = async ({ where }) => ({ id: where.id, email: `${where.id}@t`, name: where.id });
    require("../../neoviet360-backend/src/utils/dbHealth").resetDbHealthCache();
    const app = require("../../neoviet360-backend/src/app");
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
  });

  after(async () => {
    controller._setCardAuthServiceForTests(null);
    prisma.$queryRaw = saved.$queryRaw;
    prisma.user.findUnique = saved.userFindUnique;
    prisma.$transaction = saved.$transaction;
    require("../../neoviet360-backend/src/utils/dbHealth").resetDbHealthCache();
    if (server) await new Promise((r) => server.close(r));
  });

  it("answers 503 'card network unavailable' when ISO8583_SIM_URL is unset", async () => {
    controller._setCardAuthServiceForTests(null);
    const r = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
      Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": crypto.randomUUID()
    });
    assert.equal(r.status, 503);
    assert.equal(r.json.message, "card network unavailable");
  });

  it("requires a bearer token and an Idempotency-Key", async () => {
    controller._setCardAuthServiceForTests(service);
    const noAuth = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 });
    assert.equal(noAuth.status, 401);
    const noKey = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
      Authorization: `Bearer ${token("u1")}`
    });
    assert.equal(noKey.status, 400);
    assert.equal(sim.calls.length, 0);
  });

  it("approves, replays with Idempotency-Replayed, 422 on changed body, 404 on a foreign card", async () => {
    controller._setCardAuthServiceForTests(service);
    const key = crypto.randomUUID();
    const headers = { Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": key };
    const before = await balance("a1");
    const r1 = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 12345 }, headers);
    assert.equal(r1.status, 201);
    assert.equal(r1.json.status, "APPROVED");
    assert.equal(r1.headers["cache-control"], "no-store");
    const r2 = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 12345 }, headers);
    assert.equal(r2.status, 201);
    assert.equal(r2.headers["idempotency-replayed"], "true");
    assert.deepEqual(r2.json, r1.json);
    const r3 = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 99 }, headers);
    assert.equal(r3.status, 422);
    assert.equal(await balance("a1"), before - 12345);
    const foreign = await post("/api/cards/c2/authorize", { pan: PAN_U2, expiry: "2912", amount_vnd: 1000 }, {
      Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": crypto.randomUUID()
    });
    assert.equal(foreign.status, 404);
    sim.handler = async () => iso("05");
    const declined = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
      Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": crypto.randomUUID()
    });
    assert.equal(declined.status, 402);
    assert.equal(declined.json.message, DECLINE_MESSAGES["05"]);
    assert.equal(sim.calls.filter((c) => c.path === "/authorize").length, 2);
  });

  it("passes the request entry time to the service so the deadline covers auth middleware", async () => {
    const seenArgs = [];
    controller._setCardAuthServiceForTests({
      enabled: true,
      authorize: async (a) => { seenArgs.push(a); return { httpStatus: 201, body: { ok: true }, replayed: false }; }
    });
    const t0 = Date.now();
    const r = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
      Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": crypto.randomUUID()
    });
    assert.equal(r.status, 201);
    assert.equal(typeof seenArgs[0].startedAt, "number");
    assert.ok(seenArgs[0].startedAt >= t0 - 5 && seenArgs[0].startedAt <= Date.now());
    controller._setCardAuthServiceForTests(service);
  });

  it("r3 finding 2: a hanging user lookup is cut at the auth budget -> 503 CARD_AUTH_DEADLINE, service never called", async () => {
    const seenArgs = [];
    controller._setCardAuthServiceForTests({
      enabled: true,
      authorize: async (a) => { seenArgs.push(a); return { httpStatus: 201, body: {}, replayed: false }; }
    });
    const savedFind = prisma.user.findUnique;
    const savedLookup = process.env.CARD_AUTH_LOOKUP_MS;
    process.env.CARD_AUTH_LOOKUP_MS = "200";
    prisma.user.findUnique = () => new Promise(() => {}); // never answers
    try {
      const t0 = Date.now();
      const r = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
        Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": crypto.randomUUID()
      });
      const took = Date.now() - t0;
      assert.equal(r.status, 503);
      assert.equal(r.json.details.code, "CARD_AUTH_DEADLINE");
      assert.ok(took < 2_000, `answered after ${took} ms`);
      assert.equal(seenArgs.length, 0);
      // A lookup that fails (not slow) is a 503 too: never the demo fallback user.
      prisma.user.findUnique = async () => { throw Object.assign(new Error("Connection refused"), { code: "ECONNREFUSED" }); };
      const failed = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
        Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": crypto.randomUUID()
      });
      assert.equal(failed.status, 503);
      assert.equal(seenArgs.length, 0);
      assert.equal(sim.calls.length, 0);
    } finally {
      prisma.user.findUnique = savedFind;
      if (savedLookup === undefined) delete process.env.CARD_AUTH_LOOKUP_MS;
      else process.env.CARD_AUTH_LOOKUP_MS = savedLookup;
      controller._setCardAuthServiceForTests(service);
    }
  });

  it("r3 finding 2: the guard refuses without a lookup when the request deadline is already spent; lookups are bounded on the DB side", async () => {
    const { createDeadlineAuthGuard, boundedFindUser } = require("../../neoviet360-backend/src/middleware/authGuard");
    const { authLookupBudgetMs, resolveTiming } = require("../../neoviet360-backend/src/cards/cardAuth.service");
    const t = resolveTiming({});
    // Budget: what is left of the deadline after the service's own minimum, capped.
    assert.equal(authLookupBudgetMs(1_000_000, 1_000_000, {}), 5_000);
    assert.ok(authLookupBudgetMs(1_000_000, 1_000_000 + t.deadlineMs - 1_000, {}) < 0);
    let looked = 0;
    const guard = createDeadlineAuthGuard({
      budgetMs: (req, now) => authLookupBudgetMs(req.startedAt, now, {}),
      lookupUser: async () => { looked++; return { id: "u1" }; },
      logger: { warn: () => {} }
    });
    const req = { headers: { authorization: `Bearer ${token("u1")}` }, startedAt: Date.now() - t.deadlineMs };
    const err = await new Promise((resolve) => guard(req, {}, resolve));
    assert.equal(err.statusCode, 503);
    assert.equal(err.details.code, "CARD_AUTH_DEADLINE");
    assert.equal(looked, 0);
    const okReq = { headers: { authorization: `Bearer ${token("u1")}` }, startedAt: Date.now() };
    const none = await new Promise((resolve) => guard(okReq, {}, resolve));
    assert.equal(none, undefined);
    assert.equal(okReq.userId, "u1");
    // boundedFindUser: one interactive transaction with maxWait + timeout inside the
    // budget and SET LOCAL statement_timeout at the transaction's timeout.
    const seen = [];
    const client = {
      $transaction: async (fn, opts) => {
        seen.push(opts);
        return fn({ $executeRawUnsafe: async (sql) => { seen.push(sql); return 0; }, user: { findUnique: async () => ({ id: "u1" }) } });
      }
    };
    assert.deepEqual(await boundedFindUser("u1", 900, client), { id: "u1" });
    assert.ok(seen[0].maxWait + seen[0].timeout <= 900);
    assert.equal(seen[1], `SET LOCAL statement_timeout = ${seen[0].timeout}`);
  });

  it("refuses demo (mock) tokens", async () => {
    controller._setCardAuthServiceForTests(service);
    const mock = jwt.sign({ typ: "access", sub: "u1", mock: true }, process.env.JWT_SECRET, { algorithm: "HS256" });
    const r = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
      Authorization: `Bearer ${mock}`, "Idempotency-Key": crypto.randomUUID()
    });
    assert.equal(r.status, 503);
    assert.equal(sim.calls.length, 0);
  });

  function postRaw(pathname, raw, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          path: pathname,
          method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw), ...headers }
        },
        (res) => {
          let out = "";
          res.on("data", (c) => (out += c));
          res.on("end", () => {
            responses.push(out);
            resolve({ status: res.statusCode, raw: out, json: out ? JSON.parse(out) : null });
          });
        }
      );
      req.on("error", reject);
      req.end(raw);
    });
  }

  it("malformed JSON carrying a PAN -> fixed 400; neither the logs nor the response quote the body", async () => {
    controller._setCardAuthServiceForTests(service);
    const mark = captured.length;
    // Node quotes ~10 characters around the error: `"{"x":tru,"pan":"41"...`
    const raw = `{"x":tru,"pan":"${PAN_VISA}","expiry":"2912","amount_vnd":1000}`;
    const r = await postRaw("/api/cards/c1/authorize", raw, {
      Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": crypto.randomUUID()
    });
    assert.equal(r.status, 400);
    assert.deepEqual(r.json, { message: "Malformed JSON request body", code: "INVALID_REQUEST_BODY" });
    const logs = captured.slice(mark).join("\n");
    // The observability logger records the parse failure (fixed message, no content); it is silent in tests.
    for (const needle of [PAN_VISA, `"pan":"41`, "tru,", "amount_vnd", "expiry"]) {
      assert.ok(!logs.includes(needle), `logs leak ${needle}`);
      assert.ok(!r.raw.includes(needle), `response leaks ${needle}`);
    }
    assert.equal(sim.calls.length, 0);
  });

  it("errorHandler masks card-like digit runs in what it logs and returns", async () => {
    const { errorHandler, maskCardLikeDigits } = require("../../neoviet360-backend/src/middleware/errorHandler");
    assert.equal(maskCardLikeDigits(`a ${PAN_VISA} b 4111 1111 1111 1111 c 2026-12-22 d 123456`), "a [REDACTED] b [REDACTED] c 2026-12-22 d 123456");
    const mark = captured.length;
    let sent;
    const res = { status(code) { this.code = code; return this; }, json(b) { sent = { code: this.code, body: b }; return this; } };
    errorHandler(new Error(`lookup failed for ${PAN_MC}`), { path: `/api/x/${PAN_U2}`, method: "POST" }, res, () => {});
    const logs = captured.slice(mark).join("\n");
    responses.push(JSON.stringify(sent));
    for (const pan of ALL_PANS) {
      assert.ok(!logs.includes(pan));
      assert.ok(!JSON.stringify(sent).includes(pan));
    }
    assert.equal(sent.code, 500);
  });

  it("a PAN-like Idempotency-Key is refused with 400 before any work", async () => {
    controller._setCardAuthServiceForTests(service);
    const r = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
      Authorization: `Bearer ${token("u1")}`, "Idempotency-Key": PAN_U2
    });
    assert.equal(r.status, 400);
    assert.ok(!JSON.stringify(r.json).includes(PAN_U2));
    assert.equal(sim.calls.length, 0);
    const stored = await pg.query(`SELECT count(*)::int AS n FROM card_authorizations WHERE idempotency_key=$1`, [PAN_U2]);
    assert.equal(stored.rows[0].n, 0);
  });

  it("POST /api/internal/cards/recover: 503 without a secret, 401 on a wrong bearer, 200 with the summary", async () => {
    controller._setCardAuthServiceForTests(service);
    const savedEnv = { c: process.env.CARD_RECOVERY_SECRET, o: process.env.OUTBOX_DISPATCH_SECRET };
    const recoveryToken = crypto.randomBytes(24).toString("hex");
    const outboxToken = crypto.randomBytes(24).toString("hex");
    delete process.env.CARD_RECOVERY_SECRET;
    delete process.env.OUTBOX_DISPATCH_SECRET;
    try {
      assert.equal((await post("/api/internal/cards/recover", {})).status, 503);
      process.env.OUTBOX_DISPATCH_SECRET = "short";
      assert.equal((await post("/api/internal/cards/recover", {}, { Authorization: "Bearer short" })).status, 503);
      process.env.CARD_RECOVERY_SECRET = recoveryToken;
      assert.equal((await post("/api/internal/cards/recover", {})).status, 401);
      assert.equal((await post("/api/internal/cards/recover", {}, { Authorization: `Bearer ${crypto.randomBytes(24).toString("hex")}` })).status, 401);
      assert.equal((await post("/api/internal/cards/recover", {}, { Authorization: `Bearer ${token("u1")}` })).status, 401);
      sim.handler = async () => ({ status: 200, json: { state: "reversed", response_code: "00", amount_minor: 0, currency: "704" } });
      const ok = await post("/api/internal/cards/recover", { older_than_ms: 60000, limit: 5 }, {
        Authorization: `Bearer ${recoveryToken}`
      });
      // older_than_ms below 60 s is clamped by the route (and again by the service).
      const seenArgs = [];
      controller._setCardAuthServiceForTests({
        enabled: true,
        recoverCardAuthorizations: async (a) => { seenArgs.push(a); return { scanned: 0 }; }
      });
      const zero = await post("/api/internal/cards/recover", { older_than_ms: 0 }, { Authorization: `Bearer ${recoveryToken}` });
      assert.equal(zero.status, 200);
      assert.equal(seenArgs[0].olderThanMs, 60_000);
      controller._setCardAuthServiceForTests(service);
      assert.equal(ok.status, 200);
      assert.equal(ok.json.ok, true);
      assert.equal(typeof ok.json.scanned, "number");
      // OUTBOX_DISPATCH_SECRET works as the fallback secret.
      delete process.env.CARD_RECOVERY_SECRET;
      process.env.OUTBOX_DISPATCH_SECRET = outboxToken;
      const viaOutbox = await post("/api/internal/cards/recover", {}, { Authorization: `Bearer ${outboxToken}` });
      assert.equal(viaOutbox.status, 200);
    } finally {
      for (const [k, v] of [["CARD_RECOVERY_SECRET", savedEnv.c], ["OUTBOX_DISPATCH_SECRET", savedEnv.o]]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

// ---------------------------------------------------------------- PAN hygiene (runs last)
describe("PAN hygiene", () => {
  it("no full PAN appears in any DB row, log line or API response", async () => {
    const tables = await pg.query(`SELECT tablename FROM pg_tables WHERE schemaname='public'`);
    let dump = "";
    for (const { tablename } of tables.rows) {
      const rows = await pg.query(`SELECT row_to_json(t)::text AS j FROM "${tablename}" t`);
      dump += rows.rows.map((r) => r.j).join("\n");
    }
    const authRows = await pg.query(`SELECT count(*)::int AS n FROM card_authorizations`);
    assert.ok(authRows.rows[0].n > 20, "expected the suite to have written authorization rows");
    assert.ok(captured.length > 20, "expected the suite to have captured log lines");
    assert.ok(responses.length > 20, "expected the suite to have captured responses");
    const logs = captured.join("\n");
    const resp = responses.join("\n");
    for (const pan of ALL_PANS) {
      assert.ok(!dump.includes(pan), `PAN found in DB`);
      assert.ok(!logs.includes(pan), `PAN found in logs`);
      assert.ok(!resp.includes(pan), `PAN found in responses`);
    }
    assert.ok(logs.includes("411111******1111"), "logs should carry the masked PAN");
  });
});

describe("follow-up: /status `detail` is never logged as free text", () => {
  async function statusWith(detail) {
    const lines = [];
    const log = { info: (m, meta) => lines.push(JSON.stringify({ m, meta })), warn: (m, meta) => lines.push(JSON.stringify({ m, meta })) };
    const client = createIssuerClient({
      config: { enabled: true, baseUrl: "http://sim.local", timeoutMs: 500, reversalAttempts: 1, reversalBackoffMs: 0, authRetriesOn91: 0, terminalId: "NV000001", merchantId: "NEOVIET360" },
      fetchImpl: async () => new Response(JSON.stringify({ rrn: "R1", stan: "000001", state: "unknown", detail }), { status: 200 }),
      logger: log
    });
    const out = await client.status({ rrn: "R1", stan: "000001" });
    return { out, text: lines.join("\n") };
  }

  it("free text (PAN, customer name) becomes 'other' in the result and the logs", async () => {
    const { out, text } = await statusWith("card 4111111111111111 of Nguyen Van A was seen");
    assert.equal(out.outcome, "RESPONSE");
    assert.equal(out.detail, "other");
    assert.ok(!text.includes("4111111111111111"), text);
    assert.ok(!text.includes("Nguyen"), text);
    assert.match(text, /"detail":"other"/);
  });

  it("documented values pass through; absent stays null", async () => {
    for (const d of ["stan_mismatch", "reversal_received_first"]) {
      const { out, text } = await statusWith(d);
      assert.equal(out.detail, d);
      assert.match(text, new RegExp(`"detail":"${d}"`));
    }
    assert.equal((await statusWith(undefined)).out.detail, null);
    assert.equal((await statusWith(42)).out.detail, "other");
  });
});
