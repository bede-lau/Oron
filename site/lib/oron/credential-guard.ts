/**
 * Shared credential guard for persistent context sent to model providers.
 *
 * Saved memories, wiki notes, older conversation turns, saved source excerpts,
 * planner history and form profiles may contain an owner's PIN, password,
 * one-time code, API key, private key, card or government identifier. A
 * sentence is withheld when it pairs a credential label with a secret-like
 * value, or when it contains a standalone secret format. Ordinary facts that
 * merely mention a label (for example "I reset my password yesterday") are kept.
 * The current explicit request is never passed through this guard.
 */
export const CREDENTIAL_PLACEHOLDER = '[credential withheld]';

const LABEL = /\b(?:pin(?:\s*(?:code|number))?|passwords?|passcodes?|passwd|passphrase|otp|one[- ]?time (?:code|password|passcode)|verification code|security code|auth(?:entication)? code|login code|2fa(?: code)?|mfa(?: code)?|api[- _]?keys?|secret(?: key)?|access token|auth token|bearer token|refresh token|session token|personal access token|(?:lock |safe |door )?combination(?: word| code)?|private key|seed phrase|recovery (?:phrase|code)s?|backup codes?|cvv|cvc|card number|(?:credit|debit|bank) card|iban|sort code|account number|routing number|swift(?: code)?|ssn|social security(?: number)?|national insurance(?: number)?|nino|passport(?: number| no)?|driv(?:er'?s|ing) licen[cs]e(?: number| no)?|tax id|ni number)\b/i;
const DIGIT_WORD = '(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)';
const SPELLED_DIGITS = new RegExp(`\\b${DIGIT_WORD}(?:[\\s,-]+${DIGIT_WORD}){2,}\\b`, 'i');
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_LIKE = new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:\\s+\\d{4})?\\b|\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:in|since|from|by|until|before|after|of|during)\\s+(?:19|20)\\d{2}\\b|\\b\\d{1,2}:\\d{2}\\b`, 'gi');
const VALUE = /\d(?:[\s.\-]?\d){2,}|(?=[A-Za-z0-9_\-+/=]*\d)(?=[A-Za-z0-9_\-+/=]*[A-Za-z])[A-Za-z0-9_\-+/=]{6,}|["'“‘][^"'”’\s]{4,}["'”’]/;
const STANDALONE = [
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{8,}/,
  /\bgh[pousr]_[A-Za-z0-9]{8,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{6,}/,
  /\bAKIA[0-9A-Z]{12,}/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /\b(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/,
  /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/,
];
const ASSIGNMENT = new RegExp(`(?:${LABEL.source})\\s*(?:(?:is|was|are|were|=|:|->|set to|changed to|reset to|now|becomes|will be)\\s*)+(?!(?:not|never|no|none|empty|blank|stored|kept|saved|managed|valid|expired|expires|due|in|at|on|the|a|an|my|your|our|their|unknown|missing|changed|reset|secure|strong|weak|required|needed|optional)\\b)["'“‘]?[^\\s.,;!?]+`, 'i');
const LABEL_LINE_BREAK = new RegExp(`(${LABEL.source})[ \\t]*[:=-]?[ \\t]*\\n+[ \\t]*(?=\\S)`, 'gi');
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

/** Collapse common obfuscations ("p.i.n", "P-I-N", "p4ssw0rd") for label detection only. */
function normalizeLabels(text: string): string {
  return text
    .replace(/\b(?:[A-Za-z][\s.\-_*]){2,}[A-Za-z]\b/g, (match) => match.replace(/[\s.\-_*]/g, ''))
    .replace(/[4@]/g, 'a').replace(/0/g, 'o').replace(/[1!|]/g, 'i').replace(/3/g, 'e').replace(/[5$]/g, 's');
}

function luhnCard(text: string): boolean {
  for (const match of text.matchAll(/\b(?:\d[ -]?){12,18}\d\b/g)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let digit = Number(digits[digits.length - 1 - i]);
      if (i % 2) { digit *= 2; if (digit > 9) digit -= 9; }
      sum += digit;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

/** True when one sentence or line carries a credential value. */
export function sentenceHasCredential(sentence: string): boolean {
  if (STANDALONE.some((pattern) => pattern.test(sentence)) || luhnCard(sentence)) return true;
  if (!LABEL.test(sentence) && !LABEL.test(normalizeLabels(sentence))) return false;
  if (ASSIGNMENT.test(sentence) || ASSIGNMENT.test(normalizeLabels(sentence))) return true;
  const withoutDates = sentence.replace(DATE_LIKE, ' ');
  return VALUE.test(withoutDates) || SPELLED_DIGITS.test(withoutDates);
}

export function containsCredential(text: unknown): boolean {
  if (typeof text !== 'string' || !text) return false;
  PRIVATE_KEY_BLOCK.lastIndex = 0;
  if (PRIVATE_KEY_BLOCK.test(text)) return true;
  return text.replace(LABEL_LINE_BREAK, '$1: ').split(/(?<=[.!?;])\s+|\n+/).some(sentenceHasCredential);
}

/** Replace each credential-bearing sentence or line, keeping every other sentence unchanged. */
export function redactCredentials<T>(text: T): T {
  if (typeof text !== 'string' || !text) return text;
  const blocks = text.replace(PRIVATE_KEY_BLOCK, CREDENTIAL_PLACEHOLDER).replace(LABEL_LINE_BREAK, '$1: ');
  return blocks.split(/((?<=[.!?;])\s+|\n+)/).map((part) => (/^\s*$/.test(part) || part === CREDENTIAL_PLACEHOLDER || !sentenceHasCredential(part) ? part : CREDENTIAL_PLACEHOLDER)).join('') as T;
}

/**
 * Guard text whose credential label may live in a neighbouring field: a record title,
 * or the previous turn ("What is my bank PIN?" then "It is 2026.").
 */
export function redactWithContext<T>(context: unknown, text: T): T {
  const redacted = redactCredentials(text);
  if (typeof redacted !== 'string' || !labelsValue(context)) return redacted;
  const label = (context as string).replace(/\s+/g, ' ').slice(-200);
  return redacted.split(/((?<=[.!?;])\s+|\n+)/).map((part) => (/^\s*$/.test(part) || part === CREDENTIAL_PLACEHOLDER || !(sentenceHasCredential(`${label} ${part}`) || isBareValue(part)) || sentenceHasCredential(label) ? part : CREDENTIAL_PLACEHOLDER)).join('') as unknown as T;
}

const TERMINAL_LABEL = new RegExp(`(?:${LABEL.source})(?:\\s+(?:is|was|are|will be))?\\s*[:=-]?$`, 'i');
/**
 * True only when the context ends by naming or asking for a credential ("Bank PIN", "password:", "What is my PIN?"),
 * so the next short value answers it. A mention inside a longer phrase ("Password manager", "Passport renewal") is not a label.
 */
function labelsValue(context: unknown): boolean {
  if (typeof context !== 'string' || !context.trim()) return false;
  const clause = context.replace(/\s+/g, ' ').trim().split(/(?<=[.!;])\s+/).pop()!.slice(-160);
  const asks = clause.endsWith('?'), text = clause.replace(/[?\s]+$/, '');
  return [text, normalizeLabels(text)].some((t) => TERMINAL_LABEL.test(t) || (asks && LABEL.test(t)));
}

/** A short reply or field (for example "It is 2026." or "sunflower") whose meaning comes from a credential label nearby. */
function isBareValue(part: string): boolean { const text = part.trim(); return !text.endsWith('?') && text.length <= 40 && text.split(/\s+/).length <= 4; }

/** Shallow guard for context records: string title/content/snippet/quote fields only. */
export function redactContextRecord<T>(record: T): T {
  if (!record || typeof record !== 'object') return record;
  const copy = { ...(record as Record<string, unknown>) };
  for (const key of ['title', 'content', 'snippet', 'quote', 'excerpt', 'preview', 'summary', 'text']) if (typeof copy[key] === 'string') copy[key] = key === 'title' ? redactCredentials(copy[key]) : redactWithContext((record as Record<string, unknown>).title, copy[key]);
  return copy as T;
}

const VALUE_SLOT = /^(?:value|values|content|text|answer|body|data|details?|notes?|description|reply|message)$/i;
const STRUCTURAL_KEY = /^(?:role|id|type|kind|status|provider|mimeType|timeZone|start|end|url|[A-Za-z]+(?:Id|Ids|At))$/;
const textOf = (item: unknown) => typeof item === 'string' ? item : item && typeof item === 'object' && !Array.isArray(item) ? Object.entries(item as Record<string, unknown>).filter(([key, v]) => typeof v === 'string' && !STRUCTURAL_KEY.test(key)).map(([, v]) => v).join(' ') : '';
const spacedKey = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
/**
 * Bounded recursive guard for model-bound structured context (pending bookings, event fields, saved requests).
 * Each string is checked with its adjacent context: the field name and the previous sibling string, so a label
 * and value split across fields or turns ("password" then "sunflower") is still withheld. Over-deep nesting is withheld.
 */
export function redactModelContext<T>(value: T, context = '', depth = 0): T {
  if (typeof value === 'string') return redactWithContext(context, value);
  if (typeof value === 'number' || typeof value === 'bigint') return (labelsValue(context) ? CREDENTIAL_PLACEHOLDER : value) as T;
  if (!value || typeof value !== 'object') return value;
  if (depth >= 8) return CREDENTIAL_PLACEHOLDER as unknown as T;
  if (Array.isArray(value)) {
    let previous = context;
    return value.map((item) => { const out = redactModelContext(item, previous, depth + 1); previous = textOf(item) || previous; return out; }) as unknown as T;
  }
  let sibling = '';
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    // Each value is read against its nearest label: its own field name when that names a credential, else for a
    // generic value slot ({label, value}, {title, content}) the previous text field or the parent context.
    // Descriptive and structural fields (date, location, role, ids) are only read against their own name.
    const name = spacedKey(key);
    out[key] = redactModelContext(item, labelsValue(name) || !VALUE_SLOT.test(key) ? name : sibling || context, depth + 1);
    if (typeof item === 'string' && !STRUCTURAL_KEY.test(key)) sibling = item;
  }
  return out as T;
}

/** Guard serialized prior chat content (string or structured reply). */
export function redactTurnContent(content: unknown): unknown {
  if (typeof content === 'string') return redactCredentials(content);
  if (!content || typeof content !== 'object') return content;
  return JSON.parse(JSON.stringify(content), (_key, value) => (typeof value === 'string' ? redactCredentials(value) : value));
}
