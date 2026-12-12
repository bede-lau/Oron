/**
 * Code-owned workflow contracts: plan/run/template types, the module registry,
 * strict plan validation, canonical hashing and template parameterization.
 * Nothing here performs I/O; model output is untrusted until it passes here.
 */
import { containsPrivateDetail } from './behavior-learning.ts';
import type { SourceRevisionRef } from './source-revision-proof';
import type { InheritedSourceProof } from './inherited-source-proof';

export const WORKFLOW_LIMITS = {
  maxSteps: 12, maxInvocations: 24, maxPlanningCalls: 3, maxReplans: 2, maxActions: 3,
  tickMs: 15_000, leaseMs: 120_000, readRetries: 1, plannerTimeoutMs: 30_000, plannerMaxOutputTokens: 2_000,
  moduleTimeoutMs: 30_000, maxSlots: 8, maxLiteralChars: 500, maxSlotChars: 500, eligibleMessages: 10, messageScan: 64,
  shortlist: 3, promotionSuccesses: 3,
} as const;

export const WORKFLOW_FAMILIES = ['research-summary', 'mail-digest', 'cross-source-brief', 'research-and-capture'] as const;
export type WorkflowFamily = typeof WORKFLOW_FAMILIES[number];
export const SLOT_TYPES = ['request_text', 'public_query', 'text', 'email_address', 'notion_page', 'iso_date', 'tool_arguments'] as const;
export type SlotType = typeof SLOT_TYPES[number];
export type FieldType = 'evidence' | 'text' | 'citations' | 'iso_datetime' | 'timezone' | 'url' | 'iso_date' | 'email_address' | 'notion_page' | 'request_text' | 'public_query' | 'tool_arguments';
export type ActionKind = 'email' | 'calendar' | 'task' | 'notion';

export type InputBinding =
  | { name: string; source: 'literal'; value: string }
  | { name: string; source: 'slot'; slot: string }
  | { name: string; source: 'step'; fromStep: string; field: string };
export type WorkflowStep = { id: string; module: string; version: number; dependsOn: string[]; inputs: InputBinding[]; required: boolean };
export type WorkflowSlot = { name: string; type: SlotType; value: string };
export type WorkflowTemplateRef = { versionId: string; artifactHash: string; lifecycleRevision: number; state: 'candidate' | 'verified' };
export type WorkflowPlan = {
  version: 1; family: WorkflowFamily; objective: string; scope: { selectedSourceIds: string[] | null };
  slots: WorkflowSlot[]; capabilities: string[]; steps: WorkflowStep[]; gates: string[];
  budgets: { maxSteps: number; maxInvocations: number; maxPlanningCalls: number; maxReplans: number };
  template: WorkflowTemplateRef | null;
};
export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'blocked' | 'awaiting_approval' | 'paused_unknown' | 'needs_input' | 'skipped';
export type RunStatus = 'planned' | 'running' | 'needs_input' | 'awaiting_approval' | 'paused_unknown' | 'partial' | 'succeeded' | 'failed' | 'cancelled' | 'stale';
export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['partial', 'succeeded', 'failed', 'cancelled', 'stale'];
export type GmailReadSelection = { sourceId: string; messageIds: string[] };
export type StepState = { status: StepStatus; attempts: number; output?: Record<string, unknown>; actionId?: string; detail?: string; verified?: boolean; evidenceWitness?: string; gmailRead?: GmailReadSelection };
export type WorkflowLearningIdentity = { enabled: boolean; generation: number };
export type WorkflowRun = {
  id: string; owner: string; conversationId: string; requestId: string; planRevision: number; planHash: string; plan: WorkflowPlan;
  privacyRevision: number; status: RunStatus; steps: Record<string, StepState>; actionIds: string[];
  lineage: { sourceRevisions: Array<SourceRevisionRef & { revision: string | number }>; contextMessageRefs: Array<{ id: string; conversationId: string }>; selectedSourceIds: string[] | null;
    /** Exact reviewed-memory and wiki revisions reached through recalled history (raw evidence snapshots are never persisted). */
    memoryRevisions?: Array<{ id: string; updatedAt: number }>; wikiRevisions?: Array<{ id: string; updatedAt: number; version?: number | null }>;
    inheritedSourceProof?: InheritedSourceProof;
    /** Content-free identities of the provider connections fresh reads actually used. */
    connections?: Array<{ provider: 'google'; field: 'googleRefreshToken' | 'googleAccessToken'; fingerprint: string }> };
  budget: { invocations: number; planningCalls: number; replans: number };
  lease: { fence: number; until: number };
  /** Evaluation fixture runs are never persisted and never count as real successes. */
  realWorld: boolean; learningRecorded?: boolean;
  /** Immutable learning identity snapshotted at initial request admission; learning writes require it unchanged. */
  learning?: WorkflowLearningIdentity;
  /** Original signed Telegram thread for private receipt and next-review delivery, when present. */
  telegramOutcomePair?: { chatId: string; userId: string };
  /** Direct client-ID runs: until their own answer commits, every claim/progress/draft requires this conversation head. */
  headBinding?: { id: string | null };
  /** Immutable original owner request; the only authority for child public queries (never the model-written objective). */
  requestText?: string; requestTimeZone?: string; summary?: string; citations?: Array<{ title: string; url: string }>; limitations: string[];
  createdAt: number; updatedAt: number;
};
export type WorkflowTemplateVersion = {
  id: string; family: WorkflowFamily; label: string; artifactHash: string; schemaHash: string;
  slots: Array<{ name: string; type: SlotType }>; steps: WorkflowStep[]; capabilities: string[]; actionKinds: ActionKind[];
  modules: Record<string, number>; verifiers: Record<string, string>; scopeSafe: boolean; createdAt: number;
};
export type WorkflowTemplateLifecycle = {
  id: string; versionId: string; artifactHash: string; state: 'candidate' | 'verified' | 'disabled'; revision: number;
  successRequestIds: string[]; successRunIds: string[]; failureCount: number; failureRequestIds?: string[]; lastFailureAt: number | null; lastSuccessAt: number | null;
  lastResult: RunStatus | null; evaluationId: string | null; updatedAt: number;
};
export type WorkflowRouteDecision =
  | { kind: 'novel' }
  | { kind: 'candidate'; template: WorkflowTemplateVersion; lifecycle: WorkflowTemplateLifecycle }
  | { kind: 'direct'; template: WorkflowTemplateVersion; lifecycle: WorkflowTemplateLifecycle; slots: WorkflowSlot[] };

