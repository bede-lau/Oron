import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';
import type { CompositionIntent } from '../lib/oron/integration-admission';

const environment: Data = {};
(globalThis as unknown as Data).__oronCompositionRequestIdentityEnv = environment;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronCompositionRequestIdentityEnv', shortCircuit: true };
  if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
} });

const store = await import('../lib/oron/composition-store');
type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: () => Promise<unknown>; all: () => Promise<{ results: unknown[] }>; run: () => Promise<{ meta: { changes: number } }> };

function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...bound) => prepare(sql, bound), first: async () => sqlite.prepare(sql).get(...values) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  environment.DB = { prepare, batch: async (statements: Statement[]) => { sqlite.exec('BEGIN'); try { const output = []; for (const statement of statements) output.push(await statement.run()); sqlite.exec('COMMIT'); return output; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
  for (const [id, owner] of [['conversation', 'owner'], ['other-conversation', 'owner'], ['other-owner-conversation', 'other-owner']] as const) sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, owner, 'conversation', '{}', 1, 1);
}

const intent: CompositionIntent = { request: 'Check Gmail for Atlas and my calendar tomorrow.', lanes: ['calendar', 'gmail'], scopes: { calendar: 'Check my calendar tomorrow', gmail: 'Check Gmail for Atlas' } };

test('a stable transport request replays exactly, while a new transport turn with identical text gets fresh work', async t => {
  fixture(t);
  const first = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: 'head-before-request', requestId: 'telegram-update-101' });
  const retry = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: 'different-retry-head-is-ignored-for-a-stable-request', requestId: 'telegram-update-101' });
  const nextTurn = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: 'head-before-request', requestId: 'telegram-update-102' });
  assert.equal(first.created, true);
  assert.equal(retry.created, false, 'the same transport request reuses its reads and review records');
  assert.equal(retry.parent.id, first.parent.id);
  assert.equal(nextTurn.created, true, 'identical words in a later transport turn are a fresh request');
  assert.notEqual(nextTurn.parent.id, first.parent.id);
});

test('unkeyed direct asks are idempotent only at the same conversation head and remain owner/conversation isolated', async t => {
  fixture(t);
  const initial = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: 'assistant-1' });
  const retry = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: 'assistant-1' });
  const afterAcknowledgement = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: 'assistant-2' });
  const otherConversation = await store.reserveComposition('owner', { conversationId: 'other-conversation', intent, head: 'assistant-1' });
  const otherOwner = await store.reserveComposition('other-owner', { conversationId: 'other-owner-conversation', intent, head: 'assistant-1' });
  assert.equal(retry.parent.id, initial.parent.id);
  assert.equal(retry.created, false);
  for (const candidate of [afterAcknowledgement, otherConversation, otherOwner]) {
    assert.equal(candidate.created, true);
    assert.notEqual(candidate.parent.id, initial.parent.id);
  }
});

test('a cancelled transport request cannot revive, but a fresh request key creates a new approval chain', async t => {
  fixture(t);
  const first = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null, requestId: 'web-request-1' });
  await store.cancelComposition('owner', first.parent.id);
  const replay = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null, requestId: 'web-request-1' });
  const fresh = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null, requestId: 'web-request-2' });
  assert.equal(replay.created, false);
  assert.equal(replay.parent.id, first.parent.id);
  assert.equal(replay.parent.status, 'cancelled');
  assert.equal(fresh.created, true);
  assert.notEqual(fresh.parent.id, first.parent.id);
  assert.equal(fresh.parent.cancelled, false);
});

test('an individual action keeps its own evidence selector without grouped-action metadata', async t => {
  fixture(t);
  const actionIntent: CompositionIntent = {
    request: 'Read Gmail for Atlas and create a task using the Gmail summary.',
    lanes: ['private_reads', 'action_task'],
    scopes: { private_reads: 'Read Gmail for Atlas', action_task: 'Create a task using the Gmail summary' },
    privateScopes: { gmail: 'Read Gmail for Atlas' },
  };
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent: actionIntent, head: null, requestId: 'individual-action-1' });
  const children = await store.compositionChildren('owner', reserved.parent.id);
  const reads = children.find(child => child.lane === 'private_reads')!;
  const task = children.find(child => child.lane === 'action_task')!;
  assert.deepEqual(task.evidenceProviders, ['gmail']);
  assert.deepEqual(task.dependsOn, [reads.id]);
});
