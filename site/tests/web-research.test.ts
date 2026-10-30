import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const runtimeEnv: Record<string, unknown> = {
 OPENAI_API_KEY: 'fixture-only-key',
 OPENAI_MODEL_DEFAULT: 'gpt-6-sol',
 PUBLIC_RESEARCH_MODEL: 'gpt-6-luna',
};
(globalThis as Record<string, unknown>).__oronWebResearchEnv = runtimeEnv;
registerHooks({
 resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return {url: 'data:text/javascript,export const env=globalThis.__oronWebResearchEnv', shortCircuit: true};
  if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
 },
});

const {citationSpans, researchWeb} = await import('../lib/oron/web-research.ts');
const {planWebRetrieval} = await import('../lib/oron/retrieval-strategy.ts');

async function withProvider<T>(t: {after(callback: () => void): void}, fetcher: typeof fetch, run: () => Promise<T>): Promise<T> {
 const previous = globalThis.fetch;
 globalThis.fetch = fetcher;
 t.after(() => {globalThis.fetch = previous;});
 return run();
}

function researchResponse() {
 const url = 'https://example.org/research';
 const text = 'The public page reports a useful result. 【1†source】';
 return Response.json({
  status: 'completed',
  model: 'gpt-6-luna',
  usage: {input_tokens: 100, output_tokens: 80, total_tokens: 180},
  output: [
   {type: 'web_search_call', action: {sources: [{url, title: 'Example'}]}},
   {type: 'message', content: [{type: 'output_text', text, annotations: [{type: 'url_citation', url, title: 'Example', start_index: 41, end_index: 52}]}]},
  ],
 });
}

test('generic public lookup defaults to one low-context bounded Responses request', {concurrency: false}, async t => {
 let requestBody: Record<string, unknown> | null = null;
 let requestCount = 0;
 await withProvider(t, (async (input, init) => {
  requestCount++;
  assert.equal(String(input), 'https://api.openai.com/v1/responses');
  requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
  return researchResponse();
 }) as typeof fetch, () => researchWeb('What does the public page say about this topic?'));

 assert.equal(requestCount, 1);
 assert.equal(requestBody!.model, 'gpt-6-luna', 'PUBLIC_RESEARCH_MODEL overrides the general model');
 assert.equal(requestBody!.max_tool_calls, 3);
 assert.equal(requestBody!.max_output_tokens, 2500);
 assert.equal((requestBody!.reasoning as {effort: string}).effort, 'low');
 assert.equal((requestBody!.tools as Array<{search_context_size: string}>)[0]!.search_context_size, 'low');
});

test('explicit broad public discovery uses the adaptive tier without changing generic lookup defaults', {concurrency: false}, async t => {
 const question = 'Monitor upcoming pop-up events in London in November 2026 across multiple independent organizer and venue sources; compare exact dates, locations, prices and ticket availability.';
 const plan = planWebRetrieval(question);
 assert.equal(plan.effort, 'high');
 let requestBody: Record<string, unknown> | null = null;
 let requestCount = 0;
 await withProvider(t, (async (_input, init) => {
  requestCount++;
  requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
  return researchResponse();
 }) as typeof fetch, () => researchWeb(question, undefined, undefined, {}, {goal: 'broad_public_search'}));

 assert.equal(requestCount, 1, 'broad mode remains one bounded Responses HTTP request');
 assert.equal(requestBody!.max_tool_calls, 12);
 assert.equal(requestBody!.max_output_tokens, 12_000);
 assert.equal((requestBody!.reasoning as {effort: string}).effort, 'high');
 assert.equal((requestBody!.tools as Array<{search_context_size: string}>)[0]!.search_context_size, 'high');
});

// Citation offsets bind output provenance. The bounded surrounding text remains model claim context, never a fetched quote.
test('citation spans: only source-listed url_citation annotations with numeric finite integer offsets retain marker provenance and same-part claim context',()=>{
 const parts=[
  {text:'The fair opens on 14 March 2031. 【1†source】 Tickets go on sale in January.',annotations:[{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:33,end_index:43},{type:'url_citation',url:'https://example.org/tickets',title:'Tickets',start_index:60,end_index:10},{type:'url_citation',url:'https://unknown.example/not-listed',title:'Unknown',start_index:0,end_index:5},{type:'file_citation',url:'https://example.org/fair',title:'Wrong type',start_index:0,end_index:5}]},
  {text:'Parking is limited.',annotations:[{type:'url_citation',url:'https://example.org/parking',title:'',start_index:0,end_index:19},{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:'0',end_index:5},{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:NaN,end_index:5}]},
  {text:'No sources for this part.'},
 ];
 const citations=citationSpans(parts,['https://example.org/fair','https://example.org/tickets','https://example.org/parking']);
 assert.deepEqual(citations.map(c=>[c.url,c.part,c.marker]),[
  ['https://example.org/fair',0,'【1†source】'],
  ['https://example.org/tickets',undefined,undefined],
  ['https://example.org/parking',1,'Parking is limited.'],
 ]);
 assert.match(citations[0].modelClaimContext||'',/opens on 14 March 2031/,'marker-only offsets retain the preceding factual model claim');
 assert.equal(citations[2].title,'example.org','an empty title falls back to the host, never to model text');
});
test('citation spans: a title/host collision never borrows another source’s span; the first valid span per URL wins and later invalid ones do not overwrite it',()=>{
 const parts=[{text:'Alpha says yes. Beta says no.',annotations:[{type:'url_citation',url:'https://alpha.example/a',title:'Beta',start_index:0,end_index:15},{type:'url_citation',url:'https://beta.example/b',title:'Alpha',start_index:16,end_index:29},{type:'url_citation',url:'https://alpha.example/a',title:'Beta',start_index:-1,end_index:4}]}];
 const citations=citationSpans(parts,['https://alpha.example/a','https://beta.example/b']);
 assert.deepEqual(citations.map(c=>[c.url,c.marker]),[['https://alpha.example/a','Alpha says yes.'],['https://beta.example/b','Beta says no.']]);
});

test('a multi-sentence cited event paragraph keeps date and venue context together for typed extraction',()=>{
 const paragraph='Urban Makers Christmas Market takes place at the Ecology Pavilion in Mile End Park, London, on 28–29 November 2026. Entry is free and free tickets can be booked online; the page does not say booking is compulsory.';
 const marker='【1†source】';
 const text=`${paragraph} ${marker}`;
 const parts=[{text,annotations:[{type:'url_citation',url:'https://urbanmakers.co.uk/Christmas-market-mile-end-ecology-pavilion/',title:'Christmas Market at Mile End Ecology Pavilion',start_index:paragraph.length+1,end_index:paragraph.length+1+marker.length}]}];
 const [citation]=citationSpans(parts,['https://urbanmakers.co.uk/Christmas-market-mile-end-ecology-pavilion/']);
 assert.equal(citation?.marker,marker);
 assert.equal(citation?.modelClaimContext,paragraph,'facts earlier in a self-contained citation paragraph must not be cropped away before extraction');
 assert.match(citation?.modelClaimContext||'',/28–29 November 2026/);
 assert.match(citation?.modelClaimContext||'',/Ecology Pavilion.*London/);
 assert.match(citation?.modelClaimContext||'',/Entry is free/);
});
