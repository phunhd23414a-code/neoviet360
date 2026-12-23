/**
 * One text answer from Gemini, from whichever model gives it first.
 * The free models are often overloaded (HTTP 503) or hang, so: a failed model is replaced at once, a slow one
 * gets company after HEDGE_MS, and when all have failed they are tried a second time while there is time left.
 */
const axios = require("axios");

const TOTAL_MS = 22000; // the page waits 27 s, the server function may run 30 s
const HEDGE_MS = 5000;
const SECOND_ROUND_DELAY_MS = 1200;
const MAX_IN_FLIGHT = 2;
// The key is refused: no other model will do better.
const HOPELESS = new Set([401, 403]);

const answerText = (data) =>
  (data?.candidates?.[0]?.content?.parts || []).filter((p) => p && !p.thought && p.text).map((p) => p.text).join("").trim();

/**
 * @param {{models: string[], apiKey: string, buildBody: (model: string) => object, totalMs?: number, hedgeMs?: number, retryDelayMs?: number}} options
 * @returns {Promise<{text: string|null, model: string|null, errors: string[]}>} text is null when no model answered; never rejects
 */
function generateText({ models, apiKey, buildBody, totalMs = TOTAL_MS, hedgeMs = HEDGE_MS, retryDelayMs = SECOND_ROUND_DELAY_MS }) {
  return new Promise((resolve) => {
    const queue = [...models, ...models];
    const abort = new AbortController();
    const errors = [];
    const timers = new Set();
    let next = 0;
    let inFlight = 0;
    let waiting = false;
    let done = false;

    const later = (fn, ms) => {
      const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms);
      timers.add(timer);
    };
    const finish = (text, model) => {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      abort.abort();
      resolve({ text, model, errors });
    };

    const advance = () => {
      if (done) return;
      if (next >= queue.length) {
        if (inFlight === 0 && !waiting) finish(null, null);
        return;
      }
      if (next === models.length && inFlight === 0 && !waiting) {
        waiting = true;
        later(() => { waiting = false; start(); }, retryDelayMs);
        return;
      }
      if (!waiting) start();
    };

    const start = async () => {
      if (done || inFlight >= MAX_IN_FLIGHT || next >= queue.length) return;
      const model = queue[next++];
      inFlight += 1;
      later(() => { if (inFlight < MAX_IN_FLIGHT && !waiting && next < queue.length) start(); }, hedgeMs);
      try {
        const { data } = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          buildBody(model),
          { headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, timeout: totalMs, signal: abort.signal }
        );
        inFlight -= 1;
        const text = answerText(data);
        if (text) return finish(text, model);
        errors.push(`${model}: empty answer`);
      } catch (error) {
        inFlight -= 1;
        if (done) return;
        const status = error.response?.status;
        errors.push(`${model}: ${status ? `HTTP ${status}` : error.code || error.name}`);
        if (HOPELESS.has(status)) return finish(null, null);
      }
      advance();
    };

    later(() => finish(null, null), totalMs);
    start();
  });
}

module.exports = { generateText };
