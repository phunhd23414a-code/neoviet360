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

assert.ok(loginEmailMatch && loginPasswordMatch, "Expected demo login defaults in pages/LoginPage.js");

const loginEmail = loginEmailMatch[1];
const loginPassword = loginPasswordMatch[1];

// 1. Login page must NEVER prefill admin credentials; only the non-admin demo user is allowed.
assert.notEqual(loginEmail, "admin@neoviet360.vn", "Login page must not prefill admin account");
assert.equal(loginEmail, "demo@neoviet360.vn", "Login page should prefill the read-only demo user");
assert.equal(DEMO_PASSWORDS[loginEmail], loginPassword, "Prefilled demo credentials must match backend DEMO_PASSWORDS");

// 2. Seed script must read ADMIN_EMAIL and ADMIN_PASSWORD from env (never hardcode admin credentials).
assert.match(seedContent, /ADMIN_EMAIL/, "seed.js must read ADMIN_EMAIL from env");
assert.match(seedContent, /ADMIN_PASSWORD/, "seed.js must read ADMIN_PASSWORD from env");
assert.equal(seedContent.includes("admin@neoviet360.vn"), false, "seed.js must not hardcode admin email");

console.log("Default demo login credentials verified and no hardcoded admin credentials present.");
process.exit(0);
