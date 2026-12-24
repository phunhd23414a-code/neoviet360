// Real prices from public sources. Shares: end-of-day data of the owner's VN Market Risk project (static files, after each
// session). Crypto: CoinGecko, then Binance, then CoinLore. Every row is checked here; nothing else of an answer is used.
const axios = require("axios");

const STOCK_SITE = "https://vn-market-risk-workspace.onrender.com";
const DAY_MS = 24 * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** The coins of the app: [symbol, name, CoinGecko id]. */
const COINS = [
  ["BTC", "Bitcoin", "bitcoin"], ["ETH", "Ethereum", "ethereum"], ["XRP", "XRP", "ripple"], ["BNB", "BNB", "binancecoin"],
  ["SOL", "Solana", "solana"], ["DOGE", "Dogecoin", "dogecoin"], ["TRX", "TRON", "tron"], ["ADA", "Cardano", "cardano"],
  ["LINK", "Chainlink", "chainlink"], ["AVAX", "Avalanche", "avalanche-2"], ["XLM", "Stellar", "stellar"], ["SUI", "Sui", "sui"],
  ["BCH", "Bitcoin Cash", "bitcoin-cash"], ["LTC", "Litecoin", "litecoin"], ["HBAR", "Hedera", "hedera-hashgraph"], ["DOT", "Polkadot", "polkadot"],
  ["UNI", "Uniswap", "uniswap"], ["NEAR", "NEAR Protocol", "near"], ["APT", "Aptos", "aptos"], ["ATOM", "Cosmos", "cosmos"]
].map(([symbol, name, id]) => ({ symbol, name, id }));
const COIN = new Map(COINS.map((coin) => [coin.symbol, coin]));

const get = async (url, timeout) => (await axios.get(url, { timeout, maxContentLength: 8_000_000, maxRedirects: 2 })).data;

const positive = (value, max = 1e12) => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 && n <= max ? n : null;
};
/** A change in percent, or null: 0 would be a statement. */
const percent = (value) => {
  const n = value === null || value === undefined || value === "" ? NaN : Number(value);
  return Number.isFinite(n) && n >= -100 && n < 1e6 ? n : null;
};
const text = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const isoDay = (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : null);
const vnDay = (date) => new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
/** Sorted by time, one point for each moment, only real numbers. */
const series = (points) => [...new Map(points.filter(([at, value]) => at && value)).entries()].sort(([a], [b]) => (a < b ? -1 : 1));
const enough = (points) => {
  if (points.length < 2) throw new Error("too few points");
  return points;
};

// ---------------------------------------------------------------- shares

/** Prices come in thousand đồng. */
function stockRow(row, asOf) {
  const symbol = text(row?.ticker, 12).toUpperCase();
  const close = positive(row?.close, 10_000);
  const day = isoDay(row?.last_trade_date);
  if (!/^[A-Z0-9]{3}$/.test(symbol) || !close || !day || day > asOf || !["HOSE", "HNX", "UPCOM"].includes(row.exchange)) return null;
  const tier = /^[A-E]$/.test(row.risk_tier) ? row.risk_tier : null;
  const notice = row.regulatory_ineligible === true ? text(row.regulatory?.reason_text, 200) : "";
  return {
    symbol, name: text(row.company_name, 120) || symbol, price: Math.round(close * 1000), priceUsd: null,
    change1d: percent(row.change_1d_pct), change7d: percent(row.change_5d_pct),
    pricedAt: `${day}T08:00:00.000Z`, // the session closes at 15:00 in Vietnam
    details: {
      exchange: row.exchange, sector: text(row.sector, 40), status: text(row.trading_status, 40) || "trading",
      change1m: percent(row.change_1m_pct), tier, score: tier ? percent(row.risk_score) : null,
      ...(row.regulatory_ineligible === true ? { notice: notice || "Không đủ điều kiện giao dịch ký quỹ", noticeDay: isoDay(row.regulatory?.announce_date) } : {})
    }
  };
}

