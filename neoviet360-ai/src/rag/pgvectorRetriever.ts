/**
 * Hybrid `pgvector` + Full-Text Search (RRF) Retriever over NeoViet 360's Banking Regulation & SOP Corpus.
 *
 * - Live PostgreSQL path: queries `analytics.ai_knowledge_chunks` using pgvector cosine distance (`<=>`)
 *   fused with PostgreSQL `ts_rank_cd(tsv, plainto_tsquery('simple', ...))` via Reciprocal Rank Fusion.
 * - Fallback path (when Supabase Free is paused or migration not applied yet): loads `data/ai/kb_chunks.json`
 *   + compact IEEE-754 float16 binary `data/ai/kb_vectors.f16` (~0.9 MB) into memory once, running exact
 *   cosine similarity + diacritic-folded bigram lexical RRF in ~5 ms.
 */

import fs from "fs";
import path from "path";
import { getGeminiApiKey } from "../config";

export type RetrievalMode = "hybrid" | "vector" | "fts";

export interface KbChunkRecord {
  chunk_id: string;
  doc_id: string;
  doc_number?: string;
  title: string;
  section: string;
  citation?: string;
  category: string;
  kind?: "regulation" | "internal_sop";
  url?: string | null;
  issuer?: string | null;
  status_note?: string | null;
  content: string;
  embedding?: number[] | Float32Array;
}

export interface KbCitation {
  ref: number;
  chunk_id: string;
  doc_id: string;
  doc_number: string | null;
  title: string;
  section: string;
  citation: string;
  category: string;
  kind: string;
  url: string | null;
  status_note: string | null;
  score: number;
  snippet: string;
  /** The whole passage, only when asked for with fullText. */
  content?: string;
  vector_rank: number | null;
  fts_rank: number | null;
}

export interface KbSearchResult {
  query: string;
  mode_requested: RetrievalMode;
  mode_used: string;
  backend: "pgvector_postgres" | "local_vector_fallback" | "local_fts_fallback";
  corpus_size: number;
  latency_ms: number;
  hits: KbCitation[];
}

export type EmbedQueryFn = (query: string) => Promise<number[] | null>;
export type PgVectorQueryFn = (
  embeddingLiteral: string | null,
  queryText: string,
  k: number,
  mode: RetrievalMode
) => Promise<
  Array<{
    chunk_id: string;
    doc_id: string;
    doc_number?: string;
    title: string;
    section: string;
    citation?: string;
    category: string;
    kind?: string;
    url?: string | null;
    status_note?: string | null;
    corpus_size?: number | null;
    content: string;
    score: number;
    vector_rank: number | null;
    fts_rank: number | null;
  }>
>;

const RRF_K = 60;
const SNIPPET_CHARS = 460;
/**
 * Below this cosine nothing in the corpus is about the query. Over the 24 evaluation questions the best passage scores 0.68 to 0.8.
 * It is only asked of queries without a single word of the corpus, so a real question is never dropped by it.
 */
const MIN_COSINE = 0.65;
const GEMINI_EMBED_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent";

let cachedLocalIndex: { mtimeMs: number; chunks: KbChunkRecord[] } | null = null;

