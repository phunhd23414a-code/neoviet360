const axios = require("axios");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { validateBody, addCarbonTrackSchema } = require("../validation/schemas");
const {
  checkDbAvailability,
  shouldUseDemoFallback,
  isSharedAccount,
  getDemoAccounts,
  getDemoBudgets,
  getDemoSavings,
  getDemoBills,
  getDemoCarbonTracks,
  getDemoFxRates,
  getDemoCryptoPrices
} = require("../utils/dbHealth");
const { getUserSpending, recentMonths } = require("../utils/userSpending");
const { buildRuleBasedReply } = require("../utils/chatReply");

/** Compiled AI modules (npm run build:ai); null when missing, and then no message is sent to the model. */
let cachedAi;
function loadAi() {
  if (cachedAi === undefined) {
    try {
      cachedAi = {
        config: require("../../../neoviet360-ai/dist/config"),
        lang: require("../../../neoviet360-ai/dist/lang"),
        inspectPrompt: require("../../../neoviet360-ai/dist/guardrails/injectionGuard").inspectPrompt,
        redactText: require("../../../neoviet360-ai/dist/guardrails/piiRedactor").redactText
      };
    } catch {
      cachedAi = null;
    }
  }
  return cachedAi;
}

function resolveDefaultGeminiModel() {
  const models = loadAi()?.config.DEFAULT_GEMINI_MODELS;
  return Array.isArray(models) && models.length > 0 ? models[0] : "gemini-flash-lite-latest";
}

function getGeminiChatModel() {
  return String(process.env.GEMINI_MODEL || "").trim() || resolveDefaultGeminiModel();
}

/** Balances per currency. Amounts in different currencies are never added together. */
const sumByCurrency = (accounts) => {
  const totals = {};
  for (const account of accounts) {
    const currency = String(account.currency || "VND").toUpperCase();
    totals[currency] = (totals[currency] || 0) + (Number(account.balance) || 0);
  }
  return totals;
};

const describeForeign = (totals) =>
  Object.entries(totals)
    .filter(([currency, amount]) => currency !== "VND" && amount !== 0)
    .map(([currency, amount]) => `${amount.toLocaleString("vi-VN", { maximumFractionDigits: 2 })} ${currency}`)
    .join(", ");

// FX Rates
const getFxRates = asyncHandler(async (req, res) => {
  const dbStatus = await checkDbAvailability();
  if (!dbStatus.available) {
    try {
      const { data } = await axios.get("https://api.exchangerate-api.com/v4/latest/VND", { timeout: 3500 });
      const rates = Object.entries(data.rates).slice(0, 10).map(([currency, rate]) => ({
        fromCurrency: "VND",
        toCurrency: currency,
        rate: rate / data.rates.VND,
        source: "exchangerate-api",
        fetchedAt: new Date().toISOString()
      }));
      res.set("X-NeoViet-Mode", "demo");
      return res.json(rates);
    } catch {
      res.set("X-NeoViet-Mode", "demo");
      return res.json(getDemoFxRates());
    }
  }

  const cached = await prisma.fxRate.findMany({ orderBy: { fetchedAt: "desc" }, take: 20 });
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  if (cached.length && cached[0].fetchedAt > oneHourAgo) {
    return res.json(cached);
  }
  try {
    const { data } = await axios.get("https://api.exchangerate-api.com/v4/latest/VND", { timeout: 5000 });
    const rates = Object.entries(data.rates).slice(0, 10).map(([currency, rate]) => ({
      fromCurrency: "VND",
      toCurrency: currency,
      rate: rate / data.rates.VND,
      source: "exchangerate-api"
    }));
    await prisma.fxRate.deleteMany();
    await prisma.fxRate.createMany({ data: rates.map((r) => ({ ...r, fetchedAt: new Date() })) });
    res.json(rates);
  } catch {
    res.json(cached.length ? cached : getDemoFxRates());
  }
});

