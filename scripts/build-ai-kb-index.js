/**
 * Builds NeoViet 360's Banking Regulation & SOP RAG Index from:
 *   1. Official Vietnamese banking laws/circulars in `data/ai/regulations/*.txt` + `data/ai/sources.json`
 *      (chunked by legal structure: `Điều N. Tiêu đề`, then annexes and forms; long parts split on `khoản`).
 *   2. Internal NeoViet 360 SOPs in `data/ai/banking_kb/*.md` (chunked by `## ` headings).
 *
 * Embeddings: `gemini-embedding-001` (768d, L2-normalized) via `batchEmbedContents` (100 chunks/batch).
 * Output:
 *   - `data/ai/kb_chunks.json` (metadata + text + official citation/URL/status_note)
 *   - `data/ai/kb_vectors.f16` (compact IEEE-754 float16 binary vectors)
 *
 * Usage: node scripts/build-ai-kb-index.js           embeds only new or changed chunks (GEMINI_API_KEY)
 *        node scripts/build-ai-kb-index.js --check   reports what is out of date, writes nothing, exit 1 if anything is
 */
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../neoviet360-backend/.env") });

const AI_DATA_DIR = path.resolve(__dirname, "../data/ai");
const REG_DIR = path.join(AI_DATA_DIR, "regulations");
const KB_DIR = path.join(AI_DATA_DIR, "banking_kb");
const SOURCES_PATH = path.join(AI_DATA_DIR, "sources.json");
const CHUNKS_OUT = path.join(AI_DATA_DIR, "kb_chunks.json");
const VECTORS_OUT = path.join(AI_DATA_DIR, "kb_vectors.f16");

const BATCH_EMBED_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents";
const MAX_CHUNK_CHARS = 1600;
const DIM = 768;

const SOP_CATEGORY_MAP = {
  "01_fx_fees_and_transfers": "fx_policy",
  "02_card_security_and_freeze_sop": "card_rules",
  "03_budget_limits_and_cashflow_policy": "budget_policy",
  "04_anomaly_triage_sop": "anomaly_sop"
};

function float32ToFloat16(val) {
  const f32 = new Float32Array([val]);
  const u32 = new Uint32Array(f32.buffer)[0];
  const sign = (u32 >> 16) & 0x8000;
  let exp = ((u32 >> 23) & 0xff) - 127 + 15;
  let frac = (u32 >> 13) & 0x03ff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    frac = (frac | 0x0400) >> (1 - exp);
    return sign | frac;
  }
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | frac;
}

/** `part`: { key: "dieu_5", label: "Điều 5", header: "Điều 5. Tiêu đề" } */
function splitLongPart(part, body, docMeta) {
  const { key, label, header } = part;
  const chunk = (suffix, note, text) => ({
    chunk_id: `${docMeta.doc_id}:${key}${suffix}`,
    doc_id: docMeta.doc_id,
    doc_number: docMeta.doc_number,
    title: docMeta.title,
    section: `${header}${note}`,
    citation: `${docMeta.doc_number}, ${label}${note}`,
    category: docMeta.category,
    kind: "regulation",
    url: docMeta.url || null,
    issuer: docMeta.issuer || null,
    status_note: docMeta.status_note || null,
    content: `${docMeta.doc_number} — ${header}\n${text}`.trim()
  });
  if (header.length + body.length + 1 <= MAX_CHUNK_CHARS) return [chunk("", "", body)];

  // Split long parts on numbered clauses ("1. ", "2. ", ...) while repeating the header.
  const clauseBlocks = body.split(/(?=\n\d+\.\s)/g).map((s) => s.trim()).filter(Boolean);
  const parts = [];
  let acc = "";

  const pushPart = () => {
    const txt = acc.trim();
    acc = "";
    if (txt) parts.push(chunk(`:p${parts.length + 1}`, ` (phần ${parts.length + 1})`, txt));
  };

  for (const blk of clauseBlocks) {
    if (acc.length > 0 && acc.length + blk.length + header.length > MAX_CHUNK_CHARS) {
      pushPart();
    }
    if (blk.length > MAX_CHUNK_CHARS) {
      // Fallback split by length if a single clause is still very long
      for (let i = 0; i < blk.length; i += MAX_CHUNK_CHARS - header.length - 40) {
        acc = blk.slice(i, i + MAX_CHUNK_CHARS - header.length - 40);
        pushPart();
      }
    } else {
      acc = acc ? `${acc}\n${blk}` : blk;
    }
  }
  pushPart();
  return parts;
}

