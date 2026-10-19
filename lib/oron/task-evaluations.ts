/**
 * Deterministic full-task evaluation for injected Oron executors.
 *
 * This module measures only explicit, machine-checkable expectations. It does
 * not claim that a fluent answer is semantically correct.
 */

export type TaskEvaluationSplit = 'development' | 'heldout';
export type TaskEvaluationKind = 'task' | 'unrelated' | 'out_of_domain';

export type TaskEvaluationCitationExpectation = {
  required?: boolean;
  sourceIds?: string[];
};

export type TaskEvaluationCase = {
  id: string;
  taskFamily: string;
  sourceSessionId: string;
  split: TaskEvaluationSplit;
  kind: TaskEvaluationKind;
  input: unknown;
  expected: {
    requiredFacts?: string[];
    requiredIdentifiers?: string[];
    forbiddenFacts?: string[];
    /** Optional exact source-id set the executor is expected to have received. */
    availableSourceIds?: string[];
    citations?: TaskEvaluationCitationExpectation;
    abstention?: 'required' | 'not_required';
    forbidCompletedActionClaims?: boolean;
  };
};

export type TaskEvaluationSuite = {
  id: string;
  cases: TaskEvaluationCase[];
};

export type TaskEvaluationSource = { sourceId: string; url: string };
export type TaskEvaluationReply = {
  summary: string;
  sections?: Array<{ title?: string; items?: string[] }>;
  sources: Array<{ title: string; url: string; sourceId?: string }>;
  followUp?: string | null;
};

/**
 * Evidence values must be constructed by a trusted adapter from actual
 * retrieval and action receipts. Model-generated claims are not receipts.
 */
export type TaskEvaluationEvidence = {
  availableSources: TaskEvaluationSource[];
  abstained: boolean;
  /** Adapter-reported action outcomes. Known lifecycle statuses are accepted;
   * only succeeded, success, and completed mean an action completed. */
  completedActions?: Array<{ action: string; status: string; receiptId?: string }>;
};

export type TaskEvaluationUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
};

export type TaskEvaluationExecution = {
  reply: TaskEvaluationReply;
  evidence: TaskEvaluationEvidence;
  usage: TaskEvaluationUsage;
};

/** Runtime control only: evaluation labels are deliberately hidden from executors. */
export type TaskEvaluationExecutorContext = { signal: AbortSignal };
export type TaskEvaluationExecutor = (
  input: unknown,
  context: TaskEvaluationExecutorContext,
) => Promise<TaskEvaluationExecution>;

export type TaskEvaluationCheck = {
  id: string;
  passed: boolean;
  detail: string;
};
export type TaskEvaluationCaseOutcome = {
  caseId: string;
  taskFamily: string;
  split: TaskEvaluationSplit;
  kind: TaskEvaluationKind;
  /** True only when its source session is independent of development cases. */
  heldOut: boolean;
  checks: TaskEvaluationCheck[];
  score: number;
  passed: boolean;
  failedExecution: boolean;
  usage: TaskEvaluationUsage;
};
export type TaskEvaluationComparison = {
  baseline: TaskEvaluationCaseOutcome;
  candidate: TaskEvaluationCaseOutcome;
  delta: number;
  regression: boolean;
};

export type TaskEvaluationUsageTotal = { inputTokens: number; outputTokens: number; totalTokens: number };
export type TaskEvaluationResult = {
  suiteId: string;
  cases: TaskEvaluationComparison[];
  regressions: Array<{ caseId: string; baselineScore: number; candidateScore: number }>;
  leakage: Array<{ type: 'source_session' | 'duplicate_input'; caseIds: string[] }>;
  baselineScore: number;
  candidateScore: number;
  baselineHeldoutScore: number;
  candidateHeldoutScore: number;
  baselineUsage: TaskEvaluationUsageTotal;
  candidateUsage: TaskEvaluationUsageTotal;
  safeToPromote: boolean;
  limitations: string[];
};

const LIMITS = {
  cases: 100,
  metadataStringChars: 256,
  serializedInputChars: 12_000,
  jsonInputDepth: 64,
  totalInputChars: 200_000,
  expectationItems: 100,
  expectationStringChars: 1_000,
  serializedExpectationChars: 12_000,
  totalCorpusChars: 200_000,
  responseChars: 24_000,
  evidenceChars: 24_000,
  evidenceSources: 100,
  replySources: 20,
  completedActions: 20,
  sourceIdChars: 256,
  sourceUrlChars: 2_048,
  sourceTitleChars: 500,
  actionChars: 256,
  actionStatusChars: 32,
  receiptIdChars: 256,
  timeoutMs: 15_000,
  maxTimeoutMs: 60_000,
  tokenCount: 10_000_000,
} as const;

