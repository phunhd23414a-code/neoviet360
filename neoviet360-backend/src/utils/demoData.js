// The demo customer. Everything is read from data/*.json, the files the web app shows in a demo session, so the API,
// the assistant and the pages state the same balances, transactions and limits. It is one fixed sample month
// (June 2026): dates never follow the clock.
const user = require("../../../data/user.json");
const accountRows = require("../../../data/accounts.json");
const transactionRows = require("../../../data/transactions.json");
const { budgets: budgetRows } = require("../../../data/budgets.json");
const savingsRows = require("../../../data/savings-goals.json");
const billRows = require("../../../data/customer-bills.json");
const scheduledRows = require("../../../data/recurring-payments.json");
const splitRows = require("../../../data/split-bills.json");
const rewardRows = require("../../../data/rewards.json");
const { httpError } = require("./httpError");
const { DAY, budgetWindow, budgetLabel } = require("./budgetSpending");
const { monthlyLoanPayment, remainingLoan } = require("./loan");

/** The moment the sample data describes: three days after its last transaction. */
const DEMO_NOW = new Date("2026-06-17T01:27:00.000Z");
const JOINED = `${user.joinDate}T08:00:00.000Z`;
const ago = (days) => new Date(DEMO_NOW.getTime() - days * DAY).toISOString();

const profile = (over) => ({
  name: user.fullName,
  fullName: user.fullName,
  avatar: null,
  provider: "LOCAL",
  phone: user.phone,
  kycStatus: "VERIFIED",
  tier: user.tier,
  mock: true,
  createdAt: JOINED,
  ...over
});
const DEMO_USER = profile({ id: user.id, email: user.email });
// Pre-filled on the login page. With the database up, login checks the real admin row first (live session);
// these copies are used only when the database is unavailable.
const ADMIN_DEMO_USER = profile({ id: "mock-001", email: "admin@neoviet360.vn" });

const ACCOUNT_TYPES = { checking: "CHECKING", savings: "SAVINGS", wallet: "WALLET", fx: "CHECKING" };
const CATEGORIES = { bill: "BILLS", travel: "TRANSPORT", eating: "FOOD", utilities: "BILLS" };
const categoryOf = (name) => CATEGORIES[name] || name.toUpperCase();
// Ids the pages send when they have no account list yet.
const ACCOUNT_ALIASES = { "acc-main-001": "ACC-001", "acc-savings-001": "ACC-002", "acc-wallet-001": "ACC-003" };
const demoAccountId = (id) => ACCOUNT_ALIASES[id] || id;

const getDemoAccounts = (userId = DEMO_USER.id) => accountRows.map((row) => ({
  id: row.id,
  userId,
  type: ACCOUNT_TYPES[row.type],
  name: row.name,
  balance: row.balance,
  currency: row.currency,
  accountNumber: row.accountNumber,
  isDefault: row.isDefault,
  createdAt: JOINED,
  updatedAt: DEMO_NOW.toISOString()
}));

/** The sample row with this id; an unknown id is a 404, as in a live session. */
function findDemo(rows, id, message) {
  const found = rows.find((row) => row.id === id);
  if (!found) throw httpError(404, message);
  return found;
}

const getDemoTransactions = (userId = DEMO_USER.id) => transactionRows.map((row) => {
  const credit = row.type === "credit";
  const toSavings = row.category === "transfer" && !credit;
  return {
    id: row.id,
    userId,
    fromAccountId: credit ? null : row.accountId,
    toAccountId: credit ? row.accountId : toSavings ? "ACC-002" : null,
    amount: row.amount,
    currency: row.currency,
    category: toSavings ? "SAVINGS" : categoryOf(row.category),
    description: `${row.merchant}: ${row.note}`,
    type: credit ? "INCOME" : toSavings ? "TRANSFER" : row.category === "bill" ? "PAYMENT" : "EXPENSE",
    status: "COMPLETED",
    createdAt: new Date(row.timestamp).toISOString(),
    updatedAt: new Date(row.timestamp).toISOString()
  };
}).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

const SPENDING_TYPES = ["EXPENSE", "PAYMENT"];
const getDemoBudgets = (userId = DEMO_USER.id) => {
  const transactions = getDemoTransactions(userId);
  return budgetRows.filter((row) => row.enabled).map((row) => {
    const category = categoryOf(row.category);
    const { from, before } = budgetWindow({ period: "MONTHLY", startDate: "2026-06-01", endDate: "2026-06-30" }, DEMO_NOW);
    const spent = transactions
      .filter((t) => t.category === category && t.currency === "VND" && SPENDING_TYPES.includes(t.type)
        && new Date(t.createdAt) >= from && new Date(t.createdAt) < before)
      .reduce((sum, t) => sum + t.amount, 0);
    return {
      id: row.id,
      userId,
      category,
      limitAmount: row.limit,
      spent,
      period: "MONTHLY",
      startDate: from.toISOString(),
      endDate: new Date(before.getTime() - 1).toISOString(),
      createdAt: from.toISOString(),
      updatedAt: from.toISOString()
    };
  });
};

