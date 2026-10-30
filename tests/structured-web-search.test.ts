import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {
  OPENAI_API_KEY: 'fixture-only-key',
  OPENAI_MODEL_DEFAULT: 'gpt-6-sol',
  PUBLIC_RESEARCH_MODEL: 'gpt-6-luna',
};
(globalThis as Record<string, unknown>).__oronStructuredWebSearchEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronStructuredWebSearchEnv', shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});

const { searchStructuredWeb } = await import('../lib/oron/structured-web-search.ts');
const { planWebRetrieval } = await import('../lib/oron/retrieval-strategy.ts');
const query = 'Find upcoming UrbanMakers Christmas market dates in London with exact venue and free entry.';
const eventUrl = 'https://urbanmakers.co.uk/christmas-market-mile-end-ecology-pavilion';
const otherUrl = 'https://urbanmakers.co.uk/events/another-market';
const rangeEvidence = 'Saturday 28 November – Sunday 29 November; Urban Makers Christmas Market 2026';

function fact(value: unknown, evidenceText = '') {
  return { value, evidenceText };
}

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    sourceUrl: eventUrl,
    title: 'Urban Makers Christmas Market 2026',
    summary: 'A Christmas market at The Ecology Pavilion in Mile End.',
    publishedAt: fact('2026-10-20', 'Published 20 October 2026'),
    updatedAt: null,
    eventDate: fact('2026-11-28', rangeEvidence),
    location: fact('The Ecology Pavilion, 125 Grove Road', 'The Ecology Pavilion, 125 Grove Road, London E3 5RP'),
    price: fact({ amount: 0, currency: 'unknown', unit: 'one_time' }, 'FREE ENTRY'),
    availability: fact({ state: 'available', value: 'entry is free' }, 'FREE ENTRY; visitors are welcome'),
    variant: null,
    unknowns: [],
    conflictingFacts: false,
    ...overrides,
  };
}

function response(items: unknown[], sources: unknown[], options: { status?: string; annotations?: unknown[]; usage?: unknown } = {}) {
  const text = JSON.stringify({ items });
  return Response.json({
    status: options.status ?? 'completed',
    model: 'gpt-6-luna',
    usage: options.usage ?? { input_tokens: 240, output_tokens: 110, total_tokens: 350 },
    output: [
      { type: 'web_search_call', action: { type: 'search', sources } },
      { type: 'message', content: [{ type: 'output_text', text, ...(options.annotations ? { annotations: options.annotations } : {}) }] },
    ],
  });
}

function source(url: string, title = 'Urban Makers Christmas Market 2026') { return { url, title }; }

async function withProvider<T>(t: { after(callback: () => void): void }, fetcher: typeof fetch, run: () => Promise<T>): Promise<T> {
  const prior = globalThis.fetch;
  globalThis.fetch = fetcher;
  t.after(() => { globalThis.fetch = prior; });
  return run();
}

test('one bounded Responses call uses the research model override, adaptive context and compact strict schema', { concurrency: false }, async t => {
  let requests = 0;
  let requestBody: Record<string, unknown> | null = null;
  const result = await withProvider(t, (async (input, init) => {
    requests++;
    assert.equal(String(input), 'https://api.openai.com/v1/responses');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'manual');
    assert.ok(init?.signal instanceof AbortSignal);
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return response([candidate()], [source(eventUrl)]);
  }) as typeof fetch, () => searchStructuredWeb(query, { effort: 'medium', searchContextSize: 'high', maxToolCalls: 4, maxOutputTokens: 4000, timeoutMs: 90_000 }));

  assert.equal(requests, 1, 'the leaf makes exactly one Responses request');
  assert.equal(requestBody!.model, 'gpt-6-luna', 'PUBLIC_RESEARCH_MODEL overrides the general model');
  assert.equal(requestBody!.store, false);
  assert.equal(requestBody!.max_tool_calls, 4);
  assert.equal(requestBody!.max_output_tokens, 4000);
  assert.equal((requestBody!.reasoning as { effort: string }).effort, 'medium');
  assert.equal(requestBody!.tool_choice, 'required');
  assert.deepEqual(requestBody!.include, ['web_search_call.action.sources']);
  assert.equal((requestBody!.text as { format: { type: string; strict: boolean } }).format.type, 'json_schema');
  assert.equal((requestBody!.text as { format: { type: string; strict: boolean } }).format.strict, true);
  const plan = planWebRetrieval(query);
  const schema = (requestBody!.text as { format: { schema: { properties: { items: { maxItems: number; items: { properties: Record<string, unknown> } } } } } }).format.schema;
  assert.equal((requestBody!.tools as Array<{ search_context_size: string }>)[0]!.search_context_size, 'high');
  assert.equal(plan.contextSize, 'high', 'search context retains the adaptive plan even when reasoning is capped');
  assert.equal(schema.properties.items.maxItems, 5);
  assert.equal('sourceUrl' in (schema.properties.items.items.properties.eventDate as { anyOf: Array<{ type: string; properties?: Record<string, unknown> }> }).anyOf[0]!.properties!, false, 'fact schema omits repeated source URLs');
  assert.equal((((schema.properties.items.items.properties.eventDate as { anyOf: Array<{ type: string; properties?: Record<string, { maxLength?: number }> }> }).anyOf[0]!.properties!.evidenceText).maxLength), 240, 'source excerpts have a strict schema size limit');
  assert.equal(result.status, 'completed');
  assert.equal(result.model, 'gpt-6-luna');
  assert.equal(result.toolCallCount, 1);
  assert.equal(result.actionSourceCount, 1);
  assert.deepEqual(result.consultedURLs, [eventUrl]);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]!.eventDate?.value, '2026-11-28T00:00:00.000Z');
  assert.equal(result.items[0]!.eventDate?.sourceUrl, eventUrl);
  assert.equal(result.items[0]!.eventDate?.evidenceText, rangeEvidence);
  assert.equal(result.items[0]!.price?.value.amount, 0);
  assert.equal(result.items[0]!.price?.value.currency, 'unknown');
  assert.equal(result.items[0]!.price?.value.unit, 'one_time');
  assert.equal(result.receipt.status, 'completed');
  assert.equal((result.receipt.usage as { total_tokens: number }).total_tokens, 350);
  assert.equal(result.receipt.costStatus, 'unknown');
});