type InputSpec = { type: FieldType; required: boolean; sources: Array<'literal' | 'slot' | 'step'>; multiple?: boolean };
export type ModuleContract = {
  id: string; version: number; label: string; capability: string; inputs: Record<string, InputSpec>; outputs: Record<string, FieldType>;
  sideEffect: 'none' | 'external'; actionKind?: ActionKind; liveProvider: boolean; selectedScopeAllowed: boolean;
  retry: 'transient_read' | 'never'; timeoutMs: number; verifier: string;
};
const read = (type: FieldType, required = true): InputSpec => ({ type, required, sources: ['slot', 'literal'] });
const fromStep = (type: FieldType, required = true, multiple = false): InputSpec => ({ type, required, sources: ['step'], multiple });
const any = (type: FieldType, required = true): InputSpec => ({ type, required, sources: ['literal', 'slot', 'step'] });
const evidenceOut = { evidence: 'evidence' } as const;
const receiptOut = { receiptUrl: 'url', externalId: 'text' } as const;

/** The only modules a plan may compose. Each wraps an existing Oron adapter. */
export const WORKFLOW_MODULES: Record<string, ModuleContract> = {
  'gmail.search': { id: 'gmail.search', version: 1, label: 'Search Gmail', capability: 'gmail.read', inputs: { query: read('request_text') }, outputs: evidenceOut, sideEffect: 'none', liveProvider: true, selectedScopeAllowed: false, retry: 'transient_read', timeoutMs: 30_000, verifier: 'provider_search_completed_with_provenance@1' },
  'drive.lookup': { id: 'drive.lookup', version: 1, label: 'Find a Drive file', capability: 'drive.read', inputs: { name: read('text') }, outputs: evidenceOut, sideEffect: 'none', liveProvider: true, selectedScopeAllowed: false, retry: 'transient_read', timeoutMs: 30_000, verifier: 'unique_named_file_with_provenance@1' },
  'sources.search': { id: 'sources.search', version: 1, label: 'Search saved sources', capability: 'sources.read', inputs: { query: read('request_text') }, outputs: evidenceOut, sideEffect: 'none', liveProvider: false, selectedScopeAllowed: true, retry: 'transient_read', timeoutMs: 20_000, verifier: 'scoped_saved_evidence_with_revision@1' },
  // Public research accepts only a validated public-query slot: never another step's
  // output, a mixed private-app request, or private/contact/sensitive wording.
  'web.research': { id: 'web.research', version: 2, label: 'Research the public web', capability: 'web.search', inputs: { query: { type: 'public_query', required: true, sources: ['slot'] } }, outputs: evidenceOut, sideEffect: 'none', liveProvider: true, selectedScopeAllowed: false, retry: 'transient_read', timeoutMs: 90_000, verifier: 'public_citations_returned@1' },
  // A bounded read-only research child: public_query slot only, minimal context, deadline, cited public evidence.
  'research.subtask': { id: 'research.subtask', version: 1, label: 'Research subtask (public web)', capability: 'research.subtask', inputs: { query: { type: 'public_query', required: true, sources: ['slot'] } }, outputs: evidenceOut, sideEffect: 'none', liveProvider: true, selectedScopeAllowed: false, retry: 'never', timeoutMs: 30_000, verifier: 'child_done_and_parent_current' },
  // A reviewed remote MCP tool: exact connection + tool from the owner-approved set, arguments as a bounded JSON text slot; output is untrusted evidence.
  'mcp.tool': { id: 'mcp.tool', version: 1, label: 'Call a reviewed MCP tool', capability: 'mcp.remote.read', inputs: { connection: { type: 'text', required: true, sources: ['slot'] }, tool: { type: 'text', required: true, sources: ['slot'] }, arguments: { type: 'tool_arguments', required: false, sources: ['slot'] } }, outputs: evidenceOut, sideEffect: 'none', liveProvider: true, selectedScopeAllowed: false, retry: 'never', timeoutMs: 20_000, verifier: 'untrusted_tool_evidence@1' },
  'links.read': { id: 'links.read', version: 1, label: 'Read linked public pages', capability: 'links.read', inputs: { evidence: fromStep('evidence') }, outputs: evidenceOut, sideEffect: 'none', liveProvider: true, selectedScopeAllowed: false, retry: 'transient_read', timeoutMs: 30_000, verifier: 'trusted_host_trace@1' },
  'evidence.synthesize': { id: 'evidence.synthesize', version: 1, label: 'Summarise the evidence', capability: 'reasoning.synthesize', inputs: { evidence: fromStep('evidence', true, true), question: read('request_text') }, outputs: { summary: 'text', citations: 'citations' }, sideEffect: 'none', liveProvider: false, selectedScopeAllowed: true, retry: 'never', timeoutMs: 60_000, verifier: 'grounded_citations_or_abstention@1' },
  'evidence.extract_event': { id: 'evidence.extract_event', version: 1, label: 'Extract event details', capability: 'reasoning.extract', inputs: { evidence: fromStep('evidence', true, true) }, outputs: { title: 'text', start: 'iso_datetime', end: 'iso_datetime', timeZone: 'timezone', location: 'text', sourceUrl: 'url' }, sideEffect: 'none', liveProvider: false, selectedScopeAllowed: true, retry: 'never', timeoutMs: 45_000, verifier: 'verbatim_quote_and_valid_datetime@1' },
  'request.calendar_event': { id: 'request.calendar_event', version: 1, label: 'Check the requested event details', capability: 'reasoning.request_event', inputs: {}, outputs: { title: 'text', start: 'iso_datetime', end: 'iso_datetime', timeZone: 'timezone', location: 'text', description: 'text', visibility: 'text' }, sideEffect: 'none', liveProvider: false, selectedScopeAllowed: true, retry: 'never', timeoutMs: 1_000, verifier: 'exact_current_request_event@1' },
  'action.email': { id: 'action.email', version: 1, label: 'Prepare an email', capability: 'action.email', actionKind: 'email', inputs: { to: { type: 'email_address', required: true, sources: ['slot'] }, subject: any('text'), body: any('text') }, outputs: receiptOut, sideEffect: 'external', liveProvider: true, selectedScopeAllowed: true, retry: 'never', timeoutMs: 20_000, verifier: 'approved_action_verified_receipt@1' },
  'action.calendar': { id: 'action.calendar', version: 1, label: 'Prepare a calendar event', capability: 'action.calendar', actionKind: 'calendar', inputs: { title: any('text'), start: fromStep('iso_datetime'), end: fromStep('iso_datetime'), timeZone: fromStep('timezone'), location: any('text', false), description: any('text', false), visibility: fromStep('text', false) }, outputs: receiptOut, sideEffect: 'external', liveProvider: true, selectedScopeAllowed: true, retry: 'never', timeoutMs: 20_000, verifier: 'approved_action_verified_receipt@1' },
  'action.task': { id: 'action.task', version: 1, label: 'Prepare a Google task', capability: 'action.task', actionKind: 'task', inputs: { title: any('text'), notes: any('text', false), due: { type: 'iso_date', required: false, sources: ['slot'] } }, outputs: receiptOut, sideEffect: 'external', liveProvider: true, selectedScopeAllowed: true, retry: 'never', timeoutMs: 20_000, verifier: 'approved_action_verified_receipt@1' },
  'action.notion': { id: 'action.notion', version: 1, label: 'Prepare a Notion update', capability: 'action.notion', actionKind: 'notion', inputs: { pageId: { type: 'notion_page', required: true, sources: ['slot'] }, text: any('text') }, outputs: receiptOut, sideEffect: 'external', liveProvider: true, selectedScopeAllowed: true, retry: 'never', timeoutMs: 20_000, verifier: 'approved_action_verified_receipt@1' },
};

