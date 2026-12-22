// Card authorization recovery is scheduled through the outbox dispatcher (runDispatch,
// called every 10 minutes by .github/workflows/outbox-dispatch.yml).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const dispatcher = require("../../neoviet360-backend/src/outbox/dispatcher");

// AML configured so runDispatch has a topic to deliver: a fake Prisma records the
// outbox lease query (nothing to lease), which proves the delivery loop ran.
function fakePrisma() {
  const sql = [];
  return {
    sql,
    $queryRawUnsafe: async (text) => {
      sql.push(text);
      return [];
    }
  };
}
const amlEnv = () => ({ AML_API_URL: "https://aml.example.test", AML_API_KEY: crypto.randomBytes(16).toString("hex") });

describe("runDispatch runs card authorization recovery", () => {
  it("invokes recovery with a bounded limit and time share, and reports it", async () => {
    const prisma = fakePrisma();
    const calls = [];
    const result = await dispatcher.runDispatch({
      prisma,
      env: amlEnv(),
      budgetMs: 20_000,
      cardRecovery: async (opts) => {
        calls.push(opts);
        assert.equal(prisma.sql.length, 0, "recovery runs before deliveries");
        return { scanned: 2, approved: 0, reversed: 1, declined: 0, error: 0, pending: 1, skipped: 0 };
      }
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].limit, dispatcher.CARD_RECOVERY_DEFAULTS.limit);
    assert.ok(calls[0].budgetMs > 0 && calls[0].budgetMs <= 8_000 && calls[0].budgetMs <= 20_000 * 0.4);
    assert.deepEqual(result.card_recovery, { ran: true, scanned: 2, approved: 0, reversed: 1, declined: 0, error: 0, pending: 1, skipped: 0 });
    assert.ok(prisma.sql.length >= 1, "outbox delivery still ran");
    assert.deepEqual(result.topics, ["aml.transaction"]);
  });

  it("a failing recovery never stops outbox delivery", async () => {
    const prisma = fakePrisma();
    const errs = [];
    const origError = console.error;
    console.error = (...a) => errs.push(a.join(" "));
    try {
      const result = await dispatcher.runDispatch({
        prisma,
        env: amlEnv(),
        cardRecovery: async () => {
          throw Object.assign(new Error("db down"), { code: "ECONNRESET" });
        }
      });
      assert.deepEqual(result.card_recovery, { ran: false, reason: "error" });
      assert.ok(prisma.sql.length >= 1, "outbox delivery still ran");
      assert.deepEqual(result.topics, ["aml.transaction"]);
      assert.ok(errs.some((l) => l.includes("card recovery failed")));
    } finally {
      console.error = origError;
    }
  });

  it("skips recovery when ISO8583_SIM_URL is not configured; builds it when it is", async () => {
    const prisma = fakePrisma();
    const result = await dispatcher.runDispatch({ prisma, env: amlEnv() });
    assert.equal(result.card_recovery.ran, false);
    assert.match(result.card_recovery.reason, /ISO8583_SIM_URL/);
    assert.ok(prisma.sql.length >= 1);
    assert.equal(dispatcher.buildCardRecovery(prisma, {}), null);
    assert.equal(typeof dispatcher.buildCardRecovery(prisma, { ISO8583_SIM_URL: "https://sim.example.test" }), "function");
  });

  it("the scheduled recovery reaches the service with the dispatch's share of the budget", async () => {
    // End to end through buildCardRecovery: a Prisma fake that answers the claim
    // statement with no rows, so no network call is made.
    const seen = [];
    const prisma = {
      $queryRawUnsafe: async (text) => {
        seen.push(text);
        return [];
      },
      $transaction: async (fn, options) => {
        seen.push(options);
        return fn({ $queryRawUnsafe: async (text) => { seen.push(text); return []; }, $executeRawUnsafe: async (text) => { seen.push(text); return 0; } });
      }
    };
    const result = await dispatcher.runDispatch({ prisma, env: { ISO8583_SIM_URL: "https://sim.example.test" }, budgetMs: 10_000 });
    assert.equal(result.card_recovery.ran, true);
    assert.equal(result.card_recovery.scanned, 0);
    const claim = seen.find((s) => typeof s === "string" && /status = 'RECOVERING'/.test(s));
    assert.ok(claim, "the claim statement ran");
    const opts = seen.find((s) => s && typeof s === "object");
    assert.ok(opts.timeout + opts.maxWait <= 4_000, "claim bounded by the 40% share of 10 s");
    assert.ok(seen.some((s) => typeof s === "string" && /statement_timeout/.test(s)));
  });
});
