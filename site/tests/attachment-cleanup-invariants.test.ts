import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { drainChatAttachmentCleanups, queueChatAttachmentCleanup, saveChatAttachments } from '../lib/oron/attachments.ts';
import { conversationStore } from '../lib/oron/conversations.ts';
import { runtime } from '../lib/oron/store.ts';

const owner = 'fixture-owner';
const otherOwner = 'independent-fixture-owner';
const prefix = (actor: string, chat: string) => `chat-attachments/${encodeURIComponent(actor)}/${encodeURIComponent(chat)}/`;
const attachmentId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const syntheticFile = (name = 'fixture.txt') => new File(['Synthetic maintenance fixture'], name, { type: 'text/plain' });

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE INDEX records_owner_kind ON records(owner,kind,updated_at);
    CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);`);
  const prepare = (sql: string, values: SQLInputValue[] = []) => ({
    sql, values,
    bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  const database = {
    prepare,
    batch: async (items: Array<ReturnType<typeof prepare>>) => {
      sqlite.exec('BEGIN');
      try {
        const results = items.map(({ sql, values }) => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as D1Database;
  const objects = new Map<string, Uint8Array>();
  const unavailable = new Set<string>();
  const attempts: Array<{ kind: 'delete' | 'list'; target: string }> = [];
  let failedPut = 0;
  let puts = 0;
  const bucket = {
    put: async (key: string, bytes: Uint8Array) => {
      objects.set(key, bytes);
      if (failedPut) unavailable.add(key);
      if (++puts === failedPut) {
        failedPut = 0;
        throw new Error('Fixture upload response interrupted');
      }
    },
    delete: async (input: string | string[]) => {
      const keys = Array.isArray(input) ? input : [input];
      for (const key of keys) {
        attempts.push({ kind: 'delete', target: key });
        if (unavailable.has(key)) throw new Error('Fixture object cleanup interrupted');
        objects.delete(key);
      }
    },
    list: async ({ prefix: requested }: { prefix: string }) => {
      attempts.push({ kind: 'list', target: requested });
      if (unavailable.has(requested)) throw new Error('Fixture prefix listing interrupted');
      return { truncated: false, objects: [...objects.keys()].filter(key => key.startsWith(requested)).map(key => ({ key })) };
    },
  } as unknown as R2Bucket;
  const env = runtime();
  const oldDb = env.DB;
  const oldBucket = env.BUCKET;
  env.DB = database;
  env.BUCKET = bucket;
  t.after(() => { env.DB = oldDb; env.BUCKET = oldBucket; sqlite.close(); });
  const jobs = (actor = owner) => sqlite.prepare("SELECT id,data,updated_at FROM records WHERE kind='attachment-cleanup' AND owner=?").all(actor);
  const reset = () => { sqlite.exec('DELETE FROM records'); objects.clear(); unavailable.clear(); attempts.length = 0; };
  return { sqlite, database, objects, unavailable, attempts, jobs, reset, failPutAt: (offset: number) => { failedPut = puts + offset; } };
}

test('bounded cleanup retries allow later healthy intents to progress despite an older failing batch', async t => {
  const f = fixture(t);
  let time = 1_000_000;
  t.mock.method(Date, 'now', () => time);
  for (const limit of [1, 2, 3, 10]) {
    for (let blocked = 0; blocked <= limit + 1; blocked++) {
      for (const healthy of [1, 3]) {
        for (const sameTime of [false, true]) {
          f.reset();
          const size = blocked + healthy;
          const states: Array<{ key: string; failing: boolean }> = [];
          for (let index = 0; index < size; index++) {
            if (!sameTime) time++;
            const chat = `fixture-${index}`;
            const id = attachmentId(index);
            const key = prefix(owner, chat) + id;
            f.objects.set(key, new Uint8Array([1]));
            if (index < blocked) f.unavailable.add(key);
            await queueChatAttachmentCleanup(owner, chat, [id]);
            states.push({ key, failing: index < blocked });
          }
          for (let round = 0; round < Math.ceil(size / limit); round++) {
            const before = f.attempts.length;
            await drainChatAttachmentCleanups(owner, limit);
            assert.ok(f.attempts.length - before <= limit);
          }
          assert.deepEqual([...f.objects.keys()].sort(), states.filter(item => item.failing).map(item => item.key).sort(),
            JSON.stringify({ limit, blocked, healthy, sameTime }));
          assert.equal(f.jobs().length, blocked);
          f.unavailable.clear();
          for (let round = 0; round < Math.ceil(blocked / limit); round++) await drainChatAttachmentCleanups(owner, limit);
          assert.equal(f.objects.size, 0);
          assert.deepEqual(f.jobs(), []);
        }
      }
    }
  }
});

test('an interrupted cleanup acknowledgement does not starve other removals', async t => {
  const f = fixture(t);
  let time = 100;
  t.mock.method(Date, 'now', () => time);
  const first = 'first-cleanup';
  const second = 'second-cleanup';
  const [older] = await saveChatAttachments(owner, first, [syntheticFile()]);
  await queueChatAttachmentCleanup(owner, first, [older.id]);
  time++;
  const [later] = await saveChatAttachments(owner, second, [syntheticFile()]);
  await queueChatAttachmentCleanup(owner, second, [later.id]);
  f.sqlite.exec(`CREATE TEMP TRIGGER fixture_interrupt_cleanup_ack BEFORE DELETE ON records
    WHEN OLD.kind='attachment-cleanup' AND json_extract(OLD.data,'$.conversationId')='first-cleanup'
    BEGIN SELECT RAISE(ABORT,'Fixture cleanup acknowledgement interrupted'); END;`);

  await drainChatAttachmentCleanups(owner, 1);
  assert.ok(!f.objects.has(prefix(owner, first) + older.id));
  assert.equal(f.jobs().length, 2);
  await drainChatAttachmentCleanups(owner, 1);
  assert.equal(f.objects.size, 0);
  assert.equal(f.jobs().length, 1);
  assert.equal(JSON.parse(String(f.jobs()[0].data)).conversationId, first);

  f.sqlite.exec('DROP TRIGGER fixture_interrupt_cleanup_ack');
  await drainChatAttachmentCleanups(owner, 1);
  assert.deepEqual(f.jobs(), []);
});

test('a damaged JSON null intent can be acknowledged without interrupting the following cleanup', async t => {
  const f = fixture(t);
  f.sqlite.prepare("INSERT INTO records VALUES (?,?,'attachment-cleanup',?,1,1)").run('null-intent', owner, 'null');
  const chat = 'normal-cleanup-after-damaged-record';
  const [file] = await saveChatAttachments(owner, chat, [syntheticFile()]);
  await queueChatAttachmentCleanup(owner, chat, [file.id]);

  await drainChatAttachmentCleanups(owner, 2);
  assert.deepEqual(f.jobs(), []);
  assert.deepEqual(f.attempts, [{ kind: 'delete', target: prefix(owner, chat) + file.id }]);
  assert.equal(f.objects.size, 0);
});

test('an unreadable intent rotates if its SQL acknowledgement is interrupted', async t => {
  const f = fixture(t);
  f.sqlite.prepare("INSERT INTO records VALUES (?,?,'attachment-cleanup',?,1,1)").run('damaged-intent', owner, 'null');
  const chat = 'normal-cleanup-after-interrupted-ack';
  const [file] = await saveChatAttachments(owner, chat, [syntheticFile()]);
  const allowedKey = prefix(owner, chat) + file.id;
  await queueChatAttachmentCleanup(owner, chat, [file.id]);
  f.sqlite.exec(`CREATE TEMP TRIGGER fixture_interrupt_damaged_ack BEFORE DELETE ON records
    WHEN OLD.id='damaged-intent'
    BEGIN SELECT RAISE(ABORT,'Fixture damaged acknowledgement interrupted'); END;`);

  await drainChatAttachmentCleanups(owner, 1);
  assert.deepEqual(f.attempts, []);
  assert.equal(f.jobs().length, 2);
  await drainChatAttachmentCleanups(owner, 1);
  assert.deepEqual(f.attempts, [{ kind: 'delete', target: allowedKey }]);
  assert.deepEqual(f.jobs().map(job => job.id), ['damaged-intent']);

  f.sqlite.exec('DROP TRIGGER fixture_interrupt_damaged_ack');
  await drainChatAttachmentCleanups(owner);
  assert.deepEqual(f.jobs(), []);
});

test('the cleanup writer distinguishes an omitted list from unusable exact targets', async t => {
  const f = fixture(t);
  const chat = 'fixture-cleanup-write';
  const id = attachmentId(5);
  await queueChatAttachmentCleanup(owner, chat, []);
  await queueChatAttachmentCleanup(owner, chat, ['unusable']);
  assert.deepEqual(f.jobs(), []);
  await queueChatAttachmentCleanup(owner, chat, ['unusable', id]);
  await queueChatAttachmentCleanup(owner, chat);
  const payloads = f.jobs().map(job => JSON.parse(String(job.data)) as { conversationId: string; ids?: string[] });
  assert.deepEqual(payloads.find(payload => payload.ids), { conversationId: chat, ids: [id] });
  assert.deepEqual(payloads.find(payload => !payload.ids), { conversationId: chat });
  assert.equal(payloads.length, 2);
});

test('damaged explicit lists never start prefix cleanup and mixed lists keep valid exact targets', async t => {
  const f = fixture(t);
  const chat = 'fixture-cleanup-scope';
  const base = prefix(owner, chat);
  const id = attachmentId(7), keep = base + attachmentId(8);
  f.objects.set(base + id, new Uint8Array([1]));
  f.objects.set(keep, new Uint8Array([1]));
  f.unavailable.add(base); // The regression fixture will reject listing before it can remove any synthetic object.
  const insert = f.sqlite.prepare("INSERT INTO records VALUES (?,?,'attachment-cleanup',?,1,1)");
  for (const [index, ids] of [null, [], 'unusable', [null, 'unusable'], {}].entries()) {
    insert.run(`damaged-exact-${index}`, owner, JSON.stringify({ conversationId: chat, ids }));
  }
  insert.run('mixed-exact', owner, JSON.stringify({ conversationId: chat, ids: ['unusable', id] }));

  await drainChatAttachmentCleanups(owner, 10);
  assert.deepEqual(f.attempts, [{ kind: 'delete', target: base + id }]);
  assert.deepEqual([...f.objects.keys()], [keep]);
  assert.deepEqual(f.jobs(), []);
});

test('interrupted staging leaves a durable exact-ID cleanup that keeps a committed sibling file', async t => {
  const f = fixture(t);
  const chat = 'ordinary-fixture-conversation';
  const chats = conversationStore(f.database);
  await chats.create(owner, chat);
  const keep = await saveChatAttachments(owner, chat, [syntheticFile('saved.txt')]);
  const [savedFile] = keep;
  const content = { summary: 'Saved fixture', followUp: null, sections: [], sources: [] };
  assert.ok(await chats.append(owner, chat, 'Keep the file', content, { generatedPrompt: true }, keep));
  const savedKey = prefix(owner, chat) + savedFile.id;
  assert.equal(f.objects.size, 1);

  for (let files = 1; files <= 5; files++) {
    for (let interruptedAt = 1; interruptedAt <= files; interruptedAt++) {
      f.failPutAt(interruptedAt);
      await assert.rejects(saveChatAttachments(owner, chat, Array.from({ length: files }, (_, index) => syntheticFile(`retry-${index}.txt`))), /Fixture upload response interrupted/);
      const [job] = f.jobs();
      assert.equal(f.jobs().length, 1);
      const payload = JSON.parse(String(job.data)) as { conversationId: string; ids: string[] };
      assert.equal(payload.conversationId, chat);
      assert.equal(payload.ids.length, interruptedAt);
      assert.ok(!payload.ids.includes(savedFile.id));

      // A storage operation can remove a prefix of the target list before it errors.
      // Replaying the unchanged intent must still remove the remainder.
      f.unavailable.clear();
      f.unavailable.add(prefix(owner, chat) + payload.ids.at(-1)!);
      await drainChatAttachmentCleanups(owner);
      assert.equal(f.jobs().length, 1);
      assert.deepEqual(JSON.parse(String(f.jobs()[0].data)), payload);
      f.unavailable.clear();
      await drainChatAttachmentCleanups(owner);
      assert.deepEqual(f.jobs(), []);
      assert.deepEqual([...f.objects.keys()], [savedKey]);
      assert.ok(await chats.attachment(owner, savedFile.id));
    }
  }
});

test('deleting a conversation stages whole-prefix cleanup and leaves neighboring owners and chats alone', async t => {
  const f = fixture(t);
  const chats = conversationStore(f.database);
  const chat = 'fixture-deletion';
  const otherChat = `${chat}-neighbor`;
  await chats.create(owner, chat);
  const [erased] = await saveChatAttachments(owner, chat, [syntheticFile()]);
  const [neighbor] = await saveChatAttachments(owner, otherChat, [syntheticFile()]);
  const [independent] = await saveChatAttachments(otherOwner, chat, [syntheticFile()]);
  f.unavailable.add(prefix(owner, chat));
  assert.equal(await chats.remove(owner, chat), true);
  assert.equal(await chats.get(owner, chat), null);
  assert.equal(f.jobs().length, 1);
  assert.deepEqual(JSON.parse(String(f.jobs()[0].data)), { conversationId: chat });
  assert.ok(f.objects.has(prefix(owner, chat) + erased.id));
  await drainChatAttachmentCleanups(owner);
  assert.equal(f.jobs().length, 1);
  f.unavailable.clear();
  await drainChatAttachmentCleanups(owner);
  assert.deepEqual(f.jobs(), []);
  assert.deepEqual([...f.objects.keys()].sort(), [prefix(owner, otherChat) + neighbor.id, prefix(otherOwner, chat) + independent.id].sort());
});
