export type PaymentIntentStatus =
  | "CREATED"
  | "UNDERPAID"
  | "PAID"
  | "OVERPAID"
  | "EXPIRED"
  | "CANCELLED";

export interface BankEventSummary {
  id: string;
  merchantId: string;
  provider: string;
  providerEventId: string;
  transferType: string;
  amountVnd: number;
  content: string;
  gateway: string | null;
  accountNumber: string | null;
  referenceCode: string | null;
  receivedAt: string;
  matchedIntentId: string | null;
  matchStatus: string;
  matchedAt: string | null;
  matchedByUserId: string | null;
  matchNote: string | null;
  createdAt: string;
}

export interface PaymentIntent {
  id: string;
  merchantId: string;
  amountVnd: number;
  receivedAmountVnd: number;
  currency: "VND";
  referenceCode: string;
  status: PaymentIntentStatus;
  description: string | null;
  qrPayload: string;
  qrSvg?: string;
  expiresAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  metadata: Record<string, unknown> | null;
  bankEvents?: BankEventSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface CreatePaymentIntentInput {
  amountVnd: number;
  description?: string;
  expiresInSeconds?: number;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface ListPaymentIntentsInput {
  cursor?: string;
  limit?: number;
  status?: PaymentIntentStatus;
}

export interface ListPaymentIntentsResponse {
  data: PaymentIntent[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface ReconciliationReport {
  date: string;
  timezone: string;
  window: { startUtc: string; endUtc: string };
  intents: {
    totalCount: number;
    byStatus: Record<PaymentIntentStatus, number>;
    expectedVnd: number;
    receivedVnd: number;
  };
  bankEvents: {
    incomingCount: number;
    incomingVnd: number;
    matchedCount: number;
    unmatchedCount: number;
    outgoingIgnoredCount: number;
  };
  ledger: {
    daily: {
      accounts: Record<string, { name: string; type: string; signedBalanceVnd: number; displayBalanceVnd: number }>;
      trialBalanceVnd: number;
      balanced: boolean;
    };
    cumulative: {
      accounts: Record<string, { name: string; type: string; signedBalanceVnd: number; displayBalanceVnd: number }>;
      trialBalanceVnd: number;
      balanced: boolean;
    };
  };
  checks: {
    ledgerBalanced: boolean;
    bankMatchesLedgerDaily: boolean;
    openUnmatchedCount: number;
  };
  unmatchedEvents: BankEventSummary[];
}

export interface VerifyWebhookOptions {
  rawBody: Uint8Array | string;
  headers: Record<string, string | string[] | undefined>;
  secret: string;
  toleranceSeconds?: number;
  nowMs?: number;
}

export interface VerifyWebhookResult {
  ok: boolean;
  method?: "HMAC" | "APIKEY";
  reason?: string;
}

export class NeoVietPaymentsError extends Error {
  status: number;
  code: string | null;
  body: unknown;
}

export function verifyWebhook(options: VerifyWebhookOptions): VerifyWebhookResult;

export class NeoVietPayments {
  /** `baseUrl` defaults to https://neoviet360.vercel.app */
  constructor(config: { apiKey: string; baseUrl?: string; fetch?: typeof fetch });
  createPaymentIntent(input: CreatePaymentIntentInput): Promise<PaymentIntent>;
  getPaymentIntent(id: string): Promise<PaymentIntent>;
  listPaymentIntents(input?: ListPaymentIntentsInput): Promise<ListPaymentIntentsResponse>;
  cancelPaymentIntent(id: string): Promise<PaymentIntent>;
  getReconciliation(input?: { date?: string }): Promise<ReconciliationReport>;
  matchUnmatchedEvent(
    bankEventId: string,
    input: { paymentIntentId: string; reason: string }
  ): Promise<{ bankEvent: BankEventSummary; paymentIntent: PaymentIntent; ledgerEntryId: string }>;
}
