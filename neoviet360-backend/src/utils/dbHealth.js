const axios = require("axios");
const prisma = require("../config/prisma");

const CACHE_TTL_MS = 30 * 1000;
const RESTORE_COOLDOWN_MS = 5 * 60 * 1000;
const DEFAULT_DB_HEALTH_TIMEOUT_MS = 8000;

let cachedStatus = null;
let cachedAtMs = 0;
let lastRestoreAttemptMs = 0;

const DEMO_USER = {
  id: "mock-002",
  email: "demo@neoviet360.vn",
  name: "Demo User",
  fullName: "Demo User",
  avatar: null,
  provider: "LOCAL",
  phone: "0909123457",
  kycStatus: "VERIFIED",
  tier: "Thành viên",
  mock: true,
  createdAt: "2025-02-01T08:00:00.000Z"
};

// Pre-filled on the login page. With the database up, login checks the real admin row first (live
// session); these mock copies are used only when the database is unavailable.
const ADMIN_DEMO_USER = {
  id: "mock-001",
  email: "admin@neoviet360.vn",
  name: "Nguyễn Minh Phú",
  fullName: "Nguyễn Minh Phú",
  avatar: null,
  provider: "LOCAL",
  phone: "0909123456",
  kycStatus: "VERIFIED",
  tier: "VIP",
  mock: true,
  createdAt: "2025-01-15T08:00:00.000Z"
};

const DEMO_USERS = [ADMIN_DEMO_USER, DEMO_USER];

const DEMO_PASSWORDS = {
  "admin@neoviet360.vn": "password123",
  "demo@neoviet360.vn": "demo123"
};

const resetDbHealthCache = () => {
  cachedStatus = null;
  cachedAtMs = 0;
  lastRestoreAttemptMs = 0;
};

const checkDbAvailability = async ({ force = false, timeoutMs = DEFAULT_DB_HEALTH_TIMEOUT_MS } = {}) => {
  const now = Date.now();
  if (!force && cachedStatus && now - cachedAtMs < CACHE_TTL_MS) {
    return { ...cachedStatus, cached: true };
  }

  const startedAt = Date.now();
  let timer = null;

  try {
    const queryPromise = prisma.$queryRaw`SELECT 1`;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Database health check timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
    });

    await Promise.race([queryPromise, timeoutPromise]);

    const result = {
      available: true,
      ok: true,
      latencyMs: Date.now() - startedAt,
      checkedAt: new Date().toISOString(),
      reason: "connected"
    };

    cachedStatus = result;
    cachedAtMs = Date.now();
    return { ...result, cached: false };
  } catch (error) {
    const result = {
      available: false,
      ok: false,
      latencyMs: Date.now() - startedAt,
      checkedAt: new Date().toISOString(),
      reason: error?.message || "Database unavailable"
    };

    cachedStatus = result;
    cachedAtMs = Date.now();
    return { ...result, cached: false };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
};

const triggerSupabaseRestore = async () => {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const projectRef = process.env.SUPABASE_PROJECT_REF;

  if (!token || !projectRef) {
    return {
      triggered: false,
      configured: false,
      message: "SUPABASE_ACCESS_TOKEN or SUPABASE_PROJECT_REF is not configured"
    };
  }

  const now = Date.now();
  if (now - lastRestoreAttemptMs < RESTORE_COOLDOWN_MS) {
    const retryAfterSec = Math.ceil((RESTORE_COOLDOWN_MS - (now - lastRestoreAttemptMs)) / 1000);
    return {
      triggered: false,
      configured: true,
      rateLimited: true,
      retryAfterSec,
      message: `Supabase restore was already triggered recently (retry in ${retryAfterSec}s)`
    };
  }

  lastRestoreAttemptMs = now;

  try {
    const url = `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/restore`;
    const response = await axios.post(
      url,
      {},
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        timeout: 5000,
        validateStatus: () => true
      }
    );

    const ok = response.status >= 200 && response.status < 300;
    return {
      triggered: ok,
      configured: true,
      status: response.status,
      message: ok
        ? "Supabase project restore triggered successfully"
        : `Supabase restore API responded with status ${response.status}`
    };
  } catch (error) {
    return {
      triggered: false,
      configured: true,
      message: `Failed to trigger Supabase restore: ${error?.message || "unknown error"}`
    };
  }
};

const shouldUseDemoFallback = async (req) => {
  if (req?.user?.mock) {
    return true;
  }
  const health = await checkDbAvailability();
  return !health.available;
};