function float16ToFloat32(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

export function resolveKbIndexPath(): string {
  const candidates = [
    path.join(process.cwd(), "data", "ai", "kb_chunks.json"),
    path.resolve(__dirname, "../../../data/ai/kb_chunks.json"),
    path.join(process.cwd(), "data", "ai", "kb_index.json"),
    path.resolve(__dirname, "../../../data/ai/kb_index.json"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[1];
}

export function loadLocalKbIndex(): KbChunkRecord[] {
  const filePath = resolveKbIndexPath();
  if (!fs.existsSync(filePath)) return [];
  const { mtimeMs } = fs.statSync(filePath);
  if (cachedLocalIndex && cachedLocalIndex.mtimeMs === mtimeMs) {
    return cachedLocalIndex.chunks;
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    dim?: number;
    vector_format?: string;
    chunks?: KbChunkRecord[];
  };
  const chunks = Array.isArray(parsed.chunks) ? parsed.chunks : [];
  const dim = Number(parsed.dim || 768);

  if (parsed.vector_format === "float16_le_bin" && dim > 0) {
    const vecPath = path.join(path.dirname(filePath), "kb_vectors.f16");
    if (fs.existsSync(vecPath)) {
      const buf = fs.readFileSync(vecPath);
      const expectedBytes = chunks.length * dim * 2;
      if (buf.length >= expectedBytes) {
        let offset = 0;
        for (let i = 0; i < chunks.length; i += 1) {
          const vec = new Float32Array(dim);
          for (let j = 0; j < dim; j += 1) {
            vec[j] = float16ToFloat32(buf.readUInt16LE(offset));
            offset += 2;
          }
          chunks[i].embedding = vec;
        }
      }
    }
  }

  cachedLocalIndex = { mtimeMs, chunks };
  return chunks;
}

export function foldText(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase();
}

function tokenize(s: string): string[] {
  const words = foldText(s)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const out = [...words];
  for (let i = 0; i < words.length - 1; i += 1) {
    out.push(`${words[i]}_${words[i + 1]}`);
  }
  return out;
}

const vocabularies = new WeakMap<KbChunkRecord[], Set<string>>();

/** False for typed noise like "zzzqqq": no word of it occurs anywhere in the corpus. */
function knowsAnyWord(query: string, chunks: KbChunkRecord[]): boolean {
  let words = vocabularies.get(chunks);
  if (!words) {
    words = new Set(chunks.flatMap((c) => tokenize(`${c.doc_number || ""} ${c.title} ${c.section} ${c.content}`)));
    vocabularies.set(chunks, words);
  }
  return tokenize(query).some((token) => words!.has(token));
}

function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function lexicalScore(queryTokens: string[], chunk: KbChunkRecord): number {
  if (queryTokens.length === 0) return 0;
  const hay = new Set(tokenize(`${chunk.doc_number || ""} ${chunk.title} ${chunk.section} ${chunk.content}`));
  const titleHay = new Set(tokenize(`${chunk.doc_number || ""} ${chunk.title} ${chunk.section}`));
  let score = 0;
  for (const tok of queryTokens) {
    if (hay.has(tok)) {
      score += tok.includes("_") ? 1.8 : 1.0;
      if (titleHay.has(tok)) score += 0.8;
    }
  }
  return score / Math.sqrt(queryTokens.length);
}

export async function embedQueryWithGemini(query: string, apiKey?: string): Promise<number[] | null> {
  const key = (apiKey || getGeminiApiKey()).trim();
  if (!key) return null;
  try {
    const res = await fetch(GEMINI_EMBED_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        model: "models/gemini-embedding-001",
        content: { parts: [{ text: query }] },
        taskType: "RETRIEVAL_QUERY",
        outputDimensionality: 768,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { embedding?: { values?: number[] } };
    const values = body?.embedding?.values;
    if (!Array.isArray(values) || values.length === 0) return null;
    const norm = Math.sqrt(values.reduce((acc, v) => acc + v * v, 0));
    return norm > 0 ? values.map((v) => v / norm) : values;
  } catch {
    return null;
  }
}

export function formatPgVectorLiteral(vec: number[]): string {
  return `[${vec.map((v) => Number(v.toFixed(6))).join(",")}]`;
}

export interface SearchKbOptions {
  query: string;
  k?: number;
  mode?: RetrievalMode;
  embedQuery?: EmbedQueryFn;
  pgVectorQuery?: PgVectorQueryFn;
  localChunks?: KbChunkRecord[];
  /** Adds the whole passage to every hit, for the model to read. */
  fullText?: boolean;
}

export async function searchBankingKb(options: SearchKbOptions): Promise<KbSearchResult> {
  const t0 = Date.now();
  const query = String(options.query || "").trim();
  const k = Math.max(1, Math.min(Number(options.k || 4), 10));
  const mode: RetrievalMode = options.mode || "hybrid";
  const embedFn = options.embedQuery || ((q: string) => embedQueryWithGemini(q));

  const needVector = mode === "vector" || mode === "hybrid";
  const queryVec = needVector ? await embedFn(query) : null;

  const chunks = options.localChunks || loadLocalKbIndex();
  if (chunks.length > 0 && !knowsAnyWord(query, chunks)) {
    const best = queryVec ? Math.max(...chunks.map((c) => (c.embedding ? cosineSimilarity(queryVec, c.embedding) : 0))) : 0;
    if (best < MIN_COSINE) {
      return {
        query,
        mode_requested: mode,
        mode_used: "no_match",
        backend: queryVec ? "local_vector_fallback" : "local_fts_fallback",
        corpus_size: chunks.length,
        latency_ms: Date.now() - t0,
        hits: [],
      };
    }
  }

  // 1. Live PostgreSQL pgvector + FTS
  if (options.pgVectorQuery) {
    try {
      const effectiveMode: RetrievalMode =
        (mode === "vector" || mode === "hybrid") && !queryVec ? "fts" : mode;
      const vecLit = queryVec ? formatPgVectorLiteral(queryVec) : null;
      const pgRows = await options.pgVectorQuery(vecLit, query, k, effectiveMode);
      if (Array.isArray(pgRows) && pgRows.length > 0) {
        return {
          query,
          mode_requested: mode,
          mode_used: effectiveMode,
          backend: "pgvector_postgres",
          corpus_size: Number(pgRows[0]?.corpus_size || pgRows.length),
          latency_ms: Date.now() - t0,
          hits: pgRows.slice(0, k).map((r, idx) => ({
            ref: idx + 1,
            chunk_id: r.chunk_id,
            doc_id: r.doc_id,
            doc_number: r.doc_number ?? null,
            title: r.title,
            section: r.section,
            citation: r.citation || `${r.title} — ${r.section}`,
            category: r.category,
            kind: r.kind || "regulation",
            url: r.url ?? null,
            status_note: r.status_note ?? null,
            score: Number(Number(r.score || 0).toFixed(4)),
            snippet: String(r.content || "").slice(0, SNIPPET_CHARS),
            ...(options.fullText ? { content: String(r.content || "") } : {}),
            vector_rank: r.vector_rank ?? null,
            fts_rank: r.fts_rank ?? null,
          })),
        };
      }
    } catch {
      // Graceful fallback to committed float16 vector index
    }
  }

  // 2. Committed float16 vector + lexical RRF fallback
  if (chunks.length === 0) {
    return {
      query,
      mode_requested: mode,
      mode_used: "empty",
      backend: "local_fts_fallback",
      corpus_size: 0,
      latency_ms: Date.now() - t0,
      hits: [],
    };
  }

  const hasLocalVectors = Boolean(
    queryVec && chunks.some((c) => c.embedding && c.embedding.length > 0)
  );
  const queryTokens = tokenize(query);

  const vecRanked =
    hasLocalVectors && queryVec
      ? chunks
          .map((c) => ({ chunk: c, score: c.embedding ? cosineSimilarity(queryVec, c.embedding) : 0 }))
          .sort((a, b) => b.score - a.score)
      : [];

  const ftsRanked = chunks
    .map((c) => ({ chunk: c, score: lexicalScore(queryTokens, c) }))
    .sort((a, b) => b.score - a.score);

  const vecRankMap = new Map<string, number>();
  vecRanked.forEach((item, i) => vecRankMap.set(item.chunk.chunk_id, i + 1));

  const ftsRankMap = new Map<string, number>();
  ftsRanked.forEach((item, i) => {
    if (item.score > 0) ftsRankMap.set(item.chunk.chunk_id, i + 1);
  });

  let scored: Array<{ chunk: KbChunkRecord; score: number }> = [];
  let modeUsed: string = mode;
  let backend: KbSearchResult["backend"] = hasLocalVectors
    ? "local_vector_fallback"
    : "local_fts_fallback";

  if (mode === "vector" && hasLocalVectors) {
    scored = vecRanked;
  } else if (mode === "fts" || !hasLocalVectors) {
    modeUsed = "fts";
    backend = "local_fts_fallback";
    scored = ftsRanked.filter((item) => item.score > 0);
  } else {
    // Hybrid RRF (weighted 1.5x vector + 1.0x lexical to favor semantic matches on paraphrased/EN queries)
    scored = chunks
      .map((c) => {
        const vr = vecRankMap.get(c.chunk_id);
        const fr = ftsRankMap.get(c.chunk_id);
        const rrf = (vr ? 1.5 / (RRF_K + vr) : 0) + (fr ? 1.0 / (RRF_K + fr) : 0);
        return { chunk: c, score: rrf };
      })
      .sort((a, b) => b.score - a.score);
  }

  const hits: KbCitation[] = scored.slice(0, k).map((item, idx) => ({
    ref: idx + 1,
    chunk_id: item.chunk.chunk_id,
    doc_id: item.chunk.doc_id,
    doc_number: item.chunk.doc_number ?? null,
    title: item.chunk.title,
    section: item.chunk.section,
    citation: item.chunk.citation || `${item.chunk.title} — ${item.chunk.section}`,
    category: item.chunk.category,
    kind: item.chunk.kind || "regulation",
    url: item.chunk.url ?? null,
    status_note: item.chunk.status_note ?? null,
    score: Number(item.score.toFixed(4)),
    snippet: item.chunk.content.slice(0, SNIPPET_CHARS),
    ...(options.fullText ? { content: item.chunk.content } : {}),
    vector_rank: vecRankMap.get(item.chunk.chunk_id) ?? null,
    fts_rank: ftsRankMap.get(item.chunk.chunk_id) ?? null,
  }));

  return {
    query,
    mode_requested: mode,
    mode_used: modeUsed,
    backend,
    corpus_size: chunks.length,
    latency_ms: Date.now() - t0,
    hits,
  };
}
