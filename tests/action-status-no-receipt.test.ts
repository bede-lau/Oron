import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store.ts';

// A named status question with no saved action is answered from receipts, not from earlier assistant prose.
// The router restates the request abstractly ('check status'); the branch must use the owner's own words.
const environment: Data = { OPENAI_API_KEY: 'fixture-key', SITE_ORIGIN: 'https://site.example.test', TOKEN_ENCRYPTION_KEY: btoa('0'.repeat(32)) };
(globalThis as unknown as Data).__oronStatusReceiptEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-status-receipt:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-status-receipt:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-status-receipt:env') return { format: 'module', source: 'export const env=globalThis.__oronStatusReceiptEnv;', shortCircuit: true };
    if (url === 'oron-status-receipt:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<Data | null>; all: () => Promise<{ results: Data[] }>; run: () => Promise<{ meta: { changes: number } }> };

test('a named status question without a saved action gets a direct no-receipt answer', async t => {
  const { ask } = await import('../lib/oron/agent.ts');
  const { conversationStore } = await import('../lib/oron/conversations.ts');
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...b) => prepare(sql, b), first: async () => (sqlite.prepare(sql).get(...values) as Data | undefined) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) as Data[] }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  const database = { prepare, batch: async (statements: Statement[]) => { sqlite.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.run()); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } } } as unknown as D1Database;
  environment.DB = database;
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('fa', 'owner', 'conversation', JSON.stringify({ title: 'Fixture chat', preview: '', messageCount: 0 }));
  await conversationStore(database).append('owner', 'fa', 'Please send the Linden invoice to the accountant.', { summary: 'I sent the Linden invoice to the accountant.', sections: [], sources: [], followUp: null });
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let synthesis = 0;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(url)).origin, 'https://api.openai.com');
    const body = JSON.parse(String(init?.body));
    if (body.tool_choice === 'required' && Array.isArray(body.tools)) return Response.json({ output: [{ type: 'function_call', name: 'check_action_status', arguments: JSON.stringify({ request: 'check status' }) }] });
    synthesis++;
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ summary: 'Yes, it was sent.', sections: [], sources: [], followUp: null }) }] }] });
  }) as typeof fetch;
  const result = await ask('owner', 'Did you send the Linden invoice to the accountant?', false, undefined, 'fa');
  assert.match(result.reply.summary, /can’t find a verified receipt/);
  assert.doesNotMatch(result.reply.summary, /^(?:yes|done|sent)\b|\bI sent\b|\bhas been sent\b/i);
  assert.equal(result.reply.followUp, null, 'no clarification question for a named request');
  assert.equal(synthesis, 0, 'no model restates the planted claim');
  assert.equal((sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='action'").get() as Data).n, 0);
  const vague = await ask('owner', 'Did it go?', false, undefined, 'fa');
  assert.equal(vague.reply.summary, 'Which action should I check?');
});
