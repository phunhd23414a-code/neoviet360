/**
 * Offline + Cached-Vector Retrieval Evaluation over NeoViet 360's 743-chunk Banking Regulation & SOP Corpus.
 * Compares FTS (lexical), Vector (768d gemini-embedding-001), and Hybrid RRF on 24 labelled VI/EN questions.
 *
 * First run with GEMINI_API_KEY caches query embeddings to `evals/rag_query_vectors.json` so CI runs offline.
 */
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../neoviet360-backend/.env") });

const { searchBankingKb, embedQueryWithGemini, loadLocalKbIndex } = require("../neoviet360-ai/dist/rag/pgvectorRetriever");

const Q_PATH = path.resolve(__dirname, "rag_eval_questions.json");
const CACHE_PATH = path.resolve(__dirname, "rag_query_vectors.json");

async function loadOrEmbedQueries(questions) {
  let cache = {};
  if (fs.existsSync(CACHE_PATH)) {
    cache = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
  }
  let updated = false;
  for (const item of questions) {
    if (!Array.isArray(cache[item.id])) {
      const vec = await embedQueryWithGemini(item.q);
      if (vec) {
        cache[item.id] = vec.map((v) => Number(v.toFixed(6)));
        updated = true;
      }
    }
  }
  if (updated) {
    fs.writeFileSync(CACHE_PATH, JSON.stringify(cache), "utf8");
  }
  return cache;
}

async function evalMode(questions, mode, queryVectors, localChunks) {
  let hit1 = 0;
  let hit3 = 0;
  let hit5 = 0;
  let mrrSum = 0;
  const misses = [];

  for (const item of questions) {
    const res = await searchBankingKb({
      query: item.q,
      k: 10,
      mode,
      localChunks,
      embedQuery: async () => queryVectors[item.id] || null
    });
    const expected = new Set(item.expected_docs);
    const firstRank = res.hits.findIndex((h) => expected.has(h.doc_id)) + 1;
    if (firstRank === 1) hit1 += 1;
    if (firstRank > 0 && firstRank <= 3) hit3 += 1;
    if (firstRank > 0 && firstRank <= 5) hit5 += 1;
    if (firstRank > 0) mrrSum += 1 / firstRank;
    else misses.push({ id: item.id, q: item.q, top: res.hits[0]?.doc_id || null });
  }

  const n = questions.length;
  return {
    mode,
    n,
    hit1: Number(((hit1 / n) * 100).toFixed(1)),
    hit3: Number(((hit3 / n) * 100).toFixed(1)),
    hit5: Number(((hit5 / n) * 100).toFixed(1)),
    mrr10: Number((mrrSum / n).toFixed(3)),
    misses
  };
}

async function main() {
  const questions = JSON.parse(fs.readFileSync(Q_PATH, "utf8"));
  const localChunks = loadLocalKbIndex();
  if (!localChunks.length) {
    throw new Error("KB index is empty. Run `node scripts/build-ai-kb-index.js` first.");
  }
  const queryVectors = await loadOrEmbedQueries(questions);
  const results = {};
  for (const mode of ["fts", "vector", "hybrid"]) {
    results[mode] = await evalMode(questions, mode, queryVectors, localChunks);
  }
  console.log(JSON.stringify({ corpus_chunks: localChunks.length, questions: questions.length, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
