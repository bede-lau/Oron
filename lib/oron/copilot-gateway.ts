import { ask } from './agent';
import { HttpError, jsonBody } from './auth';
import { db, get } from './store';
import { normalizeAssistantReply } from './format';
import { isSourceEligible } from './knowledge';
import type { Conversation } from './conversations';
import {
  ORON_AGENT_ID,
  isOronAgentStage,
  type OronAgentReceipt,
  type OronAgentRun,
  type OronAgentStage,
  type OronAgentState,
  type OronForwardedProps,
} from './agent-ui-contract';

type RecordValue = Record<string, unknown>;
type GatewayInput = {
  threadId: string;
  runId: string;
  messages: unknown[];
  forwardedProps?: unknown;
};

const encoder = new TextEncoder();
const MAX_THREAD_ID = 200;
const ATTEMPT_KIND = 'agent-run';
const ATTEMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type AttemptStatus = 'pending' | 'succeeded' | 'failed';
type AttemptRecord = {
  conversationId: string;
  requestHash: string;
  status: AttemptStatus;
  startedAt: number;
  finishedAt?: number;
  messageId?: string;
  userMessageId?: string;
  errorCode?: string;
};
type AttemptClaim = { kind: 'claimed' } | { kind: Exclude<AttemptStatus, 'pending'>; record: AttemptRecord } | { kind: 'pending'; record: AttemptRecord };

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