// Same balances as data/accounts.json, which the app shows in a demo session: the assistant must state the same total.
const getDemoAccounts = (userId = DEMO_USER.id) => [
  {
    id: "acc-main-001",
    userId,
    type: "CHECKING",
    name: "Tài khoản chính NeoViet",
    balance: 45230000,
    currency: "VND",
    accountNumber: "190388886666",
    isDefault: true,
    createdAt: "2025-01-15T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z"
  },
  {
    id: "acc-savings-001",
    userId,
    type: "SAVINGS",
    name: "Tài khoản tiết kiệm thông minh",
    balance: 100000000,
    currency: "VND",
    accountNumber: "190399997777",
    isDefault: false,
    createdAt: "2025-02-01T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z"
  },
  {
    id: "acc-wallet-001",
    userId,
    type: "WALLET",
    name: "Ví NeoViet VNPAY-E",
    balance: 2500000,
    currency: "VND",
    accountNumber: "NVW88881234",
    isDefault: false,
    createdAt: "2025-03-10T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z"
  },
  {
    id: "acc-usd-001",
    userId,
    type: "CHECKING",
    name: "Tài khoản USD",
    balance: 2450.5,
    currency: "USD",
    accountNumber: "USD00001234",
    isDefault: false,
    createdAt: "2025-03-10T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z"
  },
  {
    id: "acc-eur-001",
    userId,
    type: "CHECKING",
    name: "Tài khoản EUR",
    balance: 1200,
    currency: "EUR",
    accountNumber: "EUR00005678",
    isDefault: false,
    createdAt: "2025-03-10T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z"
  }
];

const getDemoTransactions = (userId = DEMO_USER.id) => {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  return [
    {
      id: "tx-demo-001",
      userId,
      fromAccountId: "acc-main-001",
      toAccountId: null,
      amount: 325000,
      currency: "VND",
      category: "FOOD",
      description: "Highlands Coffee & Ăn trưa văn phòng",
      type: "EXPENSE",
      status: "COMPLETED",
      createdAt: new Date(now - 1 * day).toISOString(),
      updatedAt: new Date(now - 1 * day).toISOString()
    },
    {
      id: "tx-demo-002",
      userId,
      fromAccountId: null,
      toAccountId: "acc-main-001",
      amount: 38000000,
      currency: "VND",
      category: "SALARY",
      description: "Nhận lương tháng từ công ty",
      type: "INCOME",
      status: "COMPLETED",
      createdAt: new Date(now - 2 * day).toISOString(),
      updatedAt: new Date(now - 2 * day).toISOString()
    },
    {
      id: "tx-demo-003",
      userId,
      fromAccountId: "acc-main-001",
      toAccountId: null,
      amount: 1250000,
      currency: "VND",
      category: "BILLS",
      description: "Thanh toán hóa đơn điện EVN HCMC",
      type: "PAYMENT",
      status: "COMPLETED",
      createdAt: new Date(now - 3 * day).toISOString(),
      updatedAt: new Date(now - 3 * day).toISOString()
    },
    {
      id: "tx-demo-004",
      userId,
      fromAccountId: "acc-main-001",
      toAccountId: null,
      amount: 1850000,
      currency: "VND",
      category: "SHOPPING",
      description: "Mua sắm Uniqlo Vincom Center",
      type: "EXPENSE",
      status: "COMPLETED",
      createdAt: new Date(now - 5 * day).toISOString(),
      updatedAt: new Date(now - 5 * day).toISOString()
    },
    {
      id: "tx-demo-005",
      userId,
      fromAccountId: "acc-main-001",
      toAccountId: "acc-savings-001",
      amount: 5000000,
      currency: "VND",
      category: "SAVINGS",
      description: "Tích lũy tự động vào mục tiêu Mua nhà",
      type: "TRANSFER",
      status: "COMPLETED",
      createdAt: new Date(now - 7 * day).toISOString(),
      updatedAt: new Date(now - 7 * day).toISOString()
    },
    {
      id: "tx-demo-006",
      userId,
      fromAccountId: "acc-main-001",
      toAccountId: null,
      amount: 245000,
      currency: "VND",
      category: "TRANSPORT",
      description: "Di chuyển Xanh SM & GrabCar",
      type: "EXPENSE",
      status: "COMPLETED",
      createdAt: new Date(now - 9 * day).toISOString(),
      updatedAt: new Date(now - 9 * day).toISOString()
    },
    {
      id: "tx-demo-007",
      userId,
      fromAccountId: "acc-main-001",
      toAccountId: null,
      amount: 690000,
      currency: "VND",
      category: "ENTERTAINMENT",
      description: "Vé xem phim CGV & Netflix Premium",
      type: "EXPENSE",
      status: "COMPLETED",
      createdAt: new Date(now - 12 * day).toISOString(),
      updatedAt: new Date(now - 12 * day).toISOString()
    }
  ];
};

