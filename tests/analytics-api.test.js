const assert = require("assert");
const http = require("http");
const app = require("../neoviet360-backend/src/app");

const requestJson = (server, path) =>
  new Promise((resolve, reject) => {
    const { port } = server.address();
    http
      .get(`http://127.0.0.1:${port}${path}`, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(body) });
          } catch (err) {
            reject(new Error(`Invalid JSON for ${path}: ${body.slice(0, 200)}`));
          }
        });
      })
      .on("error", reject);
  });

(async () => {
  const originalDbUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });

  try {
    const endpoints = [
      "/api/analytics/dashboard",
      "/api/analytics/summary",
      "/api/analytics/monthly-spending",
      "/api/analytics/category-breakdown",
      "/api/analytics/cashflow",
      "/api/analytics/cohort-retention",
      "/api/analytics/anomalies?limit=10&severity=HIGH",
      "/api/analytics/forecast",
      "/api/analytics/user-segments"
    ];

    for (const ep of endpoints) {
      const { status, json } = await requestJson(server, ep);
      assert.strictEqual(status, 200, `${ep} should return 200`);
      assert.strictEqual(json.ok, true, `${ep} should return ok: true`);
      assert.ok(json.data && typeof json.data === "object", `${ep} should return data object`);
    }

    const summary = (await requestJson(server, "/api/analytics/summary")).json.data;
    assert.ok(summary.row_counts.transactions >= 50000, "should have 50K+ transactions");
    assert.strictEqual(summary.data_quality.score_pct, 100, "DQ score should be 100%");
    assert.ok(summary.business_insights.length >= 5, "should include executive insights");

    const anomalies = (await requestJson(server, "/api/analytics/anomalies?limit=5&severity=HIGH")).json.data.anomalies;
    assert.ok(anomalies.top_alerts.length > 0 && anomalies.top_alerts.length <= 5, "anomaly filter should limit alerts");
    assert.ok(anomalies.top_alerts.every((a) => a.severity === "HIGH"), "severity filter should match HIGH");

    const forecast = (await requestJson(server, "/api/analytics/forecast")).json.data.forecast;
    assert.ok(forecast.model_comparison.length >= 4, "should benchmark baselines + ML models");
    assert.ok(forecast.history_and_forecast.some((p) => p.is_forecast), "should contain forecast horizon");

    const segments = (await requestJson(server, "/api/analytics/user-segments")).json.data.user_segments;
    assert.strictEqual(segments.segments.length, 4, "should expose 4 K-Means customer personas");

    console.log("PASS: analytics-api.test.js (all 9 /api/analytics/* endpoints verified)");
  } finally {
    if (originalDbUrl !== undefined) process.env.DATABASE_URL = originalDbUrl;
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
