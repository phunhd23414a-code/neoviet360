const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const { Prisma } = require("@prisma/client");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-idempotency-suite";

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

describe("Shared Idempotency Module — 422 on body mismatch", () => {
  let server;
  const saved = {};
  const tokenA = signToken("user-a");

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

  function setupMockDb({ idempotencyTableMissing = false } = {}) {
    const accounts = new Map([
      ["acc-a", { id: "acc-a", userId: "user-a", accountNumber: "100001", balance: new Prisma.Decimal("500000.00"), currency: "VND" }],
      ["acc-b", { id: "acc-b", userId: "user-b", accountNumber: "200001", balance: new Prisma.Decimal("100000.00"), currency: "VND" }]
    ]);
    const idempStore = new Map();
    const txs = [];

    const missingTableError = () => {
      const err = new Error("The table `public.idempotency_keys` does not exist in the current database.");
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
          findUnique: async ({ where }) => (accounts.get(where.id) ? { ...accounts.get(where.id) } : null),
          findFirst: async ({ where }) => {
            for (const acc of accounts.values()) {
              if (where.accountNumber && acc.accountNumber === where.accountNumber) return { ...acc };
            }
            return null;
          },
          updateMany: async (args) => {
            const acc = accounts.get(args.where.id);
            if (!acc || acc.userId !== args.where.userId) return { count: 0 };
            if (acc.balance.lt(new Prisma.Decimal(args.where.balance.gte))) return { count: 0 };
            acc.balance = acc.balance.sub(new Prisma.Decimal(args.data.balance.decrement));
            return { count: 1 };
          },
          update: async (args) => {
            const acc = accounts.get(args.where.id);
            acc.balance = acc.balance.add(new Prisma.Decimal(args.data.balance.increment));
            return { ...acc };
          }
        },
        transaction: {
          create: async ({ data }) => {
            const created = { id: `tx-${txs.length + 1}`, ...data, createdAt: new Date().toISOString() };
            txs.push(created);
            return created;
          },
          aggregate: async () => ({ _sum: { amount: new Prisma.Decimal("0") } })
        },
        reward: { create: async ({ data }) => data },
        budget: { findMany: async () => [] },
        notification: { create: async ({ data }) => data },
        idempotencyKey: idempDelegate
      };
      return fn(tx);
    };
    return { accounts, txs, idempStore };
  }

  beforeEach(() => {
    resetDbHealthCache();
    transferController._resetIdempotencyCache();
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

  it("rejects same Idempotency-Key with a different request body with HTTP 422 (DB backed)", async () => {
    const db = setupMockDb();
    const first = await postTransfer(
      server,
      tokenA,
      { fromAccountId: "acc-a", toAccountId: "acc-b", amount: 50000 },
      { "Idempotency-Key": "idem-mismatch-1" }
    );
    assert.equal(first.status, 201);

    // Same key, different amount -> MUST reject with 422
    const mismatch = await postTransfer(
      server,
      tokenA,
      { fromAccountId: "acc-a", toAccountId: "acc-b", amount: 75000 },
      { "Idempotency-Key": "idem-mismatch-1" }
    );
    assert.equal(mismatch.status, 422);
    assert.equal(db.txs.length, 2);
    assert.equal(db.accounts.get("acc-a").balance.toFixed(2), "450000.00");

    // Same key, identical body with different property order -> replays 201
    const replay = await postTransfer(
      server,
      tokenA,
      { amount: 50000, toAccountId: "acc-b", fromAccountId: "acc-a" },
      { "Idempotency-Key": "idem-mismatch-1" }
    );
    assert.equal(replay.status, 201);
    assert.equal(replay.headers["idempotency-replayed"], "true");
    assert.equal(replay.json.id, first.json.id);
  });

  it("rejects same Idempotency-Key with a different request body with HTTP 422 (in-memory fallback)", async () => {
    const db = setupMockDb({ idempotencyTableMissing: true });
    const first = await postTransfer(
      server,
      tokenA,
      { fromAccountId: "acc-a", toAccountId: "acc-b", amount: 20000 },
      { "Idempotency-Key": "idem-mismatch-mem-1" }
    );
    assert.equal(first.status, 201);

    const mismatch = await postTransfer(
      server,
      tokenA,
      { fromAccountId: "acc-a", toAccountId: "acc-b", amount: 30000 },
      { "Idempotency-Key": "idem-mismatch-mem-1" }
    );
    assert.equal(mismatch.status, 422);
    assert.equal(db.txs.length, 2);
  });
});
