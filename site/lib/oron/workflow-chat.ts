import { fetchOpenAI } from './openai-runtime-fetch';
import { validTimeZone } from './schedule-time';
/**
 * Chat entry point for adaptive workflows. `ask()` calls `maybeRunWorkflowTurn`
 * once; eligible nontrivial requests are planned (or routed to a learned
 * template), executed through real Oron adapters, and saved as one guarded chat
 * answer. Ineligible requests return null and keep the legacy path unchanged.
 */
import { messageConversation } from '../../db/workflow-history-sql';
import { interpretationModel } from './interpretation-model';
import { db, get, runtime, settings, type Data, type RecordItem } from './store';
import { putUnderTurn } from './turns';
import { conversationStore } from './conversations';
import { HttpError } from './auth';
import { isOverloadError } from './d1-errors';
import type { AssistantReply } from './format';
import { isSourceEligible, provenanceIds, rankKnowledgeRecords, scopeKnowledgeContext } from './knowledge';
import { loadChatSources } from './retrieval';
import { searchGmailHistory, assertGmailHistoryConnection } from './gmail-history';
import { sourceRevisionMatches } from './source-revision-proof';
import { captureInheritedSources, mergeInheritedSourceProofs, readMessageSourceProofs, sourceRootStamp, type InheritedSourceProof } from './inherited-source-proof';
import { wikiRevisionMatches, wikiVersion } from './wiki-revision';
import { searchLiveDrive, assertLiveDriveConnection } from './live-drive';
import { loadSourceDocuments } from './source-documents';
import { sourceCitationUrl } from './source-links';
import { exploreSourceLinks } from './link-exploration';
import { researchWeb } from './web-research';
import { createResearchChild, joinResearchChild, runResearchChild, cancelChildrenOf, ResearchChildError } from './research-subtask';
import { ownerActions, actionCapabilities } from './actions';
import { learningStore } from './learning';
import { observeAndProposeBehavior } from './behavior-learning-store';
import { reconcileReplayFeedback } from './replay-feedback';
import type { TurnFence } from './turn-guard';
import { WORKFLOW_LIMITS, WORKFLOW_MODULES, explicitPublicQuery, instantiateTemplate, planHash, publicQueryProblem, requestedActionKinds, sha256Hex, TERMINAL_RUN_STATUSES, validateWorkflowPlan, type ActionKind, type ValidationContext, type WorkflowPlan, type WorkflowRun } from './workflow-contracts';
import { allowLinkedPageStep, detectFamily, openAiPlanner, planWithModel, routeWorkflow, workflowEligible, workflowTurnAllowed, type Planner, type RouteCandidate } from './workflow-planner';
import { executeRun, type EvidenceDoc, type ModelRequest, type SourceRef, type WorkflowAdapters } from './workflow-runner';
import { cancelRun, claimPlanning, claimRun, conversationHead, conversationHeadGuard, createRun, markStale, currentLearningIdentity, currentPrivacyRevision, getRequest, getRun, getRunForProjection, listTemplates, ownWorkflowResponse, releasePlanning, reserveWorkflowRequest, resumableRuns, sameLearningIdentity, unfinalizedTerminalRuns, markLearningRecorded, runLiveGuard, runsLinkedToAction, saveRun, templateLifecycle, WorkflowLeaseLost, WorkflowRequestConflict, type WorkflowRequest } from './workflow-store';
import { filterEligibleAutoMemories, autoMemorySnapshots } from './auto-memory';
import { ActionError, actionHash } from './actions-store';
import { evaluationValid, recordRunOutcome, successEvidenceIntact } from './workflow-learning';
import { connectionGuardFor, googleConnection, lineageCurrent } from './workflow-lineage';

const TRUSTED_LINK_HOSTS = ['api.github.com', 'github.com', 'raw.githubusercontent.com', 'tokensand.com', 'luma.com', 'luma.link', 'docs.nvidia.com', 'developer.nvidia.com', 'www.vastdata.com'];

type Env = Data;
function rates(env: Env): Record<string, number> | undefined { try { return env.OPENAI_OUTPUT_RATES_JSON ? JSON.parse(env.OPENAI_OUTPUT_RATES_JSON) : undefined; } catch { return undefined; } }
const maxCost = (env: Env) => env.OPENAI_MAX_OUTPUT_COST_USD ? Number(env.OPENAI_MAX_OUTPUT_COST_USD) : undefined;

/** Fail-closed output-cost policy shared by every workflow model adapter. */
export function modelWithinBudget(env: Env, model: string, maxOutputTokens: number) {
  const configured = maxCost(env);
  if (configured === undefined) return true;
  if (!Number.isFinite(configured) || configured <= 0) return false;
  const table = rates(env);
  const rate = table && Object.hasOwn(table, model) ? table[model] : undefined;
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 && maxOutputTokens * rate / 1_000_000 <= configured;
}

/** Structured toolless model call on the configured default model, for synthesis/extraction modules. */
async function defaultModelCall(request: ModelRequest): Promise<unknown> {
  const env = runtime() as Env;
  if (!env.OPENAI_API_KEY) throw new Error('model unavailable');
  if (!modelWithinBudget(env, env.OPENAI_MODEL_DEFAULT || 'gpt-6-sol', request.maxOutputTokens)) throw new Error('The configured model cost limit does not allow this step.');
  const response = await fetchOpenAI('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(request.timeoutMs),
    body: JSON.stringify({ model: env.OPENAI_MODEL_DEFAULT || 'gpt-6-sol', store: false, max_output_tokens: request.maxOutputTokens, instructions: request.instructions, input: JSON.stringify(request.input), text: { format: { type: 'json_schema', name: request.name, strict: true, schema: request.schema } } }) });
  if (!response.ok) throw new Error('model failed');
  const data = await response.json() as Data;
  return JSON.parse(((data.output || []) as Data[]).filter(item => item.type === 'message').flatMap(item => item.content || []).filter((part: Data) => part.type === 'output_text').map((part: Data) => part.text).join(''));
}

function scopedSources(sources: RecordItem[], selected: string[] | null) {
  return sources.filter(source => isSourceEligible(source) && (!selected || selected.includes(source.id)));
}

