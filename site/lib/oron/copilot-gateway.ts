import { ask } from './agent';
import { HttpError, jsonBody } from './auth';
import { admitTurn, continueTurn, requestFingerprint, turnAskOptions, TurnPrivacyChangedError, TurnUncertainError, type TurnReceipt } from './turns';
import {
  ORON_AGENT_ID,
  isOronAgentStage,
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
const ATTEMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
  if (value.retryFailed !== undefined && typeof value.retryFailed !== 'boolean') throw new HttpError(400, 'Invalid retry setting.');
  if (value.privacyRevision !== undefined && (typeof value.privacyRevision !== 'number' || !Number.isSafeInteger(value.privacyRevision) || value.privacyRevision < 0)) throw new HttpError(400, 'Invalid privacy revision.');
  if (value.sourceIds !== undefined && (!Array.isArray(value.sourceIds) || value.sourceIds.length > 200 || value.sourceIds.some(id => typeof id !== 'string' || !id || id.length > 200))) {
    throw new HttpError(400, 'Choose valid sources.');
  }
  return {
    conversationId: value.conversationId,
    attemptId: value.attemptId,
    ...(Array.isArray(value.sourceIds) ? { sourceIds: value.sourceIds as string[] } : {}),
    ...(typeof value.web === 'boolean' ? { web: value.web } : {}),
    ...(value.retryFailed === true ? { retryFailed: true } : {}),
    ...(typeof value.privacyRevision === 'number' ? { privacyRevision: value.privacyRevision } : {}),
  };
}

function requestHash(owner: string, message: string, props: OronForwardedProps) {
  // Shared with native chat so one stable key can move between transports.
  return requestFingerprint({ owner, conversationId: props.conversationId, message, sourceIds: props.sourceIds, web: props.web });
}

function sse(event: RecordValue) {
  return `data: ${JSON.stringify(event)}\n\n`;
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
  // Admission (and a changed-payload conflict) is decided before streaming.
  let turn: Awaited<ReturnType<typeof admitTurn>> | null = null;
  let privacyChanged = false;
  try {
    turn = await admitTurn({ owner, conversationId: props.conversationId, key: props.attemptId, requestHash: fingerprint, channel: 'agent', retryFailed: props.retryFailed === true, privacyRevision: props.privacyRevision });
  } catch (error) {
    // Reported in-stream so the browser keeps this key and asks the owner to review it.
    if (!(error instanceof TurnPrivacyChangedError)) throw error;
    privacyChanged = true;
  }

  const startedAt = Date.now();
  const run: OronAgentRun = { id: input.runId, conversationId: props.conversationId, status: 'running', stages: [], startedAt };
  let disconnected = request.signal.aborted;
  const markDisconnected = () => { disconnected = true; };
  request.signal.addEventListener('abort', markDisconnected, { once: true });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let activeStage: OronAgentStage | undefined;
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
        delete run.queuePosition;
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
      const succeed = (receipt: TurnReceipt) => {
        if (activeStage) emit({ type: 'STEP_FINISHED', stepName: activeStage, timestamp: Date.now() });
        run.status = 'succeeded';
        run.finishedAt = Date.now();
        emit({ type: 'STATE_SNAPSHOT', snapshot: { run, receipt } satisfies OronAgentState, timestamp: run.finishedAt });
        emit({ type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId, result: { messageId: receipt.messageId }, outcome: { type: 'success' }, timestamp: run.finishedAt });
      };
      try {
        emit({ type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId, timestamp: startedAt });
        emit({ type: 'STATE_SNAPSHOT', snapshot: { run } satisfies OronAgentState, timestamp: startedAt });
        if (privacyChanged || !turn) {
          fail('privacy_changed', new TurnPrivacyChangedError().message);
          return;
        }
        const outcome = await continueTurn(turn, claimed => ask(owner, message, props.sourceIds === undefined && props.web === true, props.sourceIds, props.conversationId, turnAskOptions(owner, claimed, {
          ownerWebChat:true,
          onStage: (value: OronAgentStage) => { if (isOronAgentStage(value)) stage(value); },
        })), {
          signal: request.signal,
          // An honest queue snapshot: admitted durably, waiting for an earlier turn.
          onWaiting: position => { run.queuePosition = position; emit({ type: 'STATE_SNAPSHOT', snapshot: { run } satisfies OronAgentState, timestamp: Date.now() }); },
        });
        if (outcome.kind === 'completed') {
          const result = outcome.result;
          succeed({ messageId: result.id, userMessageId: result.userId, conversationId: props.conversationId, createdAt: result.createdAt, reply: result.reply, actionIds: result.actionIds, ...('venueResearch' in result ? {venueResearch:result.venueResearch as TurnReceipt['venueResearch']} : {}), conversation: outcome.conversation, privacyRevision: outcome.privacyRevision });
        } else if (outcome.kind === 'replayed') succeed(outcome.receipt);
        else if (outcome.kind === 'queued') fail('attempt_queued', 'An earlier message in this conversation is still running. This message is queued and will be retried.');
        else if (outcome.kind === 'pending') fail('attempt_pending', 'This request is still running. Check the conversation shortly.');
        else if (outcome.kind === 'failed') fail('attempt_failed', 'The earlier request did not complete. Send the message again.');
        else if (outcome.kind === 'unknown') fail('attempt_unknown', new TurnUncertainError().message);
        else fail('attempt_unavailable', 'The saved result is no longer available. Send the message again.');
      } catch (error) {
        // The client can no longer distinguish an interrupted response from a
        // completed atomic append, so emit no invented terminal state.
        if (disconnected) return;
        if (error instanceof TurnUncertainError) fail('attempt_unknown', error.message);
        else fail(error instanceof HttpError ? `http_${error.status}` : 'agent_failed', publicError(error));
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
