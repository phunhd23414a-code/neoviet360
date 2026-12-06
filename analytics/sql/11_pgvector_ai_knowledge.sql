-- NeoViet 360 - pgvector knowledge store for the AI banking assistant (RAG)
-- Stores 743 chunks (8 official Vietnamese banking laws/circulars + 4 internal SOPs)
-- embedded with gemini-embedding-001 (768 dimensions). Idempotent: safe to re-run.

CREATE SCHEMA IF NOT EXISTS analytics;

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS analytics.ai_knowledge_chunks (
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
);

-- Backfill columns cleanly if table was created with an earlier DDL version.
ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS doc_number  TEXT;
ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS citation    TEXT;
ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS kind        TEXT NOT NULL DEFAULT 'regulation';
ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS url         TEXT;
ALTER TABLE analytics.ai_knowledge_chunks ADD COLUMN IF NOT EXISTS status_note TEXT;

-- Dense retrieval: approximate nearest neighbour by cosine distance.
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_chunks_embedding_hnsw
    ON analytics.ai_knowledge_chunks
    USING hnsw (embedding vector_cosine_ops);

-- Sparse / keyword retrieval (hybrid search).
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_chunks_tsv_gin
    ON analytics.ai_knowledge_chunks
    USING gin (tsv);
