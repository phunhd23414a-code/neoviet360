// The parts of the Prisma client that the AI features and the simulated payments use, on an in-process Postgres with every migration applied.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../../neoviet360-backend/prisma/migrations");
const SCHEDULE = `id, user_id AS "userId", type, frequency, recipient, amount, next_run_at AT TIME ZONE 'UTC' AS "nextRunAt", day_of_month AS "dayOfMonth", is_active AS "isActive"`;

async function migratedDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated;");
  for (const name of fs.readdirSync(ROOT).filter((n) => /^\d+_/.test(n)).sort()) {
    await db.exec(fs.readFileSync(path.join(ROOT, name, "migration.sql"), "utf8"));
  }
  return db;
}

function client(q) {
  const tagged = (strings, ...values) =>
    q.query(strings.reduce((sql, part, i) => `${sql}$${i}${part}`), values).then((r) => r.rows);
  const count = (sql, values) => q.query(sql, values).then((r) => ({ count: r.affectedRows }));
  return {
    $queryRaw: tagged,
    $executeRaw: tagged,
    $queryRawUnsafe: (sql, ...values) => q.query(sql, values).then((r) => r.rows),
    $executeRawUnsafe: (sql) => q.query(sql),
    $transaction: (fn) => q.transaction((tx) => fn(client(tx))),
    card: {
      findMany: ({ where }) =>
        q.query(`SELECT id, type::text, card_number AS "cardNumber", last4, is_frozen AS "isFrozen" FROM cards WHERE user_id = $1`, [where.userId]).then((r) => r.rows),
      updateMany: ({ where, data }) =>
        count("UPDATE cards SET is_frozen = $1 WHERE id = $2 AND user_id = $3", [data.isFrozen, where.id, where.userId])
    },
    budget: {
      findMany: ({ where }) =>
        q.query(`SELECT id, category, limit_amount AS "limitAmount" FROM budgets WHERE user_id = $1 ORDER BY end_date DESC`, [where.userId]).then((r) => r.rows),
      updateMany: ({ where, data }) =>
        count("UPDATE budgets SET limit_amount = $1 WHERE id = $2 AND user_id = $3 AND limit_amount > $4", [data.limitAmount, where.id, where.userId, where.limitAmount.gt])
    },
    idempotencyKey: {
      findUnique: ({ where: { userId_key: k } }) =>
        q.query(`SELECT request_hash AS "requestHash", status_code AS "statusCode", response_body AS "responseBody" FROM idempotency_keys WHERE user_id = $1 AND key = $2`, [k.userId, k.key]).then((r) => r.rows[0] || null),
      create: ({ data: d }) =>
        q.query("INSERT INTO idempotency_keys(id, key, user_id, method, path, request_hash, status_code, response_body) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
          [crypto.randomUUID(), d.key, d.userId, d.method, d.path, d.requestHash, d.statusCode, JSON.stringify(d.responseBody)])
    },
    scheduledPayment: {
      findUnique: ({ where }) => q.query(`SELECT ${SCHEDULE} FROM scheduled_payments WHERE id = $1`, [where.id]).then((r) => r.rows[0] || null),
      update: ({ where, data }) =>
        q.query(`UPDATE scheduled_payments SET is_active = COALESCE($2, is_active), next_run_at = COALESCE($3::timestamp, next_run_at), amount = COALESCE($4, amount) WHERE id = $1 RETURNING ${SCHEDULE}`,
          [where.id, data.isActive ?? null, data.nextRunAt?.toISOString() ?? null, data.amount ?? null]).then((r) => r.rows[0])
    }
  };
}

/** Points the shared prisma singleton at `db`; returns a function that restores it. */
function usePg(prisma, db) {
  const fake = client(db);
  const saved = Object.fromEntries(Object.keys(fake).map((k) => [k, prisma[k]]));
  for (const [key, value] of Object.entries(fake)) {
    Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
  }
  return () => {
    for (const [key, value] of Object.entries(saved)) Object.defineProperty(prisma, key, { value, configurable: true, writable: true });
  };
}

module.exports = { migratedDb, usePg };
