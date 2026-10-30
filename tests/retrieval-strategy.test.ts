import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { planWebRetrieval, shouldContinueResearch } from '../lib/oron/retrieval-strategy.ts';

const runtimeEnv: Record<string, string> = { OPENAI_API_KEY: 'fixture-key', OPENAI_MODEL_DEFAULT: 'gpt-6-sol' };
(globalThis as Record<string, unknown>).__oronRetrievalTestEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronRetrievalTestEnv', shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { researchWeb } = await import('../lib/oron/web-research.ts');

let fixtureSourceId = 0;
function providerResponse(claims: string[]) {
  const sources = claims.map(() => ({ url: `https://publisher.example/story-${++fixtureSourceId}` }));
  let cursor = 0;
  const annotations = claims.map((claim, index) => {
    const marker = `【${index + 1}†source】`;
    const text = `${claim} ${marker}`;
    const start = cursor + claim.length + 1;
    cursor += text.length + 1;
    return { type: 'url_citation', title: `Publisher ${index + 1}`, url: sources[index]!.url, start_index: start, end_index: start + marker.length };
  });
  const text = claims.map((claim, index) => `${claim} 【${index + 1}†source】`).join('\n');
  return Response.json({
    output: [
      { type: 'web_search_call', action: { sources } },
      { type: 'message', content: [{ type: 'output_text', text, annotations }] },
    ],
    usage: { input_tokens: 100, output_tokens: 50 },
  });
}

test('retrieval effort scales from a simple fact to a constrained, ongoing discovery request', () => {
  const simple = planWebRetrieval('What is the official address of the UCL student centre?');
  assert.equal(simple.effort, 'low');
  assert.equal(simple.maxRounds, 1);
  assert.equal(simple.maxTotalToolCalls, 2);
  assert.equal(simple.maxOutputTokens, 4000);

  const scoped = planWebRetrieval('Compare student rooms in London next month on price and move-in date.');
  assert.equal(scoped.effort, 'medium');
  assert.equal(scoped.maxRounds, 2);
  assert.equal(scoped.maxTotalToolCalls, 8);
  assert.equal(scoped.maxOutputTokens, 8000, 'medium effort receives its full default output allocation');
  assert.ok(scoped.reasons.includes('location_scoped'));

  const ongoing = planWebRetrieval('Monitor upcoming official concerts in London; compare multiple sources and alert me when exact dates, ticket links, presale availability or details change.');
  assert.equal(ongoing.effort, 'high');
  assert.equal(ongoing.maxRounds, 4);
  assert.equal(ongoing.maxTotalToolCalls, 36);
  assert.ok(ongoing.reasons.includes('ongoing_or_open_discovery'));
  assert.ok(ongoing.reasons.includes('multi_source'));
});

test('caller caps can only reduce the retrieval plan', () => {
  const plan = planWebRetrieval('Monitor upcoming concerts in London across multiple sources and keep me updated', {
    maxTotalToolCalls: 3,
    maxRounds: 2,
    maxOutputTokens: 1200,
    timeoutMs: 20_000,
  });
  assert.equal(plan.effort, 'high');
  assert.equal(plan.maxRounds, 1);
  assert.equal(plan.firstRoundToolCalls, 3);
  assert.equal(plan.followUpToolCalls, 0);
  assert.equal(plan.maxTotalToolCalls, 3);
  assert.equal(plan.maxOutputTokens, 1200);
  assert.equal(plan.timeoutMs, 20_000);
});

test('follow-up research is reserved for material evidence gaps and stops at the budget boundary', () => {
  const plan = planWebRetrieval('Find recent official concerts in London and alert me when dates change.');
  assert.equal(shouldContinueResearch({ plan, sourceCount: 1, citedSourceCount: 1, hasTimeScope: true, hasLocationScope: true, sourceDatesFound: 0, toolCallsUsed: 3 }), true);
  assert.equal(shouldContinueResearch({ plan, sourceCount: 4, citedSourceCount: 3, hasTimeScope: true, hasLocationScope: true, sourceDatesFound: 3, toolCallsUsed: 3, requiredEvidencePresent: true }), false);
  assert.equal(shouldContinueResearch({ plan, sourceCount: 1, citedSourceCount: 0, hasTimeScope: true, hasLocationScope: true, sourceDatesFound: 0, toolCallsUsed: plan.maxTotalToolCalls }), false);
  assert.equal(shouldContinueResearch({ plan, sourceCount: 1, citedSourceCount: 0, hasTimeScope: true, hasLocationScope: true, sourceDatesFound: 0, toolCallsUsed: 1, completedRounds: plan.maxRounds }), false);
});

