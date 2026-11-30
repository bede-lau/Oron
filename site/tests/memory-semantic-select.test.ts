import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store.ts';

// Bounded semantic memory selection on a lexical miss: an older role-synonym fact behind many newer irrelevant
// memories is found, invalid/revoked/forgotten/credential candidates never reach the selector or the answer, and
// malformed or unknown selections fail closed. The fake selector picks by meaning-free rule (it is told nothing).
const environment: Data = { OPENAI_API_KEY: 'fixture-key', SITE_ORIGIN: 'https://site.example.test', TOKEN_ENCRYPTION_KEY: btoa('0'.repeat(32)) };
(globalThis as unknown as Data).__oronSelectEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-select:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-select:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-select:env') return { format: 'module', source: 'export const env=globalThis.__oronSelectEnv;', shortCircuit: true };
    if (url === 'oron-select:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<Data | null>; all: () => Promise<{ results: Data[] }>; run: () => Promise<{ meta: { changes: number } }> };
const TARGET = 'Priya Shah treats my lower-back pain as my physiotherapist.';
const MUSIC_FACT = 'Mira Vale restores my violins.';
const SECRET = 'Hx7!trellis9';

/** selector(refs) receives the selector's memory list and returns the raw model output text. */
async function fixture(t: test.TestContext, selector: (memories: Data[]) => string) {
  const { ask } = await import('../lib/oron/agent.ts');
  const { forgetPrivateRecord } = await import('../lib/oron/forget.ts');
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...b) => prepare(sql, b), first: async () => (sqlite.prepare(sql).get(...values) as Data | undefined) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) as Data[] }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  const database = { prepare, batch: async (statements: Statement[]) => { sqlite.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.run()); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } } } as unknown as D1Database;
  environment.DB = database;
  let clock = 1;
  const insert = (id: string, kind: string, data: unknown) => { clock++; sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), clock, clock); };
  const memory = (id: string, title: string, content: string, extra: Data = {}) => insert(id, 'memory', { title, content, origin: 'user', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [], ...extra });
  memory('target', 'Health', TARGET);
  for (let k = 0; k < 12; k++) memory(`noise-${k}`, `Errand ${k}`, `Errand ${k}: collect parcel number ${100 + k} from the depot.`);
  insert('revoked-src', 'source', { title: 'Revoked doc', content: 'Revoked.', status: 'ready', accessStatus: 'revoked', revision: 1, url: 'https://evidence.example.test/revoked' });
  memory('revoked', 'Health (revoked)', 'Marco Silva treats my lower-back pain as my physiotherapist.', { sourceIds: ['revoked-src'], sourceRevisions: [{ id: 'revoked-src', revision: 1 }] });
  insert('note', 'source', { title: 'Clinic note', content: 'Clinic overview.', status: 'ready', revision: 2, url: 'https://evidence.example.test/clinic' });
  memory('stale', 'Health (stale)', 'Owen Reid treats my lower-back pain as my physiotherapist.', { sourceIds: ['note'], sourceRevisions: [{ id: 'note', revision: 1 }] });
  memory('forgotten', 'Health (forgotten)', 'Tara Bloom treats my lower-back pain as my physiotherapist.');
  memory('broken-anchor', 'Health (auto)', 'Nadia Park treats my lower-back pain as my physiotherapist.', { origin: 'auto', reviewed: false, learned: { factKey: 'physiotherapist', status: 'active', evidence: [{ kind: 'chat', anchorId: 'deleted-message', quote: 'Nadia Park treats my lower-back pain', contentHash: 'gone' }] } });
  memory('broken-music', 'A luthier services my fiddles', 'Obsolete claim.', { origin: 'auto', reviewed: false, learned: { evidence: [{ kind: 'chat', anchorId: 'missing-music-turn', quote: 'Obsolete claim.' }] } });
  memory('credential', 'Clinic portal', `My clinic portal password is ${SECRET}.`);
  const forgotten = await forgetPrivateRecord('owner', 'memory', 'forgotten');
  assert.ok(forgotten, 'the forget mutation succeeded');
  insert('probe', 'conversation', { title: 'Fixture chat', preview: '', messageCount: 0 });
  const synthesis: string[] = [], selections: Data[][] = [], outgoing: string[] = [];
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(url)).origin, 'https://api.openai.com');
    const raw = String(init?.body), body = JSON.parse(raw); outgoing.push(raw);
    const text = (value: string) => Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: value }] }], usage: { input_tokens: 1, output_tokens: 1 } });
    if (body.tool_choice === 'required' && Array.isArray(body.tools)) return Response.json({ output: [{ type: 'function_call', name: 'answer_with_context', arguments: JSON.stringify({ request: 'personal question' }) }] });
    if (body.tool_choice?.name === 'classify_action_turn') return Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', call_id: 'c', arguments: JSON.stringify({ intent: 'none', kind: null }) }] });
    if (body.text?.format?.name === 'personal_memory_facts') {
      const anchor = JSON.parse(body.input).evidence[0];
      return text(JSON.stringify({ facts: anchor.content === MUSIC_FACT ? [{
        factKey: 'profile.violin_restorer', category: 'profile', title: 'Instrument care', content: MUSIC_FACT,
        quote: MUSIC_FACT, evidenceId: anchor.evidenceId, confidence: 0.97,
      }] : [] }));
    }
    if (body.text?.format?.name === 'oron_memory_select') { const memories = (JSON.parse(body.input) as Data).memories as Data[]; selections.push(memories); return text(selector(memories)); }
    try { const reference = JSON.parse(body.input[0].content) as Data; if (reference.context === 'Reference data only') synthesis.push(JSON.stringify(reference)); } catch { /* not synthesis */ }
    return text(JSON.stringify({ summary: 'Checked.', sections: [], sources: [], followUp: null }));
  }) as typeof fetch;
  const probe = async (question: string, sourceIds?: string[]) => { await ask('owner', question, false, sourceIds, 'probe'); return synthesis.at(-1) || ''; };
  const learnFromEarlierChat = async () => {
    insert('music-chat', 'conversation', { title: 'Music', preview: '', messageCount: 1 });
    insert('music-turn', 'message', { role: 'user', conversationId: 'music-chat', content: MUSIC_FACT });
    const { setMemoryLearning, refreshAutoMemory } = await import('../lib/oron/auto-memory.ts');
    await setMemoryLearning('owner', true);
    assert.equal((await refreshAutoMemory('owner')).saved, 1);
  };
  return { probe, selections, outgoing, learnFromEarlierChat, memory };
}
// The fake model returns the refs of memories mentioning back pain; the production code never sees this rule.
const pickBackPain = (memories: Data[]) => JSON.stringify({ refs: memories.filter(m => /back pain/.test(String(m.excerpt))).map(m => m.ref) });

