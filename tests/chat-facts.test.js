// What the chat assistant knows about the app: rates, goals, due dates and the latest transactions.
const { afterEach, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
process.env.NODE_ENV = "test";
const facts = require("../neoviet360-backend/src/utils/assistantFacts");
const page = (name) => fs.readFileSync(path.join(__dirname, "..", "banking", name), "utf8");

const saved = [];
const put = (target, key, value) => { saved.push([target, key, target[key]]); Object.defineProperty(target, key, { value, configurable: true, writable: true, enumerable: true }); };
afterEach(() => saved.splice(0).reverse().forEach(([t, k, v]) => (v === undefined ? delete t[k] : Object.defineProperty(t, k, { value: v, configurable: true, writable: true, enumerable: true }))));

const FX = [
  { fromCurrency: "VND", toCurrency: "USD", rate: 1 / 26048, source: "exchangerate-api", fetchedAt: "2026-12-24T01:00:00Z" },
  { fromCurrency: "VND", toCurrency: "JPY", rate: 1 / 166.4567, source: "exchangerate-api", fetchedAt: "2026-12-24T01:00:00Z" }
];

test("the assistant quotes the rates the pages show", () => {
  const terms = JSON.parse(`[${page("savings.js").match(/TERMS: \[(.+?)\],\s*\/\//)[1]}]`.replace(/(\d)\.0\b/g, "$1"));
  assert.deepEqual(facts.SAVINGS_TERMS, terms);
  assert.equal(facts.LOAN_RATE, Number(page("loan.js").match(/standardRatePerYear = ([\d.]+)/)[1]));
  const fxPage = fs.readFileSync(path.join(__dirname, "../neoviet360-backend/src/controllers/fx.controller.js"), "utf8");
  assert.equal(facts.FX_FEE_PERCENT, Number(fxPage.match(/FEE = new Prisma\.Decimal\("([\d.]+)"\)/)[1]) * 100);
  const text = facts.rateLines(FX).join("\n");
  assert.match(text, /6 months 6% a year/);
  assert.match(text, /updated 24\/12\/2026: 1 USD = 26\.048 VND; 1 JPY = 166,46 VND/);
});

test("sample exchange rates are never passed off as today's", () => {
  assert.match(facts.rateLines([{ ...FX[0], source: "demo-fallback" }]).at(-1), /not available/);
  assert.match(facts.rateLines([]).at(-1), /not available/);
});

test("goals, bills and transactions are ready to copy", () => {
  assert.equal(facts.goalLine([{ name: "Du lịch", targetAmount: "20000000", currentAmount: "5000000", deadline: "2027-05-31T17:00:00Z" }]),
    "Du lịch: saved 5.000.000 VND of 20.000.000 VND (25%, 15.000.000 VND left), by 01/06/2027");
  assert.equal(facts.billLine([{ name: "Tiền điện", amount: "450000", dueDate: "2026-12-25T02:00:00Z", status: "PENDING" }]), "Tiền điện 450.000 VND, due 25/12/2026");
  const rows = facts.transactionLines([
    { createdAt: "2026-12-23T18:00:00Z", type: "EXPENSE", amount: "85000", currency: "VND", category: "FOOD", description: "Phở" },
    { createdAt: "2026-12-22T03:00:00Z", type: "INCOME", amount: "100000", currency: "VND", category: "SALARY", description: "bad note" }
  ], (note) => note !== "bad note").split("\n");
  assert.deepEqual(rows, ["24/12/2026 out 85.000 VND, Ăn uống: Phở", "22/12/2026 in 100.000 VND, Lương"]);
});

test("sums for the amounts in the question are worked out as the pages do", () => {
  const cur = ["USD", "JPY"];
  assert.deepEqual(facts.amountsIn("đổi 5 triệu sang yên", cur), [{ amount: 5000000, currency: "VND" }]);
  assert.deepEqual(facts.amountsIn("2,5tr hoặc 1.500.000 đồng, hay 300k", cur).map((a) => a.amount), [2500000, 1500000, 300000]);
  assert.deepEqual(facts.amountsIn("100 đô và 5000 yên", cur), [{ amount: 100, currency: "USD" }, { amount: 5000, currency: "JPY" }]);
  assert.deepEqual(facts.amountsIn("lãi suất 6 tháng năm 2026, 3 trong 5 mục", cur), []);
  const text = facts.amountLines("đổi 5 triệu sang yên", FX).join("\n");
  assert.match(text, /gives 191,95 USD or 30\.037 JPY; the fee of 25\.000 VND is charged on top/);
  assert.match(text, /147\.945 VND in 6 months/);
  assert.match(text, /1\.666\.667 VND over 3 months/);
  assert.match(text, /439\.\d{3} VND over 12 months/);
  assert.match(facts.amountLines("100 usd", FX)[0], /^100 USD is worth 2\.604\.800 VND, before the fee$/);
});

test("the portfolio is stated with its sums, and a holding without a price is not counted as nothing", () => {
  const { valueHolding } = require("../neoviet360-backend/src/invest/portfolio");
  const held = valueHolding({ kind: "STOCK", symbol: "FPT", quantity: "100", cost: "4742103", netQuantity: "0", netAmount: "0" }, { name: "FPT", price: 47350, change1d: 0 });
  const line = facts.investLine({ holdings: [held, { symbol: "SHS", value: null }], unpriced: ["SHS"], value: held.value, cost: held.cost, profit: held.profit, profitPercent: -0.15 }, 10000000);
  assert.match(line, /worth 4\.735\.000 VND, paid 4\.742\.103 VND, loss 7\.103 VND \(-0,15%\): 100 FPT worth 4\.735\.000 VND/);
  assert.match(line, /without a price now: SHS/);
  assert.match(line, /VND accounts and investments together: 14\.735\.000 VND/);
  assert.match(facts.investLine({ holdings: [] }, 0), /none/);
  assert.match(facts.investLine(null, 0), /not available/);
});

test("the chat sends them to the model", async () => {
  const dbHealth = require("../neoviet360-backend/src/utils/dbHealth");
  const market = require("../neoviet360-backend/src/services/marketData");
  const gemini = require("../neoviet360-backend/src/utils/geminiText");
  let prompt = "";
  put(dbHealth, "shouldUseDemoFallback", async () => true);
  put(market, "currentFxRates", async () => FX);
  put(gemini, "generateText", async ({ buildBody }) => { prompt = buildBody("m").systemInstruction.parts[0].text; return { text: "ok", model: "m" }; });
  put(process.env, "GEMINI_API_KEY", "test");
  const file = require.resolve("../neoviet360-backend/src/controllers/external.controller");
  delete require.cache[file];
  const { chat } = require(file);
  const body = await new Promise((resolve, reject) => chat({ body: { message: "Lãi suất 6 tháng?" }, userId: "u" }, { json: resolve, set() {} }, reject));
  delete require.cache[file];
  assert.equal(body.source, "gemini");
  assert.match(prompt, /6 months 6% a year/);
  assert.match(prompt, /1 USD = 26\.048 VND/);
  assert.match(prompt, /Savings goals \(\d+\)/);
  assert.match(prompt, /Latest transactions, newest first .*\n\d\d\/\d\d\/\d{4} (in|out|transfer)/);
});
