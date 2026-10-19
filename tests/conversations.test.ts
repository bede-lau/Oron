import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { conversationStore, conversationTitle } from '../lib/oron/conversations.ts';

/** Exercise the actual owner/pagination SQL against SQLite, without model calls. */
function fixture(t: { after: (callback: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  const hooks: { beforeFirst?: (sql: string, values: (string | number | null)[]) => Promise<void> } = {};
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL); CREATE INDEX records_owner_message_conversation_created ON records (owner,kind,data ->> '$.conversationId',created_at,id) WHERE kind = 'message'");
  function prepare(sql: string, values: (string | number | null)[] = []) {
    return {
      bind: (...bound: (string | number | null)[]) => prepare(sql, bound),
      first: async () => { await hooks.beforeFirst?.(sql, values); return sqlite.prepare(sql).get(...values) || null; },
      all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
      run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
    };
  }
  const database = {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      sqlite.exec('BEGIN');
      try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  } as unknown as D1Database;
  return { sqlite, chats: conversationStore(database), hooks };
}

test('legacy migration retains every old message, timestamp and owner and is idempotent', async t => {
  const { sqlite, chats } = fixture(t);
  const insert = sqlite.prepare("INSERT INTO records VALUES (?,?,'message',?,?,?)");
  for (let i = 0; i < 105; i++) insert.run(`old-${i}`, 'owner', JSON.stringify({ role: i % 2 ? 'assistant' : 'user', content: `Old ${i}` }), i + 1, i + 1);
  insert.run('other', 'other-owner', JSON.stringify({ role: 'user', content: 'Private' }), 1000, 1000);
  const first = await chats.list('owner');
  const second = await chats.list('owner');
  assert.equal(first.conversations.length, 1);
  assert.deepEqual(second, first);
  assert.equal(first.conversations[0].title, 'Earlier conversation');
  assert.equal(first.conversations[0].messageCount, 105);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind='message'").get()?.count, 105);
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='other'").get()?.data)).conversationId, undefined);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM keys WHERE key='legacy-conversations:owner'").get()?.count, 1);
  const thread = await chats.messages('owner', first.conversations[0].id);
  assert.equal(thread?.messages[0].createdAt, 66);
  assert.equal(thread?.messages.at(-1)?.createdAt, 105);
});

test('conversation history and reply context never include another chat or owner', async t => {
  const { chats } = fixture(t);
  const a = await chats.create('owner'); const b = await chats.create('owner');
  await chats.append('owner', a.id, 'First chat secret', { summary: 'A' });
  await chats.append('owner', b.id, 'Second chat secret', { summary: 'B' });
  const context = await chats.messages('owner', a.id, null, 16);
  assert.deepEqual(context?.messages.map(m => m.content), ['First chat secret', { summary: 'A' }]);
  assert.equal(await chats.get('other-owner', a.id), null);
  assert.equal(await chats.messages('other-owner', a.id), null);
  assert.equal(await chats.append('other-owner', a.id, 'intrusion', {}), null);
  assert.equal(await chats.remove('other-owner', a.id), false);
  assert.equal((await chats.messages('owner', a.id))?.messages.length, 2);
});

test('conversation append validates source rows without mistaking provider page IDs for wiki ancestry', async t => {
  const {sqlite, chats} = fixture(t);
  const sources = [
    {id: 'notion-source', provider: 'notion', pageId: 'external-notion-page'},
    {id: 'github-source', provider: 'github', repo: 'org/private-repo', externalPageId: 'external-github-page'},
    {id: 'drive-source', provider: 'google-drive', externalPageId: 'external-drive-file'},
  ];
  for (const source of sources) {
    sqlite.prepare("INSERT INTO records VALUES (?,?,'source',?,1,1)").run(source.id, 'owner', JSON.stringify({...source, status: 'ready', revision: 1}));
    const chat = await chats.create('owner');
    const appended = await chats.append('owner', chat.id, 'Use current source evidence', {summary: 'Validated'}, {
      sourceIds: [source.id], sourceRevisions: [{id: source.id, revision: 1}],
    });
    assert.ok(appended, `${source.provider} source should remain eligible`);
  }

  sqlite.prepare("INSERT INTO records VALUES ('revoked-source','owner','source',?,1,1)").run(JSON.stringify({provider: 'notion', pageId: 'external-page', status: 'revoked', revision: 2}));
  const revokedChat = await chats.create('owner');
  assert.equal(await chats.append('owner', revokedChat.id, 'Use revoked source', {summary: 'Must be rejected'}, {
    sourceIds: ['revoked-source'], sourceRevisions: [{id: 'revoked-source', revision: 2}],
  }), null);
});

