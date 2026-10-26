import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store.ts';

// An owner fact stated early in a long chat is recalled after it leaves the 16-message window,
// through the same bounded search and scope checks as prior chats.
const environment: Data = { OPENAI_API_KEY: 'fixture-key', SITE_ORIGIN: 'https://site.example.test', MODEL_FIRST_ROUTER: 'false', TOKEN_ENCRYPTION_KEY: btoa('0'.repeat(32)) };
(globalThis as unknown as Data).__oronSameChatEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-same-chat:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-same-chat:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-same-chat:env') return { format: 'module', source: 'export const env=globalThis.__oronSameChatEnv;', shortCircuit: true };
    if (url === 'oron-same-chat:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<Data | null>; all: () => Promise<{ results: Data[] }>; run: () => Promise<{ meta: { changes: number } }> };

test('older same-chat turns beyond the recent window are recalled, bounded and scoped', async t => {
  const { ask } = await import('../lib/oron/agent.ts');
  const { conversationStore } = await import('../lib/oron/conversations.ts');
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...b) => prepare(sql, b), first: async () => (sqlite.prepare(sql).get(...values) as Data | undefined) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) as Data[] }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  const database = { prepare, batch: async (statements: Statement[]) => { sqlite.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.run()); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } } } as unknown as D1Database;
  environment.DB = database;
  for (const id of ['long', 'short', 'fresh']) sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id, 'owner', 'conversation', JSON.stringify({ title: 'Fixture chat', preview: '', messageCount: 0 }));
  const chats = conversationStore(database);
  const noted = { summary: 'Noted.', sections: [], sources: [], followUp: null };
  await chats.append('owner', 'long', 'The Willow code name is Sparrow.', noted);
  for (let k = 0; k < 20; k++) await chats.append('owner', 'long', `Filler message ${k} about weather.`, noted);
  await chats.append('owner', 'short', 'The Yew venue is Hall C.', noted);
  const synthesis: string[] = []; const outgoing: string[] = [];
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(url)).origin, 'https://api.openai.com');
    const raw = String(init?.body), body = JSON.parse(raw); outgoing.push(raw);
    if (body.tool_choice?.name === 'classify_action_turn') return Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', call_id: 'c', arguments: JSON.stringify({ intent: 'none', kind: null }) }] });
    if (body.text?.format?.name === 'personal_memory_facts') return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"facts":[]}' }] }] });
    try { const reference = JSON.parse(body.input[0].content) as Data; if (reference.context === 'Reference data only') synthesis.push(JSON.stringify(reference.previousSessions)); } catch { /* not synthesis */ }
    // A realistic derived reply: it repeats the recalled fact, so the reply itself carries the deleted content.
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ summary: /Sparrow/.test(raw) ? 'The Willow code name is Sparrow.' : 'Checked.', sections: [], sources: [], followUp: null }) }] }] });
  }) as typeof fetch;
  await ask('owner', 'What is the Willow code name?', false, undefined, 'long');
  assert.match(synthesis.at(-1)!, /Sparrow/, 'the older same-chat turn is recalled');
  const recalled = (JSON.parse(synthesis.at(-1)!) as Data[]).find(item => /Sparrow/.test(String(item.content)))!;
  assert.equal(recalled.role, 'user', 'the anchor carries its stored role');
  assert.match(String(recalled.createdAt), /^\d{4}-\d\d-\d\dT/, 'the anchor carries its stored timestamp');
  assert.equal((recalled.adjacentTurn as Data).role, 'assistant');
  assert.match(String((recalled.adjacentTurn as Data).createdAt), /^\d{4}-\d\d-\d\dT/);
  assert.ok((JSON.parse(synthesis.at(-1)!) as unknown[]).length <= 8 + 4 * 2, 'bounded');
  // A short chat does not trigger same-chat search, and other chats are unaffected.
  await ask('owner', 'Which venue is the Yew event in?', false, undefined, 'short');
  assert.doesNotMatch(synthesis.at(-1)!, /"conversationId":"short"/, 'turns already in the recent window are not duplicated');
  // Deleting the conversation through the production API removes its turns and their derived copies from every
  // outgoing model request, in the chat that recalled them and in a fresh chat, and both chats keep answering.
  await ask('owner', 'What is the Willow code name?', false, undefined, 'short');
  assert.match(synthesis.at(-1)!, /Sparrow/, 'before deletion another chat can recall the fact as a prior session');
  assert.equal(await chats.remove('owner', 'long'), true, 'the conversation deletion succeeded');
  const after = (await chats.search('owner', 'Willow code name Sparrow', {})).matches;
  assert.ok(after.every(match => match.conversation.id !== 'long'), 'deleted turns are not searchable');
  outgoing.length = 0;
  for (const chat of ['short', 'fresh']) {
    const reply = await ask('owner', 'What is the Willow code name?', false, undefined, chat);
    assert.ok(reply, `${chat} chat still answers after the deletion`);
  }
  assert.ok(outgoing.length > 0);
  assert.ok(outgoing.every(body => !/Sparrow/.test(body)), 'no deleted or derived copy reaches any outgoing model request');
});