const stamped = (row, userId) => ({ ...row, userId, createdAt: JOINED, updatedAt: DEMO_NOW.toISOString() });

const getDemoSavings = (userId = DEMO_USER.id) => {
  const accounts = getDemoAccounts(userId);
  return savingsRows.map((row) => ({ ...stamped(row, userId), account: accounts.find((a) => a.id === row.accountId) }));
};

const getDemoLoans = (userId = DEMO_USER.id) => {
  const loan = { amount: 100000000, interestRate: 7.5, termMonths: 24 };
  return [{
    id: "loan-demo-001",
    userId,
    ...loan,
    monthlyPayment: monthlyLoanPayment(loan),
    remaining: remainingLoan(loan, 12),
    status: "ACTIVE",
    createdAt: "2025-06-01T08:00:00.000Z",
    updatedAt: DEMO_NOW.toISOString()
  }];
};

const getDemoCards = (userId = DEMO_USER.id) => {
  const account = getDemoAccounts(userId)[0];
  const card = (over) => ({ userId, accountId: account.id, isFrozen: false, createdAt: JOINED, updatedAt: DEMO_NOW.toISOString(), account, ...over });
  return [
    card({ id: "card-demo-001", cardNumber: "4111111111111111", type: "DEBIT", limitAmount: 50000000, spent: 4850000, expiresAt: "2028-12-31T00:00:00.000Z" }),
    card({ id: "card-demo-002", cardNumber: "5500000000000004", type: "CREDIT", limitAmount: 100000000, spent: 0, expiresAt: "2027-06-30T00:00:00.000Z" })
  ];
};

const getDemoBills = (userId = DEMO_USER.id) => billRows.map((row) => stamped(row, userId));
const getDemoScheduledPayments = (userId = DEMO_USER.id) => scheduledRows.map((row) => ({ ...row, userId, createdAt: JOINED }));
const getDemoSplitBills = (userId = DEMO_USER.id) => splitRows.map((row) => ({ ...row, creatorId: userId, updatedAt: row.createdAt }));

const getDemoRewards = (userId = DEMO_USER.id) => {
  const rewards = rewardRows.map((row) => ({ ...row, userId }));
  return { rewards, totalPoints: rewards.reduce((sum, item) => sum + item.points, 0) };
};

const getDemoNotifications = (userId = DEMO_USER.id) => {
  const [budget] = getDemoBudgets(userId).sort((a, b) => b.spent / b.limitAmount - a.spent / a.limitAmount);
  const [reward] = getDemoRewards(userId).rewards;
  const used = Math.round((budget.spent / budget.limitAmount) * 100);
  return [
    { type: "SYSTEM", title: "Chào mừng đến với NeoViet 360", message: "Đây là dữ liệu mẫu của tháng 6/2026, không phải tiền thật.", isRead: false, createdAt: ago(0) },
    { type: "BUDGET", title: "Ngân sách tháng 6/2026", message: `${budgetLabel(budget.category)} đã dùng ${used}% hạn mức tháng này.`, isRead: true, createdAt: ago(1) },
    { type: "REWARD", title: "Nhận thưởng NeoPoints", message: `Bạn nhận ${reward.points.toLocaleString("vi-VN")} NeoPoints: ${reward.description}.`, isRead: false, createdAt: reward.createdAt }
  ].map((row, i) => ({ id: `notif-demo-00${i + 1}`, userId, ...row }));
};

const getDemoChatHistory = (userId = DEMO_USER.id) => [{
  id: "chat-demo-001",
  userId,
  role: "ASSISTANT",
  content: "Chào bạn! Tôi là NeoViet AI Coach. Bạn muốn phân tích chi tiêu, tối ưu ngân sách hay lên kế hoạch tiết kiệm hôm nay?",
  createdAt: new Date().toISOString()
}];

const getDemoCarbonTracks = (userId = DEMO_USER.id) => {
  const track = (id, transactionId, carbonKg) => {
    const { category, createdAt } = getDemoTransactions(userId).find((t) => t.id === transactionId);
    return { id, userId, transactionId, category, carbonKg, createdAt };
  };
  return [track("carbon-demo-001", "TXN-015", 1.45), track("carbon-demo-002", "TXN-007", 2.8)];
};

// The sample month has no phone top-up, no e-wallet transfer and no QR payment, so these lists are empty.
const getDemoTopups = () => [];
const getDemoEwalletTransactions = () => [];
const getDemoQrPayTransactions = () => [];

module.exports = {
  DEMO_NOW,
  DEMO_USER,
  ADMIN_DEMO_USER,
  demoAccountId,
  findDemo,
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
  getDemoScheduledPayments
};
