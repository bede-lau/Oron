import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';
import type { CompositionAdapters } from '../lib/oron/composition-contracts';
import type { CompositionIntent } from '../lib/oron/integration-admission';

const environment: Data = {};
(globalThis as unknown as Data).__oronCompositionPartialEnv = environment;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronCompositionPartialEnv', shortCircuit: true };
  if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
  return next(specifier, context);
} });
const store = await import('../lib/oron/composition-store');
const runner = await import('../lib/oron/composition-runner');
const {defaultCompositionAdapters}=await import('../lib/oron/composition');
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<unknown>; all: () => Promise<{ results: unknown[] }>; run: () => Promise<{ meta: { changes: number } }> };
function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...bound) => prepare(sql, bound), first: async () => sqlite.prepare(sql).get(...values) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  environment.DB = { prepare, batch: async (steps: Statement[]) => { sqlite.exec('BEGIN'); try { const out=[]; for (const step of steps) out.push(await step.run()); sqlite.exec('COMMIT'); return out; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('conversation', 'owner', 'conversation', '{}', 1, 1);
}

const intent = (scope: string): CompositionIntent => ({ request: 'partial private fixture', lanes: ['private_reads', 'browser_form', 'action_task'], scopes: { private_reads: 'private fixture', browser_form: scope, action_task: 'create a task titled independent follow-up' }, privateScopes: { calendar: 'calendar fixture', gmail: 'gmail fixture', drive: 'drive fixture' } });

test('a grouped action batch never reports success when its requested members lack selected evidence',async t=>{
 fixture(t);
 const input:CompositionIntent={request:'Email the Gmail summary to owner@example.test and create a calendar event using Gmail',lanes:['private_reads','action_batch_a'],privateScopes:{gmail:'Read Gmail'},actionScopes:{action_email:'Email the Gmail summary to owner@example.test',action_calendar:'Create a calendar event using Gmail'},scopes:{private_reads:'Read Gmail',action_batch_a:'Email the Gmail summary to owner@example.test and create a calendar event using Gmail'}};
 const reserved=await store.reserveComposition('owner',{conversationId:'conversation',intent:input,head:null}),claim=await store.claimComposition('owner',reserved.parent.id);assert.ok(claim);
 const adapters:CompositionAdapters={...defaultCompositionAdapters('owner'),gmail:async()=>{throw Error('owned Gmail fixture unavailable');}};
 await runner.runComposition('owner',claim.id,adapters,claim.lease.fence);await runner.runComposition('owner',claim.id,adapters,claim.lease.fence);
 const batch=(await store.compositionChildren('owner',claim.id)).find(child=>child.lane==='action_batch_a');
 assert.equal(batch?.status,'failed');assert.deepEqual(batch?.receiptRefs,[]);
 assert.deepEqual(Object.keys(batch?.actionFailures||{}).sort(),['action_calendar','action_email']);
 assert.notEqual((await store.compositionParent('owner',claim.id))?.status,'succeeded');
});

for (const failed of ['calendar', 'gmail'] as const) test(`partial private reads continue after ${failed} fails; Drive form and literal action proceed`, async t => {
  fixture(t);
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent: intent('fill the fixture form using Drive'), head: null });
  const claimed = await store.claimComposition('owner', reserved.parent.id); assert.ok(claimed);
  const calls: string[] = [];
  const adapters: CompositionAdapters = {
    calendar: async () => { calls.push('calendar'); if (failed === 'calendar') throw Error('fixture'); return { documents: [{ id: 'calendar-doc', sourceId: null, content: 'calendar', provider: 'calendar' }] }; },
    gmail: async () => { calls.push('gmail'); if (failed === 'gmail') throw Error('fixture'); return { documents: [{ id: 'gmail-doc', sourceId: null, content: 'gmail', provider: 'gmail' }] }; },
    drive: async () => { calls.push('drive'); return { documents: [{ id: 'drive-doc', sourceId: null, content: 'drive', provider: 'drive' }] }; },
    action_task: async () => { calls.push('task'); return { receipt: { id: 'literal-task', provider: 'action', status: 'verified' } }; },
    browserForm: { prepare: async () => { calls.push('browser'); return { receipt: { id: 'drive-form', provider: 'browser', status: 'verified' } }; } },
  };
  await runner.runComposition('owner', reserved.parent.id, adapters, claimed!.lease.fence);
  await runner.runComposition('owner', reserved.parent.id, adapters, claimed!.lease.fence);
  const children = await store.compositionChildren('owner', reserved.parent.id), privateChild = children.find(child => child.lane === 'private_reads')!;
  assert.equal(privateChild.status, 'partial');
  assert.equal(privateChild.substeps?.find(step => step.lane === failed)?.status, 'failed');
  assert.equal(privateChild.substeps?.find(step => step.lane === 'drive')?.status, 'succeeded');
  assert.deepEqual(calls.filter(call => ['calendar', 'gmail', 'drive'].includes(call)).sort(), ['calendar', 'drive', 'gmail'], 'every independent provider was checkpointed');
  assert.ok(calls.includes('task'), 'literal action is independent of unrelated private failures');
  assert.ok(calls.includes('browser'), 'Drive-only form can use its verified provider');
});

test('a form selecting the failed provider is fenced, while an unknown action is not resent and late source evidence cannot join', async t => {
  fixture(t);
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent: intent('fill the fixture form using Gmail'), head: null });
  const claimed = await store.claimComposition('owner', reserved.parent.id); assert.ok(claimed);
  let browser = 0, drafted = 0;
  const adapters: CompositionAdapters = {
    calendar: async () => ({}), gmail: async () => { throw Error('fixture'); }, drive: async () => ({}),
    action_task: async child => { if (!child.receiptRefs.length) { drafted++; return { receipt: { id: 'unknown-task', provider: 'action', status: 'pending_review' }, status: 'awaiting_approval' }; } throw Error('unknown receipt'); },
    browserForm: { prepare: async () => { browser++; return { receipt: { id: 'must-not-exist', provider: 'browser', status: 'verified' } }; } },
  };
  await runner.runComposition('owner', reserved.parent.id, adapters, claimed!.lease.fence);
  await runner.runComposition('owner', reserved.parent.id, adapters, claimed!.lease.fence);
  let children = await store.compositionChildren('owner', reserved.parent.id);
  assert.equal(children.find(child => child.lane === 'browser_form')?.status, 'stale');
  assert.equal(browser, 0, 'the failed selected provider never reaches the form adapter');
  const parent = await store.compositionParent('owner', reserved.parent.id); assert.ok(parent);
  const resumed = await store.claimComposition('owner', reserved.parent.id); assert.ok(resumed);
  await runner.runComposition('owner', reserved.parent.id, adapters, resumed!.lease.fence);
  children = await store.compositionChildren('owner', reserved.parent.id);
  assert.equal(children.find(child => child.lane === 'action_task')?.status, 'paused_unknown');
  assert.equal(drafted, 1, 'unknown receipt polling never creates a second action');
});