test('a low-tier query wires low reasoning and low search context', { concurrency: false }, async t => {
  const lowQuery = 'What date does London Pop Market list for November 2026?';
  let requestBody: Record<string, unknown> | null = null;
  await withProvider(t, (async (_input, init) => {
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return response([], []);
  }) as typeof fetch, () => searchStructuredWeb(lowQuery));
  const plan = planWebRetrieval(lowQuery);
  assert.equal(plan.effort, 'low');
  assert.equal((requestBody!.reasoning as { effort: string }).effort, 'low');
  assert.equal((requestBody!.tools as Array<{ search_context_size: string }>)[0]!.search_context_size, 'low');
});

test('keeps distinct dates from one source and preserves same-occurrence contradictory rows for the orchestrator', { concurrency: false }, async t => {
  const rows = [
    candidate({ eventDate: fact('2026-11-28', rangeEvidence), price: fact({ amount: 0, currency: 'unknown', unit: 'one_time' }, 'FREE ENTRY') }),
    candidate({ eventDate: fact('2026-11-29', rangeEvidence), price: fact({ amount: 0, currency: 'unknown', unit: 'one_time' }, 'FREE ENTRY') }),
    candidate({ eventDate: fact('2026-11-28', rangeEvidence), price: fact({ amount: 25, currency: 'GBP', unit: 'one_time' }, 'Admission tickets £25'), conflictingFacts: true }),
  ];
  const result = await withProvider(t, (async () => response(rows, [source(eventUrl)])) as typeof fetch, () => searchStructuredWeb(query));
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.items.map(item => item.eventDate?.value), [
    '2026-11-28T00:00:00.000Z', '2026-11-29T00:00:00.000Z', '2026-11-28T00:00:00.000Z',
  ]);
  assert.deepEqual(result.items.map(item => item.price?.value.amount), [0, 0, 25]);
  assert.equal(result.items[2]!.conflictingFacts, true);
  assert.deepEqual([...new Set(result.items.map(item => item.sourceUrl))], [eventUrl]);
  assert.deepEqual(result.consultedURLs, [eventUrl], 'two event occurrences from the same canonical URL still represent one unique cited page');
});

test('rejects candidates whose URL is not in the independently returned public source allowlist', { concurrency: false }, async t => {
  const listed = candidate({ eventDate: fact('2026-11-29', rangeEvidence) });
  const unlistedUrl = 'https://another-publisher.com/not-consulted';
  const unlisted = candidate({ sourceUrl: unlistedUrl, eventDate: fact('2026-11-29', rangeEvidence) });
  const privateSource = candidate({ sourceUrl: 'https://127.0.0.1/private', eventDate: fact('2026-11-29', rangeEvidence) });
  const secondListed = candidate({ sourceUrl: otherUrl, location: fact('London', 'London') });
  const result = await withProvider(t, (async () => response(
    [listed, unlisted, privateSource, secondListed],
    [source(`${eventUrl}?utm_source=search`), source(otherUrl), source('https://127.0.0.1/private'), source('http://localhost/private')],
  )) as typeof fetch, () => searchStructuredWeb(query));

  assert.equal(result.status, 'completed');
  assert.equal(result.actionSourceCount, 4);
  assert.deepEqual(result.consultedURLs, [eventUrl, otherUrl]);
  assert.equal(result.items.length, 2, 'unlisted and private candidates are dropped');
  assert.equal(result.items[0]!.eventDate?.value, '2026-11-29T00:00:00.000Z');
  assert.equal(result.items[1]!.location?.sourceUrl, otherUrl, 'facts inherit the independently allowlisted candidate URL');
  assert.match(result.limitation || '', /rejected/);
});