async function fetchStocks(now = new Date()) {
  const body = await get(`${STOCK_SITE}/data/dashboard_bundle.json`, 6000);
  const asOf = isoDay(body?.meta?.as_of_date);
  if (!asOf || asOf > vnDay(now) || !Array.isArray(body.scorecard)) throw new Error("unexpected answer");
  const quotes = [...new Map(body.scorecard.map((row) => stockRow(row, asOf)).filter(Boolean).map((row) => [row.symbol, row])).values()];
  if (quotes.length < body.scorecard.length / 2 || !quotes.length) throw new Error("too few valid rows");
  const holidays = (Array.isArray(body.meta.exchange_holidays) ? body.meta.exchange_holidays : []).filter(isoDay);
  const venueChanges = (Array.isArray(body.meta.venue_changes) ? body.meta.venue_changes : [])
    .map((v) => ({ from: text(v?.from, 10), to: text(v?.to, 10), lastSession: isoDay(v?.last_session), effective: isoDay(v?.effective) }))
    .filter((v) => v.from && v.to && v.lastSession && v.effective);
  return { quotes, source: "vn-market-risk", data: { asOf, holidays, venueChanges } };
}

/** Daily closes since 2020, adjusted for dividends and splits, and figures of the last 250 sessions. In đồng. */
async function fetchStockHistory(symbol) {
  const body = await get(`${STOCK_SITE}/data/tickers/${encodeURIComponent(symbol)}.json`, 6000);
  if (body?.ticker !== symbol || !Array.isArray(body.price_series)) throw new Error("unexpected answer");
  const dong = (value) => { const n = positive(value, 10_000); return n && Math.round(n * 1000); };
  const points = enough(series(body.price_series.map((p) => [isoDay(p?.time), dong(p?.value)])));
  const sessions = (Array.isArray(body.ohlcv_recent) ? body.ohlcv_recent : [])
    .map((s) => ({ day: isoDay(s?.time), open: dong(s?.open), high: dong(s?.high), low: dong(s?.low), volume: Number.isFinite(s?.volume) && s.volume >= 0 ? s.volume : null }))
    .filter((s) => s.day && s.high && s.low);
  const volumes = sessions.slice(-20).map((s) => s.volume).filter((v) => v !== null);
  const year = points.slice(-250).map(([, close]) => close); // adjusted closes, like the chart: the sessions above are not adjusted for dividends and splits
  const stats = sessions.length ? {
    last: sessions.at(-1), sessions: year.length, high: Math.max(...year), low: Math.min(...year),
    volume20: volumes.length ? Math.round(volumes.reduce((a, b) => a + b, 0) / volumes.length) : null
  } : null;
  return { source: "vn-market-risk", data: { points, stats } };
}

// ---------------------------------------------------------------- crypto, in US dollars

/** Tries the sources in order; the first usable answer wins. An error is logged by its status only. */
async function firstOf(what, attempts) {
  for (const [source, load] of attempts) {
    try {
      return { source, value: await load() };
    } catch (error) {
      console.warn("[invest] source failed:", JSON.stringify({ what, source, status: error?.response?.status || null, reason: error?.code || error?.message }));
    }
  }
  throw new Error(`no source for ${what}`);
}

const coinRow = (coin, { price, change1d, change7d = null, at, spark = null }, now) => {
  const priceUsd = positive(price);
  const time = new Date(at);
  if (!coin || !priceUsd || Number.isNaN(time.getTime())) return null;
  return {
    symbol: coin.symbol, name: coin.name, priceUsd, change1d: percent(change1d), change7d: percent(change7d),
    pricedAt: new Date(Math.min(time.getTime(), now.getTime())).toISOString(), details: spark ? { spark } : {}
  };
};
const someCoins = (rows) => {
  const found = [...new Map(rows.filter(Boolean).map((row) => [row.symbol, row])).values()];
  if (!found.length) throw new Error("no valid rows");
  return found;
};
const list = (rows) => {
  if (!Array.isArray(rows)) throw new Error("unexpected answer");
  return rows;
};

const BINANCE = "https://data-api.binance.vision/api/v3"; // market data only; prices are in USDT
const binanceSymbols = encodeURIComponent(JSON.stringify(COINS.map((c) => `${c.symbol}USDT`)));