test('conversation append follows a wiki page internal pageId and respects its forget fence', async t => {
  const {sqlite, chats} = fixture(t);
  sqlite.prepare("INSERT INTO records VALUES ('wiki-parent','owner','wiki-page',?,1,1)").run(JSON.stringify({title: 'Parent', content: 'Private wiki fact'}));
  sqlite.prepare("INSERT INTO records VALUES ('wiki-child','owner','wiki-page',?,1,1)").run(JSON.stringify({title: 'Child', content: 'Derived wiki fact', pageId: 'wiki-parent'}));
  const firstChat = await chats.create('owner');
  assert.ok(await chats.append('owner', firstChat.id, 'Use wiki context', {summary: 'Allowed while current'}, {wikiIds: ['wiki-child']}));

  sqlite.prepare("INSERT INTO records VALUES ('wiki-fence','owner','forget-tombstone',?,2,2)").run(JSON.stringify({targetKind: 'wiki-page', targetId: 'wiki-parent'}));
  const secondChat = await chats.create('owner');
  assert.equal(await chats.append('owner', secondChat.id, 'Reuse forgotten wiki context', {summary: 'Must be rejected'}, {wikiIds: ['wiki-child']}), null);
});

test('first prompt names the chat once and appends keep stable chronological order', async t => {
  const { chats } = fixture(t);
  const chat = await chats.create('owner');
  await chats.append('owner', chat.id, '  Plan\n my week  ', { summary: 'First answer' });
  const last = await chats.append('owner', chat.id, 'Different prompt', { summary: 'Second answer' });
  assert.equal(last?.conversation.title, 'Plan my week');
  assert.equal(last?.conversation.preview, 'Second answer');
  assert.equal(last?.conversation.messageCount, 4);
  const thread = (await chats.messages('owner', chat.id))!;
  assert.deepEqual(thread.messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.ok(thread.messages.every((m, i) => i === 0 || m.createdAt > thread.messages[i - 1].createdAt));
  assert.equal(conversationTitle('a'.repeat(100)).length, 80);
});

test('history search shows readable structured assistant replies and preserves user JSON text', async t => {
  const { chats } = fixture(t);
  const chat = await chats.create('owner');
  const reply = {
    summary: 'Use **the north entrance**.',
    sections: [{ title: 'Before you go', items: ['Check the _perimeter seal_.'] }],
    sources: [{ title: 'Building access guide', url: 'https://example.com/access' }],
    followUp: 'Ask facilities about the spare key.',
  };
  await chats.append('owner', chat.id, 'How do I enter?', reply);

  const sectionMatch = await chats.search('owner', 'perimeter seal');
  assert.equal(sectionMatch.matches.length, 1);
  assert.match(sectionMatch.matches[0].snippet, /Use the north entrance\./);
  assert.match(sectionMatch.matches[0].snippet, /Before you go/);
  assert.match(sectionMatch.matches[0].snippet, /Check the perimeter seal\./);
  assert.match(sectionMatch.matches[0].snippet, /Ask facilities about the spare key\./);
  assert.match(sectionMatch.matches[0].snippet, /Building access guide/);
  assert.doesNotMatch(sectionMatch.matches[0].snippet, /"(?:summary|sections|sources|followUp)"/);
  assert.doesNotMatch(sectionMatch.matches[0].snippet, /\*\*/);

  const userJson = '{"summary":"keep these literal keys"}';
  await chats.append('owner', chat.id, userJson, { summary: 'Acknowledged.' });
  const userMatch = await chats.search('owner', 'literal keys');
  assert.equal(userMatch.matches.length, 1);
  assert.equal(userMatch.matches[0].snippet, userJson);
});

test('history search keeps long and serialized assistant reply text without wrapper-only matches', async t => {
  const { chats } = fixture(t);
  const chat = await chats.create('owner');
  await chats.append('owner', chat.id, 'Find the old procedure.', {
    summary: `${'Previously documented guidance. '.repeat(18)}Needle beyond the old display limit.`,
    sections: [{ title: 'Old process', items: ['Check the archive ledger.'] }],
    sources: [{ title: 'Archive handbook', url: 'https://example.com/archive' }],
    followUp: null,
  });
  const longMatch = await chats.search('owner', 'needle');
  assert.equal(longMatch.matches.length, 1);
  assert.match(longMatch.matches[0].snippet, /Needle beyond the old display limit/);
  assert.doesNotMatch(longMatch.matches[0].snippet, /"summary"/);

  const serializedReply = JSON.stringify({
    summary: 'Use the serialized landmark.',
    sections: [{ title: 'Finding it', items: ['Turn beside the stone arch.'] }],
    sources: [{ title: 'Route notes', url: 'https://example.com/route' }],
    followUp: 'Confirm the gate is open.',
  });
  await chats.append('owner', chat.id, 'Find the alternate procedure.', serializedReply);
  const serializedMatch = await chats.search('owner', 'serialized landmark');
  assert.equal(serializedMatch.matches.length, 1);
  assert.match(serializedMatch.matches[0].snippet, /Use the serialized landmark\./);
  assert.match(serializedMatch.matches[0].snippet, /Turn beside the stone arch\./);
  assert.doesNotMatch(serializedMatch.matches[0].snippet, /"(?:summary|sections|sources|followUp)"/);

  const wrapperOnly = await chats.search('owner', 'sections');
  assert.equal(wrapperOnly.matches.length, 0);
});

test('history search overlaps bounded owner-scoped lookups and keeps ranked order when a conversation is deleted', async t => {
  const { sqlite, chats, hooks } = fixture(t);
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 9; i++) {
    insert.run(`chat-${i}`, 'owner', 'conversation', JSON.stringify({ title: `Chat ${i}`, preview: '', messageCount: 1 }), i + 1, i + 1);
    insert.run(`message-${i}`, 'owner', 'message', JSON.stringify({ role: 'user', content: `needle ${i}`, conversationId: `chat-${i}` }), i + 1, i + 1);
  }
  insert.run('foreign-chat', 'other', 'conversation', JSON.stringify({ title: 'Foreign' }), 20, 20);
  insert.run('foreign-message', 'other', 'message', JSON.stringify({ role: 'user', content: 'needle foreign', conversationId: 'foreign-chat' }), 20, 20);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started = 0;
  hooks.beforeFirst = async (sql, values) => {
    if (sql.includes("kind='conversation' AND id=?")) {
      assert.equal(values[0], 'owner'); started++;
      await gate;
    }
  };
  const pending = chats.search('owner', 'needle', { limit: 10 });
  await new Promise<void>(resolve => setImmediate(resolve));
  const startedBeforeRelease = started;
  sqlite.prepare("DELETE FROM records WHERE owner='owner' AND kind='conversation' AND id='chat-5'").run();
  release();
  const result = await pending;
  assert.equal(startedBeforeRelease, 8);
  assert.deepEqual(result.matches.map(match => match.message.id), ['message-8', 'message-7', 'message-6', 'message-4', 'message-3', 'message-2', 'message-1', 'message-0']);
  assert.ok(result.matches.every(match => match.conversation.id !== 'foreign-chat'));
});

