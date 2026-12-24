/** Replies of /api/chat that need no model: computed from the user's own figures, in the language of the question. */
const { vnDate, CATEGORY_LABELS_VI } = require("./userSpending");

const INTENTS = [
  ["bills", /hóa đơn|hoá đơn|tiền điện|tiền nước|điện nước|tiền mạng|internet|\bbills?\b|electricity|utilit/],
  ["savings", /tiết kiệm|mục tiêu|tích lũy|\bsavings?\b|\bgoals?\b/],
  ["budget", /ngân sách|hạn mức|\bbudgets?\b/],
  ["invest", /đầu tư|crypto|chứng khoán|cổ phiếu|\binvest|\bstocks?\b/],
  ["spending", /chi tiêu|đã chi|chi bao nhiêu|tiêu bao nhiêu|tiêu hết|chi cho|\bspen[dt]|\bexpens/],
  ["balance", /số dư|tài khoản|tiền|\bbalances?\b|\baccounts?\b|\bmoney\b/]
];

const CATEGORY_WORDS = {
  FOOD: /ăn uống|ăn ngoài|đồ ăn|\bfood\b|\bdining\b/,
  TRANSPORT: /di chuyển|đi lại|xăng|taxi|transport/,
  SHOPPING: /mua sắm|shopping/,
  ENTERTAINMENT: /giải trí|xem phim|entertainment/,
  BILLS: /hóa đơn|hoá đơn|\bbills?\b/,
  HEALTH: /sức khỏe|sức khoẻ|y tế|health/,
  EDUCATION: /giáo dục|học phí|education/
};

const EN_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

const detectIntent = (text) => (INTENTS.find(([, re]) => re.test(text)) || ["default"])[0];

/** Month the question is about, as YYYY-MM; the current month when none is named. */
function questionMonth(text, now = new Date()) {
  const current = vnDate(now).slice(0, 7);
  const [year, month] = current.split("-").map(Number);
  const format = (y, m) => new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 7);
  if (/tháng trước|last month/.test(text)) return format(year, month - 1);
  const vi = text.match(/tháng\s*(\d{1,2})(?:\s*(?:\/|-|năm)\s*(\d{4}))?/);
  const en = text.match(new RegExp(`\\b(${EN_MONTHS.join("|")})\\b(?:\\s+(\\d{4}))?`));
  const named = vi ? Number(vi[1]) : en && (en[1] !== "may" || en[2]) ? EN_MONTHS.indexOf(en[1]) + 1 : 0;
  if (named < 1 || named > 12) return current;
  const givenYear = Number((vi || en)[2]) || 0;
  return format(givenYear || (named > month ? year - 1 : year), named);
}

const amounts = (totals, locale) =>
  Object.entries(totals)
    .map(([currency, n]) =>
      currency === "VND"
        ? `${Math.round(n).toLocaleString("vi-VN")} ₫`
        : `${n.toLocaleString(locale, { maximumFractionDigits: 2 })} ${currency}`)
    .join(" + ");

