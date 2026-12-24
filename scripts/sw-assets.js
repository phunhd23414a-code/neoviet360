#!/usr/bin/env node
/**
 * The files the service worker keeps for offline use: everything index.html loads, plus the fonts, pictures and demo
 * data those files name. `node scripts/sw-assets.js` rewrites the list in sw.js; the build writes dist/sw.js with a
 * cache name made from the contents, so every deploy that changes a file replaces the cache.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const BLOCK = /const ASSETS = \[[\s\S]*?\];/;
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

function listAssets() {
  const html = read("index.html").replace(/<!--[\s\S]*?-->/g, "");
  const local = (url) => !/^([a-z]+:|\/\/|#)/i.test(url);
  const found = new Set(["index.html"]);
  for (const [, url] of html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)="([^"]+)"/g)) {
    if (local(url)) found.add(path.posix.normalize(url));
  }
  for (const file of [...found]) {
    if (file.endsWith(".css")) {
      for (const [, url] of read(file).matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
        if (local(url)) found.add(path.posix.join(path.posix.dirname(file), url));
      }
    } else if (file.endsWith(".js") && !file.includes("/vendor/")) {
      for (const [, url] of read(file).matchAll(/["'`(]\.?\/?((?:public|data|models)\/[\w./-]+\.(?:svg|png|webp|json|woff2))/g)) found.add(url);
    }
  }
  const missing = [...found].filter((file) => !fs.existsSync(path.join(ROOT, file)));
  if (missing.length) throw new Error(`index.html or a file it loads names missing files: ${missing.join(", ")}`);
  return ["./", ...[...found].sort().map((file) => `./${file}`)];
}

const withAssets = (source, assets) => source.replace(BLOCK, `const ASSETS = [\n${assets.map((a) => `  '${a}'`).join(",\n")}\n];`);

/** sw.js for a deploy: the current list and a cache name that changes with the contents. */
function buildWorker() {
  const assets = listAssets();
  const source = withAssets(read("sw.js"), assets);
  const hash = crypto.createHash("sha256").update(source);
  assets.filter((a) => a !== "./").forEach((a) => hash.update(fs.readFileSync(path.join(ROOT, a))));
  return source.replace(/const CACHE_NAME = '[^']*';/, `const CACHE_NAME = 'neoviet360-${hash.digest("hex").slice(0, 12)}';`);
}

module.exports = { listAssets, buildWorker };

if (require.main === module) {
  fs.writeFileSync(path.join(ROOT, "sw.js"), withAssets(read("sw.js"), listAssets()));
  console.log("[sw-assets] sw.js updated");
}
