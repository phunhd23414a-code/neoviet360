// The assistant's own-data features on real SQL: spending of the signed-in user, confirmed actions, empty warehouse.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const dbHealth = require("../../neoviet360-backend/src/utils/dbHealth");
const { getUserSpending } = require("../../neoviet360-backend/src/utils/userSpending");
const { createActionValidator, executeAction, createPgActionStore } = require("../../neoviet360-backend/src/utils/aiActions");
const ai = require("../../neoviet360-backend/src/controllers/ai.controller");
const rules = require("../../neoviet360-ai/dist/actions/hitlStore");
const { migratedDb, usePg } = require("./pgPrisma");

let db;
let restore;

before(async () => {
  db = await migratedDb();
  await db.exec(`
    INSERT INTO users(id,email,name,updated_at) VALUES ('a','a@test','A',now()),('b','b@test','B',now());
    INSERT INTO accounts(id,user_id,type,name,account_number,updated_at) VALUES ('acc-a','a','CHECKING','A','1',now()),('acc-b','b','CHECKING','B','2',now());
    INSERT INTO cards(id,user_id,account_id,card_number,last4,type,expires_at,updated_at) VALUES
      ('card-a','a','acc-a','card_x1','1111','DEBIT',now(),now()),('card-b','b','acc-b','card_x2','2222','DEBIT',now(),now());
    INSERT INTO budgets(id,user_id,category,limit_amount,start_date,end_date,updated_at) VALUES
      ('bud-a','a','FOOD',10000000,'2026-11-01','2026-11-30',now()),('bud-b','b','FOOD',9000000,'2026-11-01','2026-11-30',now());
    INSERT INTO transactions(id,user_id,amount,currency,category,type,status,created_at,updated_at) VALUES
      ('t1','a',1000000,'VND','FOOD','EXPENSE','COMPLETED','2026-10-31 17:00:00',now()),
      ('t2','a',214983,'VND','FOOD','PAYMENT','COMPLETED','2026-11-30 16:59:59',now()),
      ('t3','a',12.5,'USD','FOOD','EXPENSE','COMPLETED','2026-11-10 05:00:00',now()),
      ('x1','a',7,'VND','FOOD','EXPENSE','COMPLETED','2026-10-31 16:59:59',now()),
      ('x2','a',7,'VND','FOOD','EXPENSE','COMPLETED','2026-11-30 17:00:00',now()),
      ('x3','a',7,'VND','FOOD','EXPENSE','PENDING','2026-11-10 05:00:00',now()),
      ('x4','a',7,'VND','FOOD','TRANSFER','COMPLETED','2026-11-10 05:00:00',now()),
      ('x5','b',888,'VND','FOOD','EXPENSE','COMPLETED','2026-11-10 05:00:00',now());
    INSERT INTO transactions(id,user_id,from_account_id,to_account_id,amount,category,type,created_at,updated_at) VALUES
      ('t4','a','acc-a','acc-b',500,'TRANSFER','TRANSFER','2026-11-10 05:00:00',now()),
      ('x6','a','acc-a','acc-a',7,'TRANSFER','TRANSFER','2026-11-10 05:00:00',now());`);
  restore = usePg(prisma, db);
  dbHealth.resetDbHealthCache();
});
after(async () => {
  restore();
  dbHealth.resetDbHealthCache();
  await db.close();
});

test("spending covers the Vietnam month of one user, per currency, completed spending only, with transfers to other customers", async () => {
  const res = await getUserSpending({ userId: "a", demo: false, startDate: "2026-11-01", endDate: "2026-11-30" });
  assert.equal(res.mode, "live");
  assert.deepEqual(res.total_spending, { VND: 1215483, USD: 12.5 });
  assert.deepEqual(res.by_month_and_category.map((r) => [r.month, r.category, r.currency, r.amount, r.transactions]), [
    ["2026-11", "FOOD", "VND", 1214983, 2],
    ["2026-11", "TRANSFER", "VND", 500, 1],
    ["2026-11", "FOOD", "USD", 12.5, 1]
  ]);
  await assert.rejects(getUserSpending({ userId: "a", demo: false, startDate: "2026-02-30", endDate: "2026-03-01" }), /date range/);
});

test("only the user's own cards and lower limits can be proposed", async () => {
  const check = createActionValidator({ userId: "a", demo: false });
  const unknown = await check({ actionType: "FREEZE_CARD", targetId: "card-b", params: {} });
  assert.equal(unknown.ok, false);
  assert.deepEqual(unknown.options.map((o) => o.target_id), ["card-a"]);
  assert.equal((await check({ actionType: "FREEZE_CARD", targetId: "1111", params: {} })).targetId, "card-a");
  assert.equal((await check({ actionType: "LOWER_BUDGET_LIMIT", targetId: "FOOD", params: { limitAmount: 20000000 } })).ok, false);
  assert.equal((await check({ actionType: "LOWER_BUDGET_LIMIT", targetId: "RENT", params: { limitAmount: 1 } })).ok, false);
  assert.deepEqual((await check({ actionType: "LOWER_BUDGET_LIMIT", targetId: "food", params: { limitAmount: 5000000, userId: "b" } })).params, {
    limitAmount: 5000000,
    currentLimit: 10000000,
    budgetId: "bud-a",
    label: "Ăn uống"
  });
});