/** Real module adapters bound to one owner/conversation/turn. */
export function defaultWorkflowAdapters(owner: string, context: { conversationId: string; selectedSourceIds: string[] | null; turn?: TurnFence | null; sources?: RecordItem[]; fence?: number; headGuard?: { sql: string; bindings: (string | number)[] } }): WorkflowAdapters {
  let sourcesPromise: Promise<RecordItem[]> | null = context.sources ? Promise.resolve(context.sources) : null;
  const sources = async () => scopedSources(await (sourcesPromise ??= loadChatSources(owner)), context.selectedSourceIds);
  const actions = ownerActions();
  const getAction = async (id: string) => {
    try {
      return await actions.get(owner, id);
    } catch (error) {
      // An unavailable read cannot authorize a retry or mark a linked action missing.
      if (error instanceof ActionError && error.status === 404) return null;
      throw error;
    }
  };
  return {
    gmailSearch: async (query, _signal, options) => {
      const exact = options?.exact;
      // Capture the connection identity BEFORE the read and require it unchanged afterwards:
      // provenance is the identity the read actually used, never a later reconnection.
      const before = await googleConnection(owner);
      if (!before) return { status: 'unavailable', reason: 'Gmail is not connected.' };
      // The module is an explicit Gmail read; frame the slot so Gmail's own query planner runs.
      const scoped = await sources();
      const search = await searchGmailHistory(owner, /\b(?:gmail|inbox|e-?mails?)\b/i.test(query) ? query : `Search my Gmail for: ${query}`,
        exact ? scoped.filter(source => source.id === exact.sourceId) : scoped,
        { workflowEvidence: !options?.legacy, ...(exact ? { messageIds: exact.messageIds } : {}) });
      if (search.status !== 'searched') return { status: 'unavailable', reason: 'Gmail could not be searched with the current connection.' };
      await assertGmailHistoryConnection(owner, search);
      if ((await googleConnection(owner))?.ref.fingerprint !== before.ref.fingerprint) return { status: 'unavailable', reason: 'The Google connection changed during the read.' };
      const documents = search.documents.map(doc => ({ id: doc.id, sourceId: doc.sourceId, title: doc.title, url: doc.url, content: doc.content, provider: 'gmail' }));
      if (!search.anchor) return { status: 'ok', connection: before.ref, documents, sources: await sourceRefs(owner, documents.map(doc => doc.sourceId)) };
      const { sourceId, revision } = search.anchor;
      const source = await get(owner, 'source', sourceId);
      const ref: SourceRef = { id: sourceId, revision, expiresAt: source?.expiresAt ?? null };
      if (!source || !isSourceEligible(source) || !sourceRevisionMatches(source, ref)) return { status: 'unavailable', reason: 'Gmail access changed during the read.' };
      const ids = search.documents.map(doc => /^gmail:([A-Za-z0-9_-]{1,200})$/.exec(doc.id)?.[1] ?? '');
      const gmailRead = !options?.legacy && ids.length && ids.every(Boolean) ? { sourceId, messageIds: ids } : undefined;
      if (gmailRead && typeof source.gmailDocumentGrant === 'string' && search.documents.every(doc => doc.workflowEvidenceDigest)) {
        const gmailProof = { grant: source.gmailDocumentGrant, documents: search.documents.map(doc => ({ id: doc.id, digest: doc.workflowEvidenceDigest! })) };
        if (sourceRevisionMatches(source, { ...ref, gmailProof })) ref.gmailProof = gmailProof;
      }
      return { status: 'ok', connection: before.ref, documents, sources: [ref], gmailRead };
    },
    driveLookup: async name => {
      const before = await googleConnection(owner);
      if (!before) return { status: 'unavailable', reason: 'Google Drive is not connected.' };
      const result = await searchLiveDrive(owner, name, await sources());
      if (result.status !== 'resolved') return { status: 'unavailable', reason: result.status === 'ambiguous' ? 'More than one Drive file matched.' : 'No single Drive file matched.' };
      await assertLiveDriveConnection(owner, result);
      if ((await googleConnection(owner))?.ref.fingerprint !== before.ref.fingerprint) return { status: 'unavailable', reason: 'The Google connection changed during the read.' };
      return { status: 'ok', connection: before.ref, documents: result.documents.map(doc => ({ id: doc.id, sourceId: doc.sourceId, title: doc.title, url: doc.url, content: doc.content, provider: 'drive' })), sources: await sourceRefs(owner, result.documents.map(doc => doc.sourceId)) };
    },
    sourcesSearch: async query => {
      const scoped = await sources();
      const documents = await loadSourceDocuments(owner, scoped, query);
      const ranked = rankKnowledgeRecords(documents as Array<typeof documents[number] & { id: string }>, query, 6, context.selectedSourceIds !== null);
      return { status: 'ok', documents: ranked.map(doc => { const parent = scoped.find(source => source.id === doc.sourceId); return { id: doc.id, sourceId: doc.sourceId, title: String(doc.title || parent?.title || 'Saved source'), url: sourceCitationUrl({ ...doc, id: doc.sourceId }, runtime().SITE_ORIGIN) || '', content: String(doc.content || ''), provider: String(parent?.provider || 'saved') }; }), sources: await sourceRefs(owner, ranked.map(doc => doc.sourceId)) };
    },
    mcpTool: async (input, _context, signal) => {
      try { const evidence = await (await import('./mcp-pipeline')).runReviewedTool(owner, input, { signal }); return { status: 'ok', documents: [evidence] }; }
      catch (error) { return { status: 'unavailable', reason: error instanceof Error && error.message ? error.message.slice(0, 160) : 'The MCP tool was unavailable.' }; }
    },
    webResearch: async (query, signal) => {
      const research = await researchWeb(query, signal);
      return { status: 'ok', documents: research.citations.slice(0, 6).map((citation, index) => ({ id: `web-${index + 1}`, sourceId: null, title: citation.title, url: citation.url, content: citation.modelClaimContext ? `Model claim context (not a fetched source quote): ${citation.modelClaimContext}` : 'Limited summary (not a fetched source quote; no usable citation span was supplied).', provider: 'web' })) };
    },
    researchSubtask: async (query, child, signal) => {
      // Authority: the immutable original owner request bound at admission (never run.plan.objective). The
      // explicit "search the web for X" clause wins; otherwise the slot query must validate against that request.
      const requestText = typeof child.run.requestText === 'string' ? child.run.requestText : '';
      const publicQuery = explicitPublicQuery(requestText) ?? query;
      if (!requestText || publicQueryProblem(publicQuery, requestText)) return { status: 'unavailable', reason: 'The research query is not authorised by your original request.' };
      const probe = async (parentRunId: string) => {
        const parent = await getRun(owner, parentRunId);
        // The durable child watcher invokes this probe every 250ms. Read the current revision here,
        // rather than replaying the value stored on the run, so a live privacy change aborts a blocked fetch.
        const privacyRevision = await currentPrivacyRevision(owner);
        return parent && parent.conversationId === child.run.conversationId ? { fence: parent.lease.fence, status: parent.status, leaseUntil: parent.lease.until, privacyRevision } : null;
      };
      let created;
      try { created = await createResearchChild(owner, { parentRunId: child.run.id, parentFence: child.run.lease.fence, parentPrivacyRevision: child.run.privacyRevision, stepId: child.stepId, publicQuery, requestText }); }
      catch (error) { if (error instanceof ResearchChildError) return { status: 'unavailable', reason: error.message }; throw error; }
      const adapter = async (childQuery: string, abort?: AbortSignal) => {
        const research = await researchWeb(childQuery, abort ?? signal);
        const retrievedAt = Date.parse(research.retrievedAt) || Date.now();
        // Citation offsets bind a marker, not fetched source text. Synthesis receives only bounded
        // model claim context from that same output part; unbound citations keep an honest no-claim summary.
        return research.citations.map(citation => citation.modelClaimContext
          ? { title: citation.title, url: citation.url, content: `Model claim context (not a fetched source quote): ${citation.modelClaimContext}`, retrievedAt, binding: 'model_claim_context' as const }
          : { title: citation.title, url: citation.url, content: 'Limited summary (not a fetched source quote; no usable citation span was supplied).', retrievedAt, binding: 'limited_summary' as const });
      };
      const done = await runResearchChild(owner, created.id, adapter, probe, { signal });
      const joined = await joinResearchChild(owner, done.id, probe, { parentRunId: child.run.id, stepId: child.stepId, parentFence: child.run.lease.fence });
      if (joined.status !== 'ok') return { status: 'unavailable', reason: joined.reason };
      return { status: 'ok', documents: joined.evidence.map((item, index) => ({ id: `research-${index + 1}`, sourceId: null, title: item.title, url: item.url, content: item.snippet, provider: 'research' })) };
    },
    linksRead: async seeds => {
      // A web-research citation's own URL is a reader seed too; the unchanged allowlist below still decides what is fetched.
      const urls = [...new Set(seeds.flatMap(doc => [...(doc.provider === 'web' && typeof doc.url === 'string' && doc.url.startsWith('https://') ? [doc.url] : []), ...(doc.content.match(/https:\/\/[^\s<>()"']+/g) || [])].map(url => ({ url: url.replace(/[.,;]+$/, ''), sourceId: doc.sourceId || 'web', documentId: doc.id }))).map(seed => JSON.stringify(seed)))].slice(0, 4).map(value => JSON.parse(value));
      if (!urls.length) return { status: 'unavailable', reason: 'No trusted links were present in the evidence.' };
      const explored = await exploreSourceLinks(urls, { maxFetches: 6, allowedHosts: TRUSTED_LINK_HOSTS });
      return { status: 'ok', documents: explored.pages.filter(page => page.content.trim()).map((page, index) => ({ id: `link-${index + 1}`, sourceId: page.sourceId, title: new URL(page.url).hostname, url: page.url, content: page.content.slice(0, 6_000), provider: 'link' })) };
    },
    model: defaultModelCall,
    createAction: async (payload, idempotencyKey, run) => {
      // The existing action store atomically re-checks the run's fresh source revisions,
      // recalled messages, reviewed-memory/wiki revisions, the turn fence, and the live workflow fence.
      if (context.fence === undefined) throw new Error('A workflow action needs a live run lease.');
      // Original-identity guard: the draft (and its later approval) binds to the account the reads used.
      const lookupConnectionGuard = await connectionGuardFor(owner, run.lineage);
      return actions.create(owner, payload, { workflowRunId: run.id, conversationId: context.conversationId, idempotencyKey, turn: context.turn ?? null, ...(lookupConnectionGuard ? { lookupConnectionGuard } : {}), sourceRevisions: run.lineage.sourceRevisions, memoryRevisions: run.lineage.memoryRevisions ?? [], wikiRevisions: run.lineage.wikiRevisions ?? [], contextMessageRefs: run.lineage.contextMessageRefs, extraGuard: runLiveGuard(owner, run.id, context.fence, context.headGuard) });
    },
    getAction,
    findActionByKey: async (idempotencyKey, run) => getAction('action-' + await actionHash({ owner, conversationId: run.conversationId, key: idempotencyKey })),
    lineageCurrent: run => lineageCurrent(owner, run),
  };
}

async function sourceRefs(owner: string, ids: string[]) {
  const out: Array<{ id: string; revision: string | number; expiresAt: number | null }> = [];
  for (const id of new Set(ids.filter(Boolean))) { const source = await get(owner, 'source', id); if (source) out.push({ id, revision: (source.revision ?? source.syncedAt ?? source.updatedAt) as string | number, expiresAt: (source.expiresAt ?? null) as number | null }); }
  return out;
}

/**
 * Up to ten eligible same-conversation messages, independent of legacy retrieval
 * gating. Eligibility (selected-source lineage, attachments, removed memories) is
 * applied before taking the last ten, scanning at most 64 recent messages.
 */
export async function loadEligiblePlannerMessages(owner: string, conversationId: string, selectedSourceIds: string[] | null, sources: RecordItem[]) {
  const thread = await conversationStore(db()).messages(owner, conversationId, null, WORKFLOW_LIMITS.messageScan);
  const raw = (thread?.messages || []).filter(message => message.role === 'user' || message.role === 'assistant');
  const known = new Map(sources.map(source => [source.id, source]));
  for (const id of new Set(raw.flatMap(message => provenanceIds(message)))) if (!known.has(id)) { const source = await get(owner, 'source', id); if (source) known.set(id, source); }
  const scoped = scopeKnowledgeContext({ sources: [...known.values()], memories: [], wiki: [], history: raw, sourceIds: selectedSourceIds ?? undefined }).history;
  const historyProofs = await readMessageSourceProofs(db(), owner, scoped.filter(message => message.role === 'assistant').map(message => message.id));
  // Reviewed-memory eligibility uses the same exact-evidence checks as legacy history:
  // a referenced memory must be eligible and, if the turn recorded it, still at that revision.
  const memoryIds = [...new Set(scoped.flatMap(message => [...(message.memoryIds || []), ...(Array.isArray((message as Data).memoryRevisions) ? ((message as Data).memoryRevisions as Data[]).flatMap(ref => typeof ref?.id === 'string' ? [ref.id as string] : []) : [])]))];
  const memoryRows = (await Promise.all(memoryIds.map(id => get(owner, 'memory', id)))).filter((row): row is RecordItem => !!row);
  const eligibleMemories = new Map((await filterEligibleAutoMemories(owner, memoryRows)).map(row => [row.id, row]));
  const wikiIds = [...new Set(scoped.flatMap(message => message.wikiIds || []))];
  const wikiRows = new Map((await Promise.all(wikiIds.map(id => get(owner, 'wiki-page', id)))).filter((row): row is RecordItem => !!row).map(row => [row.id, row]));
  const eligible: typeof raw = [];
  for (const message of scoped) {
    if (historyProofs.get(message.id) === null) continue;
    if (selectedSourceIds && (message.attachments?.length || message.attachmentIds?.length || message.unscopedContext === true)) continue;
    const recorded = Array.isArray((message as Data).memoryRevisions) ? (message as Data).memoryRevisions as Data[] : [];
    if ((message.memoryIds || []).some(id => !eligibleMemories.has(id))) continue;
    if (recorded.some(ref => typeof ref?.id === 'string' && (!eligibleMemories.has(ref.id) || (ref.updatedAt !== undefined && eligibleMemories.get(ref.id)!.updatedAt !== ref.updatedAt)))) continue;
    // Wiki-derived text is admitted only with its original recorded revision still current;
    // unverifiable (no recorded revision) or stale dependent text is never transmitted.
    const wikiRecorded = Array.isArray((message as Data).wikiRevisions) ? (message as Data).wikiRevisions as Data[] : [];
    if ((message.wikiIds || []).some(id => { const ref = wikiRecorded.find(item => item?.id === id); return !wikiRows.has(id) || !ref || !wikiRevisionMatches(wikiRows.get(id)!, ref); })) continue;
    eligible.push(message);
  }
  const lastTen = eligible.slice(-WORKFLOW_LIMITS.eligibleMessages);
  const sourceIds = [...new Set(lastTen.flatMap(message => provenanceIds(message)))];
  const usedMemories = [...new Set(lastTen.flatMap(message => message.memoryIds || []))].map(id => eligibleMemories.get(id)!);
  const usedWiki = [...new Set(lastTen.flatMap(message => message.wikiIds || []))].map(id => wikiRows.get(id)!);
  return {
    memoryRevisions: usedMemories.map(row => ({ id: row.id, updatedAt: row.updatedAt })),
    wikiRevisions: usedWiki.map(row => ({ id: row.id, updatedAt: row.updatedAt, version: wikiVersion(row.version) })),
    historySourceProof: mergeInheritedSourceProofs(lastTen.map(message => historyProofs.get(message.id) ?? undefined)),
    sourceRoots: [
      ...usedMemories.map(row => ({kind:'memory',id:row.id,stamp:sourceRootStamp(row)})),
      ...usedWiki.map(row => ({kind:'wiki-page',id:row.id,stamp:sourceRootStamp(row)})),
    ],
    messages: lastTen.map(message => ({ role: message.role as 'user' | 'assistant', content: (typeof message.content === 'string' ? message.content : String((message.content as Data)?.summary ?? JSON.stringify(message.content))).slice(0, 1_500) })),
    contextMessageRefs: lastTen.map(message => ({ id: message.id, conversationId: message.conversationId })),
    sourceRevisions: sourceIds.flatMap(id => { const source = known.get(id); return source ? [{ id, revision: (source.revision ?? source.syncedAt ?? source.updatedAt) as string | number, expiresAt: (source.expiresAt ?? null) as number | null }] : []; }),
    headId: thread?.messages.at(-1)?.id ?? null,
  };
}

async function availableCapabilities(owner: string, sources: RecordItem[], selected: string[] | null, requested: ActionKind[], allowWeb: boolean) {
  const caps = new Set(['reasoning.synthesize', 'reasoning.extract']);
  const unavailable: Array<{ kind: ActionKind; reason?: string }> = [];
  const scoped = scopedSources(sources, selected);
  if (scoped.length) caps.add('sources.read');
  const prefs = await settings(owner);
  if (!selected && prefs.googleAccessToken && scoped.some(source => source.provider === 'gmail')) caps.add('gmail.read');
  if (!selected && prefs.googleAccessToken && scoped.some(source => source.provider === 'drive')) caps.add('drive.read');
  if (!selected && allowWeb) { caps.add('web.search'); caps.add('links.read'); caps.add('research.subtask'); }
  if (!selected && caps.has('gmail.read')) caps.add('links.read');
  if (!selected && (await (await import('./mcp-pipeline')).reviewedTools(owner)).length) caps.add('mcp.remote.read');
  if (requested.length) {
    const live = await actionCapabilities(owner);
    for (const kind of requested) {
      if (live[kind].available) caps.add(`action.${kind}`);
      else unavailable.push({ kind, reason: live[kind].reason });
    }
  }
  return { caps, unavailable };
}

const ACTION_CONNECTION_LABEL = { calendar: 'Google Calendar', task: 'Google Tasks', email: 'Gmail sending', notion: 'Notion' };

function workflowAccessMessage(unavailable: Array<{ kind: ActionKind; reason?: string }>) {
  const [first] = unavailable;
  if (unavailable.length === 1 && first.reason?.startsWith('Enable Google')) {
    return `Turn on ${ACTION_CONNECTION_LABEL[first.kind]} access in Drafts, then send this again`;
  }
  const names = unavailable.map(item => ACTION_CONNECTION_LABEL[item.kind]).join(' and ');
  return `I couldn’t verify access to ${names}. Check the connection in Oron, then send this again`;
}

const PRODUCT_STATUS: Record<string, string> = { pending: 'Not started', running: 'In progress', succeeded: 'Done', failed: 'Could not complete', blocked: 'Skipped because an earlier step did not complete', awaiting_approval: 'Waiting for your approval', paused_unknown: 'Result unknown, checking, not resending', needs_input: 'Needs one detail', skipped: 'Skipped' };

/** Short plan with progress, honest limitations and only verified completion claims. */
export function presentRun(run: WorkflowRun): { reply: AssistantReply; completion: { status: 'evidence_ready' | 'approval_required' | 'needs_input' | 'incomplete'; checks: Array<{ id: string; status: 'satisfied' | 'missing'; detail: string }>; limitations: string[] } } {
  const synthesis = run.plan.steps.map(step => run.steps[step.id]).find(state => state?.status === 'succeeded' && typeof state.output?.summary === 'string');
  // An abstained synthesis is a limitation, never presented as a checked success.
  const abstained = synthesis?.output?.abstained === true;
  const receipts = run.plan.steps.flatMap(step => run.steps[step.id]?.status === 'succeeded' && typeof run.steps[step.id]?.output?.receiptUrl === 'string' ? [{ title: `Verified: ${WORKFLOW_MODULES[step.module]!.label.replace(/^Prepare /, '')}`, url: String(run.steps[step.id]!.output!.receiptUrl) }] : []);
  const question = run.plan.steps.map(step => run.steps[step.id]).find(state => state?.status === 'needs_input')?.detail ?? null;
  const lead = run.status === 'succeeded' ? (abstained ? 'I checked every step, but the evidence did not answer this.' : 'Done. Every step was checked.') : run.status === 'awaiting_approval' ? 'First draft’s ready for your review' : run.status === 'paused_unknown' ? 'One action has an unknown provider result. I will check it and will not send it again.' : run.status === 'needs_input' ? 'I need one detail before continuing.' : run.status === 'stale' ? 'Your sources or private context changed, so I stopped this plan.' : run.status === 'cancelled' ? 'This plan was cancelled.' : run.status === 'running' || run.status === 'planned' ? 'This plan is still running; I will keep the progress here.' : 'I could only complete part of this request.';
  const summary = synthesis ? `${lead}\n${String(synthesis.output!.summary)}` : lead;
  const items = run.plan.steps.map(step => `${WORKFLOW_MODULES[step.module]!.label}: ${PRODUCT_STATUS[run.steps[step.id]?.status ?? 'pending']}`.slice(0, 180));
  const citations = (Array.isArray(synthesis?.output?.citations) ? synthesis!.output!.citations as Array<{ title: string; url: string }> : []).filter(item => item.url);
  const limitations = [...new Set([...run.limitations, ...run.plan.steps.flatMap(step => run.steps[step.id]?.status === 'failed' || run.steps[step.id]?.status === 'blocked' ? [String(run.steps[step.id]!.detail || '')] : [])].filter(Boolean))].slice(0, 4);
  const reply: AssistantReply = { summary: summary.slice(0, 1_200), sections: [{ title: 'Plan', items: items.slice(0, 6) }, ...(limitations.length ? [{ title: 'Limitations', items: limitations.map(item => item.slice(0, 180)) }] : [])], sources: [...citations, ...receipts].slice(0, 8), followUp: question };
  const status = run.status === 'succeeded' ? (abstained ? 'incomplete' : 'evidence_ready') : run.status === 'awaiting_approval' ? 'approval_required' : run.status === 'needs_input' ? 'needs_input' : 'incomplete';
  const checks = run.plan.steps.map(step => ({ id: `workflow_step:${step.id}`, status: run.steps[step.id]?.status === 'succeeded' && run.steps[step.id]?.verified ? 'satisfied' as const : 'missing' as const, detail: `${WORKFLOW_MODULES[step.module]!.label}: ${PRODUCT_STATUS[run.steps[step.id]?.status ?? 'pending']}.` }));
  return { reply, completion: { status, checks, limitations } };
}

/** Advance a run under its own lease; record learning once on a terminal real result. */
export async function advanceWorkflowRun(owner: string, runId: string, options: { turn?: TurnFence | null; adapters?: WorkflowAdapters; budgetMs?: number; headGuard?: { sql: string; bindings: (string | number)[] } } = {}): Promise<WorkflowRun | null> {
  // An optional caller head guard is enforced atomically on the claim, every progress save and any draft insert.
  const claimed = await claimRun(owner, runId, Date.now(), options.headGuard);
  if (!claimed) { await finalizeTerminalLearning(owner, runId); return getRun(owner, runId); }
  let { run } = claimed;
  const fence = claimed.fence;
  const adapters = options.adapters ?? defaultWorkflowAdapters(owner, { conversationId: run.conversationId, selectedSourceIds: run.lineage.selectedSourceIds, turn: options.turn, fence, headGuard: options.headGuard });
  try {
    run = await executeRun(run, adapters, { save: value => saveRun(owner, value, fence, false, options.headGuard) }, { budgetMs: options.budgetMs });
    run = await saveRun(owner, run, fence, true, options.headGuard);
    // Learning is finalized durably and idempotently after the terminal save; a crash or a
    // transient bookkeeping error leaves it unfinalized for the next tick, never marked done.
    if (TERMINAL_RUN_STATUSES.includes(run.status)) await finalizeTerminalLearning(owner, run.id);
    if (run.status === 'succeeded' && run.actionIds.length) {
      const {settleCommitmentOutcomes}=await import('./commitment-outcome');
      // The scheduled pass also covers a crash between the terminal save and this write.
      await settleCommitmentOutcomes(owner, Date.now(), run.id).catch(error => {
        if (isOverloadError(error)) throw error;
      });
    }
    return await getRun(owner, run.id) ?? run;
  } catch (error) {
    if (error instanceof WorkflowLeaseLost) return getRun(owner, runId);
    throw error;
  }
}

/**
 * Idempotent terminal-learning finalization. Only successful/partial/failed real runs whose
 * privacy revision and conversation still hold are recorded; cancelled/stale runs never are.
 */
export async function finalizeTerminalLearning(owner: string, runId: string) {
  const run = await getRun(owner, runId);
  if (!run || !['succeeded', 'partial', 'failed'].includes(run.status) || run.learningRecorded || !run.realWorld) return false;
  if (await currentPrivacyRevision(owner) !== run.privacyRevision) return false;
  try { await recordRunOutcome(owner, run); } catch { return false; }
  return markLearningRecorded(owner, run);
}

/** Approval/status routes resume only read/draft advancement of the linked run; they never approve. */
export async function resumeRunsForAction(owner: string, actionId: string) {
  const runs = await runsLinkedToAction(owner, actionId);
  return Promise.all(runs.map(run => advanceWorkflowRun(owner, run.id).catch(() => null)));
}

/** Bounded background advancement (service tick): at most 15 seconds per owner. */
export async function tickWorkflows(owner: string) {
  const started = Date.now(); let advanced = 0;
  for (const run of await unfinalizedTerminalRuns(owner)) { if (Date.now() - started < WORKFLOW_LIMITS.tickMs) await finalizeTerminalLearning(owner, run.id); }
  for (const run of await resumableRuns(owner)) {
    const remaining = WORKFLOW_LIMITS.tickMs - (Date.now() - started);
    if (remaining <= 0) break;
    try { await advanceWorkflowRun(owner, run.id, { budgetMs: remaining }); advanced++; } catch { /* Next tick retries. */ }
  }
  return { advanced };
}

export type WorkflowTurnContext = {
  owner: string; message: string; conversation: { id: string }; sourceIds?: string[]; web: boolean; attachments: unknown[];
  options: { turn?: TurnFence; ownerTelegramText?: boolean; telegramCommitmentPair?: WorkflowRun['telegramOutcomePair']; generatedPrompt?: boolean; deferMemoryJob?: boolean; allowAutoWeb?: boolean; waitUntil?: (work: Promise<unknown>) => void; workflowRequestId?: string; workflowPlanner?: Planner | null };
  controlIntent: boolean; continuation: boolean; linkedResearch: boolean; stages: string[];
  reviewedOrder?: readonly ActionKind[];
  pausedEvent?: { v: 1; eventTurnId: string | null };
};

/** The real chat integration. Returns null to keep the legacy path for ineligible requests. */
export async function maybeRunWorkflowTurn(ctx: WorkflowTurnContext) {
  const env = runtime() as Env;
  if (env.ORON_WORKFLOWS_ENABLED === 'false') return null;
  const eligible = ctx.reviewedOrder !== undefined ? workflowTurnAllowed : workflowEligible;
  if (!eligible(ctx.message, { hasAttachments: ctx.attachments.length > 0, continuation: ctx.continuation, controlIntent: ctx.controlIntent, generatedPrompt: ctx.options.generatedPrompt === true, linkedResearch: ctx.linkedResearch })) return null;
  const { owner, message, conversation } = ctx;
  const selected = ctx.sourceIds ?? null;
  const started = Date.now();
  const allSources = await loadChatSources(owner);
  const planner = ctx.options.workflowPlanner === undefined ? openAiPlanner({ apiKey: env.OPENAI_API_KEY, model: interpretationModel(), maxCostUsd: maxCost(env), outputUsdPerMillion: rates(env) }) : ctx.options.workflowPlanner;
  const context = await loadEligiblePlannerMessages(owner, conversation.id, selected, allSources);
  // Reserve a stable request identity before planning: turn identity, a validated
  // caller ID, or a fingerprint bound to the pre-planning committed conversation head.
  const privacyRevision = await currentPrivacyRevision(owner);
  // A supplied request ID is validated, never silently replaced by another identity.
  if (ctx.options.workflowRequestId !== undefined && !/^[A-Za-z0-9_-]{8,128}$/.test(ctx.options.workflowRequestId)) throw new HttpError(400, 'Invalid workflow request ID.');
  const canonicalHash = await sha256Hex(JSON.stringify({ conversationId: conversation.id, message, sourceIds: selected ? [...selected].sort() : null, attachments: [] }));
  const identity = ctx.options.turn ? { identity: 'turn' as const, key: ctx.options.turn.id } : ctx.options.workflowRequestId ? { identity: 'client' as const, key: ctx.options.workflowRequestId }
    : { identity: 'fingerprint' as const, key: await sha256Hex(JSON.stringify({ canonicalHash, privacyRevision, head: context.headId })) };
  let request, replay;
  try { ({ request, replay } = await reserveWorkflowRequest(owner, { conversationId: conversation.id, ...identity, canonicalHash, head: context.headId })); }
  catch (error) { if (error instanceof WorkflowRequestConflict) throw new HttpError(409, error.message); throw error; }
  // A client-ID retry after its own committed answer is an immutable replay: no re-planning or re-append.
  if (replay) return replayOwnResponse(owner, conversation.id, request, replay, started);
  // Transport turns have their own fenced append. All other requests commit against their original head.
  const headBound = request.identity !== 'turn';
  let run = request.runId ? await getRun(owner, request.runId) : null;
  let note: { kind: 'needs_input' | 'unsupported' | 'failed' | 'blocked_access'; text: string } | null = null;
  // Only the live planning claimant may plan and bind a run; attempts persist before each call.
  let planning = run ? null : await claimPlanning(owner, request.id, 0);
  if (!run && !planning) {
    // Wait while another claimant's planning lease is live (regardless of attempts). Once it is
    // released/expired with no run: replay its committed answer, else reclaim the remaining
    // persisted budget (a dead claimant never strands the request); only an exhausted budget is terminal.
    const cap = Date.now() + WORKFLOW_LIMITS.plannerTimeoutMs * WORKFLOW_LIMITS.maxPlanningCalls + 6_000;
    while (!run && !planning && !note) {
      const fresh = await getRequest(owner, request.id);
      if (fresh?.runId) { run = await getRun(owner, fresh.runId); if (!run) note = { kind: 'failed', text: 'This request’s plan is no longer available.' }; continue; }
      if ((Number(fresh?.planning?.leaseUntil) || 0) <= Date.now()) {
        const own = await ownWorkflowResponse(owner, conversation.id, request.id);
        if (own) return replayOwnResponse(owner, conversation.id, request, own, started);
        planning = await claimPlanning(owner, request.id, 0);
        if (planning) break;
        if ((Number((await getRequest(owner, request.id))?.planning?.attempts) || 0) >= WORKFLOW_LIMITS.maxPlanningCalls) { note = { kind: 'failed', text: 'This request reached its planning limit.' }; break; }
      }
      // Never answer terminally while another claimant may still finish: the caller can retry.
      if (Date.now() >= cap) throw new HttpError(409, 'This request is still being planned. Try again shortly.');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  let inheritedSourceProof:InheritedSourceProof|undefined;
  if (!run && planning) {
    if (ctx.options.turn || context.historySourceProof) {
      try { inheritedSourceProof = mergeInheritedSourceProofs([context.historySourceProof, await captureInheritedSources(db(), owner, context.sourceRoots)]); }
      catch (error) {
        await releasePlanning(owner, request.id, planning.fence);
        throw error;
      }
    }
    const requestedActions = ctx.reviewedOrder !== undefined ? [...new Set(ctx.reviewedOrder)] : requestedActionKinds(message);
    const { caps: capabilities, unavailable } = await availableCapabilities(owner, allSources, selected, requestedActions, ctx.options.allowAutoWeb !== false);
    if (ctx.reviewedOrder && unavailable.length) note = { kind: 'blocked_access', text: workflowAccessMessage(unavailable) };
    if (ctx.reviewedOrder && capabilities.has('action.calendar')) capabilities.add('reasoning.request_event');
    if (!allowLinkedPageStep(message)) capabilities.delete('links.read');
    const notionTargets = scopedSources(allSources, selected).filter(source => source.provider === 'notion' && typeof source.pageId === 'string').map(source => ({ title: String(source.title || ''), pageId: String(source.pageId) }));
    const validation: ValidationContext = { message, selectedSourceIds: selected, availableCapabilities: capabilities, notionTargets, requestedActions, reviewedOrder: ctx.reviewedOrder };
    const family = detectFamily(message, requestedActions);
    // Learned routing uses the request's admission-time identity, never a later re-enable.
    const learningEnabled = !ctx.reviewedOrder?.length && sameLearningIdentity(request.learning, await currentLearningIdentity(owner));
    const candidates: RouteCandidate[] = learningEnabled ? await Promise.all((await listTemplates(owner)).map(async ({ version, lifecycle }) => ({ version, lifecycle, evaluationValid: lifecycle.state === 'verified' && await evaluationValid(owner, version, lifecycle), evidenceIntact: lifecycle.state === 'verified' && await successEvidenceIntact(owner, lifecycle) }))) : [];
    const { decision } = routeWorkflow({ message, family, requestedActions, availableCapabilities: capabilities, selectedSourceIds: selected, notionTargets, learningEnabled, candidates });
    let plan: WorkflowPlan | null = null, planningCalls = 0, replans = 0;
    if (decision.kind === 'direct') {
      // The route binds the exact artifact and lifecycle revision; a concurrent disable/change refuses it.
      const fresh = await templateLifecycle(owner, decision.template.id);
      const validated = fresh && fresh.revision === decision.lifecycle.revision && fresh.state === 'verified' ? validateWorkflowPlan(instantiateTemplate(decision.template, fresh, decision.slots, message, selected), validation) : null;
      if (validated?.ok) plan = validated.plan;
    }
    if (!plan && !note) {
      if (!planner) { await releasePlanning(owner, request.id, planning.fence); return null; }
      const candidate = decision.kind === 'novel' ? null : decision.template;
      const outcome = await planWithModel(planner, { message, family, recentMessages: context.messages, capabilities: [...capabilities], notionTargets, reviewedOrder: ctx.reviewedOrder, mcpTools: capabilities.has('mcp.remote.read') ? (await (await import('./mcp-pipeline')).reviewedTools(owner)).map(t => ({ connection: t.connection, tool: t.tool, description: t.description })) : [], candidate: candidate ? { family: candidate.family, slots: candidate.slots, steps: candidate.steps } : null }, validation, { beforeCall: () => reservePlanningCall(owner, request.id, planning.fence) });
      planningCalls = outcome.planningCalls;
      if (outcome.kind === 'plan') {
        plan = outcome.plan; replans = outcome.replans;
        if (candidate && decision.kind !== 'novel') plan.template = { versionId: candidate.id, artifactHash: candidate.artifactHash, lifecycleRevision: decision.lifecycle.revision, state: 'candidate' };
      } else note = outcome.kind === 'needs_input' ? { kind: 'needs_input', text: outcome.question } : outcome.kind === 'unsupported' ? { kind: 'unsupported', text: outcome.capabilities.length ? `This needs capabilities that are not connected or not supported here: ${outcome.capabilities.join(', ')}.` : 'This request needs a capability Oron cannot use here.' } : { kind: 'failed', text: outcome.reason };
    }
    if (plan) {
      const telegramOutcomePair = ctx.options.turn && ctx.options.ownerTelegramText ? ctx.options.telegramCommitmentPair : undefined;
      const zone = plan.steps.some(step => step.module === 'request.calendar_event') ? (await settings(owner)).timeZone : undefined;
      const requestTimeZone = zone === undefined ? undefined : validTimeZone(zone) ? zone : 'Europe/London';
      // A head-bound request is admitted only at its original conversation head (atomically at insert).
      try { run = await createRun(owner, { requestId: request.id, conversationId: conversation.id, plan, planHash: await planHash(plan), requestText: message, requestTimeZone, telegramOutcomePair, lineage: { sourceRevisions: context.sourceRevisions, contextMessageRefs: context.contextMessageRefs, selectedSourceIds: selected, memoryRevisions: context.memoryRevisions, wikiRevisions: context.wikiRevisions, inheritedSourceProof }, privacyRevision, planningCalls, replans, realWorld: true, planningFence: planning.fence, learning: request.learning, ...(headBound ? { head: { id: request.originalHead } } : {}) }); }
      catch (error) { if (headBound && await conversationHead(owner, conversation.id) !== request.originalHead) throw new HttpError(409, HEAD_CHANGED); throw error; }
    }
    // A no-plan outcome keeps the planning lease until its answer commits, so a concurrent same-ID
    // caller replays that answer instead of reclaiming and planning again.
  }
  if (run && !TERMINAL_RUN_STATUSES.includes(run.status)) run = await advanceWorkflowRun(owner, run.id, { turn: ctx.options.turn, budgetMs: WORKFLOW_LIMITS.tickMs }) ?? run;
  // Before appending, a head-bound request must still be at its original head; if its own answer
  // already committed (a concurrent same-ID call), replay that answer instead of appending twice.
  if (headBound && await conversationHead(owner, conversation.id) !== request.originalHead) {
    const own = await ownWorkflowResponse(owner, conversation.id, request.id);
    if (own) return replayOwnResponse(owner, conversation.id, request, own, started);
    // Its persisted head binding already blocked any progress/draft after the change; retire the run.
    if (run && !TERMINAL_RUN_STATUSES.includes(run.status)) await markStale(owner, run.id, 'The conversation changed before this request was answered.');
    throw new HttpError(409, HEAD_CHANGED);
  }

  const presented = run ? presentRun(run) : null;
  const failure = note?.kind === 'blocked_access' ? note.text
    : ctx.reviewedOrder ? 'I couldn’t get the whole plan ready. Try again in a bit'
    : `I could not plan this request safely. Nothing has been changed. ${note?.text ?? ''}`.trim().slice(0, 1_200);
  const reply: AssistantReply = presented?.reply ?? { summary: note?.kind === 'needs_input' ? 'I need one detail before I can plan this. Nothing has been changed.' : failure, sections: [], sources: [], followUp: note?.kind === 'needs_input' ? note.text : null };
  const completion = presented?.completion ?? { status: note?.kind === 'needs_input' ? 'needs_input' as const : 'incomplete' as const, checks: [{ id: 'workflow_plan', status: 'missing' as const, detail: note?.text ?? 'No validated plan.' }], limitations: note ? [note.text] : [] };
  const actionIds = run?.actionIds ?? [];
  const route = workflowRoute(env, run);
  const chats = conversationStore(db());
  // The answer carries the run's full lineage: freshly read sources, recalled messages, reviewed
  // memories (with current exact-evidence snapshots for the atomic append guard) and wiki pages.
  const lineage = run?.lineage ?? { sourceRevisions: context.sourceRevisions, contextMessageRefs: context.contextMessageRefs, selectedSourceIds: selected, memoryRevisions: context.memoryRevisions, wikiRevisions: context.wikiRevisions, inheritedSourceProof };
  const sourceRevisions = lineage.sourceRevisions;
  const memoryRevisions = lineage.memoryRevisions ?? [], wikiRevisions = lineage.wikiRevisions ?? [];
  const memoryRows = (await Promise.all(memoryRevisions.map(ref => get(owner, 'memory', ref.id)))).filter((row): row is RecordItem => !!row);
  if (memoryRows.length !== memoryRevisions.length) throw new HttpError(409, 'A memory used by this plan changed or was forgotten. Ask again using the current context.');
  const autoMemoryGuards = await autoMemorySnapshots(owner, memoryRows);
  const googleGuard = await connectionGuardFor(owner, lineage);
  // The answer's own capture of its exact lineage, written under the turn fence before the
  // pair commits, so its correction anchor binds the same context the answer used.
  const capture = await putUnderTurn(owner, 'task-capture', { conversationId: conversation.id, sourceIds: sourceRevisions.map(ref => ref.id), sourceRevisions, memoryIds: memoryRevisions.map(ref => ref.id), wikiIds: wikiRevisions.map(ref => ref.id), attachmentIds: [], contextMessageRefs: lineage.contextMessageRefs, unscopedContext: false, expiresAt: Date.now() + 15 * 60 * 1000, selectedSourceIds: selected }, ctx.options.turn);
  const saved = await chats.append(owner, conversation.id, message, reply, { actionIds, model: route.model, web: route.web, sourceIds: sourceRevisions.map(ref => ref.id), sourceRevisions, memoryIds: memoryRevisions.map(ref => ref.id), memoryRevisions, autoMemoryGuards, wikiIds: wikiRevisions.map(ref => ref.id), wikiRevisions, inheritedSourceProof: lineage.inheritedSourceProof, attachmentIds: [], unscopedContext: false, contextMessageRefs: lineage.contextMessageRefs, taskCaptureId: capture.id, completion, ...(ctx.pausedEvent ? { pausedEvent: ctx.pausedEvent } : {}), workflowRunId: run?.id, workflowRequestId: request.id, generatedPrompt: ctx.options.generatedPrompt === true, deferMemoryJob: ctx.options.deferMemoryJob === true }, [], googleGuard, ctx.options.turn,
    // A head-bound request commits exactly one pair, atomically at its original pre-pair head.
    headBound ? { requestId: request.id, expectedHead: request.originalHead } : undefined);
  if (!run && planning) await releasePlanning(owner, request.id, planning.fence);
  if (!saved && headBound) {
    // A concurrent same-ID caller won the commit: return its immutable saved answer and IDs.
    const own = await ownWorkflowResponse(owner, conversation.id, request.id);
    if (own) return replayOwnResponse(owner, conversation.id, request, own, started);
    if (await conversationHead(owner, conversation.id) !== request.originalHead) {
      if (run && !TERMINAL_RUN_STATUSES.includes(run.status)) await markStale(owner, run.id, 'The conversation changed before this request was answered.');
      throw new HttpError(409, HEAD_CHANGED);
    }
  }
  if (!saved) throw new HttpError(409, 'The conversation or its source context changed while Oron was working. Ask again using the current context.');
  // Same idempotent, fenced observation protocol as direct answers (a null capture could never be recorded).
  const ledger = learningStore(db());
  const outcome = Promise.resolve().then(() => ledger.recordAnswerOutcome(owner, { objective: message.slice(0, 500), conversationId: conversation.id, sourceIds: sourceRevisions.map(ref => ref.id), memoryIds: memoryRevisions.map(ref => ref.id), wikiIds: wikiRevisions.map(ref => ref.id), taskCaptureId: capture.id, model: route.model, route, selectedSourceIds: selected, sourceRevisions, result: 'answered', completion, exploration: null, observableResult: { messageId: saved.id, citationCount: reply.sources.length, stages: [...ctx.stages, 'workflow'], workflowRunId: run?.id ?? null, workflowStatus: run?.status ?? note?.kind ?? null }, stages: [...ctx.stages, 'workflow'], usage: null, inputChars: message.length, attachmentBytes: 0, attachmentIds: [], droppedContext: {}, latencyMs: Date.now() - started, phaseTimings: {}, costUsd: null, lesson: null }, { messageId: saved.id, userMessageId: saved.userId, conversationId: conversation.id })).catch(() => undefined);
  const behavior = outcome.then(result => result?.status === 'recorded' && saved.userId ? observeAndProposeBehavior(owner, { messageId: saved.userId, outcomeId: result.outcome.id }).catch(() => undefined) : undefined);
  const post = Promise.all([outcome, behavior]);
  if (ctx.options.waitUntil) { try { ctx.options.waitUntil(post); } catch { await post; } } else await post;
  return { reply, ...saved, actionIds, model: route.model, route, completion, workflow: workflowStatus(request.id, run, note?.kind ?? 'failed'), performance: { totalMs: Date.now() - started, retrievalSkipped: true, inputChars: message.length, documentCount: 0, documentChars: 0 } };
}

const HEAD_CHANGED = 'This conversation changed since this request started. Send it as a new request.';
function workflowRoute(env: Env, run: WorkflowRun | null) {
  return { tier: 'standard' as const, model: run?.budget.planningCalls ? interpretationModel() : 'workflow-template', web: !!run?.plan.capabilities.includes('web.search'), reason: run?.plan.template?.state === 'verified' && !run.budget.planningCalls ? 'verified_workflow_reuse' : 'adaptive_workflow_plan', maxOutputTokens: WORKFLOW_LIMITS.plannerMaxOutputTokens, maxToolCalls: 0, timeoutMs: WORKFLOW_LIMITS.plannerTimeoutMs, estimatedMaxCostUsd: null };
}
function workflowStatus(requestId: string, run: WorkflowRun | null, fallback: string) {
  return run ? { requestId, runId: run.id, status: run.status, steps: run.plan.steps.map(step => ({ label: WORKFLOW_MODULES[step.module]!.label, status: run.steps[step.id]!.status })), reused: run.plan.template ? run.plan.template.state : null } : { requestId, runId: null, status: fallback, steps: [], reused: null };
}

/** Replay recovery for correction feedback, shared with transport turn replays. */
export { reconcileReplayFeedback };
/**
 * Immutable replay of a request's own committed answer: the stored reply is returned as-is
 * (never re-planned, reinterpreted or appended again). A linked nonterminal run may still
 * advance under its own lease and original lineage, so the status reflects approvals/resumption.
 */
async function replayOwnResponse(owner: string, conversationId: string, request: WorkflowRequest, stored: Data, started: number) {
  // The reservation may have been bound to its run after this caller read it.
  const runId = (await getRequest(owner, request.id))?.runId ?? request.runId;
  let run = runId ? await getRun(owner, runId) : null;
  // Linked resumption only while the stored answer is still exactly the conversation head; after an
  // unrelated newer turn the saved reply/status is returned without advancing, reading or drafting.
  if (run && !TERMINAL_RUN_STATUSES.includes(run.status) && await conversationHead(owner, conversationId) === String(stored.id)) run = await advanceWorkflowRun(owner, run.id, { budgetMs: WORKFLOW_LIMITS.tickMs, headGuard: conversationHeadGuard(owner, conversationId, String(stored.id)) }) ?? run;
  const user = await db().prepare(`SELECT id FROM records WHERE owner=? AND kind='message' AND ${messageConversation()}=? AND json_extract(data,'$.role')='user' AND created_at<? ORDER BY created_at DESC,id DESC LIMIT 1`).bind(owner, conversationId, stored.createdAt).first<{ id: string }>();
  const conversation = await conversationStore(db()).get(owner, conversationId);
  if (!conversation || !user) throw new HttpError(409, 'This request’s saved answer is no longer available. Send it as a new request.');
  // A crash between the committed pair and its recording would otherwise leave this saved
  // answer without correction feedback forever. Reconcile it exactly once (stable outcome
  // ID, all fences rechecked, no model/provider call); the replayed reply is unchanged.
  await reconcileReplayFeedback(owner, { messageId: String(stored.id), userMessageId: user.id, conversationId });
  const route = { ...workflowRoute(runtime() as Env, run), model: typeof stored.model === 'string' ? stored.model : workflowRoute(runtime() as Env, run).model };
  return { reply: stored.content as AssistantReply, id: String(stored.id), userId: user.id, conversation, createdAt: Number(stored.createdAt), actionIds: Array.isArray(stored.actionIds) ? stored.actionIds as string[] : [], model: route.model, route, completion: stored.completion as ReturnType<typeof presentRun>['completion'], replayed: true, workflow: workflowStatus(request.id, run, 'failed'), performance: { totalMs: Date.now() - started, retrievalSkipped: true, inputChars: 0, documentCount: 0, documentChars: 0 } };
}

export { type EvidenceDoc };
async function reservePlanningCall(owner: string, requestId: string, fence: number) {
  const result = await db().prepare(`UPDATE records SET data=json_set(data,'$.planning.attempts',COALESCE(json_extract(data,'$.planning.attempts'),0)+1),updated_at=? WHERE owner=? AND kind='workflow-request' AND id=? AND json_extract(data,'$.runId') IS NULL
    AND json_extract(data,'$.planning.fence')=? AND json_extract(data,'$.planning.leaseUntil')>? AND COALESCE(json_extract(data,'$.planning.attempts'),0)<?`).bind(Date.now(), owner, requestId, fence, Date.now(), WORKFLOW_LIMITS.maxPlanningCalls).run();
  return result.meta.changes > 0;
}
export async function cancelWorkflowRun(owner: string, runId: string) {
  const cancelled = await cancelRun(owner, runId);
  // The parent fence advanced: every live research child is cancelled and any in-flight completion loses its write.
  await cancelChildrenOf(owner, runId, 'The parent workflow run was cancelled.');
  return cancelled;
}
export async function listWorkflowSummaries(owner: string) {
  return (await listTemplates(owner)).map(({ version, lifecycle }) => ({ id: version.id, name: version.label, family: version.family, state: lifecycle.state, successes: new Set(lifecycle.successRequestIds).size, lastResult: lifecycle.lastResult, updatedAt: lifecycle.updatedAt }));
}
export async function publicRun(owner: string, runId: string) {
  const run = await getRunForProjection(owner, runId);
  if (!run) return null;
  const presented = presentRun(run);
  return { id: run.id, status: run.status, conversationId: run.conversationId, actionIds: run.actionIds, steps: run.plan.steps.map(step => ({ label: WORKFLOW_MODULES[step.module]!.label, status: run.steps[step.id]!.status, detail: run.steps[step.id]!.detail ?? null })), reply: presented.reply, updatedAt: run.updatedAt };
}
