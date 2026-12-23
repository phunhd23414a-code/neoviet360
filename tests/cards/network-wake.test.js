// The free host of the card simulator sleeps: it is woken before anything about money is sent or stored.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveIssuerConfig, createIssuerClient } = require("../../neoviet360-backend/src/cards/issuerClient");
const { createCardAuthService } = require("../../neoviet360-backend/src/cards/cardAuth.service");

const quiet = { info() {}, warn() {}, error() {} };

/** A host that starts answering at `awakeAt` on a fake clock; every try and every pause takes time. */
function host(name, awakeAt) {
  const state = { now: 0, calls: [] };
  const client = createIssuerClient({
    config: resolveIssuerConfig({ ISO8583_SIM_URL: `https://${name}.example` }),
    logger: quiet,
    now: () => state.now,
    sleepImpl: async (ms) => { state.now += ms; },
    fetchImpl: async (url) => {
      state.calls.push(new URL(url).pathname);
      state.now += 100;
      return new Response("{}", { status: state.now >= awakeAt ? 200 : 503 });
    }
  });
  return { state, client };
}

test("waits for a cold start longer than one exchange, then does not ask again", async () => {
  const { state, client } = host("cold", 14_400);
  assert.equal(await client.wake({ deadline: 19_000 }), true);
  assert.ok(state.now >= 14_400 && state.now < 15_500);
  const calls = state.calls.length;
  assert.equal(await client.wake({ deadline: 60_000 }), true);
  assert.equal(state.calls.length, calls);
  state.now += 11 * 60_000; // it may sleep again
  await client.wake({ deadline: state.now + 5_000 });
  assert.equal(state.calls.length, calls + 1);
});

test("a network that stays asleep: 503, no authorization sent, no row written", async () => {
  const { state, client } = host("asleep", Infinity);
  const writes = [];
  const card = { id: "c1", user_id: "u1", account_id: "a1", last4: "1111", is_frozen: false, limit_amount: "0", spent: "0", balance: "1000000", account_currency: "VND" };
  const db = {
    query: async (sql) => {
      if (/^\s*(INSERT|UPDATE)/.test(sql)) writes.push(sql);
      return /FROM cards/.test(sql) ? [card] : [];
    },
    transaction: async () => { throw new Error("no transaction expected"); }
  };
  const service = createCardAuthService({ db, issuer: client, logger: quiet });
  await assert.rejects(
    service.authorize({ userId: "u1", cardId: "c1", idempotencyKey: "8e0b2f3c-0d5a-4b7e-9c56-0f5f7c1a2b3d", body: { pan: "4111111111111111", expiry: "2912", amount_vnd: 1000 } }),
    (e) => e.statusCode === 503 && e.details.code === "CARD_NETWORK_WAKING"
  );
  assert.deepEqual([...new Set(state.calls)], ["/health"]);
  assert.deepEqual(writes, []);
  assert.ok(state.now <= 19_000, "leaves the request deadline alone");
});
