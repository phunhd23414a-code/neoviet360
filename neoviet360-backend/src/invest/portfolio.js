// Simulated orders and the portfolio they make, for shares and crypto alike. The money in the account really changes inside
// the app; no order reaches a market. Every sum is a Decimal; đồng amounts are whole.
const { Prisma } = require("@prisma/client");
const prisma = require("../config/prisma");
const { httpError } = require("../utils/httpError");
const { startOfVnDay } = require("../utils/budgetSpending");
const simulated = require("../payments/simulated.service");
const { DAY_MS, vnDay } = require("./sources");
const { getMarket, getHistory, quoteProblem } = require("./market");

const { Decimal } = Prisma;
/** Shares of the amount, what a unit of trade is, and how far the price on the page may be from the current one. */
const RULES = {
  STOCK: { fee: "0.0015", tax: "0.001", lot: 100, tolerance: 0 },
  CRYPTO: { fee: "0.002", tax: "0", lot: null, tolerance: 0.002 } // smaller than the fees of buying and selling again
};
const MIN_COIN_ORDER = 10_000;
/** In đồng, for one order and for all purchases of one day. The public account is shared by strangers. */
const LIMITS = { shared: { order: 30_000_000, day: 30_000_000 }, own: { order: 500_000_000, day: 1_000_000_000 } };

const dong = (value) => new Decimal(value).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
const vi = (value, digits = 0) => Number(value).toLocaleString("vi-VN", { maximumFractionDigits: digits });
const money = (value) => `${vi(value)} ₫`;
/** For error messages, which lose every run of six digits (observability/redact.js): 30 triệu đồng. */
const millions = (value) => `${vi(Number(value) / 1e6, 1)} triệu đồng`;
const unitPrice = (value) => `${vi(value, Number(value) >= 1000 ? 0 : 2)} ₫`;

/** What an order costs or brings: { amount, fee, tax, total }. */
function orderSums(kind, side, quantity, price) {
  const amount = dong(new Decimal(quantity).mul(price));
  const fee = dong(amount.mul(RULES[kind].fee));
  const tax = side === "SELL" ? dong(amount.mul(RULES[kind].tax)) : new Decimal(0);
  return { amount, fee, tax, total: side === "BUY" ? amount.add(fee) : amount.sub(fee).sub(tax) };
}

/** The holding after an order. Average cost: units sold take their share of the cost with them, the last one takes the rest. */
function applyOrder(holding, { side, quantity, amount, fee }) {
  const held = new Decimal(holding?.quantity || 0);
  const cost = new Decimal(holding?.cost || 0);
  if (side === "BUY") return { quantity: held.add(quantity), cost: cost.add(amount).add(fee), sold: null };
  const sold = held.eq(quantity) ? cost : dong(cost.mul(quantity).div(held));
  return { quantity: held.sub(quantity), cost: cost.sub(sold), sold };
}

/** The quote inside the transaction, from the shared table: what other instances see too. */
async function lockedQuote(tx, kind, symbol) {
  const [row] = await tx.$queryRaw`
    SELECT q.symbol, q.name, q.price::text AS price, q.priced_at AS "pricedAt", q.details, f.data
      FROM market_quotes q JOIN market_feeds f ON f.feed = q.kind WHERE q.kind = ${kind} AND q.symbol = ${symbol}`;
  if (!row) throw httpError(404, `Chưa có giá của ${symbol} nên chưa đặt lệnh được.`);
  return { ...row, pricedAt: new Date(row.pricedAt).toISOString() };
}

