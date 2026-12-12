const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const path = require("path");
const vm = require("vm");
const app = require("../neoviet360-backend/src/app");

const ROOT = path.resolve(__dirname, "..");

const requestJson = (server, reqPath) =>
  new Promise((resolve, reject) => {
    const { port } = server.address();
    http
      .get(`http://127.0.0.1:${port}${reqPath}`, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(body) });
          } catch (err) {
            reject(new Error(`Invalid JSON for ${reqPath}: ${body.slice(0, 200)}`));
          }
        });
      })
      .on("error", reject);
  });

describe("Sparkov Card-Fraud Registry API & Insights UI Panel", () => {
  it("exposes held-out Sparkov metrics from models/model_registry.json on dashboard and anomalies endpoints", async () => {
    const originalDbUrl = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    try {
      const reg = JSON.parse(fs.readFileSync(path.join(ROOT, "models/model_registry.json"), "utf8"));
      const expected = reg.models && reg.models.card_fraud_sparkov;
      assert.ok(expected, "models/model_registry.json must contain models.card_fraud_sparkov");

      for (const ep of ["/api/analytics/dashboard", "/api/analytics/anomalies"]) {
        const { status, json } = await requestJson(server, ep);
        assert.strictEqual(status, 200);
        assert.strictEqual(json.ok, true);
        const cf = json.data.card_fraud_sparkov;
        assert.ok(cf && typeof cf === "object", `${ep} must expose card_fraud_sparkov`);
        assert.strictEqual(cf.evaluation_split, "test");
        assert.strictEqual(cf.test_metrics.pr_auc, expected.test_metrics.pr_auc);
        assert.strictEqual(cf.test_metrics.roc_auc, expected.test_metrics.roc_auc);
        assert.strictEqual(cf.test_metrics.precision_at_100, expected.test_metrics.precision_at_100);
        assert.ok(Array.isArray(cf.model_comparison_test) && cf.model_comparison_test.length >= 3);
      }
    } finally {
      if (originalDbUrl !== undefined) process.env.DATABASE_URL = originalDbUrl;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("wires the clearly labelled Sparkov card-fraud panel into pages/InsightsPage.js", () => {
    const src = fs.readFileSync(path.join(ROOT, "pages/InsightsPage.js"), "utf8");
    assert.ok(
      src.includes("Mô hình gian lận thẻ (dữ liệu mô phỏng Sparkov)"),
      "InsightsPage.js must contain the exact Sparkov panel title"
    );
    assert.ok(
      src.includes("card_fraud_sparkov"),
      "InsightsPage.js must read card_fraud_sparkov metrics from registry/API"
    );
    assert.ok(
      src.includes("models/model_registry.json"),
      "InsightsPage.js must fall back to ./models/model_registry.json in static mode"
    );
    assert.ok(
      /PR-AUC/.test(src) && /ROC-AUC/.test(src) && /Precision@100/.test(src),
      "InsightsPage.js Sparkov panel must display PR-AUC, ROC-AUC, and Precision@100"
    );
  });

  it("packages models/model_registry.json in vercel.json api/index.js includeFiles", () => {
    const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
    const includeFiles =
      vercelCfg &&
      vercelCfg.functions &&
      vercelCfg.functions["api/index.js"] &&
      vercelCfg.functions["api/index.js"].includeFiles;
    assert.strictEqual(typeof includeFiles, "string", "vercel.json must configure functions['api/index.js'].includeFiles");
    const entries = includeFiles.replace(/^\{|\}$/g, "").split(",").map((s) => s.trim());
    assert.ok(
      entries.includes("models/model_registry.json"),
      `vercel.json includeFiles must include models/model_registry.json (got: ${includeFiles})`
    );
  });

  it("InsightsPage.loadData() falls back to ./models/model_registry.json when API returns null or missing card_fraud_sparkov", async () => {
    const src = fs.readFileSync(path.join(ROOT, "pages/InsightsPage.js"), "utf8");
    const registryMock = {
      models: {
        card_fraud_sparkov: {
          evaluation_split: "test",
          test_metrics: { pr_auc: 0.9663, roc_auc: 0.9996, precision_at_100: 1.0 }
        }
      }
    };

    const loadWithMockFetch = async (apiPayload) => {
      const requestedUrls = [];
      const mockFetch = async (url) => {
        requestedUrls.push(url);
        if (url === "/api/analytics/dashboard") {
          return { ok: true, text: async () => JSON.stringify(apiPayload) };
        }
        if (url === "./models/model_registry.json") {
          return { ok: true, text: async () => JSON.stringify(registryMock) };
        }
        return { ok: false, text: async () => "" };
      };
      const sandbox = {
        window: {},
        fetch: mockFetch,
        AbortController,
        setTimeout,
        clearTimeout,
        console
      };
      vm.runInNewContext(`${src}\nthis.InsightsPage = InsightsPage;`, sandbox);
      const data = JSON.parse(JSON.stringify(await sandbox.InsightsPage.loadData()));
      return { data, source: sandbox.InsightsPage._source, requestedUrls };
    };

    // Case 1: API succeeds with card_fraud_sparkov: null (e.g. standalone Render backend without repo-root models/)
    const resNull = await loadWithMockFetch({
      ok: true,
      source: "star_schema_snapshot",
      data: { summary: {}, card_fraud_sparkov: null }
    });
    assert.strictEqual(resNull.source, "star_schema_snapshot");
    assert.ok(resNull.requestedUrls.includes("./models/model_registry.json"), "must fetch ./models/model_registry.json when API card_fraud_sparkov is null");
    assert.deepStrictEqual(resNull.data.card_fraud_sparkov, registryMock.models.card_fraud_sparkov);

    // Case 2: API succeeds with card_fraud_sparkov omitted
    const resMissing = await loadWithMockFetch({
      ok: true,
      source: "star_schema_snapshot",
      data: { summary: {} }
    });
    assert.ok(resMissing.requestedUrls.includes("./models/model_registry.json"), "must fetch ./models/model_registry.json when API card_fraud_sparkov is missing");
    assert.deepStrictEqual(resMissing.data.card_fraud_sparkov, registryMock.models.card_fraud_sparkov);

    // Case 3: API already includes card_fraud_sparkov -> no redundant registry fetch
    const inlineSparkov = {
      evaluation_split: "test",
      test_metrics: { pr_auc: 0.95, roc_auc: 0.99, precision_at_100: 1.0 }
    };
    const resInline = await loadWithMockFetch({
      ok: true,
      source: "star_schema_snapshot",
      data: { summary: {}, card_fraud_sparkov: inlineSparkov }
    });
    assert.ok(!resInline.requestedUrls.includes("./models/model_registry.json"), "must not fetch ./models/model_registry.json when API already provides card_fraud_sparkov");
    assert.deepStrictEqual(resInline.data.card_fraud_sparkov, inlineSparkov);
  });
});
