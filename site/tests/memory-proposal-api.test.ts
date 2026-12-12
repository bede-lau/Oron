import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store.ts';

const fixtureState: Data = {SITE_OWNER_PRIVATE: 'true'};
(globalThis as unknown as Data).__oronProposalApiEnvironment = fixtureState;
(globalThis as unknown as Data).__oronProposalApiUser = {userId: 'owner', name: 'Fixture owner'};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return {url: 'oron-proposal-api:env', shortCircuit: true};
    if (specifier === '@/app/chatgpt-auth') return {url: 'oron-proposal-api:auth', shortCircuit: true};
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-proposal-api:env') return {format: 'module', source: 'export const env=globalThis.__oronProposalApiEnvironment; export const waitUntil=(promise)=>{void promise;};', shortCircuit: true};
    if (url === 'oron-proposal-api:auth') return {format: 'module', source: 'export const getChatGPTUser=async()=>globalThis.__oronProposalApiUser;', shortCircuit: true};
    return next(url, context);
  },
});
const {GET, POST, DELETE} = await import('../app/api/[...path]/route.ts');
const {invalidateSource} = await import('../lib/oron/sources.ts');

type Statement = {bind: (...values: SQLInputValue[]) => Statement; first: () => Promise<Data | null>; all: () => Promise<{results: Data[]}>; run: () => Promise<{meta: {changes: number}}>};
type FixtureOptions = {beforeBatch?: (sqlite: DatabaseSync) => Promise<void>; afterSourcePurgeSnapshot?: (sqlite: DatabaseSync) => Promise<void>};
function fixture(t: {after: (callback: () => void) => void}, options: FixtureOptions = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  let purgeSnapshotInterleaved = false;
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) || null,
    all: async () => {
      const results = sqlite.prepare(sql).all(...values);
      if (!purgeSnapshotInterleaved && options.afterSourcePurgeSnapshot && sql.includes("kind NOT IN ('source','message','conversation')")) {
        purgeSnapshotInterleaved = true;
        await options.afterSourcePurgeSnapshot(sqlite);
      }
      return {results};
    },
    run: async () => ({meta: {changes: Number(sqlite.prepare(sql).run(...values).changes)}}),
  });
  let batchInterleaved = false;
  fixtureState.DB = {prepare, batch: async (statements: Statement[]) => {
    if (!batchInterleaved && options.beforeBatch) {batchInterleaved = true; await options.beforeBatch(sqlite);}
    sqlite.exec('BEGIN');
    try {const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results;}
    catch (error) {sqlite.exec('ROLLBACK'); throw error;}
  }};
  (globalThis as unknown as Data).__oronProposalApiUser = {userId: 'owner', name: 'Fixture owner'};
  sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('owner', 'owner');
  const insert = (id: string, kind: string, data: Data, owner = 'owner') => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id, owner, kind, JSON.stringify(data));
  const lineage = {sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: []};
  insert('conversation', 'conversation', {title: 'Digest', messageCount: 2});
  insert('answer', 'message', {...lineage, role: 'assistant', conversationId: 'conversation', content: {summary: 'Morning digest'}});
  insert('outcome', 'task-outcome', {...lineage, result: 'answered', objective: 'Digest preferences', conversationId: 'conversation', observableResult: {messageId: 'answer'}});
  insert('memory', 'memory', {title: 'Digest preference', content: 'Morning digest', origin: 'user', reviewed: true});
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {throw new Error('Outbound network is forbidden in proposal route tests.');}) as typeof fetch;
  t.after(() => {globalThis.fetch = originalFetch; sqlite.close();});
  const request = async (path: string, body?: unknown, origin = 'https://oron.example', methodOverride?: string) => {
    const method = methodOverride || (body === undefined ? 'GET' : 'POST');
    const req = new Request('https://oron.example/api/' + path, {method, headers: {'Content-Type': 'application/json', Origin: origin}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    const response = await (method === 'GET' ? GET : method === 'DELETE' ? DELETE : POST)(req);
    return {status: response.status, body: await response.json() as Data, headers: response.headers};
  };
  return {sqlite, insert, request};
}

test('authenticated proposal API creates a review draft, rejects directly, and explicitly approves memory', async t => {
  const {sqlite, request} = fixture(t);
  const correction = {outcomeId: 'outcome', memoryId: 'memory', title: 'Digest preference', content: 'Weekly digest'};
  const created = await request('learning/memory-proposals', correction);
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'pending');
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data)).content, 'Morning digest');
  const listed = await request('learning/memory-proposals');
  assert.equal(listed.body.proposals.length, 1);
  assert.equal(listed.headers.get('cache-control'), 'no-store');
  const rejected = await request(`learning/memory-proposals/${created.body.id}/reject`, {});
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.status, 'rejected');
  const next = await request('learning/memory-proposals', {...correction, content: 'Weekly digest on Friday'});
  const approved = await request(`learning/memory-proposals/${next.body.id}/approve`, {});
  assert.equal(approved.status, 200);
  assert.equal(approved.body.proposal.status, 'approved');
  assert.equal(approved.body.memory.content, 'Weekly digest on Friday');
  assert.equal((await request(`learning/memory-proposals/${next.body.id}/approve`, {})).body.memory.id, 'memory');
});

