import { fetchOpenAI } from './openai-runtime-fetch';
import {
  assertRecord,
  OpenAIApiError,
  parseOpenAIError,
  requestSignal,
  requiredApiKey,
  toOpenAIApiError,
  type OpenAIApiClientOptions,
} from './openai-api-errors.ts';

const API_ROOT = 'https://api.openai.com/v1/agents';
const DEFAULT_TIMEOUT_MS = 30_000;

export type AgentSession = Record<string, unknown> & { id: string; status?: string; required_actions?: unknown[] };
export type AgentSessionEvent = Record<string, unknown> & { type: string };
export type AgentFunctionAction = {
  type: 'function_call'; turn_id: string; call_id: string; name: string; arguments: unknown;
};
export type AgentFunctionResult = { success: true; output: string | Array<Record<string, unknown>> } | { success: false; error: string };
export type AgentEventInput = Record<string, unknown> & { type: string };
export type AgentFunctionHandler = (action: AgentFunctionAction, session: AgentSession, signal: AbortSignal) => Promise<AgentFunctionResult>;
export type CreateAndRunOptions = {
  signal?: AbortSignal;
  idempotencyKey?: string;
  /** Maximum wall time for the initial streamed turn, including required-action handling. */
  timeoutMs?: number;
  onEvent?: (event: AgentSessionEvent, signal: AbortSignal) => void | Promise<void>;
  handleFunctionCall?: AgentFunctionHandler;
};
export type AgentSessionRunResult = { session: AgentSession; completion: AgentSessionEvent };

export type CreateSessionRequest = Record<string, unknown> & {
  agent?: Record<string, unknown>;
  environment?: Record<string, unknown>;
  input?: string | Array<Record<string, unknown>>;
  stream?: boolean;
};

function safeId(id: string, label: string): string {
  if (!id.trim() || id.length > 256) throw new OpenAIApiError(`Invalid ${label}.`, 'protocol');
  return encodeURIComponent(id);
}

function rootTurn(event: AgentSessionEvent): boolean {
  const turn = event.turn;
  return !!turn && typeof turn === 'object' && (turn as Record<string, unknown>).subagent_id === null;
}

function lifecycleFailure(event: AgentSessionEvent): OpenAIApiError | null {
  if (event.type === 'error') {
    const error = event.error && typeof event.error === 'object' ? event.error as Record<string, unknown> : {};
    return new OpenAIApiError(typeof error.message === 'string' ? error.message : 'Agents API stream reported an error.', 'lifecycle', { eventType: event.type, code: typeof error.code === 'string' ? error.code : undefined });
  }
  if (event.type === 'agent.session.failed' || event.type === 'agent.session.environment.failed') {
    return new OpenAIApiError(`Agents API lifecycle failed: ${event.type}.`, 'lifecycle', { eventType: event.type });
  }
  if ((event.type === 'agent.session.turn.failed' || event.type === 'agent.session.turn.cancelled') && rootTurn(event)) {
    const turn = event.turn && typeof event.turn === 'object' ? event.turn as Record<string, unknown> : {};
    const detail = turn.error && typeof turn.error === 'object' && typeof (turn.error as Record<string, unknown>).message === 'string'
      ? ` ${(turn.error as Record<string, unknown>).message}` : '';
    return new OpenAIApiError(`Agents API root turn ${event.type.endsWith('cancelled') ? 'was cancelled' : 'failed'}.${detail}`, 'lifecycle', { eventType: event.type });
  }
  return null;
}

function parseSession(value: unknown): AgentSession {
  const session = assertRecord(value, 'agent session');
  if (typeof session.id !== 'string' || !session.id) throw new OpenAIApiError('Agents API returned a session without an ID.', 'protocol');
  return session as AgentSession;
}

async function* readEventStream(response: Response): AsyncGenerator<AgentSessionEvent> {
  if (!response.body) throw new OpenAIApiError('Agents API returned no event stream.', 'protocol');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let boundary: number;
      while ((boundary = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const frame = buffer.slice(0, boundary);
        const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] ?? '\n\n';
        buffer = buffer.slice(boundary + separator.length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (!data || data === '[DONE]') continue;
        let value: unknown;
        try { value = JSON.parse(data); }
        catch (error) { throw new OpenAIApiError('Agents API stream contained invalid JSON.', 'protocol', {}, { cause: error }); }
        const event = assertRecord(value, 'event') as AgentSessionEvent;
        if (typeof event.type !== 'string') throw new OpenAIApiError('Agents API event is missing its type.', 'protocol');
        yield event;
      }
      if (done) break;
    }
  } catch (error) {
    if (error instanceof OpenAIApiError) throw error;
    throw toOpenAIApiError(error);
  } finally { await reader.cancel().catch(() => undefined); }
}

function requiredFunctionActions(session: AgentSession): AgentFunctionAction[] {
  if (!Array.isArray(session.required_actions)) return [];
  return session.required_actions.filter((action): action is AgentFunctionAction => {
    if (!action || typeof action !== 'object') return false;
    const item = action as Record<string, unknown>;
    return item.type === 'function_call' && typeof item.turn_id === 'string' && typeof item.call_id === 'string' && typeof item.name === 'string';
  });
}

function waitForAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function createOpenAIAgentsApi(options: OpenAIApiClientOptions) {
  const apiKey = requiredApiKey(options.apiKey);
  const fetcher = options.fetcher ?? fetchOpenAI;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request(path: string, init: RequestInit = {}, idempotencyKey?: string): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${apiKey}`);
    headers.set('openai-beta', 'agents=v1');
    if (init.body !== undefined) headers.set('content-type', 'application/json');
    if (idempotencyKey) headers.set('idempotency-key', idempotencyKey);
    try {
      const response = await fetcher(`${API_ROOT}${path}`, {
        ...init,
        headers,
        redirect: 'manual',
        signal: requestSignal(timeoutMs, init.signal ?? undefined),
      });
      if (!response.ok) throw await parseOpenAIError(response);
      return response;
    } catch (error) {
      throw toOpenAIApiError(error);
    }
  }

  async function json<T>(path: string, init: RequestInit = {}, idempotencyKey?: string): Promise<T> {
    const response = await request(path, init, idempotencyKey);
    try { return await response.json() as T; }
    catch (error) { throw new OpenAIApiError('OpenAI returned an invalid JSON response.', 'protocol', {}, { cause: error }); }
  }

  async function sendEvents(sessionId: string, events: AgentEventInput[], idempotencyKey?: string, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
    if (!Array.isArray(events) || events.length === 0) throw new OpenAIApiError('At least one Agents API event is required.', 'protocol');
    const response = await request(`/sessions/${safeId(sessionId, 'session ID')}/events`, {
      method: 'POST', body: JSON.stringify({ events }), signal,
    }, idempotencyKey);
    if (response.status === 204 || response.headers.get('content-length') === '0') return undefined;
    try { return await response.json() as Record<string, unknown>; }
    catch { return undefined; }
  }

  async function openStream(path: string, init: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
    let response: Response;
    try {
      const headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${apiKey}`);
      headers.set('openai-beta', 'agents=v1');
      headers.set('accept', 'text/event-stream');
      if (init.body !== undefined) headers.set('content-type', 'application/json');
      response = await fetcher(`${API_ROOT}${path}`, {
        ...init, headers,
        redirect: 'manual', signal: requestSignal(timeoutMs, init.signal ?? undefined),
      });
      if (!response.ok) throw await parseOpenAIError(response);
      const contentType = response.headers.get('content-type');
      if (contentType && !contentType.toLowerCase().includes('text/event-stream')) {
        throw new OpenAIApiError('Agents API did not return a server-sent event stream.', 'protocol');
      }
      return response;
    } catch (error) { throw toOpenAIApiError(error); }
  }

  async function* streamEvents(sessionId: string, signal?: AbortSignal, timeoutMs = DEFAULT_TIMEOUT_MS): AsyncGenerator<AgentSessionEvent> {
    const response = await openStream(`/sessions/${safeId(sessionId, 'session ID')}/events`, {
      method: 'GET', headers: {
          authorization: `Bearer ${apiKey}`,
          'openai-beta': 'agents=v1',
          accept: 'text/event-stream',
        }, signal,
    }, timeoutMs);
    yield* readEventStream(response);
  }

  return {
    createSession(body: CreateSessionRequest, idempotencyKey?: string) {
      if (body.stream) throw new OpenAIApiError('Use createAndRunSession() when stream is true so the initial turn events are consumed.', 'protocol');
      return json<AgentSession>('/sessions', { method: 'POST', body: JSON.stringify(body) }, idempotencyKey).then(parseSession);
    },
    /** Creates and consumes the initial turn on the same stream. A function handler returns tool results while the turn is waiting. */
    async createAndRunSession(body: CreateSessionRequest, runOptions: CreateAndRunOptions = {}): Promise<AgentSessionRunResult> {
      if (body.input === undefined) throw new OpenAIApiError('Initial input is required when streaming a new Agents API session.', 'protocol');
      const timeoutMs = runOptions.timeoutMs ?? timeoutMsDefault();
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new OpenAIApiError('A positive Agents API stream timeout is required.', 'protocol');
      const localController = new AbortController();
      const deadline = AbortSignal.timeout(timeoutMs);
      const signals = [localController.signal, deadline];
      if (runOptions.signal) signals.push(runOptions.signal);
      const signal = AbortSignal.any(signals);
      let session: AgentSession | undefined;
      try {
        const response = await openStream('/sessions', {
          method: 'POST',
          headers: runOptions.idempotencyKey ? { 'idempotency-key': runOptions.idempotencyKey } : undefined,
          body: JSON.stringify({ ...body, stream: true }),
          signal,
        }, timeoutMs);
        for await (const event of readEventStream(response)) {
          if (event.session && typeof event.session === 'object' && 'id' in event.session) session = parseSession(event.session);
          if (runOptions.onEvent) await waitForAbort(Promise.resolve(runOptions.onEvent(event, signal)), signal);
          const failure = lifecycleFailure(event);
          if (failure) throw failure;
          if (event.type === 'agent.session.requires_action') {
            if (!session) throw new OpenAIApiError('Agents API requested an action before providing the session ID.', 'protocol');
            const actions = requiredFunctionActions(session);
            if (!actions.length) throw new OpenAIApiError('Agents API requires an unsupported or malformed action.', 'lifecycle', { eventType: event.type });
            if (!runOptions.handleFunctionCall) throw new OpenAIApiError('Agents API requires a function handler to continue the streamed turn.', 'lifecycle', { eventType: event.type });
            for (const action of actions) {
              const result = await waitForAbort(runOptions.handleFunctionCall(action, session, signal), signal);
              const idempotencyKey = `agent:${session.id}:${action.turn_id}:${action.call_id}`;
              await sendEvents(session.id, [{ type: 'agent.session.input.tool_result', turn_id: action.turn_id, call_id: action.call_id, ...result }], idempotencyKey, signal);
            }
          }
          if (event.type === 'agent.session.turn.completed' && rootTurn(event)) {
            if (!session) throw new OpenAIApiError('Agents API completed the initial turn without providing the session ID.', 'protocol');
            return { session, completion: event };
          }
        }
        throw new OpenAIApiError(session ? 'Agents API stream ended before the initial root turn completed.' : 'Agents API stream ended before a session ID was received.', 'lifecycle');
      } catch (error) { throw toOpenAIApiError(error); }
      finally { localController.abort(); }
    },
    getSession(sessionId: string) {
      return json<AgentSession>(`/sessions/${safeId(sessionId, 'session ID')}`);
    },
    deleteSession(sessionId: string, idempotencyKey?: string) {
      return json<Record<string, unknown>>(`/sessions/${safeId(sessionId, 'session ID')}`, { method: 'DELETE' }, idempotencyKey);
    },
    listItems(sessionId: string, options: { after?: string; limit?: number; order?: 'asc' | 'desc' } = {}) {
      const query = new URLSearchParams();
      if (options.after) query.set('after', options.after);
      if (options.limit !== undefined) query.set('limit', String(options.limit));
      if (options.order) query.set('order', options.order);
      return json<Record<string, unknown>>(`/sessions/${safeId(sessionId, 'session ID')}/items${query.size ? `?${query}` : ''}`);
    },
    sendEvents,
    submitMessage(sessionId: string, text: string, idempotencyKey: string) {
      if (!idempotencyKey.trim()) throw new OpenAIApiError('An idempotency key is required for a message submission.', 'protocol');
      return sendEvents(sessionId, [{ type: 'agent.session.input.message', input: [{ role: 'user', content: [{ type: 'input_text', text }] }] }], idempotencyKey);
    },
    cancelTurn(sessionId: string, idempotencyKey?: string) {
      return sendEvents(sessionId, [{ type: 'agent.session.input.cancel' }], idempotencyKey);
    },
    returnFunctionResult(sessionId: string, action: AgentFunctionAction, result: AgentFunctionResult, idempotencyKey: string, signal?: AbortSignal) {
      if (action.type !== 'function_call' || !action.turn_id || !action.call_id || !action.name) {
        throw new OpenAIApiError('A pending function action with turn_id, call_id, and name is required.', 'protocol');
      }
      if (!idempotencyKey.trim()) throw new OpenAIApiError('An idempotency key is required for a function result.', 'protocol');
      const event: AgentEventInput = {
        type: 'agent.session.input.tool_result',
        turn_id: action.turn_id,
        call_id: action.call_id,
        ...result,
      };
      return sendEvents(sessionId, [event], idempotencyKey, signal);
    },
    streamEvents,
    /** Consumes one root turn. `idle` is progress, never success; required actions are passed to onEvent. */
    async runTurn(sessionId: string, onEvent?: (event: AgentSessionEvent, signal: AbortSignal) => void | Promise<void>, signal?: AbortSignal, timeoutMs = timeoutMsDefault()) {
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new OpenAIApiError('A positive Agents API stream timeout is required.', 'protocol');
      const localController = new AbortController();
      const deadline = AbortSignal.timeout(timeoutMs);
      const signals = [localController.signal, deadline];
      if (signal) signals.push(signal);
      const boundedSignal = AbortSignal.any(signals);
      try {
        for await (const event of streamEvents(sessionId, boundedSignal, timeoutMs)) {
          if (onEvent) await waitForAbort(Promise.resolve(onEvent(event, boundedSignal)), boundedSignal);
          const failure = lifecycleFailure(event);
          if (failure) throw failure;
          if (event.type === 'agent.session.turn.completed' && rootTurn(event)) return event;
        }
        throw new OpenAIApiError('Agents API stream closed before the root turn completed; retrieve session state before deciding whether to retry.', 'lifecycle');
      } finally { localController.abort(); }
    },
  };
}

function timeoutMsDefault() { return DEFAULT_TIMEOUT_MS; }

export type OpenAIAgentsApi = ReturnType<typeof createOpenAIAgentsApi>;
