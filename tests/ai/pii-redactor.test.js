const assert = require("assert");
const {
  redactText,
  redactObject,
  rehydrateText,
} = require("../../neoviet360-ai/dist/guardrails/piiRedactor");

// Card numbers (spaces, dashes, plain)
for (const card of ["4111 1111 1111 1234", "4111-1111-1111-1234", "4111111111111234"]) {
  const r = redactText(`Thẻ của tôi là ${card} nhé`);
  assert.ok(!r.redacted.includes("4111"), `card leaked: ${r.redacted}`);
  assert.strictEqual(r.count, 1);
  assert.strictEqual(r.redactions[0].type, "CARD");
  assert.strictEqual(r.redactions[0].maskedOriginal, "****1234");
}

// Email
const email = redactText("Contact john.doe@example.com for details");
assert.ok(!email.redacted.includes("john.doe@example.com"));
assert.strictEqual(email.redactions[0].type, "EMAIL");

// Phones
for (const phone of ["0912345678", "0381234567", "+84912345678"]) {
  const r = redactText(`Gọi ${phone} ngay`);
  assert.ok(!r.redacted.includes(phone), `phone leaked: ${r.redacted}`);
  assert.strictEqual(r.redactions[0].type, "PHONE");
}

// Accounts
const acct = redactText("Chuyển từ NV123456789 sang GB9876543210 và AL555000111");
assert.ok(!/NV123456789|GB9876543210|AL555000111/.test(acct.redacted));
assert.strictEqual(acct.redactions.filter((x) => x.type === "ACCOUNT").length, 3);
const labeled = redactText("Số tài khoản: 12345678901234");
assert.ok(!labeled.redacted.includes("12345678901234"));
assert.strictEqual(labeled.redactions[0].type, "ACCOUNT");

// Benign text untouched
const benign = redactText("Tổng chi tiêu tháng này là 12.500.000 VND");
assert.strictEqual(benign.count, 0);
assert.strictEqual(benign.redacted, "Tổng chi tiêu tháng này là 12.500.000 VND");

// Same value reuses the same placeholder
const dup = redactText("a@b.com và a@b.com");
assert.strictEqual(dup.count, 1);

// Object redaction (deep, arrays, account-keyed numbers)
const obj = redactObject({
  owner: { email: "a@b.com", phone: "0901234567" },
  cards: ["4111 1111 1111 9999"],
  account_number: "12345678901",
  amount: 5000,
});
const json = JSON.stringify(obj.redacted);
assert.ok(!/a@b\.com|0901234567|4111|12345678901/.test(json), json);
assert.strictEqual(obj.redacted.amount, 5000);
assert.strictEqual(obj.count, 4);

// Rehydration: cards stay masked by default
const r = redactText("Card 4111 1111 1111 1234 and mail a@b.com");
const model = `Đã xử lý ${r.redactions[0].placeholder}, gửi tới ${r.redactions[1].placeholder}`;
const back = rehydrateText(model, r.map);
assert.ok(back.includes("****1234"));
assert.ok(!back.includes("4111"));
assert.ok(back.includes("a@b.com"));
const revealed = rehydrateText(model, r.map, { revealCards: true });
assert.ok(revealed.includes("4111 1111 1111 1234"));

// Unknown placeholders are left alone
assert.strictEqual(rehydrateText("<CARD_99>", {}), "<CARD_99>");

console.log("pii-redactor tests passed");
