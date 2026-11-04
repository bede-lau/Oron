import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOpenAIAgentsApi, type AgentSessionEvent } from '../lib/oron/openai-agents-api.ts';
import { OpenAIApiError } from '../lib/oron/openai-api-errors.ts';

function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
}

test('Agents API sends documented beta headers and idempotent function results', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const api = createOpenAIAgentsApi({ apiKey: 'runtime-key', fetcher: (async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return json({ accepted: true });
  }) as typeof fetch });
  await api.submitMessage('sess/1', 'continue', 'msg-key-1');
  await api.returnFunctionResult('sess/1', { type: 'function_call', turn_id: 'turn-1', call_id: 'call-1', name: 'lookup', arguments: { id: 7 } }, { success: true, output: '{"ok":true}' }, 'tool-key-1');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/agents/sessions/sess%2F1/events');
  assert.equal(new Headers(calls[0].init.headers).get('openai-beta'), 'agents=v1');
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), 'Bearer runtime-key');
  assert.equal(new Headers(calls[0].init.headers).get('idempotency-key'), 'msg-key-1');
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { events: [{ type: 'agent.session.input.tool_result', turn_id: 'turn-1', call_id: 'call-1', success: true, output: '{"ok":true}' }] });
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), 'Bearer runtime-key');
  assert.equal(JSON.stringify(calls.map(item => JSON.parse(String(item.init.body)))).includes('runtime-key'), false);
});

