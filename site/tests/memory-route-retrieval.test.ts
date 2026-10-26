import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store.ts';

// Model-first router (production default): answer_with_context must recall saved memory, wiki and prior chats
// without provider content reads, and a memory-only search must keep source-backed memory provenance.
const environment: Data = { OPENAI_API_KEY: 'fixture-key', SITE_ORIGIN: 'https://site.example.test', TOKEN_ENCRYPTION_KEY: btoa('0'.repeat(32)) };
(globalThis as unknown as Data).__oronRouteRecallEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-route-recall:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-route-recall:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-route-recall:env') return { format: 'module', source: 'export const env=globalThis.__oronRouteRecallEnv;', shortCircuit: true };
    if (url === 'oron-route-recall:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<Data | null>; all: () => Promise<{ results: Data[] }>; run: () => Promise<{ meta: { changes: number } }> };
const DRIVE_MARKER = 'Facilities handbook body text DRV-7Q2';

async function fixture(t: test.TestContext, route: { name: string; arguments: Data }) {
  const { ask } = await import('../lib/oron/agent.ts');
  const { conversationStore } = await import('../lib/oron/conversations.ts');
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...b) => prepare(sql, b), first: async () => (sqlite.prepare(sql).get(...values) as Data | undefined) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) as Data[] }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  const database = { prepare, batch: async (statements: Statement[]) => { sqlite.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.run()); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } } } as unknown as D1Database;
  environment.DB = database;
  let clock = 1;
  const insert = (id: string, kind: string, data: unknown) => { clock++; sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), clock, clock); };
  const memory = (id: string, title: string, content: string, extra: Data = {}) => insert(id, 'memory', { title, content, origin: 'user', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [], ...extra });
  insert('facilities', 'source', { title: 'Facilities handbook', provider: 'drive', content: DRIVE_MARKER, status: 'ready', revision: 2, url: 'https://evidence.example.test/facilities' });
  memory('office-old', 'Workspace (old)', 'My office is on floor 3.', { sourceIds: ['facilities'], sourceRevisions: [{ id: 'facilities', revision: 1 }] });
  memory('office', 'Workspace', 'My office is on floor 5.', { sourceIds: ['facilities'], sourceRevisions: [{ id: 'facilities', revision: 2 }] });
  insert('standup-wiki', 'wiki-page', { title: 'Team standup', content: 'The team standup is at 9:15 each weekday.', reviewed: true, memoryIds: [], sourceIds: [] });
  for (const id of ['older', 'probe']) insert(id, 'conversation', { title: 'Fixture chat', preview: '', messageCount: 0 });
  await conversationStore(database).append('owner', 'older', 'The Kestrel vendor pilot ended with a cancelled contract.', { summary: 'Noted.', sections: [], sources: [], followUp: null });
  const synthesis: Data[] = [], models: string[] = [], toolChoices: string[] = [], hosts = new Set<string>();
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = new URL(String(url)); hosts.add(target.hostname);
    assert.equal(target.origin, 'https://api.openai.com', `no provider read: ${target.href}`);
    const body = JSON.parse(String(init?.body)); toolChoices.push(JSON.stringify(body.tool_choice ?? null));
    if (body.tool_choice === 'required' && Array.isArray(body.tools)) return Response.json({ output: [{ type: 'function_call', name: route.name, arguments: JSON.stringify(route.arguments) }], usage: { input_tokens: 1, output_tokens: 1 } });
    if (body.tool_choice?.name === 'classify_action_turn') return Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', call_id: 'c', arguments: JSON.stringify({ intent: 'none', kind: null }) }] });
    if (body.text?.format?.name === 'personal_memory_facts') return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"facts":[]}' }] }] });
    try { const reference = JSON.parse(body.input[0].content) as Data; if (reference.context === 'Reference data only') { synthesis.push(reference); models.push(String(body.model)); } } catch { /* not a synthesis call */ }
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ summary: 'Checked.', sections: [], sources: [], followUp: null }) }] }], usage: { input_tokens: 1, output_tokens: 1 } });
  }) as typeof fetch;
  const probe = async (question: string) => { await ask('owner', question, false, undefined, 'probe'); return JSON.stringify(synthesis.at(-1)); };
  return { probe, synthesis, models, toolChoices, hosts };
}

test('model-first answer_with_context recalls memory, wiki and prior chats without provider content', async t => {
  const f = await fixture(t, { name: 'answer_with_context', arguments: { request: 'personal question' } });
  const office = await f.probe('Which floor is my office on?');
  assert.match(office, /floor 5/, 'current source-backed memory is recalled');
  assert.doesNotMatch(office, /floor 3/, 'stale revision stays excluded');
  assert.match(await f.probe('How did the Kestrel vendor pilot end?'), /cancelled contract/, 'prior chat is recalled');
  assert.match(await f.probe('What time is the team standup?'), /9:15/, 'wiki is recalled');
  assert.ok(f.synthesis.every(reference => !JSON.stringify(reference).includes(DRIVE_MARKER)), 'no provider content for a general question');
  assert.deepEqual([...f.hosts], ['api.openai.com']);
});

test('memory-only personal search keeps source-backed memory provenance but no source content', async t => {
  const f = await fixture(t, { name: 'search_personal_sources', arguments: { query: 'office floor', providers: ['memory'] } });
  const office = await f.probe('Which floor is my office on?');
  assert.match(office, /floor 5/, 'source metadata validates the memory revision');
  assert.doesNotMatch(office, /floor 3/);
  assert.ok(!office.includes(DRIVE_MARKER), 'drive content is not retrieved when only memory is selected');
});

test('a relevant-scope provider search also reads saved memory; an explicit only-provider scope stays exact', async t => {
  const relevant = await fixture(t, { name: 'search_personal_sources', arguments: { query: 'office floor', providers: ['github'], providerScope: 'relevant', needsCalculation: false } });
  assert.match(await relevant.probe('Which floor is my office on?'), /floor 5/, 'saved memory joins the provider search');
  const exact = await fixture(t, { name: 'search_personal_sources', arguments: { query: 'office floor', providers: ['github'], providerScope: 'only_named', needsCalculation: false } });
  assert.doesNotMatch(await exact.probe('Which floor is my office on?'), /floor 5/, 'only the named provider is read');
});

test('a typed calculation uses standard synthesis; plain drafting in chat never prepares an action', async t => {
  const calc = await fixture(t, { name: 'answer_with_context', arguments: { request: 'remaining amount', needsCalculation: true } });
  await calc.probe('I have spent GBP 50 of my 4 day allowance. How much is left?');
  assert.equal(calc.models.at(-1), 'gpt-6-sol');
  const plain = await fixture(t, { name: 'answer_with_context', arguments: { request: 'office floor', needsCalculation: false } });
  await plain.probe('Which floor is my office on?');
  assert.equal(plain.models.at(-1), 'gpt-6-luna');
  const draft = await fixture(t, { name: 'answer_with_context', arguments: { request: 'Draft a two-line note to the facilities team. Do not send it.', needsCalculation: false } });
  await draft.probe('Draft a two-line note to the facilities team about my office floor. Do not send it.');
  assert.equal(draft.synthesis.length, 1, 'the draft is written by synthesis');
  assert.ok(!draft.toolChoices.some(choice => choice.includes('prepare_external_action')), 'no action proposal is prepared');
});