/** Runs inside the caller's transaction, with the user row locked. Checks come first; a refused order writes nothing. */
async function placeOrder(tx, ctx, { kind, symbol, side, quantity, price, accountId }) {
  const rules = RULES[kind];
  const quote = await lockedQuote(tx, kind, symbol);
  const problem = quoteProblem(kind, quote, quote.data, ctx.now);
  if (problem) throw httpError(409, problem);
  const units = new Decimal(quantity);
  if (rules.lot && !units.mod(rules.lot).isZero()) throw httpError(400, `Cổ phiếu mua bán theo lô ${rules.lot}: nhập ${rules.lot}, ${2 * rules.lot}, ${3 * rules.lot}…`);
  // The customer gets the price on the page while it is close enough to the current one.
  const shown = new Decimal(price);
  if (shown.sub(quote.price).abs().gt(new Decimal(quote.price).mul(rules.tolerance))) {
    throw httpError(409, `Giá ${symbol} vừa thay đổi. Bạn xem lại giá mới rồi đặt lệnh lần nữa.`);
  }

  const sums = orderSums(kind, side, units, shown);
  const buying = side === "BUY";
  const [holding] = await tx.$queryRaw`
    SELECT quantity::text AS quantity, cost::text AS cost FROM invest_holdings
     WHERE user_id = ${ctx.userId} AND kind = ${kind} AND symbol = ${symbol} FOR UPDATE`;
  if (!buying && units.gt(holding?.quantity || 0)) {
    throw httpError(400, holding ? `Bạn không có đủ ${symbol} để bán số lượng này.` : `Bạn chưa có ${symbol} để bán.`);
  }
  if (!sums.amount.gt(0) || !sums.total.gt(0)) throw httpError(400, "Số lượng này quá nhỏ để đặt lệnh.");
  if (buying && kind === "CRYPTO" && sums.amount.lt(MIN_COIN_ORDER)) throw httpError(400, `Mỗi lần mua từ ${money(MIN_COIN_ORDER)} trở lên.`);

  const limits = ctx.shared ? LIMITS.shared : LIMITS.own;
  if (sums.amount.gt(limits.order)) throw httpError(400, `Mỗi lệnh tối đa ${millions(limits.order)} (mô phỏng).`);
  const account = await simulated.sourceAccount(tx, ctx.userId, accountId);
  await simulated.checkDay(tx, ctx, 0); // the number of simulated payments of a day
  if (buying) {
    const [today] = await tx.$queryRaw`
      SELECT COALESCE(sum(amount), 0)::text AS bought FROM invest_orders
       WHERE user_id = ${ctx.userId} AND side = 'BUY' AND created_at >= CAST(${startOfVnDay(ctx.now).toISOString()}::text AS timestamptz)`;
    if (sums.amount.add(today.bought).gt(limits.day)) throw httpError(429, `Hôm nay tài khoản này đã mua ${millions(today.bought)}, tối đa ${millions(limits.day)} mỗi ngày (mô phỏng).`);
  }

  const next = applyOrder(holding, { side, quantity: units, ...sums });
  let balance;
  if (buying) {
    balance = await simulated.debit(tx, ctx.userId, account.id, sums.total);
  } else {
    const [row] = await tx.$queryRaw`
      UPDATE accounts SET balance = balance + CAST(${sums.total.toFixed()}::text AS numeric), updated_at = now() AT TIME ZONE 'UTC' WHERE id = ${account.id} RETURNING balance::text AS balance`;
    balance = Number(row.balance);
  }
  // A move between money and shares: neither spending nor income (utils/monthly.js, utils/userSpending.js).
  const costs = sums.fee.add(sums.tax);
  const id = await simulated.record(tx, ctx, {
    kind: "invest", from: buying ? account.id : null, to: buying ? null : account.id, amount: sums.total, type: "TRANSFER", category: "INVESTMENT",
    description: `${buying ? "Mua" : "Bán"} ${vi(units, 8)} ${symbol}, giá ${unitPrice(shown)}, ${sums.tax.gt(0) ? "phí và thuế" : "phí"} ${money(costs)}`
  });
  const at = ctx.now.toISOString();
  await tx.$executeRaw`
    INSERT INTO invest_orders (id, user_id, account_id, kind, symbol, side, quantity, price, priced_at, amount, fee, tax, cost, created_at)
    VALUES (${id}, ${ctx.userId}, ${account.id}, ${kind}, ${symbol}, ${side}, CAST(${units.toFixed()}::text AS numeric), CAST(${shown.toFixed()}::text AS numeric),
            CAST(${quote.pricedAt}::text AS timestamptz), CAST(${sums.amount.toFixed()}::text AS numeric), CAST(${sums.fee.toFixed()}::text AS numeric),
            CAST(${sums.tax.toFixed()}::text AS numeric), CAST(${next.sold?.toFixed() ?? null}::text AS numeric), CAST(${at}::text AS timestamptz))`;
  if (next.quantity.isZero()) {
    await tx.$executeRaw`DELETE FROM invest_holdings WHERE user_id = ${ctx.userId} AND kind = ${kind} AND symbol = ${symbol}`;
  } else {
    await tx.$executeRaw`
      INSERT INTO invest_holdings (user_id, kind, symbol, quantity, cost, updated_at)
      VALUES (${ctx.userId}, ${kind}, ${symbol}, CAST(${next.quantity.toFixed()}::text AS numeric), CAST(${next.cost.toFixed()}::text AS numeric), CAST(${at}::text AS timestamptz))
      ON CONFLICT (user_id, kind, symbol) DO UPDATE SET quantity = EXCLUDED.quantity, cost = EXCLUDED.cost, updated_at = EXCLUDED.updated_at`;
  }
  return {
    id, kind, symbol, name: quote.name, side, quantity: units.toFixed(), price: Number(shown), pricedAt: quote.pricedAt,
    amount: Number(sums.amount), fee: Number(sums.fee), tax: Number(sums.tax), total: Number(sums.total),
    profit: next.sold ? Number(sums.total.sub(next.sold)) : null,
    accountId: account.id, balance, createdAt: at, ...simulated.SIMULATED
  };
}