test('all older messages remain accessible across cursor pages without duplication', async t => {
  const { chats } = fixture(t);
  const chat = await chats.create('owner');
  for (let i = 0; i < 51; i++) await chats.append('owner', chat.id, `Prompt ${i}`, { summary: `Answer ${i}` });
  let page = (await chats.messages('owner', chat.id))!;
  const ids = page.messages.map(m => m.id);
  assert.equal(ids.length, 40);
  while (page.olderCursor) { page = (await chats.messages('owner', chat.id, page.olderCursor))!; ids.push(...page.messages.map(m => m.id)); }
  assert.equal(ids.length, 102);
  assert.equal(new Set(ids).size, 102);
});

test('conversation page query uses the owner and conversation index', async t => {
  const { sqlite, chats } = fixture(t);
  const chat = await chats.create('owner');
  await chats.append('owner', chat.id, 'Indexed', { summary: 'Answer' });
  const plan = sqlite.prepare("EXPLAIN QUERY PLAN SELECT * FROM records WHERE owner=? AND kind='message' AND data ->> '$.conversationId'=? ORDER BY created_at DESC,id DESC LIMIT ?").all('owner', chat.id, 41);
  assert.match(JSON.stringify(plan), /records_owner_message_conversation_created/);
});

test('all chats remain accessible beyond the first history page', async t => {
  const { chats } = fixture(t);
  for (let i = 0; i < 57; i++) await chats.create('owner');
  const page = await chats.list('owner');
  assert.equal(page.conversations.length, 50);
  assert.ok(page.nextCursor);
  const next = await chats.list('owner', page.nextCursor);
  assert.equal(next.conversations.length, 7);
  assert.equal(next.nextCursor, null);
  assert.equal(new Set([...page.conversations, ...next.conversations].map(c => c.id)).size, 57);
  await assert.rejects(chats.list('owner', 'malformed'), /cursor is invalid/);
});

