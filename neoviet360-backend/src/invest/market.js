// The prices the app shows and trades at: one copy in Postgres, a short one in memory, and the sources behind them.
// A reader never waits for a source that somebody else is asking, and gets the last good prices when a source is down.
const { Prisma } = require("@prisma/client");
const prisma = require("../config/prisma");
const { checkDbAvailability } = require("../utils/dbHealth");
const { httpError } = require("../utils/httpError");
const { currentFxRates } = require("../services/marketData");
const { DAY_MS, INTERVALS, vnDay, fetchStocks, fetchStockHistory, fetchCoins, fetchCoinHistory } = require("./sources");

const MINUTE = 60 * 1000;
const KINDS = ["STOCK", "CRYPTO"];
const FRESH_MS = { STOCK: 30 * MINUTE, CRYPTO: 90 * 1000 };
const HISTORY_FRESH_MS = { m15: 10 * MINUTE, h1: 60 * MINUTE, d1: 6 * 60 * MINUTE };
const MEMORY_MS = 15 * 1000;
const LEASE_MS = 25 * 1000; // longer than all sources together; after a failure nobody asks again before it ends
const MAX_COIN_AGE_MS = 10 * MINUTE; // for an order

const memory = new Map(); // feed -> { at, value }
const leases = new Map(); // feed -> time, when there is no database
const running = new Map(); // feed -> promise

const _reset = () => [memory, leases, running].forEach((map) => map.clear());

/** The tables come with migration 20261224150000_investments. Until it has run, prices work from memory and orders say so. */
const isMissingTable = (error) => /42P01|P2021/.test(`${error?.code} ${error?.meta?.code}`) || /relation "[\w.]+" does not exist/.test(error?.message || "");

/** Work on the shared copy. A problem there is logged and never costs the reader the prices that are at hand. */
async function shared(what, fn) {
  if (!(await checkDbAvailability()).available) return null;
  try {
    return await fn();
  } catch (error) {
    console.warn(`[invest] ${what} failed:`, error?.meta?.code || error?.code || error?.name);
    return null;
  }
}

/** One load at a time for each feed in this process; everybody else waits for the same answer. */
function once(feed, load) {
  if (!running.has(feed)) running.set(feed, load().finally(() => running.delete(feed)));
  return running.get(feed);
}

