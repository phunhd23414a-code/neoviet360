const fs = require("fs");
const path = require("path");

const BATCH_SIZE = 75;

const PGVECTOR_DDL_STATEMENTS = [
  "CREATE SCHEMA IF NOT EXISTS analytics",
  "CREATE EXTENSION IF NOT EXISTS vector",
  `CREATE TABLE IF NOT EXISTS analytics.ai_knowledge_chunks (
      chunk_id    TEXT PRIMARY KEY,
      doc_id      TEXT NOT NULL,
      doc_number  TEXT,
      title       TEXT NOT NULL,
      section     TEXT NOT NULL,
      citation    TEXT,
      category    TEXT NOT NULL
          CHECK (category IN ('fx_policy', 'card_rules', 'budget_policy', 'anomaly_sop')),
      kind        TEXT NOT NULL DEFAULT 'regulation',
      url         TEXT,
      status_note TEXT,
      content     TEXT NOT NULL,
      embedding   vector(768),
      tsv         tsvector GENERATED ALWAYS AS (
          to_tsvector(
              'simple',
              coalesce(doc_number, '') || ' ' || coalesce(title, '') || ' ' || coalesce(section, '') || ' ' || coalesce(content, '')
          )
      ) STORED,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  "ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS doc_number  TEXT",
  "ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS citation    TEXT",
  "ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS kind        TEXT NOT NULL DEFAULT 'regulation'",
  "ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS url         TEXT",
  "ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS status_note TEXT",
  `CREATE INDEX IF NOT EXISTS idx_ai_knowledge_chunks_embedding_hnsw
      ON analytics.ai_knowledge_chunks
      USING hnsw (embedding vector_cosine_ops)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_knowledge_chunks_tsv_gin
      ON analytics.ai_knowledge_chunks
      USING gin (tsv)`
];

function float16ToFloat32(h) {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function resolveAiDataFile(fileName) {
  const candidates = [
    path.join(process.cwd(), "data", "ai", fileName),
    path.resolve(__dirname, "../../../data/ai", fileName)
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`Missing required AI corpus file: data/ai/${fileName}`);
  }
  return found;
}

function loadPrecomputedChunksWithVectors() {
  const chunksPath = resolveAiDataFile("kb_chunks.json");
  const vectorsPath = resolveAiDataFile("kb_vectors.f16");
  const parsed = JSON.parse(fs.readFileSync(chunksPath, "utf8"));
  const chunks = Array.isArray(parsed.chunks) ? parsed.chunks : [];
  const dim = Number(parsed.dim || 768);
  const vecBuf = fs.readFileSync(vectorsPath);
  const expectedBytes = chunks.length * dim * 2;
  if (vecBuf.length < expectedBytes) {
    throw new Error(`kb_vectors.f16 truncated: got ${vecBuf.length}, expected ${expectedBytes}`);
  }

  let offset = 0;
  return chunks.map((chunk) => {
    const vals = new Array(dim);
    for (let j = 0; j < dim; j += 1) {
      const v = float16ToFloat32(vecBuf.readUInt16LE(offset));
      offset += 2;
      vals[j] = Number.isFinite(v) ? Number(v.toFixed(6)) : 0;
    }
    return {
      ...chunk,
      vectorLiteral: `[${vals.join(",")}]`
    };
  });
}

async function seedPgVectorCorpus(prisma, options = {}) {
  const force = Boolean(options.force);
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  const t0 = Date.now();

  const records = loadPrecomputedChunksWithVectors();

  if (!force) {
    try {
      const existing = await prisma.$queryRawUnsafe(`
        SELECT
          COUNT(*)::int AS total_rows,
          COUNT(embedding)::int AS embedded_rows,
          COUNT(url)::int AS url_rows
        FROM analytics.ai_knowledge_chunks
      `);
      const row = existing[0] || {};
      if (Number(row.embedded_rows || 0) >= records.length && Number(row.url_rows || 0) > 0) {
        return {
          ok: true,
          already_seeded: true,
          total_rows: Number(row.total_rows),
          embedded_rows: Number(row.embedded_rows),
          latency_ms: Date.now() - t0
        };
      }
    } catch {
      // Table or columns do not exist yet; proceed with DDL + seed.
    }
  }

  for (const stmt of PGVECTOR_DDL_STATEMENTS) {
    await prisma.$executeRawUnsafe(stmt);
  }

  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    const batch = records.slice(i, i + BATCH_SIZE);
    const valuesSql = [];
    const params = [];
    let p = 1;

    for (const r of batch) {
      valuesSql.push(
        `($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}::vector, NOW())`
      );
      params.push(
        r.chunk_id,
        r.doc_id,
        r.doc_number || null,
        r.title,
        r.section,
        r.citation || `${r.title} — ${r.section}`,
        r.category,
        r.kind || "regulation",
        r.url || null,
        r.status_note || null,
        r.content,
        r.vectorLiteral
      );
    }

    const sql = `
      INSERT INTO analytics.ai_knowledge_chunks
        (chunk_id, doc_id, doc_number, title, section, citation, category, kind, url, status_note, content, embedding, updated_at)
      VALUES
        ${valuesSql.join(",\n")}
      ON CONFLICT (chunk_id) DO UPDATE SET
        doc_id = EXCLUDED.doc_id,
        doc_number = EXCLUDED.doc_number,
        title = EXCLUDED.title,
        section = EXCLUDED.section,
        citation = EXCLUDED.citation,
        category = EXCLUDED.category,
        kind = EXCLUDED.kind,
        url = EXCLUDED.url,
        status_note = EXCLUDED.status_note,
        content = EXCLUDED.content,
        embedding = EXCLUDED.embedding,
        updated_at = NOW()
    `;
    await prisma.$executeRawUnsafe(sql, ...params);
    if (onProgress) onProgress(Math.min(i + batch.length, records.length), records.length);
  }

  await prisma.$executeRawUnsafe("ANALYZE analytics.ai_knowledge_chunks");

  const counts = await prisma.$queryRawUnsafe(`
    SELECT
      COUNT(*)::int AS total_rows,
      COUNT(embedding)::int AS embedded_rows,
      COUNT(DISTINCT doc_id)::int AS distinct_docs
    FROM analytics.ai_knowledge_chunks
  `);
  const stat = counts[0] || {};
  return {
    ok: true,
    already_seeded: false,
    total_rows: Number(stat.total_rows || 0),
    embedded_rows: Number(stat.embedded_rows || 0),
    distinct_docs: Number(stat.distinct_docs || 0),
    latency_ms: Date.now() - t0
  };
}

module.exports = {
  PGVECTOR_DDL_STATEMENTS,
  loadPrecomputedChunksWithVectors,
  seedPgVectorCorpus
};
