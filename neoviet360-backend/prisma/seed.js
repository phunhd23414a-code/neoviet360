const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");

function resolveAdminSeedConfig(env = process.env) {
  const adminEmail = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
  const adminPassword = String(env.ADMIN_PASSWORD || "");

  if (!adminEmail || !adminEmail.includes("@")) {
    throw new Error(
      "Refusing to seed admin user: ADMIN_EMAIL environment variable is required."
    );
  }
  if (!adminPassword || adminPassword.length < 8) {
    throw new Error(
      "Refusing to seed admin user: ADMIN_PASSWORD environment variable (min 8 characters) is required."
    );
  }

  return { adminEmail, adminPassword };
}

// Sample rows say so: "(mẫu)". A few plain descriptions per category.
const SAMPLE_SPENDING = {
  FOOD: ["Ăn trưa", "Đi chợ", "Cà phê"],
  TRANSPORT: ["Đổ xăng", "Xe công nghệ", "Gửi xe"],
  SHOPPING: ["Mua đồ gia dụng", "Mua quần áo", "Mua hàng trực tuyến"],
  ENTERTAINMENT: ["Xem phim", "Nghe nhạc trực tuyến", "Vé sự kiện"],
  BILLS: ["Tiền điện", "Tiền nước", "Cước internet"],
  HEALTH: ["Nhà thuốc", "Khám bệnh", "Phòng tập"],
  EDUCATION: ["Mua sách", "Học phí khóa học", "Văn phòng phẩm"]
};

/** The next time this day of the month comes round, in Vietnam's morning. */
function nextDayOfMonth(day, now) {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, 2));
  if (date <= now) date.setUTCMonth(date.getUTCMonth() + 1);
  return date;
}