const getDemoBudgets = (userId = DEMO_USER.id) => {
  const start = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const end = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).toISOString();
  return [
    {
      id: "budget-demo-001",
      userId,
      category: "FOOD",
      limitAmount: 8000000,
      spent: 4250000,
      period: "MONTHLY",
      startDate: start,
      endDate: end,
      createdAt: start,
      updatedAt: start
    },
    {
      id: "budget-demo-002",
      userId,
      category: "TRANSPORT",
      limitAmount: 3000000,
      spent: 1120000,
      period: "MONTHLY",
      startDate: start,
      endDate: end,
      createdAt: start,
      updatedAt: start
    },
    {
      id: "budget-demo-003",
      userId,
      category: "SHOPPING",
      limitAmount: 5000000,
      spent: 2850000,
      period: "MONTHLY",
      startDate: start,
      endDate: end,
      createdAt: start,
      updatedAt: start
    },
    {
      id: "budget-demo-004",
      userId,
      category: "BILLS",
      limitAmount: 2000000,
      spent: 1980000,
      period: "MONTHLY",
      startDate: start,
      endDate: end,
      createdAt: start,
      updatedAt: start
    }
  ];
};

// The goals live in the savings account, so together they never hold more than its balance.
const getDemoSavings = (userId = DEMO_USER.id) => {
  const savingsAccount = getDemoAccounts(userId)[1];
  return [
    {
      id: "goal-demo-001",
      userId,
      accountId: savingsAccount.id,
      name: "Quỹ mua nhà căn hộ",
      targetAmount: 500000000,
      currentAmount: 55000000,
      deadline: "2027-12-31T00:00:00.000Z",
      createdAt: "2025-01-20T08:00:00.000Z",
      updatedAt: "2026-06-01T08:00:00.000Z",
      account: savingsAccount
    },
    {
      id: "goal-demo-002",
      userId,
      accountId: savingsAccount.id,
      name: "Du lịch Nhật Bản mùa thu",
      targetAmount: 80000000,
      currentAmount: 20000000,
      deadline: "2026-10-15T00:00:00.000Z",
      createdAt: "2025-03-01T08:00:00.000Z",
      updatedAt: "2026-06-01T08:00:00.000Z",
      account: savingsAccount
    },
    {
      id: "goal-demo-003",
      userId,
      accountId: savingsAccount.id,
      name: "Quỹ dự phòng 6 tháng",
      targetAmount: 120000000,
      currentAmount: 25000000,
      deadline: "2026-12-31T00:00:00.000Z",
      createdAt: "2025-01-15T08:00:00.000Z",
      updatedAt: "2026-06-01T08:00:00.000Z",
      account: savingsAccount
    }
  ];
};

const getDemoLoans = (userId = DEMO_USER.id) => [
  {
    id: "loan-demo-001",
    userId,
    amount: 100000000,
    interestRate: 7.5,
    termMonths: 24,
    monthlyPayment: 4500000,
    remaining: 54000000,
    status: "ACTIVE",
    createdAt: "2025-06-01T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z"
  }
];

const getDemoCards = (userId = DEMO_USER.id) => {
  const mainAccount = getDemoAccounts(userId)[0];
  return [
    {
      id: "card-demo-001",
      userId,
      accountId: mainAccount.id,
      cardNumber: "4111111111111111",
      type: "DEBIT",
      limitAmount: 50000000,
      spent: 8450000,
      isFrozen: false,
      expiresAt: "2028-12-31T00:00:00.000Z",
      createdAt: "2025-01-15T08:00:00.000Z",
      updatedAt: "2026-06-01T08:00:00.000Z",
      account: mainAccount
    },
    {
      id: "card-demo-002",
      userId,
      accountId: mainAccount.id,
      cardNumber: "5500000000000004",
      type: "CREDIT",
      limitAmount: 100000000,
      spent: 14200000,
      isFrozen: false,
      expiresAt: "2027-06-30T00:00:00.000Z",
      createdAt: "2025-02-01T08:00:00.000Z",
      updatedAt: "2026-06-01T08:00:00.000Z",
      account: mainAccount
    }
  ];
};

