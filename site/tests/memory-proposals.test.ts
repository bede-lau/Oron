import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
type Data = Record<string, unknown>;
const testEnv: Data = {};
(globalThis as Data).__oronMemoryProposalTestEnv = testEnv;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-memory-proposal-test:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-memory-proposal-test:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-memory-proposal-test:env') return { format: 'module', source: 'export const env=globalThis.__oronMemoryProposalTestEnv;', shortCircuit: true };
    if (url === 'oron-memory-proposal-test:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
const { memoryProposalStore } = await import('../lib/oron/memory-proposals.ts');
const { observeBehaviorCorrection } = await import('../lib/oron/behavior-learning.ts');
const { scopeKnowledgeContext } = await import('../lib/oron/knowledge.ts');
const { forgetPrivateRecord } = await import('../lib/oron/forget.ts');
type Statement = { bind: (...values: SQLInputValue[]) => Statement; first: <T = Data>() => Promise<T | null>; all: <T = Data>() => Promise<{ results: T[] }>; run: () => Promise<{ success: true; meta: { changes: number } }> };
type FixtureOptions = { beforeProposalInsert?: (sqlite: DatabaseSync) => void; beforeBatch?: (sqlite: DatabaseSync) => void };
function fixture(t: { after: (fn: () => void) => void }, options: FixtureOptions = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
    first: async <T>() => (sqlite.prepare(sql).get(...values) as T | undefined) ?? null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    run: async () => {
      if (options.beforeProposalInsert && sql.includes("INSERT INTO records (id,owner,kind,data,created_at,updated_at)") && sql.includes("'memory-proposal'")) {
        options.beforeProposalInsert(sqlite);
      }
      return { success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } };
    },
  });
  const database = { prepare, batch: async (statements: Statement[]) => {
    options.beforeBatch?.(sqlite);
    sqlite.exec('BEGIN');
    try { const result = []; for (const statement of statements) result.push(await statement.run()); sqlite.exec('COMMIT'); return result; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } } as unknown as D1Database;
  testEnv.DB = database;
  const insert = (id: string, kind: string, data: unknown, owner = 'owner') => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id, owner, kind, JSON.stringify(data));
  const get = (id: string) => { const row = sqlite.prepare('SELECT data FROM records WHERE id=?').get(id); return row ? JSON.parse(String(row.data)) as Data : null; };
  const seed = (withSource = false) => {
    if (withSource) insert('source', 'source', { title: 'Private source title', content: 'SECRET SOURCE BODY', status: 'ready', revision: 3 });
    insert('conversation', 'conversation', { title: 'Chat', preview: '', messageCount: 2 });
    insert('assistant-message', 'message', { role: 'assistant', content: { summary: 'Saved answer' }, conversationId: 'conversation', sourceIds: withSource ? ['source'] : [], sourceRevisions: withSource ? [{ id: 'source', revision: 3 }] : [], memoryIds: [], wikiIds: [], unscopedContext: false });
    insert('outcome', 'task-outcome', { result: 'answered', conversationId: 'conversation', observableResult: { messageId: 'assistant-message' }, sourceIds: withSource ? ['source'] : [], sourceRevisions: withSource ? [{ id: 'source', revision: 3 }] : [], memoryIds: [], wikiIds: [] });
  };
  return { sqlite, database, insert, get, seed };
}
const input = { outcomeId: 'outcome', title: 'Corrected profile', content: 'Keep answers concise.' };

