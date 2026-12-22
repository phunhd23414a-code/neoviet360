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
  getDemoTransactions,
  getDemoCarbonTracks,
  getDemoFxRates,
  getDemoCryptoPrices
} = require("../utils/dbHealth");

let cachedAiConfig = null;
function resolveDefaultGeminiModel() {
  if (!cachedAiConfig) {
    try {
      cachedAiConfig = require("../../../neoviet360-ai/dist/config");
    } catch {
      cachedAiConfig = {};
    }
  }
  const models = cachedAiConfig?.DEFAULT_GEMINI_MODELS;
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

const buildSmartRuleBasedReply = (message, { totalBalance, foreign, totalBudget, totalSavings, userName }) => {
  const lower = String(message || "").toLowerCase();
  const fmt = (n) => `${Math.round(Number(n) || 0).toLocaleString("vi-VN")} ₫`;
  const foreignNote = foreign ? `, ngoài ra có ${foreign} (chưa cộng vào tổng)` : "";

  if (lower.includes("số dư") || lower.includes("tài khoản") || lower.includes("tiền")) {
    return `Chào ${userName || "bạn"}, tổng số dư hiện tại trên các tài khoản NeoViet 360 của bạn là ${fmt(totalBalance)}${foreignNote}. Quỹ tiết kiệm mục tiêu đạt ${fmt(totalSavings)}. Gợi ý: bạn nên giữ khoảng 3–6 tháng chi tiêu ở quỹ dự phòng và trích tự động 20% thu nhập ngay khi nhận lương.`;
  }

  if (lower.includes("tiết kiệm") || lower.includes("mục tiêu") || lower.includes("saving")) {
    return `Tổng tiền tích lũy mục tiêu hiện tại của bạn là ${fmt(totalSavings)}. Theo quy tắc 50/30/20, bạn có thể thiết lập chuyển tiền định kỳ hàng tháng sang Tài khoản Tiết kiệm Thông minh để tối ưu lãi kép và sớm hoàn thành mục tiêu.`;
  }

  if (lower.includes("chi tiêu") || lower.includes("ngân sách") || lower.includes("budget")) {
    return `Tổng hạn mức ngân sách tháng này của bạn là ${fmt(totalBudget)}. Để kiểm soát chi tiêu hiệu quả, hãy đặt cảnh báo khi danh mục Ăn uống hoặc Mua sắm vượt 80% hạn mức và xem mục Phân tích (Insights) để phát hiện giao dịch bất thường.`;
  }

  if (lower.includes("đầu tư") || lower.includes("crypto") || lower.includes("chứng khoán") || lower.includes("vàng")) {
    return `Với tổng thanh khoản ${fmt(totalBalance)}, bạn có thể cân nhắc phân bổ danh mục theo mức chấp nhận rủi ro: 50% tài sản an toàn (tiết kiệm/trái phiếu), 35% quỹ chỉ số ETF dài hạn, và tối đa 10–15% vào tài sản tăng trưởng cao như Crypto. Luôn duy trì quỹ khẩn cấp trước khi đầu tư.`;
  }

  if (lower.includes("hóa đơn") || lower.includes("bill") || lower.includes("điện") || lower.includes("nước")) {
    return `Bạn có thể bật tính năng Thanh toán định kỳ trong mục Hóa đơn (Bill Pay) để tự động thanh toán Điện, Nước, Internet đúng hạn và tích thêm điểm thưởng NeoPoints mà không lo trễ kỳ cước.`;
  }

  return `Xin chào ${userName || "bạn"}! Hiện tại tổng số dư của bạn là ${fmt(totalBalance)}, tổng ngân sách tháng ${fmt(totalBudget)} và tiết kiệm tích lũy ${fmt(totalSavings)}. Bạn có thể hỏi tôi cụ thể về: phân tích chi tiêu, tối ưu ngân sách 50/30/20, kế hoạch tiết kiệm hoặc phân bổ đầu tư.`;
};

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

// AI Chat with Gemini + Smart Vietnamese Fallback
const chat = asyncHandler(async (req, res) => {
  const { message } = req.body || {};
  if (!message) throw httpError(400, "Message is required");

  const useDemo = await shouldUseDemoFallback(req);
  let userContext;

  if (useDemo) {
    const accounts = getDemoAccounts(req.userId);
    const budgets = getDemoBudgets(req.userId);
    const savingsGoals = getDemoSavings(req.userId);
    const transactions = getDemoTransactions(req.userId);
    userContext = {
      name: req.user?.fullName || req.user?.name || "Khách hàng NeoViet",
      email: req.user?.email || "demo@neoviet360.vn",
      accounts,
      budgets,
      savingsGoals,
      transactions
    };
  } else {
    userContext = await prisma.user.findUnique({
      where: { id: req.userId },
      include: {
        accounts: true,
        budgets: true,
        savingsGoals: true,
        transactions: { take: 20, orderBy: { createdAt: "desc" } }
      }
    });
  }

  const accounts = userContext?.accounts || [];
  const budgets = userContext?.budgets || [];
  const savingsGoals = userContext?.savingsGoals || [];
  const transactions = userContext?.transactions || [];

  const balances = sumByCurrency(accounts);
  const totalBalance = balances.VND || 0;
  const foreign = describeForeign(balances);
  const totalBudget = budgets.reduce((s, b) => s + parseFloat(b.limitAmount || 0), 0);
  const totalSavings = savingsGoals.reduce((s, g) => s + parseFloat(g.currentAmount || 0), 0);

  let reply = null;
  let source = "smart_assistant";

  if (process.env.GEMINI_API_KEY) {
    const context = `User: ${userContext?.name || "NeoViet User"}, Email: ${userContext?.email || ""}
Accounts: ${accounts.length} accounts, Total VND Balance: ${totalBalance.toLocaleString()} VND
Foreign currency balances (not included in the VND total, do not add them): ${foreign || "none"}
Budgets: ${budgets.length} active budgets, Total: ${totalBudget.toLocaleString()} VND
Savings Goals: ${savingsGoals.length} goals, Total Saved: ${totalSavings.toLocaleString()} VND
Recent Transactions: ${transactions.length} transactions`;

    const systemPrompt = `You are NeoViet360 AI Financial Coach. User context:\n${context}\n\nProvide helpful, accurate financial advice in Vietnamese. Keep responses concise and actionable.`;

    try {
      const model = getGeminiChatModel();
      const { data } = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          contents: [{ parts: [{ text: `${systemPrompt}\n\nUser: ${message}` }] }]
        },
        { headers: { "Content-Type": "application/json" }, timeout: 8000 }
      );
      reply = data.candidates?.[0]?.content?.parts?.[0]?.text || null;
      if (reply) source = "gemini";
    } catch (geminiError) {
      console.warn("[AI Chat] Gemini request failed, using smart rule-based fallback:", geminiError.message);
    }
  }

  if (!reply) {
    reply = buildSmartRuleBasedReply(message, {
      totalBalance,
      foreign,
      totalBudget,
      totalSavings,
      userName: userContext?.name
    });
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
    mode: useDemo ? "demo" : "live",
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
