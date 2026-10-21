export type RouteResult = {
  tier: 'fast' | 'standard';
  reason: string;
  web: boolean;
};

export type DraftField = { label: string; value: string };
export type DraftSchema = { title: string; url: string; fields: DraftField[] };
export type DraftApproval = { id: string; hash: string; expiresAt: number };

export type ActionClassification =
  | { status: 'allow'; reason: 'read_or_draft' }
  | { status: 'reject'; reason: 'purchase_or_payment_execution' | 'external_form_submission' }
  | { status: 'requires_explicit_authorization'; reason: 'owner_memory_write' };

const APPROVAL_TTL_MS = 5 * 60 * 1000;
const MAX_DRAFT_FIELDS = 20;
const MAX_DRAFT_VALUE = 2000;
const MAX_DRAFT_TITLE = 160;
const MAX_FIELD_LABEL = 120;

const WEB_CUES = /\b(current|currently|latest|newest|today|tonight|this week|right now|up[- ]to[- ]date|recent|price|prices|pricing|cost|costs|rate|rates|scout|look up|search the web|browse|research)\b|\b(?:on|via|using|search(?:\s+for)?)\s+google(?:\s+maps)?\b/i;
const STANDARD_CUES = /\b(summarize|summarise|synthesize|synthesise|compare|comparison|research|analy[sz]e|analysis|brief|briefing|form|forms|long|detailed|step[- ]by[- ]step|plan|pros and cons|trade[- ]?offs)\b/i;

/** Cheap deterministic routing. options.web means the caller explicitly requested web use. */
export function routeTask(text: string, options: { web?: boolean } = {}): RouteResult {
  const normalized = typeof text === 'string' ? text.trim() : '';
  const web = options.web === true || WEB_CUES.test(normalized);
  const standard = STANDARD_CUES.test(normalized) || normalized.length >= 700 || (normalized.match(/\n/g)?.length ?? 0) >= 8;
  if (web) {
    return {
      tier: standard ? 'standard' : 'fast',
      reason: standard ? 'research_or_multi_step_task_needs_current_sources' : 'current_or_external_information_requested',
      web: true
    };
  }
  return {
    tier: standard ? 'standard' : 'fast',
    reason: standard ? 'synthesis_or_multi_step_task' : 'short_direct_task',
    web: false
  };
}

/**
 * Classify execution intent. Cost research/scouting remains allowed; only an actual
 * purchase/payment or external form submission is rejected. Owner-memory mutation
 * requires the caller to pass trusted explicit authorization context.
 */
export function classifyAction(
  text: string,
  options: { ownerMemoryWriteAuthorized?: boolean } = {}
): ActionClassification {
  const value = text.trim();
  const memoryMutation = /\b(remember|save to memory|store in memory|update my memory|change my preferences|forget)\b/i.test(value);
  if (memoryMutation && options.ownerMemoryWriteAuthorized !== true) {
    return { status: 'requires_explicit_authorization', reason: 'owner_memory_write' };
  }
  const executionLead = /^(?:(?:please|can you|could you|would you|go ahead and|i want you to)\s+)?(?:check\s*out|place\s+(?:the\s+)?order|buy|purchase|pay\s+(?:for|the)|make\s+(?:the\s+)?payment|confirm\s+(?:the\s+)?purchase|complete\s+(?:the\s+)?order)\b/i;
  const purchaseExecution = executionLead.test(value) &&
    !/\b(how much|what does|price|prices|pricing|cost|costs|compare|scout|research|find|look(?:ing)? for)\b/i.test(value);
  if (purchaseExecution) return { status: 'reject', reason: 'purchase_or_payment_execution' };
  if (/\b(?:fill(?:\s+in)?|complete)\b.{0,80}\bform\b.{0,80}\bsubmit\b|\bsubmit\b.{0,80}\bform\b/i.test(value)) {
    return { status: 'reject', reason: 'external_form_submission' };
  }
  return { status: 'allow', reason: 'read_or_draft' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!expected.includes(key)) throw new TypeError(`Unexpected ${label} field: ${key}`);
  }
}

function stringValue(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
  if (value.length === 0 || value.trim().length === 0) throw new TypeError(`${label} must not be empty`);
  if (value.length > maxLength) throw new RangeError(`${label} exceeds ${maxLength} UTF-16 code units`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)) throw new TypeError(`${label} contains control characters`);
  return value;
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}

function safeHttpsUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007F]/u.test(value)) {
    throw new TypeError('Draft URL must be a safe absolute HTTPS URL');
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new TypeError('Draft URL must be a safe absolute HTTPS URL'); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || !host || url.username || url.password || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || isPrivateIpv4(host) || host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:') || host === '::') {
    throw new TypeError('Draft URL must be a public, credential-free HTTPS destination');
  }
  return url.toString();
}

const SENSITIVE_LABEL = /\b(payment|credit\s*card|debit\s*card|card\s*(?:number|no\.?|security|verification|expiry|expiration)|cardholder|cvv|cvc|security\s*code|bank\s*(?:account|routing)|routing\s*(?:number|no\.?)|account\s*(?:number|no\.?)|password|passcode|passphrase|pin|ssn|social\s*security|tax\s*id)\b/i;

/** Validate a web autofill draft only; this does not submit it to Luma or any website. */
export function normalizeDraft(input: unknown): DraftSchema {
  let value = input;
  if (typeof value === 'string') {
    try { value = JSON.parse(value) as unknown; }
    catch { throw new TypeError('Draft must be valid JSON or an object'); }
  }
  if (!isRecord(value)) throw new TypeError('Draft must be an object');
  exactKeys(value, ['title', 'url', 'fields'], 'draft');
  const title = stringValue(value.title, 'title', MAX_DRAFT_TITLE);
  const url = safeHttpsUrl(value.url);
  if (!Array.isArray(value.fields) || value.fields.length > MAX_DRAFT_FIELDS) {
    throw new RangeError(`fields must be an array with at most ${MAX_DRAFT_FIELDS} entries`);
  }
  const fields = value.fields.map((field, index) => {
    if (!isRecord(field)) throw new TypeError(`fields[${index}] must be an object`);
    exactKeys(field, ['label', 'value'], `fields[${index}]`);
    const label = stringValue(field.label, `fields[${index}].label`, MAX_FIELD_LABEL);
    const fieldValue = field.value === '' ? '' : stringValue(field.value, `fields[${index}].value`, MAX_DRAFT_VALUE);
    if (SENSITIVE_LABEL.test(label)) throw new TypeError(`Sensitive field rejected: ${label}`);
    return { label, value: fieldValue };
  });
  return { title, url, fields };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

/** SHA-256 of a versioned canonical payload; object keys sort, field array order is preserved. */
export async function hashDraft(input: unknown): Promise<string> {
  const draft = normalizeDraft(input);
  const canonical = canonicalJson({ version: 1, title: draft.title, url: draft.url, fields: draft.fields });
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Create an expiring approval record; approvalId must come from the caller's secure ID source. */
export function createApproval(hash: string, approvalId: string, nowMs = Date.now()): DraftApproval {
  if (!/^[0-9a-f]{64}$/i.test(hash)) throw new TypeError('hash must be a SHA-256 hex digest');
  if (!approvalId || approvalId.length > 200) throw new TypeError('approvalId must be a non-empty identifier');
  if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be finite');
  return { id: approvalId, hash: hash.toLowerCase(), expiresAt: nowMs + APPROVAL_TTL_MS };
}

/**
 * Verify the exact normalized draft and expiry, then delegate atomic one-use consumption
 * to external state. `consume` must return false for an already-consumed/unknown approval.
 */
export async function verifyDraftApproval(
  input: unknown,
  approval: DraftApproval,
  consume: (approvalId: string, expectedHash: string, expiresAt: number) => boolean | Promise<boolean>,
  nowMs = Date.now()
): Promise<boolean> {
  if (!isRecord(approval) || typeof approval.id !== 'string' || !/^[0-9a-f]{64}$/i.test(approval.hash) ||
      !Number.isFinite(approval.expiresAt) || !Number.isFinite(nowMs) || approval.expiresAt <= nowMs ||
      approval.expiresAt > nowMs + APPROVAL_TTL_MS) return false;
  const actualHash = await hashDraft(input);
  if (!constantTimeEqual(actualHash, approval.hash.toLowerCase())) return false;
  return await consume(approval.id, actualHash, approval.expiresAt);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}
