import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { conversationStore, conversationTitle } from '../lib/oron/conversations.ts';
import { observeBehaviorCorrection } from '../lib/oron/behavior-learning.ts';
import { memoryProposalStore } from '../lib/oron/memory-proposals.ts';

/** Exercise the actual owner/pagination SQL against SQLite, without model calls. */
function fixture(t: { after: (callback: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  type QueryHook = (sql: string, values: (string | number | null)[]) => Promise<void>;
  const hooks: { beforeFirst?: QueryHook; beforeAll?: QueryHook; afterAll?: (sql: string) => Promise<void> } = {};
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL); CREATE INDEX records_owner_message_conversation_created ON records (owner,kind,data ->> '$.conversationId',created_at,id) WHERE kind = 'message'");
  function prepare(sql: string, values: (string | number | null)[] = []) {
    return {
      bind: (...bound: (string | number | null)[]) => prepare(sql, bound),
      first: async () => { await hooks.beforeFirst?.(sql, values); return sqlite.prepare(sql).get(...values) || null; },
      all: async () => { await hooks.beforeAll?.(sql, values); const results = sqlite.prepare(sql).all(...values); await hooks.afterAll?.(sql); return { results }; },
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
  return { sqlite, database, chats: conversationStore(database), hooks };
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

test('history search accepts long and multibyte literal tokens under D1 pattern limits',async t=>{
 const {sqlite,chats}=fixture(t);
 sqlite.function('like',{varargs:true},(pattern)=>{assert.ok(new TextEncoder().encode(String(pattern)).length<=50,'D1 LIKE pattern limit');return 0;});
 const chat=await chats.create('owner'),terms=['identifier'+ 'x'.repeat(60),'日'.repeat(20)];
 await chats.append('owner',chat.id,terms.join(' '),{summary:'Recorded'});
 for(const term of terms){const result=await chats.search('owner',term);assert.equal(result.matches.length,1);assert.equal(result.matches[0].conversation.id,chat.id);}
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

test('history search hydrates one deduplicated owner snapshot per rank group and drops missing parents in order', async t => {
  const { sqlite, chats, hooks } = fixture(t);
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 12; i++) {
    insert.run(`chat-${i}`, 'owner', 'conversation', JSON.stringify({ title: `Chat ${i}`, preview: '', messageCount: 1 }), i + 1, i + 1);
    const conversationId = i === 11 ? 'chat-9' : `chat-${i}`;
    insert.run(`message-${i}`, 'owner', 'message', JSON.stringify({ role: 'user', content: `needle ${i}`, conversationId }), i + 1, i + 1);
  }
  insert.run('foreign-chat', 'other', 'conversation', JSON.stringify({ title: 'Foreign' }), 20, 20);
  for (const owner of ['owner','other']) {
    insert.run('foreign-parent-message:'+owner, owner, 'message',
      JSON.stringify({ role: 'user', content: 'needle foreign', conversationId: 'foreign-chat' }), 20, 20);
  }
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const hydration: (string|number|null)[][] = [];
  hooks.beforeAll = async (sql, values) => {
    if (sql.includes('WITH requested_record_ids(id)')) {
      hydration.push(values);
      await gate;
    }
  };
  const pending = chats.search('owner', 'needle', { limit: 12 });
  await new Promise<void>(resolve => setImmediate(resolve));
  const firstBeforeRelease = hydration.slice();
  sqlite.prepare("DELETE FROM records WHERE owner='owner' AND kind='conversation' AND id='chat-5'").run();
  sqlite.prepare("UPDATE records SET owner='other' WHERE owner='owner' AND kind='conversation' AND id='chat-6'").run();
  release();
  const result = await pending;
  assert.deepEqual(firstBeforeRelease, [['chat-9','chat-10','chat-8','chat-7','chat-6','chat-5','chat-4','owner','conversation']]);
  assert.deepEqual(hydration[1], ['chat-3','chat-2','chat-1','chat-0','owner','conversation']);
  assert.equal(hydration.length,2);
  assert.deepEqual(result.matches.map(match => [match.message.id,match.conversation.id]), [
    ['message-11','chat-9'], ['message-10','chat-10'], ['message-9','chat-9'], ['message-8','chat-8'], ['message-7','chat-7'],
    ['message-4','chat-4'], ['message-3','chat-3'], ['message-2','chat-2'], ['message-1','chat-1'], ['message-0','chat-0'],
  ]);
});

test('ranked history retains legacy numeric conversation linkage alongside a text parent', async t => {
  const { sqlite,chats } = fixture(t);
  const insert=sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  for (const [id,conversationId,when] of [['42.5',42.5,1],['other-chat','other-chat',2]] as const) {
    insert.run(id,'owner','conversation','{"title":"Legacy fixture"}',when,when);
    insert.run(id+'-message','owner','message',JSON.stringify({role:'user',content:'legacy needle',conversationId}),when,when);
  }
  const result=await chats.search('owner','legacy needle');
  assert.deepEqual(result.matches.map(match=>[match.message.id,match.conversation.id]),
    [['other-chat-message','other-chat'],['42.5-message','42.5']]);
});

test('scoped recall and workspace agree on legacy attachment cutoffs at tied timestamps', async t => {
  const { sqlite, chats } = fixture(t);
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const variants = [
    { value: [], fenced: false }, { value: '[]', fenced: false }, { value: { id: 'object' }, fenced: false },
    { value: [{ id: 'upload' }], fenced: true }, { value: '[{"id":"encoded"}]', fenced: true },
    { value: 'uncertain legacy upload', fenced: true },
  ];
  for (const [index, { value, fenced }] of variants.entries()) {
    const owner = `owner-${index}`;
    const chat = `chat-${index}`;
    const prefix = chat + '-';
    insert.run(chat, owner, 'conversation', JSON.stringify({ title: 'Fixture' }), 1, 3);
    const message = (id: string, time: number, role: string, content: string, details = {}) =>
      insert.run(prefix + id, owner, 'message', JSON.stringify({
        conversationId: chat, role, content, sourceIds: ['selected'], ...details,
      }), time, time);
    message('before', 1, 'user', 'alpha before');
    message('a-neighbor', 2, 'assistant', 'alpha neighbor');
    message('b-upload', 2, 'user', 'upload', { attachments: value });
    message('c-after', 3, 'user', 'alpha after');
    message('d-explicit', 3, 'assistant', 'alpha explicit', { unscopedContext: false });

    const history = await chats.messages(owner, chat);
    assert.deepEqual(history?.messages.map(item => item.unscopedContext),
      [undefined, fenced ? true : undefined, fenced ? true : undefined, fenced ? true : undefined, false]);
    const { matches } = await chats.search(owner, 'alpha', { selectedSourceIds: ['selected'], adjacent: true });
    assert.deepEqual(matches.map(item => item.message.id), (fenced
      ? ['d-explicit', 'before']
      : ['d-explicit', 'c-after', 'a-neighbor', 'before']).map(id => prefix + id));
    const before = matches.find(item => item.message.id === prefix + 'before');
    assert.equal(before?.adjacent?.message.id, fenced ? undefined : prefix + 'a-neighbor');
    const explicit = matches.find(item => item.message.id === prefix + 'd-explicit');
    assert.equal(explicit?.adjacent?.message.id, fenced ? undefined : prefix + 'c-after');
  }
});

test('forgetting a conversation also removes behavior proposals and approved memories that cite it', async t => {
  const { sqlite, chats } = fixture(t);
  const chat = await chats.create('owner');
  const other = await chats.create('owner');
  const behaviorKey=observeBehaviorCorrection({messageId:'behavior-one',conversationId:chat.id,observedAt:10,content:'I prefer concise replies.'})!.behaviorKey;
  const evidence = [
    { messageId: 'behavior-one', conversationId: chat.id, observedAt: 10, quote: 'I prefer concise replies.' },
    { messageId: 'behavior-two', conversationId: other.id, observedAt: 20, quote: 'I prefer concise replies.' },
  ];
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,10,10)").run('behavior-one','owner','message',JSON.stringify({role:'user',conversationId:chat.id,content:'I prefer concise replies.'}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,20,20)").run('behavior-two','owner','message',JSON.stringify({role:'user',conversationId:other.id,content:'I prefer concise replies.'}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,30,30)").run('behavior-memory','owner','memory',JSON.stringify({origin:'behavior-correction',behaviorKey,behaviorEvidence:evidence}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,30,30)").run('behavior-version','owner','memory-version',JSON.stringify({memoryId:'behavior-memory'}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,30,30)").run('behavior-proposal','owner','memory-proposal',JSON.stringify({conversationId:other.id,behaviorKey,behaviorEvidence:evidence,status:'rejected'}));

  assert.equal(await chats.remove('owner', chat.id), true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE id IN ('behavior-memory','behavior-version','behavior-proposal')").get()?.count, 0);
  const suppression=sqlite.prepare("SELECT id,data FROM records WHERE owner='owner' AND kind='behavior-suppression'").get() as {id:string;data:string}|undefined;
  assert.ok(suppression); assert.notEqual(suppression.id,behaviorKey); assert.equal(JSON.stringify(suppression).includes('concise'),false);
});

test('deleting evidence for a pending habit removes the proposal without suppressing future corrections', async t => {
  const {sqlite,chats}=fixture(t);const chat=await chats.create('owner'),other=await chats.create('owner');
  const evidence=[{messageId:'pending-one',conversationId:chat.id,observedAt:10,quote:'I prefer concise replies.'},{messageId:'pending-two',conversationId:other.id,observedAt:20,quote:'I prefer concise replies.'}];
  const behaviorKey=observeBehaviorCorrection({messageId:'pending-one',conversationId:chat.id,observedAt:10,content:'I prefer concise replies.'})!.behaviorKey;
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,10,10)").run('pending-one','owner','message',JSON.stringify({role:'user',conversationId:chat.id,content:'I prefer concise replies.'}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,20,20)").run('pending-two','owner','message',JSON.stringify({role:'user',conversationId:other.id,content:'I prefer concise replies.'}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,30,30)").run('pending-proposal','owner','memory-proposal',JSON.stringify({behaviorKey,behaviorEvidence:evidence,status:'pending'}));
  assert.equal(await chats.remove('owner',chat.id),true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind='behavior-suppression'").get()?.count,0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE id='pending-proposal'").get()?.count,0);
});

test('conversation deletion fences an approval that races after the behavior snapshot', async t => {
  const {sqlite,database,chats,hooks}=fixture(t), chat=await chats.create('owner'), other=await chats.create('owner');
  const first=observeBehaviorCorrection({messageId:'race-one',conversationId:chat.id,observedAt:10,content:'I prefer concise replies.'})!;
  const second=observeBehaviorCorrection({messageId:'race-two',conversationId:other.id,observedAt:20,content:'I prefer concise replies.'})!;
  const evidence=[first,second].map(({messageId,conversationId,observedAt,quote})=>({messageId,conversationId,observedAt,quote}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,10,10)").run('race-one','owner','message',JSON.stringify({role:'user',conversationId:chat.id,content:first.quote}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,20,20)").run('race-two','owner','message',JSON.stringify({role:'user',conversationId:other.id,content:second.quote}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,30,30)").run('race-answer','owner','message',JSON.stringify({role:'assistant',conversationId:chat.id,content:{summary:'Saved answer'},sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[]}));
  sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,30,30)").run('race-outcome','owner','task-outcome',JSON.stringify({result:'answered',conversationId:chat.id,observableResult:{messageId:'race-answer'},sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[]}));
  sqlite.prepare('INSERT INTO keys VALUES(?,?,1)').run('settings:owner',JSON.stringify({memoryLearning:{enabled:true}}));
  const store=memoryProposalStore(database), proposal=await store.create('owner',{outcomeId:'race-outcome',title:'Reply style',content:first.quote,behaviorKey:first.behaviorKey,behaviorEvidence:evidence});
  let approvalError:unknown;
  hooks.afterAll=async sql=>{
    if(!sql.includes('SELECT kind,data FROM records')||!sql.includes('$.behaviorEvidence'))return;
    hooks.afterAll=undefined;
    try{await store.approve('owner',proposal.id);}catch(error){approvalError=error;}
  };
  assert.equal(await chats.remove('owner',chat.id),true);
  assert.match(String(approvalError),/changed|forgotten/i);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind='memory' AND json_extract(data,'$.behaviorKey')=?").get(first.behaviorKey)?.count,0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind='memory-proposal' AND id=?").get(proposal.id)?.count,0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind='behavior-suppression'").get()?.count,0);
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

test('deleting the default chat persists a fresh default identity and keeps the old tombstone', async t => {
  const { sqlite, chats } = fixture(t);
  const first = await chats.defaultConversation('owner');
  assert.equal(first.id, 'legacy:owner');
  assert.equal(await chats.remove('owner', first.id), true);
  const second = await chats.defaultConversation('owner');
  assert.notEqual(second.id, first.id);
  assert.equal((await chats.defaultConversation('owner')).id, second.id, 'the fresh identity is persisted');
  const tombstones = () => (sqlite.prepare("SELECT json_extract(data,'$.targetId') AS id FROM records WHERE kind='forget-tombstone'").all() as Array<{ id: string }>).map(row => row.id);
  assert.ok(tombstones().includes('legacy:owner'), 'the deleted ID stays fenced');
  assert.equal(await chats.get('owner', 'legacy:owner'), null, 'the deleted ID is never recreated');
  assert.ok(await chats.append('owner', second.id, 'Fresh question', { summary: 'Fresh answer' }), 'fresh delivery commits');
  assert.equal(await chats.remove('owner', second.id), true);
  const third = await chats.defaultConversation('owner');
  assert.ok(![first.id, second.id].includes(third.id));
  assert.ok(tombstones().includes(second.id));
});

test('review 13: a default identity deleted between lookup and creation is never recreated; resolution rotates', async t => {
  const { sqlite, chats, hooks } = fixture(t);
  const first = await chats.defaultConversation('owner');
  await chats.remove('owner', first.id);
  // Fix the next fresh identity, then interleave a concurrent create+delete of it before our creation.
  sqlite.prepare("INSERT INTO keys VALUES ('default-conversation:owner','default:raced',1)").run();
  let raced = false;
  hooks.beforeFirst = async (sql, values) => {
    if (!raced && sql.includes("kind='conversation' AND id=?") && values.includes('default:raced')) {
      raced = true;
      sqlite.prepare("INSERT INTO records VALUES ('default:raced','owner','conversation','{\"title\":\"Assistant activity\",\"preview\":\"\",\"messageCount\":0}',2,2)").run();
      hooks.beforeFirst = undefined;
      await chats.remove('owner', 'default:raced');
    }
  };
  const resolved = await chats.defaultConversation('owner');
  assert.ok(raced);
  assert.ok(![first.id, 'default:raced'].includes(resolved.id), 'the concurrently deleted identity is not revived');
  assert.equal(await chats.get('owner', 'default:raced'), null);
  await assert.rejects(chats.create('owner', 'default:raced'), /could not be created/, 'creation is fenced by the tombstone');
  assert.ok(await chats.append('owner', resolved.id, 'Fresh', { summary: 'Answer' }));
});

test('the history chronology migration keeps search ordering and scope on existing records', async t => {
  const {sqlite, chats, hooks} = fixture(t);
  sqlite.exec('CREATE INDEX records_owner_kind ON records(owner,kind,updated_at)');
  const first = await chats.create('owner', 'chat-a');
  const second = await chats.create('owner', 'chat-b');
  await chats.ensureLegacy('owner');
  const insert = sqlite.prepare("INSERT INTO records VALUES (?,?,'message',?,?,?)");
  for(let i=0;i<300;i++){
    const role = i%2 ? 'assistant' : 'user';
    const summary = 'Copper records '+i;
    const createdAt = Math.floor(i/4)+1;
    insert.run('item-'+String(i).padStart(3,'0'),'owner',JSON.stringify({
      conversationId:i%2?first.id:second.id,role,content:role==='assistant'?{summary}:summary,sourceIds:[i%3?'selected':'other'],
      ...(i%7===0?{privateCalculation:true}:{}),
    }),createdAt,301-i);
  }
  insert.run('detached','owner',JSON.stringify({conversationId:'absent',role:'user',content:'Copper detached'}),500,500);
  insert.run('foreign','other-owner',JSON.stringify({conversationId:first.id,role:'user',content:'Copper foreign'}),500,500);

  const options = [{limit:50},{selectedSourceIds:['selected'],excludePrivateCalculations:true},{onlyConversationId:first.id,adjacent:true}];
  const searchAll = () => Promise.all(options.map(scope=>chats.search('owner','copper',scope)));
  const before = await searchAll();
  assert.equal(before[0].matches.length,50);
  assert.deepEqual(before[0].matches.slice(0,4).map(hit=>hit.message.id),['item-299','item-298','item-297','item-296']);
  assert.ok(before[1].matches.every(hit=>hit.message.sourceIds?.includes('selected')&&!hit.message.privateCalculation));
  assert.ok(before[2].matches.every(hit=>hit.conversation.id===first.id));
  const allRows = () => sqlite.prepare('SELECT * FROM records ORDER BY id').all();
  const stored = allRows();
  sqlite.exec(readFileSync(new URL('../drizzle/0013_owner_message_search_chronology.sql',import.meta.url),'utf8'));
  assert.deepEqual(allRows(),stored);
  assert.deepEqual(await searchAll(),before);

  let searchSql = '';
  hooks.afterAll = async sql => {if(sql.startsWith('SELECT m.* FROM records m'))searchSql=sql;};
  await chats.search('owner','copper');
  const plan = sqlite.prepare('EXPLAIN QUERY PLAN '+searchSql).all('owner','copper');
  assert.match(JSON.stringify(plan),/records_owner_message_created/);
  assert.doesNotMatch(JSON.stringify(plan),/USE TEMP B-TREE FOR ORDER BY/);

  await chats.append('owner',first.id,'Copper new note',{summary:'New Copper reply'});
  assert.ok((await chats.search('owner','copper')).matches.some(hit=>hit.message.content==='Copper new note'));
  await chats.remove('owner',first.id);
  assert.ok((await chats.search('owner','copper')).matches.every(hit=>hit.conversation.id===second.id));
});

test('scoped recall validates the immediate neighbor without jumping to farther evidence', async t => {
  const { sqlite, chats } = fixture(t);
  const variants: { name: string; details: Record<string,unknown>; allowed: boolean; olderUpload?: boolean }[] = [
    { name: 'eligible', details: {}, allowed: true },
    { name: 'unselected', details: { sourceIds: ['different'] }, allowed: false },
    { name: 'mixed sources', details: { sourceIds: ['selected','different'] }, allowed: false },
    { name: 'empty sources', details: { sourceIds: [] }, allowed: false },
    { name: 'source removed', details: { sourceIds: null }, allowed: false },
    { name: 'null source member', details: { sourceIds: ['selected', null] }, allowed: false },
    { name: 'unreadable source list', details: { sourceIds: 'undecodable' }, allowed: false },
    { name: 'unreadable attachment IDs', details: { attachmentIds: 'undecodable' }, allowed: false },
    { name: 'encoded empty attachment IDs', details: { attachmentIds: ' [ ] ' }, allowed: true },
    { name: 'encoded occupied attachment IDs', details: { attachmentIds: '["legacy"]' }, allowed: false },
    { name: 'unscoped', details: { unscopedContext: true }, allowed: false },
    { name: 'legacy encoded upload', details: { attachments: '[{"id":"fixture-upload"}]' }, allowed: false },
    { name: 'attachment ref', details: { attachmentIds: ['fixture-upload'] }, allowed: false },
    { name: 'legacy cutoff', details: { unscopedContext: undefined }, allowed: false, olderUpload: true },
    { name: 'explicit scoped after cutoff', details: { unscopedContext: false }, allowed: true, olderUpload: true },
    { name: 'wrong role with invalid provenance', details: { role: 'system', sourceIds: 'undecodable' }, allowed: false },
    { name: 'private with invalid provenance', details: { privateCalculation: true, sourceIds: 'undecodable' }, allowed: false },
    ...[[], {}, 'false', -1].map(privateCalculation => ({
      name: 'truthy legacy private flag', details: { privateCalculation, sourceIds: 'undecodable' }, allowed: false,
    })),
    ...[false, null, '', 0].map(privateCalculation => ({
      name: 'falsy legacy private flag', details: { privateCalculation }, allowed: true,
    })),
  ];
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  for (const anchorRole of ['user','assistant']) {
    for (const [i, variant] of variants.entries()) {
      const owner = `${anchorRole}-owner-${i}`, conversationId = owner + '-chat', time = 10;
      insert.run(conversationId, owner, 'conversation', '{"title":"Scoped history fixture"}', time, time);
      const before = anchorRole === 'assistant', prefix = owner + '-';
      const add = (id: string, role: string, content: string, details = {}, at = time, who = owner) =>
        insert.run(prefix+id, who, 'message', JSON.stringify({ conversationId, role, content, sourceIds: ['selected'], ...details }), at, at);
      const counterpart = before ? 'user' : 'assistant';
      const nearer = before ? 'b-neighbor' : 'd-neighbor';
      add(before ? 'a-far' : 'e-far', counterpart, 'Farther evidence', { unscopedContext: false });
      add(nearer, counterpart, 'Immediate evidence', variant.details);
      add('c-anchor', anchorRole, 'distinct marker', { unscopedContext: false });
      add(before ? 'bc-foreign' : 'cd-foreign', counterpart, 'Foreign owner row', { unscopedContext: false }, time, 'other');
      if (variant.olderUpload) add('older',counterpart,'Previous upload',{attachments:[{id:'old-file'}]},time-1);
      const match = await chats.search(owner, 'distinct marker', { selectedSourceIds: ['selected'], adjacent: true, excludePrivateCalculations: true });
      assert.deepEqual(match.matches.map(item => item.message.id), [prefix+'c-anchor'], variant.name);
      const adjacent = match.matches[0].adjacent;
      assert.equal(adjacent?.message.id, variant.allowed ? prefix+nearer : undefined, anchorRole + ' ' + variant.name);
      if (variant.allowed) {
        assert.equal(adjacent?.content, 'Immediate evidence');
        assert.equal(adjacent?.message.createdAt, time);
        assert.equal(adjacent?.message.conversationId, conversationId);
      }
    }
  }
});

test('strict adjacent recall observes revocation before reading the exact neighboring row', async t => {
  const { sqlite, chats, hooks } = fixture(t);
  const owner = 'neighbor-owner', conversation = 'neighbor-chat';
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  insert.run(conversation, owner, 'conversation', '{"title":"Race fixture"}', 1, 1);
  for (const [id, role, content, when] of [
    ['earlier-user','user','Farther valid evidence',1],
    ['immediate','user','Immediate evidence',2],
    ['anchor','assistant','race marker',3],
  ] as const) {
    insert.run(id, owner, 'message', JSON.stringify({ conversationId: conversation, role, content, sourceIds: ['selected'] }), when, when);
  }
  let checked = false;
  hooks.beforeAll = async sql => {
    if (!sql.includes('requested_neighbors')) return;
    sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceIds',json('[\"different\"]')) WHERE id='immediate'").run();
    checked = true;
  };
  const result = await chats.search(owner,'race marker',{ selectedSourceIds: ['selected'], adjacent: true });
  assert.equal(checked, true);
  assert.deepEqual(result.matches.map(match=>[match.message.id,match.adjacent?.message.id]), [['anchor',undefined]]);
});

test('multi-term recall folds each candidate body once and keeps literal SQLite matching', async t => {
  const { sqlite, chats } = fixture(t);
  const chat = await chats.create('owner', 'fold-search');
  await chats.ensureLegacy('owner');
  const insert = sqlite.prepare("INSERT INTO records VALUES (?,?,'message',?,?,?)");
  const bodies = ['Intro\0after', 'café calendar', '東京 planner', '愀戀挀', 'Event WALRUS', '北海道', '清單', 'école'];
  const terms = ['after', 'café', '東京', 'ab', 'walrus', '北海道', '清單', 'école', 'notfound', 'second', 'third', 'fourth'];
  for (const [index, content] of bodies.entries()) {
    insert.run('fold-' + index, 'owner', JSON.stringify({ conversationId: chat.id, role: 'user', content }), index, index);
  }
  const oracle = sqlite.prepare("SELECT id FROM records WHERE kind='message' AND instr(lower(json_extract(data,'$.content')),?)>0");
  const expected = terms.map(term => oracle.all(term).map(row => String(row.id)));
  let folds = 0;
  sqlite.function('lower', { deterministic: true }, value => {
    folds++;
    return String(value).replace(/[A-Z]/g, c => c.toLowerCase());
  });
  for (let width = 1; width <= terms.length; width++) {
    const selected = terms.slice(-width);
    folds = 0;
    const { matches } = await chats.search('owner', selected.join(' '), { onlyConversationId: chat.id });
    assert.deepEqual(matches.map(hit => hit.message.id).sort(), expected.slice(-width).flat().sort());
    assert.equal(folds, bodies.length, 'one body projection per row at width ' + width);
  }
});

test('selected-source search skips malformed provenance without losing valid matches', async t => {
  const { sqlite, chats } = fixture(t);
  const chat = await chats.create('owner', 'legacy-records');
  await chats.ensureLegacy('owner');
  const insert = sqlite.prepare("INSERT INTO records VALUES (?,?,'message',?,?,?)");
  const valid = { conversationId: chat.id, role: 'user', content: 'Copper orchard', sourceIds: ['chosen'], unscopedContext: false };
  insert.run('good', 'owner', JSON.stringify(valid), 1, 1);
  const invalid = [
    {sourceIds: [null]}, {sourceIds: ['chosen', null]}, {sourceIds: []}, {sourceIds: 'undecodable'},
    {sourceIds: ['other']}, {attachmentIds: 'undecodable'}, {attachmentIds: '["old"]'}, {attachmentIds: ['old']},
  ];
  for (const [i, patch] of invalid.entries()) {
    insert.run('legacy-' + i, 'owner', JSON.stringify({...valid, ...patch}), i + 2, i + 2);
    for (const query of ['copper', 'orchard copper']) {
      const { matches } = await chats.search('owner', query, {selectedSourceIds: ['chosen']});
      assert.deepEqual(matches.map(hit => hit.message.id), ['good'], JSON.stringify(patch));
    }
  }
});

test('search applies the same private flag rule to anchors and their immediate neighbors', async t => {
  const { sqlite, chats } = fixture(t);
  const chat = await chats.create('owner', 'legacy-flags');
  await chats.ensureLegacy('owner');
  const insert = sqlite.prepare("INSERT INTO records VALUES (?,?,'message',?,?,?)");
  const flags = [undefined, null, false, 0, '', true, 'false', '0', -1, 1.5, [], {}];
  const valid = { conversationId: chat.id, sourceIds: ['selected'], unscopedContext: false };
  const expected: string[] = [];
  for (const [i, privateCalculation] of flags.entries()) {
    for (const [j, role] of ['user', 'assistant'].entries()) {
      const at = 2 * i + j + 1;
      const id = role + i;
      insert.run(id, 'owner', JSON.stringify({ ...valid, role, privateCalculation, content: 'Orchard marker' }), at, at);
      if (!privateCalculation) expected.unshift(id);
    }
  }
  for (const selectedSourceIds of [undefined, ['selected']]) {
    const options = { selectedSourceIds, adjacent: true, limit: 50 };
    const all = await chats.search('owner', 'orchard', options);
    assert.equal(all.matches.length, 2 * flags.length);
    const { matches } = await chats.search('owner', 'orchard marker', { ...options, excludePrivateCalculations: true });
    assert.deepEqual(matches.map(hit => hit.message.id), expected);
    assert.deepEqual(matches.map(hit => hit.adjacent?.message.id), expected.map((_, i) => expected[i ^ 1]));
  }
});

test('ranked recall batches exact neighbors after the parent recheck, preserving gaps and directions', async t => {
  const { sqlite, chats, hooks } = fixture(t);
  const owner = 'batch-owner';
  await chats.ensureLegacy(owner);
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const expected = new Map<string,string | undefined>();
  for (let i=0; i<25; i++) {
    const chat = 'chat-'+i, anchor = chat+'-b', before = i%2 === 0;
    insert.run(chat,owner,'conversation','{}',1,1);
    const neighbor = chat+(before?'-a':'-c');
    for (const [id, role, content] of [
      [anchor,before?'assistant':'user','Saffron marker'],
      [neighbor,before?'user':'assistant','immediate'],
      [chat+(before?'-0':'-d'),before?'user':'assistant','too far'],
    ]) {
      const sourceIds = [id===neighbor && i%4===0 ? 'outside' : 'chosen'];
      insert.run(id,owner,'message',JSON.stringify({conversationId:chat,role,content,sourceIds}),i+1,i+1);
    }
    expected.set(anchor,i%4===0?undefined:neighbor);
  }
  let reads=0;
  hooks.beforeAll=hooks.beforeFirst=async()=>{reads++};
  const options={selectedSourceIds:['chosen'],limit:25,adjacent:true};
  const {matches}=await chats.search(owner,'Saffron marker',options);
  assert.deepEqual(matches.map(x=>[x.message.id,x.adjacent?.message.id]),[...expected].reverse());
  // Legacy status, candidate selection, then one parent and one neighbor read per eight hits.
  assert.equal(reads,2+2*Math.ceil(matches.length/8));
  let split=0;
  hooks.beforeAll=async(sql,values)=>{
    if (sql.includes('requested_neighbors') && values.length>12) {
      split++;
      throw Error('D1 query result exceeded the maximum response size limit');
    }
  };
  assert.deepEqual((await chats.search(owner,'Saffron marker',options)).matches,matches);
  assert.ok(split>0);
  hooks.beforeAll=async sql=>{if(sql.includes('requested_neighbors'))throw Error('storage offline')};
  await assert.rejects(chats.search(owner,'Saffron marker',options),/storage offline/);
});

test('history cursors seek by time and preserve every ID in a tied page across owner and thread boundaries', async t => {
  const { sqlite, chats, hooks } = fixture(t);
  sqlite.exec('CREATE INDEX records_owner_kind ON records(owner,kind,updated_at)');
  const put = sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
  put.run('thread','owner','conversation','{}',0,0);
  sqlite.exec(readFileSync('drizzle/0016_conversation_page.sql', 'utf8'));
  sqlite.exec(readFileSync('drizzle/0005_workspace_message_attachment_index.sql', 'utf8'));
  const plans: string[] = [];
  hooks.beforeAll = async (sql, values) => {
    if (values.length > (sql.includes('attachment_cutoff') ? 5 : 1))
      plans.push(...sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...values).map(r => String(r.detail)));
  };
  const expected = [];
  for (let i = 0; i < 397; i++) {
    const time = 1 + i % 3, key = String(i * 191 % 397);
    const owner = i % 7 ? 'owner' : 'other';
    const conversationId = i % 11 ? 'thread' : 'elsewhere';
    put.run('c'+key, owner, 'conversation', '{}', 4-time, time);
    put.run('m'+key, owner, 'message', JSON.stringify({conversationId}), time, 4-time);
    if (owner === 'owner') expected.push({time, key, conversationId});
  }
  expected.sort((a,b) => b.time-a.time || (a.key < b.key ? 1 : -1));
  let next: string | null = null, before: string | null = null;
  const threads: string[] = [], messages: string[] = [];
  do {
    const page = await chats.list('owner', next);
    threads.push(...page.conversations.map(c => c.id));
    next = page.nextCursor;
    assert.ok(threads.length <= expected.length + 1);
  } while (next);
  do {
    const page: NonNullable<Awaited<ReturnType<typeof chats.messages>>> = (await chats.messages('owner', 'thread', before, 17))!;
    messages.push(...page.messages.map(m => m.id).reverse());
    before = page.olderCursor;
    assert.ok(messages.length <= expected.length);
  } while (before);
  assert.deepEqual(threads, [...expected.map(r => 'c'+r.key), 'thread']);
  assert.deepEqual(messages, expected.filter(r => r.conversationId === 'thread').map(r => 'm'+r.key));
  assert.match(plans.join('\n'), /records_conversation_page .*updated_at,id.*</);
  assert.ok(!plans.some(line => line.includes('TEMP B-TREE')));
  assert.match(plans.join('\n'), /records_owner_message_conversation_created .*created_at.*</);
});