test('wiki DELETE returns the owner-scoped private erasure receipt with refreshed pages', async t => {
  const {insert, request, sqlite} = fixture(t);
  insert('private-wiki', 'wiki-page', {title: 'Private title', content: 'Private wiki body'});
  insert('chat', 'conversation', {title: 'Private chat', preview: 'Private text', messageCount: 1});
  insert('message', 'message', {conversationId: 'chat', role: 'assistant', memoryIds: [], wikiIds: ['private-wiki'], content: 'Private copied text'});
  insert('other-wiki', 'wiki-page', {title: 'Other owner', content: 'Other private note'}, 'other');

  const deleted = await request('wiki/private-wiki', undefined, undefined, 'DELETE');
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body.forgotten.records, [{kind: 'wiki-page', id: 'private-wiki'}]);
  assert.deepEqual(deleted.body.forgotten.messageIds, ['message']);
  assert.deepEqual(deleted.body.forgotten.conversationIds, ['chat']);
  assert.deepEqual(deleted.body.pages, []);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind='wiki-page' AND id='private-wiki'").get()?.count, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='other' AND kind='wiki-page' AND id='other-wiki'").get()?.count, 1);
  assert.equal(JSON.stringify(deleted.body).includes('Private wiki body'), false);
  assert.equal(JSON.stringify(deleted.body).includes('Private copied text'), false);
});

test('proposal API uses owner authorization, same-origin writes and exact action routes', async t => {
  const {request} = fixture(t);
  (globalThis as unknown as Data).__oronProposalApiUser = {userId: 'another', name: 'Other'};
  assert.equal((await request('learning/memory-proposals')).status, 403);
  (globalThis as unknown as Data).__oronProposalApiUser = null;
  assert.equal((await request('learning/memory-proposals')).status, 401);
  (globalThis as unknown as Data).__oronProposalApiUser = {userId: 'owner'};
  assert.equal((await request('learning/memory-proposals', {}, 'https://foreign.example')).status, 403);
  assert.equal((await request('learning/memory-proposals/missing/unknown', {})).status, 404);
  assert.equal((await request('learning/memory-proposals/anchor')).status, 400);
});

test('answer anchor lookup finds old outcomes without the recent-list cap and cannot switch owners', async t => {
  const {insert, request} = fixture(t);
  for (let i = 0; i < 105; i++) insert('newer-' + i, 'task-outcome', {objective: 'Unrelated ' + i, result: 'answered'});
  const anchor = await request('learning/memory-proposals/anchor?messageId=answer');
  assert.equal(anchor.status, 200);
  assert.equal(anchor.body.outcome.id, 'outcome');
  assert.equal(anchor.body.outcome.observableResult.messageId, 'answer');
  assert.deepEqual(Object.keys(anchor.body.outcome).sort(), ['conversationId', 'id', 'objective', 'observableResult', 'result']);
  insert('foreign-message', 'message', {role: 'assistant', conversationId: 'conversation'}, 'another');
  assert.equal((await request('learning/memory-proposals/anchor?messageId=foreign-message')).status, 404);
  assert.equal((await request('learning/memory-proposals/anchor?messageId=deleted-answer')).status, 404);
});