function behaviorInput() {
  const first = observeBehaviorCorrection({ messageId: 'correction-one', conversationId: 'conversation', observedAt: 1, content: 'I prefer concise replies.' })!;
  return {
    ...input,
    content: first.quote,
    behaviorKey: first.behaviorKey,
    behaviorEvidence: [
      { messageId: 'correction-one', conversationId: 'conversation', observedAt: 1, quote: 'I prefer concise replies.' },
      { messageId: 'correction-two', conversationId: 'conversation-two', observedAt: 1, quote: 'I prefer concise replies.' },
    ],
  };
}
function seedBehaviorEvidence(insert: (id: string, kind: string, data: unknown, owner?: string) => void) {
  insert('conversation-two', 'conversation', { title: 'Another chat', preview: '', messageCount: 1 });
  insert('correction-one', 'message', { role: 'user', content: 'I prefer concise replies.', conversationId: 'conversation' });
  insert('correction-two', 'message', { role: 'user', content: 'I prefer concise replies.', conversationId: 'conversation-two' });
}
function enableBehaviorLearning(sqlite: DatabaseSync, enabled = true) {
  sqlite.prepare('INSERT INTO keys VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('settings:owner', JSON.stringify({ memoryLearning: { enabled } }));
}

test('creation is correction text only, never saves active memory, and deduplicates retries', async t => {
  const { database, seed, sqlite } = fixture(t); seed(true);
  const store = memoryProposalStore(database);
  const proposal = await store.create('owner', input);
  assert.equal(proposal.status, 'pending'); assert.deepEqual(proposal.sourceIds, ['source']); assert.deepEqual(proposal.sourceRevisions, [{ id: 'source', revision: 3 }]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory'").get()?.count, 0);
  assert.equal(JSON.stringify(proposal).includes('SECRET SOURCE BODY'), false);
  const retry = await store.create('owner', input);
  assert.equal(retry.id, proposal.id); assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-proposal'").get()?.count, 1);
  await assert.rejects(store.create('owner', { ...input, title: ' '.repeat(161) }), /Title/);
  await assert.rejects(store.create('another', input), /owner/);
});

test('approval creates a reviewed memory and lineage version; retries are idempotent', async t => {
  const { database, seed, sqlite } = fixture(t); seed();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  const approved = await store.approve('owner', proposal.id);
  assert.equal(approved.proposal.status, 'approved'); assert.equal(approved.memory.title, input.title); assert.equal(approved.memory.content, input.content); assert.equal(approved.memory.reviewed, true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 1);
  const retry = await store.approve('owner', proposal.id);
  assert.equal(retry.memory.id, approved.memory.id); assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory'").get()?.count, 1);
  await assert.rejects(store.approve('another', proposal.id), /not found/);
});

test('repeated corrections stay pending until approval, then retain their exact evidence', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); seedBehaviorEvidence(insert); enableBehaviorLearning(sqlite);
  const store = memoryProposalStore(database), proposal = await store.create('owner', behaviorInput());
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.behaviorKey, behaviorInput().behaviorKey);
  assert.deepEqual(proposal.behaviorEvidence?.map(item => item.messageId), ['correction-one', 'correction-two']);
  const approved = await store.approve('owner', proposal.id);
  assert.equal(approved.memory.behaviorKey, proposal.behaviorKey);
  assert.deepEqual(approved.memory.behaviorEvidence, proposal.behaviorEvidence);
  assert.deepEqual(approved.memory.learned, { category: 'preference', source: 'reviewed-behavior-correction', reviewedBehavior: true });
});

test('ordinary later chat turns do not stale a behavior proposal while evidence is intact', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); seedBehaviorEvidence(insert); enableBehaviorLearning(sqlite);
  const store = memoryProposalStore(database), proposal = await store.create('owner', behaviorInput());
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.preview','A later unrelated message','$.messageCount',2),updated_at=2 WHERE owner='owner' AND kind='conversation' AND id='conversation-two'").run();
  const approved = await store.approve('owner', proposal.id);
  assert.equal(approved.memory.content, 'I prefer concise replies.');
});

test('automatic behavior proposals are fenced by the current learning setting at insert time', async t => {
  const { database, seed, insert, sqlite } = fixture(t, { beforeProposalInsert(database) {
    database.prepare("UPDATE keys SET value=json_set(value,'$.memoryLearning.enabled',json('false')) WHERE key='settings:owner'").run();
  } });
  seed(); seedBehaviorEvidence(insert);
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ memoryLearning: { enabled: true } }), 1);
  await assert.rejects(memoryProposalStore(database).create('owner', { ...behaviorInput(), requireLearningEnabled: true }), /Provenance changed/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-proposal'").get()?.count, 0);
});

test('direct behavior proposal creation cannot bypass the automatic learning setting', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); seedBehaviorEvidence(insert); enableBehaviorLearning(sqlite, false);
  await assert.rejects(memoryProposalStore(database).create('owner', behaviorInput()), /learning is disabled/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-proposal'").get()?.count, 0);
});

test('a pending habit cannot be approved after automatic learning is disabled', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); seedBehaviorEvidence(insert); enableBehaviorLearning(sqlite);
  const store = memoryProposalStore(database), proposal = await store.create('owner', behaviorInput());
  enableBehaviorLearning(sqlite, false);
  await assert.rejects(store.approve('owner', proposal.id), /learning is disabled/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind IN ('memory','memory-version')").get()?.count, 0);
});