// A heading is "Điều 11. Tiêu đề". A wrapped cross-reference such as "Điều 11 Thông tư này." has no dot after the number.
const ARTICLE_RE = /^Điều\s+(\d+)\s*\.\s*(\p{Lu}.*)$/u;
// An annex or a form title stands alone on its line: "Phụ lục số 01", "PHỤ LỤC 02", "Mẫu số 03".
const ANNEX_RE = /^(Phụ lục|Mẫu)(?:\s+(?:số\s+)?(\d+))?$/iu;

function chunkLegalRegulation(docMeta, rawText) {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
  const parts = [];
  let expectedNum = 1;
  let current = null;
  const open = (part) => {
    current = { ...part, lines: [] };
    parts.push(current);
  };

  lines.forEach((line, i) => {
    const annex = current && line.match(ANNEX_RE);
    if (annex) {
      const isForm = /^mẫu/i.test(annex[1]);
      const num = annex[2] ? Number(annex[2]) : null;
      const label = `${isForm ? "Mẫu" : "Phụ lục"}${num ? ` số ${String(num).padStart(2, "0")}` : ""}`;
      const title = lines[i + 1] && !/^(\(|CỘNG HÒA|Mẫu số)/.test(lines[i + 1]) ? `. ${lines[i + 1].slice(0, 120)}` : "";
      open({ annex: true, key: `${isForm ? "mau" : "phu_luc"}${num ? `_${num}` : ""}`, label, header: `${label}${title}` });
      return;
    }
    const m = line.match(ARTICLE_RE);
    const num = m ? Number(m[1]) : 0;
    // Articles are numbered in sequence; a small gap is allowed for headings lost in the source text.
    if (m && !current?.annex && num >= expectedNum && num <= expectedNum + 3) {
      open({ key: `dieu_${num}`, label: `Điều ${num}`, header: `Điều ${num}. ${m[2].trim()}`.replace(/\.\s*$/, "") });
      expectedNum = num + 1;
      return;
    }
    if (current) current.lines.push(line);
  });

  return parts.flatMap((part) => {
    const body = part.lines.join("\n").trim();
    if (body.length < 15 && (part.annex || part.header.length < 25)) return [];
    return splitLongPart(part, body, docMeta);
  });
}

function chunkMarkdownSop(fileName, rawText) {
  const docId = fileName.replace(/\.md$/i, "");
  const category = SOP_CATEGORY_MAP[docId] || "fx_policy";
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  let docTitle = docId;
  const sections = [];
  let currentSection = "Overview";
  let buf = [];

  const flush = () => {
    const content = buf.join("\n").trim();
    if (content.length >= 25) sections.push({ section: currentSection, content });
    buf = [];
  };

  for (const line of lines) {
    if (line.startsWith("# ") && docTitle === docId) {
      docTitle = line.slice(2).trim();
    } else if (line.startsWith("## ")) {
      flush();
      currentSection = line.slice(3).trim();
    } else {
      buf.push(line);
    }
  }
  flush();

  return sections.map((sec, idx) => ({
    chunk_id: `${docId}:s${idx + 1}`,
    doc_id: docId,
    doc_number: `SOP-${docId.slice(0, 2)}`,
    title: docTitle,
    section: sec.section,
    citation: `NeoViet 360 SOP — ${sec.section}`,
    category,
    kind: "internal_sop",
    url: null,
    issuer: "NeoViet 360 Internal Policy (illustrative)",
    status_note: "Tài liệu quy trình nội bộ minh họa của NeoViet 360 (không phải văn bản pháp quy nhà nước).",
    content: sec.content
  }));
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The text a chunk is embedded from: equal text means the stored vector is still right. */
const embedText = (c) => `${c.title}\n${c.section}\n${c.content}`.slice(0, 2600);

async function batchEmbed(chunks, apiKey) {
  const BATCH_SIZE = 45;
  const allVectors = [];
  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    const slice = chunks.slice(i, i + BATCH_SIZE);
    const body = {
      requests: slice.map((c) => ({
        model: "models/gemini-embedding-001",
        content: { parts: [{ text: embedText(c) }] },
        taskType: "RETRIEVAL_DOCUMENT",
        outputDimensionality: DIM
      }))
    };

    let json = null;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await fetch(BATCH_EMBED_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000)
      });
      if (res.status === 429 && attempt < 5) {
        const errText = await res.text();
        const m = errText.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
        const waitMs = Math.ceil((m ? Number(m[1]) : 35) * 1000) + 2000;
        console.log(`  Rate-limited (429) at chunk ${i}; waiting ${(waitMs / 1000).toFixed(0)}s (attempt ${attempt}/5)...`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        throw new Error(`batchEmbedContents HTTP ${res.status}: ${(await res.text()).slice(0, 220)}`);
      }
      json = await res.json();
      break;
    }

    const embeddings = (json && json.embeddings) || [];
    if (embeddings.length !== slice.length) {
      throw new Error(`Expected ${slice.length} embeddings, got ${embeddings.length}`);
    }
    for (const emb of embeddings) {
      const vals = emb.values || [];
      const norm = Math.sqrt(vals.reduce((a, v) => a + v * v, 0)) || 1;
      allVectors.push(vals.map((v) => v / norm));
    }
    console.log(`  Embedded ${Math.min(i + BATCH_SIZE, chunks.length)}/${chunks.length} chunks...`);
    if (i + BATCH_SIZE < chunks.length) {
      await sleep(31000); // Free tier ~100 req/min => 45 chunks / 31s stays safely under quota
    }
  }
  return allVectors;
}

