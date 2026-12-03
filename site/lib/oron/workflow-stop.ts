import { redactCredentials } from './credential-guard';
import { TERMINAL_RUN_STATUSES } from './workflow-contracts';
import { readWorkflowActionSteps } from './workflow-progress';
import { committedReviewedRuns, type WorkflowStopChange } from './workflow-store';

type StopRequest = { kind: 'current' | 'latest' } | { kind: 'named'; title: string };

export function workflowStopRequest(message: string): StopRequest | null {
  const command = /^(?:(?:please|(?:can|could|would) you)\s+)*(?:stop|cancel|abort)\s+([^\r\n]+?)(?:,?\s+please)?[.!?]?$/iu.exec(message.trim());
  if (!command) return null;
  const target = command[1];
  if (/^(?:the\s+|my\s+)?(?:latest|last|most recent)\s+(?:cross[- ]app\s+)?(?:plan|workflow)$/i.test(target)) return { kind: 'latest' };
  if (/^(?:(?:this|that|the|my)(?: current)?|current)\s+(?:cross[- ]app\s+)?(?:plan|workflow)$/i.test(target)) return { kind: 'current' };
  const named = /^(?:(?:the|my)\s+)?(?:cross[- ]app\s+)?(?:plan|workflow)\s+(?:(?:named|called|for)\s+)?(?:“([^”]+)”|"([^"]+)"|‘([^’]+)’|'([^']+)')$/iu.exec(target);
  const title = named?.slice(1).find(Boolean)?.trim();
  return title && title.length <= 180 && redactCredentials(title) === title ? { kind: 'named', title } : null;
}

export async function reviewWorkflowStop(owner: string, conversationId: string, request: StopRequest, telegram?: WorkflowStopChange['telegram']) {
  const named = request.kind === 'named';
  const candidates = await committedReviewedRuns(owner, named ? null : conversationId, named ? request.title : null, named, request.kind === 'current');
  if (!candidates.length) return { summary: named ? 'I couldn’t find a saved plan with that exact name' : 'I couldn’t find a matching plan in this chat' };
  if (candidates.length > 1 && request.kind !== 'latest') return { summary: named
    ? 'More than one plan has that name. Open the right chat and ask me to stop that plan'
    : 'Which plan should I stop? Send its exact name or say “stop my latest plan”' };
  const { run, anchorId, originId } = candidates[0];
  if (TERMINAL_RUN_STATUSES.includes(run.status)) {
    return { summary: run.status === 'cancelled' ? 'That plan is already stopped' : 'That plan has already ended' };
  }
  const knownActions = (await readWorkflowActionSteps(owner, run)).flatMap(step => step.action ? [step.action] : []);
  const uncertain = knownActions.some(action => action.status === 'executing' || action.status === 'unknown');
  const change: WorkflowStopChange = {
    run: { id: run.id, conversationId: run.conversationId, updatedAt: run.updatedAt, status: run.status, privacyRevision: run.privacyRevision },
    ...(telegram ? { telegram } : {}),
  };
  return {
    summary: uncertain ? 'Stopped the remaining steps. The earlier action still needs checking' : 'Stopped the remaining steps',
    change,
    refs: [anchorId, originId].map(id => ({ id, conversationId: run.conversationId })),
    actionGuards: knownActions.map(({id, revision, status}) => ({ id, revision, status })),
  };
}