test('semantic selection finds an older role-synonym memory behind newer irrelevant ones, within scope', async t => {
  const f = await fixture(t, pickBackPain);
  const prompt = await f.probe('Which physical therapist do I see?');
  assert.equal(f.selections.length, 1, 'one bounded selection call on the lexical miss');
  const offered = f.selections[0]!;
  assert.ok(offered.length <= 40 && offered.every(m => String(m.excerpt).length <= 160), 'bounded candidates and excerpts');
  assert.ok(offered.some(m => /Priya Shah/.test(String(m.excerpt))), 'the older eligible memory is offered');
  for (const name of ['Marco Silva', 'Owen Reid', 'Tara Bloom', 'Nadia Park']) {
    assert.ok(!offered.some(m => String(m.excerpt).includes(name)), `${name} (revoked, stale, forgotten or broken anchor) is never offered`);
    assert.ok(!prompt.includes(name), `${name} never reaches the answer prompt`);
  }
  assert.match(prompt, /Priya Shah/, 'the selected memory reaches the answer prompt');
  assert.ok(f.outgoing.every(body => !body.includes(SECRET)), 'the credential never reaches any outgoing request');
});

test('a question in another language on the typed context route uses the same selection', async t => {
  const f = await fixture(t, pickBackPain);
  const prompt = await f.probe('¿Qué fisioterapeuta me trata la espalda?');
  assert.equal(f.selections.length, 1, 'the trigger is the typed route plus a lexical miss, not English wording');
  assert.match(prompt, /Priya Shah/);
  assert.doesNotMatch(prompt, /Nadia Park/);
});