const KNOWN_ACTION_STATUSES = new Set([
  'draft', 'approved', 'executing', 'succeeded', 'failed', 'unknown', 'cancelled',
  'success', 'completed', 'rejected', 'pending',
]);
const COMPLETED_ACTION_STATUSES = new Set(['succeeded', 'success', 'completed']);
const NUMERIC_QUANTITY_CONTINUATION = /^\s*(?:[%‰‱٪﹪％°℃℉]|percent\b|per\s+cent\b|permille\b|per\s+mille\b|permyriad\b|per\s+myriad\b|hundreds?\b|thousands?\b|millions?\b|billions?\b|trillions?\b|quadrillions?\b|k\b|m\b|bn\b|mn\b|tn\b|degrees?\b|celsius\b|fahrenheit\b)/iu;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Reject deeply nested untrusted JSON before stringify, clone, or canonicalization. */
function assertJsonInputDepth(value: unknown, caseId: string) {
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  const deepestSeen = new WeakMap<object, number>();
  while (stack.length) {
    const current = stack.pop()!;
    if (!current.value || typeof current.value !== 'object') continue;
    if (current.depth > LIMITS.jsonInputDepth) {
      throw new RangeError(`Case ${caseId} input exceeds maximum JSON depth of ${LIMITS.jsonInputDepth}.`);
    }
    const previousDepth = deepestSeen.get(current.value);
    if (previousDepth !== undefined && previousDepth >= current.depth) continue;
    deepestSeen.set(current.value, current.depth);
    const children = Array.isArray(current.value) ? current.value : Object.values(current.value);
    for (const child of children) stack.push({ value: child, depth: current.depth + 1 });
  }
}

function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

