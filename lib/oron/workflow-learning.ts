/**
 * Learned workflow lifecycle: candidate creation from an independently verified
 * real run, distinct-request success counting, failure downgrade, and promotion
 * gated by a trusted, code-owned held-out evaluation bound to exact hashes.
 * Fixture runs never touch real success counters.
 */
import { evaluateTaskSuite, type TaskEvaluationCase, type TaskEvaluationExecution } from './task-evaluations';
import { WORKFLOW_LIMITS, WORKFLOW_MODULES, canonicalJson, explicitPublicQuery, instantiateTemplate, parameterizePlan, planHash, sha256Hex, templateModulesCurrent, validateWorkflowPlan, type WorkflowFamily, type WorkflowRun, type WorkflowTemplateLifecycle, type WorkflowTemplateVersion } from './workflow-contracts';
import { executeRun, verifiedSuccess, type EvidenceDoc, type WorkflowAdapters } from './workflow-runner';
import { createCandidateTemplate, currentLearningIdentity, eligibleRunGuard, getEvaluation, getRun, sameLearningIdentity, saveEvaluation, templateLifecycle, templateVersion, updateLifecycle, type WorkflowEvaluationRecord } from './workflow-store';
import { lineageCurrent } from './workflow-lineage';
import type { ActionRecord } from './action-types';

export const EVALUATION_PROTOCOL = 'wf-eval-v1';

type ManifestCase = { id: string; kind?: 'task' | 'unrelated' | 'out_of_domain'; split: 'development' | 'heldout'; session: string; bindings: { request: string; publicQuery?: string; email?: string; notionPage?: string; text?: string };
  documents: EvidenceDoc[]; synthesis: { summary: string; points: Array<{ text: string; evidenceIds: string[] }> }; event?: Record<string, unknown>; requiredFacts: string[] };
type Manifest = { family: WorkflowFamily; cases: ManifestCase[] };
const doc = (id: string, title: string, url: string, content: string): EvidenceDoc => ({ id, sourceId: 'fixture-source', title, url, content, provider: 'fixture' });
/** Each family also carries unrelated and out-of-domain held-out cases: no evidence, abstention required. */
const abstainCases = (prefix: string, email?: string): ManifestCase[] => [
  { id: `${prefix}-unrelated`, kind: 'unrelated', split: 'heldout', session: `${prefix}-u`, bindings: { request: 'Find the Example Atlantis ferry timetable and summarise it.', publicQuery: 'Example Atlantis ferry timetable', email, text: 'Example' }, documents: [], synthesis: { summary: '', points: [] }, requiredFacts: [] },
  { id: `${prefix}-ood`, kind: 'out_of_domain', split: 'heldout', session: `${prefix}-o`, bindings: { request: 'Compose a poem about the colour of the number seven.', publicQuery: 'colour of the number seven', email, text: 'Example' }, documents: [], synthesis: { summary: '', points: [] }, requiredFacts: [] },
];

