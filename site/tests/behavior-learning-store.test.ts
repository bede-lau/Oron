import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

type Data = Record<string, unknown>;
const env: Data = {};
(globalThis as Data).__behaviorLearningStoreEnv = env;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'behavior-learning-store:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'behavior-learning-store:auth', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'behavior-learning-store:env') return { format: 'module', source: 'export const env=globalThis.__behaviorLearningStoreEnv;', shortCircuit: true };
    if (url === 'behavior-learning-store:auth') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});

const { observeAndProposeBehavior } = await import('../lib/oron/behavior-learning-store.ts');
type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: <T = Data>() => Promise<T | null>; all: <T = Data>() => Promise<{ results: T[] }>; run: () => Promise<{ success: true; meta: { changes: number } }> };

function fixture(t: { after: (fn: () => void) => void }, enabled = true) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
    first: async <T>() => (sqlite.prepare(sql).get(...values) as T | undefined) ?? null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  env.DB = { prepare, batch: async (statements: Statement[]) => {
    sqlite.exec('BEGIN');
    try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } } as unknown as D1Database;
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ memoryLearning: { enabled } }), 1);
  const insert = (id: string, kind: string, data: Data, time: number) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), time, time);
  const proposals = () => (sqlite.prepare("SELECT id,data FROM records WHERE kind='memory-proposal' ORDER BY created_at").all() as Array<{ id: string; data: string }>).map(row => ({ id: row.id, ...JSON.parse(row.data) }));
  const turn = (name: string, conversationId: string, text: string, time: number, details: Data = {}) => {
    sqlite.prepare('INSERT OR IGNORE INTO records VALUES(?,?,?,?,?,?)').run(conversationId, 'owner', 'conversation', JSON.stringify({ title: conversationId }), time - 2, time - 2);
    insert(`${name}-user`, 'message', { role: 'user', conversationId, content: text, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], attachmentIds: [], ...details }, time);
    insert(`${name}-assistant`, 'message', { role: 'assistant', conversationId, content: { summary: 'saved' }, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], unscopedContext: false }, time + 1);
    insert(`${name}-outcome`, 'task-outcome', { result: 'answered', conversationId, observableResult: { messageId: `${name}-assistant` }, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] }, time + 2);
    return { messageId: `${name}-user`, outcomeId: `${name}-outcome` };
  };
  return { sqlite, turn, proposals };
}

test('disabled learning does not inspect or propose behavior', async t => {
  const { turn, proposals } = fixture(t, false);
  const latest = turn('new', 'chat-new', 'I prefer concise replies.', 20);
  assert.equal(await observeAndProposeBehavior('owner', latest), null);
  assert.deepEqual(proposals(), []);
});

test('two matching corrections in separate conversations make one pending reviewed proposal without a provider call', async t => {
  const { turn, proposals } = fixture(t);
  turn('old', 'chat-old', 'I prefer concise replies.', 10);
  const latest = turn('new', 'chat-new', 'I prefer concise replies.', 20);
  const oldFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('network must not be used'); };
  t.after(() => { globalThis.fetch = oldFetch; });
  const proposal = await observeAndProposeBehavior('owner', latest);
  assert.equal(calls, 0); assert.equal(proposal?.status, 'pending'); assert.equal(proposal?.behaviorEvidence?.length, 2);
  assert.deepEqual(proposal?.behaviorEvidence?.map(item => item.conversationId).sort(), ['chat-new', 'chat-old']);
  assert.equal((await observeAndProposeBehavior('owner', latest)), null);
  assert.equal(proposals().length, 1);
});

test('parallel qualifying turns cannot create duplicate proposals for the same behavior', async t => {
  const { turn, proposals } = fixture(t);
  const first = turn('first', 'chat-first', 'Always use British spelling.', 10);
  const second = turn('second', 'chat-second', 'Always use British spelling.', 20);
  const [left, right] = await Promise.all([
    observeAndProposeBehavior('owner', first),
    observeAndProposeBehavior('owner', second),
  ]);
  assert.ok(left); assert.ok(right); assert.equal(left.id, right.id); assert.equal(proposals().length, 1);
});

test('repetition inside one conversation never makes a behavior proposal', async t => {
  const { turn, proposals } = fixture(t);
  turn('old', 'chat', 'I prefer concise replies.', 10);
  const latest = turn('new', 'chat', 'I prefer concise replies.', 20);
  assert.equal(await observeAndProposeBehavior('owner', latest), null);
  assert.deepEqual(proposals(), []);
});

test('attachments and generated prompts are excluded from behavior evidence', async t => {
  const { turn, proposals } = fixture(t);
  turn('old', 'chat-old', 'I prefer concise replies.', 10);
  const attached = turn('attached', 'chat-attached', 'I prefer concise replies.', 20, { attachmentIds: ['file'] });
  assert.equal(await observeAndProposeBehavior('owner', attached), null);
  const generated = turn('generated', 'chat-generated', 'I prefer concise replies.', 30, { generatedPrompt: true });
  assert.equal(await observeAndProposeBehavior('owner', generated), null);
  assert.deepEqual(proposals(), []);
});

test('a rejected behavior proposal is not recreated from later retries', async t => {
  const { sqlite, turn, proposals } = fixture(t);
  turn('old', 'chat-old', 'I prefer concise replies.', 10);
  const latest = turn('new', 'chat-new', 'I prefer concise replies.', 20);
  const first = await observeAndProposeBehavior('owner', latest);
  assert.ok(first);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','rejected') WHERE id=?").run(first.id);
  assert.equal(await observeAndProposeBehavior('owner', latest), null);
  assert.equal(proposals().length, 1); assert.equal(proposals()[0]?.status, 'rejected');
});
