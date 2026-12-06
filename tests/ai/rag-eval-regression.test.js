/**
 * Offline CI retrieval regression test over the committed 743-chunk Banking Regulation & SOP index
 * using cached query embeddings (`evals/rag_query_vectors.json`, zero network calls).
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { searchBankingKb, loadLocalKbIndex } = require("../../neoviet360-ai/dist/rag/pgvectorRetriever");

async function run() {
  const chunks = loadLocalKbIndex();
  assert.ok(chunks.length >= 700, `Expected >= 700 chunks, got ${chunks.length}`);
  assert.ok(chunks.some((c) => c.kind === "regulation" && c.doc_number === "50/2024/TT-NHNN"));
  assert.ok(chunks.some((c) => c.kind === "regulation" && c.doc_number === "32/2024/QH15"));
  assert.ok(chunks.some((c) => c.kind === "internal_sop"));

  const questions = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../evals/rag_eval_questions.json"), "utf8"));
  const qVecs = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../evals/rag_query_vectors.json"), "utf8"));

  async function score(mode) {
    let hit5 = 0;
    let mrr = 0;
    for (const q of questions) {
      const res = await searchBankingKb({
        query: q.q,
        k: 10,
        mode,
        localChunks: chunks,
        embedQuery: async () => qVecs[q.id] || null
      });
      const expected = new Set(q.expected_docs);
      const rank = res.hits.findIndex((h) => expected.has(h.doc_id)) + 1;
      if (rank > 0 && rank <= 5) hit5 += 1;
      if (rank > 0) mrr += 1 / rank;
    }
    return { hit5: hit5 / questions.length, mrr: mrr / questions.length };
  }

  const fts = await score("fts");
  const vec = await score("vector");
  const hyb = await score("hybrid");

  assert.ok(vec.hit5 >= 0.95, `Vector Hit@5 regressed: ${vec.hit5}`);
  assert.ok(vec.mrr >= 0.90, `Vector MRR@10 regressed: ${vec.mrr}`);
  assert.ok(hyb.hit5 >= fts.hit5, `Hybrid Hit@5 (${hyb.hit5}) fell below FTS (${fts.hit5})`);
  assert.ok(fts.hit5 >= 0.65, `FTS Hit@5 regressed: ${fts.hit5}`);

  console.log(
    `rag-eval-regression.test.js: PASS (${chunks.length} chunks | vector Hit@5=${(vec.hit5 * 100).toFixed(1)}% MRR=${vec.mrr.toFixed(3)} | hybrid Hit@5=${(hyb.hit5 * 100).toFixed(1)}% | fts Hit@5=${(fts.hit5 * 100).toFixed(1)}%)`
  );
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
