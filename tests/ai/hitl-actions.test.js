const assert = require("node:assert/strict");
const { HitlActionStore } = require("../../neoviet360-ai/dist/actions/hitlStore");

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  }

  console.log("Running hitl-actions.test.js...");

  await test("creates PENDING proposal, executes once on owner confirm, blocks double execution", async () => {
    const store = new HitlActionStore();
    const p = store.createProposal({
      userId: "user_a",
      actionType: "FREEZE_CARD",
      targetId: "card_001",
      reason: "Suspicious late-night FX spike"
    });
    assert.equal(p.status, "PENDING");

    let execCount = 0;
    const res1 = await store.confirmProposal(p.action_id, "user_a", async (prop) => {
      execCount += 1;
      return { frozen: true, card: prop.target_id };
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.proposal.status, "EXECUTED");
    assert.equal(execCount, 1);

    // Idempotency: second confirm returns 409 and never executes again
    const res2 = await store.confirmProposal(p.action_id, "user_a", async () => {
      execCount += 1;
      return {};
    });
    assert.equal(res2.ok, false);
    assert.equal(res2.statusCode, 409);
    assert.equal(execCount, 1);
  });

  await test("forbids another user from confirming or rejecting someone else's proposal", async () => {
    const store = new HitlActionStore();
    const p = store.createProposal({
      userId: "user_a",
      actionType: "LOWER_BUDGET_LIMIT",
      targetId: "DINING",
      params: { limitAmount: 5000000 },
      reason: "Over budget 39%"
    });

    const confirmOther = await store.confirmProposal(p.action_id, "user_b", async () => ({}));
    assert.equal(confirmOther.ok, false);
    assert.equal(confirmOther.statusCode, 403);

    const rejectOther = store.rejectProposal(p.action_id, "user_b");
    assert.equal(rejectOther.ok, false);
    assert.equal(rejectOther.statusCode, 403);
  });

  await test("expires proposals past TTL (410) and allows clean owner rejection", async () => {
    const store = new HitlActionStore();
    const baseTime = 1_700_000_000_000;
    const pExp = store.createProposal(
      { userId: "user_a", actionType: "NOTIFY_USER", targetId: "tx_1", reason: "Check", ttlMs: 5000 },
      baseTime
    );
    const expiredRes = await store.confirmProposal(pExp.action_id, "user_a", async () => ({}), baseTime + 10_000);
    assert.equal(expiredRes.ok, false);
    assert.equal(expiredRes.statusCode, 410);
    assert.equal(expiredRes.proposal.status, "EXPIRED");

    const pRej = store.createProposal(
      { userId: "user_a", actionType: "FREEZE_CARD", targetId: "card_2", reason: "False alarm" },
      baseTime
    );
    const rej = store.rejectProposal(pRej.action_id, "user_a", baseTime + 100);
    assert.equal(rej.ok, true);
    assert.equal(rej.proposal.status, "REJECTED");
  });

  console.log(`hitl-actions.test.js: ${passed} passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
