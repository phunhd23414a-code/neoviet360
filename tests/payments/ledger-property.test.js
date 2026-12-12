const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-ledger-prop";
process.env.PAYMENTS_ENCRYPTION_KEY = "test-payments-encryption-key-32-chars-min";

const prisma = require("../../neoviet360-backend/src/config/prisma");
const { _resetIdempotencyCache } = require("../../neoviet360-backend/src/utils/idempotency");
const {
  upsertMerchantForUser,
  createPaymentIntent,
  cancelPaymentIntent,
  processSepayWebhook,
  manualMatchUnmatchedEvent
} = require("../../neoviet360-backend/src/payments/payments.service");
const {
  LEDGER_ACCOUNT_CODES,
  postLedgerEntry,
  summarizeLedgerBalances
} = require("../../neoviet360-backend/src/payments/ledger");
const { createFakePaymentsPrisma } = require("./fakePrisma");

// Deterministic Mulberry32 PRNG so failures are 100% reproducible
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Double-Entry Ledger Property-Style & Immutability Tests", () => {
  let fakeDb;
  let restorePrisma;

  beforeEach(() => {
    _resetIdempotencyCache();
    fakeDb = createFakePaymentsPrisma();
    restorePrisma = fakeDb.installOn(prisma);
  });

  afterEach(() => {
    if (restorePrisma) restorePrisma();
  });

  it("rejects unbalanced entries, zero-value lines, single-line entries, and UPDATE/DELETE mutations", async () => {
    const { merchant } = await upsertMerchantForUser("u-inv", {
      name: "Invariant Shop",
      bankBin: "970436",
      accountNumber: "100200300",
      accountName: "INVARIANT OWNER"
    });
    const st = fakeDb.getState();
    const accs = [...st.ledgerAccounts.values()].filter((a) => a.merchantId === merchant.id);
    const accA = accs[0];
    const accB = accs[1];

    // Unbalanced lines rejected in code
    await assert.rejects(
      () =>
        prisma.$transaction((tx) =>
          postLedgerEntry(tx, {
            merchantId: merchant.id,
            entryType: "BAD",
            referenceType: "TEST",
            referenceId: "1",
            lines: [
              { accountId: accA.id, amountVnd: 10000n },
              { accountId: accB.id, amountVnd: -9000n }
            ]
          })
        ),
      /Unbalanced ledger entry/
    );

    // Zero-value line rejected
    await assert.rejects(
      () =>
        prisma.$transaction((tx) =>
          postLedgerEntry(tx, {
            merchantId: merchant.id,
            entryType: "BAD",
            referenceType: "TEST",
            referenceId: "2",
            lines: [
              { accountId: accA.id, amountVnd: 0n },
              { accountId: accB.id, amountVnd: 0n }
            ]
          })
        ),
      /non-zero/
    );

    // Single-line entry rejected
    await assert.rejects(
      () =>
        prisma.$transaction((tx) =>
          postLedgerEntry(tx, {
            merchantId: merchant.id,
            entryType: "BAD",
            referenceType: "TEST",
            referenceId: "3",
            lines: [{ accountId: accA.id, amountVnd: 5000n }]
          })
        ),
      /at least 2 lines/
    );

    // Direct unbalanced insert bypassing postLedgerEntry is caught by deferred constraint & rolled back!
    await assert.rejects(
      () =>
        prisma.$transaction(async (tx) => {
          const e = await tx.ledgerEntry.create({
            data: {
              merchantId: merchant.id,
              entryType: "DIRECT_BAD",
              referenceType: "TEST",
              referenceId: "4"
            }
          });
          await tx.ledgerLine.create({ data: { entryId: e.id, accountId: accA.id, amountVnd: 5000n } });
          await tx.ledgerLine.create({ data: { entryId: e.id, accountId: accB.id, amountVnd: -4000n } });
        }),
      /Deferred constraint violated/
    );
    assert.equal(fakeDb.getState().ledgerEntries.size, 0, "Failed transaction must roll back completely");

    // Append-only: UPDATE and DELETE blocked
    await assert.rejects(() => prisma.ledgerEntry.update({ where: { id: "x" }, data: {} }), /append-only/);
    await assert.rejects(() => prisma.ledgerEntry.delete({ where: { id: "x" } }), /append-only/);
    await assert.rejects(() => prisma.ledgerLine.update({ where: { id: "x" }, data: {} }), /append-only/);
    await assert.rejects(() => prisma.ledgerLine.delete({ where: { id: "x" } }), /append-only/);
  });

  it("maintains zero-sum, append-only, and conservation-of-money invariants across 50 random operational sequences", async () => {
    for (let trial = 1; trial <= 50; trial++) {
      fakeDb.reset();
      _resetIdempotencyCache();
      const rand = mulberry32(20261212 + trial * 7919);

      const { merchant } = await upsertMerchantForUser(`user-${trial}`, {
        name: `Shop ${trial}`,
        bankBin: "970422",
        accountNumber: `0900000${trial}`,
        accountName: `OWNER ${trial}`
      });
      const rawMerchant = fakeDb.getState().merchants.get(merchant.id);

      const intents = [];
      const seenEventIds = [];
      let eventCounter = 1;
      let prevEntryCount = 0;
      let prevLineSnapshots = new Map();

      const steps = 15 + Math.floor(rand() * 16); // 15..30 random ops per trial
      for (let step = 0; step < steps; step++) {
        const roll = rand();
        if (intents.length === 0 || roll < 0.28) {
          // Create payment intent (10k..500k VND integer)
          const amountVnd = (1 + Math.floor(rand() * 50)) * 10000;
          const res = await createPaymentIntent({
            merchant: rawMerchant,
            body: { amountVnd },
            idempotencyKey: `t${trial}-s${step}`
          });
          intents.push(res.body);
        } else if (roll < 0.48) {
          // Exact / under / over payment webhook for a random intent
          const target = intents[Math.floor(rand() * intents.length)];
          const multiplier = rand() < 0.34 ? 0.5 : rand() < 0.67 ? 1.0 : 1.25;
          const transferAmount = Math.max(1000, Math.round(target.amountVnd * multiplier));
          const evId = `ev-${trial}-${eventCounter++}`;
          seenEventIds.push({ id: evId, transferAmount, content: `${target.referenceCode} pay` });
          await processSepayWebhook({
            merchantId: merchant.id,
            rawBody: Buffer.from("{}"),
            headers: {},
            payload: { accountNumber: merchant.accountNumber, bankBin: merchant.bankBin,
              id: evId,
              transferType: "in",
              transferAmount,
              content: `${target.referenceCode} pay`
            },
            skipAuth: true
          });
        } else if (roll < 0.60) {
          // Unknown reference webhook -> UNMATCHED_SUSPENSE
          const transferAmount = (1 + Math.floor(rand() * 20)) * 5000;
          const evId = `ev-${trial}-${eventCounter++}`;
          await processSepayWebhook({
            merchantId: merchant.id,
            rawBody: Buffer.from("{}"),
            headers: {},
            payload: { accountNumber: merchant.accountNumber, bankBin: merchant.bankBin,
              id: evId,
              transferType: "in",
              transferAmount,
              content: "NO REFERENCE CODE"
            },
            skipAuth: true
          });
        } else if (roll < 0.70) {
          // Outgoing transfer (ignored)
          const evId = `ev-${trial}-${eventCounter++}`;
          await processSepayWebhook({
            merchantId: merchant.id,
            rawBody: Buffer.from("{}"),
            headers: {},
            payload: { accountNumber: merchant.accountNumber, bankBin: merchant.bankBin,
              id: evId,
              transferType: "out",
              transferAmount: 50000,
              content: "WITHDRAW"
            },
            skipAuth: true
          });
        } else if (roll < 0.80 && seenEventIds.length > 0) {
          // Duplicate replay of an earlier webhook
          const dup = seenEventIds[Math.floor(rand() * seenEventIds.length)];
          const res = await processSepayWebhook({
            merchantId: merchant.id,
            rawBody: Buffer.from("{}"),
            headers: {},
            payload: { accountNumber: merchant.accountNumber, bankBin: merchant.bankBin,
              id: dup.id,
              transferType: "in",
              transferAmount: dup.transferAmount,
              content: dup.content
            },
            skipAuth: true
          });
          assert.equal(res.duplicate, true);
        } else if (roll < 0.90) {
          // Manual match of an unmatched bank event to a non-cancelled intent
          const st = fakeDb.getState();
          const unmatched = [...st.bankEvents.values()].find(
            (e) => !e.matchedIntentId && (e.matchStatus === "UNMATCHED" || e.matchStatus === "LATE_UNMATCHED")
          );
          const candidateIntent = [...st.paymentIntents.values()].find((i) => i.status !== "CANCELLED");
          if (unmatched && candidateIntent) {
            await manualMatchUnmatchedEvent({
              merchantId: merchant.id,
              bankEventId: unmatched.id,
              paymentIntentId: candidateIntent.id,
              actorId: `user-${trial}`,
              reason: "Property test manual match"
            });
          }
        } else {
          // Attempt cancel on a CREATED intent (or mark one expired to test late payments)
          const st = fakeDb.getState();
          const createdIntent = [...st.paymentIntents.values()].find((i) => i.status === "CREATED");
          if (createdIntent) {
            if (rand() < 0.5) {
              try {
                await cancelPaymentIntent(merchant.id, createdIntent.id);
              } catch (err) {
                // Expected if an earlier random step expired this intent's expiresAt
                assert.equal(err.statusCode, 409);
              }
            } else {
              createdIntent.expiresAt = new Date(Date.now() - 60000);
            }
          }
        }

        // Assert ALL accounting invariants after EVERY SINGLE STEP
        const st = fakeDb.getState();
        const entries = [...st.ledgerEntries.values()];
        const lines = [...st.ledgerLines.values()];
        const accounts = [...st.ledgerAccounts.values()];

        // 1. Append-only: entries only grow; existing lines never change
        assert.ok(entries.length >= prevEntryCount, "Ledger entries must be append-only");
        prevEntryCount = entries.length;
        for (const [lineId, snap] of prevLineSnapshots.entries()) {
          const cur = st.ledgerLines.get(lineId);
          assert.ok(cur, `Ledger line ${lineId} must never be deleted`);
          assert.equal(cur.amountVnd, snap.amountVnd, `Ledger line ${lineId} must never be mutated`);
          assert.equal(cur.accountId, snap.accountId);
        }
        for (const l of lines) {
          if (!prevLineSnapshots.has(l.id)) {
            prevLineSnapshots.set(l.id, { amountVnd: l.amountVnd, accountId: l.accountId });
          }
        }

        // 2. Every single LedgerEntry individually sums to 0n with >= 2 non-zero lines
        for (const entry of entries) {
          const eLines = lines.filter((l) => l.entryId === entry.id);
          assert.ok(eLines.length >= 2, `Entry ${entry.id} must have >= 2 lines`);
          let eSum = 0n;
          for (const l of eLines) {
            assert.notEqual(l.amountVnd, 0n);
            eSum += l.amountVnd;
          }
          assert.equal(eSum, 0n, `Entry ${entry.id} must balance to 0`);
        }

        // 3. Global trial balance === 0n & conservation of money vs bank events
        const summary = summarizeLedgerBalances(accounts, lines);
        assert.equal(summary.trialBalanceVnd, 0n);
        assert.equal(summary.balanced, true);

        const incomingEvents = [...st.bankEvents.values()].filter(
          (e) => e.transferType === "in" && e.matchStatus !== "IGNORED_OUTGOING"
        );
        const totalBankIn = incomingEvents.reduce((s, e) => s + BigInt(e.amountVnd), 0n);
        const totalUnmatched = incomingEvents
          .filter((e) => !e.matchedIntentId)
          .reduce((s, e) => s + BigInt(e.amountVnd), 0n);
        const totalMatched = incomingEvents
          .filter((e) => Boolean(e.matchedIntentId))
          .reduce((s, e) => s + BigInt(e.amountVnd), 0n);

        const bankInflowBal = summary.accounts[LEDGER_ACCOUNT_CODES.BANK_INFLOW].signedBalanceVnd;
        const suspenseBal = -summary.accounts[LEDGER_ACCOUNT_CODES.UNMATCHED_SUSPENSE].signedBalanceVnd;
        const revenueBal = -summary.accounts[LEDGER_ACCOUNT_CODES.SALES_REVENUE].signedBalanceVnd;
        const overpayBal = -summary.accounts[LEDGER_ACCOUNT_CODES.OVERPAYMENT_LIABILITY].signedBalanceVnd;

        assert.equal(bankInflowBal, totalBankIn, "BANK_INFLOW must equal total incoming bank events");
        assert.equal(suspenseBal, totalUnmatched, "UNMATCHED_SUSPENSE must equal total unmatched events");
        assert.equal(
          revenueBal + overpayBal,
          totalMatched,
          "SALES_REVENUE + OVERPAYMENT_LIABILITY must equal total matched bank events"
        );
      }
    }
  });
});
