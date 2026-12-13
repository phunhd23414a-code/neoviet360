const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeElement(id, initial = {}) {
  const listeners = {};
  const classes = new Set(initial.classes || []);
  const attrs = { ...(initial.attrs || {}) };
  return {
    id,
    value: initial.value ?? "",
    checked: Boolean(initial.checked),
    disabled: false,
    innerHTML: initial.innerHTML ?? "",
    textContent: initial.textContent ?? "",
    focused: false,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c)
    },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => {
      attrs[k] = String(v);
    },
    focus() {
      this.focused = true;
    },
    addEventListener(event, fn) {
      listeners[event] = listeners[event] || [];
      listeners[event].push(fn);
    },
    async trigger(event, evObj = {}) {
      const handlers = listeners[event] || [];
      for (const fn of handlers) {
        await fn({
          preventDefault() {},
          currentTarget: this,
          target: this,
          ...evObj
        });
      }
    }
  };
}

function loadPageInSandbox(relPath, { mode, user, elements = {}, querySelector = null, querySelectorAll = null, apiStub = {} }) {
  const src = read(relPath);
  const byId = new Map(Object.entries(elements));
  const navigated = [];
  const toasts = { success: [], error: [], info: [] };
  const modals = [];
  const container = { innerHTML: "" };

  const sandbox = {
    window: {},
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    lucide: { createIcons: () => {} },
    BackButton: { render: () => '<button id="back-btn">Back</button>' },
    mockDelay: async () => {},
    router: { navigate: (page) => navigated.push(page) },
    Toast: {
      success: (m) => toasts.success.push(m),
      error: (m) => toasts.error.push(m),
      info: (m) => toasts.info.push(m)
    },
    Modal: {
      open: (html) => modals.push(html),
      close: () => {}
    },
    state: {
      accounts: [{ id: "acc-vnd-001", currency: "VND", balance: 5000000 }]
    },
    auth: {
      getConnectionMode: () => mode,
      getUser: () => user
    },
    api: {
      fetchJSON: async () => [{ name: "EVN TP.HCM", category: "Điện", icon: "zap" }],
      accounts: { list: async () => [{ id: "acc-vnd-001", currency: "VND", balance: 5000000 }] },
      billpay: { create: async () => ({ ok: true }) },
      topup: { create: async () => ({ ok: true }) },
      ...apiStub
    },
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelector: querySelector || (() => null),
      querySelectorAll: querySelectorAll || (() => [])
    }
  };
  sandbox.window = sandbox;

  const pageExportName = relPath.includes("bill-pay") ? "BillPayPage" : "TopupPage";
  vm.runInNewContext(`${src}\n;this.__EXPORT__ = ${pageExportName};`, sandbox, { filename: relPath });

  return {
    page: sandbox.__EXPORT__,
    container,
    navigated,
    toasts,
    modals,
    byId
  };
}