async function seedDatabase({ prismaClient, env = process.env, now = new Date() } = {}) {
  const { adminEmail, adminPassword } = resolveAdminSeedConfig(env);
  const prisma = prismaClient || new PrismaClient();
  const shouldDisconnect = !prismaClient;

  try {
    console.log("Seeding database...");

    const existingUser = await prisma.user.findUnique({
      where: { email: adminEmail },
      select: { id: true }
    });

    if (existingUser) {
      const transactionCount = await prisma.transaction.count({
        where: { userId: existingUser.id }
      });

      if (transactionCount > 0) {
        console.log("Seed data already exists; skipping.");
        return { skipped: true, email: adminEmail };
      }
    }

    const passwordHash = await bcrypt.hash(adminPassword, 12);

    const user = await prisma.user.upsert({
      where: { email: adminEmail },
      update: {},
      create: {
        email: adminEmail,
        passwordHash,
        name: "NeoViet Admin",
        provider: "LOCAL",
        kycStatus: "VERIFIED"
      }
    });

    const accounts = await Promise.all([
      prisma.account.upsert({
        where: { id: "acc-main-001" },
        update: {},
        create: {
          id: "acc-main-001",
          userId: user.id,
          type: "CHECKING",
          name: "Tài khoản chính",
          balance: 147500000,
          currency: "VND",
          accountNumber: "1234567890",
          isDefault: true
        }
      }),
      prisma.account.upsert({
        where: { id: "acc-savings-001" },
        update: {},
        create: {
          id: "acc-savings-001",
          userId: user.id,
          type: "SAVINGS",
          name: "Tài khoản tiết kiệm",
          balance: 50000000,
          currency: "VND",
          accountNumber: "0987654321",
          isDefault: false
        }
      })
    ]);

    const categories = Object.keys(SAMPLE_SPENDING);
    const transactions = [];
    for (let i = 0; i < 50; i++) {
      const date = new Date(now);
      date.setDate(date.getDate() - Math.floor(Math.random() * 30));
      const category = categories[Math.floor(Math.random() * categories.length)];
      transactions.push({
        userId: user.id,
        fromAccountId: accounts[0].id,
        toAccountId: null,
        amount: Math.floor(Math.random() * 500000) + 50000,
        currency: "VND",
        category,
        description: `${SAMPLE_SPENDING[category][i % 3]} (mẫu)`,
        type: "EXPENSE",
        status: "COMPLETED",
        createdAt: date
      });
    }
    // The last salary paid: the 5th of this month, or of last month when that day has not come yet.
    const payday = nextDayOfMonth(5, now);
    payday.setUTCMonth(payday.getUTCMonth() - 1);
    transactions.push({
      id: `seed-income-${payday.toISOString().slice(0, 7)}`,
      userId: user.id,
      fromAccountId: null,
      toAccountId: accounts[0].id,
      amount: 35000000,
      currency: "VND",
      category: "SALARY",
      description: "Lương tháng (mẫu)",
      type: "INCOME",
      status: "COMPLETED",
      createdAt: payday
    });
    await prisma.transaction.createMany({ data: transactions, skipDuplicates: true });

    // Only the first month is stored: an expired budget renews every month when it is read (utils/budgetSpending.js).
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    await prisma.budget.createMany({
      data: [
        { userId: user.id, category: "FOOD", limitAmount: 8000000, period: "MONTHLY", startDate: monthStart, endDate: monthEnd },
        { userId: user.id, category: "TRANSPORT", limitAmount: 3000000, period: "MONTHLY", startDate: monthStart, endDate: monthEnd },
        { userId: user.id, category: "SHOPPING", limitAmount: 5000000, period: "MONTHLY", startDate: monthStart, endDate: monthEnd },
        { userId: user.id, category: "BILLS", limitAmount: 2000000, period: "MONTHLY", startDate: monthStart, endDate: monthEnd }
      ],
      skipDuplicates: true
    });

    // Together the goals hold less than the savings account does.
    const inMonths = (months) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months + 1, 0));
    await prisma.savingsGoal.createMany({
      data: [
        { userId: user.id, accountId: accounts[1].id, name: "Mua nhà", targetAmount: 500000000, currentAmount: 35000000, deadline: inMonths(48) },
        { userId: user.id, accountId: accounts[1].id, name: "Du lịch Nhật Bản", targetAmount: 80000000, currentAmount: 12000000, deadline: inMonths(12) }
      ],
      skipDuplicates: true
    });

    await prisma.card.createMany({
      data: [
        { userId: user.id, accountId: accounts[0].id, cardNumber: "card_" + require("crypto").randomUUID(), last4: "1111", brand: "VISA", type: "DEBIT", limitAmount: 50000000, isFrozen: false, expiresAt: new Date("2028-12-31") },
        { userId: user.id, accountId: accounts[0].id, cardNumber: "card_" + require("crypto").randomUUID(), last4: "0004", brand: "MASTERCARD", type: "CREDIT", limitAmount: 100000000, isFrozen: false, expiresAt: new Date("2027-06-30") }
      ],
      skipDuplicates: true
    });

    await prisma.bill.createMany({
      data: [
        { userId: user.id, name: "Tiền điện", amount: 450000, category: "UTILITIES", dueDate: nextDayOfMonth(25, now), isRecurring: true, status: "PENDING" },
        { userId: user.id, name: "Tiền nước", amount: 180000, category: "UTILITIES", dueDate: nextDayOfMonth(20, now), isRecurring: true, status: "PENDING" },
        { userId: user.id, name: "Internet FPT", amount: 250000, category: "UTILITIES", dueDate: nextDayOfMonth(15, now), isRecurring: true, status: "PENDING" }
      ],
      skipDuplicates: true
    });

    await prisma.reward.createMany({
      data: [
        { userId: user.id, points: 150, type: "EARN", description: "Quà chào mừng (mẫu)", createdAt: new Date() },
        { userId: user.id, points: 50, type: "EARN", description: "Thưởng chuyển khoản (mẫu)", createdAt: new Date() },
        { userId: user.id, points: -20, type: "ADJUST", description: "Điều chỉnh điểm (mẫu)", createdAt: new Date() }
      ],
      skipDuplicates: true
    });

    await prisma.notification.createMany({
      data: [
        { userId: user.id, type: "SYSTEM", title: "Chào mừng", message: "Chào mừng bạn đến với NeoViet 360!", isRead: false },
        { userId: user.id, type: "REWARD", title: "Nhận thưởng", message: "Bạn đã nhận được 50 NeoPoints (điểm mẫu).", isRead: false },
        { userId: user.id, type: "SECURITY", title: "Bảo mật tài khoản", message: "Không chia sẻ mật khẩu hoặc mã OTP cho bất kỳ ai.", isRead: false },
        { userId: user.id, type: "BUDGET", title: "Ngân sách tháng", message: "Xem hạn mức và số đã chi của từng nhóm ở trang Ngân sách.", isRead: false }
      ],
      skipDuplicates: true
    });

    console.log(`Seed completed for admin user: ${adminEmail}`);
    return { skipped: false, email: adminEmail };
  } finally {
    if (shouldDisconnect && typeof prisma.$disconnect === "function") {
      await prisma.$disconnect();
    }
  }
}

module.exports = { seedDatabase, resolveAdminSeedConfig };

if (require.main === module) {
  seedDatabase().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}
