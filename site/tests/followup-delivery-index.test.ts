import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import test from 'node:test';
import {tickHeaders} from './fixtures/scheduler-service/index.mjs';

const secret = 'synthetic-scheduler-'.repeat(3);
const runtime: Record<string, unknown> = {
  SITE_OWNER_PRIVATE: 'true',
  SCHEDULER_SECRET: secret,
  SERVICE_TICKS_ENABLED: 'true',
  TELEGRAM_BOT_TOKEN: 'synthetic-telegram',
};
(globalThis as Record<string, unknown>).__oronFollowupDeliveryIndexEnv = runtime;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return {
        url: 'data:text/javascript,export const env=globalThis.__oronFollowupDeliveryIndexEnv;export const waitUntil=(promise)=>{void promise;};',
        shortCircuit: true,
      };
    }
    if (specifier === '@/app/chatgpt-auth') {
      return {url: 'data:text/javascript,export const getChatGPTUser=async()=>null;', shortCircuit: true};
    }
    return nextResolve(specifier, context);
  },
});
const {POST} = await import('../app/api/[...path]/route.ts');

test('signed scheduler uses the migrated reminder due range without losing eligibility, order or the delivery cap', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const drizzle = new URL('../drizzle/', import.meta.url);
  const migration = '0009_followup_delivery_due_index.sql';
  for (const file of readdirSync(drizzle).filter(file => file.endsWith('.sql') && file < migration).sort()) {
    sqlite.exec(readFileSync(new URL(file, drizzle), 'utf8'));
  }

  const now = Date.parse('2026-03-04T12:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const row = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const add = (id: string, data: object | string = {}, owner = 'owner', kind = 'followup') => row.run(
    id, owner, kind, typeof data === 'string' ? data : JSON.stringify({title: id, kind: 'followup', status: 'active', ...data}), now - 60_000, now - 60_000,
  );
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?), (?,?,?)').run('owner', 'owner', now, 'settings:owner',
    JSON.stringify({telegramChatId: '1', telegramUserId: '2', timeZone: 'UTC'}), now);
  sqlite.exec('BEGIN');
  for (let i = 0; i < 800; i++) add(`history-${i}`, {status: 'completed', dueAt: now - i - 100});
  for (let i = 0; i < 200; i++) add(`future-${i}`, {dueAt: now + i + 1});
  add('legacy-malformed', '{ invalid JSON');
  add('zero-sent-marker', {dueAt: now - 1000, reminderSentAt: 0});
  add('uncertain', {dueAt: now - 900, deliveryState: 'uncertain'});
  add('string-clock', {dueAt: String(now - 800)});
  add('null-clock', {dueAt: null});
  add('boolean-clock', {dueAt: true});
  add('different-owner', {dueAt: now - 700}, 'second-owner');
  add('snoozed-later', {status: 'snoozed', dueAt: now - 600, snoozedUntil: now + 1});
  add('done-before-candidate', {dueAt: now - 500});
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run('followup-delivery:done-before-candidate',
    JSON.stringify({status: 'sent', startedAt: now - 500, sentAt: now - 499}), now - 499);
  const commitment = {reviewMessageId: 'review', conversationId: 'chat', reminderPair: {chatId: '1', userId: '2'}};
  add('pending-confirmation', {dueAt: now - 400, commitment: {...commitment, confirmationMessageId: 'missing'}});
  add('old-pair', {dueAt: now - 300, commitment: {
    ...commitment, reviewMessageId: null, reminderPair: {chatId: '1', userId: 'wrong-user'},
  }});
  add('fraction-first', {dueAt: now - 50.5});
  add('snoozed-next', {status: 'snoozed', dueAt: now + 1_000, snoozedUntil: now - 45});
  add('z-tie', {dueAt: now - 35});
  add('a-tie', {dueAt: now - 35});
  add('confirmed', {dueAt: now - 25, commitment: {...commitment, confirmationMessageId: 'recorded-confirmation'}});
  add('recorded-confirmation', {role: 'assistant', conversationId: 'chat', commitmentId: 'confirmed'}, 'owner', 'message');
  const queue = Array.from({length: 21}, (_, i) => `queue-${i}`);
  queue.forEach((id, i) => add(id, {dueAt: now - 20 + i}));
  sqlite.exec('COMMIT');
  // Apply the new index to an existing database that already contains malformed legacy JSON.
  sqlite.exec(readFileSync(new URL(migration, drizzle), 'utf8'));

  const selections: {ids: string[]; plan: string[]}[] = [];
  function prepare(sql: string, values: SQLInputValue[] = []) {
    return {
      bind: (...args: SQLInputValue[]) => prepare(sql, args),
      first: async () => sqlite.prepare(sql).get(...values) ?? null,
      all: async () => {
        const results = sqlite.prepare(sql).all(...values);
        if (sql.startsWith('SELECT id FROM records pending') && sql.includes('LIMIT 20')) {
          const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + sql).all(...values).map(row => String(row.detail));
          selections.push({ids: results.map(row => String(row.id)), plan});
        }
        return {results};
      },
      run: async () => ({success: true, meta: {changes: Number(sqlite.prepare(sql).run(...values).changes)}}),
    };
  }
  runtime.DB = {prepare, batch: async (statements: ReturnType<typeof prepare>[]) => {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }};
  const attempts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(String(input));
    assert.equal(target.hostname, 'api.telegram.org');
    if (!target.pathname.endsWith('/sendMessage')) return Response.json({ok: true, result: []});
    attempts.push(JSON.parse(String(init?.body)).text.split(': ')[1]);
    return Response.json({ok: true, result: {message_id: attempts.length}});
  });

  async function tick(headers = tickHeaders(secret)) {
    return POST(new Request('http://localhost/api/scheduler/tick', {method: 'POST', headers}));
  }
  const eligible = ['fraction-first', 'snoozed-next', 'a-tie', 'z-tie', 'confirmed', ...queue];
  const signedHeaders = tickHeaders(secret);
  const first = await tick(signedHeaders);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), {ok: true, duplicate: false});
  assert.deepEqual(selections[0].ids, ['boolean-clock', 'done-before-candidate', ...eligible.slice(0, 18)]);
  assert.deepEqual(attempts, eligible.slice(0, 18));
  assert.ok(selections[0].plan.some(line => /records_followup_delivery_due .*owner=\? AND <expr>>\? AND <expr><\?/.test(line)), selections[0].plan.join('\n'));
  assert.ok(!selections[0].plan.some(line => line.includes('TEMP B-TREE FOR ORDER BY')));
  const replay = await tick(signedHeaders);
  assert.equal(replay.status, 401);
  assert.equal(selections.length, 1);

  const second = await tick();
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), {ok: true, duplicate: false});
  assert.deepEqual(selections[1].ids, ['boolean-clock', ...eligible.slice(18)]);
  assert.deepEqual(attempts, eligible);
  assert.equal(sqlite.prepare("SELECT json_extract(data,'$.status') AS status FROM records WHERE id='done-before-candidate'").get()?.status, 'completed');
});
