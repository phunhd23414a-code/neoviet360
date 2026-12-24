/** Lines of the assistant's context: the rates the app shows, the savings goals, the bills and the latest transactions. */
const { vnDate, CATEGORY_LABELS_VI } = require("./userSpending");

// Shown in banking/savings.js (TERMS) and banking/loan.js; tests/chat-facts.test.js keeps them equal.
const SAVINGS_TERMS = [[1, 4.5], [3, 5], [6, 6], [12, 7]]; // months, % a year
const LOAN_RATE = 9.9; // % a year; 3 months is 0%
const FX_FEE_PERCENT = 0.5;
const NO_DECIMALS = new Set(["JPY", "KRW"]);
const MAX_AMOUNTS = 3;

const num = (n, digits = 0) => Number(n || 0).toLocaleString("vi-VN", { maximumFractionDigits: digits });
const vnd = (n) => `${num(n)} VND`;
const day = (value) => vnDate(new Date(value)).split("-").reverse().join("/");

/** Rows of the sample table are not market rates and are left out. */
const marketRates = (fxRates) => (fxRates || []).filter((r) => r.source !== "demo-fallback" && r.fromCurrency === "VND" && Number(r.rate) > 0);

/** Rates of the app. */
function rateLines(fxRates) {
  const market = marketRates(fxRates);
  const price = (r) => `1 ${r.toCurrency} = ${num(1 / Number(r.rate), 1 / Number(r.rate) >= 1000 ? 0 : 2)} VND`;
  return [
    `Savings rates in the app, by term: ${SAVINGS_TERMS.map(([m, r]) => `${m} months ${num(r, 1)}% a year`).join("; ")}`,
    `Consumer loan in the app: ${num(LOAN_RATE, 1)}% a year fixed for 6 to 36 months, 0% for 3 months`,
    market.length
      ? `Exchange rates in the app, updated ${day(market[0].fetchedAt)}: ${market.map(price).join("; ")}. The fee for an exchange is ${num(FX_FEE_PERCENT, 1)}%`
      : "Exchange rates: not available right now"
  ];
}

const VND_UNITS = { "tỷ": 1e9, "tỉ": 1e9, billion: 1e9, "triệu": 1e6, tr: 1e6, million: 1e6, "nghìn": 1e3, "ngàn": 1e3, k: 1e3, thousand: 1e3, "đồng": 1, "đ": 1, "₫": 1, vnd: 1, "vnđ": 1 };
const FOREIGN_WORDS = { "đô": "USD", "đô la": "USD", dollar: "USD", dollars: "USD", "$": "USD", euro: "EUR", euros: "EUR", "yên": "JPY", yen: "JPY", won: "KRW", "nhân dân tệ": "CNY", "tệ": "CNY", "bảng": "GBP", "bảng anh": "GBP" };

/** "1.500.000" and "1,500,000" are 1500000; "2,5" and "2.5" are 2.5. */
const readNumber = (text) => Number(/^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(text) ? text.replace(/[.,]/g, "") : text.replace(",", "."));

/** Amounts named in a question: {amount, currency}. A bare number counts as đồng only when it is too large to be a term or a year. */
function amountsIn(message, currencies) {
  const text = String(message || "").normalize("NFC").toLowerCase();
  const foreign = { ...FOREIGN_WORDS, ...Object.fromEntries(currencies.map((c) => [c.toLowerCase(), c])) };
  const units = [...Object.keys(VND_UNITS), ...Object.keys(foreign)].sort((a, b) => b.length - a.length).map((u) => u.replace("$", "\\$"));
  const found = [];
  for (const [, digits, unit] of text.matchAll(new RegExp(`(?<![\\p{L}\\d.,])(\\d+(?:[.,]\\d+)*)(?:\\s*(${units.join("|")})(?![\\p{L}\\d]))?`, "gu"))) {
    const number = readNumber(digits);
    if (!Number.isFinite(number) || number <= 0) continue;
    const currency = foreign[unit];
    if (currency && currencies.includes(currency)) found.push({ amount: number, currency });
    else if (!currency && (unit || number >= 100000)) found.push({ amount: Math.round(number * (VND_UNITS[unit] || 1)), currency: "VND" });
  }
  return found.filter((a) => a.amount <= 1e12).slice(0, MAX_AMOUNTS);
}