test('rejecting a habit records an opaque suppression and prevents later recreation', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); seedBehaviorEvidence(insert); enableBehaviorLearning(sqlite);
  const store = memoryProposalStore(database), proposal = await store.create('owner', behaviorInput());
  await store.reject('owner', proposal.id);
  const suppression = sqlite.prepare("SELECT id,data FROM records WHERE owner='owner' AND kind='behavior-suppression'").get() as {id:string;data:string}|undefined;
  assert.ok(suppression); assert.equal(JSON.stringify(suppression).includes('concise'), false);
  insert('fresh-conversation', 'conversation', { title: 'Fresh chat' });
  insert('fresh-assistant', 'message', { role: 'assistant', content: { summary: 'Answer' }, conversationId: 'fresh-conversation' });
  insert('fresh-outcome', 'task-outcome', { result: 'answered', conversationId: 'fresh-conversation', observableResult: { messageId: 'fresh-assistant' }, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  await assert.rejects(store.create('owner', { ...behaviorInput(), outcomeId: 'fresh-outcome' }), /rejected or forgotten/);
});

test('approval atomically fails if learning is disabled after its preflight check', async t => {
  let disable = false;
  const { database, seed, insert, sqlite } = fixture(t, { beforeBatch(database) {
    if (disable) database.prepare("UPDATE keys SET value=json_set(value,'$.memoryLearning.enabled',json('false')) WHERE key='settings:owner'").run();
  } });
  seed(); seedBehaviorEvidence(insert); enableBehaviorLearning(sqlite);
  const store = memoryProposalStore(database), proposal = await store.create('owner', behaviorInput());
  disable = true;
  await assert.rejects(store.approve('owner', proposal.id), /disabled|changed|forgotten/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind IN ('memory','memory-version')").get()?.count, 0);
});

test('habit memories depend only on owner correction evidence, not the triggering answer sources', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(true); seedBehaviorEvidence(insert); enableBehaviorLearning(sqlite);
  const store = memoryProposalStore(database), proposal = await store.create('owner', behaviorInput());
  assert.deepEqual(proposal.sourceIds, []); assert.deepEqual(proposal.sourceRevisions, []);
  assert.deepEqual(proposal.memoryIds, []); assert.deepEqual(proposal.wikiIds, []); assert.deepEqual(proposal.outcomeIds, []);
  sqlite.prepare("DELETE FROM records WHERE owner='owner' AND kind='source' AND id='source'").run();
  const approved = await store.approve('owner', proposal.id);
  assert.deepEqual(approved.memory.sourceIds, []); assert.deepEqual(approved.memory.sourceRevisions, []);
  assert.deepEqual(approved.memory.outcomeIds, []); assert.equal(approved.memory.unscopedContext, false);
});

test('behavior evidence needs distinct conversations and stales when a correction changes or is deleted', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); seedBehaviorEvidence(insert);
  enableBehaviorLearning(sqlite);
  const store = memoryProposalStore(database);
  await assert.rejects(store.create('owner', { ...behaviorInput(), behaviorEvidence: [
    { messageId: 'correction-one', conversationId: 'conversation', observedAt: 1, quote: 'I prefer concise replies.' },
    { messageId: 'correction-two', conversationId: 'conversation', observedAt: 1, quote: 'I prefer concise replies.' },
  ] }), /two conversations/);
  const changed = await store.create('owner', behaviorInput());
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','I prefer detailed replies.'),updated_at=2 WHERE id='correction-two'").run();
  await assert.rejects(store.approve('owner', changed.id), /Behavior evidence/);
  assert.equal((await store.list('owner')).find(item => item.id === changed.id)?.status, 'stale');
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','I prefer concise replies.'),updated_at=3 WHERE id='correction-two'").run();
  const deleted = await store.create('owner', behaviorInput());
  sqlite.prepare("DELETE FROM records WHERE id='correction-one'").run();
  await assert.rejects(store.approve('owner', deleted.id), /Behavior evidence/);
  assert.equal((await store.list('owner')).find(item => item.id === deleted.id)?.status, 'stale');
});

test('forgetting a newly approved memory removes its proposal and version copies', async t => {
  const { database, seed, sqlite } = fixture(t); seed();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input), approved = await store.approve('owner', proposal.id);
  await forgetPrivateRecord('owner', 'memory', approved.memory.id);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE id=?").get(approved.memory.id)?.count || 0, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE id=?").get(proposal.id)?.count || 0, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version' AND data ->> '$.memoryId'=?").get(approved.memory.id)?.count || 0, 0);
});

