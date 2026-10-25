import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronLongReplyTestEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { url: 'oron-long-reply-test:env', shortCircuit: true };
    }
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'oron-long-reply-test:env') {
      return {
        format: 'module',
        source: 'export const env=globalThis.__oronLongReplyTestEnv;',
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: <T>() => Promise<T | null>;
  all: <T>() => Promise<{ results: T[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
};

const { sendReply } = await import('../lib/oron/telegram.ts');
const { saveSettings, seal } = await import('../lib/oron/store.ts');
const { MAX_RENDERED_REPLY_UNITS, renderTelegramReply, splitTelegram } = await import('../lib/oron/format.ts');

const owner = 'long-reply-owner';
const chatId = '7001';
const botToken = '12345:fixture_bot_token';

function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async <T>() => (sqlite.prepare(sql).get(...values) ?? null) as T | null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  runtimeEnv.DB = { prepare } as unknown as D1Database;
  runtimeEnv.TOKEN_ENCRYPTION_KEY = btoa('k'.repeat(32));
  const sent: Array<{ text: string; entities: unknown[] }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.hostname, 'api.telegram.org', 'transport must not call a real service');
    assert.equal(url.pathname, `/bot${botToken}/sendMessage`);
    const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    assert.equal(payload.chat_id, chatId);
    sent.push({ text: String(payload.text), entities: payload.entities as unknown[] });
    return Response.json({ ok: true, result: { message_id: sent.length } });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
    sqlite.close();
    delete runtimeEnv.DB;
    delete runtimeEnv.TOKEN_ENCRYPTION_KEY;
  });
  return { sent, sqlite };
}

async function connectBot(sqlite: DatabaseSync) {
  await saveSettings(owner, {
    telegramToken: await seal(botToken, owner),
    telegramChatId: chatId,
  });
  assert.ok(sqlite.prepare("SELECT value FROM keys WHERE key='settings:long-reply-owner'").get());
}

const reply = {
  summary: `${'🧭 Summary details stay complete. '.repeat(70)}\nA second explicit line.\n\nA closing paragraph.`,
  sections: [{
    title: `OK, Computer in-person plan ${'specific heading detail '.repeat(23)}`,
    items: [
      `First item ${'review every detail carefully. '.repeat(26)}FIRST-ITEM-SENTINEL\nContinuation ${'keep this context with the item. '.repeat(20)}CONTINUATION-SENTINEL`,
      `Second item ${'next step detail. '.repeat(32)}SECOND-ITEM-SENTINEL`,
    ],
  }],
  sources: [{
    title: `OK, Computer source ${'supporting source detail '.repeat(15)}SOURCE-SENTINEL`,
    url: 'https://example.com/source?mode=full',
  }],
  followUp: `A useful follow-up? ${'Keep the full next question in the final chunk. '.repeat(16)}FOLLOW-UP-SENTINEL`,
};

test('sendReply drains a long structured answer as sequential lossless Telegram parts', async t => {
  const { sent, sqlite } = fixture(t);
  await connectBot(sqlite);

  const full = renderTelegramReply(reply, { includeSources: true });
  const expectedParts = splitTelegram(full);
  assert.ok(full.text.length > 3_900);
  assert.ok(full.text.length < MAX_RENDERED_REPLY_UNITS);
  assert.ok(expectedParts.length > 1);

  await sendReply(owner, reply, { includeSources: true });

  assert.deepEqual(sent, expectedParts.map(part => ({ text: part.text, entities: part.entities })));
  assert.equal(sent.map(part => part.text).join(''), full.text);
  assert.ok(full.text.includes('\n  Continuation keep this context with the item.'));
  assert.ok(full.text.includes('FIRST-ITEM-SENTINEL'));
  assert.ok(full.text.includes('CONTINUATION-SENTINEL'));
  assert.ok(full.text.includes('SOURCE-SENTINEL'));
  assert.ok(full.text.endsWith('FOLLOW-UP-SENTINEL'));
  assert.match(full.text, /OK, Computer in-person plan/u);
  assert.match(full.text, /OK, Computer source/u);

  for (const [index, part] of sent.entries()) {
    assert.ok(part.text.length <= 3_900);
    assert.deepEqual(part.entities, expectedParts[index].entities);
    for (const rawEntity of part.entities) {
      const entity = rawEntity as { offset: number; length: number; type: string; url?: string };
      assert.ok(entity.offset >= 0 && entity.length > 0);
      assert.ok(entity.offset + entity.length <= part.text.length);
      if (entity.type === 'text_link') assert.equal(entity.url, reply.sources[0].url);
    }
  }
  assert.ok(sent.some(part => part.entities.some(raw => (raw as { type: string }).type === 'bold')));
  assert.ok(sent.some(part => part.entities.some(raw => (raw as { type: string }).type === 'text_link')));
});

test('sendReply rejects an over-aggregate answer before making any Telegram request', async t => {
  const { sent, sqlite } = fixture(t);
  await connectBot(sqlite);
  const oversized = {
    summary: 'Summary.',
    sections: Array.from({ length: 9 }, (_, index) => ({
      title: `Section ${index}`,
      items: Array.from({ length: 9 }, () => 'x'.repeat(8_000)),
    })),
    sources: [],
    followUp: null,
  };

  await assert.rejects(sendReply(owner, oversized), /64000-unit display limit/u);
  assert.deepEqual(sent, []);
});