// Crypto
const getCryptoPrices = asyncHandler(async (req, res) => {
  const dbStatus = await checkDbAvailability();
  if (!dbStatus.available) {
    try {
      const { data } = await axios.get(
        "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=bitcoin,ethereum,solana,cardano,polkadot",
        { timeout: 3500 }
      );
      const prices = data.map((c) => ({
        symbol: c.symbol.toUpperCase(),
        name: c.name,
        priceUsd: c.current_price,
        change24h: c.price_change_percentage_24h,
        marketCap: c.market_cap,
        source: "coingecko",
        fetchedAt: new Date().toISOString()
      }));
      res.set("X-NeoViet-Mode", "demo");
      return res.json(prices);
    } catch {
      res.set("X-NeoViet-Mode", "demo");
      return res.json(getDemoCryptoPrices());
    }
  }

  const cached = await prisma.cryptoPrice.findMany({ orderBy: { fetchedAt: "desc" }, take: 20 });
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  if (cached.length && cached[0].fetchedAt > oneHourAgo) {
    return res.json(cached);
  }
  try {
    const { data } = await axios.get(
      "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=bitcoin,ethereum,solana,cardano,polkadot",
      { timeout: 5000 }
    );
    const prices = data.map((c) => ({
      symbol: c.symbol.toUpperCase(),
      name: c.name,
      priceUsd: c.current_price,
      change24h: c.price_change_percentage_24h,
      marketCap: c.market_cap,
      source: "coingecko"
    }));
    await prisma.cryptoPrice.deleteMany();
    await prisma.cryptoPrice.createMany({ data: prices.map((p) => ({ ...p, fetchedAt: new Date() })) });
    res.json(prices);
  } catch {
    res.json(cached.length ? cached : getDemoCryptoPrices());
  }
});

const MAX_CHAT_CHARS = 1000;
const CHAT_MONTHS_BACK = 11;

