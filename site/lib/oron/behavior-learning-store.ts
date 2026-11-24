/**
 * Persistence boundary for repeated-correction habit learning.
 *
 * The exact path makes no model call: a behavior becomes a reviewed proposal when
 * the owner wrote the same rule in separate conversations. Only when that path
 * does not handle the observation and safe paraphrase candidates exist in at least
 * two conversations may one fenced, bounded fast-model call classify them. The
 * model never writes storage; every verdict is re-validated in code and inserted
 * under the same opt-in/privacy/lineage/suppression guards.
 */
import { INVALID_MODEL, interpretationModel, traceInterpretation } from './interpretation-model';
import { observeBehaviorCorrection, proposeRepeatedBehaviors, type BehaviorObservation } from './behavior-learning.ts';
import { anyBehaviorSuppressed } from './behavior-suppression.ts';
import { behaviorSuppressionKeys, openAiSemanticClassifier, semanticBehaviorKey, semanticFamiliesFor, validateSemanticVerdict, SEMANTIC_HABIT_VERSION, SEMANTIC_LIMITS, type SemanticCandidate, type SemanticClassifier } from './behavior-semantic.ts';
import { memoryProposalStore, type MemoryProposal } from './memory-proposals.ts';
import { db, runtime, settings, type Data } from './store.ts';

type Row = { id: string; data: string; created_at: number; updated_at: number };
type Input = { messageId: string; outcomeId: string };
type Anchor = { messageId: string; conversationId: string; observedAt: number; updatedAt: number };

/** Typed result of one admitted observation; `null` is never permission to call a model. */
export type BehaviorObservationDecision =
  | { kind: 'skipped'; reason: string }
  | { kind: 'exact_handled'; proposal: MemoryProposal | null }
  | { kind: 'semantic_eligible'; current: SemanticCandidate; candidates: SemanticCandidate[]; anchors: Anchor[] };
export type BehaviorLearningDependencies = { classifier?: SemanticClassifier | null; now?: () => number };

const MAX_SCAN = 500;
const MAX_EVIDENCE = 8;
const MAX_VERIFY = 24;
const MAX_ID = 200;
const CLAIM_KIND = 'behavior-semantic-claim';

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ID;
}

function record(row: Row | null): (Data & { id: string; createdAt: number; updatedAt: number }) | null {
  if (!row) return null;
  try { return { ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at }; }
  catch { return null; }
}

async function get(owner: string, kind: string, id: string) {
  return record(await db().prepare('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?').bind(owner, kind, id).first<Row>());
}

function eligibleUserMessage(message: Data | null) {
  if (!message || message.role !== 'user' || typeof message.content !== 'string' || !validId(message.conversationId)) return false;
  if (!message.content.trim() || message.content.startsWith('/') || message.generatedPrompt === true || message.memoryPendingDelivery === true) return false;
  return !(Array.isArray(message.attachments) && message.attachments.length) && !(Array.isArray(message.attachmentIds) && message.attachmentIds.length);
}

function sameEvidence(left: readonly Data[] | undefined, right: readonly Data[]) {
  if (!Array.isArray(left) || left.length !== right.length) return false;
  const key = (item: Data) => `${item.messageId}\u0000${item.conversationId}\u0000${item.observedAt}\u0000${item.quote}`;
  return left.map(key).sort().join('\u0001') === right.map(key).sort().join('\u0001');
}