function record(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanInput(value: unknown): GatewayInput {
  if (!record(value) || typeof value.threadId !== 'string' || !value.threadId || value.threadId.length > MAX_THREAD_ID || typeof value.runId !== 'string' || !value.runId || value.runId.length > 200 || !Array.isArray(value.messages)) {
    throw new HttpError(400, 'Invalid agent run request.');
  }
  return { threadId: value.threadId, runId: value.runId, messages: value.messages, forwardedProps: value.forwardedProps };
}

function textContent(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const text = content
    .filter(record)
    .filter(part => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text as string)
    .join('');
  return text || null;
}

/** Only the last client user message is admitted; client assistant/system history is ignored. */
function lastUserText(messages: unknown[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const item = messages[index];
    if (!record(item) || item.role !== 'user') continue;
    const text = textContent(item.content);
    if (text !== null) return text;
  }
  throw new HttpError(400, 'Write a message before running Oron.');
}

function forwardedProps(value: unknown): OronForwardedProps {
  if (!record(value) || typeof value.conversationId !== 'string' || !value.conversationId || value.conversationId.length > MAX_THREAD_ID || typeof value.attemptId !== 'string' || !ATTEMPT_ID.test(value.attemptId)) {
    throw new HttpError(400, 'Choose a conversation before running Oron.');
  }
  if (value.web !== undefined && typeof value.web !== 'boolean') throw new HttpError(400, 'Invalid public research setting.');
  if (value.sourceIds !== undefined && (!Array.isArray(value.sourceIds) || value.sourceIds.length > 200 || value.sourceIds.some(id => typeof id !== 'string' || !id || id.length > 200))) {
    throw new HttpError(400, 'Choose valid sources.');
  }
  return {
    conversationId: value.conversationId,
    attemptId: value.attemptId,
    ...(Array.isArray(value.sourceIds) ? { sourceIds: value.sourceIds as string[] } : {}),
    ...(typeof value.web === 'boolean' ? { web: value.web } : {}),
  };
}

function attemptRecordId(owner: string, attemptId: string) {
  return `agent-run:${encodeURIComponent(owner)}:${attemptId}`;
}

function readAttempt(value: unknown, conversationId: string, requestHash: string): AttemptRecord | null {
  if (!record(value) || value.conversationId !== conversationId || value.requestHash !== requestHash || (value.status !== 'pending' && value.status !== 'succeeded' && value.status !== 'failed') || typeof value.startedAt !== 'number') return null;
  if (value.status === 'succeeded' && (typeof value.messageId !== 'string' || typeof value.userMessageId !== 'string')) return null;
  return value as AttemptRecord;
}

async function requestHash(owner: string, message: string, props: OronForwardedProps) {
  const value = JSON.stringify({ owner, conversationId: props.conversationId, message, sourceIds: props.sourceIds ?? null, web: props.web === true });
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function claimAttempt(owner: string, conversationId: string, attemptId: string, fingerprint: string): Promise<AttemptClaim> {
  const id = attemptRecordId(owner, attemptId);
  const startedAt = Date.now();
  const inserted = await db().prepare('INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .bind(id, owner, ATTEMPT_KIND, JSON.stringify({ conversationId, requestHash: fingerprint, status: 'pending', startedAt }), startedAt, startedAt).run();
  if (inserted.meta.changes) return { kind: 'claimed' };
  const existing = readAttempt(await get(owner, ATTEMPT_KIND, id), conversationId, fingerprint);
  if (!existing) throw new HttpError(409, 'This agent attempt cannot be resumed. Send the message again.');
  return existing.status === 'pending' ? { kind: 'pending', record: existing } : { kind: existing.status, record: existing };
}

async function finishAttempt(owner: string, conversationId: string, attemptId: string, fingerprint: string, next: Omit<AttemptRecord, 'conversationId' | 'requestHash' | 'startedAt'>) {
  const id = attemptRecordId(owner, attemptId);
  const current = readAttempt(await get(owner, ATTEMPT_KIND, id), conversationId, fingerprint);
  if (!current || current.status !== 'pending') return false;
  const finishedAt = Date.now();
  const updated: AttemptRecord = { ...current, ...next, finishedAt };
  const result = await db().prepare("UPDATE records SET data=?,updated_at=? WHERE id=? AND owner=? AND kind=? AND json_extract(data,'$.status')='pending'")
    .bind(JSON.stringify(updated), finishedAt, id, owner, ATTEMPT_KIND).run();
  return Boolean(result.meta.changes);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function revisions(value: unknown): Array<{ id: string; revision?: number | string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => record(item) && typeof item.id === 'string' ? [{ id: item.id, ...(typeof item.revision === 'number' || typeof item.revision === 'string' ? { revision: item.revision } : {}) }] : []);
}

/** Reconstruct a terminal receipt from current owner-scoped records. This makes
 * replay subject to the same deletion and source-revocation boundaries as chat. */
async function receiptFor(owner: string, attempt: AttemptRecord): Promise<OronAgentReceipt | null> {
  if (!attempt.messageId || !attempt.userMessageId) return null;
  const [conversation, user, assistant] = await Promise.all([
    get(owner, 'conversation', attempt.conversationId),
    get(owner, 'message', attempt.userMessageId),
    get(owner, 'message', attempt.messageId),
  ]);
  if (!conversation || !user || !assistant || user.role !== 'user' || assistant.role !== 'assistant' || user.conversationId !== attempt.conversationId || assistant.conversationId !== attempt.conversationId) return null;

  const sourceRevisions = revisions(assistant.sourceRevisions);
  const sourceIds = [...new Set([...stringArray(assistant.sourceIds), ...sourceRevisions.map(ref => ref.id)])];
  const [sources, memories, wiki] = await Promise.all([
    Promise.all(sourceIds.map(id => get(owner, 'source', id))),
    Promise.all(stringArray(assistant.memoryIds).map(id => get(owner, 'memory', id))),
    Promise.all(stringArray(assistant.wikiIds).map(id => get(owner, 'wiki-page', id))),
  ]);
  if (sources.some((source, index) => !source || !isSourceEligible(source) || (() => {
    const saved = sourceRevisions.find(ref => ref.id === sourceIds[index]);
    return saved?.revision !== undefined && String(source.revision || source.syncedAt || source.updatedAt) !== String(saved.revision);
  })()) || memories.some(item => !item) || wiki.some(item => !item)) return null;
  try {
    return {
      messageId: attempt.messageId,
      userMessageId: attempt.userMessageId,
      conversationId: attempt.conversationId,
      createdAt: assistant.createdAt,
      reply: normalizeAssistantReply(assistant.content),
      actionIds: stringArray(assistant.actionIds),
      conversation: conversation as Conversation,
    };
  } catch {
    return null;
  }
}

function sse(event: RecordValue) {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function errorCode(error: unknown) {
  if (error instanceof HttpError) return `http_${error.status}`;
  return 'agent_failed';
}

function publicError(error: unknown) {
  return error instanceof HttpError ? error.message : 'Oron could not complete that run.';
}

function runtimeInfo() {
  return {
    version: '1.0.2',
    agents: {
      [ORON_AGENT_ID]: {
        name: ORON_AGENT_ID,
        description: 'Oron answers from the owner\'s authorised sources and current public research.',
        className: 'OronAgent',
        capabilities: { state: true },
      },
    },
    audioFileTranscriptionEnabled: false,
    mode: 'sse',
    threadEndpoints: { list: false, inspect: false, mutations: false, realtimeMetadata: false },
    suggestions: false,
    a2uiEnabled: false,
    openGenerativeUIEnabled: false,
    telemetryDisabled: true,
  };
}

/**
 * A Worker-safe AG-UI SSE endpoint. It deliberately mirrors the public
 * CopilotKit runtime routes without importing its Node-oriented server bundle.
 */
export async function handleCopilotGateway(request: Request, owner: string, path: string[]) {
  if (request.method === 'GET' && path.length === 1 && path[0] === 'info') return json(runtimeInfo());
  if (request.method !== 'POST' || path.length !== 3 || path[0] !== 'agent' || path[1] !== ORON_AGENT_ID || path[2] !== 'run') {
    throw new HttpError(404, 'Agent endpoint not found.');
  }

  const input = cleanInput(await jsonBody(request));
  const props = forwardedProps(input.forwardedProps);
  const message = lastUserText(input.messages);
  if (input.threadId !== props.conversationId) throw new HttpError(400, 'Agent thread and conversation must match.');
  const fingerprint = await requestHash(owner, message, props);
  const attempt = await claimAttempt(owner, props.conversationId, props.attemptId, fingerprint);

  const startedAt = Date.now();
  const run: OronAgentRun = { id: input.runId, conversationId: props.conversationId, status: 'running', stages: [], startedAt };
  let disconnected = request.signal.aborted;
  const markDisconnected = () => { disconnected = true; };
  request.signal.addEventListener('abort', markDisconnected, { once: true });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let activeStage: OronAgentStage | undefined;
      // `ask` only returns after its atomic conversation append. From that
      // point a failed attempt-marker write is an unknown outcome, never a
      // reason to allow another model call under a fresh retry.
      let persistenceMayHaveSucceeded = false;
      const emit = (event: RecordValue) => {
        if (disconnected) return false;
        try {
          controller.enqueue(encoder.encode(sse(event)));
          return true;
        } catch {
          // A reader can disappear while Oron's transactional write is still
          // running. Do not turn that unknown outcome into a terminal claim.
          disconnected = true;
          return false;
        }
      };
      const stage = (next: OronAgentStage) => {
        if (disconnected) return;
        if (activeStage === next) return;
        if (activeStage) emit({ type: 'STEP_FINISHED', stepName: activeStage, timestamp: Date.now() });
        activeStage = next;
        run.stage = next;
        run.stages.push(next);
        emit({ type: 'STEP_STARTED', stepName: next, timestamp: Date.now() });
        emit({ type: 'STATE_SNAPSHOT', snapshot: { run } satisfies OronAgentState, timestamp: Date.now() });
      };
      const fail = (code: string, message: string) => {
        if (activeStage) emit({ type: 'STEP_FINISHED', stepName: activeStage, timestamp: Date.now() });
        run.status = 'failed';
        run.finishedAt = Date.now();
        run.errorCode = code;
        emit({ type: 'STATE_SNAPSHOT', snapshot: { run } satisfies OronAgentState, timestamp: run.finishedAt });
        emit({ type: 'RUN_ERROR', message, code, timestamp: run.finishedAt });
      };
      try {
        emit({ type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId, timestamp: startedAt });
        emit({ type: 'STATE_SNAPSHOT', snapshot: { run } satisfies OronAgentState, timestamp: startedAt });
        if (attempt.kind === 'pending') {
          fail('attempt_pending', 'This request is still running. Check the conversation shortly.');
          return;
        }
        if (attempt.kind === 'failed') {
          fail('attempt_failed', 'The earlier request did not complete. Send the message again.');
          return;
        }
        if (attempt.kind === 'succeeded') {
          const receipt = await receiptFor(owner, attempt.record);
          if (!receipt) {
            fail('attempt_unavailable', 'The saved result is no longer available. Send the message again.');
            return;
          }
          run.status = 'succeeded';
          run.finishedAt = Date.now();
          emit({ type: 'STATE_SNAPSHOT', snapshot: { run, receipt } satisfies OronAgentState, timestamp: run.finishedAt });
          emit({ type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId, result: { messageId: receipt.messageId }, outcome: { type: 'success' }, timestamp: run.finishedAt });
          return;
        }
        const result = await ask(owner, message, props.sourceIds === undefined && props.web === true, props.sourceIds, props.conversationId, {
          onStage: value => { if (isOronAgentStage(value)) stage(value); },
        });
        persistenceMayHaveSucceeded = true;
        const receipt: OronAgentReceipt = {
          messageId: result.id,
          userMessageId: result.userId,
          conversationId: props.conversationId,
          createdAt: result.createdAt,
          reply: result.reply,
          actionIds: result.actionIds,
          conversation: result.conversation,
        };
        if (!await finishAttempt(owner, props.conversationId, props.attemptId, fingerprint, { status: 'succeeded', messageId: receipt.messageId, userMessageId: receipt.userMessageId })) {
          // The append has happened but its terminal marker is uncertain. Keep
          // the durable key pending so a transport retry cannot start a second
          // model run or append a duplicate answer.
          fail('attempt_pending', 'This request is still running. Check the conversation shortly.');
          return;
        }
        if (activeStage) emit({ type: 'STEP_FINISHED', stepName: activeStage, timestamp: Date.now() });
        run.status = 'succeeded';
        run.finishedAt = Date.now();
        const state: OronAgentState = {
          run,
          receipt,
        };
        emit({ type: 'STATE_SNAPSHOT', snapshot: state, timestamp: run.finishedAt });
        emit({ type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId, result: { messageId: result.id }, outcome: { type: 'success' }, timestamp: run.finishedAt });
      } catch (error) {
        const uncertain = attempt.kind === 'claimed' && (persistenceMayHaveSucceeded || !(error instanceof HttpError));
        if (uncertain) {
          if (!disconnected) fail('attempt_pending', 'This request is still running. Check the conversation shortly.');
          return;
        }
        if (attempt.kind === 'claimed') {
          try {
            if (!await finishAttempt(owner, props.conversationId, props.attemptId, fingerprint, { status: 'failed', errorCode: errorCode(error) })) {
              if (!disconnected) fail('attempt_pending', 'This request is still running. Check the conversation shortly.');
              return;
            }
          } catch {
            if (!disconnected) fail('attempt_pending', 'This request is still running. Check the conversation shortly.');
            return;
          }
        }
        // The client can no longer distinguish an interrupted response from a
        // completed atomic append, so emit no invented terminal state.
        if (disconnected) return;
        fail(errorCode(error), publicError(error));
      } finally {
        request.signal.removeEventListener('abort', markDisconnected);
        if (!disconnected) {
          try { controller.close(); } catch { /* Reader closed during final framing. */ }
        }
      }
    },
    cancel() { disconnected = true; },
  });
  return new Response(stream, { headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' } });
}
