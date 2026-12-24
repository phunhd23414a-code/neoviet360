// Shares and crypto: prices for everybody signed in, simulated orders and a portfolio for accounts with a database.
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { runOnce } = require("../utils/idempotency");
const { isSharedAccount } = require("../utils/dbHealth");
const { lockUser } = require("../payments/simulated.service");
const { STOCK_SITE, COINS } = require("../invest/sources");
const { INTERVALS, getMarket, getHistory, quoteProblem, isMissingTable, notReady } = require("../invest/market");
const { RULES, LIMITS, placeOrder, getPortfolio, getPortfolioHistory } = require("../invest/portfolio");
const { validateBody, investMarketSchema, investHistorySchema, investOrderSchema, investOrdersSchema, investAssetSchema } = require("../validation/schemas");

const MAX_WATCHED = 50;
const COIN_ORDER = new Map(COINS.map(({ symbol }, i) => [symbol, i])); // the large ones first; shares stay in the order of their codes
const listed = (quotes) => [...quotes].sort((a, b) => (COIN_ORDER.get(a.symbol) ?? 0) - (COIN_ORDER.get(b.symbol) ?? 0));

/** Handlers that need the tables of this feature: without them the answer is "not ready", not a server error. */
const withTables = (handler) => asyncHandler(async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    throw isMissingTable(error) ? notReady() : error;
  }
});

const market = asyncHandler(async (req, res) => {
  const { kind } = validateBody(investMarketSchema, req.query);
  const found = await getMarket(kind);
  if (!found) throw httpError(503, kind === "STOCK" ? "Chưa lấy được giá cổ phiếu. Bạn thử lại sau ít phút." : "Chưa lấy được giá tiền mã hóa. Bạn thử lại sau ít phút.");
  const { data, source, fetchedAt } = found;
  const now = new Date();
  const limits = isSharedAccount(req.user) ? LIMITS.shared : LIMITS.own;
  res.json({
    kind, source, fetchedAt, ...(kind === "STOCK" ? { asOf: data.asOf, site: STOCK_SITE } : { vndPerUsd: data.vndPerUsd }),
    rules: { fee: Number(RULES[kind].fee), tax: Number(RULES[kind].tax), lot: RULES[kind].lot, maxOrder: limits.order, maxDay: limits.day },
    quotes: (kind === "CRYPTO" ? listed(found.quotes) : found.quotes).map(({ details, ...quote }) => ({ ...quote, ...details, problem: quoteProblem(kind, { ...quote, details }, data, now) }))
  });
});

async function knownQuote(kind, symbol) {
  const found = await getMarket(kind);
  const quote = found?.quotes.find((q) => q.symbol === symbol);
  if (!quote) throw httpError(404, `Không có mã ${symbol} trong danh sách.`);
  return { quote, data: found.data };
}

/** Points in đồng. Past crypto prices are in dollars at the source and are turned into đồng at the current rate. */
const history = asyncHandler(async (req, res) => {
  const { kind, symbol, interval } = validateBody(investHistorySchema, req.query);
  if (kind === "STOCK" && interval !== "d1") throw httpError(400, "Cổ phiếu chỉ có giá theo ngày.");
  const { quote, data } = await knownQuote(kind, symbol);
  const found = await getHistory(kind, symbol, interval, quote);
  if (!found) throw httpError(503, "Chưa lấy được giá quá khứ. Bạn thử lại sau ít phút.");
  const rate = data.vndPerUsd || 1;
  const points = rate === 1 ? found.points : found.points.map(([at, usd]) => [at, Number((usd * rate).toPrecision(8))]);
  res.json({ kind, symbol, interval, source: found.source, fetchedAt: found.fetchedAt, points, stats: found.stats || null });
});

const portfolio = withTables(async (req, res) => res.json(await getPortfolio(req.userId)));
const portfolioHistory = withTables(async (req, res) => res.json(await getPortfolioHistory(req.userId)));

const orders = withTables(async (req, res) => {
  const { kind = null, symbol = null, limit, offset } = validateBody(investOrdersSchema, req.query);
  res.json(await prisma.$queryRaw`
    SELECT id, kind, symbol, side, quantity::text AS quantity, price::float8 AS price, priced_at AS "pricedAt", amount::float8 AS amount, fee::float8 AS fee,
           tax::float8 AS tax, (amount - fee - tax - cost)::float8 AS profit, created_at AS "createdAt"
      FROM invest_orders
     WHERE user_id = ${req.userId} AND (CAST(${kind}::text AS text) IS NULL OR kind = ${kind}) AND (CAST(${symbol}::text AS text) IS NULL OR symbol = ${symbol})
     ORDER BY created_at DESC, id LIMIT CAST(${String(limit)}::text AS int) OFFSET CAST(${String(offset)}::text AS int)`);
});

const createOrder = withTables(async (req, res) => {
  const data = validateBody(investOrderSchema, req.body);
  await getMarket(data.kind); // asks the source when the shared prices are old; the order itself reads them inside its transaction
  const result = await runOnce({
    prisma, req, data,
    lock: (tx) => lockUser(tx, req.userId),
    work: (tx) => placeOrder(tx, { userId: req.userId, now: new Date(), auto: false, shared: isSharedAccount(req.user) }, data)
  });
  if (result.replayed) res.set("Idempotency-Replayed", "true");
  res.status(result.statusCode).json(result.body);
});

const watch = withTables(async (req, res) => {
  const { kind, symbol } = validateBody(investAssetSchema, req.params);
  await knownQuote(kind, symbol);
  const rows = await prisma.$queryRaw`
    INSERT INTO invest_watchlist (user_id, kind, symbol)
    SELECT ${req.userId}, ${kind}, ${symbol}
     WHERE (SELECT count(*) FROM invest_watchlist WHERE user_id = ${req.userId}) < CAST(${String(MAX_WATCHED)}::text AS int)
    ON CONFLICT (user_id, kind, symbol) DO UPDATE SET created_at = invest_watchlist.created_at RETURNING symbol`;
  if (!rows.length) throw httpError(409, `Bạn đang theo dõi ${MAX_WATCHED} mã. Hãy bỏ bớt trước khi thêm.`);
  res.json({ kind, symbol, watched: true });
});

const unwatch = withTables(async (req, res) => {
  const { kind, symbol } = validateBody(investAssetSchema, req.params);
  await prisma.$executeRaw`DELETE FROM invest_watchlist WHERE user_id = ${req.userId} AND kind = ${kind} AND symbol = ${symbol}`;
  res.json({ kind, symbol, watched: false });
});

/** GET /api/crypto, open to everybody: the list as it was before the invest API, now from the same prices. Empty when there are none. */
const cryptoPrices = asyncHandler(async (_req, res) => {
  const found = await getMarket("CRYPTO");
  res.json(listed(found?.quotes || []).map((q) => ({ symbol: q.symbol, name: q.name, priceUsd: q.priceUsd, change24h: q.change1d, source: found.source, fetchedAt: q.pricedAt })));
});

module.exports = { INTERVALS, market, history, portfolio, portfolioHistory, orders, createOrder, watch, unwatch, cryptoPrices };