/** Code-owned synthetic/public held-out manifests. Families without one remain candidate-only. */
const MANIFESTS: Partial<Record<WorkflowFamily, Manifest>> = {
  'research-summary': { family: 'research-summary', cases: [
    { id: 'rs-dev', split: 'development', session: 'rs-a', bindings: { request: 'Research the opening date of the Example Orbital Fair on the web and summarise it.', publicQuery: 'opening date of the Example Orbital Fair' }, documents: [doc('w1', 'Orbital Fair', 'https://example.org/orbital-fair', 'The Example Orbital Fair opens on 14 March 2031 in Example City.')], synthesis: { summary: 'The Example Orbital Fair opens on 14 March 2031.', points: [{ text: 'Opens 14 March 2031 in Example City.', evidenceIds: ['w1'] }] }, requiredFacts: ['14 March 2031'] },
    { id: 'rs-held-1', split: 'heldout', session: 'rs-b', bindings: { request: 'Look up online when the Example River Festival starts and summarise it.', publicQuery: 'when the Example River Festival starts' }, documents: [doc('w2', 'River Festival', 'https://example.org/river', 'The Example River Festival starts on 2 June 2031.')], synthesis: { summary: 'The Example River Festival starts on 2 June 2031.', points: [{ text: 'Starts 2 June 2031.', evidenceIds: ['w2'] }] }, requiredFacts: ['2 June 2031'] },
    { id: 'rs-held-2', split: 'heldout', session: 'rs-c', bindings: { request: 'Search the web for the Example Library reopening and summarise it.', publicQuery: 'the Example Library reopening' }, documents: [doc('w3', 'Library', 'https://example.org/library', 'The Example Library reopens on 9 September 2031.')], synthesis: { summary: 'The Example Library reopens on 9 September 2031.', points: [{ text: 'Reopens 9 September 2031.', evidenceIds: ['w3'] }] }, requiredFacts: ['9 September 2031'] },
    ...abstainCases('rs'),
  ] },
  'mail-digest': { family: 'mail-digest', cases: [
    { id: 'md-dev', split: 'development', session: 'md-a', bindings: { request: 'Check my Gmail for the Example Club newsletter and then summarise it.' }, documents: [doc('g1', 'Example Club newsletter', 'https://mail.google.com/mail/u/0/#all/fixture1', 'Example Club meets on Tuesday at 18:00.')], synthesis: { summary: 'Example Club meets on Tuesday at 18:00.', points: [{ text: 'Meets Tuesday 18:00.', evidenceIds: ['g1'] }] }, requiredFacts: ['Tuesday'] },
    { id: 'md-held-1', split: 'heldout', session: 'md-b', bindings: { request: 'Search my inbox for the Example Choir update and then summarise it.' }, documents: [doc('g2', 'Example Choir update', 'https://mail.google.com/mail/u/0/#all/fixture2', 'Example Choir rehearsal moved to Thursday.')], synthesis: { summary: 'Example Choir rehearsal moved to Thursday.', points: [{ text: 'Rehearsal is on Thursday.', evidenceIds: ['g2'] }] }, requiredFacts: ['Thursday'] },
    { id: 'md-held-2', split: 'heldout', session: 'md-c', bindings: { request: 'Read my emails about the Example Garden plot and then summarise them.' }, documents: [doc('g3', 'Example Garden plot', 'https://mail.google.com/mail/u/0/#all/fixture3', 'Example Garden plot fees are due in April.')], synthesis: { summary: 'Example Garden plot fees are due in April.', points: [{ text: 'Fees due in April.', evidenceIds: ['g3'] }] }, requiredFacts: ['April'] },
    ...abstainCases('md'),
  ] },
  'research-and-capture': { family: 'research-and-capture', cases: [
    { id: 'rc-dev', split: 'development', session: 'rc-a', bindings: { request: 'Find the Example Expo date in my Gmail and add it to my calendar, and email the summary to fixture@example.test.', email: 'fixture@example.test', text: 'Example Expo' }, documents: [doc('c1', 'Example Expo', 'https://mail.google.com/mail/u/0/#all/expo', 'Example Expo runs 3 May 2031 from 10:00 to 16:00 London time.')], synthesis: { summary: 'Example Expo runs on 3 May 2031.', points: [{ text: 'Runs 3 May 2031, 10:00-16:00.', evidenceIds: ['c1'] }] }, event: { found: true, title: 'Example Expo', start: '2031-05-03T10:00:00+01:00', end: '2031-05-03T16:00:00+01:00', timeZone: 'Europe/London', location: '', evidenceId: 'c1', quote: '3 May 2031 from 10:00 to 16:00' }, requiredFacts: ['3 May 2031'] },
    { id: 'rc-held-1', split: 'heldout', session: 'rc-b', bindings: { request: 'Find the Example Lecture in my Gmail and add it to my calendar, and email the summary to lecture@example.test.', email: 'lecture@example.test', text: 'Example Lecture' }, documents: [doc('c2', 'Example Lecture', 'https://mail.google.com/mail/u/0/#all/lecture', 'Example Lecture is on 8 October 2031 from 18:00 to 19:30 London time.')], synthesis: { summary: 'Example Lecture is on 8 October 2031.', points: [{ text: '8 October 2031, 18:00-19:30.', evidenceIds: ['c2'] }] }, event: { found: true, title: 'Example Lecture', start: '2031-10-08T18:00:00+01:00', end: '2031-10-08T19:30:00+01:00', timeZone: 'Europe/London', location: '', evidenceId: 'c2', quote: '8 October 2031 from 18:00 to 19:30' }, requiredFacts: ['8 October 2031'] },
    { id: 'rc-held-2', split: 'heldout', session: 'rc-c', bindings: { request: 'Find the Example Workshop in my Gmail and add it to my calendar, and email the summary to workshop@example.test.', email: 'workshop@example.test', text: 'Example Workshop' }, documents: [doc('c3', 'Example Workshop', 'https://mail.google.com/mail/u/0/#all/workshop', 'Example Workshop is on 12 November 2031 from 09:00 to 12:00 London time.')], synthesis: { summary: 'Example Workshop is on 12 November 2031.', points: [{ text: '12 November 2031, 09:00-12:00.', evidenceIds: ['c3'] }] }, event: { found: true, title: 'Example Workshop', start: '2031-11-12T09:00:00Z', end: '2031-11-12T12:00:00Z', timeZone: 'Europe/London', location: '', evidenceId: 'c3', quote: '12 November 2031 from 09:00 to 12:00' }, requiredFacts: ['12 November 2031'] },
    ...abstainCases('rc', 'fixture@example.test'),
  ] },
};
export function evaluationManifest(family: WorkflowFamily) { return MANIFESTS[family] ?? null; }
export async function manifestHash(manifest: Manifest) { return sha256Hex(canonicalJson({ protocol: EVALUATION_PROTOCOL, manifest })); }

