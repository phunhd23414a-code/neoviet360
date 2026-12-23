#!/usr/bin/env node
/**
 * Build the static frontend into dist/ so Vercel serves ONLY frontend assets.
 * Backend code (api/, neoviet360-backend/, src/, tests/, .env, ...) must never
 * land in dist/, otherwise Vercel serves raw source instead of running the
 * serverless function.
 */
const fs = require("fs");
const path = require("path");
const { buildWorker } = require("./sw-assets");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

const ROOT_FILES = ["index.html", "404.html", "config.js", "manifest.json", "robots.txt", "sitemap.xml", "favicon.ico"];
const DIRS = [
  "styles",
  "utils",
  "components",
  "banking",
  "payment",
  "global",
  "ecosystem",
  "profile",
  "pages",
  "public",
];
const EXTRA_FILES = ["analytics/spending.js", "models/model_registry.json"];

const copied = { files: [], dirs: [], skipped: [] };

function copyFile(rel) {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) {
    copied.skipped.push(rel);
    return;
  }
  const dest = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  copied.files.push(rel);
}

function copyDir(rel) {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) {
    copied.skipped.push(rel + "/");
    return;
  }
  fs.cpSync(src, path.join(DIST, rel), { recursive: true });
  copied.dirs.push(rel + "/");
}

// 1. Clean dist/
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 2. Root files, frontend folders, single analytics file
ROOT_FILES.forEach(copyFile);
DIRS.forEach(copyDir);
EXTRA_FILES.forEach(copyFile);

// 3. data/*.json (top-level only; skips data/generated/ and data/external/)
const dataDir = path.join(ROOT, "data");
if (fs.existsSync(dataDir)) {
  fs.readdirSync(dataDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".json"))
    .forEach((e) => copyFile(path.posix.join("data", e.name)));
}

// 4. Service worker, with the list of files it keeps and a cache name of this build
fs.writeFileSync(path.join(DIST, "sw.js"), buildWorker());

// 5. Summary
console.log("[build-static] Output: " + path.relative(ROOT, DIST) + "/");
console.log("[build-static] Directories (" + copied.dirs.length + "): " + copied.dirs.join(", "));
console.log("[build-static] Files (" + copied.files.length + "): " + copied.files.join(", "));
if (copied.skipped.length) {
  console.warn("[build-static] Missing (skipped): " + copied.skipped.join(", "));
}

// 6. Verify
const errors = [];
["index.html", "404.html", "sw.js", "styles/tailwind.css", "data/analytics_snapshot.json"].forEach((rel) => {
  if (!fs.existsSync(path.join(DIST, rel))) errors.push("missing dist/" + rel);
});
["api", "neoviet360-backend", "src", "tests", ".env", ".git", "node_modules"].forEach((rel) => {
  if (fs.existsSync(path.join(DIST, rel))) errors.push("forbidden path present: dist/" + rel);
});

if (errors.length) {
  console.error("[build-static] FAILED:\n  - " + errors.join("\n  - "));
  process.exit(1);
}
console.log("[build-static] OK: dist/index.html + dist/styles/tailwind.css + dist/data/analytics_snapshot.json present, dist/api absent.");