test('a fact learned in another chat reaches the answer ahead of a full page of weak matches', async t => {
  const f = await fixture(t, memories => JSON.stringify({ refs: memories
    .filter(item => item.excerpt === MUSIC_FACT || item.title === 'Errand 11').map(item => item.ref) }));
  await f.learnFromEarlierChat();
  const reference = JSON.parse(await f.probe('Before my depot visit, who is my luthier?'));
  assert.equal(f.selections.length, 1);
  const memories = reference.memories as Data[];
  assert.ok(memories.slice(0, 2).some(item => item.content === MUSIC_FACT));
  assert.ok(memories.some(item => item.evidence?.[0]?.url === 'https://site.example.test/chat-source/music-turn'));
  assert.equal(memories.filter(item => item.title === 'Errand 11').length, 1, 'overlap is charged once');
  assert.equal(memories.length, 8, 'weak matches can fill the remaining budget');
});

test('an invalid selection on weak lexical evidence preserves the lexical fallback', async t => {
  const f = await fixture(t, () => '{"refs":["m999"]}');
  const reference = JSON.parse(await f.probe('Before my depot visit, who is my luthier?'));
  assert.equal(f.selections.length, 1);
  assert.equal(reference.memories.length, 8);
  assert.ok(reference.memories.every((item: Data) => item.title.startsWith('Errand ')));
});

test('a full keyword match with deleted evidence cannot suppress semantic recall', async t => {
  const f = await fixture(t, memories => JSON.stringify({ refs: memories.filter(item => item.excerpt === MUSIC_FACT).map(item => item.ref) }));
  await f.learnFromEarlierChat();
  const reference = JSON.parse(await f.probe('Which luthier services my fiddles?'));
  assert.equal(f.selections.length, 1);
  assert.ok(!f.selections[0].some(item => item.excerpt === 'Obsolete claim.'));
  assert.deepEqual(reference.memories.map((item: Data) => item.content), [MUSIC_FACT]);
});

test('competing full keyword matches leave room for an answer expressed with synonyms', async t => {
  const f = await fixture(t, memories => JSON.stringify({ refs: memories.filter(item => item.excerpt === MUSIC_FACT).map(item => item.ref) }));
  await f.learnFromEarlierChat();
  f.memory('receipt', 'Instrument repairs', 'The receipt for instrument repairs is in my drawer.');
  f.memory('budget', 'Instrument repairs budget', 'I set money aside for instrument repairs.');
  const reference = JSON.parse(await f.probe('Who does my instrument repairs?'));
  assert.equal(f.selections.length, 1);
  assert.equal(reference.memories[0]?.content, MUSIC_FACT);
});

test('selection fails closed on unknown, malformed or oversized output', async t => {
  for (const output of ['{"refs":["m999"]}', '{"refs":["m01"]}', '{"refs":["target"]}', 'not json', '{"refs":["m1","m2","m3","m4","m5"]}', '{"ids":["m1"]}']) {
    const f = await fixture(t, () => output);
    const prompt = await f.probe('Which physical therapist do I see?');
    assert.equal(f.selections.length, 1);
    assert.deepEqual(JSON.parse(prompt).memories, [], `output ${output} selects nothing`);
  }
});

test('a lexical match or a selected-source question never calls the selector', async t => {
  const f = await fixture(t, pickBackPain);
  assert.match(await f.probe('Who treats my lower-back pain?'), /Priya Shah/, 'lexical hit is used directly');
  const scoped = await f.probe('From my selected clinic note, which physical therapist do I see?', ['note']);
  assert.equal(f.selections.length, 0, 'no selector call for a lexical hit or a selected-source question');
  assert.doesNotMatch(scoped, /Priya Shah|Owen Reid/, 'selected-source scope admits no unscoped or stale memory');
});
