import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Miniflare } from 'miniflare';

const origin = 'https://workspace-fixture.chatgpt.site';
const owner = 'workspace-owner';
const environment: Record<string, unknown> = { SITE_ORIGIN: origin, SITE_OWNER_PRIVATE: 'true' };
const background: Promise<unknown>[] = [];
Object.assign(globalThis, { oronWorkspacePrivacy: {
  environment, background,
  user: { userId: owner, email: 'fixture@example.invalid', fullName: 'Fixture owner' },
} });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') {
      return { url: 'data:text/javascript,export const env=globalThis.oronWorkspacePrivacy.environment;export const waitUntil=work=>globalThis.oronWorkspacePrivacy.background.push(work);', shortCircuit: true };
    }
    if (specifier === '@/app/chatgpt-auth') {
      return { url: 'data:text/javascript,export const getChatGPTUser=async()=>globalThis.oronWorkspacePrivacy.user;', shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { GET, DELETE } = await import('../app/api/[...path]/route.ts');

const cases = [
  ['state', 1], ['state', 2], ['state', 'pending'],
  ['conversations', 1], ['conversations', 'pending'],
  ['wiki/export', 1], ['wiki/export', 'pending'],
  ['export', 1], ['export', 'pending'],
  ['workflows/runs/fixture-run', 1], ['workflows/runs/fixture-run', 'pending'],
  ['learning', 1], ['learning', 'pending'],
  ['learning/memory-proposals/anchor?messageId=fixture-message', 1],
  ['learning/memory-proposals/anchor?messageId=fixture-message', 'pending'],
] as const;
for (const [path, boundary] of cases) test(`/api/${path} never mixes privacy revisions across ${boundary === 'pending' ? 'a published pending forget' : `${boundary} completed forgets`}`, async t => {
  const forgets = boundary === 'pending' ? 1 : boundary;
  const workflowDetail = path === 'workflows/runs/fixture-run';
  const learningAnchor = path.startsWith('learning/memory-proposals/anchor?');
  const worker = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("test fixture"); } };',
    d1Databases: ['DB'],
  });
  t.after(() => worker.dispose());
  const db = await worker.getD1Database('DB');
  const migrations = new URL('../drizzle/', import.meta.url);
  for (const file of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(file, migrations), 'utf8');
    for (const unit of sql.split(';').filter(statement => statement.trim())) await db.prepare(unit).run();
  }
  const now = Date.now();
  const insert = db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const key = db.prepare('INSERT INTO keys VALUES (?,?,?)');
  await db.batch([
    key.bind('owner', owner, now),
    key.bind('legacy-conversations:' + owner, 'complete', now),
    ...Array.from({ length: forgets }, (_, index) => insert.bind('target-' + index, owner, 'memory',
      JSON.stringify({ origin: 'user', title: 'Retiring fixture', content: 'fixture note to forget' }), now, now)),
    insert.bind('other', owner, 'memory', JSON.stringify({ origin: 'user', title: 'Unrelated fixture', content: 'unrelated fixture note' }), now, now),
  ]);
  if (path === 'conversations' || workflowDetail || learningAnchor) {
    await db.batch([
      insert.bind('fixture-chat', owner, 'conversation', JSON.stringify({ title: 'Retiring chat', preview: 'fixture note to forget', messageCount: 1 }), now, now),
      insert.bind('fixture-message', owner, 'message', JSON.stringify({ role: 'assistant', conversationId: 'fixture-chat', memoryIds: ['target-0'], wikiIds: [],
        content: { summary: 'fixture note to forget', sections: [], sources: [], followUp: null } }), now, now),
      insert.bind('other-chat', owner, 'conversation', JSON.stringify({ title: 'Independent chat', preview: 'unrelated fixture note', messageCount: 0 }), now, now),
    ]);
  }
  if (workflowDetail) await insert.bind('fixture-run', owner, 'workflow-run', JSON.stringify({ owner, conversationId: 'fixture-chat',
    status: 'succeeded', actionIds: [], limitations: [], plan: { steps: [{ id: 'summary', module: 'evidence.synthesize' }] },
    steps: { summary: { status: 'succeeded', output: { summary: 'fixture note to forget' } } },
    lineage: { memoryRevisions: [{ id: 'target-0', updatedAt: now }], contextMessageRefs: [{ id: 'fixture-message', conversationId: 'fixture-chat' }] },
  }), now, now).run();
  if (path === 'learning' || learningAnchor) await db.batch([
    insert.bind('fixture-outcome', owner, 'task-outcome', JSON.stringify({ objective: 'fixture note to forget', result: 'answered',
      conversationId: 'fixture-chat', observableResult: { messageId: 'fixture-message' }, memoryIds: ['target-0'] }), now, now),
    insert.bind('independent-outcome', owner, 'task-outcome', JSON.stringify({ objective: 'unrelated fixture note', result: 'success' }), now, now),
  ]);
  if (boundary === 'pending') {
    // Commit the memory's tombstone but leave the old record in place while a workspace read is already running.
    await db.prepare(`CREATE TRIGGER fixture_forget_interrupt BEFORE DELETE ON records
      WHEN OLD.kind='memory' AND OLD.id='target-0' BEGIN SELECT RAISE(ABORT,'fixture interruption'); END;`).run();
  }

  let attempt = 0;
  const pauses = Array.from({ length: forgets }, () => ({
    selected: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>(),
  }));
  const native = new WeakMap<object, D1PreparedStatement>();
  function prepare(sql: string, values: unknown[] = []): D1PreparedStatement {
    const statement = values.length ? db.prepare(sql).bind(...values) : db.prepare(sql);
    const wrapped = {
      bind: (...args: unknown[]) => prepare(sql, args),
      first: async (column?: string) => {
        const result = await (column === undefined ? statement.first() : statement.first(column));
        const runSelected = workflowDetail &&
          (sql.startsWith('SELECT run.id,run.data,run.created_at,run.updated_at FROM records run') && values[1] === 'fixture-run' ||
            sql.startsWith('SELECT id,data,created_at,updated_at FROM records WHERE') && values[1] === 'workflow-run' && values[2] === 'fixture-run');
        const anchorSelected = learningAnchor && sql.startsWith('SELECT o.id,o.data FROM records o') && values[1] === 'fixture-message';
        if (attempt < pauses.length && values[0] === owner && (runSelected || anchorSelected)) {
          const pause = pauses[attempt++];
          pause.selected.resolve();
          await pause.release.promise;
        }
        return result;
      },
      all: async () => {
        const rows = await statement.all();
        const snapshotRead = path === 'conversations' ? sql.startsWith("SELECT * FROM records WHERE owner=? AND kind='conversation'")
          : values[1] === (path === 'learning' ? 'task-outcome' : 'memory') &&
            sql.startsWith('SELECT * FROM records WHERE owner=? AND kind=? ORDER BY updated_at');
        if (attempt < pauses.length && values[0] === owner && snapshotRead) {
          const pause = pauses[attempt++];
          pause.selected.resolve();
          await pause.release.promise;
        }
        return rows;
      },
      run: () => statement.run(),
    } as unknown as D1PreparedStatement;
    native.set(wrapped, statement);
    return wrapped;
  }
  environment.DB = {
    prepare,
    batch: (items: D1PreparedStatement[]) => db.batch(items.map(item => native.get(item) ?? item)),
  };
  t.mock.method(globalThis, 'fetch', () => assert.fail('workspace fixture must not reach any external service'));
  const loading = GET(new Request(origin + '/api/' + path));
  try {
    for (const [index, pause] of pauses.entries()) {
      await Promise.race([
        pause.selected.promise,
        loading.then(() => assert.fail('the workspace finalized before reading the guarded snapshot')),
      ]);
      const id = 'target-' + index;
      const forgotten = await DELETE(new Request(origin + '/api/memory/' + id, { method: 'DELETE' }));
      assert.equal(forgotten.status, boundary === 'pending' ? 500 : 200);
      const remaining = await db.prepare('SELECT id FROM records WHERE id=?').bind(id).first();
      if (boundary === 'pending') {
        assert.equal(remaining?.id, id);
        assert.ok(await db.prepare("SELECT id FROM records WHERE kind='forget-tombstone' AND json_extract(data,'$.targetId')=?").bind(id).first());
      } else assert.equal(remaining, null);
      pause.release.resolve();
    }
  } finally {
    for (const pause of pauses) pause.release.resolve();
  }
  const response = await loading;
  await Promise.all(background.splice(0));
  if (forgets === 2 || boundary === 'pending') {
    assert.equal(response.status, 409);
    assert.doesNotMatch(await response.text(), /fixture note to forget/);
  } else if (path === 'state') {
    assert.equal(response.status, 200);
    const state = await response.json() as { memories: { id: string }[]; user: { privacyRevision: number } };
    assert.ok(state.user.privacyRevision > 0);
    assert.deepEqual(state.memories.map(memory => memory.id), ['other']);
  } else if (workflowDetail || learningAnchor) {
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), /fixture note to forget/);
  } else {
    assert.equal(response.status, 200);
    const payload = await response.text();
    assert.doesNotMatch(payload, /fixture note to forget/);
    assert.match(payload, /unrelated fixture note/);
  }
});