test('fact evidence validators keep unsupported or malformed date, location, price and availability unknown', { concurrency: false }, async t => {
  const result = await withProvider(t, (async () => response([
    candidate({
      publishedAt: fact('2026-10-20', 'Published 20 October 2025'),
      updatedAt: fact('2026-13-40', 'Updated 40 January 2026'),
      eventDate: fact('2026-11-27', rangeEvidence),
      location: fact('Mile End', 'The Ecology Pavilion, London'),
      price: fact({ amount: 0, currency: 'GBP', unit: 'one_time' }, 'FREE ENTRY'),
      availability: fact({ state: 'available', value: 'tickets available' }, 'Tickets are sold out'),
      variant: fact('Size 8', 'The market is open all weekend'),
    }),
  ], [source(eventUrl)])) as typeof fetch, () => searchStructuredWeb(query));
  const item = result.items[0]!;
  assert.equal(item.publishedAt, null, 'wrong year in evidence fails');
  assert.equal(item.updatedAt, null, 'invalid calendar date fails closed');
  assert.equal(item.eventDate, null, 'a range only supports its exact listed dates');
  assert.equal(item.location, null, 'location must be present in evidence');
  assert.equal(item.price, null, 'free with an unstated currency must not invent GBP');
  assert.equal(item.availability, null, 'contradictory state is rejected');
  assert.equal(item.variant, null, 'unsupported variant remains unknown');
});

test('price cadence is explicit, never converted, and remains unknown when evidence omits it', { concurrency: false }, async t => {
  const result = await withProvider(t, (async () => response([
    candidate({ price: fact({ amount: 250, currency: 'GBP', unit: 'week' }, '£250 per week') }),
    candidate({ price: fact({ amount: 250, currency: 'GBP', unit: 'month' }, '£250 per week') }),
    candidate({ price: fact({ amount: 1000, currency: 'GBP', unit: 'month' }, '£1,000/month') }),
    candidate({ price: fact({ amount: 75, currency: 'GBP', unit: 'unknown' }, '£75') }),
    candidate({ price: fact({ amount: 0, currency: 'unknown', unit: 'unknown' }, 'Free shipping on all orders') }),
  ], [source(eventUrl)])) as typeof fetch, () => searchStructuredWeb(query));

  assert.equal(result.items[0]!.price?.value.amount, 250);
  assert.equal(result.items[0]!.price?.value.unit, 'week');
  assert.equal(result.items[1]!.price, null, 'a monthly label is rejected when evidence says weekly');
  assert.equal(result.items[2]!.price?.value.amount, 1000);
  assert.equal(result.items[2]!.price?.value.unit, 'month');
  assert.equal(result.items[3]!.price?.value.unit, 'unknown', 'unstated cadence remains unknown');
  assert.equal(result.items[4]!.price, null, 'free shipping does not create a zero item price');
});

test('incomplete and provider-error responses return explicit status, usage and actual call counts without claims', { concurrency: false }, async t => {
  const incomplete = await withProvider(t, (async () => response([candidate()], [source(eventUrl)], { status: 'incomplete' })) as typeof fetch, () => searchStructuredWeb(query));
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(incomplete.toolCallCount, 1);
  assert.equal(incomplete.actionSourceCount, 1);
  assert.deepEqual(incomplete.items, []);
  assert.equal(incomplete.receipt.status, 'incomplete');

  const failed = await withProvider(t, (async () => Response.json({ error: { message: 'private provider detail' } }, { status: 429 })) as typeof fetch, () => searchStructuredWeb(query));
  assert.equal(failed.status, 'failed');
  assert.equal(failed.receipt.status, 'failed');
  assert.equal(failed.items.length, 0);
  assert.doesNotMatch(failed.limitation || '', /private provider detail/);

  const network = await withProvider(t, (async () => { throw new Error('sensitive network detail'); }) as typeof fetch, () => searchStructuredWeb(query));
  assert.equal(network.status, 'failed');
  assert.equal(network.toolCallCount, 0);
  assert.doesNotMatch(network.limitation || '', /sensitive network detail/);
});
