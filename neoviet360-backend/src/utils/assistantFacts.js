/** Lines of the assistant's context: the rates the app shows, the savings goals, the bills and the latest transactions. */
const { vnDate, CATEGORY_LABELS_VI } = require("./userSpending");

// Shown in banking/savings.js (TERMS) and banking/loan.js; tests/chat-facts.test.js keeps them equal.
const SAVINGS_TERMS = [[1, 4.5], [3, 5], [6, 6], [12, 7]]; // months, % a year
const LOAN_RATE = 9.9; // % a year; 3 months is 0%
const FX_FEE_PERCENT = 0.5;

const num = (n, digits = 0) => Number(n || 0).toLocaleString("vi-VN", { maximumFractionDigits: digits });
const vnd = (n) => `${num(n)} VND`;
const day = (value) => vnDate(new Date(value)).split("-").reverse().join("/");

/** Rates of the app. Rows of the sample table are not market rates and are left out. */
function rateLines(fxRates) {
  const market = (fxRates || []).filter((r) => r.source !== "demo-fallback" && r.fromCurrency === "VND" && Number(r.rate) > 0);
  const price = (r) => `1 ${r.toCurrency} = ${num(1 / Number(r.rate), 1 / Number(r.rate) >= 1000 ? 0 : 2)} VND`;
  return [
    `Savings rates in the app, by term: ${SAVINGS_TERMS.map(([m, r]) => `${m} months ${num(r, 1)}% a year`).join("; ")}`,
    `Consumer loan in the app: ${num(LOAN_RATE, 1)}% a year fixed for 6 to 36 months, 0% for 3 months`,
    market.length
      ? `Exchange rates in the app, updated ${day(market[0].fetchedAt)}: ${market.map(price).join("; ")}. The fee for an exchange is ${num(FX_FEE_PERCENT, 1)}%`
      : "Exchange rates: not available right now"
  ];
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

module.exports = { rateLines, goalLine, billLine, transactionLines, SAVINGS_TERMS, LOAN_RATE, FX_FEE_PERCENT };
