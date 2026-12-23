/** Chunk ids and citations of the regulation corpus, and the pgvector seeder's sync with the committed chunks. */
const assert = require("node:assert/strict");
const { buildChunks, chunkLegalRegulation } = require("../../scripts/build-ai-kb-index");
const { PGVECTOR_DDL_STATEMENTS, seedPgVectorCorpus } = require("../../neoviet360-backend/src/utils/pgvectorSeed");

const META = { doc_id: "tt", doc_number: "01/2024/TT", title: "Thông tư", category: "card_rules" };
const byId = (chunks) => new Map(chunks.map((c) => [c.chunk_id, c]));

function testReferencesAndAnnexes() {
  const text = [
    "Điều 1. Phạm vi điều chỉnh", "Nội dung điều một, thực hiện theo quy định tại",
    "Điều 2 Thông tư này.", "Vẫn là nội dung của điều một.",
    "Điều 2. Hiệu lực", "Phụ lục số 01 ban hành kèm theo Thông tư này;", "Có hiệu lực từ ngày ký.",
    "Phụ lục số 01", "BIỂU MẪU BÁO CÁO", "Nội dung của phụ lục thứ nhất."
  ].join("\n");
  const chunks = byId(chunkLegalRegulation(META, text));
  assert.deepEqual([...chunks.keys()], ["tt:dieu_1", "tt:dieu_2", "tt:phu_luc_1"]);
  assert.match(chunks.get("tt:dieu_1").content, /Vẫn là nội dung của điều một/);
  assert.match(chunks.get("tt:dieu_2").content, /ban hành kèm theo Thông tư này/);
  assert.doesNotMatch(chunks.get("tt:dieu_2").content, /phụ lục thứ nhất/);
  assert.equal(chunks.get("tt:phu_luc_1").citation, "01/2024/TT, Phụ lục số 01");
}

function testRealCorpus() {
  const last = { tt18_2024: 30, tt20_2022: 19, tt50_2024: 24, tt15_2024: 23, tt40_2024: 54, luat_tctd_2024: 131, nd52_2024: 38, tt17_2024: 25 };
  const chunks = buildChunks();
  for (const [doc, count] of Object.entries(last)) {
    const found = new Set(chunks.map((c) => c.chunk_id.match(new RegExp(`^${doc}:dieu_(\\d+)`))?.[1]).filter(Boolean).map(Number));
    assert.deepEqual([...found], Array.from({ length: count }, (_, i) => i + 1), `${doc} must have every article once, in order`);
  }
  assert.ok(chunks.some((c) => c.chunk_id.startsWith("nd52_2024:mau_16")));
}

/** In-process Postgres. It has no pgvector, so the vector column is text and the vector DDL is skipped. */
async function textVectorDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`CREATE SCHEMA analytics;
    CREATE TABLE analytics.ai_knowledge_chunks (chunk_id text PRIMARY KEY, doc_id text, doc_number text, title text, section text,
      citation text, category text, kind text, url text, status_note text, content text, embedding text, updated_at timestamptz)`);
  return {
    db,
    ids: async () => (await db.query("SELECT chunk_id FROM analytics.ai_knowledge_chunks ORDER BY 1")).rows.map((r) => r.chunk_id),
    $queryRawUnsafe: async (sql, ...params) => (await db.query(sql, params)).rows,
    $executeRawUnsafe: async (sql, ...params) =>
      PGVECTOR_DDL_STATEMENTS.includes(sql) ? 0 : (await db.query(sql.replaceAll("::vector", ""), params)).affectedRows
  };
}

async function testSeedSync() {
  const record = (id, content) => ({ ...META, chunk_id: id, section: id, content, url: "https://example.test", vectorLiteral: "[0]" });
  const db = await textVectorDb();
  const v1 = [record("a", "một"), record("b", "hai")];
  assert.equal((await seedPgVectorCorpus(db, { records: v1 })).already_seeded, false);
  assert.equal((await seedPgVectorCorpus(db, { records: v1 })).already_seeded, true);

  // Same number of rows, new text and one renamed chunk: must be written, and the old id must go.
  const res = await seedPgVectorCorpus(db, { records: [record("a", "một, đã sửa"), record("c", "ba")] });
  assert.equal(res.already_seeded, false);
  assert.equal(res.removed_rows, 1);
  assert.deepEqual(await db.ids(), ["a", "c"]);
  const [a] = await db.$queryRawUnsafe("SELECT content FROM analytics.ai_knowledge_chunks WHERE chunk_id = 'a'");
  assert.equal(a.content, "một, đã sửa");

  // The committed corpus, with its missing urls and notes, is recognised as already seeded.
  assert.ok((await seedPgVectorCorpus(db)).total_rows > 700);
  assert.equal((await seedPgVectorCorpus(db)).already_seeded, true);
  await assert.rejects(seedPgVectorCorpus(db, { records: [], force: true }), /empty/);
}

(async () => {
  testReferencesAndAnnexes();
  testRealCorpus();
  await testSeedSync();
  console.log("kb-chunker-and-seed.test.js: PASS");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
