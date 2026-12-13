import {sourceRevisionSql} from './source-revision-proof';
import { actionHash } from './actions-store';
import type { ActionProviderReceipt } from './action-types';
import { HttpError } from './auth';
import { autoMemorySnapshots } from './auto-memory';
import { confirmedCommitments, type CommitmentReplyPair, type CompletionPlan, type SavedCompletionPlan, type SavedCompletionBinding } from './commitment-outcome-store';
import { bindDirectCompletion, linkedActionRecovery, readDirectCompletion } from './commitment-action-outcome';
import { directActionContract, directActionTargets, isDirectActionTarget, type DirectActionTarget } from './commitment-action-contract';
import { redactCredentials } from './credential-guard';
import { evidenceAnchorScopeSql } from './evidence-anchor-sql';
import type { AssistantReply } from './format';
import { forgottenContextGuard } from './private-context-guard';
import { sourceContextGuard } from './source-context-guard';
import { db, get, type Data, type RecordItem } from './store';
import { contextMessagesGuard, currentPrivacyRevisionSql, type ContextMessageRef } from './turn-guard';
import { stripQuotedData, WORKFLOW_MODULES, type ActionKind, type WorkflowRun } from './workflow-contracts';
import { connectionGuardFor, lineageCurrent } from './workflow-lineage';
import { currentPlanSelection, readWorkflowActionSteps, selectedReviewedRuns, type PreviousPlan } from './workflow-progress';
import { verifiedSuccess } from './workflow-runner';
import { committedReviewedRuns, getRun } from './workflow-store';

const providers = { calendar: 'calendar', email: 'gmail', task: 'tasks', notion: 'notion' } satisfies Record<ActionKind, ActionProviderReceipt['provider']>;
const reply = (summary: string, sources: AssistantReply['sources'] = []): AssistantReply => ({ summary, sources, sections: [], followUp: null });
const active = (item: RecordItem) => item.status === 'active' || item.status === 'snoozed';

function literalTitles(message: string, role: string) {
  const quoted = new RegExp(String.raw`\b${role}\s+(?:(?:called|named|titled)\s+)?(?:“([^”\n]+)”|"([^"\n]+)"|‘([^’\n]+)’|'([^'\n]+)')`, 'gi');
  return [...message.matchAll(quoted)].flatMap(match => match.slice(1).filter(Boolean));
}

/** Give the selector only the name the owner already supplied, after a same-chat existence check. */
export async function confirmedCommitmentName(owner: string, conversationId: string, message: string) {
  if (!/\bcommitment\b/i.test(message)) return null;
  const [title, second] = literalTitles(message, 'commitment');
  if (!title?.trim() || second || title.length > 240 || redactCredentials(title) !== title) return null;
  return (await confirmedCommitments(owner, conversationId, title.trim())).length === 1 ? title.trim() : null;
}

function namedTitle(message: string, role: 'plan' | 'commitment', value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 240 || redactCredentials(value) !== value) return null;
  const title = value.trim();
  const literal = literalTitles(message, role);
  if (literal.length) return literal.length === 1 && literal[0].trim().normalize('NFC').toLowerCase() === title.normalize('NFC').toLowerCase() ? literal[0].trim() : null;
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const next = role === 'commitment' ? String.raw`(?:as\s+)?(?:done|complete|finished|closed|doing|going)\b`
    : String.raw`(?:(?:is|gets|was|has been)\s+)?verified\b`;
  return new RegExp(String.raw`\b${role}\s+(?:(?:to|called|named|titled)\s+)?(${escaped})(?=\s*(?:[.,!?;]|$)|\s+${next})`, 'iu')
    .exec(stripQuotedData(message))?.[1] ?? null;
}

// Match the complete subject so an additional condition cannot disappear behind a valid title.
function singleNamedPlan(condition: string, title: string) {
  const match = /^(?:when|once|after)\s+(?:(?:the|my|this|that)\s+)?plan\s+(?:(?:called|named|titled)\s+)?(.+?)\s+(?:(?:is|gets|was|has been)\s+)?(?:fully\s+)?(?:verified|verification)$/i.exec(condition);
  if (!match) return false;
  const subject = match[1].trim();
  const quoted = /^“([^”]+)”$|^"([^"]+)"$|^‘([^’]+)’$|^'([^']+)'$/.exec(subject);
  const name = quoted?.slice(1).find(Boolean) ?? subject;
  return name.trim().normalize('NFC').toLowerCase() === title.normalize('NFC').toLowerCase();
}

