// Exchange rates and crypto prices: the main currencies, a second source, and a time that is true.
const { it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-market-data";
const axios = require("axios");
const { Prisma } = require("@prisma/client");
const prisma = require("../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../neoviet360-backend/src/utils/dbHealth");
const { getFxRates, getCryptoPrices } = require("../neoviet360-backend/src/services/marketData");

const keys = ["$queryRaw", "$transaction", "fxRate", "cryptoPrice"];
const saved = { get: axios.get, warn: console.warn, prisma: keys.map((k) => [k, prisma[k]]) };
const set = (key, value) => Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
let tables;
let warnings;

// Like Prisma: a field the model does not have is refused.
const table = (model) => {
  const fields = new Set(Prisma.dmmf.datamodel.models.find((m) => m.name === model).fields.map((f) => f.name));
  return {
    findMany: async () => [...tables[model]],
    deleteMany: () => () => { tables[model] = []; },
    createMany: ({ data }) => () => {
      data.forEach((row) => Object.keys(row).forEach((k) => { if (!fields.has(k)) throw new Error(`Unknown argument ${k}`); }));
      tables[model] = data;
    }
  };
};
beforeEach(() => {
  tables = { FxRate: [], CryptoPrice: [] };
  warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  set("$queryRaw", async () => [{ ok: 1 }]);
  set("$transaction", async (steps) => steps.forEach((step) => step()));
  set("fxRate", table("FxRate"));
  set("cryptoPrice", table("CryptoPrice"));
  resetDbHealthCache();
});
after(() => {
  axios.get = saved.get;
  console.warn = saved.warn;
  saved.prisma.forEach(([k, v]) => set(k, v));
  resetDbHealthCache();
});
const call = (handler) => new Promise((resolve, reject) => handler({}, { set() {}, json: resolve }, reject));
const blocked = async () => { throw Object.assign(new Error("blocked"), { response: { status: 403 } }); };
const coinlore = [{ symbol: "BTC", name: "Bitcoin", price_usd: "47253.24", percent_change_24h: "5.23", market_cap_usd: "943687525626.33" }];

it("returns the main currencies with usable precision, whatever order the source lists them in", async () => {
  const rates = { AED: 3.67, AFN: 66.9, ALL: 83, AMD: 358, ANG: 1.8, AOA: 900, ARS: 1400, AUD: 1.5, AWG: 1.8, AZN: 1.7, USD: 1, EUR: 0.95, JPY: 162, GBP: 0.79, SGD: 1.33, KRW: 1340, CNY: 7.1, THB: 34, HKD: 7.8, VND: 26385 };
  axios.get = async () => ({ data: { rates } });
  const result = await call(getFxRates);
  assert.deepEqual(result.slice(0, 5).map((r) => r.toCurrency), ["USD", "EUR", "JPY", "GBP", "SGD"]);
  assert.equal(result[0].rate, 1 / 26385);
  assert.equal(tables.FxRate.length, 10);
});

it("uses the second crypto source when the first refuses, logs the status, and caches the answer", async () => {
  axios.get = async (url) => (url.includes("coingecko") ? blocked() : { data: coinlore });
  const [btc] = await call(getCryptoPrices);
  assert.deepEqual([btc.symbol, btc.priceUsd, btc.change24h, btc.source], ["BTC", 47253.24, 5.23, "coinlore"]);
  assert.match(warnings.join("\n"), /"source":"coingecko","status":403/);
  axios.get = async () => assert.fail("a fresh cache needs no request");
  assert.equal((await call(getCryptoPrices))[0].source, "coinlore");
});

it("a sample never looks fresh; old real prices keep their own time", async () => {
  axios.get = blocked;
  const sample = await call(getCryptoPrices);
  assert.ok(sample.every((p) => p.source === "demo-fallback" && p.fetchedAt.startsWith("2026-06-17")));
  assert.ok((await call(getFxRates)).every((r) => r.source === "demo-fallback" && r.fetchedAt.startsWith("2026-06-17")));
  const old = { symbol: "BTC", priceUsd: 1, source: "coinlore", fetchedAt: new Date(Date.now() - 5 * 3600e3) };
  tables.CryptoPrice = [old];
  assert.deepEqual(await call(getCryptoPrices), [old]);
});

it("a cache that fails does not lose the fetched prices", async () => {
  set("cryptoPrice", { ...table("CryptoPrice"), findMany: async () => { throw Object.assign(new Error("x"), { code: "P2022" }); } });
  set("$transaction", async () => { throw new Error("down"); });
  axios.get = async (url) => (url.includes("coingecko") ? blocked() : { data: coinlore });
  assert.equal((await call(getCryptoPrices))[0].source, "coinlore");
});