async function coinGecko(now) {
  const byId = new Map(COINS.map((c) => [c.id, c]));
  const rows = list(await get(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${COINS.map((c) => c.id).join(",")}&price_change_percentage=24h,7d&sparkline=true`, 4000));
  return someCoins(rows.map((r) => {
    const hours = Array.isArray(r?.sparkline_in_7d?.price) ? r.sparkline_in_7d.price.map((p) => positive(p)).filter(Boolean) : [];
    return coinRow(byId.get(r?.id), {
      price: r?.current_price, at: r?.last_updated, change1d: r?.price_change_percentage_24h, change7d: r?.price_change_percentage_7d_in_currency,
      spark: hours.length > 100 ? { at: now.toISOString(), points: hours.filter((_, i) => i % 6 === (hours.length - 1) % 6).map((p) => Number(p.toPrecision(5))) } : null
    }, now);
  }));
}

async function binance(now) {
  const coin = (row) => COIN.get(String(row?.symbol || "").replace(/USDT$/, ""));
  const [day, week] = await Promise.all([
    get(`${BINANCE}/ticker/24hr?symbols=${binanceSymbols}`, 4000),
    get(`${BINANCE}/ticker?windowSize=7d&symbols=${binanceSymbols}`, 4000).catch(() => null)
  ]);
  const weekly = new Map((Array.isArray(week) ? week : []).map((r) => [r?.symbol, r?.priceChangePercent]));
  return someCoins(list(day).map((r) => coinRow(coin(r), { price: r?.lastPrice, at: Number(r?.closeTime), change1d: r?.priceChangePercent, change7d: weekly.get(r?.symbol) }, now)));
}

/** The first hundred coins in one answer. Its change over 7 days differs from the other sources, so it is left out. */
async function coinLore(now) {
  const body = await get("https://api.coinlore.net/api/tickers/?start=0&limit=100", 4000);
  const first = (name) => String(name || "").toLowerCase().split(" ")[0];
  return someCoins(list(body?.data).map((r) => {
    const coin = COIN.get(r?.symbol); // several coins share a symbol: the name has to fit too
    return coin && (first(r.name) === first(coin.name) || r.nameid === "binance-coin")
      ? coinRow(coin, { price: r.price_usd, at: Number(body.info?.time) * 1000, change1d: r.percent_change_24h }, now) : null;
  }));
}

async function fetchCoins(now = new Date()) {
  const { source, value } = await firstOf("crypto prices", [["coingecko", () => coinGecko(now)], ["binance", () => binance(now)], ["coinlore", () => coinLore(now)]]);
  return { source, quotes: value };
}

/** m15: a day by quarter of an hour; h1: 30 days by hour; d1: a year by day. */
const INTERVALS = { m15: { days: 1, binance: "15m", limit: 97 }, h1: { days: 30, binance: "1h", limit: 721 }, d1: { days: 365, binance: "1d", limit: 366 } };

/** Points [moment, US dollars]: a day '2026-12-24' for d1, else milliseconds. */
async function fetchCoinHistory(symbol, interval) {
  const coin = COIN.get(symbol);
  const { days, binance: step, limit } = INTERVALS[interval];
  const moment = (ms) => { const n = positive(ms, 1e14); return n && (interval === "d1" ? new Date(n).toISOString().slice(0, 10) : n); };
  const { source, value } = await firstOf(`history of ${symbol}`, [
    ["coingecko", async () => {
      const rows = list((await get(`https://api.coingecko.com/api/v3/coins/${coin.id}/market_chart?vs_currency=usd&days=${days}`, 4000))?.prices);
      // A daily price is taken at midnight UTC: the close of the day before.
      const points = series(rows.map((p) => [moment(interval === "d1" ? p?.[0] - 1 : p?.[0]), positive(p?.[1])]));
      return enough(interval === "m15" ? points.filter((_, i) => i % 3 === (points.length - 1) % 3) : points);
    }],
    ["binance", async () => enough(series(list(await get(`${BINANCE}/klines?symbol=${symbol}USDT&interval=${step}&limit=${limit}`, 4000))
      .map((k) => [moment(interval === "d1" ? k?.[0] : Math.min(Number(k?.[6]), Date.now())), positive(k?.[4])])))]
  ]);
  return { source, data: { points: value.map(([at, usd]) => [at, Number(usd.toPrecision(8))]) } };
}

module.exports = { STOCK_SITE, COINS, DAY_MS, INTERVALS, vnDay, fetchStocks, fetchStockHistory, fetchCoins, fetchCoinHistory };
