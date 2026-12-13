const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-security-suite";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const app = require("../../neoviet360-backend/src/app");

function signTestToken(userId, email = `${userId}@example.com`) {
  return jwt.sign(
    { typ: "access", sub: userId, email, name: userId, fullName: userId },
    process.env.JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );
}

function request(server, { method = "GET", path, body = undefined, headers = {} }) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: server.address().port,
        path,
        method,
        headers: {
          Accept: "application/json",
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload)
              }
            : {}),
          ...headers
        }
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, json, raw });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("Mass Assignment & IDOR Hardening", () => {
  let server;
  const savedPrisma = {};
  const tokenA = signTestToken("user-a", "usera@example.com");
  const tokenB = signTestToken("user-b", "userb@example.com");

  before(async () => {
    savedPrisma.$queryRaw = prisma.$queryRaw;
    savedPrisma.user = { findUnique: prisma.user.findUnique };
    savedPrisma.account = {
      findUnique: prisma.account.findUnique,
      findFirst: prisma.account.findFirst,
      create: prisma.account.create,
      update: prisma.account.update
    };
    savedPrisma.budget = {
      findUnique: prisma.budget.findUnique,
      create: prisma.budget.create,
      update: prisma.budget.update,
      delete: prisma.budget.delete
    };
    savedPrisma.savingsGoal = {
      findUnique: prisma.savingsGoal.findUnique,
      create: prisma.savingsGoal.create,
      update: prisma.savingsGoal.update
    };
    savedPrisma.bill = {
      findUnique: prisma.bill.findUnique,
      create: prisma.bill.create,
      update: prisma.bill.update,
      delete: prisma.bill.delete
    };
    savedPrisma.card = {
      findUnique: prisma.card.findUnique,
      create: prisma.card.create,
      update: prisma.card.update
    };
    savedPrisma.scheduledPayment = {
      findUnique: prisma.scheduledPayment.findUnique,
      create: prisma.scheduledPayment.create,
      update: prisma.scheduledPayment.update,
      delete: prisma.scheduledPayment.delete
    };
    savedPrisma.notification = {
      findUnique: prisma.notification.findUnique,
      findFirst: prisma.notification.findFirst,
      update: prisma.notification.update,
      updateMany: prisma.notification.updateMany
    };
    savedPrisma.transaction = {
      findUnique: prisma.transaction.findUnique
    };

    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
  });

  after(async () => {
    prisma.$queryRaw = savedPrisma.$queryRaw;
    Object.assign(prisma.user, savedPrisma.user);
    Object.assign(prisma.account, savedPrisma.account);
    Object.assign(prisma.budget, savedPrisma.budget);
    Object.assign(prisma.savingsGoal, savedPrisma.savingsGoal);
    Object.assign(prisma.bill, savedPrisma.bill);
    Object.assign(prisma.card, savedPrisma.card);
    Object.assign(prisma.scheduledPayment, savedPrisma.scheduledPayment);
    Object.assign(prisma.notification, savedPrisma.notification);
    Object.assign(prisma.transaction, savedPrisma.transaction);
    resetDbHealthCache();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    resetDbHealthCache();
    prisma.$queryRaw = async () => [{ "?column?": 1 }];
    prisma.user.findUnique = async ({ where }) => ({
      id: where.id,
      email: `${where.id}@example.com`,
      name: where.id,
      provider: "LOCAL",
      kycStatus: "VERIFIED",
      createdAt: new Date()
    });
    prisma.account.findFirst = async ({ where }) => {
      if (where.id === "acc-a" && where.userId === "user-a") {
        return { id: "acc-a", userId: "user-a", currency: "VND", balance: 1000000 };
      }
      return null;
    };
  });

  it("rejects mass assignment of balance/userId on PUT /api/accounts/:id and unknown fields on POST /api/accounts", async () => {
    let updateCalled = false;
    prisma.account.findUnique = async ({ where }) =>
      where.id === "acc-a" ? { id: "acc-a", userId: "user-a", name: "Main", balance: 100, currency: "VND" } : null;
    prisma.account.update = async (args) => {
      updateCalled = true;
      return { id: "acc-a", ...args.data };
    };

    const r1 = await request(server, {
      method: "PUT",
      path: "/api/accounts/acc-a",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: "Hacked", balance: 999999999, userId: "user-b" }
    });
    assert.equal(r1.status, 400);
    assert.equal(updateCalled, false);

    const rCreate = await request(server, {
      method: "POST",
      path: "/api/accounts",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: "New Acc", accountNumber: "1903000111", balance: 5000000, userId: "user-b" }
    });
    assert.equal(rCreate.status, 400);

    // Valid allowlisted update succeeds
    const rValid = await request(server, {
      method: "PUT",
      path: "/api/accounts/acc-a",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: "Updated Main" }
    });
    assert.equal(rValid.status, 200);
    assert.equal(updateCalled, true);
  });

  it("rejects mass assignment on budgets create & update", async () => {
    let called = false;
    prisma.budget.findUnique = async () => ({ id: "bud-a", userId: "user-a", category: "FOOD", limitAmount: 1000 });
    prisma.budget.update = async (args) => {
      called = true;
      return args.data;
    };
    prisma.budget.create = async (args) => {
      called = true;
      return args.data;
    };

    const rUpd = await request(server, {
      method: "PUT",
      path: "/api/budgets/bud-a",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { limitAmount: 2000, userId: "user-b" }
    });
    assert.equal(rUpd.status, 400);
    assert.equal(called, false);

    const rCreate = await request(server, {
      method: "POST",
      path: "/api/budgets",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { category: "FOOD", limitAmount: 5000, userId: "user-b", extraField: "bad" }
    });
    assert.equal(rCreate.status, 400);
    assert.equal(called, false);
  });

  it("rejects mass assignment of currentAmount/userId on savings create & update", async () => {
    let called = false;
    prisma.savingsGoal.findUnique = async () => ({ id: "sav-a", userId: "user-a", name: "Trip", targetAmount: 5000 });
    prisma.savingsGoal.update = async (args) => {
      called = true;
      return args.data;
    };

    const rUpd = await request(server, {
      method: "PUT",
      path: "/api/savings/sav-a",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { currentAmount: 999999, userId: "user-b" }
    });
    assert.equal(rUpd.status, 400);
    assert.equal(called, false);

    const rCreate = await request(server, {
      method: "POST",
      path: "/api/savings",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: "House", targetAmount: 10000, currentAmount: 10000 }
    });
    assert.equal(rCreate.status, 400);
  });

  it("rejects mass assignment of status/userId on bills create & update", async () => {
    let called = false;
    prisma.bill.findUnique = async () => ({ id: "bill-a", userId: "user-a", name: "EVN", status: "PENDING" });
    prisma.bill.update = async (args) => {
      called = true;
      return args.data;
    };

    const rUpd = await request(server, {
      method: "PUT",
      path: "/api/bills/bill-a",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { status: "PAID", userId: "user-b" }
    });
    assert.equal(rUpd.status, 400);
    assert.equal(called, false);

    const rCreate = await request(server, {
      method: "POST",
      path: "/api/bills",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: "Water", amount: 100000, status: "PAID" }
    });
    assert.equal(rCreate.status, 400);
  });

  it("rejects mass assignment of spent/isFrozen/userId on cards create & freeze", async () => {
    let called = false;
    prisma.card.create = async (args) => {
      called = true;
      return args.data;
    };
    prisma.card.findUnique = async () => ({ id: "card-a", userId: "user-a", isFrozen: false });
    prisma.card.update = async (args) => {
      called = true;
      return args.data;
    };

    const rCreate = await request(server, {
      method: "POST",
      path: "/api/cards",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { accountId: "acc-a", cardNumber: "4111222233334444", spent: 0, isFrozen: false, userId: "user-b" }
    });
    assert.equal(rCreate.status, 400);
    assert.equal(called, false);

    const rFreeze = await request(server, {
      method: "PUT",
      path: "/api/cards/card-a/freeze",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { limitAmount: 999999999 }
    });
    assert.equal(rFreeze.status, 400);
    assert.equal(called, false);
  });

  it("rejects mass assignment of userId/lastRunAt on scheduled payments create & update", async () => {
    let called = false;
    prisma.scheduledPayment.findUnique = async () => ({
      id: "sched-a",
      userId: "user-a",
      accountId: "acc-a",
      isActive: true
    });
    prisma.scheduledPayment.update = async (args) => {
      called = true;
      return args.data;
    };

    const rUpd = await request(server, {
      method: "PUT",
      path: "/api/payment/scheduled/sched-a",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { userId: "user-b", lastRunAt: new Date().toISOString() }
    });
    assert.equal(rUpd.status, 400);
    assert.equal(called, false);

    const rCreate = await request(server, {
      method: "POST",
      path: "/api/payment/scheduled",
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        accountId: "acc-a",
        type: "bill",
        recipient: "EVN",
        amount: 500000,
        userId: "user-b"
      }
    });
    assert.equal(rCreate.status, 400);
  });

  it("blocks IDOR on PUT /api/notifications/:id/read for another user's notification", async () => {
    const notifications = [
      { id: "notif-a", userId: "user-a", isRead: false }
    ];

    prisma.notification.findUnique = async ({ where }) =>
      notifications.find((n) => n.id === where.id) || null;
    prisma.notification.findFirst = async ({ where }) =>
      notifications.find((n) => n.id === where.id && n.userId === where.userId) || null;
    prisma.notification.update = async ({ where, data }) => {
      const n = notifications.find((x) => x.id === where.id);
      if (n) Object.assign(n, data);
      return n;
    };
    prisma.notification.updateMany = async ({ where, data }) => {
      let count = 0;
      for (const n of notifications) {
        if (n.id === where.id && (!where.userId || n.userId === where.userId)) {
          Object.assign(n, data);
          count += 1;
        }
      }
      return { count };
    };

    // User B tries to mark User A's notification as read -> must be rejected with 404
    const rIdor = await request(server, {
      method: "PUT",
      path: "/api/notifications/notif-a/read",
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert.equal(rIdor.status, 404);
    assert.equal(notifications[0].isRead, false, "User B must NOT be able to mutate User A's notification");

    // User A marks their own notification as read -> 200
    const rOwner = await request(server, {
      method: "PUT",
      path: "/api/notifications/notif-a/read",
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(rOwner.status, 200);
    assert.equal(notifications[0].isRead, true);
  });

  it("blocks IDOR across /:id routes for accounts, transactions, budgets, savings, cards, bills, scheduled payments", async () => {
    prisma.account.findUnique = async () => ({ id: "acc-a", userId: "user-a" });
    prisma.transaction.findUnique = async () => ({ id: "tx-a", userId: "user-a" });
    prisma.budget.findUnique = async () => ({ id: "bud-a", userId: "user-a" });
    prisma.savingsGoal.findUnique = async () => ({ id: "sav-a", userId: "user-a" });
    prisma.card.findUnique = async () => ({ id: "card-a", userId: "user-a", isFrozen: false });
    prisma.bill.findUnique = async () => ({ id: "bill-a", userId: "user-a" });
    prisma.scheduledPayment.findUnique = async () => ({ id: "sched-a", userId: "user-a", isActive: true });

    const cases = [
      { method: "GET", path: "/api/accounts/acc-a" },
      { method: "PUT", path: "/api/accounts/acc-a", body: { name: "Steal" } },
      { method: "GET", path: "/api/transactions/tx-a" },
      { method: "PUT", path: "/api/budgets/bud-a", body: { limitAmount: 100 } },
      { method: "DELETE", path: "/api/budgets/bud-a" },
      { method: "PUT", path: "/api/savings/sav-a", body: { name: "Steal" } },
      { method: "PUT", path: "/api/cards/card-a/freeze" },
      { method: "PUT", path: "/api/bills/bill-a", body: { name: "Steal" } },
      { method: "DELETE", path: "/api/bills/bill-a" },
      { method: "PUT", path: "/api/payment/scheduled/sched-a", body: { recipient: "Steal" } },
      { method: "DELETE", path: "/api/payment/scheduled/sched-a" },
      { method: "PATCH", path: "/api/payment/scheduled/sched-a/toggle" }
    ];

    for (const c of cases) {
      const res = await request(server, {
        ...c,
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      assert.equal(res.status, 404, `Expected 404 IDOR block for ${c.method} ${c.path}, got ${res.status}`);
    }
  });
});
