const crypto = require("crypto");

function cloneVal(v) {
  if (v === null || v === undefined) return v;
  if (typeof v === "bigint") return v;
  if (v instanceof Date) return new Date(v.getTime());
  if (Array.isArray(v)) return v.map(cloneVal);
  if (typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = cloneVal(val);
    return out;
  }
  return v;
}

function makeUniqueError(target) {
  const err = new Error(`Unique constraint failed on ${target}`);
  err.code = "P2002";
  err.meta = { target };
  return err;
}

function makeForeignKeyError(field) {
  const err = new Error(
    `Invalid \`prisma.merchant.create()\` invocation:\n\nForeign key constraint failed on the field: \`${field}\``
  );
  err.code = "P2003";
  err.meta = { field_name: field };
  return err;
}

function makeMissingTableError(table) {
  const err = new Error(`The table \`public.${table}\` does not exist in the current database.`);
  err.code = "P2021";
  return err;
}

function matchWhere(row, where, store) {
  if (!where) return true;
  for (const [k, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (k === "OR" && Array.isArray(cond)) {
      if (!cond.some((sub) => matchWhere(row, sub, store))) return false;
      continue;
    }
    if (k === "AND") {
      const list = Array.isArray(cond) ? cond : [cond];
      if (!list.every((sub) => matchWhere(row, sub, store))) return false;
      continue;
    }
    if (k === "NOT") {
      const list = Array.isArray(cond) ? cond : [cond];
      if (list.some((sub) => matchWhere(row, sub, store))) return false;
      continue;
    }
    if (k === "account" && cond && typeof cond === "object") {
      const acc = store.ledgerAccounts.get(row.accountId);
      if (!acc || !matchWhere(acc, cond, store)) return false;
      continue;
    }
    if (k === "entry" && cond && typeof cond === "object") {
      const ent = store.ledgerEntries.get(row.entryId);
      if (!ent || !matchWhere(ent, cond, store)) return false;
      continue;
    }
    const val = row[k];
    if (cond === null) {
      if (val !== null && val !== undefined) return false;
      continue;
    }
    if (typeof cond === "object" && !(cond instanceof Date)) {
      if ("in" in cond && !cond.in.includes(val)) return false;
      if ("gte" in cond && !(new Date(val) >= new Date(cond.gte))) return false;
      if ("lt" in cond && !(new Date(val) < new Date(cond.lt))) return false;
      if ("lte" in cond && !(new Date(val) <= new Date(cond.lte))) return false;
      if ("gt" in cond && !(new Date(val) > new Date(cond.gt))) return false;
      continue;
    }
    if (val !== cond) return false;
  }
  return true;
}

function sortRows(rows, orderBy) {
  if (!orderBy) return rows;
  const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      const [field, dir] = Object.entries(spec)[0];
      const av = a[field] instanceof Date ? a[field].getTime() : a[field];
      const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
      if (av === bv) continue;
      const cmp = av < bv ? -1 : 1;
      return dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
}

function toSnakePaymentIntent(row) {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    amount_vnd: BigInt(row.amountVnd),
    received_amount_vnd: BigInt(row.receivedAmountVnd || 0n),
    currency: row.currency,
    reference_code: row.referenceCode,
    status: row.status,
    description: row.description ?? null,
    qr_payload: row.qrPayload,
    expires_at: row.expiresAt instanceof Date ? new Date(row.expiresAt.getTime()) : row.expiresAt,
    paid_at: row.paidAt instanceof Date ? new Date(row.paidAt.getTime()) : row.paidAt ?? null,
    cancelled_at: row.cancelledAt instanceof Date ? new Date(row.cancelledAt.getTime()) : row.cancelledAt ?? null,
    metadata: cloneVal(row.metadata ?? null),
    created_at: row.createdAt instanceof Date ? new Date(row.createdAt.getTime()) : row.createdAt,
    updated_at: row.updatedAt instanceof Date ? new Date(row.updatedAt.getTime()) : row.updatedAt
  };
}

function toSnakeBankEvent(row) {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    provider: row.provider,
    provider_event_id: row.providerEventId,
    transfer_type: row.transferType,
    amount_vnd: BigInt(row.amountVnd),
    content: row.content,
    gateway: row.gateway ?? null,
    account_number: row.accountNumber ?? null,
    reference_code: row.referenceCode ?? null,
    raw_payload: cloneVal(row.rawPayload),
    received_at: row.receivedAt instanceof Date ? new Date(row.receivedAt.getTime()) : row.receivedAt,
    matched_intent_id: row.matchedIntentId ?? null,
    match_status: row.matchStatus,
    matched_at: row.matchedAt instanceof Date ? new Date(row.matchedAt.getTime()) : row.matchedAt ?? null,
    matched_by_user_id: row.matchedByUserId ?? null,
    match_note: row.matchNote ?? null,
    created_at: row.createdAt instanceof Date ? new Date(row.createdAt.getTime()) : row.createdAt
  };
}

const TABLE_NAMES = [
  "merchants",
  "apiKeys",
  "paymentIntents",
  "bankEvents",
  "ledgerAccounts",
  "ledgerEntries",
  "ledgerLines",
  "idempotencyKeys",
  "users",
  "outboxEvents"
];

