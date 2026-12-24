// Prices of shares and crypto: every upstream row is checked, sources take over from each other, the last good prices stay,
// nobody storms a source, and an old price is not traded. No request leaves this machine.
const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-invest";
const axios = require("axios");
const prisma = require("../neoviet360-backend/src/config/prisma");
const health = require("../neoviet360-backend/src/utils/dbHealth");
const market = require("../neoviet360-backend/src/invest/market");
const sources = require("../neoviet360-backend/src/invest/sources");
const { bundle, stockRow, ticker, upstream, coin, daysAgo } = require("./fixtures/invest");

const saved = { get: axios.get, warn: console.warn, query: prisma.$queryRaw };
const setQuery = (value) => Object.defineProperty(prisma, "$queryRaw", { value, configurable: true, writable: true });
let warnings;
beforeEach(() => {
  warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  setQuery(async () => { throw new Error("no database"); });
  health.resetDbHealthCache();
  market._reset();
});
after(() => {
  axios.get = saved.get;
  console.warn = saved.warn;
  setQuery(saved.query);
  health.resetDbHealthCache();
});

describe("shares", () => {
  it("turns thousand đồng into đồng and keeps the tier, the sector and the notice", async () => {
    axios.get = upstream({ stocks: bundle([stockRow("FPT", { close: 47.35 }), stockRow("DVM", { exchange: "HNX", close: 2.3, risk_tier: "E", regulatory_ineligible: true, regulatory: { reason_text: "Bị hạn chế giao dịch", announce_date: "2026-10-08" } })]) });
    const { quotes, data } = await sources.fetchStocks();
    assert.equal(data.asOf, daysAgo(0));
    assert.deepEqual(quotes.map((q) => [q.symbol, q.price]), [["FPT", 47350], ["DVM", 2300]]);
    assert.equal(quotes[0].details.tier, "A");
    assert.equal(quotes[1].details.notice, "Bị hạn chế giao dịch");
  });

  it("drops rows that are not a price, and refuses an answer that is mostly broken, HTML or from the future", async () => {
    const good = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"].map((t) => stockRow(t));
    const bad = [{ close: 0 }, { close: -1 }, { close: "NaN" }, { close: null }, { last_trade_date: "2099-01-01" }].map((over, i) => stockRow(`X${i}X`, over));
    axios.get = upstream({ stocks: bundle([...good, ...bad, stockRow("<b>")]) });
    assert.deepEqual((await sources.fetchStocks()).quotes.map((q) => q.symbol), ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"]);
    for (const broken of [bundle([good[0], ...bad]), bundle([]), "<html>502</html>", null, {}, bundle(good, { as_of_date: "2099-01-01" })]) {
      axios.get = upstream({ stocks: broken });
      await assert.rejects(sources.fetchStocks(), Error);
    }
  });

  it("a history must be of the share that was asked for", async () => {
    axios.get = upstream({ histories: { FPT: ticker("FPT", [40, 41.5, null, -3, 47.35]) } });
    const { data } = await sources.fetchStockHistory("FPT");
    assert.deepEqual(data.points.map((p) => p[1]), [40000, 41500, 47350]);
    assert.deepEqual([data.stats.high, data.stats.low, data.stats.volume20], [48000, 46000, 1000]);
    axios.get = upstream({ histories: { FPT: ticker("VCB", [40, 41]) } });
    await assert.rejects(sources.fetchStockHistory("FPT"));
  });

  it("is not traded while it changes the exchange, without a session, or at an old price", () => {
    const data = { asOf: "2026-12-23", holidays: ["2027-01-01"], venueChanges: [{ from: "HNX", to: "HOSE", lastSession: "2026-12-23", effective: "2026-12-28" }] };
    const quote = (over = {}, details = {}) => ({ symbol: "SHS", pricedAt: "2026-12-23T08:00:00.000Z", ...over, details: { exchange: "HNX", status: "trading", ...details } });
    const at = (iso) => new Date(iso);
    const problem = (q, now, d = data) => market.quoteProblem("STOCK", q, d, at(now));
    assert.match(problem(quote(), "2026-12-24T03:00:00Z"), /chuyển từ HNX sang HOSE, giao dịch lại từ ngày 28\/12/);
    assert.match(problem(quote(), "2026-12-27T03:00:00Z"), /28\/12/, "the weekend before the first session on the new exchange");
    assert.equal(problem(quote(), "2026-12-23T10:00:00Z"), null);
    const hose = quote({}, { exchange: "HOSE" });
    assert.equal(problem(hose, "2026-12-24T03:00:00Z"), null);
    assert.match(problem(quote({}, { exchange: "HOSE", status: "suspended_transfer" }), "2026-12-24T03:00:00Z"), /28\/12/);
    assert.match(problem(quote({}, { exchange: "HOSE", status: "halted" }), "2026-12-24T03:00:00Z"), /đang ngừng giao dịch/);
    assert.match(problem(quote({ pricedAt: "2026-12-22T08:00:00.000Z" }, { exchange: "HOSE" }), "2026-12-24T03:00:00Z"), /không có giao dịch/);
    // One closed session may be missing: its data comes in the evening. Two may not.
    assert.equal(problem(hose, "2026-12-24T09:00:00Z"), null);
    assert.match(problem(hose, "2026-12-25T09:00:00Z"), /quá cũ/);
    assert.equal(market.missedSessions("2026-12-31", data.holidays, at("2027-01-04T09:00:00Z")), 1, "a holiday and a weekend are no sessions");
  });
});

describe("crypto", () => {
  it("prices are in dollars and in đồng at the app's own exchange rate", async () => {
    axios.get = upstream({ gecko: [coin("bitcoin", 47500, { price_change_percentage_7d_in_currency: 4.7 }), coin("nonsense", 1), coin("ethereum", "abc")] });
    const { source, quotes, data } = await market.getMarket("CRYPTO");
    assert.deepEqual([source, data.vndPerUsd, quotes.length], ["coingecko", 26000, 1]);
    assert.deepEqual([quotes[0].symbol, quotes[0].priceUsd, quotes[0].price, quotes[0].change7d], ["BTC", 47500, 1235000000, 4.7]);
  });

  it("falls back to Binance, then CoinLore; the reason in the log is only the status", async () => {
    axios.get = upstream({ gecko: 429, binance: [{ symbol: "BTCUSDT", lastPrice: "47434.58", priceChangePercent: "0.8", closeTime: Date.now() }] });
    assert.deepEqual((({ source, quotes: [q] }) => [source, q.priceUsd, q.change7d])(await sources.fetchCoins()), ["binance", 47434.58, 5.16]);
    assert.match(warnings.join(), /"source":"coingecko","status":429/);
    axios.get = upstream({ gecko: 429, binance: 451, lore: [{ symbol: "BTC", name: "Bitcoin", price_usd: "47000", percent_change_24h: "1" }, { symbol: "ETH", name: "Fake Ether", price_usd: "3" }] });
    assert.deepEqual((({ source, quotes }) => [source, quotes.map((q) => q.symbol)])(await sources.fetchCoins()), ["coinlore", ["BTC"]]);
  });

  it("an old price is not traded", () => {
    const quote = (minutes) => ({ name: "Bitcoin", pricedAt: new Date(Date.now() - minutes * 60000).toISOString(), details: {} });
    assert.equal(market.quoteProblem("CRYPTO", quote(9), {}), null);
    assert.match(market.quoteProblem("CRYPTO", quote(11), {}), /cũ hơn 10 phút/);
  });

  it("without an exchange rate there is no đồng price, so none is shown", async () => {
    axios.get = upstream({ gecko: [coin("bitcoin", 47500)], fx: 500 });
    assert.equal(await market.getMarket("CRYPTO"), null);
  });
});

describe("the copy in memory", () => {
  it("many readers at once cost one request; a source that is down is left alone for a while", async () => {
    axios.get = upstream({ stocks: bundle([stockRow("FPT")]) });
    const all = await Promise.all(Array.from({ length: 20 }, () => market.getMarket("STOCK")));
    assert.equal(axios.get.count("dashboard_bundle"), 1);
    assert.ok(all.every((m) => m.quotes[0].symbol === "FPT"));

    market._reset();
    axios.get = upstream({ stocks: 503 });
    assert.equal(await market.getMarket("STOCK"), null, "no price is made up");
    await market.getMarket("STOCK");
    assert.equal(axios.get.count("dashboard_bundle"), 1);
  });
});
