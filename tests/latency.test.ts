import test from 'node:test';
import assert from 'node:assert/strict';
import {createLatencyTrace, synthesisReasoning, directSourceServiceTier, modelServiceTierCounters, modelUsageCounters, addModelUsageCounters, modelCacheKey} from '../lib/oron/latency.ts';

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

test('direct source Fast tier is opt-in and gated to supported model IDs', () => {
  assert.deepEqual(directSourceServiceTier('gpt-6-luna', undefined, true), {});
  assert.deepEqual(directSourceServiceTier('gpt-6-sol', 'default', true), {});
  assert.deepEqual(directSourceServiceTier('gpt-6-luna', 'fast', false), {});
  assert.deepEqual(directSourceServiceTier('gpt-4.1', 'fast', true), {});
  assert.deepEqual(directSourceServiceTier('custom-model', 'fast', true), {});
  assert.deepEqual(directSourceServiceTier('gpt-6-sol-2026-10-01', 'fast', true), {service_tier: 'fast'});
  assert.deepEqual(directSourceServiceTier('gpt-6-luna', 'fast', true), {service_tier: 'fast'});
  assert.throws(() => directSourceServiceTier('gpt-6-luna', 'priority', true), TypeError);
  assert.throws(() => directSourceServiceTier('gpt-6-luna', 'FAST', false), TypeError);
});

test('Fast service-tier counters are numeric-only and record what actually served', () => {
  assert.deepEqual(modelServiceTierCounters(true, {service_tier: 'fast', input: 'PRIVATE'}), {fastTierRequested: 1, fastTierServed: 1});
  assert.deepEqual(modelServiceTierCounters(true, {service_tier: 'priority'}), {fastTierRequested: 1, fastTierServed: 1});
  assert.deepEqual(modelServiceTierCounters(true, {service_tier: 'default'}), {fastTierRequested: 1, fastTierServed: 0});
  assert.deepEqual(modelServiceTierCounters(false, null), {fastTierRequested: 0, fastTierServed: 0});
  assert.ok(Object.values(modelServiceTierCounters(true, {service_tier: 'fast', prompt: 'PRIVATE'})).every(value => typeof value === 'number'));
});

test('model counters expose only known valid token counts and cache keys separate owners', async () => {
  assert.deepEqual(modelUsageCounters({input_tokens: 100, output_tokens: 5, input_tokens_details: {cached_tokens: 0, cache_write_tokens: 40}, output_tokens_details: {reasoning_tokens: 2}, prompt: 'PRIVATE'}), {inputTokens: 100, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 40, reasoningTokens: 2});
  assert.deepEqual(modelUsageCounters({input_tokens: -1, output_tokens: '5', input_tokens_details: {cached_tokens: Number.NaN}}), {});
  assert.deepEqual(addModelUsageCounters({inputTokens:10,outputTokens:3},{inputTokens:5,outputTokens:2,reasoningTokens:1}),{inputTokens:15,outputTokens:5,reasoningTokens:1});
  const key = await modelCacheKey('private-owner');
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.ok(key.length<=64);
  assert.equal(key, await modelCacheKey('private-owner'));
  assert.notEqual(key, await modelCacheKey('another-owner'));
});
