const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveIssuerConfig, createIssuerClient } = require("../../neoviet360-backend/src/cards/issuerClient");

function capture() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return new Response(JSON.stringify({ rrn: "R", stan: "000001", state: "unknown" }), { status: 200 });
  };
  return { calls, fetchImpl };
}

test("the simulator token is read from ISO8583_SIM_TOKEN and sent as a bearer token", async () => {
  const token = ["sim", "token", "x".repeat(20)].join("-");
  const cfg = resolveIssuerConfig({ ISO8583_SIM_URL: "https://sim.example", ISO8583_SIM_TOKEN: ` ${token} ` });
  assert.equal(cfg.token, token);
  const { calls, fetchImpl } = capture();
  const client = createIssuerClient({ config: cfg, fetchImpl });
  await client.status({ rrn: "R", stan: "000001" }).catch(() => {});
  assert.ok(calls.length >= 1);
  assert.equal(calls[0].headers.Authorization, `Bearer ${token}`);
});

test("without a token no Authorization header is sent", async () => {
  const cfg = resolveIssuerConfig({ ISO8583_SIM_URL: "https://sim.example" });
  assert.equal(cfg.token, null);
  const { calls, fetchImpl } = capture();
  const client = createIssuerClient({ config: cfg, fetchImpl });
  await client.status({ rrn: "R", stan: "000001" }).catch(() => {});
  assert.ok(calls.length >= 1);
  assert.equal(calls[0].headers.Authorization, undefined);
});