describe("Review Finding 5 — PAYMENTS_ENCRYPTION_KEY, JWT_EXPIRES_IN=2h & Deploy Order", () => {
  it("CollectPage operator activation hint uses PAYMENTS_ENCRYPTION_KEY (no stale PAYMENTS_SECRET_ENCRYPTION_KEY)", () => {
    const src = read("pages/CollectPage.js");
    assert.ok(src.includes("PAYMENTS_ENCRYPTION_KEY"), "CollectPage.js must instruct operators to set PAYMENTS_ENCRYPTION_KEY");
    assert.equal(
      src.includes("PAYMENTS_SECRET_ENCRYPTION_KEY"),
      false,
      "CollectPage.js must not reference stale PAYMENTS_SECRET_ENCRYPTION_KEY"
    );
  });

  it("neoviet360-backend/.env.example uses PAYMENTS_ENCRYPTION_KEY placeholder and JWT_EXPIRES_IN=\"2h\"", () => {
    const src = read("neoviet360-backend/.env.example");
    assert.match(src, /^JWT_EXPIRES_IN="2h"$/m, ".env.example must set JWT_EXPIRES_IN=\"2h\"");
    assert.equal(src.includes('JWT_EXPIRES_IN="7d"'), false, ".env.example must not keep stale JWT_EXPIRES_IN=\"7d\"");
    assert.match(
      src,
      /^PAYMENTS_ENCRYPTION_KEY="[^"]*change-me[^"]*"$/m,
      ".env.example must define PAYMENTS_ENCRYPTION_KEY with a placeholder value"
    );
    assert.equal(
      src.includes("PAYMENTS_SECRET_ENCRYPTION_KEY"),
      false,
      ".env.example must not reference stale PAYMENTS_SECRET_ENCRYPTION_KEY"
    );
  });

  it("DEPLOY_STEPS.md documents PAYMENTS_ENCRYPTION_KEY, JWT_EXPIRES_IN=2h, and applying migrations before pushing schema changes", () => {
    const src = read("DEPLOY_STEPS.md");
    assert.ok(src.includes("PAYMENTS_ENCRYPTION_KEY"), "DEPLOY_STEPS.md must document PAYMENTS_ENCRYPTION_KEY");
    assert.match(src, /JWT_EXPIRES_IN.*2h/i, "DEPLOY_STEPS.md must document JWT_EXPIRES_IN=2h");
    assert.equal(
      src.includes("PAYMENTS_SECRET_ENCRYPTION_KEY"),
      false,
      "DEPLOY_STEPS.md must not reference stale PAYMENTS_SECRET_ENCRYPTION_KEY"
    );

    const deploySectionIdx = src.indexOf("## 4.");
    assert.ok(deploySectionIdx !== -1, "DEPLOY_STEPS.md must have section 4");
    const deploySection = src.slice(deploySectionIdx);
    const migrateIdx = deploySection.search(/db:deploy|prisma migrate deploy/i);
    const pushIdx = deploySection.search(/push.*main|nhánh `main`/i);
    assert.ok(migrateIdx !== -1, "DEPLOY_STEPS.md section 4 must include migration step");
    assert.ok(pushIdx !== -1, "DEPLOY_STEPS.md section 4 must include push step");
    assert.ok(
      migrateIdx < pushIdx,
      "DEPLOY_STEPS.md must instruct applying migrations BEFORE pushing schema changes"
    );
  });

  it("docs/PAYMENTS_DESIGN.md and neoviet360-backend/DEPLOYMENT_GUIDE.md use PAYMENTS_ENCRYPTION_KEY and JWT_EXPIRES_IN=2h", () => {
    const designDoc = read("docs/PAYMENTS_DESIGN.md");
    assert.ok(designDoc.includes("PAYMENTS_ENCRYPTION_KEY"), "docs/PAYMENTS_DESIGN.md must reference PAYMENTS_ENCRYPTION_KEY");
    assert.equal(
      designDoc.includes("PAYMENTS_SECRET_ENCRYPTION_KEY"),
      false,
      "docs/PAYMENTS_DESIGN.md must not reference stale PAYMENTS_SECRET_ENCRYPTION_KEY"
    );

    const backendGuide = read("neoviet360-backend/DEPLOYMENT_GUIDE.md");
    assert.ok(backendGuide.includes("PAYMENTS_ENCRYPTION_KEY"), "neoviet360-backend/DEPLOYMENT_GUIDE.md must document PAYMENTS_ENCRYPTION_KEY");
    assert.match(backendGuide, /JWT_EXPIRES_IN\s*=\s*2h/, "neoviet360-backend/DEPLOYMENT_GUIDE.md must use JWT_EXPIRES_IN = 2h");
    assert.equal(
      /JWT_EXPIRES_IN\s*=\s*7d/.test(backendGuide),
      false,
      "neoviet360-backend/DEPLOYMENT_GUIDE.md must not keep stale JWT_EXPIRES_IN = 7d"
    );
  });
});

