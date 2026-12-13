const LEDGER_ACCOUNT_CODES = {
  BANK_INFLOW: "BANK_INFLOW",
  SALES_REVENUE: "SALES_REVENUE",
  UNMATCHED_SUSPENSE: "UNMATCHED_SUSPENSE",
  OVERPAYMENT_LIABILITY: "OVERPAYMENT_LIABILITY"
};

const DEFAULT_LEDGER_ACCOUNTS = [
  {
    code: LEDGER_ACCOUNT_CODES.BANK_INFLOW,
    name: "Tiền vào tài khoản ngân hàng",
    type: "ASSET"
  },
  {
    code: LEDGER_ACCOUNT_CODES.SALES_REVENUE,
    name: "Doanh thu bán hàng VietQR",
    type: "REVENUE"
  },
  {
    code: LEDGER_ACCOUNT_CODES.UNMATCHED_SUSPENSE,
    name: "Tạm giữ giao dịch chưa khớp",
    type: "LIABILITY"
  },
  {
    code: LEDGER_ACCOUNT_CODES.OVERPAYMENT_LIABILITY,
    name: "Phải trả tiền thừa khách chuyển",
    type: "LIABILITY"
  }
];

function toBigIntVnd(value, fieldName = "amountVnd") {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  throw new Error(`${fieldName} must be an integer VND amount`);
}

/**
 * Validate double-entry invariants strictly in application code (mirrored by DB triggers).
 */
function validateBalancedLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error("Double-entry ledger entry requires at least 2 lines");
  }
  let sum = 0n;
  const normalized = [];
  for (const line of lines) {
    if (!line || !line.accountId) {
      throw new Error("Every ledger line requires an accountId");
    }
    const amt = toBigIntVnd(line.amountVnd, "line.amountVnd");
    if (amt === 0n) {
      throw new Error("Ledger line amountVnd must be non-zero");
    }
    sum += amt;
    normalized.push({ accountId: line.accountId, amountVnd: amt });
  }
  if (sum !== 0n) {
    throw new Error(`Unbalanced ledger entry: sum=${sum.toString()} (must equal 0)`);
  }
  return normalized;
}

/**
 * Ensure all 4 standard chart-of-accounts rows exist for a merchant.
 */
async function ensureMerchantLedgerAccounts(tx, merchantId) {
  const existing = await tx.ledgerAccount.findMany({ where: { merchantId } });
  const byCode = {};
  for (const acc of existing) {
    byCode[acc.code] = acc;
  }

  const missing = DEFAULT_LEDGER_ACCOUNTS.filter((def) => !byCode[def.code]);
  if (missing.length === 0) {
    return byCode;
  }

  if (typeof tx.ledgerAccount.createMany === "function") {
    await tx.ledgerAccount.createMany({
      data: missing.map((def) => ({
        merchantId,
        code: def.code,
        name: def.name,
        type: def.type,
        currency: "VND"
      })),
      skipDuplicates: true
    });
    const refreshed = await tx.ledgerAccount.findMany({ where: { merchantId } });
    for (const acc of refreshed) {
      byCode[acc.code] = acc;
    }
  } else {
    for (const def of missing) {
      const created = await tx.ledgerAccount.create({
        data: {
          merchantId,
          code: def.code,
          name: def.name,
          type: def.type,
          currency: "VND"
        }
      });
      byCode[def.code] = created;
    }
  }
  return byCode;
}

/**
 * Append an immutable, zero-sum LedgerEntry + LedgerLines inside a DB transaction.
 * Never updates or deletes existing ledger rows.
 */
async function postLedgerEntry(
  tx,
  {
    merchantId,
    entryType,
    referenceType,
    referenceId,
    description = null,
    metadata = null,
    lines,
    entryId,
    id,
    merchantAccounts
  }
) {
  if (entryId !== undefined || id !== undefined) throw new Error("Cannot append to an existing ledger entry");
  const normalizedLines = validateBalancedLines(lines);
  const accounts = merchantAccounts
    ? Array.isArray(merchantAccounts)
      ? merchantAccounts
      : Object.values(merchantAccounts)
    : await tx.ledgerAccount.findMany({ where: { merchantId } });
  const ownedAccountIds = new Set(
    accounts
      .filter((account) => account && account.merchantId === merchantId)
      .map((account) => account.id)
  );
  if (normalizedLines.some((line) => !ownedAccountIds.has(line.accountId))) {
    throw new Error("Every ledger account must belong to the entry merchant");
  }

  const entry = await tx.ledgerEntry.create({
    data: {
      merchantId,
      entryType,
      referenceType,
      referenceId,
      description,
      metadata
    }
  });

  const lineRows = normalizedLines.map((line) => ({
    entryId: entry.id,
    accountId: line.accountId,
    amountVnd: line.amountVnd
  }));

  let createdLines;
  if (typeof tx.ledgerLine.createMany === "function") {
    await tx.ledgerLine.createMany({ data: lineRows });
    createdLines = lineRows;
  } else {
    createdLines = [];
    for (const line of lineRows) {
      const created = await tx.ledgerLine.create({ data: line });
      createdLines.push(created);
    }
  }

  return { entry, lines: createdLines };
}

/**
 * Compute per-account signed balances and overall trial balance (always 0n for valid ledger).
 */
function summarizeLedgerBalances(accounts, lines) {
  const accById = new Map();
  const totalsByCode = {};
  for (const acc of accounts) {
    accById.set(acc.id, acc);
    totalsByCode[acc.code] = {
      accountId: acc.id,
      code: acc.code,
      name: acc.name,
      type: acc.type,
      signedBalanceVnd: 0n
    };
  }

  let trialBalanceVnd = 0n;
  for (const line of lines) {
    const amt = toBigIntVnd(line.amountVnd);
    trialBalanceVnd += amt;
    const acc = accById.get(line.accountId);
    if (acc && totalsByCode[acc.code]) {
      totalsByCode[acc.code].signedBalanceVnd += amt;
    }
  }

  return {
    accounts: totalsByCode,
    trialBalanceVnd,
    balanced: trialBalanceVnd === 0n
  };
}

module.exports = {
  LEDGER_ACCOUNT_CODES,
  DEFAULT_LEDGER_ACCOUNTS,
  toBigIntVnd,
  validateBalancedLines,
  ensureMerchantLedgerAccounts,
  postLedgerEntry,
  summarizeLedgerBalances
};
