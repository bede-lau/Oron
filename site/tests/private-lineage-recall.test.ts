import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { conversationStore } from '../lib/oron/conversations.ts';
import { forgottenContextGuard } from '../lib/oron/private-context-guard.ts';

test('recall uses bounded exact lineage checks and preserves the owner, type and cap rules', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrations = new URL('../drizzle/', import.meta.url);
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }

  const owner = 'lineage-fixture';
  const insert = db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const add = (id: string, kind: string, data: object, actor = owner) => insert.run(id, actor, kind, JSON.stringify(data), 1, 1);
  const tombstone = (key: string, kind: string, id: unknown, actor = owner) => add(key, 'forget-tombstone', {targetKind: kind, targetId: id}, actor);
  const ids = Array.from({length: 104}, (_, i) => `candidate-${i}`);
  const messageData: Record<number, object> = {
    0: {memoryIds: ['looping-memory']},
    3: {provenance: {evidence: {messageId: ids[0]}}},
    15: {conversationId: 'forgotten-chat'},
    16: {memoryId: '7'},
    17: {memoryIds: [7]},
    21: {pageId: 'foreign-wiki'},
    30: {outcomeIds: ['tombstoned-outcome']},
    45: {memoryId: 'unrelated-kind'},
    63: {memoryIds: ['already-removed-memory']},
    64: {memoryIds: ['already-removed-memory']},
    99: {memoryIds: ['already-removed-memory']},
  };
  ids.forEach((id, index) => add(id, 'message', messageData[index] ?? {}));
  add('looping-memory', 'memory', {wikiIds: ['looping-wiki']});
  add('looping-wiki', 'wiki-page', {memoryId: 'looping-memory'});
  add('foreign-wiki', 'wiki-page', {memoryId: 'already-removed-memory'}, 'other-owner');
  tombstone('wiki-fence', 'wiki-page', 'looping-wiki');
  tombstone('conversation-fence', 'conversation', 'forgotten-chat');
  tombstone('numeric-fence', 'memory', 7);
  tombstone('unrelated-owner-fence', 'message', ids[21], 'other-owner');
  tombstone('outcome-fence', 'task-outcome', 'tombstoned-outcome');
  tombstone('other-kind-fence', 'wiki-page', 'unrelated-kind');
  tombstone('absent-memory-fence', 'memory', 'already-removed-memory');
  add('legacy-missing-field', 'forget-tombstone', {targetId: 'unrelated-kind'});
  tombstone('legacy-null-field', 'memory', null);

  const statements: Array<{sql: string; bindings: SQLInputValue[]}> = [];
  function prepare(sql: string, bindings: SQLInputValue[] = []) {
    return {
      bind: (...args: SQLInputValue[]) => prepare(sql, args),
      first: async () => {
        statements.push({sql, bindings});
        return db.prepare(sql).get(...bindings) ?? null;
      },
      all: async () => {
        statements.push({sql, bindings});
        return {results: db.prepare(sql).all(...bindings)};
      },
    };
  }
  const chats = conversationStore({prepare} as unknown as D1Database);
  const input = [ids[0], ids[0], ...ids.slice(1)];
  const forbidden = new Set([0, 3, 15, 17, 30, 63, 64, 99].map(index => ids[index]));
  const passesGuard = (id: string) => {
    const guard = forgottenContextGuard(owner, [{kind: 'message', id}]);
    return !!db.prepare(`SELECT 1 AS ok WHERE 1=1 ${guard.sql}`).get(...guard.bindings);
  };
  for (const id of ids) assert.equal(passesGuard(id), !forbidden.has(id), id);

  assert.deepEqual([...await chats.fencedMessageIds(owner, input, 0)], ids);
  assert.equal(statements.length, 0);
  for (const cap of [1, 16, 17, 64, 100]) {
    statements.length = 0;
    const expected = [...ids.slice(cap), ...ids.slice(0, cap).filter(id => forbidden.has(id))];
    assert.deepEqual([...await chats.fencedMessageIds(owner, input, cap)], expected);
    assert.ok(statements.length <= 1 + Math.ceil(cap / 16), `cap ${cap}: ${statements.length} queries`);
    assert.ok(statements.every(({bindings}) => bindings.length <= 4));
    for (const {sql, bindings} of statements) {
      const details = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bindings).map(row => String(row.detail));
      assert.ok(details.some(detail => /records_forget_lineage_target.*<expr>=\?.*<expr>=\?/.test(detail)), details.join('\n'));
    }
  }
  statements.length = 0;
  assert.deepEqual([...await chats.fencedMessageIds(owner, [ids[16], ids[21], ids[45]])], []);
  assert.equal(statements.length, 1);

  const vaultOwner = 'vault-only-owner';
  const retired = 'retired-vault-note';
  add(retired, 'source', {vaultSyncRetired: 1}, vaultOwner);
  add('active-vault-note', 'source', {}, vaultOwner);
  insert.run('old-invalid-source', vaultOwner, 'source', 'historical invalid JSON', 1, 1);
  add('other-vault-retired', 'source', {vaultSyncRetired: 1}, 'other-owner');
  add('vault-derived-context', 'memory', {sourceRevisions: [{id: retired, revision: 2}]}, vaultOwner);
  const edges = [
    {sourceIds: [retired]},
    {contextSourceIds: [retired]},
    {sourceRevisions: [{id: retired}]},
    {memoryIds: ['vault-derived-context']},
    {sourceIds: ['active-vault-note', 'other-vault-retired']},
    {sourceRevisions: [retired]},
  ];
  const vaultMessages = edges.map((data, index) => {
    const id = 'vault-context-' + index;
    add(id, 'message', data, vaultOwner);
    return id;
  });
  for (const [index, id] of vaultMessages.entries()) {
    const guard = forgottenContextGuard(vaultOwner, [{kind: 'message', id}]);
    assert.equal(!!db.prepare(`SELECT 1 WHERE 1=1 ${guard.sql}`).get(...guard.bindings), index >= 4, id);
  }
  statements.length = 0;
  assert.deepEqual([...await chats.fencedMessageIds(vaultOwner, vaultMessages)], vaultMessages.slice(0, 4));
  const [{sql, bindings}] = statements;
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bindings).map(row => String(row.detail)).join('\n');
  assert.match(plan, /records_retired_vault_source \(owner=\? AND kind=\?\)/);
});
