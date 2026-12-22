const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const axios = require("axios");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-creds-cfg";

const REPO_ROOT = path.resolve(__dirname, "..", "..");

describe("Admin Credentials, Seed, Rotation Script & Config Hardening", () => {
  it("pre-filled admin credentials fall back only to mock sessions that admin-only routes reject", () => {
    const loginPage = fs.readFileSync(path.join(REPO_ROOT, "pages", "LoginPage.js"), "utf8");
    const authJs = fs.readFileSync(path.join(REPO_ROOT, "utils", "auth.js"), "utf8");
    const dbHealthJs = fs.readFileSync(
      path.join(REPO_ROOT, "neoviet360-backend", "src", "utils", "dbHealth.js"),
      "utf8"
    );

    // The admin pair is pre-filled on purpose (owner decision 2026-12-22). Its offline copies must stay mock
    // sessions, and admin-only handlers must refuse mock sessions, so the public pair grants no admin power
    // while the database is down.
    assert.match(loginPage, /id="login-username" value="admin@neoviet360\.vn"/);
    assert.match(authJs, /'admin@neoviet360\.vn': \{[\s\S]*?mock: true/);
    assert.match(dbHealthJs, /email: "admin@neoviet360\.vn",[\s\S]*?mock: true/);
    const aiCtrl = fs.readFileSync(
      path.join(REPO_ROOT, "neoviet360-backend", "src", "controllers", "ai.controller.js"),
      "utf8"
    );
    assert.match(aiCtrl, /email !== adminEmail \|\| req\.user\?\.mock/, "admin-only routes must reject mock sessions");
  });

  it("seed.js refuses to seed an admin without ADMIN_EMAIL and ADMIN_PASSWORD env vars", async () => {
    const seedMod = require("../../neoviet360-backend/prisma/seed");
    assert.equal(typeof seedMod.seedDatabase, "function", "seed.js must export seedDatabase");

    let upsertCalled = false;
    const mockPrisma = {
      user: {
        findUnique: async () => null,
        upsert: async () => {
          upsertCalled = true;
          return { id: "u1" };
        }
      }
    };

    await assert.rejects(
      () => seedMod.seedDatabase({ prismaClient: mockPrisma, env: {} }),
      /ADMIN_EMAIL|ADMIN_PASSWORD/i
    );
    assert.equal(upsertCalled, false);

    await assert.rejects(
      () => seedMod.seedDatabase({ prismaClient: mockPrisma, env: { ADMIN_EMAIL: "admin@neoviet360.vn" } }),
      /ADMIN_PASSWORD/i
    );
    assert.equal(upsertCalled, false);
  });

  it("scripts/rotate-admin-password.js validates env vars and hashes new password with bcrypt", async () => {
    const scriptPath = path.join(REPO_ROOT, "scripts", "rotate-admin-password.js");
    assert.equal(fs.existsSync(scriptPath), true, "scripts/rotate-admin-password.js must exist");

    const { rotateAdminPassword } = require("../../scripts/rotate-admin-password");
    assert.equal(typeof rotateAdminPassword, "function");

    await assert.rejects(
      () => rotateAdminPassword({ prismaClient: {}, env: {} }),
      /ADMIN_EMAIL|ADMIN_NEW_PASSWORD/i
    );

    let updatedRecord = null;
    const mockPrisma = {
      user: {
        findUnique: async ({ where }) =>
          where.email === "admin@neoviet360.vn" ? { id: "admin-1", email: "admin@neoviet360.vn" } : null,
        update: async ({ where, data }) => {
          updatedRecord = { where, data };
          return { id: "admin-1", email: where.email };
        }
      }
    };

    const newPwd = "Rotate-Admin-Str0ng!2026";
    const result = await rotateAdminPassword({
      prismaClient: mockPrisma,
      env: { ADMIN_EMAIL: "admin@neoviet360.vn", ADMIN_NEW_PASSWORD: newPwd }
    });

    assert.equal(result.email, "admin@neoviet360.vn");
    assert.ok(updatedRecord && updatedRecord.data.passwordHash);
    assert.notEqual(updatedRecord.data.passwordHash, newPwd);
    assert.equal(await bcrypt.compare(newPwd, updatedRecord.data.passwordHash), true);
  });

  it("/api/chat uses GEMINI_MODEL env var and defaults to the same default model as neoviet360-ai", async () => {
    const { DEFAULT_GEMINI_MODELS } = require("../../neoviet360-ai/dist/config");
    const externalCtrl = require("../../neoviet360-backend/src/controllers/external.controller");
    const dbHealth = require("../../neoviet360-backend/src/utils/dbHealth");

    const savedPost = axios.post;
    const savedKey = process.env.GEMINI_API_KEY;
    const savedModel = process.env.GEMINI_MODEL;
    const calledUrls = [];

    try {
      process.env.GEMINI_API_KEY = "dummy-test-key";
      delete process.env.GEMINI_MODEL;
      axios.post = async (url) => {
        calledUrls.push(url);
        return { data: { candidates: [{ content: { parts: [{ text: "ok" }] } }] } };
      };

      const runChat = async () => {
        const resBody = {};
        const req = { userId: "mock-002", user: { ...dbHealth.DEMO_USER, mock: true }, body: { message: "hi" } };
        const res = {
          json(payload) {
            resBody.payload = payload;
          }
        };
        await externalCtrl.chat(req, res, (err) => {
          if (err) throw err;
        });
        return resBody.payload;
      };

      await runChat();
      assert.ok(
        calledUrls[0].includes(`/models/${DEFAULT_GEMINI_MODELS[0]}:generateContent`),
        `Expected default model ${DEFAULT_GEMINI_MODELS[0]}, got URL: ${calledUrls[0]}`
      );

      process.env.GEMINI_MODEL = "gemini-custom-test-model";
      await runChat();
      assert.ok(
        calledUrls[1].includes("/models/gemini-custom-test-model:generateContent"),
        `Expected env GEMINI_MODEL, got URL: ${calledUrls[1]}`
      );
    } finally {
      axios.post = savedPost;
      if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = savedKey;
      if (savedModel === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = savedModel;
    }
  });

  it("DB health probe default timeout is 8000ms and CI uses Node 22 with npm test", () => {
    const dbHealth = require("../../neoviet360-backend/src/utils/dbHealth");
    assert.equal(dbHealth.DEFAULT_DB_HEALTH_TIMEOUT_MS, 8000);

    const authCtrlSrc = fs.readFileSync(
      path.join(REPO_ROOT, "neoviet360-backend", "src", "controllers", "auth.controller.js"),
      "utf8"
    );
    assert.equal(authCtrlSrc.includes("timeoutMs: 2500"), false, "auth.controller must not override timeout to 2500ms");

    const ciYml = fs.readFileSync(path.join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf8");
    assert.match(ciYml, /node-version:\s*['"]?22['"]?/);
    assert.match(ciYml, /npm test/);
  });

  it("bootstrapKbHandler returns 403 for admin@neoviet360.vn when ADMIN_EMAIL is unset or set to another address", async () => {
    const aiCtrl = require("../../neoviet360-backend/src/controllers/ai.controller");
    const prisma = require("../../neoviet360-backend/src/config/prisma");

    const savedAdminEmail = process.env.ADMIN_EMAIL;
    const savedQueryRaw = prisma.$queryRaw;
    let dbProbeCount = 0;

    prisma.$queryRaw = async () => {
      dbProbeCount += 1;
      throw new Error("DB should not be queried for unauthorized bootstrap requests");
    };

    const callBootstrap = async (user) => {
      let statusCode = null;
      let payload = null;
      const req = { user, body: {} };
      const res = {
        status(code) {
          statusCode = code;
          return this;
        },
        json(body) {
          payload = body;
          return this;
        }
      };
      await aiCtrl.bootstrapKbHandler(req, res);
      return { statusCode, payload };
    };

    try {
      // 1. ADMIN_EMAIL unset -> always 403 for admin@neoviet360.vn (and empty email)
      delete process.env.ADMIN_EMAIL;
      const resUnset = await callBootstrap({ id: "admin-1", email: "admin@neoviet360.vn", mock: false });
      assert.equal(resUnset.statusCode, 403);
      assert.equal(resUnset.payload?.ok, false);

      const resEmpty = await callBootstrap({ id: "u-empty", email: "", mock: false });
      assert.equal(resEmpty.statusCode, 403);
      assert.equal(resEmpty.payload?.ok, false);

      // 2. ADMIN_EMAIL set to another address -> 403 for admin@neoviet360.vn
      process.env.ADMIN_EMAIL = "ops-admin@example.com";
      const resOther = await callBootstrap({ id: "admin-1", email: "admin@neoviet360.vn", mock: false });
      assert.equal(resOther.statusCode, 403);
      assert.equal(resOther.payload?.ok, false);

      assert.equal(dbProbeCount, 0, "Unauthorized bootstrap requests must fail before probing DB");
    } finally {
      prisma.$queryRaw = savedQueryRaw;
      if (savedAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
      else process.env.ADMIN_EMAIL = savedAdminEmail;
    }
  });
});
