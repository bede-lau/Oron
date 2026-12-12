import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import { conversationStore } from '../lib/oron/conversations.ts';

const initialSchema = readFileSync(new URL('../drizzle/0000_nice_vertigo.sql', import.meta.url), 'utf8');
const messageIndex = readFileSync(new URL('../drizzle/0002_dark_franklin_richards.sql', import.meta.url), 'utf8');
const attachmentIndex = readFileSync(new URL('../drizzle/0005_workspace_message_attachment_index.sql', import.meta.url), 'utf8');
const messages = [
  { id: 'm-1', time: 1 }, { id: 'm-2', time: 2 }, { id: 'm-3', time: 2 }, { id: 'm-4', time: 3 },
  { id: 'm-5', time: 4 }, { id: 'm-6', time: 4 }, { id: 'm-7', time: 5 }, { id: 'm-8', time: 6 },
];
const upload = { id: 'fixture-upload', name: 'fixture.png', mimeType: 'image/png' };

test('paged workspace history annotates from the earliest attachment without changing stored flags', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(initialSchema);
  db.exec(messageIndex);
  db.exec(attachmentIndex);
  function prepare(sql: string, params: SQLInputValue[] = []) {
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      first: async () => db.prepare(sql).get(...params) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...params) }),
    };
  }
  const chat = conversationStore({ prepare } as unknown as D1Database);
  const insert = db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  for (const [caseNo, uploadPositions] of [[], [0], [2], [3, 7], [5], [7]].entries()) {
    const owner = `owner-${caseNo}`;
    const id = `chat-${caseNo}`;
    insert.run(id, owner, 'conversation', JSON.stringify({ title: 'Fixture chat', messageCount: messages.length }), 1, 1);
    // An attachment in a different owner's table partition cannot change this history.
    insert.run(`foreign-${caseNo}`, 'other-fixture', 'message', JSON.stringify({ conversationId: id, attachments: [upload] }), 1, 1);
    const projected = messages.map((row, i) => ({
      ...row,
      id: `${id}-${row.id}`,
      hasAttachment: uploadPositions.includes(i),
      unscopedContext: i === 4 ? false : i === 6 ? true : undefined,
    }));
    for (const row of projected) {
      insert.run(row.id, owner, 'message', JSON.stringify({ conversationId: id, role: 'user', content: row.id,
        unscopedContext: row.unscopedContext, attachments: row.hasAttachment ? [upload] : [] }), row.time, row.time);
    }
    // The reference considers every visible row independently, including absolute timestamp ties.
    const expected = projected.map(row => [row.id, row.unscopedContext ??
      (projected.some(earlier => earlier.hasAttachment && earlier.time <= row.time) ? true : undefined)]);
    for (const pageSize of [1, 2, 3, 8]) {
      let before: string | null = null;
      const seen: Array<[string, boolean | undefined]> = [];
      do {
        const page = await chat.messages(owner, id, before, pageSize);
        assert.ok(page);
        seen.unshift(...page.messages.map((row): [string, boolean | undefined] => [row.id, row.unscopedContext]));
        before = page.olderCursor;
      } while (before);
      assert.deepEqual(seen, expected, `${owner} with page size ${pageSize}`);
    }
    const stored = db.prepare('SELECT data FROM records WHERE id=?').get(projected[5].id);
    assert.equal(JSON.parse(String(stored?.data)).unscopedContext, undefined, 'read projection preserves stored metadata');
  }
});
