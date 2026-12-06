/**
 * PII redactor for the NeoViet 360 AI layer.
 *
 * Replaces card numbers, account numbers, emails and Vietnamese phone numbers
 * with stable placeholders (e.g. <CARD_1>) before text is sent to an LLM, and
 * can rehydrate the model's answer afterwards. Card numbers are NEVER restored
 * in full unless the caller explicitly passes `revealCards: true`.
 */

export type PiiType = 'CARD' | 'ACCOUNT' | 'EMAIL' | 'PHONE';

export interface Redaction {
  placeholder: string;
  type: PiiType;
  maskedOriginal: string;
}

export interface RedactTextResult {
  redacted: string;
  redactions: Redaction[];
  count: number;
  map: Record<string, string>;
}

export interface RedactObjectResult<T> {
  redacted: T;
  count: number;
  map: Record<string, string>;
}

export interface RehydrateOptions {
  revealCards?: boolean;
}

// 16 digits, optionally grouped by single space/dash.
const CARD_RE = /(?<!\d)(?:\d{4}[ -]?){3}\d{4}(?!\d)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// NeoViet (NV) / GlobalBank (GB) / AsiaLink (AL) account ids.
const PREFIXED_ACCOUNT_RE = /(?<![A-Za-z0-9])(?:NV|GB|AL)-?\d{6,14}(?!\d)/gi;
// Bare 10-14 digit bank account numbers that follow an "account" label.
const LABELED_ACCOUNT_RE =
  /((?:account(?:\s*(?:number|no\.?|#))?|acct|a\/c|stk|số\s*tk|số\s*tài\s*khoản|tài\s*khoản)\s*[:=#-]?\s*)(\d{10,14})(?!\d)/gi;
// 03/05/07/08/09 + 8 digits, or +84 / 84 variant without leading 0.
const PHONE_RE = /(?<![\d+])(?:\+84|0)(?:3|5|7|8|9)\d{8}(?!\d)/g;

const ACCOUNT_KEY_RE = /account|acct|\bstk\b/i;
const PLACEHOLDER_RE = /<(CARD|ACCOUNT|EMAIL|PHONE)_\d+>/g;

class RedactionContext {
  readonly redactions: Redaction[] = [];
  readonly map: Record<string, string> = {};
  private readonly byValue = new Map<string, string>();
  private readonly counters: Record<PiiType, number> = { CARD: 0, ACCOUNT: 0, EMAIL: 0, PHONE: 0 };

  placeholderFor(type: PiiType, original: string): string {
    const key = `${type}:${original}`;
    const existing = this.byValue.get(key);
    if (existing) return existing;
    const placeholder = `<${type}_${++this.counters[type]}>`;
    this.byValue.set(key, placeholder);
    this.map[placeholder] = original;
    this.redactions.push({ placeholder, type, maskedOriginal: maskOriginal(type, original) });
    return placeholder;
  }

  get count(): number {
    return this.redactions.length;
  }
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

function maskOriginal(type: PiiType, original: string): string {
  switch (type) {
    case 'CARD':
      return `****${digitsOnly(original).slice(-4)}`;
    case 'ACCOUNT':
      return `****${original.slice(-4)}`;
    case 'PHONE':
      return `****${digitsOnly(original).slice(-3)}`;
    case 'EMAIL': {
      const at = original.indexOf('@');
      return `${original.slice(0, 1)}***${original.slice(at)}`;
    }
  }
}

function redactWithContext(text: string, ctx: RedactionContext): string {
  let out = text;
  // Order matters: cards (longest digit runs) first, then labelled accounts
  // before phones so a 10-digit account number is not mistaken for a phone.
  out = out.replace(CARD_RE, (m) => ctx.placeholderFor('CARD', m));
  out = out.replace(EMAIL_RE, (m) => ctx.placeholderFor('EMAIL', m));
  out = out.replace(PREFIXED_ACCOUNT_RE, (m) => ctx.placeholderFor('ACCOUNT', m));
  out = out.replace(LABELED_ACCOUNT_RE, (_m, label: string, num: string) => label + ctx.placeholderFor('ACCOUNT', num));
  out = out.replace(PHONE_RE, (m) => ctx.placeholderFor('PHONE', m));
  return out;
}

export function redactText(text: string): RedactTextResult {
  const ctx = new RedactionContext();
  const redacted = redactWithContext(typeof text === 'string' ? text : String(text ?? ''), ctx);
  return { redacted, redactions: ctx.redactions, count: ctx.count, map: ctx.map };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function walk(value: unknown, ctx: RedactionContext, key?: string): unknown {
  if (typeof value === 'string') {
    if (key && ACCOUNT_KEY_RE.test(key) && /^\d{10,14}$/.test(value.trim())) {
      return ctx.placeholderFor('ACCOUNT', value.trim());
    }
    return redactWithContext(value, ctx);
  }
  if (typeof value === 'number') {
    if (key && ACCOUNT_KEY_RE.test(key) && Number.isInteger(value) && /^\d{10,14}$/.test(String(value))) {
      return ctx.placeholderFor('ACCOUNT', String(value));
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => walk(item, ctx, key));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = walk(v, ctx, k);
    return out;
  }
  return value;
}

/** Deep-redacts every string value (and account-keyed numbers) in a JSON-like structure. */
export function redactObject<T>(input: T): RedactObjectResult<T> {
  const ctx = new RedactionContext();
  const redacted = walk(input, ctx) as T;
  return { redacted, count: ctx.count, map: ctx.map };
}

/**
 * Restores placeholders using `map`. Cards are re-masked as ****XXXX unless
 * `opts.revealCards` is true. Unknown placeholders are left untouched.
 */
export function rehydrateText(text: string, map: Record<string, string>, opts: RehydrateOptions = {}): string {
  return text.replace(PLACEHOLDER_RE, (placeholder, type: string) => {
    const original = map[placeholder];
    if (original === undefined) return placeholder;
    if (type === 'CARD' && !opts.revealCards) return maskOriginal('CARD', original);
    return original;
  });
}
