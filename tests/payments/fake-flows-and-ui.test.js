const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Fake Flow Removal, Simulation Badges & Thu tiền UI Contracts", () => {
  it("payment/qr-pay.js does not generate random amounts and lets the user type the amount", () => {
    const src = read("payment/qr-pay.js");
    assert.ok(!/Math\.random\s*\(/.test(src), "qr-pay.js must not use Math.random() for payment amounts");
    assert.ok(/type=["']number["']/.test(src), "qr-pay.js must have a numeric input for user-entered amount");
  });

  it("payment/ewallet.js does not generate random amounts and lets the user type the amount", () => {
    const src = read("payment/ewallet.js");
    assert.ok(!/Math\.random\s*\(/.test(src), "ewallet.js must not use Math.random() for topup/withdraw amounts");
    assert.ok(/type=["']number["']/.test(src), "ewallet.js must have a numeric input for user-entered amount");
  });

  it("banking/transfer.js removes fixed OTP 123456 and uses backend password re-confirmation", () => {
    const src = read("banking/transfer.js");
    assert.ok(!/["']123456["']|\b123456\b/.test(src), "transfer.js must not contain fixed OTP '123456'");
    assert.ok(!/step-otp|tf-otp|Smart OTP/i.test(src), "transfer.js must not contain the fake OTP step");
    assert.ok(/verifyPassword/.test(src), "transfer.js should call api.auth.verifyPassword for re-confirmation");
  });

  it("simulation-only screens display a visible 'Mô phỏng' badge with diacritics", () => {
    const simulationScreens = [
      "banking/cards.js",
      "pages/EkycPage.js",
      "banking/loan.js",
      "global/fx-exchange.js",
      "banking/invest.js"
    ];
    for (const rel of simulationScreens) {
      const src = read(rel);
      assert.ok(
        src.includes("Mô phỏng"),
        `${rel} must display a visible 'Mô phỏng' badge (with Vietnamese diacritics)`
      );
    }
  });

  it("CollectPage ('Thu tiền') exists, handles unactivated DB state, gates simulator, and is wired in SPA", () => {
    const collectPath = path.join(ROOT, "pages/CollectPage.js");
    assert.ok(fs.existsSync(collectPath), "pages/CollectPage.js must exist");
    const collectSrc = read("pages/CollectPage.js");
    assert.ok(collectSrc.includes("Thu tiền"), "CollectPage must use Vietnamese 'Thu tiền' heading");
    assert.ok(collectSrc.includes("PAYMENTS_NOT_ACTIVATED"), "CollectPage must handle unactivated DB state");
    assert.ok(collectSrc.includes("simulatorEnabled"), "CollectPage must gate simulator UI behind simulatorEnabled");
    assert.ok(collectSrc.includes("Mô phỏng"), "CollectPage simulator UI must be visibly labelled as simulation");

    const indexHtml = read("index.html");
    assert.ok(indexHtml.includes("./pages/CollectPage.js"), "index.html must load pages/CollectPage.js");

    const routerJs = read("utils/router.js");
    assert.ok(routerJs.includes("CollectPage.render"), "router.js must route to CollectPage");

    const headerJs = read("components/Header.js");
    assert.ok(headerJs.includes("Thu tiền"), "Header navigation must include 'Thu tiền'");
  });

  it("CollectPage shows a shared-demo notice with fictional bank details and 'Mô phỏng' badge style for demo sessions", () => {
    const collectSrc = read("pages/CollectPage.js");
    assert.ok(collectSrc.includes("demoMode"), "CollectPage must track demoMode for demo sessions");
    assert.ok(
      collectSrc.includes("collect-demo-banner"),
      "CollectPage must render a dedicated demo notice banner for demo sessions"
    );
    assert.ok(
      /dùng chung|cố định/i.test(collectSrc) && /giả lập|không phải tài khoản thật|fictional/i.test(collectSrc),
      "CollectPage demo notice must clearly state the shop is a shared demo with fictional bank details"
    );
  });
});