test('forgetting an approved habit leaves an opaque suppression so old corrections cannot recreate it', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); seedBehaviorEvidence(insert); enableBehaviorLearning(sqlite);
  const store = memoryProposalStore(database), proposal = await store.create('owner', behaviorInput()), approved = await store.approve('owner', proposal.id);
  await forgetPrivateRecord('owner', 'memory', approved.memory.id);
  const suppressions = sqlite.prepare("SELECT id,data FROM records WHERE owner='owner' AND kind='behavior-suppression'").all() as Array<{id:string;data:string}>;
  // The complete set: stored key, the exact quote key and its unambiguous semantic alias (response_length/concise).
  assert.equal(suppressions.length, 2); assert.equal(JSON.stringify(suppressions).includes('concise'), false);
  insert('fresh-conversation', 'conversation', { title: 'Fresh chat' });
  insert('fresh-assistant', 'message', { role: 'assistant', content: { summary: 'Answer' }, conversationId: 'fresh-conversation' });
  insert('fresh-outcome', 'task-outcome', { result: 'answered', conversationId: 'fresh-conversation', observableResult: { messageId: 'fresh-assistant' }, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  await assert.rejects(store.create('owner', { ...behaviorInput(), outcomeId: 'fresh-outcome' }), /rejected or forgotten/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory' AND json_extract(data,'$.origin')='behavior-correction'").get()?.count, 0);
});

test('a later chat turn does not invalidate the saved assistant outcome anchor', async t => {
  const { database, seed, sqlite } = fixture(t); seed();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.preview','A later turn'),updated_at=2 WHERE id='conversation'").run();
  assert.equal((await store.approve('owner', proposal.id)).memory.content, input.content);
});

test('rejection consumes a proposal without writing memory', async t => {
  const { database, seed, sqlite } = fixture(t); seed();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  assert.equal((await store.reject('owner', proposal.id)).status, 'rejected');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory'").get()?.count, 0);
  await assert.rejects(store.approve('owner', proposal.id), /consumed/);
  assert.equal((await store.reject('owner', proposal.id)).status, 'rejected');
});

test('updating a target memory uses its captured revision and saves the prior lineage version', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); insert('target', 'memory', { title: 'Old title', content: 'Old content', version: 4, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  const store = memoryProposalStore(database), proposal = await store.create('owner', { ...input, memoryId: 'target' });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Concurrent edit'),updated_at=2 WHERE id='target'").run();
  await assert.rejects(store.approve('owner', proposal.id), /target changed/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 0);
  assert.equal((await store.list('owner'))[0].status, 'stale');
  const refreshed = await store.create('owner', { ...input, memoryId: 'target' });
  assert.notEqual(refreshed.id, proposal.id);
  assert.equal((await store.approve('owner', refreshed.id)).memory.content, input.content);
});

test('reviewed update preserves the memory id and stores the complete new lineage in its version', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); insert('target', 'memory', { title: 'Old title', content: 'Old content', version: 4, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  const store = memoryProposalStore(database), proposal = await store.create('owner', { ...input, memoryId: 'target' });
  const approved = await store.approve('owner', proposal.id);
  assert.equal(approved.memory.id, 'target'); assert.equal(approved.memory.version, 5); assert.equal(approved.memory.reviewed, true);
  const version = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='memory-version'").get()?.data));
  assert.equal(version.memoryId, 'target'); assert.equal(version.version, 4); assert.equal(version.content, 'Old content');
});

test('a reviewed target with equivalent noncanonical JSON remains eligible for another correction', async t => {
  let raceTargetOnInsert = false;
  const { database, seed, insert, sqlite } = fixture(t, { beforeProposalInsert(sqlite) {
    if (!raceTargetOnInsert) return;
    raceTargetOnInsert = false;
    sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Concurrent edit'),updated_at=updated_at+1 WHERE id='target'").run();
  } });
  seed(); insert('target', 'memory', { title: 'Old title', content: 'Old content', version: 1, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  const store = memoryProposalStore(database);
  const first = await store.create('owner', { ...input, memoryId: 'target' });
  const firstApproval = await store.approve('owner', first.id);
  assert.equal(firstApproval.memory.version, 2);

  const raw = String(sqlite.prepare("SELECT data FROM records WHERE id='target'").get()?.data);
  assert.match(raw, /"version":2\.0/);
  const equivalentRaw = ` ${raw.replace('"version":2.0', '"snapshotOnly":"RAW_SNAPSHOT_SECRET","version":2.0').replaceAll(',', ', ')} `;
  assert.equal(JSON.parse(equivalentRaw).version, 2);
  sqlite.prepare("UPDATE records SET data=? WHERE id='target'").run(equivalentRaw);

  const next = await store.create('owner', { ...input, content: 'Another correction.', memoryId: 'target' });
  assert.equal(JSON.stringify(next).includes('"version":2.0'), false);
  assert.equal(JSON.stringify(next).includes('RAW_SNAPSHOT_SECRET'), false);
  const nextApproval = await store.approve('owner', next.id);
  assert.equal(nextApproval.memory.version, 3);

  raceTargetOnInsert = true;
  await assert.rejects(store.create('owner', { ...input, content: 'Reject a concurrent edit.', memoryId: 'target' }), /Provenance changed or was forgotten/);
});

test('owner-created memories without lineage arrays remain eligible correction targets', async t => {
  const { database, seed, insert } = fixture(t); seed(); insert('target', 'memory', { title: 'Owner note', content: 'Old fact', origin: 'user', reviewed: true, version: 1 });
  const store = memoryProposalStore(database), proposal = await store.create('owner', { ...input, memoryId: 'target' });
  assert.equal((await store.approve('owner', proposal.id)).memory.content, input.content);
});

test('outcomes can reference reviewed owner memories with the ordinary no-lineage-array shape', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed();
  insert('owner-memory', 'memory', { title: 'My preference', content: 'Short answers.', origin: 'user', reviewed: true });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json('[\"owner-memory\"]')) WHERE id IN ('outcome','assistant-message')").run();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  assert.deepEqual(proposal.memoryIds, ['owner-memory']);
  assert.deepEqual((await store.approve('owner', proposal.id)).memory.memoryIds, ['owner-memory']);
});

test('updating a legacy active memory without version starts at version 2', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(); insert('legacy-target', 'memory', { title: 'Old title', content: 'Old content', sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  const store = memoryProposalStore(database), proposal = await store.create('owner', { ...input, memoryId: 'legacy-target' });
  const approved = await store.approve('owner', proposal.id);
  assert.equal(approved.memory.version, 2);
  const previous = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='memory-version'").get()?.data));
  assert.equal(previous.version, 1); assert.equal(previous.content, 'Old content');
});

test('changed outcome or assistant message revisions create a fresh retry identity', async t => {
  const { database, seed, sqlite } = fixture(t); seed();
  const store = memoryProposalStore(database), original = await store.create('owner', input);
  sqlite.prepare("UPDATE records SET updated_at=2 WHERE id IN ('outcome','assistant-message')").run();
  await assert.rejects(store.approve('owner', original.id), /anchors or target changed/);
  const refreshed = await store.create('owner', input);
  assert.notEqual(refreshed.id, original.id); assert.equal(refreshed.status, 'pending');
  assert.equal((await store.approve('owner', refreshed.id)).memory.content, input.content);
});

test('source dependency changes stale a proposal and yield a new deduplicated candidate', async t => {
  const { database, seed, sqlite } = fixture(t); seed(true);
  const store = memoryProposalStore(database), original = await store.create('owner', input);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.title','Updated source title') WHERE id='source'").run();
  await assert.rejects(store.approve('owner', original.id), /referenced source/);
  assert.equal((await store.list('owner')).find(item => item.id === original.id)?.status, 'stale');
  const refreshed = await store.create('owner', input);
  assert.notEqual(refreshed.id, original.id); assert.equal(refreshed.status, 'pending');
  assert.equal((await store.approve('owner', refreshed.id)).memory.content, input.content);
});

test('recursive memory dependency changes stale approval and change the retry identity', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed();
  insert('dependency', 'memory', { title: 'Base', content: 'Original', sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json('[\"dependency\"]')) WHERE id IN ('outcome','assistant-message')").run();
  const store = memoryProposalStore(database), original = await store.create('owner', input);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Changed dependency'),updated_at=2 WHERE id='dependency'").run();
  await assert.rejects(store.approve('owner', original.id), /referenced source, memory/);
  const refreshed = await store.create('owner', input);
  assert.notEqual(refreshed.id, original.id); assert.equal(refreshed.status, 'pending');
  assert.equal((await store.approve('owner', refreshed.id)).memory.content, input.content);
});

test('malformed long or non-string dependency IDs are rejected instead of being dropped', async t => {
  const { database, seed, sqlite } = fixture(t); seed();
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json(?)) WHERE id='outcome'").run(JSON.stringify(['x'.repeat(201)]));
  await assert.rejects(memoryProposalStore(database).create('owner', input), /record ID is invalid/);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json('[7]')) WHERE id='outcome'").run();
  await assert.rejects(memoryProposalStore(database).create('owner', input), /record ID is invalid/);
});