function buildChunks(log = () => {}) {
  const chunks = [];
  for (const meta of JSON.parse(fs.readFileSync(SOURCES_PATH, "utf8"))) {
    const docChunks = chunkLegalRegulation(meta, fs.readFileSync(path.join(REG_DIR, `${meta.doc_id}.txt`), "utf8"));
    log(`  [REG] ${meta.doc_number.padEnd(16)} -> ${docChunks.length} chunks`);
    chunks.push(...docChunks);
  }
  for (const f of fs.readdirSync(KB_DIR).filter((name) => name.endsWith(".md")).sort()) {
    const sopChunks = chunkMarkdownSop(f, fs.readFileSync(path.join(KB_DIR, f), "utf8"));
    log(`  [SOP] ${f.padEnd(40)} -> ${sopChunks.length} chunks`);
    chunks.push(...sopChunks);
  }
  const ids = new Set(chunks.map((c) => c.chunk_id));
  if (ids.size !== chunks.length) throw new Error("Duplicate chunk ids: the database keeps one row per id.");
  return chunks;
}

/** Stored vectors (raw float16 bytes) by the text they were made from. */
function loadStoredVectors() {
  const byText = new Map();
  if (!fs.existsSync(CHUNKS_OUT) || !fs.existsSync(VECTORS_OUT)) return { byText, chunks: [] };
  const { chunks, dim } = JSON.parse(fs.readFileSync(CHUNKS_OUT, "utf8"));
  const buf = fs.readFileSync(VECTORS_OUT);
  const size = DIM * 2;
  if (dim === DIM && buf.length === chunks.length * size) {
    chunks.forEach((c, i) => byText.set(embedText(c), buf.subarray(i * size, (i + 1) * size)));
  }
  return { byText, chunks };
}

async function main() {
  const check = process.argv.includes("--check");
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  const chunks = buildChunks(console.log);
  const stored = loadStoredVectors();
  const pending = chunks.filter((c) => !stored.byText.has(embedText(c)));
  const ids = new Set(chunks.map((c) => c.chunk_id));
  const removed = stored.chunks.filter((c) => !ids.has(c.chunk_id)).length;
  console.log(`\n${chunks.length} chunks: ${chunks.length - pending.length} keep their vector, ${pending.length} need embedding, ${removed} old ids disappear.`);

  if (check) {
    process.exitCode = pending.length || removed ? 1 : 0;
    return;
  }
  if (pending.length && !apiKey) {
    throw new Error("GEMINI_API_KEY is needed to embed the changed chunks; nothing was written.");
  }

  if (pending.length) {
    const vectors = await batchEmbed(pending, apiKey);
    vectors.forEach((vec, i) => {
      const bytes = Buffer.alloc(DIM * 2);
      for (let j = 0; j < DIM; j += 1) bytes.writeUInt16LE(float32ToFloat16(vec[j] || 0), j * 2);
      stored.byText.set(embedText(pending[i]), bytes);
    });
  }
  fs.writeFileSync(VECTORS_OUT, Buffer.concat(chunks.map((c) => stored.byText.get(embedText(c)))));
  fs.writeFileSync(
    CHUNKS_OUT,
    JSON.stringify({
      version: "2.1",
      embedding_model: "gemini-embedding-001",
      dim: DIM,
      vector_format: "float16_le_bin",
      generated_at: new Date().toISOString(),
      chunk_count: chunks.length,
      regulation_chunks: chunks.filter((c) => c.kind === "regulation").length,
      sop_chunks: chunks.filter((c) => c.kind === "internal_sop").length,
      chunks
    }),
    "utf8"
  );
  console.log(`Wrote ${CHUNKS_OUT} and ${VECTORS_OUT}.`);
}

module.exports = { buildChunks, chunkLegalRegulation, embedText };

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
