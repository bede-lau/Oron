import { db, get, type Data } from './store';
import { isSourceEligible, provenanceIds } from './knowledge';
import { normalizeAssistantReply, type AssistantReply } from './format';
import type { OronAgentStage } from './agent-ui-contract';

export type TaskDetailScope = { sourceIds: string[] | null; web: boolean };
export type TaskDetail = {
  outcomeId: string;
  conversationId: string | null;
  messageId: string | null;
  reply: AssistantReply | null;
  canContinue: boolean;
  followUpPending: boolean;
  scope: TaskDetailScope | null;
  unavailableReason?: string;
  failureReason?: string;
  stages?: OronAgentStage[];
};

type MessageRow = Data & { id: string; createdAt: number };
const stageValues = new Set<OronAgentStage>(['validate', 'gather_context', 'public_research', 'synthesize', 'validate_and_persist']);

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 200 ? value : null;
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length <= 200) : [];
}
function stages(value: unknown): OronAgentStage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const safe = value.filter((stage): stage is OronAgentStage => typeof stage === 'string' && stageValues.has(stage as OronAgentStage));
  return safe.length ? safe : undefined;
}
function unavailable(reason: string, detail: Omit<TaskDetail, 'reply' | 'messageId' | 'followUpPending' | 'unavailableReason'>): TaskDetail {
  return { ...detail, messageId: null, reply: null, followUpPending: false, unavailableReason: reason };
}
function failureReason(outcome: Data): string | undefined {
  if (outcome.result !== 'failure') return undefined;
  const reason = typeof outcome.observableResult === 'object' && outcome.observableResult ? outcome.observableResult.reason : outcome.observableResult;
  if (typeof reason !== 'string') return 'This task did not complete.';
  if (reason === 'invalid_reply_schema') return "The answer could not be formatted. Open the original chat to try again.";
  if (reason === 'private_synthesis_http_429') return 'The model is at its usage limit. Open the original chat to try again shortly.';
  if (reason === 'private_synthesis_invalid_response') return 'The model returned an unreadable response. Open the original chat to try again.';
  if (reason === 'public_research_failed') return 'Public research did not complete.';
  if (reason.includes('timeout') || reason.includes('network')) return 'The task timed out before it could finish.';
  return 'This task did not complete.';
}
function scopeFor(outcome: Data, capture: Data | null): TaskDetailScope | null {
  const selection = Object.hasOwn(outcome, 'selectedSourceIds') ? outcome.selectedSourceIds : capture && Object.hasOwn(capture, 'selectedSourceIds') ? capture.selectedSourceIds : undefined;
  if (selection !== null && !Array.isArray(selection)) return null;
  if (Array.isArray(selection) && selection.some(item => typeof item !== 'string' || item.length > 200)) return null;
  if (selection === undefined) return null;
  return { sourceIds: selection === null ? null : [...selection], web: outcome.route?.web === true };
}
async function provenanceAvailable(owner: string, records: Data[]): Promise<boolean> {
  const sourceIds = [...new Set(records.flatMap(record => provenanceIds(record)))];
  const memoryIds = [...new Set(records.flatMap(record => strings(record.memoryIds)))];
  const wikiIds = [...new Set(records.flatMap(record => strings(record.wikiIds)))];
  const sources = await Promise.all(sourceIds.map(id => get(owner, 'source', id)));
  if (sources.some(source => !source || !isSourceEligible(source))) return false;
  const current = new Map(sources.filter((source): source is NonNullable<typeof source> => !!source).map(source => [source.id, source]));
  for (const ref of records.flatMap(record => Array.isArray(record.sourceRevisions) ? record.sourceRevisions : [])) {
    if (!ref || typeof ref.id !== 'string') return false;
    const source = current.get(ref.id);
    if (!source || (ref.expiresAt && Number(ref.expiresAt) <= Date.now())) return false;
    if (ref.revision !== undefined && String(ref.revision) !== String(source.revision ?? source.syncedAt ?? source.updatedAt)) return false;
  }
  const [memories, wiki] = await Promise.all([
    Promise.all(memoryIds.map(id => get(owner, 'memory', id))),
    Promise.all(wikiIds.map(id => get(owner, 'wiki-page', id))),
  ]);
  return !memories.some(item => !item) && !wiki.some(item => !item);
}
async function conversationMessages(owner: string, conversationId: string): Promise<MessageRow[]> {
  const rows = (await db().prepare("SELECT id,data,created_at FROM records WHERE owner=? AND kind='message' AND data ->> '$.conversationId'=? ORDER BY created_at ASC,id ASC").bind(owner, conversationId).all<{id:string;data:string;created_at:number}>()).results || [];
  return rows.map(row => ({ ...JSON.parse(row.data), id: row.id, createdAt: row.created_at }));
}

