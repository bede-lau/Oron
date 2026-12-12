import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import test from 'node:test';

const runtime: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronWorkflowHistoryIndex = runtime;
registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === 'cloudflare:workers'
      ? {url: 'data:text/javascript,export const env=globalThis.__oronWorkflowHistoryIndex;', shortCircuit: true}
      : nextResolve(specifier, context);
  },
});
const store = await import('../lib/oron/workflow-store.ts');
const now = Date.parse('2026-03-04T12:00:00Z');

test('workflow heads, immutable client replays and receipt-bound writes use exact sparse seeks', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  t.mock.method(Date, 'now', () => now);
  const migrations = new URL('../drizzle/', import.meta.url);
  const migration = '0011_workflow_history.sql';
  for (const file of readdirSync(migrations).filter(file => file.endsWith('.sql') && file < migration).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const add = (id: string, kind: string, data: object | string, at = now - 100, owner = 'owner') =>
    insert.run(id, owner, kind, typeof data === 'string' ? data : JSON.stringify(data), at, at);
  const message = (id: string, conversationId: unknown, extras: object = {}, at = now - 100, owner = 'owner') =>
    add(id, 'message', {conversationId, role: 'user', ...extras}, at, owner);

  sqlite.exec('BEGIN');
  for (let i = 0; i < 800; i++) {
    message(`history-${i}`, i % 2 ? 'chat' : 'other-chat');
  }
  add('unrelated-broken', 'legacy-kind', '{ invalid JSON');
  add('chat', 'conversation', {});
  add('empty', 'conversation', {});
  message('head-a', 'chat', {}, now - 10);
  message('head-z', 'chat', {}, now - 10);
  message('later-but-foreign', 'chat', {}, now, 'foreign');
  message('later-but-elsewhere', 'other-chat', {}, now);
  message('number-not-text', 42, {}, now);
  message('text-only', '42', {}, now - 20);
  sqlite.exec('COMMIT');

  // Apply the migration to a populated pre-0011 database.
  sqlite.exec(readFileSync(new URL(migration, migrations), 'utf8'));
  const statements: {sql: string; bindings: SQLInputValue[]}[] = [];
  function prepare(sql: string, bindings: SQLInputValue[] = []) {
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      first: async () => {
        statements.push({sql, bindings});
        return sqlite.prepare(sql).get(...bindings) ?? null;
      },
      run: async () => {
        statements.push({sql, bindings});
        return {success: true, meta: {changes: Number(sqlite.prepare(sql).run(...bindings).changes)}};
      },
    };
  }
  runtime.DB = {prepare};
  assert.equal(await store.conversationHead('owner', 'chat'), 'head-z');
  assert.equal(await store.conversationHead('owner', '42'), 'text-only');
  assert.equal(await store.conversationHead('owner', 'empty'), null);
  assert.equal(await store.conversationHead('foreign', 'chat'), 'later-but-foreign');

  const input = {conversationId: 'chat', identity: 'client' as const, key: 'first', canonicalHash: 'body'};
  const reserved = await store.reserveWorkflowRequest('owner', {...input, head: 'head-z'});
  assert.equal(reserved.created, true);
  const id = reserved.request.id;
  message('answer-a', 'chat', {workflowRequestId: id, role: 'assistant'}, now - 5);
  message('answer-z', 'chat', {workflowRequestId: id, role: 'assistant'}, now - 5);
  message('new-head', 'chat', {workflowRequestId: id}, now);
  message('another-chat-answer', 'other-chat', {workflowRequestId: id, role: 'assistant'}, now);
  message('foreign-answer', 'chat', {workflowRequestId: id, role: 'assistant'}, now, 'foreign');
  message('numeric-answer', 'chat', {workflowRequestId: 42, role: 'assistant'}, now - 2);
  assert.equal(await store.ownWorkflowResponse('owner', 'chat', '42'), null);
  assert.equal((await store.reserveWorkflowRequest('owner', {...input, head: 'new-head'})).replay?.id, 'answer-z');
  await assert.rejects(store.reserveWorkflowRequest('owner', {...input, canonicalHash: 'changed', head: 'new-head'}), store.WorkflowRequestConflict);

  const run = {owner: 'owner', conversationId: 'chat', status: 'running', privacyRevision: 0, lease: {fence: 0, until: 0}};
  add('bound-current', 'workflow-run', {...run, headBinding: {id: 'new-head'}});
  add('bound-stale', 'workflow-run', {...run, headBinding: {id: 'head-z'}});
  add('42', 'workflow-run', {...run, headBinding: {id: 'head-z'}});
  add('bound-empty', 'workflow-run', {...run, conversationId: 'empty', headBinding: {id: null}});
  message('receipt-foreign', 'other-chat', {workflowRunId: 'bound-stale'}, now, 'foreign');
  message('receipt-wrong-case', 'other-chat', {workflowRunId: 'Bound-stale'}, now);
  message('receipt-with-null', 'other-chat', {workflowRunId: null}, now);
  add('non-message-receipt', 'legacy-kind', {workflowRunId: 'bound-stale'});
  assert.equal(await store.claimRun('owner', 'bound-stale'), null);

  const current = await store.claimRun('owner', 'bound-current', now, store.conversationHeadGuard('owner', 'chat', 'new-head'));
  assert.ok(current);
  assert.ok(await store.claimRun('owner', 'bound-empty', now, store.conversationHeadGuard('owner', 'empty', null)));

  // Legacy any-message receipts can bypass the head fence, including a numeric marker for TEXT id 42.
  message('receipt-legacy', 'other-chat', {workflowRunId: 42}, now);
  assert.ok(await store.claimRun('owner', '42'));
  message('next-head', 'chat', {}, now + 1);
  const live = store.runLiveGuard('owner', 'bound-current', current.fence);
  const checkLive = () => prepare(`SELECT 1 AS live WHERE 1${live.sql}`).bind(...live.bindings).first();
  assert.equal(await checkLive(), null);
  await assert.rejects(store.saveRun('owner', current.run, current.fence), store.WorkflowLeaseLost);
  message('receipt-current', 'other-chat', {workflowRunId: 'bound-current'}, now);
  assert.deepEqual({...await checkLive()}, {live: 1});
  assert.equal((await store.saveRun('owner', current.run, current.fence)).id, 'bound-current');

  const planFor = (needle: string) => {
    const found = statements.find(({sql}) => sql.includes(needle));
    assert.ok(found, needle);
    return sqlite.prepare('EXPLAIN QUERY PLAN ' + found.sql).all(...found.bindings).map(row => String(row.detail)).join('\n');
  };
  const headPlan = planFor('SELECT id FROM records WHERE');
  assert.match(headPlan, /records_owner_message_conversation_created \(owner=\? AND kind=\? AND <expr>=\?\)/);
  assert.doesNotMatch(headPlan, /TEMP B-TREE/);
  const replayPlan = planFor('$.workflowRequestId');
  assert.match(replayPlan, /records_workflow_response_request \(owner=\? AND <expr>=\? AND <expr>=\?\)/);
  assert.doesNotMatch(replayPlan, /TEMP B-TREE/);
  const claimPlan = planFor('SELECT hm.id FROM records hm');
  assert.match(claimPlan, /records_workflow_receipt_run \(owner=\? AND <expr>=\?\)/);
  assert.match(claimPlan, /SEARCH h[mb].*records_owner_message_conversation_created \(owner=\? AND kind=\? AND <expr>=\?\)/);
  assert.doesNotMatch(claimPlan, /TEMP B-TREE/);
});
