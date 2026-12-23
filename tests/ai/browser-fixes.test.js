// What the staff assistant is told and what it may offer: names of budgets, simulated alerts, times, noise, the biometric rule.
const assert = require("node:assert/strict");
process.env.AI_LOG_SILENT = "1";

const { loadLocalKbIndex, searchBankingKb } = require("../../neoviet360-ai/dist/rag/pgvectorRetriever");
const { asksAboutBiometricTransfer, BIOMETRIC_TRANSFER_RULE, ruleSources } = require("../../neoviet360-ai/dist/rag/keyRules");
const { runAnomalyTriage, withLocalTimes } = require("../../neoviet360-ai/dist/triage/triageAgent");
const { createActionValidator, simulatedAlertValidator } = require("../../neoviet360-backend/src/utils/aiActions");

(async () => {
  // Budgets are found by code, Vietnamese name with or without accents, and other usual names.
  const validate = createActionValidator({ userId: "u1", demo: true });
  for (const target of ["FOOD", "Ăn uống", "an uong", "food"]) {
    const res = await validate({ actionType: "LOWER_BUDGET_LIMIT", targetId: target, params: { limitAmount: 1000000 } });
    assert.equal(res.ok, true, target);
    assert.equal(res.targetId, "FOOD");
    assert.equal(res.params.label, "Ăn uống");
  }
  const none = await validate({ actionType: "LOWER_BUDGET_LIMIT", targetId: "Giáo dục", params: { limitAmount: 1000000 } });
  assert.equal(none.ok, false);
  assert.match(none.message, /Giáo dục/);
  assert.ok(none.options.every((o) => !/[A-Z]{4,}/.test(o.label)), "options use Vietnamese names");

  // An alert of a simulated user: advice, never a button that locks the card of the person asking.
  let prompt = "";
  const triage = await runAnomalyTriage({
    userId: "u1",
    alert: { category: "FOOD_DINING", timestamp: "2025-09-10T02:18:48+00:00", reason_vi: "Phát sinh lúc nửa đêm (02:00 UTC)" },
    validateAction: async (action) => simulatedAlertValidator(action),
    kbSearch: async () => ({ hits: [], backend: "local_fts_fallback" }),
    synthesizer: async (input) => {
      prompt = input.prompt;
      return {
        model: "stub", totalTokens: 1,
        report: {
          risk_level: "HIGH", summary: "Lạ", evidence: [], policy_refs: [],
          recommended_actions: [{ action_type: "FREEZE_CARD", target_id: "x", reason: "r" }, { action_type: "NOTIFY_USER", target_id: "x", reason: "r" }]
        }
      };
    }
  });
  assert.deepEqual(triage.pending_actions.map((a) => a.action_type), ["NOTIFY_USER"]);
  assert.match(triage.skipped_actions[0].message, /người dùng mô phỏng/);
  assert.ok(!/UTC|\+00:00/.test(prompt), "the wrong time zone never reaches the model");
  assert.ok(prompt.includes("2025-09-10T02:18:48") && prompt.includes("(02:00)"));
  assert.deepEqual(withLocalTimes({ a: 1, t: "2025-09-10T02:18:48Z" }), { a: 1, t: "2025-09-10T02:18:48" });

  // Typed noise finds nothing, in every mode and with or without the vector database; real questions still do.
  const chunks = loadLocalKbIndex();
  const noise = Array.from({ length: 768 }, (_, i) => ((i % 7) - 3) / 60);
  let asked = 0;
  for (const query of ["zzzqqq xyzxyz", "asdfgh"]) {
    for (const mode of ["hybrid", "vector", "fts"]) {
      const res = await searchBankingKb({ query, mode, k: 5, embedQuery: async () => noise, pgVectorQuery: async () => { asked += 1; return []; } });
      assert.equal(res.hits.length, 0, `${query} ${mode}`);
    }
  }
  assert.equal(asked, 0);
  assert.equal((await searchBankingKb({ query: "zzzqqq", mode: "vector", k: 3, embedQuery: async () => null })).hits.length, 0);
  assert.ok((await searchBankingKb({ query: "khóa thẻ khẩn cấp", mode: "fts", k: 3 })).hits.length > 0);
  // A question in other words than the corpus passes when its meaning is close.
  assert.ok((await searchBankingKb({ query: "qwertyish", mode: "vector", k: 1, embedQuery: async () => [...chunks[0].embedding] })).hits.length === 1);

  // The written-out biometric rule says what the tables of the circular say.
  const text = (id) => chunks.find((c) => c.chunk_id === id).content.replace(/\s+/g, " ");
  const groups = `${text("tt50_2024:phu_luc_1:p2")} ${text("tt50_2024:phu_luc_1:p3")}`;
  assert.ok(groups.includes("(i) G ≤ 10 triệu VND. (ii) G + Tksth ≤ 20 triệu VND."));
  assert.ok(groups.includes("(ii) G + Tksth > 20 triệu VND."));
  const confirm = text("tt50_2024:phu_luc_2:p1");
  assert.match(confirm, /Giao dịch loại B - SMS OTP/);
  assert.match(confirm, /Giao dịch loại C - OTP[^;]*- Và kết hợp khớp đúng thông tin sinh trắc học/);
  assert.match(confirm, /Giao dịch loại D - Soft OTP[^;]*- Và kết hợp khớp đúng thông tin sinh trắc học/);
  assert.match(BIOMETRIC_TRANSFER_RULE, /10 triệu VND trở xuống VÀ tổng trong ngày từ 20 triệu VND/);
  assert.ok(asksAboutBiometricTransfer("Chuyển 5 triệu có cần xác thực khuôn mặt không?"));
  assert.ok(!asksAboutBiometricTransfer("Phí chuyển tiền ra nước ngoài?"));
  const sources = ruleSources([{ chunk_id: "tt50_2024:phu_luc_1:p1" }]);
  assert.deepEqual(sources.map((s) => [s.ref, s.chunk_id]), [[2, "tt50_2024:phu_luc_2:p1"]]);

  console.log("browser-fixes.test.js: PASS");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