const frozen = async (id) => (await db.query("SELECT is_frozen FROM cards WHERE id = $1", [id])).rows[0].is_frozen;
const run = (p, tx) => executeAction(p, { demo: false, client: tx });

test("a proposal made on one instance is confirmed on another, once, by its owner", async () => {
  const p = await createPgActionStore(rules).createProposal({ userId: "a", actionType: "FREEZE_CARD", targetId: "card-a", params: { label: "DEBIT •••• 1111" }, reason: "r" });
  const other = createPgActionStore(rules);
  assert.equal((await other.confirmProposal(p.action_id, "b", run)).statusCode, 403);
  assert.equal(await frozen("card-a"), false);
  const done = await other.confirmProposal(p.action_id, "a", run);
  assert.equal(done.statusCode, 200);
  assert.equal(done.proposal.status, "EXECUTED");
  assert.equal(await frozen("card-a"), true);
  assert.equal((await other.confirmProposal(p.action_id, "a", run)).statusCode, 409);
  assert.equal((await other.listForUser("a"))[0].status, "EXECUTED");
  assert.deepEqual(await other.listForUser("b"), []);
});

test("confirming an action that changes nothing is a 404 and FAILED, not EXECUTED", async () => {
  const store = createPgActionStore(rules);
  for (const input of [
    { actionType: "FREEZE_CARD", targetId: "card-b" },
    { actionType: "LOWER_BUDGET_LIMIT", targetId: "FOOD", params: { limitAmount: 1, budgetId: "bud-b" } }
  ]) {
    const p = await store.createProposal({ userId: "a", reason: "r", ...input });
    const res = await store.confirmProposal(p.action_id, "a", run);
    assert.equal(res.ok, false);
    assert.equal(res.statusCode, 404);
    assert.equal(res.proposal.status, "FAILED");
  }
  assert.equal(await frozen("card-b"), false);
});

test("expired, rejected and unknown proposals cannot run; an error leaves the proposal pending", async () => {
  const store = createPgActionStore(rules);
  const make = (extra) => store.createProposal({ userId: "a", actionType: "MARK_SAFE", targetId: "t", reason: "r", ...extra });
  const never = async () => assert.fail("must not run");
  const old = await make();
  await db.query("UPDATE ai_action_proposals SET expires_at = now() - interval '1 second' WHERE action_id = $1", [old.action_id]);
  assert.equal((await store.confirmProposal(old.action_id, "a", never)).statusCode, 410);
  const rejected = await make();
  assert.equal((await store.rejectProposal(rejected.action_id, "a")).proposal.status, "REJECTED");
  assert.equal((await store.confirmProposal(rejected.action_id, "a", never)).statusCode, 409);
  assert.equal((await store.confirmProposal("act_nope", "a", never)).statusCode, 404);
  const broken = await make();
  await assert.rejects(store.confirmProposal(broken.action_id, "a", async () => { throw new Error("db"); }));
  assert.equal((await store.confirmProposal(broken.action_id, "a", async () => ({ ok: true }))).statusCode, 200);
});

test("an empty warehouse gives no rows; a filled one gives the rows of the SQL", async () => {
  const run = ai.buildSqlExecutor();
  const count = "SELECT COUNT(*)::int AS n FROM analytics.fact_transaction";
  assert.deepEqual([(await run(count)).executionMode, (await run(count)).rows], ["no_data", []]);
  await db.exec(`
    INSERT INTO analytics.dim_date VALUES (20261101,'2026-11-01',2026,4,11,44,0,true,true,false);
    INSERT INTO analytics.dim_user(user_id) VALUES ('s1');
    INSERT INTO analytics.dim_category(category_name,category_group) VALUES ('FOOD_DINING','EXPENSE');
    INSERT INTO analytics.fact_transaction(transaction_id,user_key,date_key,category_key,amount,currency,amount_vnd,transaction_type,transaction_status,source_created_at)
      VALUES ('t',1,20261101,1,10,'USD',254000,'EXPENSE','COMPLETED',now());`);
  const filled = await run(count);
  assert.equal(filled.executionMode, "live_postgres");
  assert.deepEqual(filled.rows, [{ n: 1 }]);
  // No category appears in this query, although its text mentions one.
  assert.deepEqual((await run("SELECT d.is_weekend, SUM(f.amount_vnd)::int AS total FROM analytics.fact_transaction f JOIN analytics.dim_date d ON d.date_key = f.date_key JOIN analytics.dim_category c ON c.category_key = f.category_key GROUP BY 1")).rows, [{ is_weekend: true, total: 254000 }]);
});
