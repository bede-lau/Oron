import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOpenAIDecisionsApi, type DecisionQuestion } from '../lib/oron/openai-decisions-api.ts';
import { isOpenAIApiKeyConfigured, OpenAIApiError } from '../lib/oron/openai-api-errors.ts';

function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
}

test('Decisions API sends supported model, typed questions and prompt cache options', async () => {
  let call: { url: string; init: RequestInit } | undefined;
  const api = createOpenAIDecisionsApi({ apiKey: 'runtime-key', fetcher: (async (input, init = {}) => {
    call = { url: String(input), init };
    return json({ model: 'gpt-6-luna', answers: [
      { type: 'predicate', name: 'is_event', probability: 0.91 },
      { type: 'choice', name: 'intent', choice: 'schedule', confidence: 0.88, probabilities: [{ value: 'schedule', probability: 0.88 }, { value: 'other', probability: 0.12 }] },
      { type: 'score', name: 'urgency', score: 1.2, confidence: 0.7, probabilities: [{ value: 1, label: 'normal', probability: 0.8 }] },
      { type: 'refusal', name: 'private_request' },
    ], usage: { input_tokens: 9, output_tokens: 0 } });
  }) as typeof fetch });
  const questions: DecisionQuestion[] = [
    { type: 'predicate', name: 'is_event', instructions: 'Is the request an event invitation?' },
    { type: 'choice', name: 'intent', instructions: 'Choose intent.', choices: [{ value: 'schedule' }, { value: 'other' }] },
    { type: 'score', name: 'urgency', instructions: 'Score urgency.', levels: [{ label: 'low' }, { label: 'normal' }, { label: 'high' }] },
    { type: 'predicate', name: 'private_request', instructions: 'Does this ask for private data?' },
  ];
  const result = await api.createDecision({ input: 'Please come to dinner Friday.', questions, promptCacheKey: 'chat-1', promptCacheOptions: { mode: 'explicit', ttl: '1h' } });
  assert.equal(call?.url, 'https://api.openai.com/v1/decisions');
  assert.equal(new Headers(call?.init.headers).get('authorization'), 'Bearer runtime-key');
  assert.deepEqual(JSON.parse(String(call?.init.body)), { model: 'gpt-6-luna', input: 'Please come to dinner Friday.', questions, prompt_cache_key: 'chat-1', prompt_cache_options: { mode: 'explicit', ttl: '1h' } });
  assert.deepEqual(result.answers.map(answer => answer.type), ['predicate', 'choice', 'score', 'refusal']);
  assert.equal(result.answers[0].type === 'predicate' && result.answers[0].probability, 0.91);
  assert.equal(result.answers[1].type === 'choice' && result.answers[1].choice, 'schedule');
  assert.equal(result.answers[2].type === 'score' && result.answers[2].score, 1.2);
  assert.deepEqual(result.usage, { input_tokens: 9, output_tokens: 0 });
});

test('Decisions API accepts image and JSON input parts and rejects invalid question counts before fetching', async () => {
  let calls = 0;
  const api = createOpenAIDecisionsApi({ apiKey: 'key', fetcher: (async () => { calls++; return json({ model: 'gpt-6-luna', answers: [{ type: 'predicate', name: 'ok', probability: 0.5 }] }); }) as typeof fetch });
  await api.createDecision({ input: [{ role: 'user', content: [{ type: 'input_text', text: 'What is in this image?' }, { type: 'input_image', image_url: 'https://example.test/image.png' }, { type: 'input_json', data: { event: true } }] }], questions: [{ type: 'predicate', name: 'ok', instructions: 'Is the event supported?' }] });
  assert.equal(calls, 1);
  await assert.rejects(api.createDecision({ input: 'x', questions: [] }), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'protocol');
  assert.equal(calls, 1);
});

test('Decisions API rejects untyped, mismatched and out-of-rubric responses', async () => {
  const responses = [
    { model: 'gpt-6-luna', answers: [] },
    { model: 'gpt-6-luna', answers: [{ type: 'choice', name: 'q', choice: 'nope', confidence: 1 }] },
    { model: 'gpt-6-luna', answers: [{ type: 'score', name: 'q', score: 2, confidence: 1 }] },
    { model: 'gpt-6-astra', answers: [{ type: 'predicate', name: 'q', probability: 0.5 }] },
  ];
  for (const body of responses) {
    const api = createOpenAIDecisionsApi({ apiKey: 'key', fetcher: (async () => json(body)) as typeof fetch });
    await assert.rejects(api.createDecision({ input: 'x', questions: [{ type: 'choice', name: 'q', instructions: 'Pick.', choices: [{ value: 'yes' }] }] }), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'protocol');
  }
});

test('Decisions API surfaces rate limit metadata and does not silently retry or fall back', async () => {
  let calls = 0;
  const api = createOpenAIDecisionsApi({ apiKey: 'key', fetcher: (async () => { calls++; return json({ error: { message: 'too many requests', code: 'rate_limit_exceeded' } }, 429, { 'retry-after': '1', 'x-request-id': 'dec-1' }); }) as typeof fetch });
  await assert.rejects(api.createDecision({ input: 'x', questions: [{ type: 'predicate', instructions: 'Is this true?' }] }), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'http' && error.details.status === 429 && error.details.retryAfterMs === 1000 && error.details.requestId === 'dec-1');
  assert.equal(calls, 1);
});

test('API key availability is a local configured-key check and missing credentials fail explicitly', () => {
  assert.equal(isOpenAIApiKeyConfigured(' runtime-configured-key '), true);
  assert.equal(isOpenAIApiKeyConfigured('   '), false);
  assert.equal(isOpenAIApiKeyConfigured(undefined), false);
  assert.throws(() => createOpenAIDecisionsApi({ apiKey: '' }), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'unavailable');
});

test('Decisions request deadlines surface as explicit timeout errors', async () => {
  const api = createOpenAIDecisionsApi({ apiKey: 'key', timeoutMs: 2, fetcher: (async (_input, init = {}) => new Promise<Response>((_resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  })) as typeof fetch });
  await assert.rejects(api.createDecision({ input: 'x', questions: [{ type: 'predicate', instructions: 'Is this true?' }] }), (error: unknown) => error instanceof OpenAIApiError && error.kind === 'timeout');
});