test('correcting an answer can recover one pending observation without recording it twice', async t => {
  const {insert, request, sqlite} = fixture(t);
  const messageId = 'retry-answer', userMessageId = 'retry-user', conversationId = 'conversation', taskCaptureId = 'retry-capture';
  const objective = 'Restore this digest observation';
  const outboxId = 'outcome-outbox-' + createHash('sha256').update('owner\0' + messageId).digest('hex').slice(0, 40);
  insert(userMessageId, 'message', {role: 'user', conversationId, content: objective});
  insert(messageId, 'message', {role: 'assistant', conversationId, taskCaptureId, content: {summary: 'Fixture reply'}});
  sqlite.prepare('UPDATE records SET created_at=2 WHERE id=?').run(messageId);
  insert(taskCaptureId, 'task-capture', {conversationId, expiresAt: Date.now()+60_000});
  insert(outboxId, 'outcome-outbox', {messageId, userMessageId, conversationId, taskCaptureId, result: 'answered',
    status: 'retryable', reason: 'storage_unavailable', attempts: 1, nextAttemptAt: 0});

  const anchor = 'learning/memory-proposals/anchor?messageId=' + messageId;
  const recovered = await request(anchor);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.deepEqual(recovered.body.outcome, {id: recovered.body.outcome.id, objective, result: 'answered',
    conversationId, observableResult: {messageId}});
  assert.deepEqual((await request(anchor)).body, recovered.body);
  const observations = sqlite.prepare("SELECT id FROM records WHERE kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").all(messageId);
  assert.deepEqual(observations.map(item => item.id), [recovered.body.outcome.id]);
  assert.equal(sqlite.prepare('SELECT id FROM records WHERE id=?').get(outboxId), undefined);
});

test('approval route returns conflict for a concurrently edited memory', async t => {
  const {sqlite, request} = fixture(t);
  const proposal = await request('learning/memory-proposals', {outcomeId: 'outcome', memoryId: 'memory', title: 'Digest preference', content: 'Weekly digest'});
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Owner edited'),updated_at=2 WHERE id='memory'").run();
  assert.equal((await request(`learning/memory-proposals/${proposal.body.id}/approve`, {})).status, 409);
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data)).content, 'Owner edited');
});

test('manual memory edits keep numbered history and advance the active version', async t => {
  const {sqlite, insert, request} = fixture(t);
  insert('source', 'source', {status: 'ready', accessStatus: 'available', revision: 7});
  insert('context', 'source', {status: 'ready', accessStatus: 'available', revision: 1});
  insert('parent', 'memory', {title: 'Parent', content: 'Parent fact'});
  insert('wiki', 'wiki-page', {title: 'Wiki', content: 'Wiki fact'});
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.version',4,'$.sourceIds',json('[\"source\"]'),'$.sourceRevisions',json('[{\"id\":\"source\",\"revision\":7}]'),'$.contextSourceIds',json('[\"context\"]'),'$.memoryIds',json('[\"parent\"]'),'$.wikiIds',json('[\"wiki\"]'),'$.outcomeIds',json('[\"outcome\"]'),'$.unscopedContext',json('true')) WHERE id='memory'").run();
  const saved = await request('memory', {id: 'memory', title: 'Digest preference', content: 'Monthly digest'});
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, 5);
  const active = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data));
  const prior = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='memory-version'").get()?.data));
  assert.equal(active.version, 5);
  assert.equal(prior.version, 4);
  assert.equal(prior.memoryId, 'memory');
  assert.deepEqual(prior.sourceIds, ['source']);
  assert.deepEqual(prior.sourceRevisions, [{id: 'source', revision: 7}]);
  assert.deepEqual(prior.contextSourceIds, ['context']);
  assert.deepEqual(prior.memoryIds, ['parent']);
  assert.deepEqual(prior.wikiIds, ['wiki']);
  assert.deepEqual(prior.outcomeIds, ['outcome']);
  assert.equal(prior.unscopedContext, true);
  const fresh = await request('memory', {title: 'New preference', content: 'Keep it concise'});
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.version, 1);
  assert.equal(fresh.body.reviewed, true);
  assert.equal(fresh.body.origin, 'user');
});