/** Compatible field types: a step output may feed an input of the same or a text-compatible type. */
function compatible(output: FieldType, input: FieldType) {
  if (output === input) return true;
  return input === 'text' && ['text', 'url', 'iso_datetime', 'timezone'].includes(output);
}
function slotFieldType(type: SlotType): FieldType { return type; }
function slotCompatible(slot: SlotType, input: FieldType) {
  if (slot === input) return true;
  return input === 'text' && (slot === 'request_text' || slot === 'text' || slot === 'public_query');
}

const ID = /^[a-z][a-z0-9_]{0,23}$/;
const SECRET = /\b(?:bearer\s+[a-z0-9._-]{8,}|sk-[a-z0-9]{12,}|api[_-]?key|password|passcode|access[_-]?token|refresh[_-]?token)\b|[A-Za-z0-9+/_-]{40,}/i;
const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/;

function clauseActionKinds(text: string): ActionKind[] {
  const kinds = new Set<ActionKind>();
  if (/\b(?:send|email|e-mail|draft|write|compose)\b[^.!?]{0,80}\b(?:e-?mail|message)?\b[^.!?]{0,80}\bto\s+[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(text) || /\b(?:email|e-mail)\s+(?:it|this|that|them|the summary|a summary|the results)?\s*to\s+[^\s@]+@/i.test(text)) kinds.add('email');
  if (/\b(?:add|create|schedule|put|book|save)\b[^.!?]{0,80}\b(?:to|on|in)\s+(?:my\s+)?(?:google\s+)?calendar\b|\bcalendar\s+(?:event|entry|invite)\b|\b(?:add|create|schedule)\b[^.!?]{0,40}\b(?:an?\s+)?(?:event|meeting|appointment)\b/i.test(text)) kinds.add('calendar');
  if (/\b(?:add|create|draft|make|set)\b[^.!?]{0,60}\b(?:google\s+)?(?:task|to-?do|reminder)\b|\bto my (?:google )?tasks\b/i.test(text)) kinds.add('task');
  if (/\b(?:add|append|save|write|update|put)\b[^.!?]{0,80}\b(?:to|in|into|on)\s+(?:my\s+)?(?:the\s+)?(?:[\w-]+\s+){0,4}?notion\b|\bnotion\s+page\b[^.!?]{0,40}\b(?:add|append|update)\b/i.test(text)) kinds.add('notion');
  return [...kinds];
}

/** Positive owner directives only. Keep the original text for exact request-backed fields. */
export function requestedActionClauses(message: string) {
  const masked = stripQuotedData(message);
  const result: Array<{ kind: ActionKind; text: string }> = [];
  for (const sentence of masked.matchAll(/\S[\s\S]*?(?=$|(?<=[.!?;])\s+|\s+but\s+)/gi)) {
    let [data] = sentence;
    if (NOT_POSITIVE.test(data) || REPORTED.test(data)) continue;
    let offset = sentence.index;
    // A completion gate may follow an already requested write. It grants no new action by itself.
    const gate = result.length && /^after\s+(?:that|the|it)\b[^,.;!?]{0,80}\b(?:is\s+)?(?:verified|confirmed|completed|created|sent)\s*,\s*/i.exec(data);
    if (gate) { data = data.slice(gate[0].length); offset += gate[0].length; }
    const boundaries = [...data.matchAll(new RegExp(DIRECTIVE_BOUNDARY.source, 'gi'))];
    let start = 0;
    for (const boundary of [...boundaries, { index: data.length, 0: '' }]) {
      const end = boundary.index;
      const directive = data.slice(start, end).trim();
      if (DIRECTIVE_START.test(directive)) {
        for (const kind of clauseActionKinds(directive)) result.push({ kind, text: message.slice(offset + start, offset + end).trim() });
      }
      start = end + boundary[0].length;
    }
  }
  return result;
}

export function requestedActionKinds(message: string): ActionKind[] {
  return [...new Set(requestedActionClauses(message).map(clause => clause.kind))].sort();
}

/** Parse the router's ordered request against this owner turn, before any provider call. */
export function reviewedOrderFromTurn(message: string, args: Record<string, unknown>): ActionKind[] | null {
  if (!exactKeys(args, ['actions']) || !Array.isArray(args.actions) || args.actions.length > WORKFLOW_LIMITS.maxActions) return null;
  const masked = stripQuotedData(message);
  const spans = [...masked.matchAll(/\S[\s\S]*?(?=$|(?<=[.!?;])\s+|\s+but\s+)/gi)];
  const seen: Array<[number, number]> = [];
  const order: ActionKind[] = [];
  for (const action of args.actions) {
    if (!isObject(action) || !exactKeys(action, ['kind', 'instruction']) ||
      !['email', 'calendar', 'task', 'notion'].includes(String(action.kind)) || typeof action.instruction !== 'string') return null;
    const instruction = action.instruction.trim();
    if (instruction.length < 3 || instruction.length > 240) return null;
    const start = message.indexOf(instruction);
    const end = start + instruction.length;
    const sentence = spans.find(span => span.index <= start && span.index + span[0].length >= end);
    if (!sentence || !/^[\p{L}\p{N}]/u.test(masked.slice(start, end)) || NOT_POSITIVE.test(sentence[0]) ||
      REPORTED.test(sentence[0]) || seen.some(([a, b]) => start < b && a < end)) return null;
    seen.push([start, end]);
    order.push(action.kind as ActionKind);
  }
  // The recognizer can spot an explicit kind/order mismatch, but does not supply actions itself.
  let next = 0;
  for (const { kind } of requestedActionClauses(message)) {
    const index = order.indexOf(kind, next);
    if (index < 0) return null;
    next = index + 1;
  }
  // Chat-only instructions never authorize an external action.
  if (order.length && /\b(?:in (?:this|the) chat|as an explanation|without sending (?:an? )?(?:external )?(?:email|e-mail))\b/i.test(masked)) return null;
  return order;
}

export type ValidationContext = {
  message: string; selectedSourceIds: string[] | null; availableCapabilities: ReadonlySet<string>;
  notionTargets: ReadonlyArray<{ title: string; pageId: string }>; requestedActions: readonly ActionKind[];
  reviewedOrder?: readonly ActionKind[];
};
export type ValidationResult = { ok: true; plan: WorkflowPlan } | { ok: false; reason: string; unsupported?: string[] };

function isObject(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, keys: string[]) { return Object.keys(value).sort().join(',') === [...keys].sort().join(','); }

/** Validate one slot value against the current request; never accept an invented destination. */
export function validateSlotValue(slot: WorkflowSlot, ctx: Pick<ValidationContext, 'message' | 'notionTargets'>): string | null {
  const value = slot.value;
  if (typeof value !== 'string' || !value.trim() || value.length > WORKFLOW_LIMITS.maxSlotChars || value.includes('\0') || SECRET.test(value)) return 'invalid slot value';
  if (slot.type === 'email_address') return EMAIL.test(value) && ctx.message.toLowerCase().includes(value.toLowerCase()) ? null : 'the email address must appear in your request';
  if (slot.type === 'notion_page') return ctx.notionTargets.some(target => target.pageId === value) ? null : 'unknown Notion page';
  if (slot.type === 'iso_date') {
    if (!/^\d{4}-\d\d-\d\d$/.test(value)) return 'invalid date';
    const time = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? null : 'invalid date';
  }
  if (slot.type === 'public_query') return publicQueryProblem(value, ctx.message);
  if (slot.type === 'tool_arguments') {
    // Remote tool arguments leave the owner's trust boundary: a JSON object whose every string value is made only of the request's own non-private words.
    let parsed: unknown; try { parsed = JSON.parse(value); } catch { return 'tool arguments must be a JSON object'; }
    if (!isObject(parsed)) return 'tool arguments must be a JSON object';
    const strings: string[] = []; const walk = (node: unknown, depth: number) => { if (depth > 3) { strings.push('\0'); return; } if (typeof node === 'string') strings.push(node); else if (Array.isArray(node)) node.forEach(item => walk(item, depth + 1)); else if (isObject(node)) Object.values(node).forEach(item => walk(item, depth + 1)); };
    walk(parsed, 0);
    for (const text of strings) { if (text.includes('\0')) return 'tool arguments are too deep'; if (text.trim()) { const problem = publicQueryProblem(text, ctx.message); if (problem) return `tool argument: ${problem}`; } }
    return null;
  }
  return null;
}

/** Remove quoted/code data (double, curly, backtick and ASCII single quotes) while keeping contractions such as don't. */
export function stripQuotedData(message: string) {
  return message.replace(/```[\s\S]*?```/g, m => ' '.repeat(m.length)).replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|`[^`\n]*`|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu, m => ' '.repeat(m.length)).replace(/^\s*>.*$/gm, m => ' '.repeat(m.length));
}
const NOT_POSITIVE = /\b(?:don't|do not|never|not|no need|without|maybe|perhaps|possibly|might|someday|if|unless|whether|should i|would it|in case|hypothetically|for example)\b/i;
/** Reported or attributed instructions are data, not owner directives. */
const REPORTED = /\b(?:told|tells|asked|asks|says|said|wants|wanted|suggested|suggests|recommended|recommends|instructed|instructs|mentioned|mentions|wrote|writes|claims|claimed|reminded|reminds|according to)\b/i;
const POLITE_PREFIX = String.raw`(?:(?:please|also|then|and|now|just|first|next|finally|kindly)\s+|(?:can|could|would|will) you\s+(?:please\s+)?|i(?:'d| would) like you to\s+|i want you to\s+|i need you to\s+|go ahead and\s+|help me\s+)*`;
const DIRECTIVE_VERBS = String.raw`(?:add|create|schedule|put|book|save|make|set|send|email|e-mail|draft|write|compose|append|update|find|search|check|read|look|summari[sz]e|research|reply|forward|remind)`;
const DIRECTIVE_START = new RegExp(String.raw`^${POLITE_PREFIX}${DIRECTIVE_VERBS}\b`, 'i');
const DIRECTIVE_BOUNDARY = new RegExp(String.raw`\s*(?:,|\band then\b|\bthen\b|\band\b)\s+(?=${POLITE_PREFIX}${DIRECTIVE_VERBS}\b)`, 'i');
/** A positive, unquoted, non-tentative explicit public-search directive, or null. */
function explicitPublicDirective(message: string): { query: string } | null {
  const data = stripQuotedData(message);
  const match = EXPLICIT_PUBLIC.exec(data);
  if (!match) return null;
  const sentenceStart = Math.max(data.lastIndexOf('.', match.index), data.lastIndexOf('!', match.index), data.lastIndexOf('?', match.index), data.lastIndexOf(';', match.index)) + 1;
  // The complete directive sentence (before and after the verb) must be positive and
  // unconditional, and no other clause in the request may deny or defer the search.
  const after = data.slice(match.index);
  const sentenceEnd = match.index + (after.search(/[.!?;]/) < 0 ? after.length : after.search(/[.!?;]/));
  const sentence = data.slice(sentenceStart, sentenceEnd);
  if (NOT_POSITIVE.test(sentence) || REPORTED.test(sentence) || /\b(?:later|yet|until|once|after i|before i|confirm|wait|hold off|first ask|pending)\b/i.test(sentence)) return null;
  // The directive clause itself must start with politeness then the search verb (owner directive construction).
  const clauseStart = Math.max(sentenceStart, ...[',', ' and ', ' then '].map(sep => { const at = data.toLowerCase().lastIndexOf(sep, match.index); return at < 0 ? -1 : at + sep.length; }));
  if (!new RegExp(String.raw`^${POLITE_PREFIX}$`, 'i').test(data.slice(clauseStart, match.index).trim() ? data.slice(clauseStart, match.index).trim() + ' ' : '')) return null;
  if (/\b(?:do not|don't|never|no need to|not)\s+(?:actually\s+|yet\s+)?(?:search|look (?:it )?up|research|browse)\b/i.test(data)) return null;
  const end = match.index + match[0].length;
  // The searched words must themselves be unquoted owner text, not quoted data.
  if (data.charAt(end) !== message.charAt(end)) return null;
  return { query: message.slice(end) };
}
const PRIVATE_APP = /\b(?:gmail|inbox|e-?mails?|mailbox|google drive|my drive|my (?:saved )?(?:notes|sources|documents|files|calendar)|notion)\b/i;
const EXPLICIT_PUBLIC = /\b(?:search (?:the web|online|the internet) for|look up online|web search for)\s+/i;
/**
 * Public-query provenance policy: a public query uses only words the owner wrote
 * in this request (never copied history or source text), never names private
 * apps, and carries private/contact/sensitive detail only when the owner
 * explicitly asked to search the web for exactly that wording.
 */
export function publicQueryProblem(value: string, message: string): string | null {
  const query = value.trim();
  if (query.length < 3 || query.length > 200) return 'invalid public query';
  if (PRIVATE_APP.test(query)) return 'a public query cannot include private app requests';
  const allowed = new Set(message.toLowerCase().match(/[\p{L}\p{N}'-]+/gu) || []);
  const tokens = query.toLowerCase().match(/[\p{L}\p{N}'-]+/gu) || [];
  if (!tokens.length || tokens.some(token => token.length > 2 && !allowed.has(token))) return 'a public query may only use words from your request';
  if (containsPrivateDetail(query)) {
    const explicit = explicitPublicDirective(message);
    if (!explicit || !explicit.query.toLowerCase().startsWith(query.toLowerCase())) return 'a public query cannot include private details you did not ask to search for';
  }
  return null;
}
/** Deterministic public query for reuse: the explicit "search the web for X" clause, if valid. */
export function explicitPublicQuery(message: string): string | null {
  const explicit = explicitPublicDirective(message);
  if (!explicit) return null;
  const query = explicit.query.split(/\s+(?:and then|then|and)\s+|[.;!?]/i)[0]!.trim();
  return query && !publicQueryProblem(query, message) ? query : null;
}

/** Strictly validate a candidate plan (from a model or an instantiated template). */
export function validateWorkflowPlan(raw: unknown, ctx: ValidationContext): ValidationResult {
  const fail = (reason: string, unsupported?: string[]): ValidationResult => ({ ok: false, reason, ...(unsupported ? { unsupported } : {}) });
  if (!isObject(raw) || !exactKeys(raw, ['version', 'family', 'objective', 'scope', 'slots', 'capabilities', 'steps', 'gates', 'budgets', 'template'])) return fail('unknown or missing plan keys');
  if (raw.version !== 1 || !(WORKFLOW_FAMILIES as readonly string[]).includes(raw.family as string)) return fail('unsupported family or version');
  if (typeof raw.objective !== 'string' || !raw.objective.trim() || raw.objective.length > 1_000) return fail('invalid objective');
  if (!isObject(raw.scope) || !exactKeys(raw.scope, ['selectedSourceIds']) || JSON.stringify(raw.scope.selectedSourceIds ?? null) !== JSON.stringify(ctx.selectedSourceIds)) return fail('source scope changed');
  if (!Array.isArray(raw.slots) || raw.slots.length > WORKFLOW_LIMITS.maxSlots) return fail('too many slots');
  const slots = new Map<string, WorkflowSlot>();
  for (const slot of raw.slots) {
    if (!isObject(slot) || !exactKeys(slot, ['name', 'type', 'value']) || typeof slot.name !== 'string' || !ID.test(slot.name) || slots.has(slot.name) || !(SLOT_TYPES as readonly string[]).includes(slot.type as string)) return fail('invalid slot');
    const typed = slot as WorkflowSlot;
    const problem = validateSlotValue(typed, ctx);
    if (problem) return fail(problem);
    slots.set(typed.name, typed);
  }
  if (!Array.isArray(raw.steps) || !raw.steps.length) return fail('a plan needs steps');
  if (raw.steps.length > WORKFLOW_LIMITS.maxSteps) return fail('over the step budget');
  const steps = new Map<string, WorkflowStep>();
  const unsupported: string[] = [];
  for (const step of raw.steps) {
    if (!isObject(step) || !exactKeys(step, ['id', 'module', 'version', 'dependsOn', 'inputs', 'required']) || typeof step.id !== 'string' || !ID.test(step.id) || steps.has(step.id)) return fail('invalid step');
    if (typeof step.module !== 'string' || !Object.hasOwn(WORKFLOW_MODULES, step.module)) return fail('unknown module');
    const contract = WORKFLOW_MODULES[step.module]!;
    if (step.version !== contract.version) return fail('unsupported module version');
    if (!Array.isArray(step.dependsOn) || step.dependsOn.some(dep => typeof dep !== 'string') || new Set(step.dependsOn).size !== step.dependsOn.length || typeof step.required !== 'boolean' || !Array.isArray(step.inputs)) return fail('invalid step fields');
    if (!ctx.availableCapabilities.has(contract.capability) || (ctx.selectedSourceIds && !contract.selectedScopeAllowed)) unsupported.push(contract.label);
    steps.set(step.id, step as WorkflowStep);
  }
  if (unsupported.length) return fail('unsupported capability', [...new Set(unsupported)]);
  // Dependencies exist and the graph is acyclic.
  for (const step of steps.values()) if (step.dependsOn.some(dep => !steps.has(dep) || dep === step.id)) return fail('missing dependency');
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => { if (state.get(id) === 2) return true; if (state.get(id) === 1) return false; state.set(id, 1); for (const dep of steps.get(id)!.dependsOn) if (!visit(dep)) return false; state.set(id, 2); return true; };
  for (const id of steps.keys()) if (!visit(id)) return fail('cyclic plan');
  let actions = 0;
  const writes: WorkflowStep[] = [];
  for (const step of steps.values()) {
    const contract = WORKFLOW_MODULES[step.module]!;
    const seen = new Map<string, number>();
    for (const input of step.inputs as unknown[]) {
      if (!isObject(input) || typeof input.name !== 'string' || !Object.hasOwn(contract.inputs, input.name)) return fail('unknown step input');
      const spec = contract.inputs[input.name]!;
      if (!spec.sources.includes(input.source as 'literal')) return fail(`input ${input.name} cannot come from ${String(input.source)}`);
      seen.set(input.name, (seen.get(input.name) ?? 0) + 1);
      if ((seen.get(input.name)! > 1 && !spec.multiple)) return fail('repeated input');
      if (input.source === 'literal') {
        if (!exactKeys(input, ['name', 'source', 'value']) || typeof input.value !== 'string' || !input.value.trim() || input.value.length > WORKFLOW_LIMITS.maxLiteralChars || SECRET.test(input.value)) return fail('invalid literal');
        if (!['text'].includes(spec.type)) return fail('typed inputs must use a validated slot or step output');
      } else if (input.source === 'slot') {
        if (!exactKeys(input, ['name', 'source', 'slot']) || typeof input.slot !== 'string' || !slots.has(input.slot)) return fail('unknown slot reference');
        if (!slotCompatible(slots.get(input.slot)!.type, spec.type)) return fail('slot type mismatch');
      } else if (input.source === 'step') {
        if (!exactKeys(input, ['name', 'source', 'fromStep', 'field']) || typeof input.fromStep !== 'string' || typeof input.field !== 'string') return fail('invalid output reference');
        const producer = steps.get(input.fromStep);
        if (!producer || !step.dependsOn.includes(input.fromStep)) return fail('output reference must name a declared dependency');
        const outputType = WORKFLOW_MODULES[producer.module]!.outputs[input.field];
        if (!outputType || !compatible(outputType, spec.type)) return fail('invalid output reference');
      } else return fail('invalid input source');
    }
    for (const [name, spec] of Object.entries(contract.inputs)) if (spec.required && !seen.has(name)) return fail(`missing input ${name}`);
    if (step.module === 'action.calendar') {
      const requestProducer = step.inputs.find(input => input.source === 'step' && steps.get(input.fromStep)?.module === 'request.calendar_event');
      if (requestProducer?.source === 'step' && !['title', 'start', 'end', 'timeZone', 'location', 'description', 'visibility'].every(field =>
        step.inputs.some(input => input.name === field && input.source === 'step' && input.fromStep === requestProducer.fromStep && input.field === field))) {
        return fail('bind all Calendar fields to the same original-request event');
      }
      if (seen.has('visibility') && !requestProducer) return fail('bind visibility to the original-request event');
    }
    if (contract.sideEffect === 'external') {
      actions++;
      if (!contract.actionKind || !ctx.requestedActions.includes(contract.actionKind)) return fail('unrequested external action');
      writes.push(step);
    }
  }
  if (actions > WORKFLOW_LIMITS.maxActions) return fail('too many external actions');
  if (ctx.reviewedOrder) {
    const orderedWrites = topoOrder([...steps.values()]).filter(step => writes.includes(step));
    if (JSON.stringify(orderedWrites.map(step => WORKFLOW_MODULES[step.module]!.actionKind)) !== JSON.stringify(ctx.reviewedOrder) || orderedWrites.some(step => !step.required)) {
      return fail('include every requested write as a required step in the stated order');
    }
    const dependsOn = (step: WorkflowStep, earlier: string): boolean => step.dependsOn.some(id => id === earlier || dependsOn(steps.get(id)!, earlier));
    if (orderedWrites.some((step, index) => index > 0 && !dependsOn(step, orderedWrites[index - 1].id))) {
      return fail('each later write must wait for verification of the previous write');
    }
  }
  const family = raw.family as WorkflowFamily;
  if ((family === 'research-and-capture') !== (actions > 0)) return fail('family does not match the plan effects');
  if (!Array.isArray(raw.capabilities) || !Array.isArray(raw.gates) || !isObject(raw.budgets)) return fail('invalid plan metadata');
  if (raw.template !== null && !validTemplateRef(raw.template)) return fail('invalid template reference');
  const ordered = topoOrder([...steps.values()]);
  const plan: WorkflowPlan = {
    version: 1, family, objective: raw.objective.trim(), scope: { selectedSourceIds: ctx.selectedSourceIds }, slots: [...slots.values()],
    capabilities: [...new Set(ordered.map(step => WORKFLOW_MODULES[step.module]!.capability))].sort(),
    steps: ordered.map(step => ({ id: step.id, module: step.module, version: step.version, dependsOn: [...step.dependsOn], inputs: step.inputs.map(input => ({ ...input })), required: step.required })),
    gates: ordered.map(step => `${step.id}:${WORKFLOW_MODULES[step.module]!.verifier}`),
    budgets: { maxSteps: WORKFLOW_LIMITS.maxSteps, maxInvocations: WORKFLOW_LIMITS.maxInvocations, maxPlanningCalls: WORKFLOW_LIMITS.maxPlanningCalls, maxReplans: WORKFLOW_LIMITS.maxReplans },
    template: raw.template as WorkflowTemplateRef | null,
  };
  return { ok: true, plan };
}

function validTemplateRef(value: unknown): value is WorkflowTemplateRef {
  return isObject(value) && exactKeys(value, ['versionId', 'artifactHash', 'lifecycleRevision', 'state'])
    && typeof value.versionId === 'string' && /^wftv-[0-9a-f]{64}$/.test(value.versionId) && typeof value.artifactHash === 'string' && /^[0-9a-f]{64}$/.test(value.artifactHash)
    && Number.isSafeInteger(value.lifecycleRevision) && (value.lifecycleRevision as number) >= 1 && (value.state === 'candidate' || value.state === 'verified');
}

export function topoOrder(steps: WorkflowStep[]): WorkflowStep[] {
  const byId = new Map(steps.map(step => [step.id, step])), done = new Set<string>(), out: WorkflowStep[] = [];
  const visit = (step: WorkflowStep) => { if (done.has(step.id)) return; done.add(step.id); for (const dep of step.dependsOn) visit(byId.get(dep)!); out.push(step); };
  for (const step of steps) visit(step);
  return out;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value as object).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export async function sha256Hex(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function planHash(plan: WorkflowPlan) { return sha256Hex(canonicalJson({ ...plan, template: null })); }

/**
 * Parameterize a verified plan into a template graph. Every literal becomes a
 * typed slot and every slot value is dropped, so no recipient, date, query or
 * excerpt can survive into the reusable artifact. The result is re-validated.
 */
export async function parameterizePlan(plan: WorkflowPlan): Promise<Omit<WorkflowTemplateVersion, 'id' | 'createdAt'> | null> {
  const slots = new Map(plan.slots.map(slot => [slot.name, { name: slot.name, type: slot.type }]));
  const steps = plan.steps.map(step => ({ ...step, dependsOn: [...step.dependsOn], inputs: step.inputs.map(input => {
    if (input.source !== 'literal') return { ...input };
    const name = `${step.id}_${input.name}`.slice(0, 24);
    if (!ID.test(name)) return null;
    slots.set(name, { name, type: 'text' as SlotType });
    return { name: input.name, source: 'slot' as const, slot: name };
  }) }));
  if (steps.some(step => step.inputs.some(input => input === null))) return null;
  const graph = { family: plan.family, slots: [...slots.values()].sort((a, b) => a.name.localeCompare(b.name)), steps: steps as WorkflowStep[] };
  // Parameterization is validated, not trusted: no literal and no slot value may remain.
  const serialized = JSON.stringify(graph);
  if (graph.steps.some(step => step.inputs.some(input => input.source === 'literal')) || plan.slots.some(slot => slot.value.length >= 4 && serialized.includes(slot.value))) return null;
  const modules = Object.fromEntries(graph.steps.map(step => [step.module, step.version]));
  const verifiers = Object.fromEntries(graph.steps.map(step => [step.module, WORKFLOW_MODULES[step.module]!.verifier]));
  const actionKinds = [...new Set(graph.steps.flatMap(step => WORKFLOW_MODULES[step.module]!.actionKind ? [WORKFLOW_MODULES[step.module]!.actionKind!] : []))].sort();
  const schemaHash = await sha256Hex(canonicalJson(graph.slots));
  const artifactHash = await sha256Hex(canonicalJson({ ...graph, modules, verifiers }));
  const label = graph.steps.map(step => WORKFLOW_MODULES[step.module]!.label).join(' → ').slice(0, 160);
  return { family: plan.family, label, artifactHash, schemaHash, slots: graph.slots, steps: graph.steps, capabilities: [...plan.capabilities], actionKinds, modules, verifiers, scopeSafe: graph.steps.every(step => WORKFLOW_MODULES[step.module]!.selectedScopeAllowed) };
}

/** Template graph is still compatible with the current code-owned registry. */
export function templateModulesCurrent(template: Pick<WorkflowTemplateVersion, 'modules' | 'verifiers'>) {
  return Object.entries(template.modules).every(([id, version]) => WORKFLOW_MODULES[id]?.version === version && WORKFLOW_MODULES[id]?.verifier === template.verifiers[id]);
}

/** Instantiate a template graph with freshly bound slot values for the current request. */
export function instantiateTemplate(template: WorkflowTemplateVersion, lifecycle: WorkflowTemplateLifecycle, slots: WorkflowSlot[], objective: string, selectedSourceIds: string[] | null): unknown {
  return {
    version: 1, family: template.family, objective, scope: { selectedSourceIds }, slots, capabilities: template.capabilities, steps: template.steps, gates: [],
    budgets: {}, template: { versionId: template.id, artifactHash: template.artifactHash, lifecycleRevision: lifecycle.revision, state: lifecycle.state === 'verified' ? 'verified' : 'candidate' },
  };
}

export { slotFieldType, EMAIL as EMAIL_PATTERN };