test('delete removes only the selected chat and prevents a late answer resurrecting it', async t => {
  const { chats, sqlite } = fixture(t);
  const a = await chats.create('owner'); const b = await chats.create('owner');
  await chats.append('owner', a.id, 'A', {}); await chats.append('owner', b.id, 'B', {});
  sqlite.prepare("INSERT INTO records VALUES ('memory','owner','memory','{}',1,1)").run();
  assert.equal(await chats.remove('owner', a.id), true);
  assert.equal(await chats.append('owner', a.id, 'Late answer', {}), null);
  assert.equal(await chats.messages('owner', a.id), null);
  assert.equal((await chats.messages('owner', b.id))?.messages.length, 2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory'").get()?.count, 1);
});

test('Telegram and brief callers retain a stable default stream separate from new web chats', async t => {
  const { chats } = fixture(t);
  const web = await chats.create('owner');
  const activity = await chats.defaultConversation('owner');
  await chats.append('owner', activity.id, 'Telegram question', { summary: 'Answer' });
  assert.equal((await chats.defaultConversation('owner')).id, activity.id);
  assert.notEqual(activity.id, web.id);
  assert.equal((await chats.messages('owner', web.id))?.messages.length, 0);
});

test('live Gmail answers atomically require the same owner connection without persisting credentials',async t=>{
 const {chats,sqlite}=fixture(t);const chat=await chats.create('owner');
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:'sealed-access',googleRefreshToken:'sealed-refresh'}));
 const guard={field:'googleRefreshToken' as const,value:'sealed-refresh'};
 const accepted=await chats.append('owner',chat.id,'Older email?',{summary:'Verified'}, {},[],guard);assert.ok(accepted);
 const stored=sqlite.prepare("SELECT data FROM records WHERE kind='message'").all().map(row=>String(row.data)).join('');assert.ok(!stored.includes('sealed-refresh'));assert.ok(!stored.includes('sealed-access'));
 sqlite.prepare("UPDATE keys SET value='{}' WHERE key='settings:owner'").run();
 assert.equal(await chats.append('owner',chat.id,'Disconnected?',{}, {},[],guard),null);
 sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({googleAccessToken:'new-access',googleRefreshToken:'new-connection'}),'settings:owner');
 assert.equal(await chats.append('owner',chat.id,'New account?',{}, {},[],guard),null);assert.equal((await chats.messages('owner',chat.id))?.messages.length,2);
});
