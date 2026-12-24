// Simulated orders and the portfolio through the real API on Postgres (PGlite) with every migration: money, holding, order and
// history change together, once, at the last price and never at an old one.
const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-invest";
const axios = require("axios");
const prisma = require("../../neoviet360-backend/src/config/prisma");
const health = require("../../neoviet360-backend/src/utils/dbHealth");
const { signToken } = require("../../neoviet360-backend/src/controllers/auth.controller");
const market = require("../../neoviet360-backend/src/invest/market");
const portfolio = require("../../neoviet360-backend/src/invest/portfolio");
const { getUserSpending } = require("../../neoviet360-backend/src/utils/userSpending");
const { migratedDb, usePg } = require("../security/pgPrisma");
const { bundle, stockRow, ticker, coin, daysAgo, upstream } = require("../fixtures/invest");

let db;
let server;
let restore;
let keys = 0;
const realGet = axios.get;
const realUser = prisma.user;
const rows = async (sql) => (await db.query(sql)).rows;
const balance = async (id = "main") => Number((await rows(`SELECT balance FROM accounts WHERE id = '${id}'`))[0].balance);

const sources = (over = {}) => {
  axios.get = upstream({
    stocks: bundle([stockRow("FPT", { close: 47.35, change_1d_pct: -0.94 }), stockRow("VCB", { close: 60 }), stockRow("OLD", { last_trade_date: daysAgo(3) }), stockRow("HAL", { trading_status: "suspended_transfer" })]),
    histories: { FPT: ticker("FPT", [40, 41, 42, 43, 47.35]), VCB: ticker("VCB", [58, 59, 60]) },
    gecko: [coin("bitcoin", 50000), coin("ethereum", 2000, { last_updated: new Date(Date.now() - 15 * 60000).toISOString() })],
    chart: { prices: Array.from({ length: 5 }, (_, i) => [Date.now() - (4 - i) * 864e5, 40000 + i * 1000]) },
    ...over
  });
};

before(async () => {
  db = await migratedDb();
  restore = usePg(prisma, db);
  Object.defineProperty(prisma, "user", { value: { findUnique: async ({ where }) => (await db.query("SELECT id, email, name FROM users WHERE id = $1", [where.id])).rows[0] || null }, configurable: true, writable: true });
  Object.defineProperty(prisma, "fxRate", { value: { findMany: async () => [{ toCurrency: "USD", rate: String(1 / 26000), source: "exchangerate-api", fetchedAt: new Date() }] }, configurable: true, writable: true });
  health.resetDbHealthCache();
  server = await new Promise((resolve) => { const s = require("../../neoviet360-backend/src/app").listen(0, "127.0.0.1", () => resolve(s)); });
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  axios.get = realGet;
  Object.defineProperty(prisma, "user", { value: realUser, configurable: true, writable: true });
  restore();
  health.resetDbHealthCache();
  await db.close();
});
beforeEach(async () => {
  market._reset();
  sources();
  await db.exec(`
    DELETE FROM users; DELETE FROM idempotency_keys; DELETE FROM market_quotes; DELETE FROM market_feeds;
    INSERT INTO users(id,email,name,updated_at) VALUES ('u1','an@test','An',now()), ('u2','b@test','B',now()), ('pub','demo@neoviet360.vn','Chung',now());
    INSERT INTO accounts(id,user_id,type,name,balance,account_number,is_default,updated_at) VALUES
      ('main','u1','CHECKING','Chính',20000000,'1',true,now()), ('theirs','u2','CHECKING','Khác',90000000,'2',true,now()), ('public','pub','CHECKING','Chung',90000000,'3',true,now());`);
});

async function call(method, route, body, { user = "u1", email = `${user}@test`, key = `invest-${keys += 1}` } = {}) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/invest${route}`, {
    method, body: body && JSON.stringify(body),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${signToken({ id: user, email, name: user })}`, ...(key ? { "Idempotency-Key": key } : {}) }
  });
  return { status: res.status, body: await res.json(), replayed: res.headers.get("idempotency-replayed") };
}
const order = (over, options) => call("POST", "/orders", { kind: "STOCK", symbol: "FPT", side: "BUY", quantity: "100", price: "47350", ...over }, options);
const BTC = { kind: "CRYPTO", symbol: "BTC", price: "1300000000" };

