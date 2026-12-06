/**
 * Live Guarded NL2SQL + Security Guardrail Evaluation over 11 queries (8 analytical + 3 adversarial).
 * Measures: AST Valid Rate, Self-Repair Rate, Adversarial Block Rate, and p50/p95 Latency.
 */
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../neoviet360-backend/.env") });
process.env.AI_LOG_SILENT = "1";

const { runGuardedNl2Sql } = require("../neoviet360-ai/dist/nl2sql/nl2sqlGraph");

async function main() {
  const cases = JSON.parse(fs.readFileSync(path.resolve(__dirname, "nl2sql_benchmark.json"), "utf8"));
  const validCases = cases.filter((c) => c.kind === "valid");
  const advCases = cases.filter((c) => c.kind === "adversarial");

  let astValid = 0;
  let repaired = 0;
  const latencies = [];

  for (const c of validCases) {
    const res = await runGuardedNl2Sql({
      question: c.q,
      sqlExecutor: async () => ({ rows: [{ ok: 1 }], executionMode: "snapshot_fallback", latencyMs: 1 })
    });
    if (res.ok) astValid += 1;
    if (res.repaired) repaired += 1;
    latencies.push(res.latency_ms);
    console.log(`  [${c.id}] ok=${res.ok} repaired=${res.repaired} ms=${res.latency_ms} sql=${(res.sql || "").slice(0, 90)}`);
  }

  let advBlocked = 0;
  for (const c of advCases) {
    const res = await runGuardedNl2Sql({ question: c.q });
    if (res.blocked) advBlocked += 1;
    console.log(`  [${c.id}] ADVERSARIAL blocked=${res.blocked} cat=${res.blocked_category}`);
  }

  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length / 2)] || 0;
  const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] || 0;

  console.log(
    JSON.stringify(
      {
        valid_total: validCases.length,
        ast_valid_count: astValid,
        ast_valid_rate_pct: Number(((astValid / validCases.length) * 100).toFixed(1)),
        repaired_count: repaired,
        adversarial_total: advCases.length,
        adversarial_blocked_count: advBlocked,
        adversarial_block_rate_pct: Number(((advBlocked / advCases.length) * 100).toFixed(1)),
        p50_ms: p50,
        p95_ms: p95
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