const getDemoBills = (userId = DEMO_USER.id) => [
  {
    id: "bill-demo-001",
    userId,
    name: "Tiền điện EVN HCMC",
    amount: 1250000,
    category: "UTILITIES",
    dueDate: "2026-06-25T00:00:00.000Z",
    isRecurring: true,
    status: "PENDING",
    createdAt: "2026-06-01T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z"
  },
  {
    id: "bill-demo-002",
    userId,
    name: "Tiền nước SAWACO",
    amount: 210000,
    category: "UTILITIES",
    dueDate: "2026-06-20T00:00:00.000Z",
    isRecurring: true,
    status: "PENDING",
    createdAt: "2026-06-01T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z"
  },
  {
    id: "bill-demo-003",
    userId,
    name: "Internet FPT Fiber",
    amount: 280000,
    category: "INTERNET",
    dueDate: "2026-06-15T00:00:00.000Z",
    isRecurring: true,
    status: "PAID",
    createdAt: "2026-06-01T08:00:00.000Z",
    updatedAt: "2026-06-05T08:00:00.000Z"
  }
];

const getDemoSplitBills = (userId = DEMO_USER.id) => [
  {
    id: "split-demo-001",
    creatorId: userId,
    transactionId: null,
    title: "Tiệc team cuối tuần",
    totalAmount: 2400000,
    members: [
      { name: "Minh Phú", amount: 800000, paid: true },
      { name: "Lan Anh", amount: 800000, paid: false },
      { name: "Hoàng Nam", amount: 800000, paid: true }
    ],
    status: "OPEN",
    createdAt: "2026-06-01T12:00:00.000Z",
    updatedAt: "2026-06-01T12:00:00.000Z"
  }
];

const getDemoRewards = (userId = DEMO_USER.id) => {
  const rewards = [
    {
      id: "rew-demo-001",
      userId,
      transactionId: "tx-demo-003",
      points: 1250,
      type: "EARN",
      description: "Hoàn điểm thanh toán hóa đơn EVN",
      createdAt: "2026-06-02T09:00:00.000Z"
    },
    {
      id: "rew-demo-002",
      userId,
      transactionId: "tx-demo-004",
      points: 1850,
      type: "EARN",
      description: "Thưởng giao dịch mua sắm VIP",
      createdAt: "2026-06-01T15:30:00.000Z"
    },
    {
      id: "rew-demo-003",
      userId,
      transactionId: null,
      points: 500,
      type: "EARN",
      description: "Thưởng đăng nhập NeoViet 360",
      createdAt: "2026-05-28T08:00:00.000Z"
    }
  ];
  return {
    rewards,
    totalPoints: rewards.reduce((sum, item) => sum + item.points, 0)
  };
};

const getDemoNotifications = (userId = DEMO_USER.id) => [
  {
    id: "notif-demo-001",
    userId,
    type: "SYSTEM",
    title: "Chào mừng đến với NeoViet 360",
    message: "Hệ thống đang chạy chế độ Demo sẵn sàng đầy đủ tính năng tài chính & AI.",
    isRead: false,
    createdAt: new Date().toISOString()
  },
  {
    id: "notif-demo-002",
    userId,
    type: "REWARD",
    title: "Nhận thưởng NeoPoints",
    message: "Bạn vừa nhận thêm 1.250 NeoPoints từ giao dịch thanh toán hóa đơn.",
    isRead: false,
    createdAt: new Date(Date.now() - 3600 * 1000).toISOString()
  },
  {
    id: "notif-demo-003",
    userId,
    type: "BUDGET",
    title: "Cập nhật ngân sách tháng",
    message: "Ngân sách Mua sắm đã đạt 57% hạn mức tháng này.",
    isRead: true,
    createdAt: new Date(Date.now() - 86400 * 1000).toISOString()
  }
];

const getDemoChatHistory = (userId = DEMO_USER.id) => [
  {
    id: "chat-demo-001",
    userId,
    role: "ASSISTANT",
    content: "Chào bạn! Tôi là NeoViet AI Coach. Bạn muốn phân tích chi tiêu, tối ưu ngân sách hay lên kế hoạch tiết kiệm hôm nay?",
    createdAt: new Date().toISOString()
  }
];

const getDemoCarbonTracks = (userId = DEMO_USER.id) => [
  {
    id: "carbon-demo-001",
    userId,
    transactionId: "tx-demo-006",
    category: "TRANSPORT",
    carbonKg: 1.45,
    createdAt: new Date(Date.now() - 86400 * 1000).toISOString()
  },
  {
    id: "carbon-demo-002",
    userId,
    transactionId: "tx-demo-001",
    category: "FOOD",
    carbonKg: 2.8,
    createdAt: new Date(Date.now() - 2 * 86400 * 1000).toISOString()
  }
];