test('price and availability constraints keep searching until cited claims support them', () => {
  const plan = planWebRetrieval('Find the exact Nike Air Max 90 size 8 in stock under £90 in London.');
  assert.equal(plan.effort, 'high');
  const common = { plan, sourceCount: 6, citedSourceCount: 4, hasTimeScope: false, hasLocationScope: true, toolCallsUsed: 12 };
  assert.equal(shouldContinueResearch({ ...common, hasPriceConstraint: true, priceEvidenceFound: 0, hasAvailabilityConstraint: true, availabilityEvidenceFound: 1 }), true);
  assert.equal(shouldContinueResearch({ ...common, hasPriceConstraint: true, priceEvidenceFound: 2, hasAvailabilityConstraint: true, availabilityEvidenceFound: 0 }), true);
  assert.equal(shouldContinueResearch({ ...common, hasPriceConstraint: true, priceEvidenceFound: 2, hasAvailabilityConstraint: true, availabilityEvidenceFound: 1, requiredEvidencePresent: true }), false);
});

test('generic research stays one bounded pass while explicit broad search uses its adaptive tier budget', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalCaps = { ...runtimeEnv };
  t.after(() => { globalThis.fetch = originalFetch; for (const key of Object.keys(runtimeEnv)) delete runtimeEnv[key]; Object.assign(runtimeEnv, originalCaps); });
  const requests: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input, init) => {
    assert.equal(String(input), 'https://api.openai.com/v1/responses');
    assert.ok(init?.signal, 'each bounded request has an abort signal');
    const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-key');
    requests.push(request);
    const query = typeof request.input === 'string' ? request.input : '';
    if (query.includes('Monitor upcoming official concerts in London')) {
      return providerResponse([
        'An official concert announcement confirms a London show on 14 November 2026.',
        'A venue listing confirms another London concert on 15 November 2026.',
        'A cited event page lists a concert on 20 November 2026 in London.',
        'An artist source lists a concert on 21 November 2026 in London.',
      ]);
    }
    if (query.startsWith('Compare student rooms')) {
      return providerResponse([
        'A London student room is listed at £850 for a November 2026 move-in.',
        'The London listing shows a move-in date of 12 November 2026.',
        'Another London student room is listed at £920 with a move-in date of 20 November 2026.',
      ]);
    }
    return providerResponse(['The official UCL student centre is at 1 Example Road.']);
  }) as typeof fetch;

  const low = await researchWeb('What is the official address of the UCL student centre?');
  const medium = await researchWeb('Compare student rooms in London next month on price and move-in date.', undefined, undefined, {}, {goal: 'broad_public_search'});
  const high = await researchWeb('Monitor upcoming official concerts in London; compare multiple sources and alert me when exact dates change.', undefined, undefined, {}, {goal: 'broad_public_search'});

  assert.equal(low.plan?.effort, 'low');
  assert.equal(medium.plan?.effort, 'medium');
  assert.equal(high.plan?.effort, 'high');
  assert.deepEqual(requests.map(item => (item.reasoning as { effort: string }).effort), ['low', 'medium', 'high']);
  assert.deepEqual(requests.map(item => (((item.tools as { search_context_size: string }[])[0]!).search_context_size)), ['low', 'medium', 'high']);
  assert.deepEqual(requests.map(item => item.max_tool_calls), [3, 8, 12]);
  assert.deepEqual(requests.map(item => item.max_output_tokens), [2_500, 8_000, 12_000]);
  const highInstructions = String(requests[2]?.instructions);
  assert.match(highInstructions, /one self-contained paragraph per cited item/i);
  assert.match(highInstructions, /exact calendar date including the year/i);
  assert.match(highInstructions, /do not infer a missing year/i);
  assert.equal(low.receipts?.length, 1, 'generic lookups use one bounded Responses request');
  assert.equal(medium.receipts?.length, 1, 'explicit broad discovery remains one bounded Responses request');
  assert.equal(high.receipts?.length, 1, 'explicit high-tier discovery does not fan out to repeated HTTP requests');
  assert.equal(high.partialReason, undefined, 'enough distinct citation-linked dates and locations stop follow-up');
  assert.equal(high.evidenceMode, 'citation_linked_provider_summary');
  assert.equal(high.receipt?.costStatus, 'unknown');
});

test('a lowered runtime ceiling returns partial coverage without exceeding it', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalCaps = { ...runtimeEnv };
  t.after(() => { globalThis.fetch = originalFetch; for (const key of Object.keys(runtimeEnv)) delete runtimeEnv[key]; Object.assign(runtimeEnv, originalCaps); });
  runtimeEnv.PUBLIC_RESEARCH_MAX_TOOL_CALLS = '3';
  runtimeEnv.PUBLIC_RESEARCH_MAX_ROUNDS = '4';
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return providerResponse(['A result mentions the requested London concert.']); }) as typeof fetch;
  const result = await researchWeb('Monitor upcoming official concerts in London and alert me when exact dates change.');
  assert.equal(calls, 1);
  assert.equal(result.plan?.maxTotalToolCalls, 3);
  assert.equal(result.plan?.maxRounds, 1);
  assert.ok(result.partialReason);
  assert.match(result.content, /Coverage limitation/);
});