test('source revision references without a comparable revision are rejected', async t => {
  const { database, seed, sqlite } = fixture(t); seed(true);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json('[{\"id\":\"source\"}]')) WHERE id='outcome'").run();
  await assert.rejects(memoryProposalStore(database).create('owner', input), /comparable revision/);
});

test('recursive lineage carries indirect memories and sources into the forget and revocation guards', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(true);
  insert('memory-a', 'memory', { title: 'A', content: 'old', sourceIds: [], contextSourceIds: ['source'], sourceRevisions: [{ id: 'source', revision: 2 }], memoryIds: [], wikiIds: [] });
  insert('memory-b', 'memory', { title: 'B', content: 'derived', sourceIds: ['source'], sourceRevisions: [{ id: 'source', revision: 3 }], memoryIds: ['memory-a'], wikiIds: [] });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json('[\"memory-b\"]')) WHERE id IN ('outcome','assistant-message')").run();
  const store = memoryProposalStore(database);
  await assert.rejects(store.create('owner', input), /revision/);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json('[{\"id\":\"source\",\"revision\":3}]')) WHERE id='memory-a'").run();
  const proposal = await store.create('owner', input);
  assert.deepEqual(proposal.memoryIds, ['memory-a', 'memory-b']);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked') WHERE id='source'").run();
  await assert.rejects(store.approve('owner', proposal.id), error => error instanceof TypeError && /source/.test(error.message));
});

