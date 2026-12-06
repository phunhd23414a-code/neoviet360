-- NeoViet 360 - Milestone 2: pgvector knowledge store for the AI banking assistant (RAG)
-- Idempotent: safe to run multiple times.

CREATE SCHEMA IF NOT EXISTS analytics;

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS analytics.ai_knowledge_chunks (
    chunk_id   TEXT PRIMARY KEY,
    doc_id     TEXT NOT NULL,
    title      TEXT NOT NULL,
    section    TEXT NOT NULL,
    category   TEXT NOT NULL
        CHECK (category IN ('fx_policy', 'card_rules', 'budget_policy', 'anomaly_sop')),
    content    TEXT NOT NULL,
    embedding  vector(768),
    tsv        tsvector GENERATED ALWAYS AS (
        to_tsvector(
            'simple',
            coalesce(title, '') || ' ' || coalesce(section, '') || ' ' || coalesce(content, '')
        )
    ) STORED,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Dense retrieval: approximate nearest neighbour by cosine distance.
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_chunks_embedding_hnsw
    ON analytics.ai_knowledge_chunks
    USING hnsw (embedding vector_cosine_ops);

-- Sparse / keyword retrieval (hybrid search).
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_chunks_tsv_gin
    ON analytics.ai_knowledge_chunks
    USING gin (tsv);