describe("Review Finding 6 — Legacy BillPay & Topup UI Pages", () => {
  it("bill-pay.js shows a Vietnamese VietQR Thu tiền notice (no fake bill) for real users", async () => {
    const { page, container } = loadPageInSandbox("payment/bill-pay.js", {
      mode: "live",
      user: { id: "user-real-1", email: "real@example.com", phone: "0912345678" }
    });

    await page.render(container);

    assert.match(container.innerHTML, /Thu tiền.*VietQR|VietQR.*Thu tiền/i, "Real users must see guidance to VietQR Thu tiền page");
    assert.ok(container.innerHTML.includes("router.navigate('collect')"), "Notice must provide navigation to collect page");
    assert.equal(container.innerHTML.includes("1.250.000"), false, "Real users must not see hardcoded fake bill 1.250.000");
    assert.equal(container.innerHTML.includes("NỢ CƯỚC CHƯA THANH TOÁN"), false, "Real users must not see fake overdue bill banner");
    assert.equal(container.innerHTML.includes("btn-pay-bill"), false, "Real users must not see legacy 501 submit button");
  });

  it("bill-pay.js keeps the simulated flow with a visible 'Mô phỏng' badge for demo sessions", async () => {
    const billCalls = [];
    const billForm = makeElement("bill-form");
    const searchBtn = makeElement("btn-search-bill");
    const billResult = makeElement("bill-result", { classes: ["hidden"] });
    const customerCodeInput = makeElement("bill-customer-code", { value: "PE999888" });
    const recurringToggle = makeElement("recurring-toggle", { checked: true });
    const payBtn = makeElement("btn-pay-bill");

    const { page, container } = loadPageInSandbox("payment/bill-pay.js", {
      mode: "demo",
      user: { id: "mock-002", email: "demo@neoviet360.vn", phone: "0909123457", mock: true },
      elements: {
        "bill-form": billForm,
        "btn-search-bill": searchBtn,
        "bill-result": billResult,
        "bill-customer-code": customerCodeInput,
        "recurring-toggle": recurringToggle,
        "btn-pay-bill": payBtn
      },
      apiStub: {
        billpay: {
          create: async (payload) => {
            billCalls.push(payload);
            return { status: "PAID", simulated: true };
          }
        }
      }
    });

    await page.render(container);

    assert.ok(container.innerHTML.includes("Mô phỏng"), "Demo bill-pay must display a visible 'Mô phỏng' badge");
    assert.ok(container.innerHTML.includes("data-simulation-badge"), "Demo bill-pay must mark simulation badge");
    assert.ok(container.innerHTML.includes("bill-form"), "Demo bill-pay must keep the simulated flow");

    await billForm.trigger("submit");
    assert.equal(billResult.classList.contains("hidden"), false, "Demo bill search should reveal simulated bill");

    await payBtn.trigger("click");
    assert.equal(billCalls.length, 1);
    assert.equal(billCalls[0].customerCode, "PE999888");
    assert.equal(billCalls[0].recurring, true);
  });

  it("topup.js shows a Vietnamese VietQR Thu tiền notice for real users", () => {
    const { page, container } = loadPageInSandbox("payment/topup.js", {
      mode: "live",
      user: { id: "user-real-1", email: "real@example.com", phone: "0912345678" }
    });

    page.render(container);

    assert.match(container.innerHTML, /Thu tiền.*VietQR|VietQR.*Thu tiền/i, "Real users must see guidance to VietQR Thu tiền page");
    assert.ok(container.innerHTML.includes("router.navigate('collect')"), "Notice must provide navigation to collect page");
    assert.equal(container.innerHTML.includes("btn-submit-topup"), false, "Real users must not see legacy 501 topup submit button");
  });

  it("topup.js keeps simulated flow with visible 'Mô phỏng' badge for demo sessions and submits the text input phone value", async () => {
    const topupCalls = [];
    const phoneInput = makeElement("topup-phone-input", { value: "0988777666" });
    const btnSubmit = makeElement("btn-submit-topup");
    const activeOpt = makeElement("opt-200", { attrs: { "data-amount": "200" } });

    const { page, container } = loadPageInSandbox("payment/topup.js", {
      mode: "demo",
      user: { id: "mock-002", email: "demo@neoviet360.vn", phone: "0909123457", mock: true },
      elements: {
        "topup-phone-input": phoneInput,
        "btn-submit-topup": btnSubmit
      },
      querySelector: (sel) => (sel === ".topup-item.active" ? activeOpt : null),
      querySelectorAll: () => [],
      apiStub: {
        topup: {
          create: async (payload) => {
            topupCalls.push(payload);
            return { status: "SUCCESS", simulated: true };
          }
        }
      }
    });

    page.render(container);

    assert.ok(container.innerHTML.includes("Mô phỏng"), "Demo topup must display a visible 'Mô phỏng' badge");
    assert.ok(container.innerHTML.includes("data-simulation-badge"), "Demo topup must mark simulation badge");
    assert.ok(container.innerHTML.includes('id="topup-phone-input"'), "Demo topup must expose phone text input");

    // Submit with edited phone value (different from auth.getUser().phone = 0909123457)
    await btnSubmit.trigger("click");
    assert.equal(topupCalls.length, 1);
    assert.equal(
      topupCalls[0].phoneNumber,
      "0988777666",
      "topup.js must submit the text input value instead of auth.getUser().phone"
    );
    assert.equal(topupCalls[0].amount, 200000);

    // Empty phone input must not call API
    phoneInput.value = "   ";
    await btnSubmit.trigger("click");
    assert.equal(topupCalls.length, 1, "topup.js must reject empty phone input without submitting");
  });
});
