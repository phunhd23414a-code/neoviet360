// Answers of the price sources, and an axios.get that serves them. A number instead of an answer is an HTTP error.
const VN_OFFSET = 7 * 3600e3;
/** A day in Vietnam, so the prices are never older than the test. */
const daysAgo = (n) => new Date(Date.now() + VN_OFFSET - n * 864e5).toISOString().slice(0, 10);

const stockRow = (symbol, over = {}) => ({
  ticker: symbol, company_name: `${symbol} Corporation`, exchange: "HOSE", sector: "Technology", close: 50, trading_status: "trading", last_trade_date: daysAgo(0),
  change_1d_pct: 1, change_5d_pct: 2, change_1m_pct: 3, risk_tier: "A", risk_score: 20, regulatory_ineligible: false, regulatory: null, ...over
});
const bundle = (scorecard, meta = {}) => ({ meta: { as_of_date: daysAgo(0), exchange_holidays: [], venue_changes: [], ...meta }, scorecard });

/** Closes in thousand đồng, the last one today. */
const ticker = (symbol, closes) => ({
  ticker: symbol,
  price_series: closes.map((value, i) => ({ time: daysAgo(closes.length - 1 - i), value })),
  ohlcv_recent: [{ time: daysAgo(1), open: 47, high: 48, low: 46, close: 47, volume: 1000 }, { time: daysAgo(0), open: 47, high: 47.5, low: 46.5, close: 47.35, volume: 1000 }]
});
const coin = (id, price, over = {}) => ({ id, current_price: price, last_updated: new Date().toISOString(), price_change_percentage_24h: 1, price_change_percentage_7d_in_currency: 2, ...over });

function upstream({ stocks = 503, histories = {}, gecko = 503, chart = 503, binance = 503, week, lore = 503, fx = 26000 } = {}) {
  const asked = [];
  const answer = (value) => {
    if (typeof value === "number") throw Object.assign(new Error(`<html>status ${value}</html>`), { response: { status: value } });
    return { data: value };
  };
  const get = async (url) => {
    asked.push(url);
    if (url.includes("dashboard_bundle")) return answer(stocks);
    if (url.includes("/data/tickers/")) return answer(histories[url.match(/tickers\/(\w+)\.json/)[1]] ?? 404);
    if (url.includes("coins/markets")) return answer(gecko);
    if (url.includes("market_chart")) return answer(chart);
    if (url.includes("windowSize=7d")) return answer(week ?? [{ symbol: "BTCUSDT", priceChangePercent: "5.16" }]);
    if (url.includes("binance")) return answer(binance);
    if (url.includes("coinlore")) return answer(typeof lore === "number" ? lore : { data: lore, info: { time: Math.floor(Date.now() / 1000) } });
    if (url.includes("exchangerate-api")) {
      return answer(fx === 26000 ? { rates: Object.fromEntries([["VND", fx], ...["USD", "EUR", "JPY", "GBP", "SGD", "AUD", "KRW", "CNY", "THB", "HKD"].map((c) => [c, 1])]) } : fx);
    }
    throw new Error(`unexpected request to ${url}`);
  };
  get.count = (part) => asked.filter((url) => url.includes(part)).length;
  return get;
}

module.exports = { daysAgo, stockRow, bundle, ticker, coin, upstream };