function buildRuleBasedReply(message, { lang, totalBalance, foreign, totalBudget, totalSavings, spending, bills, portfolio, demo, now }) {
  const text = String(message || "").normalize("NFC").toLowerCase();
  const say = (vi, en) => (lang === "en" ? en : vi);
  const fmt = (n) => `${Math.round(Number(n) || 0).toLocaleString("vi-VN")} ₫`;
  const month = questionMonth(text, now);
  const monthLabel = say(`Tháng ${Number(month.slice(5))}/${month.slice(0, 4)}`, `In ${EN_MONTHS[Number(month.slice(5)) - 1].replace(/^./, (c) => c.toUpperCase())} ${month.slice(0, 4)}`);
  const sample = demo ? say(" (Số liệu mẫu của tài khoản demo.)", " (Sample figures of the demo account.)") : "";

  /** Spending of `month`, for one category or all; null when it cannot be stated. */
  const spent = (category) => {
    if (!spending || month < spending.start_date.slice(0, 7) || month > spending.end_date.slice(0, 7)) return null;
    const totals = {};
    for (const row of spending.by_month_and_category) {
      if (row.kind !== "spending" || row.month !== month || (category && row.category !== category)) continue;
      totals[row.currency] = (totals[row.currency] || 0) + row.amount;
    }
    return amounts(totals, say("vi-VN", "en-US")) || "0 ₫";
  };
  const noSpending = say(
    "Tôi chưa đọc được giao dịch của khoảng thời gian này (chỉ xem được 12 tháng gần nhất). Bạn có thể xem trong mục Giao dịch.",
    "I cannot read transactions for that period (only the last 12 months). You can look in the Transactions page."
  );

  switch (detectIntent(text)) {
    case "bills": {
      const total = spent("BILLS");
      const due = (bills || []).slice(0, 5).map((b) => `${b.name} ${fmt(b.amount)}`).join("; ");
      return (
        (total === null ? noSpending : say(
          `${monthLabel} bạn đã chi ${total} cho nhóm Hóa đơn (điện, nước, internet gộp chung, ứng dụng không tách riêng từng loại).`,
          `${monthLabel} you spent ${total} on bills (electricity, water and internet together; the app does not split them).`)) +
        (due ? say(` Hóa đơn chưa thanh toán: ${due}.`, ` Unpaid bills: ${due}.`) : say(" Không có hóa đơn nào đang chờ thanh toán.", " There are no unpaid bills.")) +
        sample
      );
    }
    case "savings":
      return say(
        `Bạn đã để dành ${fmt(totalSavings)} cho các mục tiêu tiết kiệm. Một cách chia thu nhập hay dùng là 50% nhu cầu thiết yếu, 30% mong muốn, 20% tiết kiệm.`,
        `You have put aside ${fmt(totalSavings)} for your savings goals. A common split of income is 50% needs, 30% wants, 20% savings.`) + sample;
    case "budget": {
      const total = spent();
      return say(
        `Tổng hạn mức ngân sách bạn đã đặt là ${fmt(totalBudget)}.${total === null ? "" : ` ${monthLabel} bạn đã chi ${total}.`}`,
        `Your budget limits add up to ${fmt(totalBudget)}.${total === null ? "" : ` ${monthLabel} you spent ${total}.`}`) + sample;
    }
    case "invest": {
      const held = portfolio?.holdings.length ? say(
        `Danh mục đầu tư mô phỏng của bạn đang trị giá ${fmt(portfolio.value)}, ${portfolio.profit < 0 ? "lỗ" : "lãi"} ${fmt(Math.abs(portfolio.profit))} so với giá vốn. `,
        `Your simulated portfolio is worth ${fmt(portfolio.value)}, a ${portfolio.profit < 0 ? "loss" : "profit"} of ${fmt(Math.abs(portfolio.profit))} against its cost. `) : "";
      return held + say(
        `Số dư VND của bạn là ${fmt(totalBalance)}. Trước khi đầu tư, nên giữ quỹ dự phòng 3–6 tháng chi tiêu và chỉ dùng phần tiền bạn chấp nhận được rủi ro. Đây là thông tin tham khảo, không phải tư vấn đầu tư.`,
        `Your VND balance is ${fmt(totalBalance)}. Before investing, keep 3 to 6 months of expenses in reserve and only use money you can afford to risk. This is general information, not investment advice.`) + sample;
    }
    case "spending": {
      const category = (Object.entries(CATEGORY_WORDS).find(([, re]) => re.test(text)) || [])[0];
      const total = spent(category);
      if (total === null) return noSpending;
      const of = category ? say(` cho nhóm ${CATEGORY_LABELS_VI[category]}`, ` on ${category.toLowerCase()}`) : "";
      return say(
        `${monthLabel} bạn đã chi ${total}${of} (chỉ tính giao dịch hoàn tất, không tính chuyển khoản).`,
        `${monthLabel} you spent ${total}${of} (completed transactions only, transfers not counted).`) + sample;
    }
    case "balance":
      return say(
        `Tổng số dư VND của bạn là ${fmt(totalBalance)}${foreign ? `, ngoài ra có ${foreign} (chưa cộng vào tổng)` : ""}. Tiền đã để dành cho mục tiêu tiết kiệm: ${fmt(totalSavings)}.`,
        `Your total VND balance is ${fmt(totalBalance)}${foreign ? `, plus ${foreign} (not added to the total)` : ""}. Set aside for savings goals: ${fmt(totalSavings)}.`) + sample;
    default:
      return say(
        `Tôi có thể trả lời về số dư, chi tiêu theo tháng, ngân sách, tiết kiệm và hóa đơn của bạn. Ví dụ: "Tháng này tôi chi bao nhiêu cho ăn uống?"`,
        `I can answer questions about your balance, monthly spending, budgets, savings and bills. For example: "How much did I spend on food this month?"`);
  }
}

module.exports = { buildRuleBasedReply, detectIntent, questionMonth };