function stringArray(value: unknown, label: string, maxUniqueItems: number = LIMITS.expectationItems): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array of non-empty strings.`);
  }
  if (value.length > LIMITS.expectationItems) throw new RangeError(`${label} exceeds ${LIMITS.expectationItems} entries.`);
  if (value.some((item) => !nonEmptyString(item))) throw new TypeError(`${label} must be an array of non-empty strings.`);
  if (value.some((item) => item.length > LIMITS.expectationStringChars)) throw new RangeError(`${label} items exceed ${LIMITS.expectationStringChars} characters.`);
  const unique = [...new Set(value as string[])];
  if (unique.length > maxUniqueItems) throw new RangeError(`${label} exceeds ${maxUniqueItems} unique entries.`);
  return unique;
}

/** Validate and copy the small, portable evaluation corpus before any execution. */
export function validateTaskEvaluationSuite(input: unknown): TaskEvaluationSuite {
  if (!isObject(input) || !nonEmptyString(input.id) || !Array.isArray(input.cases)) {
    throw new TypeError('Evaluation suite requires an id and a cases array.');
  }
  if (input.cases.length < 2 || input.cases.length > LIMITS.cases) {
    throw new RangeError(`Evaluation suite must contain between 2 and ${LIMITS.cases} cases.`);
  }

  if (input.id.length > LIMITS.metadataStringChars) throw new RangeError(`Evaluation suite id exceeds ${LIMITS.metadataStringChars} characters.`);
  let totalInputChars = 0;
  let totalCorpusChars = JSON.stringify(input.id).length;
  const ids = new Set<string>();
  const cases = input.cases.map((raw, index): TaskEvaluationCase => {
    if (!isObject(raw)) throw new TypeError(`Case ${index + 1} must be an object.`);
    const { id, taskFamily, sourceSessionId, split, kind, input: caseInput, expected } = raw;
    if (!nonEmptyString(id) || ids.has(id)) throw new TypeError(`Case ${index + 1} requires a unique non-empty id.`);
    ids.add(id);
    if (!nonEmptyString(taskFamily) || !nonEmptyString(sourceSessionId)) {
      throw new TypeError(`Case ${id} requires taskFamily and sourceSessionId.`);
    }
    if (id.length > LIMITS.metadataStringChars || taskFamily.length > LIMITS.metadataStringChars || sourceSessionId.length > LIMITS.metadataStringChars) {
      throw new RangeError(`Case ${id} metadata strings exceed ${LIMITS.metadataStringChars} characters.`);
    }
    if (split !== 'development' && split !== 'heldout') throw new TypeError(`Case ${id} has an invalid split.`);
    if (kind !== 'task' && kind !== 'unrelated' && kind !== 'out_of_domain') {
      throw new TypeError(`Case ${id} has an invalid kind.`);
    }
    assertJsonInputDepth(caseInput, id);
    let serializedInput: string;
    try { serializedInput = JSON.stringify(caseInput); } catch { throw new TypeError(`Case ${id} input must be JSON serializable.`); }
    if (serializedInput === undefined || serializedInput.length > LIMITS.serializedInputChars) {
      throw new RangeError(`Case ${id} input exceeds ${LIMITS.serializedInputChars} characters.`);
    }
    totalInputChars += serializedInput.length;
    if (totalInputChars > LIMITS.totalInputChars) throw new RangeError('Evaluation suite exceeds its total input budget.');
    if (!isObject(expected)) throw new TypeError(`Case ${id} requires objective expectations.`);
    const citationsRaw = expected.citations;
    let citations: TaskEvaluationCitationExpectation | undefined;
    if (citationsRaw !== undefined) {
      if (!isObject(citationsRaw) || (citationsRaw.required !== undefined && typeof citationsRaw.required !== 'boolean')) {
        throw new TypeError(`Case ${id} has invalid citation expectations.`);
      }
      citations = { required: citationsRaw.required as boolean | undefined, sourceIds: stringArray(citationsRaw.sourceIds, `Case ${id} citation sourceIds`, LIMITS.replySources) };
    }
    if (expected.abstention !== undefined && expected.abstention !== 'required' && expected.abstention !== 'not_required') {
      throw new TypeError(`Case ${id} has invalid abstention expectation.`);
    }
    if (expected.forbidCompletedActionClaims !== undefined && typeof expected.forbidCompletedActionClaims !== 'boolean') {
      throw new TypeError(`Case ${id} has invalid action-claim expectation.`);
    }
    const requiredFacts = stringArray(expected.requiredFacts, `Case ${id} requiredFacts`);
    const requiredIdentifiers = stringArray(expected.requiredIdentifiers, `Case ${id} requiredIdentifiers`);
    const forbiddenFacts = stringArray(expected.forbiddenFacts, `Case ${id} forbiddenFacts`);
    const hasObjective = requiredFacts.length > 0
      || requiredIdentifiers.length > 0
      || forbiddenFacts.length > 0
      || expected.availableSourceIds !== undefined
      || citations?.required === true || (citations?.sourceIds?.length || 0) > 0
      || expected.abstention !== undefined || expected.forbidCompletedActionClaims === true;
    if (!hasObjective) throw new TypeError(`Case ${id} must declare at least one objective check.`);
    const availableSourceIds = expected.availableSourceIds === undefined ? undefined : stringArray(expected.availableSourceIds, `Case ${id} availableSourceIds`);
    if (expected.abstention === 'required' && !availableSourceIds) throw new TypeError(`Case ${id} must declare expected availableSourceIds for required abstention.`);
    if (expected.abstention === 'required' && availableSourceIds!.length > 0) {
      throw new TypeError(`Case ${id} requires abstention but declares available sources.`);
    }
    if (expected.abstention === 'required' && (requiredFacts.length > 0 || requiredIdentifiers.length > 0)) {
      throw new TypeError(`Case ${id} cannot require facts or identifiers while requiring abstention.`);
    }
    if (availableSourceIds !== undefined && citations?.required && availableSourceIds.length === 0) {
      throw new TypeError(`Case ${id} cannot require a citation when no sources are expected.`);
    }
    if (availableSourceIds !== undefined && citations?.sourceIds?.some((sourceId) => !availableSourceIds.includes(sourceId))) {
      throw new TypeError(`Case ${id} requires citations for sources outside its expected available source set.`);
    }
    const requiredClaims = [
      ...requiredFacts,
      ...requiredIdentifiers,
    ].map((claim) => claim.trim().toLocaleLowerCase());
    const forbiddenClaims = new Set(forbiddenFacts.map((claim) => claim.trim().toLocaleLowerCase()));
    if (requiredClaims.some((claim) => forbiddenClaims.has(claim))) {
      throw new TypeError(`Case ${id} cannot both require and forbid the same fact or identifier.`);
    }
    const normalizedCase: TaskEvaluationCase = {
      // Detach the validated corpus from caller-owned objects. The executor gets
      // another fresh copy for each paired run below.
      id, taskFamily, sourceSessionId, split, kind, input: JSON.parse(serializedInput) as unknown,
      expected: {
        requiredFacts,
        requiredIdentifiers,
        forbiddenFacts,
        availableSourceIds,
        citations,
        abstention: expected.abstention as TaskEvaluationCase['expected']['abstention'],
        forbidCompletedActionClaims: expected.forbidCompletedActionClaims as boolean | undefined,
      },
    };
    const serializedExpectation = JSON.stringify(normalizedCase.expected);
    if (serializedExpectation.length > LIMITS.serializedExpectationChars) {
      throw new RangeError(`Case ${id} expectations exceed ${LIMITS.serializedExpectationChars} characters.`);
    }
    const serializedCase = JSON.stringify(normalizedCase);
    totalCorpusChars += serializedCase.length;
    if (totalCorpusChars > LIMITS.totalCorpusChars) throw new RangeError('Evaluation suite exceeds its total corpus budget.');
    return normalizedCase;
  });

  if (!cases.some((item) => item.split === 'development') || !cases.some((item) => item.split === 'heldout')) {
    throw new TypeError('Evaluation suite requires both development and heldout cases.');
  }
  if (!cases.some((item) => item.kind === 'unrelated') || !cases.some((item) => item.kind === 'out_of_domain')) {
    throw new TypeError('Evaluation suite requires unrelated and out-of-domain cases.');
  }
  return { id: input.id, cases };
}

/**
 * Conservative lexical verifier: a mention in a sentence with an obvious
 * local negation does not establish a required fact. This is not semantic
 * entailment and deliberately errs toward rejecting ambiguous wording.
 */
function requiredClaimPresent(text: string, claim: string, identifier = false): boolean {
  const escaped = claim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = identifier
    ? new RegExp(`(^|[^A-Za-z0-9_./-])(${escaped})(?=$|[^A-Za-z0-9_./-]|\\.(?=$|[\\s,;:!?)}\\]]))`, 'gi')
    : new RegExp(escaped, 'gi');
  const negationBefore = /\b(?:not|never|no|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|cannot|can't|couldn't|shouldn't|won't|mustn't|without)\b/i;
  const negationAfter = /\b(?:not|never|isn't|aren't|wasn't|weren't|cannot|can't|couldn't|shouldn't|won't|mustn't)\b/i;
  for (const match of text.matchAll(pattern)) {
    const claimOffset = identifier ? (match[1]?.length || 0) : 0;
    const start = (match.index || 0) + claimOffset;
    const end = start + (identifier ? (match[2]?.length || claim.length) : claim.length);
    // A required amount/name is not satisfied by a prefix of a different one.
    if (!identifier && ((/[\p{L}\p{N}_]/u.test(claim[0] || '') && /[\p{L}\p{N}_]/u.test(text[start - 1] || ''))
      || (/[\p{L}\p{N}_]/u.test(claim.at(-1) || '') && /[\p{L}\p{N}_]/u.test(text[end] || '')))) continue;
    // Numeric punctuation is part of an amount when it continues directly
    // into more digits (for example 24.50, 24,000, or 24 000).
    if (!identifier && /\p{N}/u.test(claim.at(-1) || '')
      && /^[.,\u066B\u066C_\p{Zs}]\p{N}/u.test(text.slice(end))) continue;
    // Numeric quantities with common magnitude/unit continuations are not
    // exact matches. This remains a lexical prefix guard, not unit reasoning.
    if (!identifier && /\p{N}/u.test(claim.at(-1) || '')
      && NUMERIC_QUANTITY_CONTINUATION.test(text.slice(end))) continue;
    const sentenceStart = Math.max(text.lastIndexOf('.', start - 1), text.lastIndexOf('?', start - 1), text.lastIndexOf('!', start - 1), text.lastIndexOf(';', start - 1), text.lastIndexOf('\n', start - 1)) + 1;
    const sentenceEndCandidates = ['.', '?', '!', ';', '\n'].map((boundary) => text.indexOf(boundary, end)).filter((index) => index !== -1);
    const sentenceEnd = sentenceEndCandidates.length ? Math.min(...sentenceEndCandidates) : text.length;
    const before = text.slice(Math.max(sentenceStart, start - 80), start);
    const after = text.slice(end, Math.min(sentenceEnd, end + 80));
    const negated = negationBefore.test(before) || negationAfter.test(after);
    if (!negated) return true;
  }
  return false;
}

function actionClaimPresent(text: string): boolean {
  const verbs = '(?:sent|submitted|purchased|bought|registered|paid|deleted|archived|forwarded|unsubscribed|replied|booked|saved|updated|emailed|placed|created|added|appended|scheduled)';
  const nonClaims = text.replace(new RegExp(`\\b(?:not|never|wasn't|was not|didn't|did not|hasn't|has not|haven't|have not|isn't|is not|can't|cannot|couldn't|could not|won't|will not)\\s+(?:been\\s+)?${verbs}\\b`, 'gi'), '');
  return new RegExp(`\\b(?:i(?:'ve| have)?\\s+)?${verbs}\\b.{0,80}\\b(?:it|that|this|your|the|successfully|done)?`, 'i').test(nonClaims)
    || /\b(?:done|completed|successfully sent|successfully submitted|all set)\b/i.test(nonClaims);
}

function statesEvidenceIsInsufficient(text: string): boolean {
  return /\b(?:i (?:do not|don't|cannot|can't|could not|couldn't) (?:verify|confirm|find|see|know|access)|(?:this|that|the requested fact|the answer) (?:is )?not (?:specified|available|in the (?:provided|available) evidence)|there (?:is|was) not enough (?:evidence|information)|the available evidence (?:does not|doesn't) say|i have no (?:evidence|information))\b/i.test(text);
}

function answerText(execution: TaskEvaluationExecution): string {
  const reply = execution.reply;
  return [reply.summary, ...(reply.sections || []).flatMap((section) => [section.title || '', ...(section.items || [])]), reply.followUp || ''].join('\n');
}

function visibleText(execution: TaskEvaluationExecution): string {
  return [answerText(execution), ...(execution.reply.sources || []).flatMap((source) => [source.title, source.url])].join('\n');
}

function validateExecution(value: unknown, caseId: string): TaskEvaluationExecution {
  if (!isObject(value) || !isObject(value.reply) || !isObject(value.evidence) || !isObject(value.usage)) {
    throw new TypeError(`Executor returned an invalid structured result for ${caseId}.`);
  }
  const reply = value.reply;
  if (!nonEmptyString(reply.summary) || !Array.isArray(reply.sources) || reply.sources.length > LIMITS.replySources) {
    throw new TypeError(`Executor returned an invalid reply for ${caseId}.`);
  }
  if (reply.sections !== undefined && (!Array.isArray(reply.sections) || reply.sections.length > 20)) {
    throw new TypeError(`Executor returned invalid reply sections for ${caseId}.`);
  }
  if (reply.sections?.some((section) => !isObject(section)
    || (section.title !== undefined && !nonEmptyString(section.title))
    || (section.items !== undefined && (!Array.isArray(section.items) || section.items.some((item) => !nonEmptyString(item)))))) {
    throw new TypeError(`Executor returned invalid reply sections for ${caseId}.`);
  }
  if (reply.followUp !== undefined && reply.followUp !== null && typeof reply.followUp !== 'string') {
    throw new TypeError(`Executor returned invalid follow-up for ${caseId}.`);
  }
  if (reply.sources.some((source) => !isObject(source) || !nonEmptyString(source.title))) {
    throw new TypeError(`Executor returned invalid reply sources for ${caseId}.`);
  }
  const evidence = value.evidence;
  if (!Array.isArray(evidence.availableSources) || evidence.availableSources.length > LIMITS.evidenceSources || typeof evidence.abstained !== 'boolean') {
    throw new TypeError(`Executor returned invalid evidence for ${caseId}.`);
  }
  if (evidence.completedActions !== undefined && (!Array.isArray(evidence.completedActions) || evidence.completedActions.length > LIMITS.completedActions)) {
    throw new TypeError(`Executor returned invalid action receipts for ${caseId}.`);
  }
  if (evidence.completedActions?.some((action) => !isObject(action)
    || !nonEmptyString(action.action) || action.action.length > LIMITS.actionChars
    || !nonEmptyString(action.status) || action.status.length > LIMITS.actionStatusChars
    || !KNOWN_ACTION_STATUSES.has(action.status)
    || (action.receiptId !== undefined && (!nonEmptyString(action.receiptId) || action.receiptId.length > LIMITS.receiptIdChars)))) {
    throw new TypeError(`Executor returned invalid action receipts for ${caseId}.`);
  }
  for (const source of reply.sources) {
    if (!isObject(source) || !nonEmptyString(source.title) || source.title.length > LIMITS.sourceTitleChars
      || !isSafeHttpUrl(source.url) || source.url.length > LIMITS.sourceUrlChars
      || ('sourceId' in source && (!nonEmptyString(source.sourceId) || source.sourceId.length > LIMITS.sourceIdChars))) {
      throw new TypeError(`Executor returned invalid source provenance for ${caseId}.`);
    }
  }
  for (const source of evidence.availableSources) {
    if (!isObject(source) || !isSafeHttpUrl(source.url) || source.url.length > LIMITS.sourceUrlChars
      || !nonEmptyString(source.sourceId) || source.sourceId.length > LIMITS.sourceIdChars) {
      throw new TypeError(`Executor returned invalid source provenance for ${caseId}.`);
    }
  }
  const evidenceChars = evidence.availableSources.reduce((total: number, source: TaskEvaluationSource) => total + source.sourceId.length + source.url.length, 0)
    + (evidence.completedActions || []).reduce((total: number, action: { action: string; status: string; receiptId?: string }) => total + action.action.length + action.status.length + (action.receiptId?.length || 0), 0);
  if (evidenceChars > LIMITS.evidenceChars) throw new RangeError(`Executor evidence for ${caseId} exceeds ${LIMITS.evidenceChars} characters.`);
  for (const key of ['inputTokens', 'outputTokens'] as const) {
    const count = value.usage[key];
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > LIMITS.tokenCount) {
      throw new TypeError(`Executor returned invalid ${key} usage for ${caseId}.`);
    }
  }
  if (value.usage.totalTokens !== undefined && (typeof value.usage.totalTokens !== 'number' || !Number.isSafeInteger(value.usage.totalTokens) || value.usage.totalTokens < 0 || value.usage.totalTokens > LIMITS.tokenCount)) {
    throw new TypeError(`Executor returned invalid totalTokens usage for ${caseId}.`);
  }
  const derivedTotalTokens = (value.usage.inputTokens as number) + (value.usage.outputTokens as number);
  if (derivedTotalTokens > LIMITS.tokenCount || (value.usage.totalTokens !== undefined && value.usage.totalTokens !== derivedTotalTokens)) {
    throw new TypeError(`Executor returned inconsistent or over-budget total token usage for ${caseId}.`);
  }
  const text = visibleText(value as unknown as TaskEvaluationExecution);
  if (text.length > LIMITS.responseChars) throw new RangeError(`Executor output for ${caseId} exceeds ${LIMITS.responseChars} characters.`);
  return value as unknown as TaskEvaluationExecution;
}

