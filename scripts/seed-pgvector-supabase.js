/**
 * CLI seeder for NeoViet 360's 743-chunk Vietnamese Banking Regulation & SOP corpus
 * (pre-embedded with gemini-embedding-001, 768d) into Supabase PostgreSQL `pgvector`.
 *
 * Usage:
 *   node scripts/seed-pgvector-supabase.js [--force]
 *
 * Reads DATABASE_URL or DIRECT_URL from environment, `.env.local`, or `neoviet360-backend/.env`.
 * Never logs or prints database credentials.
 */
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env.local") });
require("dotenv").config({ path: path.resolve(__dirname, "../neoviet360-backend/.env") });

const { PrismaClient } = require("@prisma/client");
const { seedPgVectorCorpus } = require("../neoviet360-backend/src/utils/pgvectorSeed");

async function main() {
  const connUrl = process.env.DATABASE_URL || process.env.DIRECT_URL;
  if (!connUrl) {
    console.error("[seed-pgvector] Missing DATABASE_URL / DIRECT_URL in environment.");
    process.exit(1);
  }
  const force = process.argv.includes("--force");
  const prisma = new PrismaClient({ datasources: { db: { url: connUrl } } });
  try {
    const res = await seedPgVectorCorpus(prisma, {
      force,
      onProgress: (done, total) => {
        if (done % 150 === 0 || done === total) {
          console.log(`[seed-pgvector] Upserted ${done}/${total} chunks...`);
        }
      }
    });
    console.log(`[seed-pgvector] DONE:`, JSON.stringify(res));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("[seed-pgvector] FAILED:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
