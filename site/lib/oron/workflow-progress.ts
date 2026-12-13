import { ownerActions } from './actions';
import type { ActionProviderReceipt, ActionRecord } from './action-types';
import { autoMemorySnapshots } from './auto-memory';
import { redactCredentials } from './credential-guard';
import type { AssistantReply } from './format';
import { get, type Data, type RecordItem } from './store';
import { stripQuotedData, WORKFLOW_MODULES, type ActionKind, type WorkflowRun } from './workflow-contracts';
import { connectionGuardFor, lineageCurrent } from './workflow-lineage';
import { committedReviewedRuns } from './workflow-store';

const names: Record<ActionKind, string> = { calendar: 'Calendar event', email: 'email', task: 'Google Task', notion: 'Notion update' };
const providers: Record<ActionKind, ActionProviderReceipt['provider']> = { calendar: 'calendar', email: 'gmail', task: 'tasks', notion: 'notion' };
type ActionSnapshot = { kind: ActionKind; action: ActionRecord | null; state: WorkflowRun['steps'][string] };
const unavailable = 'I can’t confirm that plan’s status here';

function reply(summary: string, sources: AssistantReply['sources'] = []): AssistantReply {
  return { summary, sections: [], sources, followUp: null };
}

export async function readWorkflowActionSteps(owner: string, run: WorkflowRun): Promise<ActionSnapshot[]> {
  const actions = ownerActions();
  return (await Promise.all(run.plan.steps.map(async step => {
    const kind = WORKFLOW_MODULES[step.module]?.actionKind;
    if (!kind) return null;
    const state = run.steps[step.id];
    if (!state) return null;
    const action = state.actionId ? await actions.get(owner, state.actionId).catch(() => null) : null;
    return { kind, state, action: action?.payload.kind === kind && action.workflowRunId === run.id && action.conversationId === run.conversationId ? action : null };
  }))).filter((snapshot): snapshot is ActionSnapshot => snapshot !== null);
}

function describe(run: WorkflowRun, next: ActionSnapshot | undefined) {
  if (run.status === 'cancelled') return 'That plan was cancelled';
  if (run.status === 'needs_input') return 'That plan still needs a detail before it can continue. Check the original reply';
  if (run.status === 'stale') return unavailable;
  if (run.status === 'succeeded' && !next) return 'Done. I verified each action in the plan';
  if (!next) return run.status === 'failed' || run.status === 'partial'
    ? 'I verified the actions. Another step didn’t finish' : 'I verified the actions. The rest of the plan is still open';
  const name = names[next.kind];
  if (next.action?.status === 'draft') return `The ${name} draft is waiting for your approval`;
  if (next.action?.status === 'approved') return `The ${name} is approved and still needs to run`;
  if (next.action?.status === 'unknown' || next.action?.status === 'executing') return `I don’t have a verified result for the ${name} yet`;
  if (next.action?.status === 'cancelled') return `The plan stopped when the ${name} draft was cancelled`;
  if (next.action?.status === 'failed' || ['failed', 'blocked', 'skipped'].includes(next.state.status)) return `I couldn’t verify the ${name}. The plan stopped there`;
  if (next.state.actionId || next.action) return unavailable;
  return `The ${name} draft isn’t ready yet`;
}

const selectionWindow = 15 * 60_000;
type PlanSelection = {
  id: string; conversationId: string; originId: string; anchorId: string;
  planHash: string; planRevision: number; expiresAt: number;
  review: { id: string; revision: number; kind: 'approval' | 'receipt' } | null;
};

export function currentPlanSelection(value: unknown, now = Date.now()): PlanSelection | null {
  if (!value || typeof value !== 'object') return null;
  const ref = value as PlanSelection;
  const validId = (v: unknown) => typeof v === 'string' && !!v && v.length <= 256;
  return [ref.id,ref.conversationId,ref.originId,ref.anchorId,ref.planHash].every(validId)
    && Number.isSafeInteger(ref.planRevision) && Number.isSafeInteger(ref.expiresAt)
    && ref.expiresAt > now && ref.expiresAt <= now + selectionWindow
    && (ref.review === null || validId(ref.review?.id) && Number.isSafeInteger(ref.review?.revision)
      && (ref.review.kind === 'approval' || ref.review.kind === 'receipt')) ? ref : null;
}