function directFinishCondition(directive: string, target: DirectActionTarget) {
  const { role, finish, ownerVerb, pastVerb, observationVerb } = directActionContract(target);
  const named = String.raw`(?:(?:the|my|that)\s+)?${role}\b\s*(?:(?:called|named|titled)\s+)?\s+`;
  const passive = observationVerb ? String.raw`${named}${finish}` : String.raw`${named}(?:is|was|gets|has\s+been)\s+${finish}`;
  const active = observationVerb ? String.raw`${observationVerb}\s+${named}`
    : String.raw`you(?:(?:'ve|\s+have)\s+(?:${pastVerb})|\s+(?:${ownerVerb}))\s+${named}`;
  return new RegExp(String.raw`\b(?:when|once|after${observationVerb ? '|until' : ''})\s+(?:${passive}|${active})(?:\s*,?\s+please)?\s*[.!?]?\s*$`, 'i').exec(directive);
}

// The model selects the operation, but an invitation to link, a hypothetical
// question or quoted text cannot set the condition.
function explicitFinishCondition(message: string, target: 'plan' | DirectActionTarget) {
  const directive = stripQuotedData(message).replace(/[’‘]/g, "'");
  const command = /^\s*(?:(?:please|could you|can you|would you|i want you to)\s+)*(mark|complete|close|watch|track|follow up on)\b/i.exec(directive);
  if (command && /^(?:watch|track|follow up on)$/i.test(command[1])
    && (target === 'plan' || !directActionContract(target).observation)) return null;
  const condition = target === 'plan'
    ? /\b(?:when|once|after)\b[\s\S]+\bplan\b[\s\S]+\b(?:verified|verification)\b/i.exec(directive)
    : directFinishCondition(directive,target);
  if (!command || !condition || !/\bcommitment\b/i.test(directive.slice(0, condition.index))
    || (command[1].toLowerCase() === 'mark' && !/\b(?:done|complete|finished|closed)(?:\s+for me)?\s*$/i.test(directive.slice(0, condition.index)))
    || /\b(?:don't|do not|not|never|unless|if|maybe|example|rather than|instead of)\b/i.test(directive)) return null;
  return message.slice(condition.index, condition.index + condition[0].length);
}

function stopObservationCondition(message: string) {
  const directive = stripQuotedData(message).trim().replace(/[.!?]+$/, '').trim();
  return /^(?:(?:please|could you|can you|would you)\s+)*stop\s+(?:checking|tracking|watching|following up on)(?:\s+(?:for\s+replies\s+to|the\s+reply\s+for|(?:for\s+)?task\s+completion\s+for))?\s+(?:my|that|the)\s+commitment$/i.test(directive);
}

/** An explicitly named private follow-up should reach the shared selector even when generic monitors also match. */
export function asksToObserveCommitment(message: string) {
  return literalTitles(message,'commitment').length === 1
    && (stopObservationCondition(message) || directActionTargets.some(target =>
      directActionContract(target).observation && explicitFinishCondition(message, target)));
}

function actionSteps(run: WorkflowRun) {
  return run.plan.steps.flatMap(step => {
    const contract = WORKFLOW_MODULES[step.module];
    return contract?.actionKind ? [{ kind: contract.actionKind, title: contract.label.replace(/^Prepare /, ''), state: run.steps[step.id] }] : [];
  });
}

async function currentRun(owner: string, conversationId: string, plan: SavedCompletionPlan) {
  const run = await getRun(owner, plan.runId);
  return run?.conversationId === (plan.planScope?.conversationId ?? conversationId) && run.planHash === plan.planHash
    && run.privacyRevision === plan.privacyRevision && run.realWorld === true && await lineageCurrent(owner, run) ? run : null;
}

function planEvidenceRefs(conversationId: string, plan: CompletionPlan): ContextMessageRef[] {
  const refs = plan.evidenceMessageIds.map(id => ({ id, conversationId }));
  const scope = plan.planScope;
  if (plan.selectionMessage) refs.push(plan.selectionMessage);
  if (scope) refs.push(...scope.messageIds.map(id => ({ id, conversationId: scope.conversationId })));
  return refs;
}

function bindingEvidenceRefs(conversationId: string, plan: SavedCompletionPlan): ContextMessageRef[] {
  return [...planEvidenceRefs(conversationId, plan),
    { id: plan.instructionMessageId, conversationId: plan.instructionConversationId ?? conversationId }];
}

async function receiptProofs(owner: string, run: WorkflowRun) {
  if (!verifiedSuccess(run)) return null;
  const steps = actionSteps(run);
  if (!steps.length) return null;
  const proof = await Promise.all(steps.map(async ({ kind, state, title }) => {
    if (!state?.actionId || state.status !== 'succeeded' || state.verified !== true) return null;
    const action = await get(owner, 'action', state.actionId);
    const receipt = action?.receipt as ActionProviderReceipt | undefined;
    if (!action || action.workflowRunId !== run.id || action.conversationId !== run.conversationId
      || action.status !== 'succeeded' || action.payload?.kind !== kind || receipt?.verified !== true || !Number.isSafeInteger(action.revision)
      || receipt.provider !== providers[kind] || !receipt.externalId || !receipt.url
      || state.output?.externalId !== receipt.externalId || state.output?.receiptUrl !== receipt.url
      || action.initialPayloadHash !== await actionHash(action.payload)) return null;
    return { id: action.id, revision: action.revision as number, provider: receipt.provider,
      externalId: receipt.externalId, url: receipt.url, title };
  }));
  return proof.every(item => item !== null) ? proof : null;
}

// Both the immediate link and the scheduler must recheck the same receipts in
// their write transaction. A stale check cannot acknowledge a changed result.
function verifiedPlanGuard(owner:string, run:WorkflowRun, proof:NonNullable<Awaited<ReturnType<typeof receiptProofs>>>) {
  return {
    sql:`
      AND EXISTS (SELECT 1 FROM records wf WHERE wf.owner=? AND wf.kind='workflow-run' AND wf.id=? AND wf.updated_at=?
        AND json_extract(wf.data,'$.status')='succeeded' AND json_extract(wf.data,'$.planHash')=?
        AND json_extract(wf.data,'$.privacyRevision')=${currentPrivacyRevisionSql('wf.owner')})
      AND NOT EXISTS (SELECT 1 FROM json_each(?) r WHERE NOT EXISTS (SELECT 1 FROM records a
        WHERE a.owner=? AND a.kind='action' AND a.id=json_extract(r.value,'$.id')
        AND json_extract(a.data,'$.revision')=json_extract(r.value,'$.revision') AND json_extract(a.data,'$.status')='succeeded'
        AND json_extract(a.data,'$.workflowRunId')=? AND json_extract(a.data,'$.receipt.verified')=1
        AND json_extract(a.data,'$.receipt.provider')=json_extract(r.value,'$.provider')
        AND json_extract(a.data,'$.receipt.externalId')=json_extract(r.value,'$.externalId')
        AND json_extract(a.data,'$.receipt.url')=json_extract(r.value,'$.url')))`,
    bindings:[owner,run.id,run.updatedAt,run.planHash,JSON.stringify(proof),owner,run.id],
  };
}

/** Supplies the original private proof to the chat append guards and UI. */
async function runProvenance(owner: string, run: WorkflowRun, contextMessageRefs: { id: string; conversationId: string }[]) {
  const memoryRevisions = run.lineage.memoryRevisions ?? [];
  const memories = await Promise.all(memoryRevisions.map(ref => get(owner, 'memory', ref.id)));
  if (memories.some(memory => !memory)) return null;
  const autoMemoryGuards = await autoMemorySnapshots(owner, memories as RecordItem[]);
  if (!autoMemoryGuards) return null;
  let guard;
  try { guard = await connectionGuardFor(owner, run.lineage); }
  catch (error) { if (error instanceof HttpError && error.status === 409) return null; throw error; }
  return { guard, memoryRevisions, autoMemoryGuards,
    wikiRevisions: run.lineage.wikiRevisions ?? [], sourceRevisions: run.lineage.sourceRevisions,
    contextMessageRefs: [...contextMessageRefs, ...run.lineage.contextMessageRefs] };
}

/** Expose one existing pending approval from the saved outcome binding. */
export async function pendingCommitmentAction(owner:string, item:RecordItem, confirmationId:string) {
  const plan = item.commitment?.completionPlan as SavedCompletionBinding | undefined;
  const conversationId = item.commitment?.conversationId;
  if (!active(item) || !plan || !(plan.state==='tracking'||plan.state==='review'&&plan.target==='google-task-complete') || item.title !== plan.commitmentTitle
    || typeof conversationId !== 'string' || typeof plan.instructionMessageId !== 'string') return null;
  if (isDirectActionTarget(plan.target)) {
    const proof = await linkedActionRecovery(owner,{id:item.id,instructionId:plan.instructionMessageId},Date.now(),false,'review');
    if (!proof || !['draft','approved'].includes(proof.action.status)) return null;
    return {action:proof.action, directGuard:proof.guard, provenance:{contextMessageRefs:proof.contextMessageRefs}, instructionId:plan.instructionMessageId};
  }
  if (plan.target !== undefined) return null;
  const run = await currentRun(owner,conversationId,plan);
  if (!run || run.status !== 'awaiting_approval') return null;
  const states = await readWorkflowActionSteps(owner,run);
  const awaiting = states.filter(({state})=>state.status === 'awaiting_approval');
  if (awaiting.length !== 1 || states.some(({action,state})=>['unknown','executing'].includes(action?.status ?? '') || state.status === 'paused_unknown')) return null;
  const action = awaiting[0]?.action;
  if (!action || !['draft','approved'].includes(action.status)) return null;
  const refs = [confirmationId,item.commitment.reviewMessageId].filter((id):id is string=>typeof id==='string').map(id=>({id,conversationId}));
  const provenance = await runProvenance(owner,run,[...refs,...bindingEvidenceRefs(conversationId,plan)]);
  return provenance ? {action,run,provenance,instructionId:plan.instructionMessageId} : null;
}

/** Read a confirmed commitment in its original chat without changing it. */
export async function readSavedCommitmentOutcome(owner: string, conversationId: string,
  {item, confirmationId}: Awaited<ReturnType<typeof confirmedCommitments>>[number]) {
  const snapshot = { id: item.id, updatedAt: item.updatedAt, status: String(item.status) };
  const ids = [confirmationId, item.commitment.reviewMessageId].filter((id): id is string => typeof id === 'string');
  const contextMessageRefs = ids.map(id => ({ id, conversationId }));
  const attached = item.commitment.completionPlan as SavedCompletionBinding | undefined;
  const gmailSource = item.commitment.gmailSource;
  const gmail = gmailSource ? await import('./gmail-commitment-source') : null;
  const documentSource = item.commitment.documentSource;
  const document = documentSource ? await import('./commitment-document-source') : null;
  const checked = document && await document.readCommitmentDocument(owner,documentSource.provider,documentSource.id,documentSource);
  const sourceGuard = (checked && checked.guard) ?? (gmail && await gmail.gmailCommitmentGuard(owner,gmailSource));
  const citation = checked && document ? document.commitmentDocumentCitation(checked.source)
    : gmail && sourceGuard ? gmail.gmailCommitmentCitation(gmailSource) : null;
  const statusReply = (summary: string, sources: AssistantReply['sources'] = [], guard?: {sql:string;bindings:(string|number)[]}) => ({
    reply: reply(summary, citation && !sources.some(source => source.url === citation.url) ? [...sources,citation] : sources),
    proofGuard: guard && sourceGuard ? {sql:sourceGuard.sql+guard.sql,bindings:[...sourceGuard.bindings,...guard.bindings]} : guard || sourceGuard || undefined,
  });
  if (attached?.state === 'stopped' && active(item)) {
    const subject = isDirectActionTarget(attached.target) ? directActionContract(attached.target).watchingFor : null;
    return { ...statusReply(`Still open. I stopped checking for ${subject ?? 'the result'}`), snapshot, provenance:{contextMessageRefs} };
  }
  if (!attached || attached.commitmentTitle !== item.title || attached.state === 'unavailable') {
    const summary = item.status === 'completed' ? 'That commitment is marked done' : !active(item) ? 'That commitment is closed'
      : attached ? 'Still open. I couldn’t verify what was linked to this commitment' : 'That commitment is still open';
    return { ...statusReply(summary), snapshot, provenance: { contextMessageRefs } };
  }
  if (attached.target !== undefined) {
    const result = isDirectActionTarget(attached.target) && await readDirectCompletion(owner,conversationId,item,attached);
    if (!result) return { ...statusReply(item.status === 'completed' ? 'That commitment is marked done'
      : 'Still open. I couldn’t verify the linked action here'), snapshot, provenance:{contextMessageRefs} };
    return { ...statusReply(result.summary,result.sources,result.proofGuard), snapshot,
      provenance:{contextMessageRefs:result.contextMessageRefs} };
  }
  const run = await currentRun(owner, conversationId, attached);
  const provenance = run && await runProvenance(owner, run, [...contextMessageRefs, ...bindingEvidenceRefs(conversationId,attached)]);
  if (!run || !provenance) return { ...statusReply(item.status === 'completed' ? 'That commitment is marked done' : 'Still open. I couldn’t verify the linked plan here'), snapshot, provenance: { contextMessageRefs } };
  const proof = item.status === 'completed' && attached.state === 'verified' ? await receiptProofs(owner, run) : null;
  const steps = active(item) ? await readWorkflowActionSteps(owner, run) : [];
  const currentActions = steps.flatMap(({ action }) => action ? [{ id:action.id, revision:action.revision, status:action.status }] : []);
  const statuses = new Set(currentActions.map(action => action.status));
  const summary = proof ? 'Done. I verified the linked plan'
    : item.status === 'completed' ? 'That commitment is marked done'
    : !active(item) ? 'That commitment is closed'
    : statuses.has('cancelled') || statuses.has('failed') || ['cancelled', 'stale', 'partial', 'failed'].includes(run.status)
      ? 'Still open. The plan stopped before I could verify it'
    : statuses.has('unknown') || statuses.has('executing') ? 'Still open. I couldn’t confirm the provider result yet'
    : statuses.has('draft') ? 'Still open. The plan is waiting for your approval'
    : statuses.has('approved') ? 'Still open. The approved action hasn’t run yet'
    : 'Still open. I’ll check the linked plan before marking it done';
  return { ...statusReply(summary, proof?.map(({title, url}) => ({title, url}))), snapshot, provenance, run,
    actions: proof ? proof.map(({id,revision}) => ({id,revision,status:'succeeded'})) : currentActions };
}

export async function commitmentOutcomeForTurn(owner: string, conversationId: string, message: string, args: Data, durable: boolean, telegram?: CommitmentReplyPair, allowCrossChat=false, previous?: PreviousPlan) {
  if (args.operation !== 'link' && args.operation !== 'status' && args.operation !== 'stop') return { reply: reply('Which saved commitment should I check?') };
  const title = namedTitle(message, 'commitment', args.commitmentTitle);
  if (!title) return { reply: reply('Which commitment should I check?') };
  const targets = directActionTargets.filter(target => args[directActionContract(target).argument] != null);
  const planCondition = args.operation === 'link' && !targets.length ? explicitFinishCondition(message,'plan') : null;
  const planTitle = planCondition ? namedTitle(planCondition,'plan',args.planTitle) : null;
  const quotedPlan = !!planTitle && !!planCondition && literalTitles(planCondition,'plan').length === 1;
  const refersToCurrentPlan = args.planTitle === null && !!planCondition
    && /^(?:when|once|after)\s+(?:this|that|the current|my current) plan\s+(?:(?:is|gets|was|has been)\s+)?(?:fully\s+)?verified$/i.test(planCondition);
  if (planCondition && (planTitle || refersToCurrentPlan)) {
    const ending = message.slice(message.lastIndexOf(planCondition) + planCondition.length);
    if (!/^(?:\s*,?\s+please)?\s*[.!?]?\s*$/i.test(ending) || (planTitle && !singleNamedPlan(planCondition, planTitle))) {
      return { reply: reply('I can only track one plan here. Should verification of that plan alone mark it done?') };
    }
  }
  const eligibleCrossChat=allowCrossChat&&durable&&(
    args.operation==='link'&&targets.length===1&&args.planTitle==null&&!!explicitFinishCondition(message,targets[0])
    ||!!planCondition&&(quotedPlan||refersToCurrentPlan)&&literalTitles(message,'commitment').length===1
    ||args.operation==='stop'&&stopObservationCondition(message)
  );
  const local = await confirmedCommitments(owner,conversationId,title);
  const found=local.length||!eligibleCrossChat?local:await confirmedCommitments(owner,null,title);
  if (!found.length) return { reply: reply('I couldn’t find that saved commitment in this chat'), ownerStatusTitle:args.operation==='status'?title:undefined };
  if (found.length !== 1) return { reply: reply('I found more than one commitment with that title') };
  if (args.operation === 'status') return {...await readSavedCommitmentOutcome(owner,conversationId,found[0]),confirmationId:found[0].confirmationId};
  const { item, confirmationId } = found[0];
  const commitmentConversationId=String(item.commitment.conversationId);
  const crossChat=commitmentConversationId!==conversationId;
  const snapshot = { id: item.id, updatedAt: item.updatedAt, status: String(item.status),
    ...(crossChat?{originConversationId:commitmentConversationId}:{}) };
  const captureIds = [confirmationId, item.commitment.reviewMessageId].filter((id): id is string => typeof id === 'string');
  const contextMessageRefs = captureIds.map(id => ({ id, conversationId:commitmentConversationId }));
  const attached = item.commitment.completionPlan as SavedCompletionBinding | undefined;
  if (args.operation === 'stop') {
    if (!durable || !stopObservationCondition(message)) {
      return { reply:reply('Which commitment should I stop tracking?') };
    }
    if (crossChat&&(!attached?.target||attached.actionScope?.conversationId!==conversationId))
      return {reply:reply('Open the chat where you linked that watch to stop it')};
    if (!active(item) || !attached?.target || !isDirectActionTarget(attached.target)
      || attached.state !== 'tracking' || !attached.observation) {
      return { reply:reply('There’s no active watch for that commitment'), ...(crossChat?{}:{snapshot}), provenance:{contextMessageRefs} };
    }
    const { instructionMessageId, instructionConversationId, state, ...saved } = attached;
    void instructionMessageId;
    void instructionConversationId;
    void state;
    const plan = { ...saved, stopTracking:true as const };
    const subject = directActionContract(attached.target).watchingFor ?? 'the result';
    return { reply:reply(`I’ll stop checking for ${subject}. The commitment stays open`), snapshot, plan, provenance:{contextMessageRefs} };
  }
  if (!active(item)) return { reply: reply('That commitment is already closed'), ...(crossChat?{}:{snapshot}), provenance: { contextMessageRefs } };
  if (targets.length) {
    if (!durable || args.planTitle != null || targets.length !== 1) {
      return { reply:reply('Which one reviewed action should finish that commitment?') };
    }
    const target = targets[0]!;
    const contract = directActionContract(target);
    const condition = explicitFinishCondition(message,target);
    const literal = condition ? literalTitles(condition,contract.role) : [];
    const supplied = args[contract.argument];
    const [name] = literal;
    if (literal.length !== 1 || !name?.trim() || name.length > 240 || redactCredentials(name) !== name
      || typeof supplied !== 'string' || name.trim().normalize('NFC').toLowerCase() !== supplied.trim().normalize('NFC').toLowerCase()) {
      return { reply:reply(`Which ${contract.draft} should finish that commitment after I verify it?`) };
    }
    const result = await bindDirectCompletion(owner,conversationId,String(item.title),target,name.trim(),captureIds,{commitmentConversationId,telegram});
    if (result.error !== undefined) return { reply:reply(result.error) };
    if (result.verified) return { reply:reply(contract.verified,result.sources), snapshot,
      proofGuard:{...result.proofGuard,verifiedBinding:result.plan},
      provenance:{contextMessageRefs:result.contextMessageRefs} };
    return { reply:reply(contract.link), snapshot, plan:result.plan, proofGuard:result.proofGuard,
      provenance:{contextMessageRefs:result.contextMessageRefs} };
  }
  if (!durable || (!planTitle && !refersToCurrentPlan)) {
    return { reply: reply('Which reviewed plan should finish this commitment?') };
  }
  // A short reference following a status is bound to that status, even when
  // this chat also has a plan. An expired or invalid selection vetoes fallback.
  const namedSelection = !!planTitle && !!planCondition && /^(?:when|once|after)\s+(?:this|that)\s+plan\b/i.test(planCondition);
  const resume = (refersToCurrentPlan || namedSelection) && !!previous;
  const selected = resume && allowCrossChat ? currentPlanSelection(previous.selection) : null;
  if (resume && (!selected || selected.id !== previous.runId)) {
    return { reply: reply('Which reviewed plan do you mean? Send its name') };
  }
  const matches = selected ? await selectedReviewedRuns(owner, conversationId, selected, planTitle)
    : await committedReviewedRuns(owner, conversationId, planTitle, !!planTitle);
  if (selected && matches.length !== 1) return { reply: reply(namedSelection
    ? 'Which reviewed plan do you mean? Send just its name' : 'That plan changed. Send its name so I can check again') };
  const candidates = matches.length || !allowCrossChat || !quotedPlan ? matches : await committedReviewedRuns(owner,null,planTitle,true);
  if (candidates.length !== 1) return { reply: reply(candidates.length ? 'Which reviewed plan did you mean? Send its name' : 'I couldn’t find that reviewed plan in this chat') };
  const { run, anchorId, originId } = candidates[0];
  if (!actionSteps(run).length || !['awaiting_approval', 'paused_unknown', 'running', 'succeeded'].includes(run.status) || !await lineageCurrent(owner, run)) {
    return { reply: reply('I can’t verify that plan for this commitment') };
  }
  const scoped = crossChat || run.conversationId !== conversationId;
  const plan: CompletionPlan = { runId:run.id,planHash:run.planHash,commitmentTitle:item.title,privacyRevision:run.privacyRevision,
    ...(selected && previous ? {selectionMessage:{id:previous.id,conversationId}} : {}),
    evidenceMessageIds:scoped?[...new Set(captureIds)]:[...new Set([...captureIds,anchorId,originId])],
    ...(scoped?{planScope:{conversationId:run.conversationId,messageIds:[anchorId,originId]}}:{}) };
  const provenance = await runProvenance(owner, run, planEvidenceRefs(commitmentConversationId,plan));
  if (!provenance) return { reply: reply('I can’t verify that plan for this commitment') };
  if (run.status === 'succeeded') {
    const proof = await receiptProofs(owner,run);
    if (!proof) return { reply:reply('I couldn’t verify every step. The commitment is still open') };
    return { reply:reply('Done. I verified the linked plan',proof.map(({title,url})=>({title,url}))),
      snapshot, run, provenance, selection:selected,
      proofGuard:{...verifiedPlanGuard(owner,run,proof),verifiedBinding:plan} };
  }
  return { reply: reply('I’ll mark it done once I’ve verified the whole plan'), snapshot, run, plan, provenance, selection:selected };
}

/** Close only committed links with current, byte-matched workflow and provider evidence. */
export async function settleCommitmentOutcomes(owner: string, now = Date.now(), runId: string | null = null) {
  const rows = await db().prepare(`SELECT f.id FROM records f JOIN records run ON run.owner=f.owner AND run.kind='workflow-run'
    AND run.id=CASE WHEN json_valid(f.data) THEN json_extract(f.data,'$.commitment.completionPlan.runId') END
    WHERE f.owner=? AND f.kind='followup'
      AND CASE WHEN json_valid(f.data) THEN json_extract(f.data,'$.status') IN ('active','snoozed')
        AND json_extract(f.data,'$.commitment.completionPlan.state')='tracking' ELSE 0 END
      AND CASE WHEN json_valid(run.data) THEN json_extract(run.data,'$.status')='succeeded'
        AND json_extract(run.data,'$.privacyRevision')=${currentPrivacyRevisionSql('run.owner')} ELSE 0 END
      AND (? IS NULL OR run.id=?) ORDER BY f.updated_at,f.id LIMIT 4`).bind(owner, runId, runId).all<{id:string}>();
  for (const { id } of rows.results ?? []) {
    const item = await get(owner, 'followup', id);
    const plan = item?.commitment?.completionPlan as SavedCompletionPlan | undefined;
    if (!item || !plan || !active(item) || plan.state !== 'tracking') continue;
    const conversationId = String(item.commitment.conversationId);
    const run = await currentRun(owner, conversationId, plan);
    const proof = run && plan.commitmentTitle === item.title ? await receiptProofs(owner, run) : null;
    const where = ` WHERE owner=? AND kind='followup' AND id=?
      AND json_extract(data,'$.status') IN ('active','snoozed')
      AND json_extract(data,'$.commitment.completionPlan')=json(?)`;
    const binding = [now, owner, id, JSON.stringify(plan)];
    const markUnavailable = (guard = '', bindings: (string | number)[] = []) => db().prepare(
      "UPDATE records SET data=json_set(data,'$.commitment.completionPlan.state','unavailable'),updated_at=MAX(updated_at+1,?)" + where + guard
    ).bind(...binding, ...bindings).run();
    if (!run || !proof) {
      // These are terminal outcomes, not a temporary fetch failure. Clear the
      // eligible marker so one stale plan cannot starve the next batch.
      await markUnavailable();
      continue;
    }
    const provenance = await runProvenance(owner, run, bindingEvidenceRefs(conversationId,plan));
    if (!provenance) { await markUnavailable(); continue; }
    const refs = provenance.contextMessageRefs;
    const messageGuard = contextMessagesGuard(owner, refs);
    const evidence = [...refs.map(ref => ({kind:'message',id:ref.id})), ...run.lineage.sourceRevisions.map(ref => ({kind:'source',id:ref.id})),
      ...provenance.memoryRevisions.map(ref => ({kind:'memory',id:ref.id})), ...provenance.wikiRevisions.map(ref => ({kind:'wiki-page',id:ref.id}))];
    const forget = forgottenContextGuard(owner, evidence);
    const sources = sourceContextGuard(owner, evidence, now);
    const connection = provenance.guard;
    const connectionSql = connection ? " AND EXISTS (SELECT 1 FROM keys WHERE key=? AND COALESCE(json_extract(value,'$.googleAccessToken'),'')<>'' AND json_extract(value,?)=?)" : '';
    const lineageSql = `${messageGuard.sql} ${forget.sql} ${sources.sql}`;
    const lineageBindings = [...messageGuard.bindings, ...forget.bindings, ...sources.bindings];
    const verified = verifiedPlanGuard(owner,run,proof);
    const settled = await db().prepare(
      "UPDATE records SET data=json_set(data,'$.status','completed','$.completedAt',?,'$.commitment.completionPlan.state','verified'),updated_at=MAX(updated_at+1,?)" + where + `
      AND json_extract(data,'$.title')=?
      ${verified.sql}
      AND NOT EXISTS (SELECT 1 FROM json_each(?) r WHERE NOT EXISTS (SELECT 1 FROM records s
        WHERE s.owner=records.owner AND s.kind='source' AND s.id=json_extract(r.value,'$.id')
        AND ${sourceRevisionSql('s','r.value',"json_extract(r.value,'$.revision')")}
        AND COALESCE(json_extract(r.value,'$.expiresAt'),?)>?))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) r WHERE NOT EXISTS (SELECT 1 FROM records m
        WHERE m.owner=records.owner AND m.kind=json_extract(r.value,'$.kind') AND m.id=json_extract(r.value,'$.id')
        AND m.updated_at=json_extract(r.value,'$.updatedAt')))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) r WHERE NOT EXISTS (SELECT 1 FROM records m
        WHERE m.owner=records.owner AND m.kind=json_extract(r.value,'$.kind') AND m.id=json_extract(r.value,'$.id')
        AND m.data=json_extract(r.value,'$.raw') AND ${evidenceAnchorScopeSql('m')}))
      ${lineageSql}${connectionSql}`).bind(
      now, ...binding, plan.commitmentTitle, ...verified.bindings, JSON.stringify(run.lineage.sourceRevisions), now+1, now,
      JSON.stringify([...provenance.memoryRevisions.map(ref=>({...ref,kind:'memory'})), ...provenance.wikiRevisions.map(ref=>({...ref,kind:'wiki-page'}))]),
      JSON.stringify(provenance.autoMemoryGuards), ...lineageBindings,
      ...(connection ? ['settings:'+owner, '$.'+connection.field, connection.value] : [])
    ).run();
    // A deleted or revoked anchor should not keep competing for the eligible
    // batch. A concurrent progress save or title change is re-read next time.
    if (!settled.meta.changes) await markUnavailable(` AND NOT (1=1${lineageSql})`, lineageBindings);
  }
}