test('source revision changes and source deletion block proposal creation', async t => {
  const { database, seed, sqlite } = fixture(t); seed(true);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',4) WHERE id='source'").run();
  await assert.rejects(memoryProposalStore(database).create('owner', input), /source revision/);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',3) WHERE id='source'").run();
  const proposal = await memoryProposalStore(database).create('owner', input);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked') WHERE id='source'").run();
  await assert.rejects(memoryProposalStore(database).approve('owner', proposal.id), /removed, changed or revoked|changed or was forgotten/);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','ready') WHERE id='source'").run();
  const second = await memoryProposalStore(database).create('owner', { ...input, content: 'A distinct correction.' });
  sqlite.prepare("DELETE FROM records WHERE id='source'").run();
  await assert.rejects(memoryProposalStore(database).approve('owner', second.id), /source/);
});

test('proposal lineage keeps the earliest expiry from outcome and message references', async t => {
  const { database, seed, sqlite, get } = fixture(t); seed(true);
  const now = Date.now(), earliest = now + 60_000;
  sqlite.prepare("UPDATE records SET data=? WHERE id='source'").run(JSON.stringify({ ...get('source'), expiresAt: now + 120_000 }));
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json(?)) WHERE id='outcome'").run(JSON.stringify([{ id: 'source', revision: 3, expiresAt: now + 90_000 }]));
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json(?)) WHERE id='assistant-message'").run(JSON.stringify([{ id: 'source', revision: 3, expiresAt: earliest }]));

  const proposal = await memoryProposalStore(database).create('owner', input);
  assert.deepEqual(proposal.sourceRevisions, [{ id: 'source', revision: 3, expiresAt: earliest }]);
});

test('nested dependency expiry wins when refs arrive in different orders and source expiry is absent or later', async t => {
  for (const sourceExpiry of [undefined, Date.now() + 180_000]) {
    const { database, seed, insert, sqlite, get } = fixture(t); seed(true);
    const now = Date.now(), earliest = now + 30_000;
    insert('dependency', 'memory', { title: 'Base', content: 'Derived fact', sourceIds: ['source'], sourceRevisions: [{ id: 'source', revision: 3, expiresAt: earliest }], memoryIds: [], wikiIds: [] });
    sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json(?)) WHERE id='outcome'").run(JSON.stringify([{ id: 'source', revision: 3, expiresAt: now + 100_000 }]));
    sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json(?),'$.memoryIds',json('[\"dependency\"]')) WHERE id='assistant-message'").run(JSON.stringify([{ id: 'source', revision: 3, expiresAt: now + 80_000 }]));
    if (sourceExpiry !== undefined) sqlite.prepare("UPDATE records SET data=? WHERE id='source'").run(JSON.stringify({ ...get('source'), expiresAt: sourceExpiry }));

    const proposal = await memoryProposalStore(database).create('owner', input);
    assert.deepEqual(proposal.sourceRevisions, [{ id: 'source', revision: 3, expiresAt: earliest }]);
  }
});