// AI Chat with Gemini, or a reply computed from the user's figures when the model is not available
const chat = asyncHandler(async (req, res) => {
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message) throw httpError(400, "Vui lòng nhập nội dung câu hỏi.");
  if (message.length > MAX_CHAT_CHARS) throw httpError(400, "Câu hỏi quá dài, vui lòng rút gọn còn tối đa 1.000 ký tự.");

  const useDemo = await shouldUseDemoFallback(req);
  const mode = useDemo ? "demo" : "live";
  const ai = loadAi();
  const lang = ai ? ai.lang.detectLang(message) : "vi";

  const guard = ai ? ai.inspectPrompt(message) : { safe: true };
  if (!guard.safe) {
    return res.json({ reply: ai.lang.guardMessage(guard.category, lang), source: "guard", blocked: true, mode });
  }

  const [userContext, spending] = await Promise.all([
    useDemo
      ? {
          accounts: getDemoAccounts(req.userId),
          budgets: getDemoBudgets(req.userId),
          savingsGoals: getDemoSavings(req.userId),
          bills: getDemoBills(req.userId).filter((b) => b.status !== "PAID")
        }
      : prisma.user.findUnique({
          where: { id: req.userId },
          include: {
            accounts: true,
            budgets: true,
            savingsGoals: true,
            bills: { where: { status: { in: ["PENDING", "OVERDUE"] } }, orderBy: { dueDate: "asc" }, take: 10 }
          }
        }),
    getUserSpending({ userId: req.userId, demo: useDemo, ...recentMonths(CHAT_MONTHS_BACK) }).catch((err) => {
      console.warn("[AI Chat] Could not read spending:", err.code || err.name);
      return null;
    })
  ]);

  const accounts = userContext?.accounts || [];
  const budgets = userContext?.budgets || [];
  const savingsGoals = userContext?.savingsGoals || [];
  const bills = userContext?.bills || [];

  const balances = sumByCurrency(accounts);
  const totalBalance = balances.VND || 0;
  const foreign = describeForeign(balances);
  const totalBudget = budgets.reduce((s, b) => s + parseFloat(b.limitAmount || 0), 0);
  const totalSavings = savingsGoals.reduce((s, g) => s + parseFloat(g.currentAmount || 0), 0);

  let reply = null;
  let source = "smart_assistant";

  if (ai && process.env.GEMINI_API_KEY) {
    const spendingLines = spending
      ? spending.by_month_and_category
          .map((r) => `${r.month} ${r.kind} ${r.category} (${r.label_vi}): ${r.amount.toLocaleString("vi-VN")} ${r.currency}, ${r.transactions} transactions`)
          .join("\n") || "no transactions"
      : "could not be read";
    // No name, email or account number: the model does not need to know who is asking.
    const context = `Today: ${recentMonths().endDate} (Vietnam)
Accounts: ${accounts.length} accounts, Total VND Balance: ${totalBalance.toLocaleString("vi-VN")} VND
Foreign currency balances (not included in the VND total, do not add them): ${foreign || "none"}
Budgets: ${budgets.map((b) => `${b.category} ${Number(b.limitAmount).toLocaleString("vi-VN")} VND`).join(", ") || "none"}; Total: ${totalBudget.toLocaleString("vi-VN")} VND
Savings Goals: ${savingsGoals.length} goals, Total Saved: ${totalSavings.toLocaleString("vi-VN")} VND
Unpaid bills: ${bills.map((b) => `${b.name} ${Number(b.amount).toLocaleString("vi-VN")} VND`).join(", ") || "none"}
Completed transactions of the last 12 months, by month and category (transfers between accounts are left out):
${spendingLines}`;

    const systemPrompt = `You are the NeoViet 360 personal finance assistant.${useDemo ? " The figures below are sample data of a demo account: say so when you quote them." : ""} User context:
${ai.redactText(context).redacted}

Every figure you state about the user must come from this context. If it is not there, say you do not have it. Never add different currencies together. You cannot carry out transactions. Answer in ${lang === "en" ? "English" : "Vietnamese"}, short and concrete.`;

    try {
      const model = getGeminiChatModel();
      const { data } = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          contents: [{ parts: [{ text: `${systemPrompt}\n\nUser: ${ai.redactText(message).redacted}` }] }]
        },
        { headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY }, timeout: 8000 }
      );
      reply = data.candidates?.[0]?.content?.parts?.[0]?.text || null;
      if (reply) source = "gemini";
    } catch (geminiError) {
      console.warn("[AI Chat] Gemini request failed, using the computed reply:", geminiError.message);
    }
  }

  if (!reply) {
    reply = buildRuleBasedReply(message, { lang, totalBalance, foreign, totalBudget, totalSavings, spending, bills, demo: useDemo });
  }

  if (!useDemo && !isSharedAccount(req.user)) {
    try {
      await prisma.chatHistory.createMany({
        data: [
          { userId: req.userId, role: "USER", content: message },
          { userId: req.userId, role: "ASSISTANT", content: reply }
        ]
      });
    } catch (historyError) {
      console.warn("[AI Chat] Failed to persist chat history:", historyError.message);
    }
  }

  res.json({
    reply,
    source,
    mode,
    context: { totalBalance, totalBudget, totalSavings }
  });
});

// Carbon tracking
const getCarbonTracks = asyncHandler(async (req, res) => {
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.json(getDemoCarbonTracks(req.userId));
  }
  res.json(await prisma.carbonTrack.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "desc" }, take: 50 }));
});

const addCarbonTrack = asyncHandler(async (req, res) => {
  const { transactionId, category, carbonKg } = validateBody(addCarbonTrackSchema, req.body);
  if (await shouldUseDemoFallback(req)) {
    res.set("X-NeoViet-Mode", "demo");
    return res.status(201).json({
      id: `carbon-demo-${Date.now()}`,
      userId: req.userId,
      transactionId: transactionId || null,
      category,
      carbonKg,
      createdAt: new Date().toISOString(),
      mode: "demo"
    });
  }
  const track = await prisma.carbonTrack.create({
    data: { userId: req.userId, transactionId: transactionId || null, category, carbonKg }
  });
  res.status(201).json(track);
});

module.exports = {
  getFxRates,
  getCryptoPrices,
  chat,
  getCarbonTracks,
  addCarbonTrack,
  getGeminiChatModel
};
