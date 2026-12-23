// The keep-alive job must fail when the site is down, and use the wake route that exists.
const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const yml = fs.readFileSync(path.join(__dirname, "../.github/workflows/keep-alive-supabase.yml"), "utf8").replace(/\r\n/g, "\n");
const script = yml.split("        run: |\n")[1].replace(/^ {10}/gm, "");
const hasBash = process.platform !== "win32" && spawnSync("bash", ["-c", "command -v jq"]).status === 0;

/** Runs the real script with a fake curl: `states` are the health answers in order ("" = no answer). */
function run(states) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nv-keepalive-"));
  fs.writeFileSync(path.join(dir, "states"), `${states.join("\n")}\n`);
  fs.writeFileSync(path.join(dir, "curl"), `#!/bin/bash
echo "$*" >> "${dir}/log"
[[ "$*" == */api/health ]] || exit 0
state="$(head -n 1 "${dir}/states")"; [ "$(wc -l < "${dir}/states")" -gt 1 ] && sed -i 1d "${dir}/states"
[ -n "$state" ] && echo "{\\"db\\":\\"$state\\"}" || exit 22
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "sleep"), "#!/bin/bash\n", { mode: 0o755 });
  const { status } = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, APP_URL: "https://site.example/", SUPABASE_ACCESS_TOKEN: "", SUPABASE_PROJECT_REF: "" } });
  const log = fs.readFileSync(path.join(dir, "log"), "utf8");
  fs.rmSync(dir, { recursive: true, force: true });
  return { status, log };
}

it("asks for health without the ignored parameters and wakes through POST /api/system/wake", () => {
  assert.doesNotMatch(script, /force=|wake=/);
  assert.match(script, /-X POST "\$BASE\/api\/system\/wake"/);
});

it("is green only with a connected database", { skip: !hasBash && "needs bash and jq" }, () => {
  assert.equal(run(["connected"]).status, 0);
  assert.equal(run([""]).status, 1);
  assert.equal(run(["demo_fallback"]).status, 1);
  const woken = run(["demo_fallback", "demo_fallback", "connected"]);
  assert.equal(woken.status, 0);
  assert.match(woken.log, /POST https:\/\/site\.example\/api\/system\/wake/);
});