// ---------------------------------------------------------------- the portfolio

/** The price before the last change. Shares move in steps of 10 đồng or more, so the rounding of the percentage is undone. */
function previousPrice(kind, price, change) {
  if (change === null || change <= -100) return null;
  const before = new Decimal(price).div(new Decimal(change).div(100).add(1));
  return kind === "STOCK" ? before.div(10).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).mul(10) : before;
}

/**
 * One holding at today's price. `netQuantity` and `netAmount` are what was bought minus sold since the previous price (the last session
 * of a share, 24 hours of a coin): those units only gained or lost since their own order.
 */
function valueHolding(row, quote) {
  const quantity = new Decimal(row.quantity);
  const cost = new Decimal(row.cost);
  const base = { kind: row.kind, symbol: row.symbol, quantity: quantity.toFixed(), cost: Number(cost), averageCost: Number(cost.div(quantity).toDecimalPlaces(2)) };
  if (!quote) return { ...base, name: row.symbol, price: null, value: null, profit: null, profitPercent: null, today: null };
  const value = dong(quantity.mul(quote.price));
  const profit = value.sub(cost);
  const before = previousPrice(row.kind, quote.price, quote.change1d);
  return {
    ...base, name: quote.name, price: quote.price, change1d: quote.change1d, pricedAt: quote.pricedAt, value: Number(value),
    profit: Number(profit), profitPercent: cost.gt(0) ? Number(profit.div(cost).mul(100).toDecimalPlaces(2)) : null,
    today: before && Number(dong(value.sub(quantity.sub(row.netQuantity).mul(before)).sub(row.netAmount)))
  };
}

const sum = (rows, key) => Number(rows.reduce((total, row) => total.add(row[key] || 0), new Decimal(0)));

/** Holdings at the newest prices, totals, and the watchlist. Holdings without a price are named, not counted as zero. */
async function getPortfolio(userId, now = new Date()) {
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  const markets = Object.fromEntries((await Promise.all(["STOCK", "CRYPTO"].map(getMarket))).filter(Boolean).map((m) => [m.kind, m]));
  const [rows, [sold], watch] = await Promise.all([
    prisma.$queryRaw`
      SELECT h.kind, h.symbol, h.quantity::text AS quantity, h.cost::text AS cost,
             COALESCE(sum(CASE o.side WHEN 'BUY' THEN o.quantity ELSE -o.quantity END), 0)::text AS "netQuantity",
             COALESCE(sum(CASE o.side WHEN 'BUY' THEN o.amount ELSE -o.amount END), 0)::text AS "netAmount"
        FROM invest_holdings h
        LEFT JOIN market_quotes q ON q.kind = h.kind AND q.symbol = h.symbol
        LEFT JOIN invest_orders o ON o.user_id = h.user_id AND o.kind = h.kind AND o.symbol = h.symbol
         AND CASE h.kind WHEN 'STOCK' THEN o.priced_at >= q.priced_at ELSE o.created_at > CAST(${dayAgo}::text AS timestamptz) END
       WHERE h.user_id = ${userId} AND h.quantity > 0 GROUP BY h.kind, h.symbol, h.quantity, h.cost`,
    prisma.$queryRaw`
      SELECT count(*)::int AS orders, COALESCE(sum(amount - fee - tax - cost) FILTER (WHERE side = 'SELL'), 0)::float8 AS realized
        FROM invest_orders WHERE user_id = ${userId}`,
    prisma.$queryRaw`SELECT kind, symbol FROM invest_watchlist WHERE user_id = ${userId} ORDER BY created_at`
  ]);
  const holdings = rows.map((row) => valueHolding(row, markets[row.kind]?.quotes.find((q) => q.symbol === row.symbol)))
    .sort((a, b) => (b.value || 0) - (a.value || 0));
  const priced = holdings.filter((h) => h.value !== null);
  const cost = sum(priced, "cost");
  const profit = sum(priced, "profit");
  return {
    holdings, watch, orders: sold.orders, realized: sold.realized,
    value: sum(priced, "value"), cost, profit, profitPercent: cost ? Number(((profit / cost) * 100).toFixed(2)) : null, today: sum(priced, "today"),
    unpriced: holdings.filter((h) => h.value === null).map((h) => h.symbol),
    priceDates: { STOCK: markets.STOCK?.data.asOf || null, CRYPTO: markets.CRYPTO?.fetchedAt || null }
  };
}