test('manual memory save after an interleaved forget returns 409 without resurrecting the target or descendants', async t => {
  const {sqlite, request: makeRequest} = fixture(t, {beforeBatch: async () => {
    const forgotten = await makeRequest('memory/root', undefined, 'https://oron.example', 'DELETE');
    assert.equal(forgotten.status, 200);
  }});
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json('[\"root\"]')) WHERE id='memory'").run();
  sqlite.prepare("INSERT INTO records VALUES('root','owner','memory','{\"title\":\"Root\",\"content\":\"Private root\",\"version\":1}',1,1)").run();
  const saved = await makeRequest('memory', {id: 'memory', title: 'Digest preference', content: 'Recreated descendant'});
  assert.equal(saved.status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind='memory' AND id IN ('memory','root')").get()?.count, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 0);
});

test('wiki edits keep version increments and reject an interleaved transitive forget', async t => {
  const setup = fixture(t, {beforeBatch: async () => {
    const forgotten = await makeRequest('memory/root', undefined, 'https://oron.example', 'DELETE');
    assert.equal(forgotten.status, 200);
  }});
  const {sqlite, request: makeRequest} = setup;
  sqlite.prepare("INSERT INTO records VALUES('wiki','owner','wiki-page','{\"title\":\"Note\",\"content\":\"Old\",\"version\":2,\"memoryIds\":[\"root\"]}',1,1)").run();
  sqlite.prepare("INSERT INTO records VALUES('root','owner','memory','{\"title\":\"Root\",\"content\":\"Private root\",\"version\":1}',1,1)").run();
  const saved = await makeRequest('wiki/wiki', {title: 'Note', content: 'Stale edit'});
  assert.equal(saved.status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind IN ('memory','wiki-page') AND id IN ('root','wiki')").get()?.count, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page' AND id='wiki'").get()?.count, 0);
});

test('manual wiki edits still save and increment their version', async t => {
  const {sqlite, insert, request} = fixture(t);
  insert('source', 'source', {status: 'ready', accessStatus: 'available', revision: 1});
  insert('wiki', 'wiki-page', {title: 'Note', content: 'Old', version: 3, reviewed: false, sourceIds: ['source']});
  const saved = await request('wiki/wiki', {title: 'Updated note', content: 'Updated body'});
  assert.equal(saved.status, 200);
  const page = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='wiki'").get()?.data));
  assert.equal(page.title, 'Updated note');
  assert.equal(page.content, 'Updated body');
  assert.equal(page.version, 4);
  assert.equal(page.reviewed, true);
  assert.deepEqual(page.sourceIds, ['source']);
});

test('manual owner-created memory without provenance arrays remains editable', async t => {
  const {sqlite, request} = fixture(t);
  const saved = await request('memory', {id: 'memory', title: 'Digest preference', content: 'Updated by owner'});
  assert.equal(saved.status, 200);
  const memory = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data));
  assert.equal(memory.content, 'Updated by owner');
  assert.equal(memory.version, 2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 1);
});

test('manual memory save rejects a concurrent edit and never writes an orphan version', async t => {
  const {sqlite, request} = fixture(t, {beforeBatch: async database => {
    database.prepare("UPDATE records SET data=json_set(data,'$.content','Owner edit'),updated_at=2 WHERE id='memory'").run();
  }});
  const saved = await request('memory', {id: 'memory', title: 'Digest preference', content: 'Stale edit'});
  assert.equal(saved.status, 409);
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data)).content, 'Owner edit');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 0);
});

for (const invalidation of ['revoked', 'missing', 'changed', 'unknown status', 'source expired', 'provenance expired'] as const) {
  test(`manual memory edits reject ${invalidation} source provenance without a version`, async t => {
    const {sqlite, insert, request} = fixture(t);
    insert('source', 'source', {status: 'ready', accessStatus: 'available', revision: 1, expiresAt: Date.now() + 60_000});
    sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceIds',json('[\"source\"]'),'$.sourceRevisions',json('[{\"id\":\"source\",\"revision\":1,\"expiresAt\":9999999999999}]')) WHERE id='memory'").run();
    if (invalidation === 'revoked') sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked','$.accessStatus','revoked') WHERE id='source'").run();
    if (invalidation === 'missing') sqlite.prepare("DELETE FROM records WHERE id='source'").run();
    if (invalidation === 'changed') sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='source'").run();
    if (invalidation === 'unknown status') sqlite.prepare("UPDATE records SET data=json_remove(data,'$.status') WHERE id='source'").run();
    if (invalidation === 'source expired') sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',0) WHERE id='source'").run();
    if (invalidation === 'provenance expired') sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json('[{\"id\":\"source\",\"revision\":1,\"expiresAt\":0}]')) WHERE id='memory'").run();
    const saved = await request('memory', {id: 'memory', title: 'Digest preference', content: 'Stale provenance edit'});
    assert.equal(saved.status, 409);
    assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data)).content, 'Morning digest');
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 0);
  });
}