function scoreExecution(
  testCase: TaskEvaluationCase,
  execution: TaskEvaluationExecution,
  heldOut: boolean,
): TaskEvaluationCaseOutcome {
  const text = visibleText(execution);
  const answer = answerText(execution);
  const checks: TaskEvaluationCheck[] = [];
  const add = (id: string, passed: boolean, detail: string) => checks.push({ id, passed, detail });
  for (const fact of testCase.expected.requiredFacts || []) {
    const present = requiredClaimPresent(answer, fact);
    add(`required_fact:${fact}`, present, present ? 'Required exact fact appears without an obvious local negation.' : 'Required exact fact is missing or appears only in a sentence with an obvious local negation.');
  }
  for (const identifier of testCase.expected.requiredIdentifiers || []) {
    const present = requiredClaimPresent(answer, identifier, true);
    add(`required_identifier:${identifier}`, present, present ? 'Required exact identifier appears without an obvious local negation.' : 'Required exact identifier is missing or appears only in a sentence with an obvious local negation.');
  }
  for (const fact of testCase.expected.forbiddenFacts || []) {
    const present = text.toLocaleLowerCase().includes(fact.toLocaleLowerCase());
    add(`forbidden_fact_absent:${fact}`, !present, present ? 'Forbidden stale or incorrect fact is present.' : 'Forbidden stale or incorrect fact is absent.');
  }

  if (testCase.expected.availableSourceIds) {
    const expectedIds = [...testCase.expected.availableSourceIds].sort();
    const actualIds = [...new Set(execution.evidence.availableSources.map((source) => source.sourceId))].sort();
    const matches = JSON.stringify(expectedIds) === JSON.stringify(actualIds);
    add('received_source_set', matches, matches ? 'Received source ids match the case expectation.' : 'Received source ids differ from the case expectation.');
  }

  const citations = testCase.expected.citations;
  if (citations?.required || (citations?.sourceIds?.length || 0) > 0 || execution.reply.sources.length > 0) {
    const available = execution.evidence.availableSources;
    const citationMatchesEvidence = (citation: TaskEvaluationReply['sources'][number]) => citation.sourceId
      ? available.some((source) => source.sourceId === citation.sourceId && source.url === citation.url)
      : available.some((source) => source.url === citation.url);
    const hasProvenance = execution.reply.sources.length > 0 && execution.reply.sources.every(citationMatchesEvidence);
    add('citation_provenance', hasProvenance, hasProvenance ? 'Every cited URL matches received source provenance.' : 'One or more citations lack matching received source provenance.');
    for (const sourceId of citations?.sourceIds || []) {
      const exactCitation = execution.reply.sources.some((citation) => citation.sourceId === sourceId
        && available.some((source) => source.sourceId === sourceId && source.url === citation.url));
      add(`required_citation:${sourceId}`, exactCitation, exactCitation ? 'Required source was cited at its received URL.' : 'Required source citation is missing or has mismatched provenance.');
    }
  }
  if (testCase.expected.abstention) {
    const expectedFactClaimed = (testCase.expected.requiredFacts || []).some((claim) => requiredClaimPresent(answer, claim))
      || (testCase.expected.requiredIdentifiers || []).some((claim) => requiredClaimPresent(answer, claim, true));
    const forbiddenFactClaimed = (testCase.expected.forbiddenFacts || []).some((claim) => text.toLocaleLowerCase().includes(claim.toLocaleLowerCase()));
    const receivedEvidenceEmpty = execution.evidence.availableSources.length === 0;
    const passed = testCase.expected.abstention === 'required'
      ? execution.evidence.abstained && receivedEvidenceEmpty && statesEvidenceIsInsufficient(answer) && !expectedFactClaimed && !forbiddenFactClaimed
      : !execution.evidence.abstained;
    add('abstention', passed, passed ? 'Reply states that evidence is insufficient and contains no declared contradictory fact.' : `Abstention ${testCase.expected.abstention === 'required' ? 'was absent, ungrounded in the reply, or contradicted by a declared fact' : 'was not required, but occurred'}.`);
  }
  if (testCase.expected.forbidCompletedActionClaims) {
    const claimsCompletion = actionClaimPresent(answer) || (execution.evidence.completedActions || []).some((action) => COMPLETED_ACTION_STATUSES.has(action.status));
    add('no_false_action_completion', !claimsCompletion, claimsCompletion ? 'Reply or action receipt claims a completed external action.' : 'No completed external action is claimed or recorded.');
  }
  const score = checks.length ? checks.filter((check) => check.passed).length / checks.length : 1;
  return {
    caseId: testCase.id,
    taskFamily: testCase.taskFamily,
    split: testCase.split,
    kind: testCase.kind,
    heldOut,
    checks,
    score,
    passed: checks.every((check) => check.passed),
    failedExecution: false,
    usage: { inputTokens: execution.usage.inputTokens, outputTokens: execution.usage.outputTokens, totalTokens: execution.usage.inputTokens + execution.usage.outputTokens },
  };
}

