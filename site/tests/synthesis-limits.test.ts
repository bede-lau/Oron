import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { AssistantReply } from '../lib/oron/format.ts';

type Row = Record<string, unknown>;
type Statement = {
  run(): Promise<unknown>;
  bind(...values: SQLInputValue[]): Statement;
  first(): Promise<unknown>;
  all(): Promise<{ results: unknown[] }>;
};
type Schema = { maxLength?: number; maxItems?: number; properties?: Record<string, Schema>; items?: Schema };
type ModelRequest = { tools?: { name: string }[]; text?: { format?: { name: string; schema: Schema } } };

async function synthesizeNote(t: TestContext, answer: AssistantReply) {
  const { env } = await import('cloudflare:workers');
  const config = env as unknown as Row;
  const originalConfig = { ...config };
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(
    'CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);' +
    'CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);',
  );
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  config.DB = {
    prepare,
    async batch(statements: Statement[]) {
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
    },
  };
  config.OPENAI_API_KEY = 'fixture-key';
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(config)) if (!(key in originalConfig)) delete config[key];
    Object.assign(config, originalConfig);
    sqlite.close();
  });

  const request = 'Write a short welcome note for a new study group';
  const conversation = { title: 'New chat', preview: '', messageCount: 0 };
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)')
    .run('current', 'owner', 'conversation', JSON.stringify(conversation));
  const syntheses: Schema[] = [];
  const dispatch = (name: string, args: Row) => Response.json({
    output: [{ type: 'function_call', name, call_id: 'fixture-call', arguments: JSON.stringify(args) }],
  });
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.href, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(String(init?.body)) as ModelRequest;
    const toolNames = body.tools?.map(tool => tool.name) ?? [];
    if (toolNames.includes('answer_with_context')) {
      return dispatch('answer_with_context', { request, needsCalculation: false });
    }
    if (toolNames.includes('classify_action_turn')) {
      return dispatch('classify_action_turn', { intent: 'none', kind: null });
    }
    assert.equal(body.text?.format?.name, 'oron_reply', 'Only the actual standard synthesis response is mocked');
    syntheses.push(body.text.format.schema);
    return Response.json({
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
      usage: { input_tokens: 15, output_tokens: 10 },
    });
  };

  const { ask } = await import('../lib/oron/agent.ts');
  const format = await import('../lib/oron/format.ts');
  const result = await ask('owner', request, false, undefined, 'current', { allowAutoWeb: false });
  assert.equal(syntheses.length, 1, 'Exactly one ordinary synthesis reaches the model fixture');
  return { reply: result.reply, format, schema: syntheses[0] };
}

test('ordinary note synthesis advertises the same limits as the reply formatter', async t => {
  const answer = { summary: 'Welcome to the study group', sections: [], sources: [], followUp: null };
  const { reply, format, schema } = await synthesizeNote(t, answer);
  assert.equal(format.renderAssistantReply(reply).text, answer.summary);
  const fields = schema.properties!;
  const actual = {
    summary: fields.summary.maxLength,
    sections: fields.sections.maxItems,
    sectionTitle: fields.sections.items!.properties!.title.maxLength,
    itemsPerSection: fields.sections.items!.properties!.items.maxItems,
    item: fields.sections.items!.properties!.items.items!.maxLength,
    sources: fields.sources.maxItems,
    sourceTitle: fields.sources.items!.properties!.title.maxLength,
    followUp: fields.followUp.maxLength,
    url: fields.sources.items!.properties!.url.maxLength,
  };
  assert.ok(Object.values(actual).every(limit => Number.isSafeInteger(limit) && limit! > 0),
    'Every normal synthesis size bound must be declared');
  assert.deepEqual(actual, format.ASSISTANT_REPLY_LIMITS);
});

test('ordinary note synthesis preserves earlier punctuation and omits the final sentence period', async t => {
  const answer = {
    summary: 'The study group is ready.',
    sections: [{ title: 'First session', items: ['Introduce yourselves.', 'Choose one reading.'] }],
    sources: [],
    followUp: 'Bring your notes.',
  };
  const { reply, format } = await synthesizeNote(t, answer);
  assert.equal(reply.summary, answer.summary);
  assert.deepEqual(reply.sections, answer.sections);
  assert.equal(reply.followUp, 'Bring your notes');
  assert.match(format.renderAssistantReply(reply).text, /Bring your notes$/);
});