test('manual edits reject revoked evidence inherited through a private parent', async t => {
  const {sqlite, insert, request} = fixture(t, {beforeBatch: async database => {
    database.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='source'").run();
  }});
  insert('source', 'source', {status: 'ready', accessStatus: 'available', revision: 1});
  insert('parent', 'memory', {title: 'Parent', content: 'Derived fact', sourceRevisions: [{id: 'source', revision: 1}]});
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json('[\"parent\"]')) WHERE id='memory'").run();
  const saved = await request('memory', {id: 'memory', title: 'Digest preference', content: 'Stale parent evidence'});
  assert.equal(saved.status, 409);
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data)).content, 'Morning digest');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 0);
});

test('manual edits validate source revisions inherited through task outcomes', async t => {
  const {sqlite, insert, request} = fixture(t, {beforeBatch: async database => {
    database.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='source'").run();
  }});
  insert('source', 'source', {status: 'ready', accessStatus: 'available', revision: 1});
  insert('outcome-parent', 'task-outcome', {sourceRevisions: [{id: 'source', revision: 1}]});
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.outcomeIds',json('[\"outcome-parent\"]')) WHERE id='memory'").run();
  const saved = await request('memory', {id: 'memory', title: 'Digest preference', content: 'Stale outcome evidence'});
  assert.equal(saved.status, 409);
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data)).content, 'Morning digest');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 0);
});

test('manual edits validate legacy source revision anchors through task-capture ancestry', async t => {
  const {sqlite, insert, request} = fixture(t, {beforeBatch: async database => {
    database.prepare("UPDATE records SET updated_at=2 WHERE id='source'").run();
  }});
  insert('source', 'source', {status: 'ready', accessStatus: 'available'});
  insert('capture-parent', 'task-capture', {sourceRevisions: [{id: 'source', syncedAt: 1}]});
  insert('outcome-parent', 'task-outcome', {taskCaptureId: 'capture-parent'});
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.outcomeIds',json('[\"outcome-parent\"]')) WHERE id='memory'").run();
  const saved = await request('memory', {id: 'memory', title: 'Digest preference', content: 'Stale capture evidence'});
  assert.equal(saved.status, 409);
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='memory'").get()?.data)).content, 'Morning digest');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 0);
});

test('manual edits accept a current legacy syncedAt source revision through a task capture', async t => {
  const {sqlite, insert, request} = fixture(t);
  insert('source', 'source', {status: 'ready', accessStatus: 'available'});
  insert('capture', 'task-capture', {sourceRevisions: [{id: 'source', syncedAt: 1}]});
  insert('outcome-parent', 'task-outcome', {taskCaptureId: 'capture'});
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.outcomeIds',json('[\"outcome-parent\"]')) WHERE id='memory'").run();
  const saved = await request('memory', {id: 'memory', title: 'Digest preference', content: 'Current capture evidence'});
  assert.equal(saved.status, 200);
  assert.equal(saved.body.content, 'Current capture evidence');
});