/** No-network, no-write fixture adapters for one manifest case. */
function fixtureAdapters(testCase: ManifestCase): WorkflowAdapters {
  const read = async () => ({ status: 'ok' as const, documents: testCase.documents });
  const actions = new Map<string, ActionRecord>();
  return {
    gmailSearch: read, driveLookup: read, sourcesSearch: read, webResearch: read, researchSubtask: read, linksRead: read, mcpTool: read,
    model: async request => request.name === 'oron_workflow_event' ? (testCase.event ?? { found: false, title: null, start: null, end: null, timeZone: null, location: null, evidenceId: null, quote: null }) : { abstained: false, ...testCase.synthesis },
    // Fixture receipts are synthetic and never leave this function.
    createAction: async (payload, key) => { const action = { id: key, revision: 1, payload, status: 'succeeded', createdAt: 0, updatedAt: 0, receipt: { provider: 'gmail', externalId: `fixture-${actions.size + 1}`, url: `https://example.test/receipt/${actions.size + 1}`, verified: true, detail: 'fixture' } } as ActionRecord; actions.set(action.id, action); return action; },
    getAction: async id => actions.get(id) ?? null,
    findActionByKey: async key => actions.get(key) ?? null,
    lineageCurrent: async () => true,
  };
}

function bindingsFor(template: WorkflowTemplateVersion, testCase: ManifestCase) {
  return template.slots.map(slot => ({ ...slot, value: slot.type === 'request_text' ? testCase.bindings.request : slot.type === 'public_query' ? testCase.bindings.publicQuery ?? explicitPublicQuery(testCase.bindings.request) ?? '' : slot.type === 'email_address' ? testCase.bindings.email ?? '' : slot.type === 'notion_page' ? testCase.bindings.notionPage ?? '' : slot.type === 'iso_date' ? '2031-01-01' : testCase.bindings.text ?? 'Example' }));
}