test('an attachment read already awaiting R2 respects a committed conversation erase', { timeout: 20_000 }, async t => {
  const worker = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("test fixture"); } };',
    d1Databases: ['DB'], r2Buckets: ['BUCKET'],
  });
  t.after(() => worker.dispose());
  const db = await worker.getD1Database('DB');
  await db.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT, kind TEXT, data TEXT, created_at INTEGER, updated_at INTEGER); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);');
  const bucket = await worker.getR2Bucket('BUCKET');
  const acquired = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const prior = { DB: environment.DB, BUCKET: environment.BUCKET };
  Object.assign(environment, { DB: db, BUCKET: {
    async get(key: string) {
      const object = await bucket.get(key);
      if (key.endsWith('/target')) {
        acquired.resolve();
        await release.promise;
      }
      return object;
    },
    list: bucket.list.bind(bucket),
    delete: bucket.delete.bind(bucket),
  } });
  t.after(() => Object.assign(environment, prior));
  const insert = db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const now = Date.now();
  const privateText = 'Synthetic retiring attachment';
  await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner', owner, now).run();
  for (const id of ['target', 'other']) {
    const conversation = `chat-${id}`;
    const attachment = { id, name: `${id}.txt`, mimeType: 'text/plain', size: privateText.length, url: `/api/attachments/${id}` };
    await db.batch([
      insert.bind(conversation, owner, 'conversation', JSON.stringify({ title: conversation, preview: '', messageCount: 1 }), now, now),
      insert.bind(`message-${id}`, owner, 'message', JSON.stringify({ role: 'user', conversationId: conversation, content: 'Fixture', attachments: [attachment] }), now, now),
    ]);
    await bucket.put(`chat-attachments/${owner}/${conversation}/${id}`, privateText);
  }
  await db.prepare(`CREATE TRIGGER fixture_attached_erase_delay BEFORE DELETE ON records
      WHEN OLD.id='chat-target' BEGIN SELECT RAISE(ABORT,'fixture erase interrupted'); END;`).run();
  const loading = GET(new Request(origin + '/api/attachments/target'));
  try {
    await Promise.race([acquired.promise, loading.then(() => assert.fail('the download finished before R2 returned'))]);
    const result = await DELETE(new Request(origin + '/api/conversations/chat-target', { method: 'DELETE' }));
    assert.equal(result.status, 500);
    assert.equal(await db.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='forget-tombstone'").bind(owner).first('count'), 1);
    assert.notEqual(await bucket.head(`chat-attachments/${owner}/chat-target/target`), null);
    const unrelated = await GET(new Request(origin + '/api/attachments/other'));
    assert.equal(unrelated.status, 200);
    assert.equal(await unrelated.text(), privateText);
  } finally {
    release.resolve();
  }
  const withheld = await loading;
  assert.equal(withheld.status, 404);
  assert.ok(!(await withheld.text()).includes(privateText));
});