const MAX_POINTS = 370;

/**
 * Value and cost of the portfolio at the end of each day, from the orders and the closing prices of those days.
 * A day without a price of its own uses the last one before it; before the first known close that is the price of the order itself.
 * @param {{ orders: object[], closes: Map<string, [string, number][]>, today: string }} input closes in đồng, sorted by day
 */
function valueSeries({ orders, closes, today }) {
  if (!orders.length) return [];
  const byDay = orders.map((o) => ({ ...o, key: `${o.kind}/${o.symbol}`, day: vnDay(new Date(o.createdAt)) }));
  const prices = new Map([...closes].map(([key, points]) => [key, { points, next: 0, now: null }]));
  const held = new Map();
  const points = [];
  let i = 0;
  for (let t = Date.parse(byDay[0].day); t <= Date.parse(today); t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    for (; i < byDay.length && byDay[i].day <= day; i += 1) {
      const order = byDay[i];
      if (!prices.has(order.key)) prices.set(order.key, { points: [], next: 0, now: null });
      prices.get(order.key).now ??= Number(order.price);
      held.set(order.key, applyOrder(held.get(order.key), order));
    }
    for (const price of prices.values()) {
      while (price.next < price.points.length && price.points[price.next][0] <= day) {
        price.now = price.points[price.next][1];
        price.next += 1;
      }
    }
    let value = new Decimal(0);
    let cost = new Decimal(0);
    held.forEach((h, key) => {
      value = value.add(h.quantity.mul(prices.get(key).now));
      cost = cost.add(h.cost);
    });
    points.push({ day, value: Number(dong(value)), cost: Number(cost) });
  }
  const step = Math.ceil(points.length / MAX_POINTS);
  return points.filter((_, n) => (points.length - 1 - n) % step === 0);
}

/** { points, missing }: `missing` names assets whose past closes could not be read. */
async function getPortfolioHistory(userId, now = new Date()) {
  const orders = await prisma.$queryRaw`
    SELECT kind, symbol, side, quantity::text AS quantity, price::text AS price, amount::text AS amount, fee::text AS fee, created_at AS "createdAt"
      FROM invest_orders WHERE user_id = ${userId} ORDER BY created_at, id`;
  if (!orders.length) return { points: [], missing: [] };
  const markets = { STOCK: await getMarket("STOCK"), CRYPTO: await getMarket("CRYPTO") };
  const today = vnDay(now);
  const missing = [];
  const closes = new Map(await Promise.all([...new Set(orders.map((o) => `${o.kind}/${o.symbol}`))].map(async (key) => {
    const [kind, symbol] = key.split("/");
    const quote = markets[kind]?.quotes.find((q) => q.symbol === symbol);
    if (!quote) return [key, []];
    const history = await getHistory(kind, symbol, "d1", quote);
    if (!history) missing.push(symbol);
    const rate = kind === "CRYPTO" ? markets.CRYPTO.data.vndPerUsd : 1;
    const day = kind === "CRYPTO" ? today : quote.pricedAt.slice(0, 10);
    return [key, [...(history?.points || []).filter(([d]) => d < day).map(([d, p]) => [d, p * rate]), [day, quote.price]]];
  })));
  return { points: valueSeries({ orders, closes, today }), missing };
}

module.exports = { RULES, LIMITS, orderSums, applyOrder, placeOrder, previousPrice, valueHolding, getPortfolio, valueSeries, getPortfolioHistory };
