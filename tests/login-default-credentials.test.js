const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DEMO_PASSWORDS } = require("../neoviet360-backend/src/utils/dbHealth");

const loginPagePath = path.join(__dirname, "..", "pages", "LoginPage.js");
const seedPath = path.join(__dirname, "..", "neoviet360-backend", "prisma", "seed.js");

const loginPageContent = fs.readFileSync(loginPagePath, "utf8");
const seedContent = fs.readFileSync(seedPath, "utf8");

const loginEmailMatch = loginPageContent.match(/id="login-username"\s+value="([^"]+)"/);
const loginPasswordMatch = loginPageContent.match(/id="login-password"\s+value="([^"]+)"/);

assert.ok(loginEmailMatch && loginPasswordMatch, "Expected login defaults in pages/LoginPage.js");

const loginEmail = loginEmailMatch[1];
const loginPassword = loginPasswordMatch[1];

// 1. Login page pre-fills the admin account (owner decision 2026-12-22): live session when the database is up,
//    demo fallback only when it is down, so the prefilled pair must also be a backend demo credential.
assert.equal(loginEmail, "admin@neoviet360.vn", "Login page should prefill the admin account");
assert.equal(DEMO_PASSWORDS[loginEmail], loginPassword, "Prefilled credentials must match backend DEMO_PASSWORDS (DB-down fallback)");
assert.ok(DEMO_PASSWORDS["demo@neoviet360.vn"], "The separate demo account must stay available");

// Account picker: every card must carry a pair the backend accepts, and the admin card is the default.
const cards = [...loginPageContent.matchAll(/data-login-account data-email="([^"]+)" data-password="([^"]+)" aria-pressed="(true|false)"/g)];
assert.deepEqual(cards.map((c) => c[1]), ["admin@neoviet360.vn", "demo@neoviet360.vn"]);
for (const [, email, password] of cards) {
  assert.equal(DEMO_PASSWORDS[email], password, `Card for ${email} must match backend DEMO_PASSWORDS`);
}
assert.deepEqual(cards.map((c) => c[3]), ["true", "false"], "Admin card is selected by default");

// 2. Seed script must read ADMIN_EMAIL and ADMIN_PASSWORD from env (never hardcode admin credentials).
assert.match(seedContent, /ADMIN_EMAIL/, "seed.js must read ADMIN_EMAIL from env");
assert.match(seedContent, /ADMIN_PASSWORD/, "seed.js must read ADMIN_PASSWORD from env");
assert.equal(seedContent.includes("admin@neoviet360.vn"), false, "seed.js must not hardcode admin email");

console.log("Prefilled admin login verified (demo fallback) and seed admin credentials come from env.");
process.exit(0);