test('approved memory and version retain the effective expiry and strict recall drops them after it', async t => {
  const { database, seed, sqlite, get } = fixture(t); seed(true);
  const now = Date.now(), earliest = now + 60_000;
  sqlite.prepare("UPDATE records SET data=? WHERE id='source'").run(JSON.stringify({ ...get('source'), expiresAt: now + 120_000 }));
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json(?)) WHERE id='outcome'").run(JSON.stringify([{ id: 'source', revision: 3, expiresAt: earliest }]));
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json(?)) WHERE id='assistant-message'").run(JSON.stringify([{ id: 'source', revision: 3, expiresAt: now + 90_000 }]));
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  const { memory } = await store.approve('owner', proposal.id);
  const version = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='memory-version'").get()?.data));
  assert.deepEqual(memory.sourceRevisions, [{ id: 'source', revision: 3, expiresAt: earliest }]);
  assert.deepEqual(version.sourceRevisions, memory.sourceRevisions);
  const source = { id: 'source', status: 'ready', revision: 3, expiresAt: now + 120_000 };
  assert.equal(scopeKnowledgeContext({ sources: [source], memories: [memory], wiki: [], history: [], now: earliest + 1 }).memories.length, 0);
});

test('pending proposals whose saved source reference expires before approval are rejected', async t => {
  const { database, seed, sqlite } = fixture(t); seed(true);
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json(?)) WHERE id IN ('outcome','assistant-message')").run(JSON.stringify([{ id: 'source', revision: 3, expiresAt: 2_000 }]));
    const store = memoryProposalStore(database), proposal = await store.create('owner', input);
    now = 2_000;
    await assert.rejects(store.approve('owner', proposal.id), /expired/i);
    assert.equal((await store.list('owner'))[0].status, 'stale');
  } finally {
    Date.now = originalNow;
  }
});

test('zero and non-finite source expiries fail closed', async t => {
  const { database, seed, sqlite, get } = fixture(t); seed(true);
  sqlite.prepare("UPDATE records SET data=? WHERE id='source'").run(JSON.stringify({ ...get('source'), expiresAt: 0 }));
  await assert.rejects(memoryProposalStore(database).create('owner', input), /source/);
  sqlite.prepare("UPDATE records SET data=? WHERE id='source'").run(JSON.stringify({ ...get('source'), expiresAt: 'not-a-number' }));
  await assert.rejects(memoryProposalStore(database).create('owner', input), /expiry is invalid/);
  sqlite.prepare("UPDATE records SET data=? WHERE id='source'").run(JSON.stringify({ title: 'Private source title', content: 'SECRET SOURCE BODY', status: 'ready', revision: 3 }));
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceRevisions',json(?)) WHERE id='outcome'").run(JSON.stringify([{ id: 'source', revision: 3, expiresAt: 0 }]));
  await assert.rejects(memoryProposalStore(database).create('owner', input), /expired/);
});

test('a forget fence inserted after reads prevents the proposal insert from recreating descendants', async t => {
  const { database, seed, sqlite } = fixture(t); seed();
  const lineage = { sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] };
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('private', 'owner', 'memory', JSON.stringify({ ...lineage, title: 'private', content: 'x' }));
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('derived', 'owner', 'memory', JSON.stringify({ ...lineage, title: 'derived', content: 'y', memoryIds: ['private'] }));
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json('[\"derived\"]')) WHERE id IN ('outcome','assistant-message')").run();
  let raced = false;
  const racing = { ...database, prepare: (sql: string) => {
    const statement = database.prepare(sql);
    return { ...statement, bind: (...values: SQLInputValue[]) => {
      const bound = statement.bind(...values);
      return { ...bound, run: async () => {
        if (!raced && sql.includes("'memory-proposal'")) {
          raced = true;
          sqlite.prepare("INSERT INTO records VALUES('fence','owner','forget-tombstone','{\"targetKind\":\"memory\",\"targetId\":\"private\"}',2,2)").run();
          sqlite.prepare("DELETE FROM records WHERE id='private'").run();
        }
        return bound.run();
      } };
    } };
  } } as unknown as D1Database;
  await assert.rejects(memoryProposalStore(racing).create('owner', input), /Provenance changed/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-proposal'").get()?.count, 0);
});

