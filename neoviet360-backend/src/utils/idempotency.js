const crypto = require("crypto");
const { Prisma } = require("@prisma/client");
const { httpError } = require("./httpError");
const { getPrismaTransactionOptions } = require("./prismaTx");

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 1000;
const memoryIdempotencyStore = new Map();

function _resetIdempotencyCache() {
  memoryIdempotencyStore.clear();
}

function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Prisma.Decimal) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      if (value[k] !== undefined) {
        out[k] = canonicalize(value[k]);
      }
    }
    return out;
  }
  return value;
}

function computeRequestHash(method, path, body) {
  const payload = JSON.stringify({
    method: String(method || "POST").toUpperCase(),
    path: String(path || ""),
    body: canonicalize(body === undefined ? null : body)
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

function serializeJsonSafe(obj) {
  return JSON.parse(
    JSON.stringify(obj, (_k, value) => {
      if (value instanceof Prisma.Decimal) return value.toString();
      if (typeof value === "bigint") {
        const asNum = Number(value);
        return Number.isSafeInteger(asNum) ? asNum : value.toString();
      }
      return value;
    })
  );
}

function isIdempotencyTableMissing(err) {
  if (!err) return false;
  if (err.code === "P2021" || err.code === "P2022") return true;
  const msg = String(err.message || "");
  return /idempotency_keys.*does not exist|request_hash.*does not exist|42P01|42703|no such table/i.test(msg);
}

function makeCacheKey(scopeUserId, key) {
  return `${scopeUserId}:${key}`;
}

function getMemoryIdempotency(scopeUserId, key) {
  const cacheKey = makeCacheKey(scopeUserId, key);
  const entry = memoryIdempotencyStore.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > IDEMPOTENCY_TTL_MS) {
    memoryIdempotencyStore.delete(cacheKey);
    return null;
  }
  return entry;
}

function setMemoryIdempotency(scopeUserId, key, requestHash, statusCode, responseBody) {
  if (memoryIdempotencyStore.size >= IDEMPOTENCY_MAX_ENTRIES) {
    const oldestKey = memoryIdempotencyStore.keys().next().value;
    if (oldestKey !== undefined) memoryIdempotencyStore.delete(oldestKey);
  }
  memoryIdempotencyStore.set(makeCacheKey(scopeUserId, key), {
    requestHash: requestHash || null,
    statusCode,
    responseBody,
    createdAt: Date.now()
  });
}

function extractIdempotencyKey(req, { required = false } = {}) {
  const raw = req.headers["idempotency-key"];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    if (required) {
      throw httpError(400, "Idempotency-Key header is required");
    }
    return null;
  }
  const key = String(raw).trim();
  if (!key || key.length > 128) {
    throw httpError(400, "Idempotency-Key header must be 1 to 128 characters");
  }
  return key;
}

function assertMatchingHash(existingRequestHash, currentRequestHash) {
  if (existingRequestHash && currentRequestHash && existingRequestHash !== currentRequestHash) {
    throw httpError(422, "Idempotency-Key already used with a different request payload");
  }
}

async function lookupIdempotency({ prisma, scopeUserId, key, requestHash }) {
  if (!key) return { hit: false, useDb: false };

  let useDb = Boolean(prisma && prisma.idempotencyKey);
  if (useDb) {
    try {
      const existing = await prisma.idempotencyKey.findUnique({
        where: { userId_key: { userId: scopeUserId, key } }
      });
      if (existing) {
        assertMatchingHash(existing.requestHash, requestHash);
        return {
          hit: true,
          useDb: true,
          statusCode: existing.statusCode || 201,
          responseBody: existing.responseBody
        };
      }
      return { hit: false, useDb: true };
    } catch (err) {
      if (err && err.statusCode === 422) throw err;
      if (isIdempotencyTableMissing(err)) {
        useDb = false;
      } else {
        throw err;
      }
    }
  }

  if (process.env.NODE_ENV !== "test") {
    throw httpError(503, "Dịch vụ chống giao dịch trùng lặp chưa sẵn sàng. Vui lòng thử lại sau.");
  }
  const memExisting = getMemoryIdempotency(scopeUserId, key);
  if (memExisting) {
    assertMatchingHash(memExisting.requestHash, requestHash);
    return {
      hit: true,
      useDb: false,
      statusCode: memExisting.statusCode || 201,
      responseBody: memExisting.responseBody
    };
  }

  return { hit: false, useDb: false };
}

async function saveIdempotencyInTx({ tx, scopeUserId, key, method, path, requestHash, statusCode, responseBody, useDb }) {
  if (!key) return;
  if (!useDb || !tx || !tx.idempotencyKey) {
    if (process.env.NODE_ENV !== "test") throw httpError(503, "Dịch vụ chống giao dịch trùng lặp chưa sẵn sàng.");
    return;
  }
  try {
    await tx.idempotencyKey.create({
      data: {
        key,
        userId: scopeUserId,
        method,
        path,
        requestHash,
        statusCode,
        responseBody: serializeJsonSafe(responseBody)
      }
    });
  } catch (err) {
    if (isIdempotencyTableMissing(err)) throw httpError(503, "Dịch vụ chống giao dịch trùng lặp chưa sẵn sàng.");
    throw err;
  }
}

async function resolveIdempotencyRace({ prisma, scopeUserId, key, requestHash }) {
  if (!key || !prisma || !prisma.idempotencyKey) return null;
  const existing = await prisma.idempotencyKey.findUnique({
    where: { userId_key: { userId: scopeUserId, key } }
  });
  if (!existing) return null;
  assertMatchingHash(existing.requestHash, requestHash);
  return {
    statusCode: existing.statusCode || 201,
    responseBody: existing.responseBody
  };
}

/**
 * Runs `work(tx)` in one database transaction, at most once per Idempotency-Key; a repeat gets the first answer.
 * `lock(tx)` makes requests of one user wait for each other, so a repeat sent at the same moment also finds that answer.
 */
async function runOnce({ prisma, req, data, statusCode = 201, lock, work }) {
  const key = extractIdempotencyKey(req, { required: true });
  const path = req.originalUrl ? req.originalUrl.split("?")[0] : "";
  const requestHash = computeRequestHash(req.method, path, data);
  const lookup = { scopeUserId: req.userId, key, requestHash };
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    const before = await lookupIdempotency({ prisma: tx, ...lookup });
    if (before.hit) return { statusCode: before.statusCode, body: before.responseBody, replayed: true };
    const body = serializeJsonSafe(await work(tx));
    await saveIdempotencyInTx({ tx, ...lookup, method: req.method, path, statusCode, responseBody: body, useDb: before.useDb });
    return { statusCode, body, replayed: false };
  }, getPrismaTransactionOptions());
}

module.exports = {
  runOnce,
  extractIdempotencyKey,
  computeRequestHash,
  serializeJsonSafe,
  isIdempotencyTableMissing,
  getMemoryIdempotency,
  setMemoryIdempotency,
  assertMatchingHash,
  lookupIdempotency,
  saveIdempotencyInTx,
  resolveIdempotencyRace,
  _resetIdempotencyCache
};
