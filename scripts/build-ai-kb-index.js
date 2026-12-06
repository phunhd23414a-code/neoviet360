/**
 * Builds NeoViet 360's Banking Regulation & SOP RAG Index from:
 *   1. Official Vietnamese banking laws/circulars in `data/ai/regulations/*.txt` + `data/ai/sources.json`
 *      (chunked strictly by legal structure: `Điều N`, sequence-checked, long articles split on `khoản`).
 *   2. Internal NeoViet 360 SOPs in `data/ai/banking_kb/*.md` (chunked by `## ` headings).
 *
 * Embeddings: `gemini-embedding-001` (768d, L2-normalized) via `batchEmbedContents` (100 chunks/batch).
 * Output:
 *   - `data/ai/kb_chunks.json` (metadata + text + official citation/URL/status_note)
 *   - `data/ai/kb_vectors.f16` (compact IEEE-754 float16 binary vectors, ~0.9 MB for 600 chunks)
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
const LEGACY_INDEX = path.join(AI_DATA_DIR, "kb_index.json");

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

function splitLongArticle(header, body, docMeta, artNum) {
  if ((header.length + body.length + 1) <= MAX_CHUNK_CHARS) {
    return [
      {
        chunk_id: `${docMeta.doc_id}:dieu_${artNum}`,
        doc_id: docMeta.doc_id,
        doc_number: docMeta.doc_number,
        title: docMeta.title,
        section: header,
        citation: `${docMeta.doc_number}, Điều ${artNum}`,
        category: docMeta.category,
        kind: "regulation",
        url: docMeta.url || null,
        issuer: docMeta.issuer || null,
        status_note: docMeta.status_note || null,
        content: `${docMeta.doc_number} — ${header}\n${body}`.trim()
      }
    ];
  }

  // Split long articles cleanly on numbered clauses ("1. ", "2. ", ...) while repeating the article header.
  const clauseBlocks = body.split(/(?=\n\d+\.\s)/g).map((s) => s.trim()).filter(Boolean);
  const parts = [];
  let acc = "";
  let partIdx = 1;

  const pushPart = () => {
    const txt = acc.trim();
    if (!txt) return;
    parts.push({
      chunk_id: `${docMeta.doc_id}:dieu_${artNum}:p${partIdx}`,
      doc_id: docMeta.doc_id,
      doc_number: docMeta.doc_number,
      title: docMeta.title,
      section: `${header} (phần ${partIdx})`,
      citation: `${docMeta.doc_number}, Điều ${artNum} (phần ${partIdx})`,
      category: docMeta.category,
      kind: "regulation",
      url: docMeta.url || null,
      issuer: docMeta.issuer || null,
      status_note: docMeta.status_note || null,
      content: `${docMeta.doc_number} — ${header}\n${txt}`.trim()
    });
    partIdx += 1;
    acc = "";
  };

  for (const blk of clauseBlocks) {
    if (acc.length > 0 && acc.length + blk.length + header.length > MAX_CHUNK_CHARS) {
      pushPart();
    }
    if (blk.length > MAX_CHUNK_CHARS) {
      // Fallback split on sentences if a single clause is still very long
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

function chunkLegalRegulation(docMeta, rawText) {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const articles = [];
  let expectedNum = 1;
  let current = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^Điều\s+(\d+)[\.\:\s]+(.*)$/);
    if (m) {
      const num = Number(m[1]);
      // Sequence check: allow next article (expectedNum .. expectedNum+3) so in-text references don't open fake articles
      if (num >= expectedNum && num <= expectedNum + 3) {
        if (current) articles.push(current);
        current = { num, header: `Điều ${num}. ${m[2].trim()}`.replace(/\.\s*$/, ""), lines: [] };
        expectedNum = num + 1;
        continue;
      }
    }
    if (current) {
      current.lines.push(line);
    }
  }
  if (current) articles.push(current);

  const chunks = [];
  for (const art of articles) {
    const body = art.lines.join("\n").trim();
    if (body.length < 15 && art.header.length < 25) continue;
    chunks.push(...splitLongArticle(art.header, body, docMeta, art.num));
  }
  return chunks;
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

async function batchEmbed(chunks, apiKey) {
  const BATCH_SIZE = 45;
  const allVectors = [];
  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    const slice = chunks.slice(i, i + BATCH_SIZE);
    const body = {
      requests: slice.map((c) => ({
        model: "models/gemini-embedding-001",
        content: { parts: [{ text: `${c.title}\n${c.section}\n${c.content}`.slice(0, 2600) }] },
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

async function main() {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  const chunks = [];

  // 1. Official Vietnamese banking regulations
  if (fs.existsSync(SOURCES_PATH)) {
    const sources = JSON.parse(fs.readFileSync(SOURCES_PATH, "utf8"));
    for (const meta of sources) {
      const txtPath = path.join(REG_DIR, `${meta.doc_id}.txt`);
      if (!fs.existsSync(txtPath)) continue;
      const raw = fs.readFileSync(txtPath, "utf8");
      const docChunks = chunkLegalRegulation(meta, raw);
      console.log(`  [REG] ${meta.doc_number.padEnd(16)} -> ${docChunks.length} chunks`);
      chunks.push(...docChunks);
    }
  }

  // 2. Internal NeoViet 360 SOPs
  if (fs.existsSync(KB_DIR)) {
    const files = fs.readdirSync(KB_DIR).filter((f) => f.endsWith(".md")).sort();
    for (const f of files) {
      const raw = fs.readFileSync(path.join(KB_DIR, f), "utf8");
      const sopChunks = chunkMarkdownSop(f, raw);
      console.log(`  [SOP] ${f.padEnd(40)} -> ${sopChunks.length} chunks`);
      chunks.push(...sopChunks);
    }
  }

  console.log(`\nTotal chunks parsed: ${chunks.length}`);
  let hasVectors = false;

  if (apiKey) {
    const vectors = await batchEmbed(chunks, apiKey);
    const buf = Buffer.alloc(vectors.length * DIM * 2);
    let offset = 0;
    for (const vec of vectors) {
      for (let j = 0; j < DIM; j += 1) {
        buf.writeUInt16LE(float32ToFloat16(vec[j] || 0), offset);
        offset += 2;
      }
    }
    fs.writeFileSync(VECTORS_OUT, buf);
    hasVectors = true;
    console.log(`Wrote ${VECTORS_OUT} (${(buf.length / 1024).toFixed(1)} KB float16 binary).`);
  } else {
    console.warn("GEMINI_API_KEY not set — skipping dense embeddings.");
  }

  const manifest = {
    version: "2.0",
    embedding_model: hasVectors ? "gemini-embedding-001" : null,
    dim: hasVectors ? DIM : 0,
    vector_format: hasVectors ? "float16_le_bin" : null,
    generated_at: new Date().toISOString(),
    chunk_count: chunks.length,
    regulation_chunks: chunks.filter((c) => c.kind === "regulation").length,
    sop_chunks: chunks.filter((c) => c.kind === "internal_sop").length,
    chunks
  };
  fs.writeFileSync(CHUNKS_OUT, JSON.stringify(manifest), "utf8");
  console.log(`Wrote ${CHUNKS_OUT} (${(fs.statSync(CHUNKS_OUT).size / 1024).toFixed(1)} KB).`);

  // Clean up legacy single-JSON v1 index if present to keep repo lean
  if (fs.existsSync(LEGACY_INDEX)) {
    fs.unlinkSync(LEGACY_INDEX);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
