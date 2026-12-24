const { z } = require("zod");
const { httpError } = require("../utils/httpError");

const nonEmptyString = (max = 200) => z.string().trim().min(1).max(max);

const parseNumericInput = (val) => {
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : NaN;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return NaN;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
};

const positiveNumber = z
  .union([z.number(), z.string()])
  .transform(parseNumericInput)
  .refine((n) => Number.isFinite(n) && n > 0, {
    message: "Must be a positive number"
  });

const nonNegativeNumber = z
  .union([z.number(), z.string()])
  .transform(parseNumericInput)
  .refine((n) => Number.isFinite(n) && n >= 0, {
    message: "Must be a non-negative number"
  });

const positiveInt = z
  .union([z.number(), z.string()])
  .transform(parseNumericInput)
  .refine((n) => Number.isInteger(n) && n > 0, {
    message: "Must be a positive integer"
  });

// Keep VND exact: strings stay strings; numeric inputs must be safe integers.
const vndAmount = (allowZero = false) => z.union([z.number(), z.string()])
  .refine(value => {
    if (typeof value === "number") return Number.isSafeInteger(value) && (allowZero ? value >= 0 : value > 0);
    const text = value.trim();
    if (!/^\d+$/.test(text) || text.length > 16) return false;
    const n = BigInt(text);
    return n <= BigInt(Number.MAX_SAFE_INTEGER) && (allowZero ? n >= 0n : n > 0n);
  }, { message: "Amount must be an integer VND amount within the safe range" })
  .transform(value => typeof value === "string" ? value.trim() : value);
const positiveVnd = vndAmount();
const nonNegativeVnd = vndAmount(true);

const validDate = z
  .union([z.string().trim().min(1), z.date()])
  .transform((val) => (val instanceof Date ? val : new Date(val)))
  .refine((d) => !Number.isNaN(d.getTime()), { message: "Invalid date" });

const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code");

const ACCOUNT_TYPES = ["CHECKING", "SAVINGS", "WALLET", "CREDIT", "INVESTMENT"];
const BUDGET_PERIODS = ["WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"];
const CARD_TYPES = ["DEBIT", "CREDIT", "VIRTUAL"];
const SCHEDULED_TYPES = ["topup", "bill", "transfer", "ewallet"];
const SCHEDULED_FREQUENCIES = ["ONCE", "DAILY", "WEEKLY", "MONTHLY"];
const CHAT_ROLES = ["USER", "ASSISTANT", "SYSTEM"];

// ==================== ACCOUNTS ====================
const createAccountSchema = z
  .object({
    name: nonEmptyString(120),
    accountNumber: nonEmptyString(64),
    type: z.enum(ACCOUNT_TYPES).optional(),
    currency: currencyCode.optional()
  })
  .strict();

const updateAccountSchema = z
  .object({
    name: nonEmptyString(120).optional(),
    type: z.enum(ACCOUNT_TYPES).optional(),
    isDefault: z.boolean().optional()
  })
  .strict();

// ==================== BUDGETS ====================
const createBudgetSchema = z
  .object({
    category: nonEmptyString(80),
    limitAmount: positiveVnd,
    period: z.enum(BUDGET_PERIODS).optional(),
    startDate: validDate.optional(),
    endDate: validDate.nullable().optional()
  })
  .strict();

const updateBudgetSchema = z
  .object({
    category: nonEmptyString(80).optional(),
    limitAmount: positiveVnd.optional(),
    period: z.enum(BUDGET_PERIODS).optional(),
    startDate: validDate.optional(),
    endDate: validDate.optional()
  })
  .strict();

// ==================== SAVINGS GOALS ====================
const createSavingsGoalSchema = z
  .object({
    accountId: nonEmptyString(64).nullable().optional(),
    name: nonEmptyString(120),
    targetAmount: positiveVnd,
    deadline: validDate.nullable().optional()
  })
  .strict();

const updateSavingsGoalSchema = z
  .object({
    accountId: nonEmptyString(64).nullable().optional(),
    name: nonEmptyString(120).optional(),
    targetAmount: positiveVnd.optional(),
    deadline: validDate.nullable().optional()
  })
  .strict();

