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

const positiveDecimal2 = z
  .union([z.number(), z.string()])
  .refine(
    (val) => {
      if (typeof val === "number") {
        if (!Number.isFinite(val) || val <= 0) return false;
        const str = val.toString();
        if (/[eE]/.test(str)) return false;
        const frac = str.split(".")[1];
        return !frac || frac.length <= 2;
      }
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return false;
        return Number(trimmed) > 0;
      }
      return false;
    },
    { message: "Amount must be a positive decimal with at most 2 decimal places" }
  )
  .transform((val) => (typeof val === "string" ? val.trim() : val.toString()));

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
    limitAmount: positiveNumber,
    period: z.enum(BUDGET_PERIODS).optional(),
    startDate: validDate.optional(),
    endDate: validDate.nullable().optional()
  })
  .strict();

const updateBudgetSchema = z
  .object({
    category: nonEmptyString(80).optional(),
    limitAmount: positiveNumber.optional(),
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
    targetAmount: positiveNumber,
    deadline: validDate.nullable().optional()
  })
  .strict();

const updateSavingsGoalSchema = z
  .object({
    accountId: nonEmptyString(64).nullable().optional(),
    name: nonEmptyString(120).optional(),
    targetAmount: positiveNumber.optional(),
    deadline: validDate.nullable().optional()
  })
  .strict();

// ==================== LOANS ====================
const createLoanSchema = z
  .object({
    amount: positiveNumber,
    interestRate: nonNegativeNumber,
    termMonths: positiveInt.optional(),
    monthlyPayment: positiveNumber.optional()
  })
  .strict();

// ==================== CARDS ====================
const createCardSchema = z
  .object({
    accountId: nonEmptyString(64),
    cardNumber: nonEmptyString(32),
    type: z.enum(CARD_TYPES).optional(),
    limitAmount: nonNegativeNumber.optional(),
    expiresAt: validDate.optional()
  })
  .strict();

const emptyBodySchema = z.object({}).strict();

// ==================== BILLS ====================
const createBillSchema = z
  .object({
    name: nonEmptyString(160).optional(),
    billerCode: nonEmptyString(80).optional(),
    customerCode: nonEmptyString(80).optional(),
    amount: positiveNumber,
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
    amount: positiveNumber.optional(),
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
    amount: nonNegativeNumber,
    paid: z.boolean().optional(),
    status: nonEmptyString(32).optional()
  })
  .strict();

const createSplitBillSchema = z
  .object({
    title: nonEmptyString(160),
    totalAmount: positiveNumber,
    members: z.array(splitBillMemberSchema).max(50).optional(),
    transactionId: nonEmptyString(64).nullable().optional()
  })
  .strict();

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
    amount: positiveNumber,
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
    amount: positiveNumber,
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
    amount: positiveNumber,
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
    amount: positiveNumber,
    frequency: z.enum(SCHEDULED_FREQUENCIES).optional(),
    nextRunAt: validDate.optional()
  })
  .strict();

const updateScheduledPaymentSchema = z
  .object({
    accountId: nonEmptyString(64).optional(),
    type: z.enum(SCHEDULED_TYPES).optional(),
    recipient: nonEmptyString(160).optional(),
    amount: positiveNumber.optional(),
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
    amount: positiveNumber.optional(),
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
    amount: positiveDecimal2,
    description: z.string().trim().max(500).optional(),
    category: nonEmptyString(80).optional()
  })
  .strict()
  .refine((d) => Boolean(d.toAccountId || d.toAccountNumber), {
    message: "toAccountId or toAccountNumber is required"
  });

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

module.exports = {
  validateBody,
  createAccountSchema,
  updateAccountSchema,
  createBudgetSchema,
  updateBudgetSchema,
  createSavingsGoalSchema,
  updateSavingsGoalSchema,
  createLoanSchema,
  createCardSchema,
  emptyBodySchema,
  createBillSchema,
  updateBillSchema,
  createSplitBillSchema,
  addChatMessageSchema,
  addCarbonTrackSchema,
  createTopupSchema,
  createEwalletSchema,
  createQrPaySchema,
  createScheduledPaymentSchema,
  updateScheduledPaymentSchema,
  payBillSchema,
  settleSplitBillSchema,
  transferSchema
};