test('Agents create-and-run consumes the initial SSE, captures session ID and returns function results before root completion', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const session = { id: 'sess-created-1', status: 'requires_action', required_actions: [{ type: 'function_call', turn_id: 'turn-1', call_id: 'call-1', name: 'check_calendar_day', arguments: { date: '2026-12-03' } }] };
  const frames = [
    { type: 'agent.session.created', event_id: 'evt-1', session: { id: session.id, status: 'in_progress', required_actions: [] } },
    { type: 'agent.session.requires_action', event_id: 'evt-2', session },
    { type: 'agent.session.turn.completed', event_id: 'evt-3', session_id: session.id, turn: { subagent_id: null } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
  const api = createOpenAIAgentsApi({ apiKey: 'runtime-key', fetcher: (async (input, init = {}) => {
    const url = String(input); calls.push({ url, init });
    if (url.endsWith('/sessions')) return new Response(frames, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    return json({ accepted: true });
  }) as typeof fetch });
  const observed: string[] = [];
  const result = await api.createAndRunSession({ agent: { model: 'gpt-6-luna', instructions: 'Check the requested event date and title.' }, environment: { type: 'none' }, input: 'Invite me to dinner Thursday.', stream: true }, {
    idempotencyKey: 'create-key-1',
    timeoutMs: 5000,
    onEvent: event => { observed.push(event.type); },
    handleFunctionCall: async (action, actionSession) => {
      assert.equal(actionSession.id, session.id);
      assert.equal(action.name, 'check_calendar_day');
      assert.deepEqual(action.arguments, { date: '2026-12-03' });
      return { success: true, output: JSON.stringify({ available: true }) };
    },
  });
  assert.equal(result.session.id, session.id);
  assert.equal(result.completion.type, 'agent.session.turn.completed');
  assert.deepEqual(observed, ['agent.session.created', 'agent.session.requires_action', 'agent.session.turn.completed']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/agents/sessions');
  assert.equal(JSON.parse(String(calls[0].init.body)).stream, true);
  assert.equal(new Headers(calls[0].init.headers).get('idempotency-key'), 'create-key-1');
  assert.equal(calls[1].url, `https://api.openai.com/v1/agents/sessions/${session.id}/events`);
  assert.equal(new Headers(calls[1].init.headers).get('idempotency-key'), `agent:${session.id}:turn-1:call-1`);
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { events: [{ type: 'agent.session.input.tool_result', turn_id: 'turn-1', call_id: 'call-1', success: true, output: '{"available":true}' }] });
});

test('Agents createSession refuses stream mode rather than decoding SSE as JSON', async () => {
  let calls = 0;
  const api = createOpenAIAgentsApi({ apiKey: 'key', fetcher: (async () => { calls++; return json({ id: 'should-not-be-called' }); }) as typeof fetch });
  assert.throws(() => api.createSession({ agent: { model: 'gpt-6-luna' }, input: 'hi', stream: true }), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'protocol' && /createAndRunSession/.test(error.message));
  assert.equal(calls, 0);
});

test('Agents create-and-run aborts and cancels a stream that exceeds its bounded deadline', async () => {
  let requestSignal: AbortSignal | undefined;
  const api = createOpenAIAgentsApi({ apiKey: 'key', fetcher: (async (_input, init = {}) => {
    requestSignal = init.signal as AbortSignal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'agent.session.created', session: { id: 'sess-timeout', required_actions: [] } })}\n\n`));
        requestSignal?.addEventListener('abort', () => controller.error(requestSignal?.reason), { once: true });
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch });
  await assert.rejects(api.createAndRunSession({ agent: { model: 'gpt-6-luna' }, environment: { type: 'none' }, input: 'long-running task' }, { timeoutMs: 5 }), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'timeout');
  assert.equal(requestSignal?.aborted, true);
});

test('Agents follow-up turn stream has a bounded timeout', async () => {
  let requestSignal: AbortSignal | undefined;
  const api = createOpenAIAgentsApi({ apiKey: 'key', fetcher: (async (_input, init = {}) => {
    requestSignal = init.signal as AbortSignal;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { requestSignal?.addEventListener('abort', () => controller.error(requestSignal?.reason), { once: true }); } });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch });
  await assert.rejects(api.runTurn('sess-follow-up', undefined, undefined, 5), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'timeout');
  assert.equal(requestSignal?.aborted, true);
});

test('Agents turn waits through idle and subagent completion, then resolves only root completion', async () => {
  const events: AgentSessionEvent[] = [
    { type: 'agent.session.idle' },
    { type: 'agent.session.turn.completed', turn: { subagent_id: 'sub-1' } },
    { type: 'agent.session.turn.completed', turn: { subagent_id: null } },
  ];
  const stream = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
  const api = createOpenAIAgentsApi({ apiKey: 'key', fetcher: (async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } })) as typeof fetch });
  const received: string[] = [];
  const result = await api.runTurn('sess-1', event => { received.push(event.type); });
  assert.equal(result.type, 'agent.session.turn.completed');
  assert.deepEqual(received, events.map(event => event.type));
});

test('Agents turn reports root failures and premature stream closure instead of false success', async () => {
  const makeApi = (events: AgentSessionEvent[]) => createOpenAIAgentsApi({ apiKey: 'key', fetcher: (async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })) as typeof fetch });
  await assert.rejects(makeApi([{ type: 'agent.session.turn.failed', turn: { subagent_id: null, error: { message: 'tool failed' } } }]).runTurn('sess-1'), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'lifecycle' && error.details.eventType === 'agent.session.turn.failed');
  await assert.rejects(makeApi([{ type: 'agent.session.idle' }]).runTurn('sess-1'), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'lifecycle' && /stream closed/.test(error.message));
  await assert.rejects(makeApi([{ type: 'agent.session.turn.completed' }]).runTurn('sess-1'), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'lifecycle' && /stream closed/.test(error.message));
});

test('Agents API preserves HTTP failure metadata and never retries mutations', async () => {
  let calls = 0;
  const api = createOpenAIAgentsApi({ apiKey: 'key', fetcher: (async () => { calls++; return json({ error: { message: 'busy', code: 'rate_limit_exceeded' } }, 429, { 'retry-after': '2', 'x-request-id': 'req-1' }); }) as typeof fetch });
  await assert.rejects(api.submitMessage('sess-1', 'hello', 'msg-key'), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'http' && error.details.status === 429 && error.details.code === 'rate_limit_exceeded' && error.details.requestId === 'req-1' && error.details.retryAfterMs === 2000);
  assert.equal(calls, 1);
});
