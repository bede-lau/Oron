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
  const { createSource } = await import('../lib/oron/sources.ts');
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
  const answerSources: { title: string; url: string }[] = [];
  const hook: { afterContext?: () => Promise<void> } = {};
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
    if (hook.afterContext && synthesis.length) await hook.afterContext();
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ summary: 'Checked.', sections: [], sources: answerSources, followUp: null }) }] }], usage: { input_tokens: 1, output_tokens: 1 } });
  }) as typeof fetch;
  const probe = async (question: string) => { await ask('owner', question, false, undefined, 'probe'); return JSON.stringify(synthesis.at(-1)); };
  const vaultNote = (path: string, title: string, content: string, owner = 'owner') => createSource(owner, {
    provider: 'manual', reference: 'vault:Desktop/2nd Brain/' + path, title, content,
  });
  const authorizedAsk = (question: string, sourceIds?: string[]) => ask('owner', question, false, sourceIds, 'probe');
  const revoke = (id: string) => sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id=?").run(id);
  const captures = () => sqlite.prepare("SELECT data FROM records WHERE owner='owner' AND kind='task-capture'").all()
    .map(row => JSON.parse(String(row.data)));
  return { probe, synthesis, models, toolChoices, hosts, answerSources, hook, vaultNote, authorizedAsk, revoke, captures };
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


test('linked vault evidence reaches chat with private citations and revisions within the current source scope', async t => {
  const f = await fixture(t, { name: 'search_personal_sources', arguments: { query: 'Nightjar commissioning', providers: ['vault'], providerScope: 'only_named' } });
  const raw = await f.vaultNote('raw/field-log.md', 'Field test',
    '# Setup\nBEFORE-EXCERPT.\n# Trial\nThe measurements passed at 37 ms.\n# End\nAFTER-EXCERPT.');
  const wrongOwner = await f.vaultNote('raw/field-log.md', 'Different account', 'OTHER-OWNER-92', 'other');
  await f.vaultNote('wiki/sources/facility-report.md', 'Facility report',
    '---\nraw_sources:\n  - "[[raw/field-log#Trial]]"\n---\nThe report cites the field result.');
  await f.vaultNote('wiki/concepts/tuning.md', 'Tuning', 'Read [[sources/facility-report]].');
  const root = await f.vaultNote('wiki/analyses/nightjar.md', 'Nightjar commissioning',
    'Read [[concepts/tuning]]. [[raw/alien]]');
  const citationUrl = 'https://site.example.test/source/' + raw.id;
  f.answerSources.push({ title: 'Field test', url: citationUrl }, { title: 'Wrong owner', url: 'https://site.example.test/source/' + wrongOwner.id });
  const question = 'What does my 2nd Brain say about Nightjar commissioning?';
  const result = await f.authorizedAsk(question);
  const records = f.synthesis.at(-1)?.sources as Data[];
  const original = records.find(record => record.sourceId === raw.id);
  assert.equal(original?.url, citationUrl);
  assert.equal(original?.vaultEvidence, 'original');
  assert.match(original?.content ?? '', /passed at 37 ms/);
  assert.doesNotMatch(original?.content ?? '', /BEFORE-EXCERPT|AFTER-EXCERPT/);
  assert.doesNotMatch(JSON.stringify(records), /OTHER-OWNER-92/);
  assert.deepEqual(result.reply.sources.map(source => source.url), [citationUrl]);
  assert.ok(f.captures().some(capture => capture.sourceRevisions.some((item: Data) => item.id === raw.id && item.revision === raw.revision)));

  await f.authorizedAsk(question, [root.id]);
  assert.deepEqual((f.synthesis.at(-1)?.sources as Data[]).map(record => record.sourceId), [root.id]);
  f.revoke(raw.id);
  await f.authorizedAsk(question);
  assert.doesNotMatch(JSON.stringify(f.synthesis.at(-1)?.sources), /passed at 37 ms|The report cites the field result/);
  assert.deepEqual([...f.hosts], ['api.openai.com'], 'the graph adds no model, connector, or vault fetch');
});


test('a vault answer cannot commit when its linked original changes during synthesis', async t => {
  const f = await fixture(t, { name: 'search_personal_sources', arguments: { query: 'Pelican decision', providers: ['vault'], providerScope: 'only_named' } });
  await f.vaultNote('raw/pelican-proof.md', 'Maintenance record', 'Original diagnostic was 19 dB.');
  await f.vaultNote('wiki/analyses/pelican.md', 'Pelican decision',
    '---\nraw_sources:\n  - "[[raw/pelican-proof]]"\n---\nThe diagnostic informed the decision.');
  f.hook.afterContext = async () => {
    delete f.hook.afterContext;
    await f.vaultNote('raw/pelican-proof.md', 'Maintenance record', 'Corrected diagnostic was 23 dB.');
  };
  await assert.rejects(f.authorizedAsk('What does my 2nd Brain say about the Pelican decision?'), /source changed|access was revoked/i);
  assert.match(JSON.stringify(f.synthesis.at(-1)?.sources), /19 dB/);
});

test('the reviewed composition vault reader reuses imported notes, private citations and revision bindings', async t => {
  const f = await fixture(t, { name: 'answer_with_context', arguments: { request: 'Merlin relay' } });
  const { defaultCompositionAdapters } = await import('../lib/oron/composition.ts');
  const raw = await f.vaultNote('raw/relay-receipt.md', 'Receipt', 'A fused 5 A supply was specified.');
  const wiki = await f.vaultNote('wiki/decisions/relay.md', 'Merlin relay',
    '---\nraw_sources: ["[[raw/relay-receipt]]"]\n---\nSee the specification.');
  const read = (ids: string[] | null) => defaultCompositionAdapters('owner', ids).vault!({scope:'Merlin relay'} as never, new AbortController().signal);
  const result = await read(null);
  assert.equal(result.evidence?.find(item => item.id === raw.id)?.url, 'https://site.example.test/source/' + raw.id);
  assert.match(result.documents?.find(item => item.sourceId === raw.id)?.content ?? '', /5 A supply/);
  assert.deepEqual(new Set(result.sourceRevisions?.map(item => item.id)), new Set([wiki.id, raw.id]));
  assert.deepEqual(new Set((await read([wiki.id, raw.id])).sourceRevisions?.map(item => item.id)), new Set([wiki.id, raw.id]));
  await assert.rejects(read([wiki.id]), /No eligible vault evidence/);
  f.revoke(raw.id);
  await assert.rejects(read(null), /No eligible vault evidence/);
});