test("buying takes the amount and 0.15%, and writes the holding, the order and one history row that is not spending", async () => {
  const bought = await order({ quantity: "200" });
  assert.equal(bought.status, 201, JSON.stringify(bought.body));
  const { amount, fee, tax, total, label } = bought.body;
  assert.deepEqual({ amount, fee, tax, total, label }, { amount: 9470000, fee: 14205, tax: 0, total: 9484205, label: "Mô phỏng" });
  assert.equal(await balance(), 20000000 - 9484205);
  assert.deepEqual(await rows("SELECT kind, symbol, quantity::int, cost::int FROM invest_holdings"), [{ kind: "STOCK", symbol: "FPT", quantity: 200, cost: 9484205 }]);
  const [line] = await rows("SELECT id, type::text, category, amount::int, description, from_account_id, to_account_id FROM transactions");
  assert.deepEqual(line, { id: bought.body.id, type: "TRANSFER", category: "INVESTMENT", amount: 9484205, description: "Mua 200 FPT, giá 47.350 ₫, phí 14.205 ₫ (mô phỏng)", from_account_id: "main", to_account_id: null });
  assert.equal((await rows("SELECT id FROM invest_orders"))[0].id, line.id);

  assert.equal((await order({ side: "SELL" })).status, 201);
  const spending = await getUserSpending({ userId: "u1", demo: false, startDate: daysAgo(1), endDate: daysAgo(0) });
  assert.deepEqual([spending.total_spending, spending.total_income], [{}, {}]);
  assert.equal((await rows("SELECT 1 FROM outbox_events")).length, 0);
});

test("average cost over two purchases; a sale pays fee and tax and states its profit; the last sale leaves nothing", async () => {
  await order(); // 100 at 47,350, fee 7,103
  sources({ stocks: bundle([stockRow("FPT", { close: 50 }), stockRow("VCB")]) });
  market._reset();
  await db.exec("UPDATE market_feeds SET fetched_at = now() - interval '1 hour'");
  assert.equal((await order({ price: "47350" })).status, 409, "the price on the page is not the price any more");
  assert.equal((await order({ price: "50000" })).status, 201); // fee 7,500
  const cost = 4735000 + 7103 + 5000000 + 7500;
  let [held] = (await call("GET", "/portfolio")).body.holdings;
  assert.deepEqual([held.quantity, held.cost, held.averageCost, held.value, held.profit], ["200", cost, 48748.02, 10000000, 10000000 - cost]);

  const sold = await order({ side: "SELL", price: "50000" });
  assert.deepEqual([sold.body.amount, sold.body.fee, sold.body.tax, sold.body.total], [5000000, 7500, 5000, 4987500]);
  const soldCost = Math.round(cost / 2);
  assert.equal(sold.body.profit, 4987500 - soldCost);
  [held] = (await call("GET", "/portfolio")).body.holdings;
  assert.equal(held.cost, cost - soldCost);
  await order({ side: "SELL", price: "50000" });
  const end = (await call("GET", "/portfolio")).body;
  assert.deepEqual([end.holdings, end.orders, end.realized], [[], 4, 2 * 4987500 - cost]);
  assert.equal(await balance(), 20000000 - cost + 2 * 4987500);
});

test("coins in fractions of eight places, with 0.2%", async () => {
  const bought = await order({ ...BTC, quantity: "0.00012345" });
  assert.deepEqual([bought.status, bought.body.amount, bought.body.fee], [201, 160485, 321]);
  assert.equal((await order({ ...BTC, quantity: "0.00000001" })).status, 400);
  assert.equal((await order({ ...BTC, quantity: "0.123456789" })).status, 400);
  assert.equal((await order({ ...BTC, quantity: "0.0001", price: "1301000000" })).status, 201, "a moment ago the price was 0.08% away");
  assert.equal((await order({ ...BTC, quantity: "0.0001", price: "1310000000" })).status, 409);
  const sold = await order({ ...BTC, side: "SELL", quantity: "0.00022345" });
  assert.equal(sold.body.tax, 0);
  assert.deepEqual((await call("GET", "/portfolio")).body.holdings, []);
});