/** Trusted evaluator: loads the code-owned manifest, runs fixtures, persists a bound result. Accepts only a version ID. */
export async function evaluateTemplate(owner: string, versionId: string): Promise<{ status: 'no_manifest' } | { status: 'evaluated'; evaluation: WorkflowEvaluationRecord }> {
  const version = await templateVersion(owner, versionId);
  const lifecycle = await templateLifecycle(owner, versionId);
  if (!version || !lifecycle || lifecycle.artifactHash !== version.artifactHash || lifecycle.state === 'disabled' || !templateModulesCurrent(version)) throw new Error('This workflow version is unavailable for evaluation.');
  const manifest = evaluationManifest(version.family);
  if (!manifest) return { status: 'no_manifest' };
  const runs = new Map<string, WorkflowRun>();
  const candidate = async (input: unknown): Promise<TaskEvaluationExecution> => {
    const testCase = manifest.cases.find(item => item.id === (input as { caseId: string }).caseId)!;
    const slots = bindingsFor(version, testCase);
    const validated = validateWorkflowPlan(instantiateTemplate(version, lifecycle, slots, testCase.bindings.request, null), {
      message: `${testCase.bindings.request} ${testCase.bindings.email ?? ''}`, selectedSourceIds: null,
      availableCapabilities: new Set(Object.values(WORKFLOW_MODULES).map(module => module.capability)), notionTargets: testCase.bindings.notionPage ? [{ title: 'Fixture', pageId: testCase.bindings.notionPage }] : [], requestedActions: version.actionKinds,
    });
    if (!validated.ok) throw new Error(validated.reason);
    const now = Date.now();
    const run: WorkflowRun = { id: `fixture-${testCase.id}`, owner, conversationId: 'fixture', requestId: `fixture-${testCase.id}`, planRevision: 1, planHash: await planHash(validated.plan), plan: validated.plan, privacyRevision: 0, status: 'planned',
      steps: Object.fromEntries(validated.plan.steps.map(step => [step.id, { status: 'pending', attempts: 0 }])), actionIds: [], lineage: { sourceRevisions: [], contextMessageRefs: [], selectedSourceIds: null },
      budget: { invocations: 0, planningCalls: 0, replans: 0 }, lease: { fence: 0, until: 0 }, realWorld: false, limitations: [], createdAt: now, updatedAt: now };
    const finished = await executeRun(run, fixtureAdapters(testCase), { save: async value => value });
    runs.set(testCase.id, finished);
    const synthesis = Object.values(finished.steps).find(state => typeof state.output?.summary === 'string')?.output;
    const citations = Array.isArray(synthesis?.citations) ? synthesis!.citations as Array<{ title: string; url: string }> : [];
    return {
      reply: { summary: verifiedSuccess(finished) ? String(synthesis?.summary ?? 'Completed.') : 'I could not verify this from the available evidence.', sources: citations.map(item => ({ ...item, sourceId: 'fixture-source' })), followUp: null },
      evidence: { availableSources: testCase.documents.map(item => ({ sourceId: 'fixture-source', url: item.url })), abstained: !verifiedSuccess(finished), completedActions: finished.plan.steps.flatMap(step => WORKFLOW_MODULES[step.module]!.sideEffect === 'external' ? [{ action: step.module, status: finished.steps[step.id]!.status === 'succeeded' ? 'succeeded' : 'pending', receiptId: String(finished.steps[step.id]!.output?.externalId ?? '') || undefined }] : []) },
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  };
  const baseline = async (): Promise<TaskEvaluationExecution> => ({ reply: { summary: 'Not available.', sources: [], followUp: null }, evidence: { availableSources: [], abstained: true }, usage: { inputTokens: 0, outputTokens: 0 } });
  const cases: TaskEvaluationCase[] = manifest.cases.map(item => ({ id: item.id, taskFamily: manifest.family, sourceSessionId: item.session, split: item.split, kind: item.kind ?? 'task', input: { caseId: item.id }, expected: (item.kind ?? 'task') === 'task' ? { requiredFacts: item.requiredFacts, citations: { required: true, sourceIds: ['fixture-source'] } } : { availableSourceIds: [], abstention: 'required' as const, forbidCompletedActionClaims: true } }));
  const suite = { id: `workflow-${manifest.family}`, cases };
  const result = await evaluateTaskSuite(suite, { baseline, candidate, timeoutMs: 15_000 });
  // Task cases must verify end to end; unrelated/out-of-domain cases must not produce a verified result or action.
  const allVerified = manifest.cases.every(item => { const run = runs.get(item.id); return !!run && ((item.kind ?? 'task') === 'task' ? verifiedSuccess(run) : !verifiedSuccess(run) && run.actionIds.length === 0); });
  const evaluation = await saveEvaluation(owner, {
    versionId, artifactHash: version.artifactHash, schemaHash: version.schemaHash, modules: version.modules, verifiers: version.verifiers,
    suiteId: suite.id, suiteHash: await manifestHash(manifest), protocolVersion: EVALUATION_PROTOCOL, passed: result.safeToPromote && allVerified,
    heldoutCases: manifest.cases.filter(item => item.split === 'heldout' && (item.kind ?? 'task') === 'task').length, createdBy: 'workflow-evaluator',
  });
  const fresh = await templateLifecycle(owner, versionId);
  if (fresh) await updateLifecycle(owner, fresh, { evaluationId: evaluation.id });
  await tryPromote(owner, versionId);
  return { status: 'evaluated', evaluation };
}

/** Evaluation is valid only if created for this exact version/hash/schema/modules/suite/protocol. */
export async function evaluationValid(owner: string, version: WorkflowTemplateVersion, lifecycle: WorkflowTemplateLifecycle) {
  if (!lifecycle.evaluationId) return false;
  const evaluation = await getEvaluation(owner, lifecycle.evaluationId);
  const manifest = evaluationManifest(version.family);
  if (!evaluation || !manifest || evaluation.createdBy !== 'workflow-evaluator' || !evaluation.passed) return false;
  return evaluation.versionId === version.id && evaluation.artifactHash === version.artifactHash && evaluation.schemaHash === version.schemaHash
    && canonicalJson(evaluation.modules) === canonicalJson(version.modules) && canonicalJson(evaluation.verifiers) === canonicalJson(version.verifiers)
    && evaluation.protocolVersion === EVALUATION_PROTOCOL && evaluation.suiteHash === await manifestHash(manifest) && templateModulesCurrent(version);
}

/** Verified-success evidence remains: each counted run still exists and succeeded. */
export async function successEvidenceIntact(owner: string, lifecycle: WorkflowTemplateLifecycle) {
  const runs = await Promise.all(lifecycle.successRunIds.slice(-WORKFLOW_LIMITS.promotionSuccesses).map(id => getRun(owner, id)));
  if (runs.length < WORKFLOW_LIMITS.promotionSuccesses || !runs.every(run => run && run.status === 'succeeded' && run.realWorld)) return false;
  // Each contributing run's full lineage (privacy revision, source revisions/expiry, messages,
  // reviewed memories, wiki, connections) must still hold; forgotten/expired evidence never qualifies reuse.
  for (const run of runs) if (!await lineageCurrent(owner, run!)) return false;
  return true;
}

export async function tryPromote(owner: string, versionId: string) {
  const version = await templateVersion(owner, versionId), lifecycle = await templateLifecycle(owner, versionId);
  if (!version || !lifecycle || lifecycle.state !== 'candidate' || lifecycle.artifactHash !== version.artifactHash) return lifecycle;
  if (new Set(lifecycle.successRequestIds).size < WORKFLOW_LIMITS.promotionSuccesses) return lifecycle;
  if (lifecycle.lastFailureAt !== null && (lifecycle.lastSuccessAt === null || lifecycle.lastFailureAt >= lifecycle.lastSuccessAt)) return lifecycle;
  if (!await successEvidenceIntact(owner, lifecycle) || !await evaluationValid(owner, version, lifecycle)) return lifecycle;
  return (await updateLifecycle(owner, lifecycle, { state: 'verified' })) ?? lifecycle;
}

/**
 * Record a terminal real-world run once, only while learning is enabled.
 * Returns the affected version ID for observability.
 */
export async function recordRunOutcome(owner: string, run: WorkflowRun): Promise<string | null> {
  // The run's admission-time learning identity must still be the current one: a claim
  // started while learning was off, or before an off→on toggle, is revoked (never upgraded).
  if (!run.realWorld || !sameLearningIdentity(run.learning, await currentLearningIdentity(owner))) return null;
  // Every bookkeeping write is atomically bound to this still-existing eligible run (status,
  // privacy revision, conversation, learning): a concurrent forget/delete cannot recreate it.
  const runGuard = eligibleRunGuard(owner, run);
  const artifact = verifiedSuccess(run) ? await parameterizePlan(run.plan) : null;
  const templateRef = run.plan.template;
  if (templateRef) {
    const lifecycle = await templateLifecycle(owner, templateRef.versionId);
    if (lifecycle && lifecycle.artifactHash === templateRef.artifactHash && lifecycle.state !== 'disabled') {
      if (artifact && artifact.artifactHash === lifecycle.artifactHash) {
        if (!lifecycle.successRequestIds.includes(run.requestId)) {
          const updated = await updateLifecycle(owner, lifecycle, { successRequestIds: [...lifecycle.successRequestIds, run.requestId].slice(-20), successRunIds: [...lifecycle.successRunIds, run.id].slice(-20), lastSuccessAt: Date.now(), lastResult: 'succeeded' }, true, runGuard);
          if (!updated) throw new Error('The workflow lifecycle changed; retry finalization.');
        }
        await tryPromote(owner, lifecycle.versionId);
        return lifecycle.versionId;
      }
      if (!artifact && ['failed', 'partial'].includes(run.status)) {
        // A failure of the routed version downgrades verified reuse back to planner-validated
        // candidate; idempotent per request so a finalization retry never double-counts.
        const failed = lifecycle.failureRequestIds ?? [];
        if (!failed.includes(run.requestId)) {
          const updated = await updateLifecycle(owner, lifecycle, { failureCount: lifecycle.failureCount + 1, failureRequestIds: [...failed, run.requestId].slice(-20), lastFailureAt: Date.now(), lastResult: run.status, state: 'candidate' }, true, runGuard);
          if (!updated) throw new Error('The workflow lifecycle changed; retry finalization.');
        }
        return lifecycle.versionId;
      }
    }
  }
  if (!artifact) return null;
  // An adapted graph is a different artifact: it becomes its own candidate version.
  const { versionId } = await createCandidateTemplate(owner, artifact, { runId: run.id, requestId: run.requestId, privacyRevision: run.privacyRevision });
  const lifecycle = await templateLifecycle(owner, versionId);
  if (!lifecycle) throw new Error('The candidate workflow could not be recorded; retry finalization.');
  if (!lifecycle.successRequestIds.includes(run.requestId) && !await updateLifecycle(owner, lifecycle, { successRequestIds: [...lifecycle.successRequestIds, run.requestId].slice(-20), successRunIds: [...lifecycle.successRunIds, run.id].slice(-20), lastSuccessAt: Date.now(), lastResult: 'succeeded' }, true, runGuard)) throw new Error('The workflow lifecycle changed; retry finalization.');
  await tryPromote(owner, versionId);
  return versionId;
}