/**
 * In-memory fake Prisma supporting concurrent READ COMMITTED transactions (NOT serialized!),
 * explicit row-level locks (`SELECT ... FOR UPDATE` via `tx.$queryRaw` and `updateMany`),
 * double-entry ledger immutability, deferred zero-sum transaction verification, and atomic rollback.
 */
function createFakePaymentsPrisma({ tablesMissing = false, onBeforeOp = null, enforceUserFk = false } = {}) {
  let seq = 1;
  const nextId = (prefix) => `${prefix}_${String(seq++).padStart(6, "0")}_${crypto.randomBytes(2).toString("hex")}`;

  const createEmptyState = () => {
    const st = {};
    for (const t of TABLE_NAMES) st[t] = new Map();
    return st;
  };

  let state = createEmptyState();
  // Row-level lock table: lockKey ("table:rowId") -> { owner: txId, waiters: [{ txId, heldSet, resolve }] }
  const rowLocks = new Map();
  let opHook = typeof onBeforeOp === "function" ? onBeforeOp : null;

  async function yieldAndHook(info) {
    await Promise.resolve();
    if (opHook) {
      await opHook(info);
    }
  }

  async function acquireLock(lockKey, txId, heldSet) {
    const existing = rowLocks.get(lockKey);
    if (!existing) {
      rowLocks.set(lockKey, { owner: txId, waiters: [] });
      heldSet.add(lockKey);
      return;
    }
    if (existing.owner === txId) {
      return;
    }
    await new Promise((resolve) => {
      existing.waiters.push({ txId, heldSet, resolve });
    });
  }

  function releaseLocks(txId, heldSet) {
    for (const lockKey of heldSet) {
      const entry = rowLocks.get(lockKey);
      if (!entry || entry.owner !== txId) continue;
      const next = entry.waiters.shift();
      if (next) {
        entry.owner = next.txId;
        next.heldSet.add(lockKey);
        next.resolve();
      } else {
        rowLocks.delete(lockKey);
      }
    }
    heldSet.clear();
  }

  function createTxContext() {
    const pending = {};
    for (const t of TABLE_NAMES) pending[t] = new Map();
    return {
      txId: nextId("tx"),
      pending,
      heldLocks: new Set(),
      touchedEntryIds: new Set()
    };
  }

  function getOverlayStore(txCtx) {
    if (!txCtx) return state;
    const view = {};
    for (const t of TABLE_NAMES) {
      const merged = new Map(state[t]);
      for (const [k, v] of txCtx.pending[t].entries()) {
        merged.set(k, v);
      }
      view[t] = merged;
    }
    return view;
  }

  function getRow(table, key, txCtx) {
    if (txCtx && txCtx.pending[table].has(key)) {
      return txCtx.pending[table].get(key);
    }
    return state[table].get(key) || null;
  }

  function getAllRows(table, txCtx) {
    if (!txCtx || txCtx.pending[table].size === 0) {
      return [...state[table].values()];
    }
    const merged = new Map(state[table]);
    for (const [k, v] of txCtx.pending[table].entries()) {
      merged.set(k, v);
    }
    return [...merged.values()];
  }

  function writeRow(table, key, row, txCtx) {
    const cloned = cloneVal(row);
    if (txCtx) {
      txCtx.pending[table].set(key, cloned);
    } else {
      state[table].set(key, cloned);
    }
  }

  function makeDelegates(txCtx = null) {
    const guardTable = (tableName) => {
      if (tablesMissing) throw makeMissingTableError(tableName);
    };

    const withAutoLock = async (lockKeys, fn) => {
      const txId = txCtx ? txCtx.txId : nextId("stmt");
      const heldSet = txCtx ? txCtx.heldLocks : new Set();
      try {
        for (const k of lockKeys) {
          await acquireLock(k, txId, heldSet);
        }
        return await fn();
      } finally {
        if (!txCtx) {
          releaseLocks(txId, heldSet);
        }
      }
    };

    const $queryRaw = async (strings, ...values) => {
      const sql = Array.isArray(strings) ? strings.join("?").replace(/\s+/g, " ").trim() : String(strings);
      await yieldAndHook({ model: "$queryRaw", op: "$queryRaw", sql, values, inTx: Boolean(txCtx) });

      if (/^SELECT\s+1\b/i.test(sql)) {
        return [{ "?column?": 1 }];
      }

      if (/FROM\s+"?payment_intents"?\b/i.test(sql) && /\bFOR\s+UPDATE\b/i.test(sql)) {
        guardTable("payment_intents");
        let matcher = null;
        if (/WHERE\s+"?merchant_id"?\s*=\s*\?\s+AND\s+"?reference_code"?\s*=\s*\?/i.test(sql)) {
          const [merchantId, referenceCode] = values;
          matcher = (r) => r.merchantId === merchantId && r.referenceCode === referenceCode;
        } else if (/WHERE\s+"?reference_code"?\s*=\s*\?\s+AND\s+"?merchant_id"?\s*=\s*\?/i.test(sql)) {
          const [referenceCode, merchantId] = values;
          matcher = (r) => r.merchantId === merchantId && r.referenceCode === referenceCode;
        } else if (/WHERE\s+"?id"?\s*=\s*\?\s+AND\s+"?merchant_id"?\s*=\s*\?/i.test(sql)) {
          const [id, merchantId] = values;
          matcher = (r) => r.id === id && r.merchantId === merchantId;
        } else if (/WHERE\s+"?merchant_id"?\s*=\s*\?\s+AND\s+"?id"?\s*=\s*\?/i.test(sql)) {
          const [merchantId, id] = values;
          matcher = (r) => r.id === id && r.merchantId === merchantId;
        } else {
          throw new Error(`Unsupported payment_intents FOR UPDATE SQL in fakePrisma: ${sql}`);
        }

        const candidates = getAllRows("paymentIntents", txCtx)
          .filter(matcher)
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

        const lockKeys = candidates.map((r) => `payment_intents:${r.id}`);
        return await withAutoLock(lockKeys, async () => {
          const lockedRows = [];
          for (const c of candidates) {
            const fresh = getRow("paymentIntents", c.id, txCtx);
            if (fresh && matcher(fresh)) {
              lockedRows.push(toSnakePaymentIntent(fresh));
            }
          }
          return lockedRows;
        });
      }

      if (/FROM\s+"?bank_events"?\b/i.test(sql) && /\bFOR\s+UPDATE\b/i.test(sql)) {
        guardTable("bank_events");
        let matcher = null;
        if (/WHERE\s+"?id"?\s*=\s*\?\s+AND\s+"?merchant_id"?\s*=\s*\?/i.test(sql)) {
          const [id, merchantId] = values;
          matcher = (r) => r.id === id && r.merchantId === merchantId;
        } else if (/WHERE\s+"?merchant_id"?\s*=\s*\?\s+AND\s+"?id"?\s*=\s*\?/i.test(sql)) {
          const [merchantId, id] = values;
          matcher = (r) => r.id === id && r.merchantId === merchantId;
        } else {
          throw new Error(`Unsupported bank_events FOR UPDATE SQL in fakePrisma: ${sql}`);
        }

        const candidates = getAllRows("bankEvents", txCtx)
          .filter(matcher)
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

        const lockKeys = candidates.map((r) => `bank_events:${r.id}`);
        return await withAutoLock(lockKeys, async () => {
          const lockedRows = [];
          for (const c of candidates) {
            const fresh = getRow("bankEvents", c.id, txCtx);
            if (fresh && matcher(fresh)) {
              lockedRows.push(toSnakeBankEvent(fresh));
            }
          }
          return lockedRows;
        });
      }

      throw new Error(`Unsupported $queryRaw SQL in fakePrisma: ${sql}`);
    };

    const user = {
      findUnique: async ({ where, select } = {}) => {
        await yieldAndHook({ model: "user", op: "findUnique", where, inTx: Boolean(txCtx) });
        let found = null;
        if (where.id) found = getRow("users", where.id, txCtx);
        else if (where.email) {
          for (const u of getAllRows("users", txCtx)) {
            if (u.email === where.email) {
              found = u;
              break;
            }
          }
        }
        if (!found) return null;
        if (select) {
          const picked = {};
          for (const [k, v] of Object.entries(select)) {
            if (v) picked[k] = cloneVal(found[k]);
          }
          return picked;
        }
        return cloneVal(found);
      },
      create: async ({ data, select } = {}) => {
        await yieldAndHook({ model: "user", op: "create", data, inTx: Boolean(txCtx) });
        for (const u of getAllRows("users", txCtx)) {
          if (u.email === data.email) {
            throw makeUniqueError("users_email_key");
          }
        }
        const now = new Date();
        const row = {
          id: data.id || nextId("usr"),
          passwordHash: null,
          avatar: null,
          provider: "LOCAL",
          providerId: null,
          phone: null,
          kycStatus: "PENDING",
          ...cloneVal(data),
          createdAt: data.createdAt || now,
          updatedAt: data.updatedAt || now
        };
        writeRow("users", row.id, row, txCtx);
        if (select) {
          const picked = {};
          for (const [k, v] of Object.entries(select)) {
            if (v) picked[k] = cloneVal(row[k]);
          }
          return picked;
        }
        return cloneVal(row);
      },
      upsert: async ({ where, update = {}, create, select } = {}) => {
        await yieldAndHook({ model: "user", op: "upsert", where, update, create, inTx: Boolean(txCtx) });
        let existing = null;
        if (where.id) existing = getRow("users", where.id, txCtx);
        else if (where.email) {
          for (const u of getAllRows("users", txCtx)) {
            if (u.email === where.email) {
              existing = u;
              break;
            }
          }
        }
        let result;
        if (existing) {
          result = { ...existing, ...cloneVal(update), updatedAt: new Date() };
          writeRow("users", result.id, result, txCtx);
        } else {
          const now = new Date();
          result = {
            id: create.id || nextId("usr"),
            passwordHash: null,
            avatar: null,
            provider: "LOCAL",
            providerId: null,
            phone: null,
            kycStatus: "PENDING",
            ...cloneVal(create),
            createdAt: create.createdAt || now,
            updatedAt: create.updatedAt || now
          };
          writeRow("users", result.id, result, txCtx);
        }
        if (select) {
          const picked = {};
          for (const [k, v] of Object.entries(select)) {
            if (v) picked[k] = cloneVal(result[k]);
          }
          return picked;
        }
        return cloneVal(result);
      }
    };

    const merchant = {
      findUnique: async ({ where }) => {
        guardTable("merchants");
        await yieldAndHook({ model: "merchant", op: "findUnique", where, inTx: Boolean(txCtx) });
        if (where.id) return cloneVal(getRow("merchants", where.id, txCtx));
        if (where.userId) {
          for (const row of getAllRows("merchants", txCtx)) {
            if (row.userId === where.userId) return cloneVal(row);
          }
        }
        return null;
      },
      findFirst: async ({ where } = {}) => {
        guardTable("merchants");
        await yieldAndHook({ model: "merchant", op: "findFirst", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        for (const row of view.merchants.values()) {
          if (matchWhere(row, where, view)) return cloneVal(row);
        }
        return null;
      },
      create: async ({ data }) => {
        guardTable("merchants");
        await yieldAndHook({ model: "merchant", op: "create", data, inTx: Boolean(txCtx) });
        if (enforceUserFk && !getRow("users", data.userId, txCtx)) {
          throw makeForeignKeyError("merchants_user_id_fkey");
        }
        for (const row of getAllRows("merchants", txCtx)) {
          if (row.userId === data.userId) {
            throw makeUniqueError("merchants_user_id_key");
          }
        }
        const now = new Date();
        const row = {
          id: data.id || nextId("mch"),
          ...cloneVal(data),
          createdAt: data.createdAt || now,
          updatedAt: data.updatedAt || now
        };
        writeRow("merchants", row.id, row, txCtx);
        return cloneVal(row);
      },
      update: async ({ where, data }) => {
        guardTable("merchants");
        await yieldAndHook({ model: "merchant", op: "update", where, data, inTx: Boolean(txCtx) });
        const target = where.id
          ? getRow("merchants", where.id, txCtx)
          : getAllRows("merchants", txCtx).find((r) => where.userId && r.userId === where.userId);
        if (!target) throw new Error("Merchant not found");
        return await withAutoLock([`merchants:${target.id}`], async () => {
          const existing = getRow("merchants", target.id, txCtx);
          if (!existing) throw new Error("Merchant not found");
          const updated = { ...existing, ...cloneVal(data), updatedAt: new Date() };
          writeRow("merchants", updated.id, updated, txCtx);
          return cloneVal(updated);
        });
      }
    };

    const apiKey = {
      findUnique: async ({ where, include } = {}) => {
        guardTable("api_keys");
        await yieldAndHook({ model: "apiKey", op: "findUnique", where, inTx: Boolean(txCtx) });
        let found = null;
        if (where.id) found = getRow("apiKeys", where.id, txCtx);
        else if (where.keyHash) {
          for (const row of getAllRows("apiKeys", txCtx)) {
            if (row.keyHash === where.keyHash) {
              found = row;
              break;
            }
          }
        }
        if (!found) return null;
        const out = cloneVal(found);
        if (include?.merchant) {
          out.merchant = cloneVal(getRow("merchants", found.merchantId, txCtx));
        }
        return out;
      },
      findFirst: async ({ where } = {}) => {
        guardTable("api_keys");
        await yieldAndHook({ model: "apiKey", op: "findFirst", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        for (const row of view.apiKeys.values()) {
          if (matchWhere(row, where, view)) return cloneVal(row);
        }
        return null;
      },
      findMany: async ({ where, orderBy } = {}) => {
        guardTable("api_keys");
        await yieldAndHook({ model: "apiKey", op: "findMany", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        const rows = [...view.apiKeys.values()].filter((r) => matchWhere(r, where, view));
        return sortRows(rows, orderBy).map(cloneVal);
      },
      create: async ({ data }) => {
        guardTable("api_keys");
        await yieldAndHook({ model: "apiKey", op: "create", data, inTx: Boolean(txCtx) });
        for (const row of getAllRows("apiKeys", txCtx)) {
          if (row.keyHash === data.keyHash) throw makeUniqueError("api_keys_key_hash_key");
        }
        const row = {
          id: data.id || nextId("key"),
          lastUsedAt: null,
          revokedAt: null,
          ...cloneVal(data),
          createdAt: data.createdAt || new Date()
        };
        writeRow("apiKeys", row.id, row, txCtx);
        return cloneVal(row);
      },
      update: async ({ where, data }) => {
        guardTable("api_keys");
        await yieldAndHook({ model: "apiKey", op: "update", where, data, inTx: Boolean(txCtx) });
        return await withAutoLock([`api_keys:${where.id}`], async () => {
          const existing = getRow("apiKeys", where.id, txCtx);
          if (!existing) throw new Error("ApiKey not found");
          const updated = { ...existing, ...cloneVal(data) };
          writeRow("apiKeys", updated.id, updated, txCtx);
          return cloneVal(updated);
        });
      }
    };

    const paymentIntent = {
      findUnique: async ({ where }) => {
        guardTable("payment_intents");
        await yieldAndHook({ model: "paymentIntent", op: "findUnique", where, inTx: Boolean(txCtx) });
        if (where.id) return cloneVal(getRow("paymentIntents", where.id, txCtx));
        if (where.referenceCode) {
          for (const row of getAllRows("paymentIntents", txCtx)) {
            if (row.referenceCode === where.referenceCode) return cloneVal(row);
          }
        }
        return null;
      },
      findFirst: async ({ where } = {}) => {
        guardTable("payment_intents");
        await yieldAndHook({ model: "paymentIntent", op: "findFirst", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        for (const row of view.paymentIntents.values()) {
          if (matchWhere(row, where, view)) return cloneVal(row);
        }
        return null;
      },
      findMany: async ({ where, orderBy, take, cursor, skip } = {}) => {
        guardTable("payment_intents");
        await yieldAndHook({ model: "paymentIntent", op: "findMany", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        let rows = [...view.paymentIntents.values()].filter((r) => matchWhere(r, where, view));
        rows = sortRows(rows, orderBy);
        if (cursor?.id) {
          const idx = rows.findIndex((r) => r.id === cursor.id);
          if (idx === -1) return [];
          rows = rows.slice(idx + (skip || 0));
        }
        if (take !== undefined) rows = rows.slice(0, take);
        return rows.map(cloneVal);
      },
      create: async ({ data }) => {
        guardTable("payment_intents");
        await yieldAndHook({ model: "paymentIntent", op: "create", data, inTx: Boolean(txCtx) });
        for (const row of getAllRows("paymentIntents", txCtx)) {
          if (row.referenceCode === data.referenceCode) {
            throw makeUniqueError("payment_intents_reference_code_key");
          }
        }
        const now = new Date();
        const row = {
          id: data.id || nextId("pi"),
          receivedAmountVnd: 0n,
          currency: "VND",
          status: "CREATED",
          paidAt: null,
          cancelledAt: null,
          metadata: null,
          ...cloneVal(data),
          createdAt: data.createdAt || now,
          updatedAt: data.updatedAt || now
        };
        writeRow("paymentIntents", row.id, row, txCtx);
        return cloneVal(row);
      },
      update: async ({ where, data }) => {
        guardTable("payment_intents");
        await yieldAndHook({ model: "paymentIntent", op: "update", where, data, inTx: Boolean(txCtx) });
        return await withAutoLock([`payment_intents:${where.id}`], async () => {
          const existing = getRow("paymentIntents", where.id, txCtx);
          if (!existing) throw new Error("PaymentIntent not found");
          const updated = { ...existing, ...cloneVal(data), updatedAt: new Date() };
          writeRow("paymentIntents", updated.id, updated, txCtx);
          return cloneVal(updated);
        });
      },
      updateMany: async ({ where, data }) => {
        guardTable("payment_intents");
        await yieldAndHook({ model: "paymentIntent", op: "updateMany", where, data, inTx: Boolean(txCtx) });
        const viewBefore = getOverlayStore(txCtx);
        const candidateIds =
          where && typeof where.id === "string"
            ? viewBefore.paymentIntents.has(where.id)
              ? [where.id]
              : []
            : [...viewBefore.paymentIntents.values()]
                .filter((r) => matchWhere(r, where, viewBefore))
                .map((r) => r.id)
                .sort();

        const lockKeys = candidateIds.map((id) => `payment_intents:${id}`);
        return await withAutoLock(lockKeys, async () => {
          let count = 0;
          const freshView = getOverlayStore(txCtx);
          for (const id of candidateIds) {
            const latest = freshView.paymentIntents.get(id);
            if (!latest || !matchWhere(latest, where, freshView)) continue;
            const updated = { ...latest, ...cloneVal(data), updatedAt: new Date() };
            writeRow("paymentIntents", id, updated, txCtx);
            count++;
          }
          return { count };
        });
      }
    };

    const bankEvent = {
      findUnique: async ({ where }) => {
        guardTable("bank_events");
        await yieldAndHook({ model: "bankEvent", op: "findUnique", where, inTx: Boolean(txCtx) });
        if (where.id) return cloneVal(getRow("bankEvents", where.id, txCtx));
        if (where.merchantId_provider_providerEventId) {
          const { merchantId, provider, providerEventId } = where.merchantId_provider_providerEventId;
          for (const row of getAllRows("bankEvents", txCtx)) {
            if (
              row.merchantId === merchantId &&
              row.provider === provider &&
              row.providerEventId === providerEventId
            ) {
              return cloneVal(row);
            }
          }
        }
        return null;
      },
      findFirst: async ({ where } = {}) => {
        guardTable("bank_events");
        await yieldAndHook({ model: "bankEvent", op: "findFirst", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        for (const row of view.bankEvents.values()) {
          if (matchWhere(row, where, view)) return cloneVal(row);
        }
        return null;
      },
      findMany: async ({ where, orderBy } = {}) => {
        guardTable("bank_events");
        await yieldAndHook({ model: "bankEvent", op: "findMany", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        const rows = [...view.bankEvents.values()].filter((r) => matchWhere(r, where, view));
        return sortRows(rows, orderBy).map(cloneVal);
      },
      create: async ({ data }) => {
        guardTable("bank_events");
        await yieldAndHook({ model: "bankEvent", op: "create", data, inTx: Boolean(txCtx) });
        for (const row of getAllRows("bankEvents", txCtx)) {
          if (
            row.merchantId === data.merchantId &&
            row.provider === data.provider &&
            row.providerEventId === data.providerEventId
          ) {
            throw makeUniqueError("bank_events_merchant_id_provider_provider_event_id_key");
          }
        }
        const row = {
          id: data.id || nextId("be"),
          matchedIntentId: null,
          matchedAt: null,
          matchedByUserId: null,
          matchNote: null,
          ...cloneVal(data),
          createdAt: data.createdAt || new Date()
        };
        writeRow("bankEvents", row.id, row, txCtx);
        return cloneVal(row);
      },
      update: async ({ where, data }) => {
        guardTable("bank_events");
        await yieldAndHook({ model: "bankEvent", op: "update", where, data, inTx: Boolean(txCtx) });
        return await withAutoLock([`bank_events:${where.id}`], async () => {
          const existing = getRow("bankEvents", where.id, txCtx);
          if (!existing) throw new Error("BankEvent not found");
          const updated = { ...existing, ...cloneVal(data) };
          writeRow("bankEvents", updated.id, updated, txCtx);
          return cloneVal(updated);
        });
      },
      updateMany: async ({ where, data }) => {
        guardTable("bank_events");
        await yieldAndHook({ model: "bankEvent", op: "updateMany", where, data, inTx: Boolean(txCtx) });
        const viewBefore = getOverlayStore(txCtx);
        const candidateIds =
          where && typeof where.id === "string"
            ? viewBefore.bankEvents.has(where.id)
              ? [where.id]
              : []
            : [...viewBefore.bankEvents.values()]
                .filter((r) => matchWhere(r, where, viewBefore))
                .map((r) => r.id)
                .sort();

        const lockKeys = candidateIds.map((id) => `bank_events:${id}`);
        return await withAutoLock(lockKeys, async () => {
          let count = 0;
          const freshView = getOverlayStore(txCtx);
          for (const id of candidateIds) {
            const latest = freshView.bankEvents.get(id);
            if (!latest || !matchWhere(latest, where, freshView)) continue;
            const updated = { ...latest, ...cloneVal(data) };
            writeRow("bankEvents", id, updated, txCtx);
            count++;
          }
          return { count };
        });
      }
    };

    const ledgerAccount = {
      findMany: async ({ where } = {}) => {
        guardTable("ledger_accounts");
        await yieldAndHook({ model: "ledgerAccount", op: "findMany", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        return [...view.ledgerAccounts.values()]
          .filter((r) => matchWhere(r, where, view))
          .map(cloneVal);
      },
      create: async ({ data }) => {
        guardTable("ledger_accounts");
        await yieldAndHook({ model: "ledgerAccount", op: "create", data, inTx: Boolean(txCtx) });
        for (const row of getAllRows("ledgerAccounts", txCtx)) {
          if (row.merchantId === data.merchantId && row.code === data.code) {
            throw makeUniqueError("ledger_accounts_merchant_id_code_key");
          }
        }
        const row = {
          id: data.id || nextId("lacc"),
          currency: "VND",
          ...cloneVal(data),
          createdAt: data.createdAt || new Date()
        };
        writeRow("ledgerAccounts", row.id, row, txCtx);
        return cloneVal(row);
      },
      createMany: async ({ data = [], skipDuplicates = false } = {}) => {
        guardTable("ledger_accounts");
        await yieldAndHook({ model: "ledgerAccount", op: "createMany", data, inTx: Boolean(txCtx) });
        const items = Array.isArray(data) ? data : [data];
        let count = 0;
        for (const item of items) {
          const dup = getAllRows("ledgerAccounts", txCtx).some(
            (row) => row.merchantId === item.merchantId && row.code === item.code
          );
          if (dup) {
            if (skipDuplicates) continue;
            throw makeUniqueError("ledger_accounts_merchant_id_code_key");
          }
          const row = {
            id: item.id || nextId("lacc"),
            currency: "VND",
            ...cloneVal(item),
            createdAt: item.createdAt || new Date()
          };
          writeRow("ledgerAccounts", row.id, row, txCtx);
          count++;
        }
        return { count };
      }
    };

    const ledgerEntry = {
      findMany: async ({ where, orderBy } = {}) => {
        guardTable("ledger_entries");
        await yieldAndHook({ model: "ledgerEntry", op: "findMany", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        const rows = [...view.ledgerEntries.values()].filter((r) => matchWhere(r, where, view));
        return sortRows(rows, orderBy).map(cloneVal);
      },
      create: async ({ data }) => {
        guardTable("ledger_entries");
        await yieldAndHook({ model: "ledgerEntry", op: "create", data, inTx: Boolean(txCtx) });
        const row = {
          id: data.id || nextId("lent"),
          ...cloneVal(data),
          createdAt: data.createdAt || new Date()
        };
        writeRow("ledgerEntries", row.id, row, txCtx);
        if (txCtx) txCtx.touchedEntryIds.add(row.id);
        return cloneVal(row);
      },
      update: async () => {
        throw new Error("Ledger table ledger_entries is append-only; UPDATE operations are forbidden");
      },
      delete: async () => {
        throw new Error("Ledger table ledger_entries is append-only; DELETE operations are forbidden");
      }
    };

    const ledgerLine = {
      findMany: async ({ where, orderBy } = {}) => {
        guardTable("ledger_lines");
        await yieldAndHook({ model: "ledgerLine", op: "findMany", where, inTx: Boolean(txCtx) });
        const view = getOverlayStore(txCtx);
        const rows = [...view.ledgerLines.values()].filter((r) => matchWhere(r, where, view));
        return sortRows(rows, orderBy).map(cloneVal);
      },
      create: async ({ data }) => {
        guardTable("ledger_lines");
        await yieldAndHook({ model: "ledgerLine", op: "create", data, inTx: Boolean(txCtx) });
        const amt = typeof data.amountVnd === "bigint" ? data.amountVnd : BigInt(data.amountVnd);
        if (amt === 0n) {
          throw new Error("CHECK constraint violated: ledger_lines.amount_vnd <> 0");
        }
        const row = {
          id: data.id || nextId("llin"),
          ...cloneVal(data),
          amountVnd: amt,
          createdAt: data.createdAt || new Date()
        };
        writeRow("ledgerLines", row.id, row, txCtx);
        if (txCtx) txCtx.touchedEntryIds.add(row.entryId);
        return cloneVal(row);
      },
      createMany: async ({ data = [] } = {}) => {
        guardTable("ledger_lines");
        await yieldAndHook({ model: "ledgerLine", op: "createMany", data, inTx: Boolean(txCtx) });
        const items = Array.isArray(data) ? data : [data];
        let count = 0;
        for (const item of items) {
          const amt = typeof item.amountVnd === "bigint" ? item.amountVnd : BigInt(item.amountVnd);
          if (amt === 0n) {
            throw new Error("CHECK constraint violated: ledger_lines.amount_vnd <> 0");
          }
          const row = {
            id: item.id || nextId("llin"),
            ...cloneVal(item),
            amountVnd: amt,
            createdAt: item.createdAt || new Date()
          };
          writeRow("ledgerLines", row.id, row, txCtx);
          if (txCtx) txCtx.touchedEntryIds.add(row.entryId);
          count++;
        }
        return { count };
      },
      update: async () => {
        throw new Error("Ledger table ledger_lines is append-only; UPDATE operations are forbidden");
      },
      delete: async () => {
        throw new Error("Ledger table ledger_lines is append-only; DELETE operations are forbidden");
      }
    };

    const idempotencyKey = {
      findUnique: async ({ where }) => {
        guardTable("idempotency_keys");
        await yieldAndHook({ model: "idempotencyKey", op: "findUnique", where, inTx: Boolean(txCtx) });
        const k = `${where.userId_key.userId}:${where.userId_key.key}`;
        return cloneVal(getRow("idempotencyKeys", k, txCtx));
      },
      create: async ({ data }) => {
        guardTable("idempotency_keys");
        await yieldAndHook({ model: "idempotencyKey", op: "create", data, inTx: Boolean(txCtx) });
        if (enforceUserFk && !getRow("users", data.userId, txCtx)) {
          throw makeForeignKeyError("idempotency_keys_user_id_fkey");
        }
        const k = `${data.userId}:${data.key}`;
        if (getRow("idempotencyKeys", k, txCtx)) throw makeUniqueError("idempotency_keys_user_id_key_key");
        const row = {
          id: data.id || nextId("idem"),
          ...cloneVal(data),
          createdAt: data.createdAt || new Date()
        };
        writeRow("idempotencyKeys", k, row, txCtx);
        return cloneVal(row);
      }
    };

    // Raw SQL issued by the transactional outbox (enqueue) and the merchant-webhook check.
    const $queryRawUnsafe = async (sql, ...values) => {
      const text = String(sql).replace(/\s+/g, " ").trim();
      await yieldAndHook({ model: "$queryRawUnsafe", op: "$queryRawUnsafe", sql: text, values, inTx: Boolean(txCtx) });
      if (/^SELECT outbound_webhook_url FROM merchants WHERE id = \$1/i.test(text)) {
        const row = getRow("merchants", values[0], txCtx);
        return row && row.outboundWebhookUrl ? [{ outbound_webhook_url: row.outboundWebhookUrl }] : [];
      }
      if (/^INSERT INTO outbox_events/i.test(text)) {
        const [topic, aggregateId, payload, idempotencyKey] = values;
        const key = `${topic}|${idempotencyKey}`;
        if (getRow("outboxEvents", key, txCtx)) return [];
        writeRow("outboxEvents", key, { topic, aggregateId, payload: JSON.parse(payload), idempotencyKey }, txCtx);
        return [{ id: key }];
      }
      throw new Error(`Unsupported $queryRawUnsafe SQL in fakePrisma: ${text}`);
    };

    return {
      $queryRaw,
      $queryRawUnsafe,
      user,
      merchant,
      apiKey,
      paymentIntent,
      bankEvent,
      ledgerAccount,
      ledgerEntry,
      ledgerLine,
      idempotencyKey
    };
  }

  // Deferred zero-sum constraint trigger simulation at COMMIT
  function verifyDeferredLedgerConstraints(view, touchedEntryIds) {
    for (const entryId of touchedEntryIds) {
      const lines = [...view.ledgerLines.values()].filter((l) => l.entryId === entryId);
      if (lines.length < 2) {
        throw new Error(`Deferred constraint violated: ledger entry ${entryId} has ${lines.length} lines (< 2)`);
      }
      const sum = lines.reduce((acc, l) => acc + BigInt(l.amountVnd), 0n);
      if (sum !== 0n) {
        throw new Error(`Deferred constraint violated: ledger entry ${entryId} sum=${sum} (must be 0)`);
      }
    }
  }

  // Unique constraint verification at COMMIT against committed state
  function verifyCommitUniqueConstraints(txCtx) {
    for (const [id, row] of txCtx.pending.merchants.entries()) {
      for (const [cid, crow] of state.merchants.entries()) {
        if (cid !== id && crow.userId === row.userId) {
          throw makeUniqueError("merchants_user_id_key");
        }
      }
    }
    for (const [id, row] of txCtx.pending.apiKeys.entries()) {
      for (const [cid, crow] of state.apiKeys.entries()) {
        if (cid !== id && crow.keyHash === row.keyHash) {
          throw makeUniqueError("api_keys_key_hash_key");
        }
      }
    }
    for (const [id, row] of txCtx.pending.paymentIntents.entries()) {
      for (const [cid, crow] of state.paymentIntents.entries()) {
        if (cid !== id && crow.referenceCode === row.referenceCode) {
          throw makeUniqueError("payment_intents_reference_code_key");
        }
      }
    }
    for (const [id, row] of txCtx.pending.bankEvents.entries()) {
      for (const [cid, crow] of state.bankEvents.entries()) {
        if (
          cid !== id &&
          crow.merchantId === row.merchantId &&
          crow.provider === row.provider &&
          crow.providerEventId === row.providerEventId
        ) {
          throw makeUniqueError("bank_events_merchant_id_provider_provider_event_id_key");
        }
      }
    }
    for (const [id, row] of txCtx.pending.ledgerAccounts.entries()) {
      for (const [cid, crow] of state.ledgerAccounts.entries()) {
        if (cid !== id && crow.merchantId === row.merchantId && crow.code === row.code) {
          throw makeUniqueError("ledger_accounts_merchant_id_code_key");
        }
      }
    }
    for (const [k] of txCtx.pending.idempotencyKeys.entries()) {
      if (state.idempotencyKeys.has(k)) {
        throw makeUniqueError("idempotency_keys_user_id_key_key");
      }
    }
  }

  // Concurrent READ COMMITTED transaction: NO global serialization queue!
  async function $transaction(fn) {
    const txCtx = createTxContext();
    const txDelegates = makeDelegates(txCtx);
    try {
      const result = await fn(txDelegates);
      const view = getOverlayStore(txCtx);
      verifyDeferredLedgerConstraints(view, txCtx.touchedEntryIds);
      verifyCommitUniqueConstraints(txCtx);
      for (const t of TABLE_NAMES) {
        for (const [k, v] of txCtx.pending[t].entries()) {
          state[t].set(k, v);
        }
      }
      return result;
    } finally {
      releaseLocks(txCtx.txId, txCtx.heldLocks);
    }
  }

  function installOn(targetPrisma) {
    const saved = {
      $queryRaw: targetPrisma.$queryRaw,
      $queryRawUnsafe: targetPrisma.$queryRawUnsafe,
      $transaction: targetPrisma.$transaction,
      user: targetPrisma.user,
      merchant: targetPrisma.merchant,
      apiKey: targetPrisma.apiKey,
      paymentIntent: targetPrisma.paymentIntent,
      bankEvent: targetPrisma.bankEvent,
      ledgerAccount: targetPrisma.ledgerAccount,
      ledgerEntry: targetPrisma.ledgerEntry,
      ledgerLine: targetPrisma.ledgerLine,
      idempotencyKey: targetPrisma.idempotencyKey
    };

    const proxy = (name) =>
      new Proxy(
        {},
        {
          get(_t, prop) {
            return (...args) => makeDelegates(null)[name][prop](...args);
          }
        }
      );

    targetPrisma.$queryRaw = (...args) => makeDelegates(null).$queryRaw(...args);
    targetPrisma.$queryRawUnsafe = (...args) => makeDelegates(null).$queryRawUnsafe(...args);
    targetPrisma.$transaction = $transaction;
    for (const name of [
      "user",
      "merchant",
      "apiKey",
      "paymentIntent",
      "bankEvent",
      "ledgerAccount",
      "ledgerEntry",
      "ledgerLine",
      "idempotencyKey"
    ]) {
      targetPrisma[name] = proxy(name);
    }

    return () => {
      Object.assign(targetPrisma, saved);
    };
  }

  return {
    getState: () => state,
    setOnBeforeOp(fn) {
      opHook = typeof fn === "function" ? fn : null;
    },
    seedUser(u) {
      state.users.set(u.id, cloneVal(u));
    },
    reset() {
      state = createEmptyState();
      rowLocks.clear();
      opHook = null;
    },
    $transaction,
    installOn
  };
}

module.exports = { createFakePaymentsPrisma };
