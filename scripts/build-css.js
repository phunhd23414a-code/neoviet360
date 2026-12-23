#!/usr/bin/env node
/**
 * Compile Tailwind to styles/tailwind.css (git-ignored, so branches do not conflict on a generated file).
 * Runs after `npm install`, as part of `npm run build`, and by hand: `npm run build:css` (add `-- --watch` while editing).
 */
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
let cli;
try {
  cli = require.resolve("tailwindcss/lib/cli.js", { paths: [ROOT] });
} catch (error) {
  // `npm install --omit=dev` (API only) has no Tailwind and needs no CSS; a real build must fail.
  if (process.env.npm_lifecycle_event !== "postinstall") throw error;
  console.warn("[build-css] tailwindcss is not installed, skipped");
  process.exit(0);
}
const { status } = spawnSync(
  process.execPath,
  [cli, "-c", "tailwind.config.js", "-i", "styles/tailwind.src.css", "-o", "styles/tailwind.css", "--minify", ...process.argv.slice(2)],
  { cwd: ROOT, stdio: "inherit" }
);
process.exitCode = status === null ? 1 : status;