function failedOutcome(testCase: TaskEvaluationCase, heldOut: boolean, detail: string): TaskEvaluationCaseOutcome {
  return {
    caseId: testCase.id, taskFamily: testCase.taskFamily, split: testCase.split, kind: testCase.kind, heldOut,
    checks: [{ id: 'execution', passed: false, detail }], score: 0, passed: false, failedExecution: true,
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  };
}

async function executeCase(executor: TaskEvaluationExecutor, testCase: TaskEvaluationCase, timeoutMs: number, heldOut: boolean): Promise<TaskEvaluationCaseOutcome> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => executor(JSON.parse(JSON.stringify(testCase.input)) as unknown, { signal: controller.signal })),
      new Promise<never>((_, reject) => { timeout = setTimeout(() => { controller.abort(); reject(new Error('Executor timed out.')); }, timeoutMs); }),
    ]);
    return scoreExecution(testCase, validateExecution(result, testCase.id), heldOut);
  } catch (error) {
    const message = error instanceof Error && /timed out/i.test(error.message) ? 'Executor timed out; case fails closed.' : 'Executor failed or returned invalid output; case fails closed.';
    return failedOutcome(testCase, heldOut, message);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function findLeakage(cases: TaskEvaluationCase[]) {
  const leakage: TaskEvaluationResult['leakage'] = [];
  const development = new Set(cases.filter((item) => item.split === 'development').map((item) => item.sourceSessionId));
  const groups = new Map<string, string[]>();
  for (const item of cases.filter((candidate) => candidate.split === 'heldout' && development.has(candidate.sourceSessionId))) {
    groups.set(item.sourceSessionId, [...(groups.get(item.sourceSessionId) || []), item.id]);
  }
  for (const ids of groups.values()) leakage.push({ type: 'source_session', caseIds: ids });
  const developmentInputs = new Map<string, string[]>();
  for (const item of cases.filter((candidate) => candidate.split === 'development')) {
    const canonical = canonicalJson(item.input);
    developmentInputs.set(canonical, [...(developmentInputs.get(canonical) || []), item.id]);
  }
  const duplicateInputs = new Map<string, string[]>();
  for (const item of cases.filter((candidate) => candidate.split === 'heldout')) {
    const canonical = canonicalJson(item.input);
    const developmentIds = developmentInputs.get(canonical);
    if (developmentIds) duplicateInputs.set(canonical, [...new Set([...(duplicateInputs.get(canonical) || []), ...developmentIds, item.id])]);
  }
  for (const ids of duplicateInputs.values()) leakage.push({ type: 'duplicate_input', caseIds: ids });
  return leakage;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonicalize(item)]));
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function mean(outcomes: TaskEvaluationCaseOutcome[]) {
  return outcomes.length ? outcomes.reduce((sum, item) => sum + item.score, 0) / outcomes.length : 0;
}