/** Reads only a task's current, owner-scoped evidence; it never recreates old citations. */
export async function taskDetail(owner: string, outcomeId: string): Promise<TaskDetail | null> {
  const outcome = await get(owner, 'task-outcome', outcomeId);
  if (!outcome) return null;
  const capture = typeof outcome.taskCaptureId === 'string' ? await get(owner, 'task-capture', outcome.taskCaptureId) : null;
  const outcomeConversationId = text(outcome.conversationId);
  const observable = outcome.observableResult && typeof outcome.observableResult === 'object' ? outcome.observableResult : null;
  const observedMessageId = text(observable?.messageId);
  const observedStages = stages(outcome.stages) ?? stages(observable?.stages);
  const base = {
    outcomeId,
    conversationId: outcomeConversationId,
    canContinue: !!(outcomeConversationId && await get(owner, 'conversation', outcomeConversationId)),
    scope: scopeFor(outcome, capture),
    ...(observedStages ? { stages: observedStages } : {}),
    ...(failureReason(outcome) ? { failureReason: failureReason(outcome) } : {}),
  };
  if (outcome.result !== 'answered' || !observedMessageId) return unavailable('No saved assistant answer is available for this task.', base);
  const message = await get(owner, 'message', observedMessageId);
  if (!message || message.role !== 'assistant') return unavailable('The saved assistant answer is no longer available.', base);
  const messageConversationId = text(message.conversationId);
  if (!messageConversationId || (outcomeConversationId && messageConversationId !== outcomeConversationId)) return unavailable('The saved assistant answer no longer belongs to this task.', base);
  const conversation = await get(owner, 'conversation', messageConversationId);
  const detailBase = { ...base, conversationId: messageConversationId, canContinue: !!conversation };
  if (!conversation) return unavailable('The original conversation is no longer available.', detailBase);
  if (!await provenanceAvailable(owner, [outcome, message])) return unavailable('The answer context changed or is no longer available.', detailBase);
  let reply: AssistantReply;
  try { reply = normalizeAssistantReply(message.content); } catch { return unavailable('The saved assistant answer cannot be displayed safely.', detailBase); }
  const messages = await conversationMessages(owner, messageConversationId);
  const selectedIndex = messages.findIndex(item => item.id === observedMessageId);
  if (selectedIndex < 0) return unavailable('The saved assistant answer is no longer available.', detailBase);
  const later = messages.slice(selectedIndex + 1);
  const followUpPending = !!reply.followUp && !message.questionDismissedAt && !later.some(item => item.role === 'user') && !later.some(item => item.role === 'assistant');
  return { ...detailBase, messageId: observedMessageId, reply, followUpPending };
}

/** Persist a dismissal only for the selected outcome's own saved assistant message. */
export async function dismissTaskOutcomeQuestion(owner: string, outcomeId: string): Promise<boolean> {
  const outcome = await get(owner, 'task-outcome', outcomeId);
  const observable = outcome?.observableResult && typeof outcome.observableResult === 'object' ? outcome.observableResult : null;
  const messageId = text(observable?.messageId), conversationId = text(outcome?.conversationId);
  if (!outcome || !messageId || !conversationId) return false;
  const database = db();
  const result = await database.prepare(`UPDATE records SET data=json_set(data,'$.questionDismissedAt',?),updated_at=?
    WHERE owner=? AND kind='message' AND id=? AND json_extract(data,'$.role')='assistant'
      AND json_extract(data,'$.conversationId')=?
      AND EXISTS (SELECT 1 FROM records outcome WHERE outcome.owner=? AND outcome.kind='task-outcome' AND outcome.id=?
        AND json_extract(outcome.data,'$.conversationId')=? AND json_extract(outcome.data,'$.observableResult.messageId')=?)`)
    .bind(Date.now(), Date.now(), owner, messageId, conversationId, owner, outcomeId, conversationId, messageId).run();
  return !!result.meta.changes;
}