test('source revocation during its purge snapshot blocks a manual edit and leaves no private version', async t => {
  let saveResult: {status: number; body: Data; headers: Headers} | undefined;
  const setup = fixture(t, {afterSourcePurgeSnapshot: async () => {
    saveResult = await makeRequest('memory', {id: 'memory', title: 'Digest preference', content: 'Recreated revoked evidence'});
  }});
  const {sqlite, insert, request: makeRequest} = setup;
  insert('source', 'source', {status: 'ready', accessStatus: 'available', revision: 1});
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceIds',json('[\"source\"]'),'$.sourceRevisions',json('[{\"id\":\"source\",\"revision\":1}]')) WHERE id='memory'").run();
  await invalidateSource('owner', 'source', 'Access revoked during edit.');
  assert.equal(saveResult?.status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory' AND id='memory'").get()?.count, 0);
});

test('wiki edit is rejected when its source is revoked after the snapshot read', async t => {
  const {sqlite, insert, request} = fixture(t, {beforeBatch: async database => {
    database.prepare("UPDATE records SET data=json_set(data,'$.status','revoked','$.accessStatus','revoked','$.revision',2) WHERE id='source'").run();
  }});
  insert('source', 'source', {status: 'ready', accessStatus: 'available', revision: 1});
  insert('wiki', 'wiki-page', {title: 'Derived note', content: 'Private source fact', version: 2, sourceIds: ['source'], sourceRevisions: [{id: 'source', revision: 1}]});
  const saved = await request('wiki/wiki', {title: 'Derived note', content: 'Stale replacement'});
  assert.equal(saved.status, 409);
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='wiki'").get()?.data)).content, 'Private source fact');
});

test('conversation receipt resolves exact canonical messages older than the recent window', async t => {
  const {insert, request} = fixture(t);
  insert('receipt-user', 'message', {conversationId: 'conversation', role: 'user', content: 'Question from long ago'});
  insert('receipt-assistant', 'message', {conversationId: 'conversation', role: 'assistant', content: {summary: 'Canonical answer'}});
  for (let i = 0; i < 105; i++) insert(`recent-${i}`, 'message', {conversationId: 'conversation', role: 'assistant', content: `Recent ${i}`});
  const receipt = await request('conversations/conversation/messages/receipt-assistant?userId=receipt-user');
  assert.equal(receipt.status, 200);
  assert.deepEqual(receipt.body.conversation, {id: 'conversation', title: 'Digest', messageCount: 2, createdAt: 1, updatedAt: 1});
  assert.deepEqual(receipt.body.messages.map((message: Data) => message.id), ['receipt-user', 'receipt-assistant']);
  assert.deepEqual(receipt.body.messages.map((message: Data) => message.role), ['user', 'assistant']);
  assert.deepEqual(receipt.body.messages[1].content, {summary: 'Canonical answer'});
});

test('conversation receipt rejects invalid user IDs and wrong owners, conversations, or roles', async t => {
  const {insert, request} = fixture(t);
  assert.equal((await request('conversations/conversation/messages/assistant')).status, 400);
  assert.equal((await request(`conversations/conversation/messages/assistant?userId=${'u'.repeat(201)}`)).status, 400);
  insert('foreign-user', 'message', {conversationId: 'conversation', role: 'user', content: 'Other owner'}, 'another');
  insert('foreign-assistant', 'message', {conversationId: 'conversation', role: 'assistant', content: 'Other owner'}, 'another');
  assert.equal((await request('conversations/conversation/messages/foreign-assistant?userId=foreign-user')).status, 404);
  insert('wrong-user', 'message', {conversationId: 'other-conversation', role: 'user', content: 'Wrong chat'});
  insert('wrong-assistant', 'message', {conversationId: 'other-conversation', role: 'assistant', content: 'Wrong chat'});
  assert.equal((await request('conversations/conversation/messages/wrong-assistant?userId=wrong-user')).status, 404);
  insert('wrong-role-user', 'message', {conversationId: 'conversation', role: 'assistant', content: 'Wrong role'});
  insert('wrong-role-assistant', 'message', {conversationId: 'conversation', role: 'user', content: 'Wrong role'});
  assert.equal((await request('conversations/conversation/messages/wrong-role-assistant?userId=wrong-role-user')).status, 404);
  assert.equal((await request('conversations/conversation/messages/assistant/extra?userId=answer')).status, 404);
});

test('conversation receipt returns 404 when either exact message was deleted', async t => {
  const {sqlite, insert, request} = fixture(t);
  insert('pair-user', 'message', {conversationId: 'conversation', role: 'user', content: 'Question'});
  insert('pair-assistant', 'message', {conversationId: 'conversation', role: 'assistant', content: 'Answer'});
  sqlite.prepare("DELETE FROM records WHERE owner='owner' AND kind='message' AND id='pair-assistant'").run();
  assert.equal((await request('conversations/conversation/messages/pair-assistant?userId=pair-user')).status, 404);
});
