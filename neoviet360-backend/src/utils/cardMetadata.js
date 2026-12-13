const { randomUUID } = require("crypto");

function cardBrand(pan) {
  if (/^4/.test(pan)) return "VISA";
  if (/^(5[1-5]|2[2-7])/.test(pan)) return "MASTERCARD";
  if (/^3[47]/.test(pan)) return "AMEX";
  return "UNKNOWN";
}

function tokenizeCard(pan) {
  return { cardNumber: `card_${randomUUID()}`, last4: pan.slice(-4), brand: cardBrand(pan) };
}

function maskCard(card) {
  // Also protect reads during rolling deployment from historical, unsanitized rows.
  const { cardNumber, ...metadata } = card;
  const last4 = card.last4 || (/\d{4}$/.test(cardNumber || "") ? cardNumber.slice(-4) : "0000");
  return { ...metadata, last4, brand: card.brand || cardBrand(cardNumber || ""), cardNumber: `**** **** **** ${last4}` };
}

module.exports = { tokenizeCard, maskCard };