/** True for the one caller, over all instances, that may ask the source now. */
async function claim(feed) {
  const until = new Date(Date.now() + LEASE_MS).toISOString();
  const now = new Date().toISOString();
  const rows = await shared("the lease", () => prisma.$queryRaw`
    INSERT INTO market_feeds (feed, retry_at) VALUES (${feed}, CAST(${until}::text AS timestamptz))
    ON CONFLICT (feed) DO UPDATE SET retry_at = EXCLUDED.retry_at
      WHERE market_feeds.retry_at IS NULL OR market_feeds.retry_at < CAST(${now}::text AS timestamptz)
    RETURNING feed`);
  if (rows) return rows.length === 1;
  if ((leases.get(feed) || 0) > Date.now()) return false;
  leases.set(feed, Date.now() + LEASE_MS);
  return true;
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * The value of a feed: { ...value, fetchedAt }. `read` gets the shared copy, `load` asks the source, `save` stores it.
 * Returns null when nobody ever got an answer.
 */
async function feedValue(feed, { isFresh, read, load, save }) {
  const inMemory = memory.get(feed);
  if (inMemory && Date.now() - inMemory.at < MEMORY_MS && isFresh(inMemory.value)) return inMemory.value;
  return once(feed, async () => {
    const remember = (value) => {
      if (value) memory.set(feed, { at: Date.now(), value });
      return value;
    };
    const held = (await shared("reading prices", read)) || inMemory?.value || null;
    if (held && isFresh(held)) return remember(held);
    if (!(await claim(feed))) {
      // Another instance is asking, or the source has just failed.
      for (let i = 0; !held && i < 4; i += 1) {
        await wait(process.env.NODE_ENV === "test" ? 5 : 800);
        const theirs = await shared("reading prices", read);
        if (theirs) return remember(theirs);
      }
      return remember(held);
    }
    try {
      const fetched = await load(held);
      await shared("saving prices", () => save(fetched));
      leases.delete(feed);
      return remember((await shared("reading prices", read)) || fetched);
    } catch (error) {
      console.warn("[invest] no new prices:", JSON.stringify({ feed, status: error?.response?.status || null, reason: error?.code || error?.message }));
      return remember(held);
    }
  });
}

// ---------------------------------------------------------------- newest prices

async function readMarket(kind) {
  const [[feed], quotes] = await Promise.all([
    prisma.$queryRaw`SELECT data, source, fetched_at AS "fetchedAt" FROM market_feeds WHERE feed = ${kind} AND fetched_at IS NOT NULL`,
    prisma.$queryRaw`
      SELECT symbol, name, price::float8 AS price, price_usd::float8 AS "priceUsd", change_1d AS "change1d", change_7d AS "change7d",
             priced_at AS "pricedAt", details FROM market_quotes WHERE kind = ${kind} ORDER BY symbol`
  ]);
  return feed && quotes.length ? { kind, source: feed.source, data: feed.data, fetchedAt: new Date(feed.fetchedAt).toISOString(), quotes: quotes.map((q) => ({ ...q, pricedAt: new Date(q.pricedAt).toISOString() })) } : null;
}

/** Quotes and the state of their feed in one statement. An older price never replaces a newer one; the last small chart stays. */
const saveMarket = ({ kind, source, data, quotes, fetchedAt }) => prisma.$executeRaw`
  WITH saved AS (
    INSERT INTO market_quotes (kind, symbol, name, price, price_usd, change_1d, change_7d, priced_at, source, details)
    SELECT ${kind}, r.symbol, r.name, r.price, r."priceUsd", r."change1d", r."change7d", r."pricedAt", ${source}, r.details
      FROM jsonb_to_recordset(CAST(${JSON.stringify(quotes)}::text AS jsonb))
        AS r(symbol text, name text, price numeric, "priceUsd" numeric, "change1d" float8, "change7d" float8, "pricedAt" timestamptz, details jsonb)
    ON CONFLICT (kind, symbol) DO UPDATE SET name = EXCLUDED.name, price = EXCLUDED.price, price_usd = EXCLUDED.price_usd,
      change_1d = EXCLUDED.change_1d, change_7d = EXCLUDED.change_7d, priced_at = EXCLUDED.priced_at, source = EXCLUDED.source,
      details = CASE WHEN EXCLUDED.kind = 'CRYPTO' THEN market_quotes.details || EXCLUDED.details ELSE EXCLUDED.details END
      WHERE EXCLUDED.priced_at >= market_quotes.priced_at
  )
  INSERT INTO market_feeds (feed, data, source, fetched_at) VALUES (${kind}, CAST(${JSON.stringify(data)}::text AS jsonb), ${source}, CAST(${fetchedAt}::text AS timestamptz))
  ON CONFLICT (feed) DO UPDATE SET data = EXCLUDED.data, source = EXCLUDED.source, fetched_at = EXCLUDED.fetched_at, retry_at = NULL`;

/** Đồng for one US dollar: the rate of the app's exchange page, so both pages agree and every crypto source gives the same đồng price. */
async function dollarRate(held) {
  const row = (await currentFxRates()).find((r) => r.toCurrency === "USD" && r.source !== "demo-fallback");
  const rate = row ? 1 / Number(row.rate) : held?.data?.vndPerUsd;
  if (!(Number.isFinite(rate) && rate > 0)) throw new Error("no exchange rate");
  return Number(rate.toFixed(4));
}

async function loadMarket(kind, held) {
  if (kind === "STOCK") return { kind, ...(await fetchStocks()), fetchedAt: new Date().toISOString() };
  const [{ source, quotes }, vndPerUsd] = await Promise.all([fetchCoins(), dollarRate(held)]);
  return {
    kind, source, data: { vndPerUsd }, fetchedAt: new Date().toISOString(),
    quotes: quotes.map((q) => ({ ...q, price: Number(new Prisma.Decimal(q.priceUsd).mul(vndPerUsd).toFixed(8)) }))
  };
}

/** { kind, source, data, fetchedAt, quotes: [...] } or null. */
const getMarket = (kind) => feedValue(kind, {
  isFresh: (value) => Date.now() - new Date(value.fetchedAt).getTime() < FRESH_MS[kind],
  read: () => readMarket(kind),
  load: (held) => loadMarket(kind, held),
  save: saveMarket
});

// ---------------------------------------------------------------- history

/** { points: [[day or ms, price]], stats? } in đồng for shares and in US dollars for crypto, or null. `quote` is the newest price. */
const getHistory = (kind, symbol, interval, quote) => {
  const feed = `history/${kind}/${symbol}/${interval}`;
  const isFresh = ({ fetchedAt, points }) => {
    const age = Date.now() - new Date(fetchedAt).getTime();
    if (kind === "CRYPTO") return age < HISTORY_FRESH_MS[interval];
    return age < DAY_MS && (points.at(-1)[0] >= quote.pricedAt.slice(0, 10) || age < FRESH_MS.STOCK);
  };
  return feedValue(feed, {
    isFresh,
    read: async () => {
      const [row] = await prisma.$queryRaw`SELECT data, source, fetched_at AS "fetchedAt" FROM market_feeds WHERE feed = ${feed} AND fetched_at IS NOT NULL`;
      return row ? { ...row.data, source: row.source, fetchedAt: new Date(row.fetchedAt).toISOString() } : null;
    },
    load: async () => {
      const { source, data } = kind === "STOCK" ? await fetchStockHistory(symbol) : await fetchCoinHistory(symbol, interval);
      return { ...data, source, fetchedAt: new Date().toISOString() };
    },
    save: ({ source, fetchedAt, ...data }) => prisma.$executeRaw`
      INSERT INTO market_feeds (feed, data, source, fetched_at) VALUES (${feed}, CAST(${JSON.stringify(data)}::text AS jsonb), ${source}, CAST(${fetchedAt}::text AS timestamptz))
      ON CONFLICT (feed) DO UPDATE SET data = EXCLUDED.data, source = EXCLUDED.source, fetched_at = EXCLUDED.fetched_at, retry_at = NULL`
  });
};

// ---------------------------------------------------------------- may it be traded at this price?

/** 28/12, without the year: error messages lose every run of six digits (observability/redact.js). */
const dayMonth = (iso) => iso.split("-").slice(1).reverse().map(Number).join("/");

/** Sessions that have closed (15:30 with the publication) after `asOf`. */
function missedSessions(asOf, holidays, now) {
  const local = new Date(now.getTime() + 7 * 60 * MINUTE);
  const today = local.toISOString().slice(0, 10);
  const closed = local.getUTCHours() * 60 + local.getUTCMinutes() >= 15 * 60 + 30;
  let count = 0;
  for (let t = Date.parse(asOf) + DAY_MS; count < 10; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (day > today || (day === today && !closed)) break;
    if (![0, 6].includes(new Date(t).getUTCDay()) && !holidays.includes(day)) count += 1;
  }
  return count;
}

/** Why no order can be filled at this quote, in words for the customer, or null. */
function quoteProblem(kind, quote, data, now = new Date()) {
  if (kind === "CRYPTO") {
    return now.getTime() - new Date(quote.pricedAt).getTime() > MAX_COIN_AGE_MS
      ? `Giá ${quote.name} đã cũ hơn 10 phút và chưa lấy được giá mới. Bạn thử lại sau ít phút.` : null;
  }
  const { exchange, status } = quote.details;
  const today = vnDay(now);
  // During the move the source may already name the new exchange.
  const move = (data.venueChanges || []).find((v) => (v.from === exchange || status === "suspended_transfer") && today > v.lastSession && today < v.effective);
  if (move) {
    return `${quote.symbol} tạm ngừng giao dịch để chuyển từ ${move.from} sang ${move.to}, giao dịch lại từ ngày ${dayMonth(move.effective)}.`;
  }
  if (status !== "trading") return `${quote.symbol} đang ngừng giao dịch.`;
  if (quote.pricedAt.slice(0, 10) < data.asOf) return `${quote.symbol} không có giao dịch trong phiên ${dayMonth(data.asOf)} nên chưa có giá để khớp lệnh.`;
  if (missedSessions(data.asOf, data.holidays || [], now) > 1) return `Giá mới nhất là của phiên ${dayMonth(data.asOf)}, đã quá cũ để đặt lệnh. Bạn thử lại khi có giá phiên mới.`;
  return null;
}

const PREPARING = "Phần đầu tư đang được chuẩn bị nên chưa dùng được. Bạn quay lại sau nhé.";
const notReady = () => httpError(503, PREPARING);

module.exports = { KINDS, INTERVALS, getMarket, getHistory, quoteProblem, missedSessions, isMissingTable, notReady, _reset };