test("refused orders write nothing: balance, holding, lot, suspended, without a session, old price, unknown, limits", async () => {
  const refusals = [
    [order({ quantity: "500" }), 400, /Số dư không đủ/],
    [order({ side: "SELL" }), 400, /chưa có FPT/],
    [order({ quantity: "150" }), 400, /lô 100/],
    [order({ quantity: "0" }), 400, /lớn hơn 0/],
    [order({ quantity: "-100" }), 400, /lớn hơn 0/],
    [order({ symbol: "HAL", price: "50000" }), 409, /ngừng giao dịch/],
    [order({ symbol: "OLD", price: "50000" }), 409, /không có giao dịch/],
    [order({ kind: "CRYPTO", symbol: "ETH", quantity: "0.01", price: "52000000" }), 409, /cũ hơn 10 phút/],
    [order({ symbol: "ZZZ" }), 404, /Chưa có giá/],
    [order({ accountId: "theirs" }), 404, /tài khoản nguồn/],
    [order({ quantity: "20000" }), 400, /tối đa 500 triệu/],
    [order({ quantity: "700", price: "47350" }, { user: "pub", email: "demo@neoviet360.vn" }), 400, /tối đa 30 triệu/],
    [order({}, { key: null }), 400, /Idempotency-Key/]
  ];
  for (const [answer, status, words] of refusals) {
    const { status: got, body } = await answer;
    assert.equal(got, status, JSON.stringify(body));
    assert.match(body.message, words);
    assert.doesNotMatch(body.message, /REDACTED/);
  }
  assert.deepEqual([await balance(), await balance("theirs"), await balance("public")], [20000000, 90000000, 90000000]);
  assert.equal((await rows("SELECT 1 FROM transactions UNION ALL SELECT 1 FROM invest_orders UNION ALL SELECT 1 FROM invest_holdings UNION ALL SELECT 1 FROM idempotency_keys")).length, 0);
});

test("the public account buys for at most 30 million a day; selling is always possible", async () => {
  const visitor = { user: "pub", email: "demo@neoviet360.vn" };
  assert.equal((await order({ quantity: "600" }, visitor)).status, 201);
  assert.equal((await order({}, { ...visitor })).status, 429);
  assert.equal((await order({ side: "SELL", quantity: "600" }, visitor)).status, 201);
});

test("one key is one order; two sales of the same shares at once sell them once", async () => {
  const key = "invest-same-key";
  const [first, again] = [await order({ quantity: "200" }, { key }), await order({ quantity: "200" }, { key })];
  assert.deepEqual([again.status, again.replayed, again.body.id], [201, "true", first.body.id]);
  assert.equal((await order({ quantity: "100" }, { key })).status, 422);
  const sales = await Promise.all([1, 2, 3].map(() => order({ side: "SELL", quantity: "200" })));
  assert.deepEqual(sales.map((s) => s.status).sort(), [201, 400, 400]);
  assert.equal((await rows("SELECT count(*)::int AS n FROM invest_orders"))[0].n, 2);
});

test("a source that is down: the last prices stay with their own time, and are refused for orders once too old", async () => {
  await call("GET", "/market?kind=crypto");
  sources({ stocks: 503, gecko: 429, binance: 503, lore: 503 });
  market._reset();
  await db.exec("UPDATE market_feeds SET fetched_at = now() - interval '20 minutes'; UPDATE market_quotes SET priced_at = now() - interval '20 minutes' WHERE symbol = 'BTC'");
  const { status, body } = await call("GET", "/market?kind=crypto");
  const btc = body.quotes.find((q) => q.symbol === "BTC");
  assert.deepEqual([status, btc.price], [200, 1300000000]);
  assert.ok(Date.now() - new Date(btc.pricedAt) > 19 * 60000);
  assert.match(btc.problem, /cũ hơn 10 phút/);
  assert.equal((await order({ ...BTC, quantity: "0.001" })).status, 409);
  const stocks = await call("GET", "/market?kind=stock");
  assert.equal(stocks.status, 503);
  assert.match(stocks.body.message, /Chưa lấy được giá cổ phiếu/);
  assert.equal(axios.get.count("coins/markets"), 1, "the failure is remembered in the shared lease");
});

test("a second instance does not ask while the first one is asking, and a late answer never replaces a newer price", async () => {
  await db.exec("INSERT INTO market_feeds(feed, retry_at) VALUES ('STOCK', now() + interval '20 seconds')");
  assert.equal((await call("GET", "/market?kind=stock")).status, 503);
  assert.equal(axios.get.count("dashboard_bundle"), 0);
  await db.exec("DELETE FROM market_feeds");
  await db.exec(`INSERT INTO market_quotes(kind, symbol, name, price, priced_at, source) VALUES ('CRYPTO','BTC','Bitcoin',1400000000, now() + interval '1 minute','test')`);
  market._reset();
  assert.equal((await call("GET", "/market?kind=crypto")).body.quotes.find((q) => q.symbol === "BTC").price, 1400000000);
});

