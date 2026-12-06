const assert = require("node:assert/strict");
process.env.AI_LOG_SILENT = "1";

const { searchBankingKb } = require("../../neoviet360-ai/dist/rag/pgvectorRetriever");
const { runAnomalyTriage } = require("../../neoviet360-ai/dist/triage/triageAgent");
const { HitlActionStore } = require("../../neoviet360-ai/dist/actions/hitlStore");

const SAMPLE_CHUNKS = [
  {
    chunk_id: "fx:s1",
    doc_id: "01_fx_fees",
    title: "Biểu phí chuyển tiền đa ngoại tệ FX",
    section: "Phí chuyển đổi USD EUR SGD JPY",
    category: "fx_policy",
    content: "Phí chuyển đổi ngoại tệ FX tại GlobalBank là 0.35% cho USD và EUR, miễn phí cho tài khoản VIP.",
    embedding: [0.95, 0.25, 0.1, 0.1]
  },
  {
    chunk_id: "card:s1",
    doc_id: "02_card_sop",
    title: "Quy trình khóa thẻ khẩn cấp",
    section: "Khóa thẻ tạm thời khi phát hiện giao dịch bất thường",
    category: "card_rules",
    content: "Khi phát hiện giao dịch nghi ngờ rủi ro cao ban đêm, nhân viên đề xuất khóa tạm thẻ và chờ khách hàng xác nhận.",
    embedding: [0.1, 0.95, 0.2, 0.1]
  },
  {
    chunk_id: "budget:s1",
    doc_id: "03_budget",
    title: "Chính sách hạn mức ngân sách",
    section: "Cảnh báo vượt ngân sách",
    category: "budget_policy",
    content: "Khi chi tiêu vượt 100% hạn mức tháng (OVER_BUDGET), hệ thống đề xuất giảm hạn mức chi tiêu.",
    embedding: [0.1, 0.1, 0.95, 0.2]
  }
];

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  }

  console.log("Running pgvector-and-triage.test.js...");

  await test("searchBankingKb uses live pgvector callback when available", async () => {
    const res = await searchBankingKb({
      query: "phí FX USD",
      k: 2,
      mode: "hybrid",
      embedQuery: async () => [0.95, 0.2, 0.1, 0.1],
      pgVectorQuery: async (vecLit) => {
        assert.ok(vecLit.startsWith("[0.95"));
        return [
          {
            chunk_id: "fx:s1",
            doc_id: "01_fx_fees",
            title: "Biểu phí FX",
            section: "USD",
            category: "fx_policy",
            content: "Phí 0.35%",
            score: 0.032,
            vector_rank: 1,
            fts_rank: 1
          }
        ];
      }
    });
    assert.equal(res.backend, "pgvector_postgres");
    assert.equal(res.hits.length, 1);
    assert.equal(res.hits[0].chunk_id, "fx:s1");
  });

  await test("searchBankingKb falls back cleanly to local vector + FTS RRF when PG fails", async () => {
    const res = await searchBankingKb({
      query: "khóa thẻ giao dịch bất thường",
      k: 2,
      mode: "hybrid",
      embedQuery: async () => [0.1, 0.98, 0.1, 0.1],
      pgVectorQuery: async () => {
        throw new Error("DB paused");
      },
      localChunks: SAMPLE_CHUNKS
    });
    assert.equal(res.backend, "local_vector_fallback");
    assert.equal(res.hits[0].chunk_id, "card:s1");
    assert.equal(res.hits[0].ref, 1);
  });

  await test("runAnomalyTriage produces structured report, redacts PII, and registers PENDING HITL actions", async () => {
    const store = new HitlActionStore();
    const res = await runAnomalyTriage({
      userId: "user_demo_1",
      alert: {
        transaction_id: "tx_999",
        category: "TRAVEL",
        amount: 35000000,
        currency: "VND",
        severity: "HIGH",
        anomaly_score: 0.94,
        description: "Card 4532 1234 5678 9012 charged at 02:15 AM"
      },
      hitlStore: store,
      kbSearch: async () => ({
        backend: "local_vector_fallback",
        hits: [
          {
            ref: 1,
            chunk_id: "card:s1",
            doc_id: "02_card_sop",
            title: "Quy trình khóa thẻ",
            section: "Khóa thẻ tạm thời",
            category: "card_rules",
            score: 0.9,
            snippet: "Đề xuất khóa tạm thẻ và chờ xác nhận khách hàng.",
            vector_rank: 1,
            fts_rank: 1
          }
        ]
      }),
      synthesizer: async ({ prompt }) => {
        // Ensure raw card number NEVER leaked into prompt sent to LLM
        assert.ok(!prompt.includes("4532 1234 5678 9012"));
        assert.ok(prompt.includes("<CARD_1>"));
        return {
          model: "scripted-triage",
          totalTokens: 320,
          report: {
            risk_level: "HIGH",
            summary: "Giao dịch 35,000,000 VND lúc 02:15 AM có điểm bất thường 0.94 theo Isolation Forest.",
            evidence: [
              { metric: "amount", observed: "35,000,000 VND", baseline: "2,500,000 VND", note: "14x baseline" }
            ],
            policy_refs: [1],
            recommended_actions: [
              {
                action_type: "FREEZE_CARD",
                target_id: "card_primary",
                reason: "Tạm khóa thẻ chờ khách hàng xác nhận giao dịch 02:15 AM."
              }
            ]
          }
        };
      }
    });

    assert.equal(res.ok, true);
    assert.equal(res.pii_redacted_count, 1);
    assert.equal(res.report.risk_level, "HIGH");
    assert.equal(res.pending_actions.length, 1);
    assert.equal(res.pending_actions[0].status, "PENDING");
    assert.equal(res.pending_actions[0].user_id, "user_demo_1");
    assert.equal(store.listForUser("user_demo_1").length, 1);
  });

  console.log(`pgvector-and-triage.test.js: ${passed} passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
