// The assistant must answer although single models fail or hang.
const { it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { generateText } = require("../../neoviet360-backend/src/utils/geminiText");

const savedPost = axios.post;
afterEach(() => { axios.post = savedPost; });
const ok = (text) => ({ data: { candidates: [{ content: { parts: [{ text: "thinking", thought: true }, { text }] } }] } });
const http = (status) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });
const run = async (answers, options = {}) => {
  const calls = [];
  axios.post = (url, body, { signal }) => {
    const model = url.match(/models\/([^:]+):/)[1];
    calls.push(model);
    const answer = answers(model, calls.length);
    if (answer === "hang") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  const result = await generateText({ models: ["a", "b", "c"], apiKey: "k", buildBody: (m) => ({ m }), totalMs: 400, hedgeMs: 30, retryDelayMs: 10, ...options });
  return { ...result, calls };
};

it("moves to the next model when one is overloaded, out of quota, missing or empty", async () => {
  for (const bad of [http(503), http(429), http(404), new Error("reset"), ok("")]) {
    const r = await run((m) => (m === "c" ? ok("xin chào") : bad));
    assert.deepEqual([r.text, r.model, r.calls], ["xin chào", "c", ["a", "b", "c"]]);
  }
});

it("does not wait for a model that hangs", async () => {
  const r = await run((m) => (m === "a" ? "hang" : ok("nhanh")));
  assert.deepEqual([r.text, r.model], ["nhanh", "b"]);
});

it("tries everything a second time, then gives up", async () => {
  assert.equal((await run((m, n) => (n > 3 ? ok("lần hai") : http(503)))).text, "lần hai");
  const none = await run(() => http(503));
  assert.equal(none.text, null);
  assert.equal(none.calls.length, 6);
  assert.equal((await run(() => "hang")).text, null);
});

it("stops at once when the key is refused", async () => {
  const r = await run(() => http(403));
  assert.deepEqual([r.text, r.calls.length], [null, 1]);
});