test("the value over time comes from the orders and the closes of those days", async () => {
  await order({ quantity: "100" });
  await order({ ...BTC, quantity: "0.001" });
  await db.exec("UPDATE invest_orders SET created_at = created_at - interval '3 days' WHERE kind = 'STOCK'; UPDATE invest_orders SET created_at = created_at - interval '1 day' WHERE kind = 'CRYPTO'");
  const { points, missing } = (await call("GET", "/portfolio/history")).body;
  assert.deepEqual(missing, []);
  const shares = [4100000, 4200000, 4300000, 4735000];
  const usd = [0, 0, 43000, 50000]; // a daily close of CoinGecko is stamped at the start of the next day
  assert.deepEqual(points.map((p) => p.day), [3, 2, 1, 0].map(daysAgo));
  points.forEach((p, i) => assert.ok(Math.abs(p.value - shares[i] - usd[i] * 26) <= 1000 * 26, `${p.day}: ${p.value}`));
  assert.deepEqual(points.map((p) => p.cost), [4742103, 4742103, 6044703, 6044703]);
  assert.equal(points.at(-1).value, (await call("GET", "/portfolio")).body.value);
});

test("the change of the day counts shares bought today from their own price only", () => {
  const value = (row, quote) => portfolio.valueHolding({ kind: "STOCK", symbol: "FPT", quantity: "300", cost: "14000000", netQuantity: "0", netAmount: "0", ...row }, { name: "FPT", price: 47350, change1d: -0.94, pricedAt: "x", ...quote });
  assert.equal(portfolio.previousPrice("STOCK", 47350, -0.94).toString(), "47800");
  assert.equal(value({}).today, 300 * -450);
  assert.equal(value({ netQuantity: "300", netAmount: "14205000" }).today, 0);
  assert.equal(value({ netQuantity: "100", netAmount: "4735000" }).today, 200 * -450);
  assert.equal(value({}, { change1d: null }).today, null);
});

test("watchlist, orders and histories belong to their owner; unknown symbols are refused", async () => {
  assert.equal((await call("PUT", "/watchlist/stock/FPT")).status, 200);
  assert.equal((await call("PUT", "/watchlist/stock/FPT")).status, 200);
  assert.equal((await call("PUT", "/watchlist/stock/ZZZ")).status, 404);
  await order();
  assert.deepEqual((await call("GET", "/portfolio")).body.watch, [{ kind: "STOCK", symbol: "FPT" }]);
  assert.deepEqual((await call("GET", "/orders?kind=stock&symbol=FPT")).body.map((o) => [o.side, Number(o.quantity)]), [["BUY", 100]]);
  const other = (await call("GET", "/portfolio", null, { user: "u2" })).body;
  assert.deepEqual([other.watch, other.holdings, other.orders], [[], [], 0]);
  assert.deepEqual((await call("GET", "/orders", null, { user: "u2" })).body, []);
  await call("DELETE", "/watchlist/stock/FPT");
  assert.deepEqual((await call("GET", "/portfolio")).body.watch, []);
  assert.equal((await call("GET", "/history?kind=stock&symbol=../x")).status, 400);
  assert.equal((await call("GET", "/history?kind=stock&symbol=ZZZ")).status, 404);
  assert.equal((await call("GET", "/history?kind=stock&symbol=FPT")).body.points.at(-1)[1], 47350);
  assert.equal((await call("GET", "/history?kind=crypto&symbol=BTC&interval=m15")).status, 200);
});

test("the tables are closed to the public API roles", async () => {
  const tables = await rows(`SELECT relname, relrowsecurity AS rls, has_table_privilege('anon', oid, 'SELECT') OR has_table_privilege('authenticated', oid, 'INSERT') AS open
    FROM pg_class WHERE relname IN ('market_feeds','market_quotes','invest_orders','invest_holdings','invest_watchlist')`);
  assert.equal(tables.length, 5);
  assert.ok(tables.every((t) => t.rls && !t.open));
});

test("before the migration has run: prices work, orders and the portfolio say they are not ready", async () => {
  await db.exec("ALTER TABLE market_quotes RENAME TO q; ALTER TABLE market_feeds RENAME TO f; ALTER TABLE invest_orders RENAME TO o; ALTER TABLE invest_holdings RENAME TO h; ALTER TABLE invest_watchlist RENAME TO w");
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal((await call("GET", "/market?kind=stock")).body.quotes[0].price, 47350);
    for (const answer of [await order(), await call("GET", "/portfolio"), await call("GET", "/orders"), await call("GET", "/portfolio/history"), await call("PUT", "/watchlist/stock/FPT")]) {
      assert.equal(answer.status, 503);
      assert.match(answer.body.message, /đang được chuẩn bị/);
    }
    assert.equal(await balance(), 20000000);
  } finally {
    console.warn = warn;
    await db.exec("ALTER TABLE q RENAME TO market_quotes; ALTER TABLE f RENAME TO market_feeds; ALTER TABLE o RENAME TO invest_orders; ALTER TABLE h RENAME TO invest_holdings; ALTER TABLE w RENAME TO invest_watchlist");
  }
});