async function sha256(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
async function privacyRevision(owner: string) {
  const row = await db().prepare("SELECT json_extract(data,'$.revision') AS revision FROM records WHERE owner=? AND kind='privacy-revision' LIMIT 1").bind(owner).first<{ revision: number | null }>();
  return Number(row?.revision) || 0;
}

/** Decide what one durable owner observation permits, without any model call. */
export async function decideBehaviorObservation(owner: string, input: Input): Promise<BehaviorObservationDecision> {
  if (!validId(owner) || !validId(input?.messageId) || !validId(input?.outcomeId)) return { kind: 'skipped', reason: 'invalid_input' };
  if ((await settings(owner)).memoryLearning?.enabled !== true) return { kind: 'skipped', reason: 'learning_disabled' };

  const [outcome, current] = await Promise.all([get(owner, 'task-outcome', input.outcomeId), get(owner, 'message', input.messageId)]);
  if (!outcome || !['answered', 'success', 'corrected'].includes(outcome.result) || !eligibleUserMessage(current)) return { kind: 'skipped', reason: 'ineligible_message' };
  const currentObservation = observeBehaviorCorrection({ messageId: input.messageId, conversationId: current!.conversationId, content: current!.content, observedAt: current!.createdAt });
  if (!currentObservation) return { kind: 'skipped', reason: 'not_a_correction' };
  const conversationId = typeof outcome.conversationId === 'string' ? outcome.conversationId : '';
  const assistantId = typeof outcome.observableResult?.messageId === 'string' ? outcome.observableResult.messageId : typeof outcome.messageId === 'string' ? outcome.messageId : '';
  if (!validId(conversationId) || !validId(assistantId) || current!.conversationId !== conversationId) return { kind: 'skipped', reason: 'outcome_mismatch' };
  const [assistant, conversation] = await Promise.all([get(owner, 'message', assistantId), get(owner, 'conversation', conversationId)]);
  if (!assistant || assistant.role !== 'assistant' || assistant.conversationId !== conversationId || !conversation || current!.createdAt > assistant.createdAt) return { kind: 'skipped', reason: 'outcome_mismatch' };

  // Read a bounded set, then independently re-read each candidate to prevent
  // a stale cursor page or a concurrent forget/delete becoming evidence.
  const rows = (await db().prepare("SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='message' AND json_extract(data,'$.role')='user' ORDER BY created_at DESC LIMIT ?").bind(owner, MAX_SCAN).all<Row>()).results || [];
  const observations: Array<BehaviorObservation & { updatedAt: number }> = rows.flatMap(row => {
    const saved = record(row);
    if (!eligibleUserMessage(saved) || !saved || !Number.isFinite(row.created_at)) return [];
    const observation = observeBehaviorCorrection({ messageId: row.id, conversationId: saved.conversationId, content: saved.content, observedAt: row.created_at });
    return observation ? [{ ...observation, updatedAt: row.updated_at }] : [];
  });
  const matching = observations.filter(item => item.behaviorKey === currentObservation.behaviorKey).sort((a, b) => b.observedAt - a.observedAt || a.messageId.localeCompare(b.messageId));
  const selected = [currentObservation], selectedMessages = new Set([input.messageId]), selectedConversations = new Set([currentObservation.conversationId]);
  for (const candidate of matching) {
    if (candidate.messageId === input.messageId || selectedMessages.has(candidate.messageId) || selectedConversations.has(candidate.conversationId)) continue;
    selected.push(candidate); selectedMessages.add(candidate.messageId); selectedConversations.add(candidate.conversationId);
    if (selected.length >= MAX_EVIDENCE) break;
  }
  if (selectedConversations.size >= 2) return { kind: 'exact_handled', proposal: await proposeExact(owner, input, selected) };

  // Paraphrase path: only cue-bearing corrections in the code-owned vocabulary,
  // sharing a family with the current one, from at least two conversations.
  const families = new Set(semanticFamiliesFor(currentObservation.quote));
  if (!families.size) return { kind: 'skipped', reason: 'unsupported_category' };
  const others = observations.filter(item => item.messageId !== input.messageId && item.quote.length <= SEMANTIC_LIMITS.quoteChars && semanticFamiliesFor(item.quote).some(family => families.has(family)))
    .sort((a, b) => b.observedAt - a.observedAt || a.messageId.localeCompare(b.messageId)).slice(0, SEMANTIC_LIMITS.shortlist - 1);
  if (!others.some(item => item.conversationId !== currentObservation.conversationId)) return { kind: 'skipped', reason: 'lone_candidate' };
  const currentCandidate: SemanticCandidate = { messageId: input.messageId, conversationId: currentObservation.conversationId, observedAt: currentObservation.observedAt, quote: currentObservation.quote };
  // Rejected/forgotten exact or semantic aliases never reach the model (final atomic checks remain).
  if (await quoteSuppressed(owner, currentCandidate.quote)) return { kind: 'skipped', reason: 'suppressed' };
  const allowed: typeof others = [];
  for (const item of others) if (!await quoteSuppressed(owner, item.quote)) allowed.push(item);
  if (!allowed.some(item => item.conversationId !== currentObservation.conversationId)) return { kind: 'skipped', reason: 'lone_candidate' };
  const candidates = [currentCandidate, ...allowed.map(({ messageId, conversationId, observedAt, quote }) => ({ messageId, conversationId, observedAt, quote }))];
  const updatedAt = new Map<string, number>([[input.messageId, current!.updatedAt], ...allowed.map(item => [item.messageId, item.updatedAt] as [string, number])]);
  return { kind: 'semantic_eligible', current: currentCandidate, candidates, anchors: candidates.map(item => ({ messageId: item.messageId, conversationId: item.conversationId, observedAt: item.observedAt, updatedAt: updatedAt.get(item.messageId)! })) };
}

async function quoteSuppressed(owner: string, quote: string) {
  return anyBehaviorSuppressed(db(), owner, await behaviorSuppressionKeys({ behaviorEvidence: [{ quote }] }));
}

/**
 * SQL (prefixed with AND): every shortlist anchor still exists unchanged in its
 * original, existing conversation with no forget tombstone on either.
 */
const ANCHORS_CURRENT = `AND NOT EXISTS (SELECT 1 FROM json_each(?) a WHERE NOT EXISTS (SELECT 1 FROM records m JOIN records c ON c.owner=m.owner AND c.kind='conversation' AND c.id=json_extract(m.data,'$.conversationId')
    WHERE m.owner=? AND m.kind='message' AND m.id=json_extract(a.value,'$.messageId') AND m.updated_at=json_extract(a.value,'$.updatedAt') AND m.created_at=json_extract(a.value,'$.observedAt') AND json_extract(m.data,'$.conversationId')=json_extract(a.value,'$.conversationId'))
    OR EXISTS (SELECT 1 FROM records t WHERE t.owner=? AND t.kind='forget-tombstone' AND ((json_extract(t.data,'$.targetKind')='message' AND json_extract(t.data,'$.targetId')=json_extract(a.value,'$.messageId')) OR (json_extract(t.data,'$.targetKind')='conversation' AND json_extract(t.data,'$.targetId')=json_extract(a.value,'$.conversationId')))))`;
async function anchorsCurrent(owner: string, anchors: Anchor[], revision: number, generation: number) {
  return Boolean(await db().prepare(`SELECT 1 AS ok WHERE COALESCE((SELECT json_extract(data,'$.revision') FROM records WHERE owner=? AND kind='privacy-revision' LIMIT 1),0)=?
    AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.memoryLearning.enabled')=1 AND COALESCE(json_extract(value,'$.memoryLearning.generation'),0)=?) ${ANCHORS_CURRENT}`)
    .bind(owner, revision, `settings:${owner}`, generation, JSON.stringify(anchors), owner, owner).first());
}

async function proposeExact(owner: string, input: Input, selected: BehaviorObservation[]): Promise<MemoryProposal | null> {
  const candidates = await Promise.all(selected.slice(0, MAX_VERIFY).map(async candidate => {
    const [saved, conversation] = await Promise.all([get(owner, 'message', candidate.messageId), get(owner, 'conversation', candidate.conversationId)]);
    if (!eligibleUserMessage(saved) || !saved || !conversation || saved.conversationId !== candidate.conversationId || saved.createdAt !== candidate.observedAt) return null;
    const current = observeBehaviorCorrection({ messageId: saved.id, conversationId: saved.conversationId, content: saved.content, observedAt: saved.createdAt });
    return current?.behaviorKey === candidate.behaviorKey && current.quote === candidate.quote ? current : null;
  }));
  const proposal = proposeRepeatedBehaviors(candidates.filter((item): item is NonNullable<typeof item> => item !== null)).find(item => item.evidence.some(evidence => evidence.messageId === input.messageId));
  if (!proposal || proposal.evidence.length < 2) return null;
  if (await anyBehaviorSuppressed(db(), owner, await behaviorSuppressionKeys({ behaviorKey: proposal.behaviorKey, behaviorEvidence: proposal.evidence }))) return null;

  const existingRows = (await db().prepare("SELECT data FROM records WHERE owner=? AND kind='memory-proposal' AND json_extract(data,'$.behaviorKey')=? ORDER BY updated_at DESC LIMIT 100").bind(owner, proposal.behaviorKey).all<{ data: string }>()).results || [];
  const existing = existingRows.flatMap(row => { try { return [JSON.parse(row.data) as Data]; } catch { return []; } });
  // A rejection is the owner's decision for this behavior. Pending and approved
  // versions are likewise terminal for the same behavior. A stale proposal may
  // be replaced only when the qualifying message set has changed.
  if (existing.some(item => ['pending', 'approved', 'rejected'].includes(item.status) || (item.status === 'stale' && sameEvidence(item.behaviorEvidence, proposal.evidence)))) return null;

  return await memoryProposalStore(db()).create(owner, {
    outcomeId: input.outcomeId, title: proposal.title, content: proposal.content,
    behaviorKey: proposal.behaviorKey, behaviorEvidence: proposal.evidence, requireLearningEnabled: true,
  });
}

/**
 * Atomically reserve the one permitted semantic call for (owner, message, privacy
 * revision). A retry is allowed once, only from a `retryable` or lease-expired claim.
 * Claims hold IDs/revisions only, never message text.
 */
type Claim = { id: string; fence: number; privacyRevision: number; learningGeneration: number };
async function claimSemantic(owner: string, messageId: string, anchors: Anchor[], now: number): Promise<Claim | null> {
  const revision = await privacyRevision(owner);
  const generation = Number((await settings(owner)).memoryLearning?.generation) || 0;
  const id = `bsc-${await sha256(`${owner}\u0000${messageId}\u0000${revision}`)}`;
  const data = { messageId, privacyRevision: revision, learningGeneration: generation, status: 'claimed', attempts: 1, fence: 1, leaseUntil: now + SEMANTIC_LIMITS.leaseMs, anchors };
  const enabledAtGeneration = `EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.memoryLearning.enabled')=1 AND COALESCE(json_extract(value,'$.memoryLearning.generation'),0)=?)`;
  const inserted = await db().prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'${CLAIM_KIND}',?,?,? WHERE COALESCE((SELECT json_extract(data,'$.revision') FROM records WHERE owner=? AND kind='privacy-revision' LIMIT 1),0)=?
      AND ${enabledAtGeneration} ${ANCHORS_CURRENT}
    ON CONFLICT(id) DO NOTHING`).bind(id, owner, JSON.stringify(data), now, now, owner, revision, `settings:${owner}`, generation, JSON.stringify(anchors), owner, owner).run();
  if (inserted.meta.changes) return { id, fence: 1, privacyRevision: revision, learningGeneration: generation };
  const existing = await db().prepare(`SELECT data,updated_at FROM records WHERE owner=? AND kind='${CLAIM_KIND}' AND id=?`).bind(owner, id).first<{ data: string; updated_at: number }>();
  if (!existing) return null;
  let claim: Data; try { claim = JSON.parse(existing.data); } catch { return null; }
  const retryable = claim.status === 'retryable' || (claim.status === 'claimed' && Number(claim.leaseUntil) < now);
  if (!retryable || Number(claim.attempts) >= SEMANTIC_LIMITS.attempts || Number(claim.learningGeneration) !== generation) return null;
  const fence = Number(claim.fence) + 1;
  const updated = await db().prepare(`UPDATE records SET data=json_set(data,'$.status','claimed','$.attempts',?,'$.fence',?,'$.leaseUntil',?),updated_at=? WHERE owner=? AND kind='${CLAIM_KIND}' AND id=? AND data=? AND updated_at=?
    AND ${enabledAtGeneration} ${ANCHORS_CURRENT}`)
    .bind(Number(claim.attempts) + 1, fence, now + SEMANTIC_LIMITS.leaseMs, now, owner, id, existing.data, existing.updated_at, `settings:${owner}`, generation, JSON.stringify(anchors), owner, owner).run();
  return updated.meta.changes ? { id, fence, privacyRevision: revision, learningGeneration: generation } : null;
}

async function finishClaim(owner: string, claim: { id: string; fence: number }, status: 'retryable' | 'blocked', reason: string) {
  await db().prepare(`UPDATE records SET data=json_set(json_remove(data,'$.leaseUntil'),'$.status',?,'$.reason',?),updated_at=? WHERE owner=? AND kind='${CLAIM_KIND}' AND id=? AND json_extract(data,'$.status')='claimed' AND json_extract(data,'$.fence')=?`)
    .bind(status, reason, Date.now(), owner, claim.id, claim.fence).run();
}

function defaultClassifier(): SemanticClassifier | null {
  const env = runtime() as Data;
  let rates: Record<string, number> | undefined;
  try { rates = env.OPENAI_OUTPUT_RATES_JSON ? JSON.parse(env.OPENAI_OUTPUT_RATES_JSON) : undefined; } catch { return null; }
  let model: string;
  // Background learning has no owner to tell: an invalid override disables the classifier instead of using another model.
  try { model = interpretationModel(env); } catch { traceInterpretation('behavior_classifier', INVALID_MODEL, 'unsupported', null, Date.now()); return null; }
  return openAiSemanticClassifier({ apiKey: env.OPENAI_API_KEY, model, maxCostUsd: env.OPENAI_MAX_OUTPUT_COST_USD ? Number(env.OPENAI_MAX_OUTPUT_COST_USD) : undefined, outputUsdPerMillion: rates });
}

/** Run the single fenced semantic classification for an eligible observation. */
async function proposeSemantic(owner: string, input: Input, decision: Extract<BehaviorObservationDecision, { kind: 'semantic_eligible' }>, deps: BehaviorLearningDependencies): Promise<MemoryProposal | null> {
  const classifier = deps.classifier === undefined ? defaultClassifier() : deps.classifier;
  if (!classifier) return null;
  const claim = await claimSemantic(owner, input.messageId, decision.anchors, (deps.now ?? Date.now)());
  if (!claim) return null;
  // Immediately before dispatch: anchors, privacy and learning generation are still current,
  // and no candidate became suppressed; deleted or forgotten text is never transmitted.
  if (!await anchorsCurrent(owner, decision.anchors, claim.privacyRevision, claim.learningGeneration) || (await Promise.all(decision.candidates.map(item => quoteSuppressed(owner, item.quote)))).some(Boolean)) {
    await finishClaim(owner, claim, 'blocked', 'stale_before_dispatch'); return null;
  }
  const shortlist = decision.candidates.map((candidate, index) => ({ id: `c${index + 1}`, candidate }));
  let result: Awaited<ReturnType<SemanticClassifier>>;
  try { result = await classifier({ candidates: shortlist.map(item => ({ id: item.id, text: item.candidate.quote.slice(0, SEMANTIC_LIMITS.quoteChars) })) }); }
  catch { result = { status: 'transient' }; }
  if (result.status === 'transient') { await finishClaim(owner, claim, 'retryable', 'transient_model_failure'); return null; }
  const verdict = result.status === 'ok' ? validateSemanticVerdict(result.output, shortlist, input.messageId) : null;
  if (!verdict) { await finishClaim(owner, claim, 'blocked', 'rejected_or_uncertain'); return null; }
  const behaviorSemantic = { ...verdict.identity, version: SEMANTIC_HABIT_VERSION };
  const behaviorKey = semanticBehaviorKey(verdict.identity);
  const existing = await db().prepare("SELECT 1 AS present FROM records WHERE owner=? AND kind='memory-proposal' AND json_extract(data,'$.behaviorKey')=? AND json_extract(data,'$.status') IN ('pending','approved','rejected') LIMIT 1").bind(owner, behaviorKey).first();
  if (existing) { await finishClaim(owner, claim, 'blocked', 'already_reviewed'); return null; }
  try {
    const proposal = await memoryProposalStore(db()).create(owner, {
      outcomeId: input.outcomeId, title: verdict.evidence[0]!.quote.split(/\s+/).slice(0, 8).join(' ').slice(0, 120), content: verdict.evidence[0]!.quote,
      behaviorKey, behaviorEvidence: verdict.evidence, behaviorSemantic, requireLearningEnabled: true, semanticClaim: claim,
    });
    // The proposal and the claim's consumption were committed atomically by create().
    return proposal;
  } catch {
    // Stale/forgotten/suppressed/opted-out results are terminal for this claim.
    await finishClaim(owner, claim, 'blocked', 'guard_rejected');
    return null;
  }
}

/**
 * Observe a just-saved owner message after its answer outcome exists. Returns a
 * pending proposal only; callers must never let a null/error affect the answer.
 */
export async function observeAndProposeBehavior(owner: string, input: Input, deps: BehaviorLearningDependencies = {}): Promise<MemoryProposal | null> {
  try {
    const decision = await decideBehaviorObservation(owner, input);
    if (decision.kind === 'exact_handled') return decision.proposal;
    if (decision.kind === 'semantic_eligible') return await proposeSemantic(owner, input, decision, deps);
    return null;
  } catch {
    // Learning is strictly best-effort and must never change a saved reply.
    return null;
  }
}
