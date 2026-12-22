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
  DECLINE_MESSAGES
} = require("../../neoviet360-backend/src/cards/cardAuth.service");

const MIGRATIONS = path.resolve(__dirname, "../../neoviet360-backend/prisma/migrations");
const readMigration = (name) => fs.readFileSync(path.join(MIGRATIONS, name, "migration.sql"), "utf8");
const CARD_AUTH_MIGRATION = "20261222020000_card_authorizations";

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
      timeoutMs: 150,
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
    CARD_AUTH_MIGRATION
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
    await expectHttpError(authorize({ pan: PAN_MC, expiry: "2812", amount_vnd: 100001 }, { cardId: "c3" }), 402);
    await pg.query(`UPDATE cards SET limit_amount=1000, spent=900 WHERE id='c3'`);
    await expectHttpError(authorize({ pan: PAN_MC, expiry: "2812", amount_vnd: 200 }, { cardId: "c3" }), 402);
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

// ---------------------------------------------------------------- HTTP route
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
    prisma.$queryRaw = async () => [{ "?column?": 1 }];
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

  it("refuses demo (mock) tokens", async () => {
    controller._setCardAuthServiceForTests(service);
    const mock = jwt.sign({ typ: "access", sub: "u1", mock: true }, process.env.JWT_SECRET, { algorithm: "HS256" });
    const r = await post("/api/cards/c1/authorize", { pan: PAN_VISA, expiry: "2912", amount_vnd: 1000 }, {
      Authorization: `Bearer ${mock}`, "Idempotency-Key": crypto.randomUUID()
    });
    assert.equal(r.status, 503);
    assert.equal(sim.calls.length, 0);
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