test('concurrent approvals consume exactly once and cannot duplicate a new memory', async t => {
  const { database, seed, sqlite } = fixture(t); seed();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  const results = await Promise.allSettled([store.approve('owner', proposal.id), store.approve('owner', proposal.id)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory'").get()?.count, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 1);
});

test('attachment-derived proposals carry mixed context into the saved memory and strict recall excludes it', async t => {
  const { database, seed, sqlite } = fixture(t); seed(true);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.unscopedContext',json('true'),'$.attachmentIds',json('[\"upload-1\"]'),'$.attachments',json('[{\"id\":\"upload-1\",\"name\":\"notes.txt\"}]')) WHERE id IN ('outcome','assistant-message')").run();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  assert.equal(proposal.unscopedContext, true);
  const { memory } = await store.approve('owner', proposal.id);
  assert.equal(memory.unscopedContext, true);
  const source = { id: 'source', status: 'ready', revision: 3, sourceIds: ['source'] };
  assert.equal(scopeKnowledgeContext({ sources: [source], memories: [memory], wiki: [], history: [], sourceIds: ['source'] }).memories.length, 0);
  assert.equal(scopeKnowledgeContext({ sources: [source], memories: [memory], wiki: [], history: [] }).memories.length, 1);
  const version = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='memory-version'").get()?.data));
  assert.equal(version.unscopedContext, true);
});

test('legacy assistant answers without a scope flag fail closed when earlier conversation turns had attachments', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(true);
  insert('earlier-upload', 'message', { role: 'user', content: 'Uploaded notes', conversationId: 'conversation', attachments: [{ id: 'upload-1', name: 'notes.txt' }] });
  sqlite.prepare("UPDATE records SET data=json_remove(data,'$.unscopedContext') WHERE id='assistant-message'").run();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  assert.equal(proposal.unscopedContext, true);
  assert.equal((await store.approve('owner', proposal.id)).memory.unscopedContext, true);
});

test('recursive memory and wiki scope restrictions propagate to an approved memory', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(true);
  insert('restricted-memory', 'memory', { title: 'Attachment-derived', content: 'Mixed context', sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], unscopedContext: true });
  insert('restricted-wiki', 'wiki-page', { title: 'Mixed note', content: 'Mixed context', sourceIds: ['source'], sourceRevisions: [{ id: 'source', revision: 3 }], memoryIds: ['restricted-memory'], wikiIds: [] });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.wikiIds',json('[\"restricted-wiki\"]')) WHERE id IN ('outcome','assistant-message')").run();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  assert.equal(proposal.unscopedContext, true);
  assert.equal((await store.approve('owner', proposal.id)).memory.unscopedContext, true);
});

test('source-free memory and wiki dependencies make a selected-source answer unscoped', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(true);
  insert('general-memory', 'memory', { title: 'General note', content: 'Available in general recall', sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  insert('general-wiki', 'wiki-page', { title: 'General wiki note', content: 'Available in general recall', sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [] });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json('[\"general-memory\"]'),'$.wikiIds',json('[\"general-wiki\"]')) WHERE id IN ('outcome','assistant-message')").run();
  const store = memoryProposalStore(database), proposal = await store.create('owner', input);
  assert.equal(proposal.unscopedContext, true);
  const { memory } = await store.approve('owner', proposal.id);
  assert.equal(memory.unscopedContext, true);
  const source = { id: 'source', status: 'ready', revision: 3, sourceIds: ['source'] };
  assert.equal(scopeKnowledgeContext({ sources: [source], memories: [memory], wiki: [], history: [], sourceIds: ['source'] }).memories.length, 0);
});

test('target update inherits unscoped context and prior version preserves the original flag', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed(true);
  insert('target', 'memory', { title: 'Old title', content: 'Old content', version: 4, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], unscopedContext: false });
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.unscopedContext',json('true'),'$.attachmentIds',json('[\"upload-1\"]')) WHERE id IN ('outcome','assistant-message')").run();
  const store = memoryProposalStore(database), proposal = await store.create('owner', { ...input, memoryId: 'target' });
  const { memory } = await store.approve('owner', proposal.id);
  assert.equal(memory.unscopedContext, true);
  const previous = JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='memory-version'").get()?.data));
  assert.equal(previous.unscopedContext, false);
});

test('an already restricted target stays restricted and legacy pending proposals fail closed', async t => {
  const { database, seed, insert, sqlite } = fixture(t); seed();
  insert('target', 'memory', { title: 'Old title', content: 'Old content', version: 4, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], unscopedContext: true });
  const store = memoryProposalStore(database), pending = await store.create('owner', { ...input, memoryId: 'target' });
  assert.equal(pending.unscopedContext, true);
  sqlite.prepare("UPDATE records SET data=json_remove(data,'$.unscopedContext') WHERE id=?").run(pending.id);
  await assert.rejects(store.approve('owner', pending.id), /provenance changed|scope changed/i);

  const proposal = await store.create('owner', { ...input, content: 'A fresh correction.', memoryId: 'target' });
  const { memory } = await store.approve('owner', proposal.id);
  assert.equal(memory.unscopedContext, true);
});
