import test from 'node:test';
import assert from 'node:assert/strict';
import {createLatencyTrace, synthesisReasoning, modelUsageCounters, modelCacheKey} from '../lib/oron/latency.ts';

test('request diagnostics measure overlapping work without adding it to wall time', async () => {
  let now = 0;
  const trace = createLatencyTrace(() => now);
  await trace.measure('workspace_read', async () => {
    now = 2;
    await trace.measure('document_retrieval', async () => { now = 7; });
    now = 9;
  });
  trace.add('gmail_search', Number.NaN);
  trace.add('gmail_search', -1);
  assert.deepEqual(trace.snapshot(), {totalMs: 9, phaseTimings: {document_retrieval: 5, workspace_read: 9}});
});

test('a failed phase is timed and its original error is preserved', async () => {
  let now = 0;
  const trace = createLatencyTrace(() => now);
  const error = new Error('fixture');
  await assert.rejects(trace.measure('synthesis', async () => { now = 12; throw error; }), value => value === error);
  assert.deepEqual(trace.snapshot(), {totalMs: 12, phaseTimings: {synthesis: 12}});
});

test('fast routes use low effort only for documented compatible model IDs', () => {
  assert.deepEqual(synthesisReasoning('gpt-6-luna', 'fast'), {reasoning: {effort: 'low'}});
  assert.deepEqual(synthesisReasoning('gpt-6-sol', 'standard'), {reasoning: {effort: 'medium'}});
  assert.deepEqual(synthesisReasoning('gpt-6-astra', 'reasoning'), {reasoning: {effort: 'high'}});
  assert.deepEqual(synthesisReasoning('gpt-6.1-sol-2026-10-01', 'fast'), {reasoning: {effort: 'low'}});
  assert.deepEqual(synthesisReasoning('custom-model', 'fast'), {});
  assert.deepEqual(synthesisReasoning('gpt-4.1', 'fast'), {});
});

test('model counters expose only known valid token counts and cache keys separate owners', async () => {
  assert.deepEqual(modelUsageCounters({input_tokens: 100, output_tokens: 5, input_tokens_details: {cached_tokens: 0, cache_write_tokens: 40}, output_tokens_details: {reasoning_tokens: 2}, prompt: 'PRIVATE'}), {inputTokens: 100, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 40, reasoningTokens: 2});
  assert.deepEqual(modelUsageCounters({input_tokens: -1, output_tokens: '5', input_tokens_details: {cached_tokens: Number.NaN}}), {});
  const key = await modelCacheKey('private-owner');
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.ok(key.length<=64);
  assert.equal(key, await modelCacheKey('private-owner'));
  assert.notEqual(key, await modelCacheKey('another-owner'));
});