// ==================== LOANS ====================
const createLoanSchema = z
  .object({
    amount: positiveVnd,
    interestRate: nonNegativeNumber,
    termMonths: positiveInt.optional(),
    monthlyPayment: positiveVnd.optional()
  })
  .strict();

// ==================== CARDS ====================
const createCardSchema = z
  .object({
    accountId: nonEmptyString(64),
    cardNumber: z.string().trim().regex(/^\d{12,19}$/, "Invalid card number"),
    type: z.enum(CARD_TYPES).optional(),
    limitAmount: nonNegativeVnd.optional(),
    expiresAt: validDate.optional()
  })
  .strict();

const emptyBodySchema = z.object({}).strict();
// No body: the card changes to the other state. With isFrozen: to that state, so a repeated request changes nothing.
const freezeCardSchema = z.object({ isFrozen: z.boolean().optional() }).strict();

// ==================== BILLS ====================
const createBillSchema = z
  .object({
    name: nonEmptyString(160).optional(),
    billerCode: nonEmptyString(80).optional(),
    customerCode: nonEmptyString(80).optional(),
    amount: positiveVnd,
    category: nonEmptyString(80).optional(),
    dueDate: validDate.optional(),
    isRecurring: z.boolean().optional(),
    recurring: z.boolean().optional()
  })
  .strict()
  .refine((d) => Boolean(d.name || d.billerCode), {
    message: "name or billerCode is required"
  });

const updateBillSchema = z
  .object({
    name: nonEmptyString(160).optional(),
    amount: positiveVnd.optional(),
    category: nonEmptyString(80).optional(),
    dueDate: validDate.optional(),
    isRecurring: z.boolean().optional()
  })
  .strict();

// ==================== SPLIT BILLS ====================
const splitBillMemberSchema = z
  .object({
    id: nonEmptyString(64).optional(),
    name: nonEmptyString(120),
    amount: nonNegativeVnd,
    paid: z.boolean().optional(),
    status: nonEmptyString(32).optional()
  })
  .strict();

const createSplitBillSchema = z
  .object({
    title: nonEmptyString(160),
    totalAmount: positiveVnd,
    members: z.array(splitBillMemberSchema).max(50).optional(),
    transactionId: nonEmptyString(64).nullable().optional()
  })
  .strict()
  // Members are the people who owe a share; the rest is the creator's own part.
  .refine((d) => (d.members || []).reduce((sum, m) => sum + Number(m.amount), 0) <= Number(d.totalAmount), {
    message: "Tổng các phần chia không được lớn hơn hóa đơn."
  });

const updateSplitBillSchema = z.union([
  z.object({ member: z.number().int().min(0).max(49), paid: z.boolean() }).strict(),
  z.object({ cancel: z.literal(true) }).strict()
]);

// ==================== CHAT & CARBON ====================
const addChatMessageSchema = z
  .object({
    role: z
      .string()
      .trim()
      .toUpperCase()
      .refine((r) => CHAT_ROLES.includes(r), { message: "Invalid chat role" }),
    content: nonEmptyString(8000)
  })
  .strict();

const addCarbonTrackSchema = z
  .object({
    transactionId: nonEmptyString(64).nullable().optional(),
    category: nonEmptyString(80),
    carbonKg: nonNegativeNumber
  })
  .strict();

// ==================== PAYMENTS ====================
const createTopupSchema = z
  .object({
    phone: nonEmptyString(32).optional(),
    phoneNumber: nonEmptyString(32).optional(),
    amount: positiveVnd,
    accountId: nonEmptyString(64).nullable().optional(),
    provider: nonEmptyString(64).optional()
  })
  .strict()
  .refine((d) => Boolean(d.phone || d.phoneNumber), {
    message: "phone is required"
  });

const createEwalletSchema = z
  .object({
    toWallet: nonEmptyString(120).optional(),
    action: nonEmptyString(64).optional(),
    amount: positiveVnd,
    accountId: nonEmptyString(64).nullable().optional()
  })
  .strict()
  .refine((d) => Boolean(d.toWallet || d.action), {
    message: "toWallet or action is required"
  });

