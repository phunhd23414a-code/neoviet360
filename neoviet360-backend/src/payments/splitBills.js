// A split bill is a list of who still owes a share. Marking a share as received only records it: no balance changes.
const { httpError } = require("../utils/httpError");
const { getPrismaTransactionOptions } = require("../utils/prismaTx");

const isPaid = (member) => member.paid === true || member.status === "paid";

/**
 * The bill after one change: { member: index, paid }, { all: true } (everyone has paid) or { cancel: true }.
 * It is settled exactly when every share is in.
 */
function applyChange(bill, change) {
  if (bill.status === "CANCELLED") throw httpError(409, "Yêu cầu chia tiền này đã hủy.");
  if (change.cancel) {
    if (bill.status === "SETTLED") throw httpError(409, "Mọi người đã trả đủ, không hủy được nữa.");
    return { ...bill, status: "CANCELLED" };
  }
  const members = (bill.members || []).map((m) => ({ ...m, paid: isPaid(m), status: isPaid(m) ? "paid" : "pending" }));
  if (!change.all && !members[change.member]) throw httpError(400, "Không tìm thấy người này trong yêu cầu chia tiền.");
  members.forEach((m, i) => {
    if (change.all || i === change.member) Object.assign(m, change.all || change.paid ? { paid: true, status: "paid" } : { paid: false, status: "pending" });
  });
  return { ...bill, members, status: members.length && members.every((m) => m.paid) ? "SETTLED" : "OPEN" };
}

/** Applies a change to a stored bill of this user, with the row locked: two people may tick at the same time. */
function changeSplitBill(prisma, userId, id, change) {
  return prisma.$transaction(async (tx) => {
    const [bill] = await tx.$queryRaw`
      SELECT id, title, total_amount::text AS "totalAmount", members, status::text AS status, (extract(epoch FROM created_at) * 1000)::float8 AS "createdMs"
        FROM split_bills WHERE id = ${id} AND creator_id = ${userId} FOR UPDATE`;
    if (!bill) throw httpError(404, "Không tìm thấy yêu cầu chia tiền này.");
    const { createdMs, ...row } = bill;
    const next = applyChange(row, change);
    await tx.$executeRaw`
      UPDATE split_bills SET members = CAST(${JSON.stringify(next.members)}::text AS jsonb), status = CAST(${next.status}::text AS "SplitBillStatus"),
             updated_at = now() AT TIME ZONE 'UTC' WHERE id = ${bill.id}`;
    return { ...next, creatorId: userId, createdAt: new Date(Number(createdMs)).toISOString() };
  }, getPrismaTransactionOptions());
}

module.exports = { applyChange, changeSplitBill };
