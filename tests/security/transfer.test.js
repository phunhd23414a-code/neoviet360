const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const { Prisma } = require("@prisma/client");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-transfer-suite";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { resetDbHealthCache } = require("../../neoviet360-backend/src/utils/dbHealth");
const transferController = require("../../neoviet360-backend/src/controllers/transfer.controller");
const app = require("../../neoviet360-backend/src/app");

function signToken(userId) {
  return jwt.sign(
    { typ: "access", sub: userId, email: `${userId}@example.com`, name: userId },
    process.env.JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );
}

function postTransfer(server, token, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: server.address().port,
        path: "/api/transfer",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": require("crypto").randomUUID(),
          ...extraHeaders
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
          resolve({ status: res.statusCode, headers: res.headers, json });
        });
      }
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

describe("Transfer Atomicity, Decimal, Currency & Idempotency", () => {
  let server;
  const saved = {};
  const tokenA = signToken("user-a");
  const tokenB = signToken("user-b");

  before(async () => {
    saved.$queryRaw = prisma.$queryRaw;
    saved.$transaction = prisma.$transaction;
    saved.userFindUnique = prisma.user.findUnique;
    saved.idempotencyKey = prisma.idempotencyKey;

    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
  });

  after(async () => {
    prisma.$queryRaw = saved.$queryRaw;
    prisma.$transaction = saved.$transaction;
    prisma.user.findUnique = saved.userFindUnique;
    prisma.idempotencyKey = saved.idempotencyKey;
    resetDbHealthCache();
    await new Promise((resolve) => server.close(resolve));
  });

  function createMockDb({ idempotencyTableMissing = false } = {}) {
    const accounts = new Map([
      ["acc-a-vnd", { id: "acc-a-vnd", userId: "user-a", accountNumber: "100001", balance: new Prisma.Decimal("500000.00"), currency: "VND" }],
      ["acc-a-save", { id: "acc-a-save", userId: "user-a", accountNumber: "100002", balance: new Prisma.Decimal("0"), currency: "VND" }],
      ["acc-b-vnd", { id: "acc-b-vnd", userId: "user-b", accountNumber: "200001", balance: new Prisma.Decimal("100000.00"), currency: "VND" }],
      ["acc-b-usd", { id: "acc-b-usd", userId: "user-b", accountNumber: "200002", balance: new Prisma.Decimal("500.00"), currency: "USD" }]
    ]);
    const idempStore = new Map();
    const txs = [];
    const calls = { updateMany: [], update: [], txCreate: [], reward: [] };

    const missingTableError = () => {
      const err = new Error('The table `public.idempotency_keys` does not exist in the current database.');
      err.code = "P2021";
      return err;
    };

    const idempDelegate = {
      findUnique: async ({ where }) => {
        if (idempotencyTableMissing) throw missingTableError();
        const k = `${where.userId_key.userId}:${where.userId_key.key}`;
        return idempStore.get(k) || null;
      },
      create: async ({ data }) => {
        if (idempotencyTableMissing) throw missingTableError();
        const k = `${data.userId}:${data.key}`;
        if (idempStore.has(k)) {
          const dup = new Error("Unique constraint failed");
          dup.code = "P2002";
          throw dup;
        }
        idempStore.set(k, data);
        return data;
      }
    };

    prisma.idempotencyKey = idempDelegate;

    prisma.$transaction = async (fn) => {
      const tx = {
        // Outbox inserts (AML events) are raw SQL; record them like a database would.
        $queryRawUnsafe: async (sql, ...params) => {
          (globalThis.__outboxInserts ||= []).push({ sql, params });
          return [{ id: `ob-${globalThis.__outboxInserts.length}` }];
        },
        account: {
          findUnique: async ({ where }) => {
            const acc = accounts.get(where.id);
            return acc ? { ...acc } : null;
          },
          findFirst: async ({ where }) => {
            for (const acc of accounts.values()) {
              if (where.accountNumber && acc.accountNumber === where.accountNumber) return { ...acc };
              if (where.id && acc.id === where.id && (!where.userId || acc.userId === where.userId)) return { ...acc };
            }
            return null;
          },
          updateMany: async (args) => {
            calls.updateMany.push(args);
            const acc = accounts.get(args.where.id);
            if (!acc) return { count: 0 };
            if (args.where.userId && acc.userId !== args.where.userId) return { count: 0 };
            const required = new Prisma.Decimal(args.where.balance.gte);
            if (acc.balance.lt(required)) return { count: 0 };
            acc.balance = acc.balance.sub(new Prisma.Decimal(args.data.balance.decrement));
            return { count: 1 };
          },
          update: async (args) => {
            calls.update.push(args);
            const acc = accounts.get(args.where.id);
            if (args.data.balance?.decrement !== undefined) {
              acc.balance = acc.balance.sub(new Prisma.Decimal(args.data.balance.decrement));
            }
            if (args.data.balance?.increment !== undefined) {
              acc.balance = acc.balance.add(new Prisma.Decimal(args.data.balance.increment));
            }
            return { ...acc };
          }
        },
        transaction: {
          create: async ({ data }) => {
            const created = { id: `tx-${txs.length + 1}`, ...data, createdAt: new Date().toISOString() };
            calls.txCreate.push(created);
            txs.push(created);
            return created;
          },
          aggregate: async () => ({ _sum: { amount: new Prisma.Decimal("0") } })
        },
        reward: {
          create: async ({ data }) => { calls.reward.push(data); return data; }
        },
        budget: {
          findMany: async () => []
        },
        notification: {
          create: async ({ data }) => data
        },
        idempotencyKey: idempDelegate
      };
      return fn(tx);
    };

    return { accounts, txs, calls, idempStore };
  }

  beforeEach(() => {
    resetDbHealthCache();
    if (typeof transferController._resetIdempotencyCache === "function") {
      transferController._resetIdempotencyCache();
    }
    prisma.$queryRaw = async () => [{ "?column?": 1 }];
    prisma.user.findUnique = async ({ where }) => ({
      id: where.id,
      email: `${where.id}@example.com`,
      name: where.id,
      provider: "LOCAL",
      kycStatus: "VERIFIED",
      createdAt: new Date()
    });
  });

  it("uses atomic conditional updateMany debit (id, userId, balance >= amount) and checks count === 1", async () => {
    const db = createMockDb();
    const res = await postTransfer(server, tokenA, {
      fromAccountId: "acc-a-vnd",
      toAccountId: "acc-b-vnd",
      amount: "125000"
    });
    assert.equal(res.status, 201);
    assert.equal(db.calls.updateMany.length, 1, "Must use atomic conditional updateMany for debit");
    assert.equal(db.calls.updateMany[0].where.id, "acc-a-vnd");
    assert.equal(db.calls.updateMany[0].where.userId, "user-a");
    assert.ok(db.calls.updateMany[0].where.balance?.gte instanceof Prisma.Decimal);
    assert.equal(db.accounts.get("acc-a-vnd").balance.toFixed(2), "375000.00");
    assert.equal(db.accounts.get("acc-b-vnd").balance.toFixed(2), "225000.00");
  });

  it("the receiver gets an income row of their own; a move between own accounts stays one row", async () => {
    const db = createMockDb();
    const res = await postTransfer(server, tokenA, { fromAccountId: "acc-a-vnd", toAccountId: "acc-b-vnd", amount: 20000, description: "Tiền cơm" });
    const [sent, received] = db.calls.txCreate.map((c) => c.data || c);
    assert.equal(db.calls.txCreate.length, 2);
    assert.deepEqual([sent.userId, sent.type, res.json.userId], ["user-a", "TRANSFER", "user-a"]);
    assert.deepEqual([received.userId, received.type, received.toAccountId, received.amount.toFixed(0)], ["user-b", "INCOME", "acc-b-vnd", "20000"]);
    assert.equal(received.fromAccountId, undefined, "the sender's account id is not shown to the receiver");
    assert.equal(received.description, "Nhận từ user-a: Tiền cơm");
    await postTransfer(server, tokenA, { fromAccountId: "acc-a-vnd", toAccountId: "acc-a-save", amount: 1000 });
    assert.equal(db.calls.txCreate.length, 3);
  });

  it("gives points for a transfer to someone else, none between own accounts", async () => {
    const db = createMockDb();
    assert.equal((await postTransfer(server, tokenA, { fromAccountId: "acc-a-vnd", toAccountId: "acc-a-save", amount: 100000 })).status, 201);
    assert.equal(db.calls.reward.length, 0);
    assert.equal((await postTransfer(server, tokenA, { fromAccountId: "acc-a-vnd", toAccountId: "acc-b-vnd", amount: 100000 })).status, 201);
    assert.deepEqual(db.calls.reward.map((r) => r.points), [100]);
  });

  it("writes one AML outbox event inside the transfer transaction, and none when the debit fails", async () => {
    createMockDb();
    globalThis.__outboxInserts = [];
    const ok = await postTransfer(server, tokenA, { fromAccountId: "acc-a-vnd", toAccountId: "acc-b-vnd", amount: "125000" });
    assert.equal(ok.status, 201);
    assert.equal(globalThis.__outboxInserts.length, 1);
    const [topic, aggregateId, payload, key] = globalThis.__outboxInserts[0].params;
    assert.equal(topic, "aml.transaction");
    assert.equal(key, `transfer:${aggregateId}`);
    const row = JSON.parse(payload).row;
    assert.equal(row.amount, "125000");
    assert.match(row.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/);
    globalThis.__outboxInserts = [];
    const failed = await postTransfer(server, tokenA, { fromAccountId: "acc-a-vnd", toAccountId: "acc-b-vnd", amount: 999999999 });
    assert.equal(failed.status, 400);
    assert.equal(globalThis.__outboxInserts.length, 0);
  });

  it("fails with 400 and does NOT credit destination if atomic conditional debit returns count === 0", async () => {
    const db = createMockDb();
    const res = await postTransfer(server, tokenA, {
      fromAccountId: "acc-a-vnd",
      toAccountId: "acc-b-vnd",
      amount: 999999999
    });
    assert.equal(res.status, 400);
    assert.equal(db.calls.update.length, 0, "Must not credit destination when debit fails");
    assert.equal(db.calls.txCreate.length, 0);
    assert.equal(db.accounts.get("acc-b-vnd").balance.toFixed(2), "100000.00");
  });

  it("rejects non-positive, invalid, or fractional VND amounts", async () => {
    createMockDb();
    for (const badAmount of [0, -100, "0", "-50", "abc", 10.123]) {
      const res = await postTransfer(server, tokenA, {
        fromAccountId: "acc-a-vnd",
        toAccountId: "acc-b-vnd",
        amount: badAmount
      });
      assert.equal(res.status, 400, `Expected 400 for amount=${JSON.stringify(badAmount)}, got ${res.status}`);
    }
  });

  it("rejects same-account transfer by ID and by accountNumber", async () => {
    const db = createMockDb();
    const rById = await postTransfer(server, tokenA, {
      fromAccountId: "acc-a-vnd",
      toAccountId: "acc-a-vnd",
      amount: 1000
    });
    assert.equal(rById.status, 400);

    const rByNum = await postTransfer(server, tokenA, {
      fromAccountId: "acc-a-vnd",
      toAccountNumber: "100001",
      amount: 1000
    });
    assert.equal(rByNum.status, 400);
    assert.equal(db.calls.txCreate.length, 0);
  });

  it("rejects cross-currency transfers with 4xx and moves no money", async () => {
    const db = createMockDb();
    const res = await postTransfer(server, tokenA, {
      fromAccountId: "acc-a-vnd",
      toAccountId: "acc-b-usd",
      amount: 1000
    });
    assert.ok(res.status >= 400 && res.status < 500, `Expected 4xx for cross-currency, got ${res.status}`);
    assert.match(res.json?.message || "", /currency/i);
    assert.equal(db.calls.updateMany.length, 0);
    assert.equal(db.accounts.get("acc-a-vnd").balance.toFixed(2), "500000.00");
    assert.equal(db.accounts.get("acc-b-usd").balance.toFixed(2), "500.00");
  });

  it("supports Idempotency-Key: same key + same user returns original result without double debit", async () => {
    const db = createMockDb();
    const first = await postTransfer(
      server,
      tokenA,
      { fromAccountId: "acc-a-vnd", toAccountId: "acc-b-vnd", amount: 50000 },
      { "Idempotency-Key": "idem-key-001" }
    );
    assert.equal(first.status, 201);
    assert.equal(db.accounts.get("acc-a-vnd").balance.toFixed(2), "450000.00");

    const second = await postTransfer(
      server,
      tokenA,
      { fromAccountId: "acc-a-vnd", toAccountId: "acc-b-vnd", amount: 50000 },
      { "Idempotency-Key": "idem-key-001" }
    );
    assert.equal(second.status, 201);
    assert.equal(second.json.id, first.json.id);
    assert.equal(db.txs.length, 2, "one row per person, none added on replay");
    assert.equal(db.accounts.get("acc-a-vnd").balance.toFixed(2), "450000.00");

    // Same key with DIFFERENT user executes independently
    const otherUser = await postTransfer(
      server,
      tokenB,
      { fromAccountId: "acc-b-vnd", toAccountId: "acc-a-vnd", amount: 10000 },
      { "Idempotency-Key": "idem-key-001" }
    );
    assert.equal(otherUser.status, 201);
    assert.notEqual(otherUser.json.id, first.json.id);
    assert.equal(db.txs.length, 4);
  });

  it("degrades safely when idempotency_keys table is missing in DB", async () => {
    const db = createMockDb({ idempotencyTableMissing: true });
    const first = await postTransfer(
      server,
      tokenA,
      { fromAccountId: "acc-a-vnd", toAccountId: "acc-b-vnd", amount: 25000 },
      { "Idempotency-Key": "idem-missing-table-1" }
    );
    assert.equal(first.status, 201);
    assert.equal(db.accounts.get("acc-a-vnd").balance.toFixed(2), "475000.00");

    const replay = await postTransfer(
      server,
      tokenA,
      { fromAccountId: "acc-a-vnd", toAccountId: "acc-b-vnd", amount: 25000 },
      { "Idempotency-Key": "idem-missing-table-1" }
    );
    assert.equal(replay.status, 201);
    assert.equal(replay.json.id, first.json.id);
    assert.equal(db.txs.length, 2);
  });
});
