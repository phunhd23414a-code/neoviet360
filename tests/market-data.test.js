// Exchange rates: the main currencies, the copy in the database, and a time that is true. Shares and crypto: invest-prices.test.js.
const { it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-market-data";
const axios = require("axios");
const { Prisma } = require("@prisma/client");
const prisma = require("../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../neoviet360-backend/src/utils/dbHealth");
const { getFxRates } = require("../neoviet360-backend/src/services/marketData");

const keys = ["$queryRaw", "$transaction", "fxRate"];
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
  tables = { FxRate: [] };
  warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  set("$queryRaw", async () => [{ ok: 1 }]);
  set("$transaction", async (steps) => steps.forEach((step) => step()));
  set("fxRate", table("FxRate"));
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
const RATES = { AED: 3.67, AFN: 66.9, ALL: 83, AMD: 358, ANG: 1.8, AOA: 900, ARS: 1400, AUD: 1.5, AWG: 1.8, AZN: 1.7, USD: 1, EUR: 0.95, JPY: 162, GBP: 0.79, SGD: 1.33, KRW: 1340, CNY: 7.1, THB: 34, HKD: 7.8, VND: 26385 };

it("returns the main currencies with usable precision, whatever order the source lists them in", async () => {
  axios.get = async () => ({ data: { rates: RATES } });
  const result = await call(getFxRates);
  assert.deepEqual(result.slice(0, 5).map((r) => r.toCurrency), ["USD", "EUR", "JPY", "GBP", "SGD"]);
  assert.equal(result[0].rate, 1 / 26385);
  assert.equal(tables.FxRate.length, 10);
});

it("a sample never looks fresh; old real rates keep their own time", async () => {
  axios.get = blocked;
  assert.ok((await call(getFxRates)).every((r) => r.source === "demo-fallback" && r.fetchedAt.startsWith("2026-06-15")));
  assert.match(warnings.join("\n"), /"source":"exchangerate-api","status":403/);
  const old = { fromCurrency: "VND", toCurrency: "USD", rate: 1, source: "exchangerate-api", fetchedAt: new Date(Date.now() - 5 * 3600e3) };
  tables.FxRate = [old];
  assert.deepEqual(await call(getFxRates), [old]);
});

it("a cache that fails does not lose the fetched rates", async () => {
  set("fxRate", { ...table("FxRate"), findMany: async () => { throw Object.assign(new Error("x"), { code: "P2022" }); } });
  set("$transaction", async () => { throw new Error("down"); });
  axios.get = async () => ({ data: { rates: RATES } });
  assert.equal((await call(getFxRates))[0].source, "exchangerate-api");
});