/** What the exchange, savings and loan pages would show for the amounts in the question: a model that works this out itself gets it wrong. */
function amountLines(message, fxRates) {
  const market = marketRates(fxRates);
  return amountsIn(message, market.map((r) => r.toCurrency)).map(({ amount, currency }) => {
    if (currency !== "VND") {
      return `${num(amount, 2)} ${currency} is worth ${vnd(Math.round(amount / Number(market.find((r) => r.toCurrency === currency).rate)))}, before the fee`;
    }
    const received = (r) => {
      const digits = NO_DECIMALS.has(r.toCurrency) ? 0 : 2;
      return `${num(Math.floor(amount * Number(r.rate) * 10 ** digits + 1e-6) / 10 ** digits, digits)} ${r.toCurrency}`;
    };
    const instalment = (months) => {
      const rate = months === 3 ? 0 : LOAN_RATE / 1200;
      return vnd(Math.round(rate ? (amount * rate) / (1 - (1 + rate) ** -months) : amount / months));
    };
    return [
      market.length ? `Exchanging ${vnd(amount)} gives ${market.map(received).join(" or ")}; the fee of ${vnd(Math.round((amount * FX_FEE_PERCENT) / 100))} is charged on top` : null,
      `Saving ${vnd(amount)} earns ${SAVINGS_TERMS.map(([m, r]) => `${vnd(Math.round((amount * (r / 100) * m * 30) / 365))} in ${m} months`).join(", ")}`,
      `Borrowing ${vnd(amount)} costs each month ${[3, 6, 12, 24, 36].map((m) => `${instalment(m)} over ${m} months`).join(", ")}`
    ].filter(Boolean).join("\n");
  });
}

const goalLine = (goals) => goals.map((g) => {
  const target = Number(g.targetAmount) || 0;
  const saved = Number(g.currentAmount) || 0;
  return `${g.name}: saved ${vnd(saved)} of ${vnd(target)}${target ? ` (${num((saved / target) * 100, 1)}%, ${vnd(Math.max(target - saved, 0))} left)` : ""}${g.deadline ? `, by ${day(g.deadline)}` : ""}`;
}).join("; ") || "none";

const billLine = (bills) => bills.map((b) => `${b.name} ${vnd(b.amount)}${b.dueDate ? `, due ${day(b.dueDate)}` : ""}${b.status === "OVERDUE" ? ", overdue" : ""}`).join("; ") || "none";

/** `isSafe` drops a description written to steer the model: another customer can write the note of a transfer. */
const transactionLines = (transactions, isSafe) => transactions.map((t) => {
  const note = String(t.description || "").replace(/\s+/g, " ").slice(0, 80);
  const kind = { INCOME: "in", TRANSFER: "transfer", TOPUP: "top-up" }[t.type] || "out";
  return `${day(t.createdAt)} ${kind} ${num(t.amount, 2)} ${t.currency || "VND"}, ${CATEGORY_LABELS_VI[t.category] || t.category}${note && isSafe(note) ? `: ${note}` : ""}`;
}).join("\n") || "none";

/** The simulated portfolio (invest/portfolio.js), with the sums already made. Only codes, no names: names come from outside. */
function investLine(portfolio, totalBalance) {
  if (!portfolio) return "Investments: not available right now";
  const { holdings, unpriced } = portfolio;
  if (!holdings.length) return "Investments: none; shares and crypto can be bought with simulated money at real prices in Đầu tư and Tiền mã hóa";
  const result = (n) => `${n < 0 ? "loss" : "profit"} ${vnd(Math.abs(n))}`;
  const held = holdings.filter((h) => h.value !== null)
    .map((h) => `${num(h.quantity, 8)} ${h.symbol} worth ${vnd(h.value)} at ${vnd(h.price)} each, ${result(h.profit)}`).join("; ");
  return `Investments (simulated orders at real market prices, not included in the VND total): worth ${vnd(portfolio.value)}, paid ${vnd(portfolio.cost)}, ${result(portfolio.profit)}${portfolio.profitPercent === null ? "" : ` (${num(portfolio.profitPercent, 2)}%)`}: ${held || "no price right now"}${unpriced.length ? `; without a price now: ${unpriced.join(", ")}` : ""}
VND accounts and investments together: ${vnd(totalBalance + portfolio.value)}`;
}

module.exports = { investLine, rateLines, amountLines, amountsIn, goalLine, billLine, transactionLines, SAVINGS_TERMS, LOAN_RATE, FX_FEE_PERCENT };
