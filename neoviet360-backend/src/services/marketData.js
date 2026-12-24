// Exchange rates, cached for an hour in Postgres. Prices of shares and crypto: src/invest/.
// Order: fresh cache, then the live sources, then the old cache, then a fixed sample. `source` and `fetchedAt` always
// say which of these the caller got.
const axios = require("axios");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { checkDbAvailability, getDemoFxRates } = require("../utils/dbHealth");

const FRESH_MS = 60 * 60 * 1000;
const FX_CURRENCIES = ["USD", "EUR", "JPY", "GBP", "SGD", "AUD", "KRW", "CNY", "THB", "HKD"];

const positive = (value, what) => {
  const n = Number(value);
  if (!(Number.isFinite(n) && n > 0)) throw new Error(`invalid ${what}`);
  return n;
};

const FX_SOURCES = [{
  name: "exchangerate-api",
  // Quoted per USD: the VND-based answer is rounded to two significant digits (3.8e-5).
  url: "https://api.exchangerate-api.com/v4/latest/USD",
  parse: ({ rates }) => {
    const vnd = positive(rates?.VND, "VND rate");
    return FX_CURRENCIES.map((currency) => ({
      fromCurrency: "VND",
      toCurrency: currency,
      rate: positive(currency === "USD" ? 1 : rates[currency], `${currency} rate`) / vnd
    }));
  }
}];

async function fetchLive(sources) {
  for (const source of sources) {
    try {
      const { data } = await axios.get(source.url, { timeout: 3500 });
      const fetchedAt = new Date();
      return source.parse(data).map((row) => ({ ...row, source: source.name, fetchedAt }));
    } catch (error) {
      console.warn("[market-data] source failed:", JSON.stringify({ source: source.name, status: error?.response?.status || null, reason: error?.code || error?.message }));
    }
  }
  return null;
}

/** A cache problem is logged and never costs the caller the prices that were fetched. */
async function quietly(what, fn) {
  try {
    return await fn();
  } catch (error) {
    console.warn(`[market-data] ${what} failed:`, error?.code || error?.name);
    return null;
  }
}

/** The rows and whether the database is there. */
async function read({ sources, table, sample }) {
  const db = (await checkDbAvailability()).available;
  const cached = (db && await quietly("reading the cache", () => prisma[table].findMany({ orderBy: { fetchedAt: "desc" }, take: 20 }))) || [];
  if (cached.length && Date.now() - new Date(cached[0].fetchedAt).getTime() < FRESH_MS) return { db, rows: cached };

  const live = await fetchLive(sources);
  if (!live) return { db, rows: cached.length ? cached : sample() };
  if (db) {
    await quietly("writing the cache", () => prisma.$transaction([prisma[table].deleteMany(), prisma[table].createMany({ data: live })]));
  }
  return { db, rows: live };
}

const FX = { sources: FX_SOURCES, table: "fxRate", sample: getDemoFxRates };

const marketDataHandler = (kind) => asyncHandler(async (_req, res) => {
  const { db, rows } = await read(kind);
  if (!db) res.set("X-NeoViet-Mode", "demo");
  res.json(rows);
});

module.exports = {
  getFxRates: marketDataHandler(FX),
  currentFxRates: async () => (await read(FX)).rows
};