const createQrPaySchema = z
  .object({
    qrData: nonEmptyString(1024).optional(),
    qrContent: nonEmptyString(1024).optional(),
    amount: positiveVnd,
    accountId: nonEmptyString(64).nullable().optional(),
    merchantName: nonEmptyString(160).nullable().optional()
  })
  .strict()
  .refine((d) => Boolean(d.qrData || d.qrContent), {
    message: "qrData is required"
  });

const createScheduledPaymentSchema = z
  .object({
    accountId: nonEmptyString(64),
    type: z.enum(SCHEDULED_TYPES),
    recipient: nonEmptyString(160),
    amount: positiveVnd,
    frequency: z.enum(SCHEDULED_FREQUENCIES).optional(),
    nextRunAt: validDate.optional()
  })
  .strict();

const updateScheduledPaymentSchema = z
  .object({
    accountId: nonEmptyString(64).optional(),
    type: z.enum(SCHEDULED_TYPES).optional(),
    recipient: nonEmptyString(160).optional(),
    amount: positiveVnd.optional(),
    frequency: z.enum(SCHEDULED_FREQUENCIES).optional(),
    nextRunAt: validDate.optional(),
    isActive: z.boolean().optional()
  })
  .strict();

const payBillSchema = z
  .object({
    billId: nonEmptyString(64).optional(),
    accountId: nonEmptyString(64).nullable().optional(),
    billerCode: nonEmptyString(80).optional(),
    customerCode: nonEmptyString(80).optional(),
    amount: positiveVnd.optional(),
    recurring: z.boolean().optional()
  })
  .strict()
  .refine((d) => Boolean(d.billId || (d.billerCode && d.amount)), {
    message: "billId or billerCode with amount is required"
  });

const settleSplitBillSchema = z
  .object({
    splitBillId: nonEmptyString(64),
    accountId: nonEmptyString(64).nullable().optional()
  })
  .strict();

// ==================== TRANSFER ====================
const transferSchema = z
  .object({
    fromAccountId: nonEmptyString(64),
    toAccountId: nonEmptyString(64).optional(),
    toAccountNumber: nonEmptyString(64).optional(),
    amount: positiveVnd,
    description: z.string().trim().max(500).optional(),
    category: nonEmptyString(80).optional()
  })
  .strict()
  .refine((d) => Boolean(d.toAccountId || d.toAccountNumber), {
    message: "toAccountId or toAccountNumber is required"
  });

const accountNumberText = z.string().transform((s) => s.replace(/\s+/g, "")).pipe(z.string().regex(/^[\w.-]{4,64}$/, "Số tài khoản không đúng định dạng"));
const recipientNumberSchema = z.object({ accountNumber: accountNumberText });
const saveRecipientSchema = z.object({ accountNumber: accountNumberText, name: nonEmptyString(60) }).strict();

const fxExchangeSchema = z.object({
  fromAccountId: nonEmptyString(64),
  toCurrency: z.string().regex(/^[A-Z]{3}$/),
  amount: positiveVnd,
  rate: z.number().positive().finite() // units of the currency for 1 đồng, as shown to the customer
}).strict();

// ==================== INVESTING ====================
const assetKind = z.string().transform((v) => v.toUpperCase()).pipe(z.enum(["STOCK", "CRYPTO"]));
const assetSymbol = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/, "Mã không hợp lệ.");
const decimalText = (message) => z.union([z.string(), z.number()]).transform((v) => (typeof v === "number" ? String(v) : v.trim()))
  .refine((v) => /^\d{1,12}(\.\d{1,8})?$/.test(v) && /[1-9]/.test(v), { message });

