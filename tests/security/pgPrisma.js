// The parts of the Prisma client that the AI features use, on an in-process Postgres with every migration applied.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../../neoviet360-backend/prisma/migrations");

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