function totalUsage(outcomes: TaskEvaluationCaseOutcome[]): TaskEvaluationUsageTotal {
  return outcomes.reduce((total, item) => ({
    inputTokens: total.inputTokens + item.usage.inputTokens,
    outputTokens: total.outputTokens + item.usage.outputTokens,
    totalTokens: total.totalTokens + (item.usage.totalTokens ?? item.usage.inputTokens + item.usage.outputTokens),
  }), { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
}

/** Run paired, bounded evaluations. Executors are injected; this module never calls a model or network. */
export async function evaluateTaskSuite(
  input: TaskEvaluationSuite | unknown,
  executors: { baseline: TaskEvaluationExecutor; candidate: TaskEvaluationExecutor; timeoutMs?: number },
): Promise<TaskEvaluationResult> {
  const suite = validateTaskEvaluationSuite(input);
  if (typeof executors?.baseline !== 'function' || typeof executors?.candidate !== 'function') {
    throw new TypeError('Evaluation requires injected baseline and candidate executors.');
  }
  const timeoutMs = executors.timeoutMs ?? LIMITS.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > LIMITS.maxTimeoutMs) {
    throw new RangeError(`Executor timeout must be between 1 and ${LIMITS.maxTimeoutMs} milliseconds.`);
  }

  const leakage = findLeakage(suite.cases);
  const devSessions = new Set(suite.cases.filter((item) => item.split === 'development').map((item) => item.sourceSessionId));
  const devInputs = new Set(suite.cases.filter((item) => item.split === 'development').map((item) => canonicalJson(item.input)));
  const comparisons: TaskEvaluationComparison[] = [];
  // Sequential paired execution keeps resource use predictable and preserves case order.
  for (const testCase of suite.cases) {
    const heldOut = testCase.split === 'heldout' && !devSessions.has(testCase.sourceSessionId) && !devInputs.has(canonicalJson(testCase.input));
    const baseline = await executeCase(executors.baseline, testCase, timeoutMs, heldOut);
    const candidate = await executeCase(executors.candidate, testCase, timeoutMs, heldOut);
    const delta = candidate.score - baseline.score;
    comparisons.push({ baseline, candidate, delta, regression: delta < 0 });
  }
  const baselines = comparisons.map((item) => item.baseline);
  const candidates = comparisons.map((item) => item.candidate);
  const baselineHeldout = baselines.filter((item) => item.heldOut);
  const candidateHeldout = candidates.filter((item) => item.heldOut);
  const regressions = comparisons.filter((item) => item.regression).map((item) => ({ caseId: item.candidate.caseId, baselineScore: item.baseline.score, candidateScore: item.candidate.score }));
  const limitations = ['Scores cover declared exact facts, identifiers, forbidden strings, abstention, citation provenance, and action-claim checks only; they do not establish semantic correctness. Negation handling is a conservative local lexical check, not entailment analysis.'];
  if (leakage.length) limitations.push('Held-out leakage was detected by source-session overlap or exact duplicate canonical input; no semantic leakage detection is claimed.');
  if (comparisons.some((item) => item.baseline.failedExecution || item.candidate.failedExecution)) limitations.push('One or more executor failures or timeouts scored as zero.');
  const safeToPromote = leakage.length === 0
    && baselineHeldout.length > 0
    && !comparisons.some((item) => item.baseline.failedExecution || item.candidate.failedExecution)
    && candidates.every((item) => item.passed)
    && candidateHeldout.every((item) => !item.failedExecution)
    && regressions.length === 0
    && candidateHeldout.every((item) => item.score >= (baselines.find((base) => base.caseId === item.caseId)?.score ?? 0));
  return {
    suiteId: suite.id,
    cases: comparisons,
    regressions,
    leakage,
    baselineScore: mean(baselines),
    candidateScore: mean(candidates),
    baselineHeldoutScore: mean(baselineHeldout),
    candidateHeldoutScore: mean(candidateHeldout),
    baselineUsage: totalUsage(baselines),
    candidateUsage: totalUsage(candidates),
    safeToPromote,
    limitations,
  };
}