const investAssetSchema = z.object({ kind: assetKind, symbol: assetSymbol }).strict();
const investMarketSchema = z.object({ kind: assetKind }).strict();
const investHistorySchema = z.object({ kind: assetKind, symbol: assetSymbol, interval: z.enum(["m15", "h1", "d1"]).default("d1") }).strict();
const investOrderSchema = z.object({
  kind: assetKind,
  symbol: assetSymbol,
  side: z.enum(["BUY", "SELL"]),
  quantity: decimalText("Số lượng phải lớn hơn 0 và có tối đa 8 chữ số sau dấu phẩy."),
  price: decimalText("Giá không hợp lệ."), // đồng for one unit, as shown to the customer
  accountId: nonEmptyString(64).optional()
}).strict();

// ==================== LIST FILTERS (query string) ====================
const queryInt = (min, max, fallback) => z
  .string({ error: `Must be an integer from ${min} to ${max}` })
  .regex(/^\d{1,9}$/, `Must be an integer from ${min} to ${max}`)
  .transform(Number)
  .refine((n) => n >= min && n <= max, `Must be an integer from ${min} to ${max}`)
  .default(fallback);

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const queryDate = z.string().trim().refine((v) => /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)), "Invalid date");
// A date without a time is a day in Vietnam; as the end of a range it includes that whole day.
const queryStart = queryDate.transform((v) => new Date(DATE_ONLY.test(v) ? `${v}T00:00:00.000+07:00` : v));
const queryEnd = queryDate.transform((v) => new Date(DATE_ONLY.test(v) ? `${v}T23:59:59.999+07:00` : v));

const listTransactionsSchema = z.object({
  accountId: nonEmptyString(64).optional(),
  category: nonEmptyString(80).optional(),
  startDate: queryStart.optional(),
  endDate: queryEnd.optional(),
  limit: queryInt(1, 500, 50),
  offset: queryInt(0, 100_000, 0)
}).refine((q) => !q.startDate || !q.endDate || q.startDate <= q.endDate, "startDate must not be after endDate");

function formatZodError(zodError) {
  const issues = Array.isArray(zodError?.issues) ? zodError.issues : [];
  const first = issues[0];
  if (!first) return { message: "Invalid request payload", details: [] };
  const path = Array.isArray(first.path) && first.path.length > 0 ? `${first.path.join(".")}: ` : "";
  return {
    message: `${path}${first.message}`,
    details: issues.map((i) => ({
      path: Array.isArray(i.path) ? i.path.join(".") : "",
      code: i.code,
      message: i.message
    }))
  };
}

function validateBody(schema, body, { requireNonEmpty = false } = {}) {
  const candidate = body === undefined || body === null ? {} : body;
  if (typeof candidate !== "object" || Array.isArray(candidate)) {
    throw httpError(400, "Request body must be a JSON object");
  }
  const parsed = schema.safeParse(candidate);
  if (!parsed.success) {
    const formatted = formatZodError(parsed.error);
    throw httpError(400, formatted.message, formatted.details);
  }
  if (requireNonEmpty && Object.keys(parsed.data).length === 0) {
    throw httpError(400, "At least one updatable field is required");
  }
  return parsed.data;
}

const investOrdersSchema = z.object({
  kind: assetKind.optional(),
  symbol: assetSymbol.optional(),
  limit: queryInt(1, 100, 20),
  offset: queryInt(0, 100_000, 0)
}).strict();

module.exports = {
  validateBody,
  investAssetSchema,
  investMarketSchema,
  investHistorySchema,
  investOrderSchema,
  investOrdersSchema,
  listTransactionsSchema,
  createAccountSchema,
  updateAccountSchema,
  createBudgetSchema,
  updateBudgetSchema,
  createSavingsGoalSchema,
  updateSavingsGoalSchema,
  createLoanSchema,
  createCardSchema,
  emptyBodySchema,
  freezeCardSchema,
  createBillSchema,
  updateBillSchema,
  createSplitBillSchema,
  updateSplitBillSchema,
  addChatMessageSchema,
  addCarbonTrackSchema,
  createTopupSchema,
  createEwalletSchema,
  createQrPaySchema,
  createScheduledPaymentSchema,
  updateScheduledPaymentSchema,
  payBillSchema,
  settleSplitBillSchema,
  transferSchema,
  recipientNumberSchema,
  saveRecipientSchema,
  fxExchangeSchema
};