export type PreviousPlan = {id:string; runId:string; selection:PlanSelection|null};

/** Re-resolve the saved run and its message pair. A selection never grants execution authority. */
export async function selectedReviewedRuns(owner:string, conversationId:string, selected:PlanSelection, title:string|null=null) {
  const matches = await committedReviewedRuns(owner, selected.conversationId, title, title !== null, false, {
    id:selected.id, anchorId:selected.anchorId, originId:selected.originId, crossChat:selected.conversationId!==conversationId,
  });
  return matches.filter(({run}) => run.planHash === selected.planHash && run.planRevision === selected.planRevision);
}

export async function readWorkflowProgress(owner: string, conversationId: string, message: string, args: Data,
  allowCrossChat = false, previous?: PreviousPlan) {
  const title = typeof args.title === 'string' ? args.title.trim().slice(0, 180) : null;
  if (!['status', 'review'].includes(args.operation) || !['latest', 'named', 'unspecified', 'selected'].includes(args.target)) return { reply: reply(unavailable) };
  if (args.target === 'named' && (!title || title.length < 3 || redactCredentials(title) !== title || !message.toLowerCase().includes(title.toLowerCase()))) {
    return { reply: reply('Which plan should I check? Send its name') };
  }
  const lowerMessage = message.toLowerCase(), lowerTitle = title?.toLowerCase();
  const exact = allowCrossChat && args.target === 'named' && lowerTitle &&
    [['“', '”'], ['"', '"'], ['‘', '’'], ["'", "'"]].some(([left, right]) => lowerMessage.includes(left + lowerTitle + right));
  const explicitlyLatest = args.target === 'latest' && (previous
    ? /\b(?:latest|last|most recent)(?:\s+(?:saved\s+)?plan\b|[.!?]?\s*$)/i.test(stripQuotedData(message))
    : /\b(?:latest|last|most recent)\b/i.test(message));
  // Older selectors also used latest for “that plan”. Never fall back to a competing local plan.
  const resume = args.target === 'selected' || !!previous && args.target !== 'named' && !explicitlyLatest;
  const selected = resume && allowCrossChat ? currentPlanSelection(previous?.selection) : null;
  // A late status can use ordinary single-plan discovery in this chat. The
  // previous ID only vetoes a mismatch and cannot authorize another chat or a review.
  const localStatus = resume && allowCrossChat && !!previous && !selected && args.operation === 'status';
  if (resume && ((!selected && !localStatus) || args.title != null || stripQuotedData(message) !== message
    || /\b(?:other|another|instead|different|never|not|don['’]t|unless|if|latest|last|most recent)\b/i.test(message))) {
    return { reply: reply('Which plan do you mean? Send its name') };
  }
  const candidates = selected
    ? await selectedReviewedRuns(owner, conversationId, selected)
    : await committedReviewedRuns(owner, exact ? null : conversationId, args.target === 'named' ? title : null, !!exact);
  if (localStatus && (candidates.length !== 1 || candidates[0].run.id !== previous?.runId)) {
    return { reply:reply('Which plan do you mean? Send its name') };
  }
  if (selected && candidates.length !== 1) return { reply: reply(unavailable) };
  if (!candidates.length) return { reply: reply(exact ? 'I couldn’t find a saved plan with that exact name' : 'I couldn’t find that plan in this chat') };
  if (candidates.length > 1 && !explicitlyLatest) return { reply: reply(exact
    ? 'I found more than one plan with that name. Open its original chat and ask for the latest plan'
    : 'I found more than one plan. Which one? You can also say “latest”') };
  const { run, anchorId, originId } = candidates[0];
  if (selected && previous?.runId !== selected.id) return { reply: reply(unavailable) };
  if (!(await lineageCurrent(owner, run)) || run.status === 'stale') return { reply: reply(unavailable) };
  const lineage = run.lineage;
  const guard = await connectionGuardFor(owner, lineage);
  if (lineage.connections?.length && !guard) return { reply: reply(unavailable) };
  const memoryRevisions = lineage.memoryRevisions ?? [];
  const memories = (await Promise.all(memoryRevisions.map(ref => get(owner, 'memory', ref.id)))).filter((item): item is RecordItem => !!item);
  if (memories.length !== memoryRevisions.length) return { reply: reply(unavailable) };
  const autoMemoryGuards = await autoMemorySnapshots(owner, memories).catch(() => null);
  if (!autoMemoryGuards) return { reply: reply(unavailable) };

  const steps = await readWorkflowActionSteps(owner, run);
  if (!steps.length) return { reply: reply(unavailable) };
  const receipts = steps.map(({ kind, action }) => action?.status === 'succeeded' && action.receipt?.verified &&
    action.receipt.provider === providers[kind] ? action.receipt : null);
  const next = steps[receipts.indexOf(null)];
  const pending = run.status === 'awaiting_approval' && next?.state.status === 'awaiting_approval'
    && (next.action?.status === 'draft' || next.action?.status === 'approved') ? next.action.id : null;
  const sources = receipts.flatMap((receipt, index) => receipt?.url ? [{ title: names[steps[index].kind], url: receipt.url }] : []);
  const actions = steps.flatMap(step => step.action ? [{ id: step.action.id, revision: step.action.revision, status: step.action.status }] : []);
  const verifiedCount = receipts.filter(Boolean).length;
  const confirmed = verifiedCount === 1
    ? `I verified the ${names[steps[receipts.findIndex(Boolean)].kind]}.` : `I verified ${verifiedCount} actions.`;
  const stopped = run.status === 'cancelled';
  const needsCheck = ({action}: ActionSnapshot) => action?.status === 'unknown' || action?.status === 'executing';
  const uncertain = stopped ? steps.find(needsCheck)
    : next && ['running','awaiting_approval','paused_unknown'].includes(run.status) && needsCheck(next) ? next : undefined;
  const receiptCheck = args.operation === 'review' && uncertain?.action?.executionId
    ? { id: uncertain.action.id, revision: uncertain.action.revision, stopped } : undefined;
  const review: PlanSelection['review'] = pending && next?.action
    ? { id: pending, revision: next.action.revision, kind:'approval' }
    : uncertain?.action?.executionId ? { id: uncertain.action.id, revision: uncertain.action.revision, kind:'receipt' } : null;
  if (selected && args.operation === 'review' && review &&
      (review.id !== selected.review?.id || review.revision !== selected.review.revision || review.kind !== selected.review.kind)) {
    return {reply:reply('That plan changed. Ask for it by name to see the latest draft')};
  }
  const summary = stopped && uncertain ? `Plan stopped. The ${names[uncertain.kind]} still needs checking`
    : next && verifiedCount && run.status !== 'cancelled' ? `${confirmed} ${describe(run, next)}` : describe(run, next);
  return {
    reply: reply(summary, sources),
    selection: allowCrossChat ? { id:run.id,conversationId:run.conversationId,originId,anchorId,
      planHash:run.planHash,planRevision:run.planRevision,expiresAt:selected?.expiresAt ?? Date.now()+selectionWindow,review } : undefined,
    actionIds: receiptCheck ? [receiptCheck.id] : args.operation === 'review' && pending ? [pending] : [],
    receiptCheck,
    completion: pending && !receiptCheck ? 'approval_required' as const : run.status === 'succeeded' && !next || run.status === 'cancelled' && !uncertain ? 'evidence_ready' as const : 'incomplete' as const,
    provenance: {
      guard, memoryRevisions, autoMemoryGuards, wikiRevisions: lineage.wikiRevisions ?? [], sourceRevisions: lineage.sourceRevisions,
      inheritedSourceProof: lineage.inheritedSourceProof,
      contextMessageRefs: [originId, anchorId].map(id => ({ id, conversationId: run.conversationId })).concat(lineage.contextMessageRefs, resume && previous ? [{id:previous.id,conversationId}] : []),
    },
    runGuard: { id: run.id, updatedAt: run.updatedAt, privacyRevision: run.privacyRevision, status: run.status, conversationId: run.conversationId },
    actions,
  };
}