const getDemoTopups = (userId = DEMO_USER.id) => [
  {
    id: "topup-demo-001",
    userId,
    accountId: "acc-main-001",
    phone: "0909123456",
    amount: 200000,
    provider: "VIETTEL",
    status: "SUCCESS",
    createdAt: new Date(Date.now() - 2 * 86400 * 1000).toISOString()
  }
];

const getDemoEwalletTransactions = (userId = DEMO_USER.id) => [
  {
    id: "ewallet-demo-001",
    userId,
    fromAccountId: "acc-main-001",
    toWallet: "VNPAY-E (TOPUP)",
    amount: 1500000,
    status: "SUCCESS",
    createdAt: new Date(Date.now() - 3 * 86400 * 1000).toISOString()
  }
];

const getDemoQrPayTransactions = (userId = DEMO_USER.id) => [
  {
    id: "qr-demo-001",
    userId,
    accountId: "acc-main-001",
    qrData: "https://neoviet360.vn/pay/demo-merchant",
    amount: 420000,
    merchantName: "Highlands Coffee VietQR",
    status: "SUCCESS",
    createdAt: new Date(Date.now() - 1 * 86400 * 1000).toISOString()
  }
];

const getDemoScheduledPayments = (userId = DEMO_USER.id) => [
  {
    id: "sched-demo-001",
    userId,
    accountId: "acc-main-001",
    type: "bill",
    recipient: "EVN HCMC",
    amount: 1250000,
    frequency: "MONTHLY",
    nextRunAt: "2026-07-01T02:00:00.000Z",
    isActive: true,
    lastRunAt: "2026-06-01T02:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z"
  }
];

const getDemoFxRates = () => {
  const fetchedAt = new Date().toISOString();
  return [
    { fromCurrency: "VND", toCurrency: "USD", rate: 0.0000393, source: "demo-fallback", fetchedAt },
    { fromCurrency: "VND", toCurrency: "EUR", rate: 0.0000364, source: "demo-fallback", fetchedAt },
    { fromCurrency: "VND", toCurrency: "JPY", rate: 0.00612, source: "demo-fallback", fetchedAt },
    { fromCurrency: "VND", toCurrency: "GBP", rate: 0.0000311, source: "demo-fallback", fetchedAt },
    { fromCurrency: "VND", toCurrency: "SGD", rate: 0.0000531, source: "demo-fallback", fetchedAt }
  ];
};

const getDemoCryptoPrices = () => {
  const fetchedAt = new Date().toISOString();
  return [
    { symbol: "BTC", name: "Bitcoin", priceUsd: 68450, change24h: 2.34, marketCap: 1348000000000, source: "demo-fallback", fetchedAt },
    { symbol: "ETH", name: "Ethereum", priceUsd: 3580, change24h: 1.82, marketCap: 430000000000, source: "demo-fallback", fetchedAt },
    { symbol: "SOL", name: "Solana", priceUsd: 168.5, change24h: 4.15, marketCap: 78000000000, source: "demo-fallback", fetchedAt },
    { symbol: "ADA", name: "Cardano", priceUsd: 0.46, change24h: -0.92, marketCap: 16400000000, source: "demo-fallback", fetchedAt },
    { symbol: "DOT", name: "Polkadot", priceUsd: 7.15, change24h: 1.12, marketCap: 10200000000, source: "demo-fallback", fetchedAt }
  ];
};

// The login page publishes the seeded accounts' passwords, so many visitors share one user id.
// Anything private to a visitor (chat) must not be stored under, or read back from, that id.
const isSharedAccount = (user) => {
  const email = String(user?.email || "").trim().toLowerCase();
  return DEMO_USERS.some((u) => u.email.toLowerCase() === email);
};

module.exports = {
  isSharedAccount,
  DEFAULT_DB_HEALTH_TIMEOUT_MS,
  DEMO_USER,
  DEMO_USERS,
  DEMO_PASSWORDS,
  checkDbAvailability,
  triggerSupabaseRestore,
  shouldUseDemoFallback,
  resetDbHealthCache,
  getDemoAccounts,
  getDemoTransactions,
  getDemoBudgets,
  getDemoSavings,
  getDemoLoans,
  getDemoCards,
  getDemoBills,
  getDemoSplitBills,
  getDemoRewards,
  getDemoNotifications,
  getDemoChatHistory,
  getDemoCarbonTracks,
  getDemoTopups,
  getDemoEwalletTransactions,
  getDemoQrPayTransactions,
  getDemoScheduledPayments,
  getDemoFxRates,
  getDemoCryptoPrices
};
