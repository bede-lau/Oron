import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import test from 'node:test';
import {conversationStore} from '../lib/oron/conversations.ts';

test('first workflow commit seeks the exact head and refuses previously committed assistant request markers across owner chats', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const migrations = new URL('../drizzle/', import.meta.url);
  for (const file of readdirSync(migrations).filter(file => file.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const claims: {sql: string; values: SQLInputValue[]}[] = [];
  function prepare(sql: string, values: SQLInputValue[] = []) {
    return {
      bind: (...next: SQLInputValue[]) => prepare(sql, next),
      first: async () => sqlite.prepare(sql).get(...values) ?? null,
      run: async () => {
        if (sql.includes("SELECT ?,?,'workflow-commit'")) claims.push({sql, values});
        return {meta: {changes: Number(sqlite.prepare(sql).run(...values).changes)}};
      },
    };
  }
  const db = {prepare, batch: async (statements: ReturnType<typeof prepare>[]) => {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }} as unknown as D1Database;
  const rawInsert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const insert = (id: string, kind: string, data: object, owner = 'owner', when = 1) =>
    rawInsert.run(id, owner, kind, JSON.stringify(data), when, when);
  insert('current','conversation',{title:'Synthetic test',messageCount:2});
  insert('other-chat','conversation',{title:'Other chat',messageCount:2});
  insert('head-a','message',{conversationId:'current',role:'user'});
  insert('head-z','message',{conversationId:'current',role:'user'});
  insert('other-assistant','message',{conversationId:'other-chat',role:'assistant',workflowRequestId:'duplicate'});
  insert('foreign-assistant','message',{conversationId:'current',role:'assistant',workflowRequestId:'fresh'},'foreign',2);
  insert('other-user','message',{conversationId:'other-chat',role:'user',workflowRequestId:'fresh'});
  const chats = conversationStore(db);
  const append = (requestId: string, expectedHead: string) =>
    chats.append('owner','current','fixture',{summary:'saved'},
      {workflowRequestId:requestId,deferMemoryJob:true},[],undefined,null,{requestId,expectedHead});

  assert.equal(await append('fresh','head-a'), null);
  assert.equal(await append('duplicate','head-z'), null);
  const saved = await append('fresh','head-z');
  assert.ok(saved);
  assert.equal(await append('fresh',saved.id), null);
  assert.equal((await chats.get('owner','current'))?.messageCount, 4);
  const [{sql, values}] = claims;
  const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + sql).all(...values).map(row => String(row.detail)).join('\n');
  assert.match(plan, /SEARCH h .*records_owner_message_conversation_created \(owner=\? AND kind=\? AND <expr>=\?\)/);
  assert.match(plan, /SEARCH a .*records_workflow_response_request \(owner=\? AND <expr>=\?\)/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});
