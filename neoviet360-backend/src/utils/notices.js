// The notices that no transaction writes: a limit that is nearly used up, a bill that is nearly due.
// Made when the bell is read. The id names the case, so each is written once however often the bell is read.
const prisma = require("../config/prisma");
const { vnDate } = require("./userSpending");
const { DAY, budgetLabel, startOfVnDay, withSpending } = require("./budgetSpending");

const NEARLY = 0.9;
const DUE_DAYS = 3;
const vnd = (n) => `${Number(n).toLocaleString("vi-VN", { maximumFractionDigits: 0 })} ₫`;
const dayMonth = (date) => vnDate(new Date(date)).slice(5).split("-").reverse().join("/");

async function dueNotices(userId, now = new Date()) {
  const today = startOfVnDay(now);
  const [budgets, bills] = await Promise.all([
    prisma.budget.findMany({ where: { userId } }),
    prisma.bill.findMany({ where: { userId, status: { in: ["PENDING", "OVERDUE"] }, dueDate: { lt: new Date(today.getTime() + (DUE_DAYS + 1) * DAY) } }, take: 20 })
  ]);
  const spent = budgets.length ? await withSpending(prisma, userId, budgets, now) : [];
  const nearly = spent.filter((b) => Number(b.limitAmount) > 0 && Number(b.spent) >= NEARLY * Number(b.limitAmount) && Number(b.spent) <= Number(b.limitAmount));
  return [
    ...nearly.map((b) => ({
      id: `budget-${b.id}-${b.startDate.toISOString().slice(0, 10)}-${Number(b.limitAmount)}`, userId, type: "BUDGET", title: "Hạn mức gần hết",
      message: `Bạn đã chi ${vnd(b.spent)} trên hạn mức ${vnd(b.limitAmount)} của mục ${budgetLabel(b.category)}.`
    })),
    ...bills.map((b) => {
      const late = new Date(b.dueDate) < today;
      return {
        id: `bill-${b.id}-${new Date(b.dueDate).toISOString().slice(0, 10)}-${late ? "late" : "due"}`, userId, type: "BILL",
        title: late ? "Hóa đơn đã quá hạn" : "Hóa đơn sắp đến hạn", message: `${b.name} ${vnd(b.amount)}, hạn trả ${dayMonth(b.dueDate)}.`
      };
    })
  ];
}

/** Writes the ones that are not there yet. A failure is logged; the bell still opens. */
async function writeDueNotices(userId, now = new Date()) {
  try {
    const data = await dueNotices(userId, now);
    if (data.length) await prisma.notification.createMany({ data, skipDuplicates: true });
  } catch (error) {
    console.warn("[notices] could not be written:", error?.code || error?.name);
  }
}

module.exports = { dueNotices, writeDueNotices };
