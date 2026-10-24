import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';

const environment: Data = {};
(globalThis as unknown as Data).__oronCompositionEnv = environment;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronCompositionEnv', shortCircuit: true };
  if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
} });

const admission = await import('../lib/oron/integration-admission');
const store = await import('../lib/oron/composition-store');
const runner = await import('../lib/oron/composition-runner');
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<unknown>; all: () => Promise<{ results: unknown[] }>; run: () => Promise<{ meta: { changes: number } }> };

function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...bound) => prepare(sql, bound), first: async () => sqlite.prepare(sql).get(...values) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  environment.DB = { prepare, batch: async (statements: Statement[]) => { sqlite.exec('BEGIN'); try { const output = []; for (const statement of statements) output.push(await statement.run()); sqlite.exec('COMMIT'); return output; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('conversation','owner','conversation','{}',1,1);
  return { sqlite };
}

test('positive composition admission requires two typed owner lanes and keeps a public query isolated', () => {
  const admitted = admission.admitComposedIntent('Check my calendar tomorrow and Gmail for the Atlas note. Search the web for Atlas launch dates.');
  assert.deepEqual(admitted?.lanes, ['calendar', 'gmail', 'public_research']);
  assert.equal(admitted?.publicQuery, 'Atlas launch dates');
  assert.equal(admitted?.scopes.calendar, 'Check my calendar tomorrow');
  assert.equal(admitted?.scopes.gmail, 'Gmail for the Atlas note');
  for (const message of ['Check my calendar tomorrow.', 'Do not check Gmail and calendar.', 'She asked to check Gmail and calendar.', '"check Gmail and calendar"']) assert.equal(admission.admitComposedIntent(message), null, message);
});

test('quoted artifact names are retained as lane data and ordinary action chains remain on workflow replay', () => {
  const read = admission.admitComposedIntent('Read my Google Drive file "Q3 Plan" and Notion page "Roadmap".');
  assert.deepEqual(read?.lanes, ['drive', 'notion']);
  assert.match(read?.scopes.drive || '', /"Q3 Plan"/);
  assert.match(read?.scopes.notion || '', /"Roadmap"/);
  assert.equal(admission.admitComposedIntent('"Read my Google Drive file Q3 Plan and Notion page Roadmap"'), null, 'quoted instructions never admit');
  const actions = admission.admitComposedIntent('Email the update to a@example.test and create a Google Tasks reminder to follow up.');
  assert.equal(actions, null, 'ordinary multi-action turns retain the mature workflow receipt/replay path');
});

test('C-21 full request is grouped into bounded typed children without dropping a requested lane', () => {
  const request = 'Read Gmail, Google Drive file "Launch Plan", Notion page "Project Log", GitHub issue, my calendar tomorrow and vault. Search the web for Orion launch dates. Email the brief to owner@example.test and create a calendar event, Google Task and save it to Notion. Fill this application form, reply in WhatsApp and Telegram Business, and export the vault to GitHub.';
  const admitted = admission.admitComposedIntent(request);
  assert.ok(admitted, 'the positive owner request is admitted');
  assert.deepEqual(admitted!.lanes, ['action_batch_a', 'action_batch_b', 'browser_form', 'inbox_telegram_business', 'inbox_whatsapp', 'private_reads', 'public_research', 'vault_export']);
  assert.match(admitted!.scopes.private_reads || '', /Launch Plan/);
  assert.equal(admitted!.scopes.public_research, 'Orion launch dates');
  assert.match(admitted!.scopes.vault_export || '', /export/i);
});

test('C-21 grouped action child keeps distinct draft receipts and reserves its actual write count', async t => {
  fixture(t);
  const intent = { request: 'full fixture request', lanes: ['action_batch_a', 'action_batch_b'] as Array<'action_batch_a' | 'action_batch_b'>, scopes: { action_batch_a: 'email and calendar', action_batch_b: 'task and notion' } };
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  assert.equal(reserved.parent.budget.reservedWrites, 4);
  const claim = await store.claimComposition('owner', reserved.parent.id); assert.ok(claim);
  const receipts: string[] = [];
  const run = await runner.runComposition('owner', reserved.parent.id, {
    action_batch_a: async () => ({ receipts: [{ id: 'email-review', provider: 'action', status: 'pending_review' as const }, { id: 'calendar-review', provider: 'action', status: 'pending_review' as const }], status: 'awaiting_approval' as const }),
    action_batch_b: async () => ({ receipts: [{ id: 'task-review', provider: 'action', status: 'pending_review' as const }, { id: 'notion-review', provider: 'action', status: 'pending_review' as const }], status: 'awaiting_approval' as const }),
  }, claim!.lease.fence);
  const children = await store.compositionChildren('owner', reserved.parent.id);
  for (const child of children) receipts.push(...child.receiptRefs);
  assert.deepEqual(receipts.sort(), ['calendar-review', 'email-review', 'notion-review', 'task-review']);
  assert.equal((await store.compositionParent('owner', reserved.parent.id))?.budget.writes, 4);
  assert.equal(run?.status, 'awaiting_approval');
});

test('a composition can rebind only to its own persisted acknowledgement, while a later user turn still fences advance', async t => {
  const { sqlite } = fixture(t);
  const intent = admission.admitComposedIntent('Check Gmail and my calendar tomorrow.')!;
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('assistant-ack', 'owner', 'message', JSON.stringify({ conversationId: 'conversation', role: 'assistant' }), 2, 2);
  assert.ok(await store.rebindCompositionHead('owner', reserved.parent.id, null, 'assistant-ack'));
  assert.ok(await store.claimComposition('owner', reserved.parent.id), 'the review endpoint can claim after Oron’s own acknowledgement');
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('later-user', 'owner', 'message', JSON.stringify({ conversationId: 'conversation', role: 'user' }), 3, 3);
  assert.equal(await store.claimComposition('owner', reserved.parent.id), null, 'a later user turn is not silently adopted');
});

test('parent reservation is durable, bounded, and only dispatches exact scoped child adapters', async t => {
  fixture(t);
  const intent = admission.admitComposedIntent('Check my calendar tomorrow and Gmail for Atlas. Search the web for Atlas launch dates.')!;
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  assert.equal(reserved.parent.budget.reservedChildren, 3); assert.equal(reserved.parent.budget.reservedInvocations, 3);
  const claim = await store.claimComposition('owner', reserved.parent.id); assert.ok(claim);
  const calls: Array<{ lane: string; scope: string }> = [];
  const advanced = await runner.runComposition('owner', reserved.parent.id, {
    calendar: async child => { calls.push({ lane: child.lane, scope: child.scope }); return { evidence: [{ id: 'cal-1', title: 'Standup', fieldPaths: ['calendar.event.id'] }] }; },
    gmail: async child => { calls.push({ lane: child.lane, scope: child.scope }); return { evidence: [{ id: 'mail-1', title: 'Atlas', fieldPaths: ['gmail.message.id'] }] }; },
    public_research: async child => { calls.push({ lane: child.lane, scope: child.scope }); assert.equal(child.scope, 'Atlas launch dates'); return { evidence: [{ id: 'web-1', title: 'Atlas dates', url: 'https://example.test/atlas', fieldPaths: ['public.url'] }] }; },
  }, claim!.lease.fence);
  assert.equal(calls.length, 2, 'composition concurrency is two');
  assert.ok(calls.every(call => call.scope !== intent.request || call.lane !== 'public_research'), 'public child never receives private parent text');
  await runner.runComposition('owner', reserved.parent.id, {
    calendar: async child => { calls.push({ lane: child.lane, scope: child.scope }); return { evidence: [{ id: 'cal-1', title: 'Standup' }] }; },
    gmail: async child => { calls.push({ lane: child.lane, scope: child.scope }); return { evidence: [{ id: 'mail-1', title: 'Atlas' }] }; },
    public_research: async child => { calls.push({ lane: child.lane, scope: child.scope }); return { evidence: [{ id: 'web-1', title: 'Atlas dates', url: 'https://example.test/atlas' }] }; },
  }, claim!.lease.fence);
  assert.equal((await store.compositionParent('owner', reserved.parent.id))?.status, 'succeeded', JSON.stringify(await store.compositionChildren('owner', reserved.parent.id)));
  assert.equal((await store.compositionParent('owner', reserved.parent.id))?.budget.invocations, 3, 'every actual child claim atomically consumes parent budget');
  assert.equal(calls.length, 3); assert.ok(advanced);
});

test('cancel and privacy changes fence queued or stale children before a provider call', async t => {
  const { sqlite } = fixture(t);
  const intent = admission.admitComposedIntent('Check Gmail and my calendar tomorrow.')!;
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  const claim = await store.claimComposition('owner', reserved.parent.id); assert.ok(claim);
  await store.cancelComposition('owner', reserved.parent.id);
  let calls = 0;
  await runner.runComposition('owner', reserved.parent.id, { gmail: async () => { calls++; return {}; }, calendar: async () => { calls++; return {}; } }, claim!.lease.fence);
  assert.equal(calls, 0);
  const second = await store.reserveComposition('owner', { conversationId: 'conversation', intent: { ...intent, request: intent.request + ' now' }, head: null });
  const secondClaim = await store.claimComposition('owner', second.parent.id); assert.ok(secondClaim);
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('privacy','owner','privacy-revision',JSON.stringify({ revision: 1 }),Date.now(),Date.now());
  await runner.runComposition('owner', second.parent.id, { gmail: async () => { calls++; return {}; }, calendar: async () => { calls++; return {}; } }, secondClaim!.lease.fence);
  assert.equal(calls, 0, 'privacy revision change prevents a child claim');
});
