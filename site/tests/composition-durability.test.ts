import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';
import type { CompositionIntent } from '../lib/oron/integration-admission';
import type { CompositionAdapters } from '../lib/oron/composition-contracts';

const environment: Data = {};
(globalThis as unknown as Data).__oronCompositionDurabilityEnv = environment;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronCompositionDurabilityEnv', shortCircuit: true };
  if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
} });
const store = await import('../lib/oron/composition-store');
const runner = await import('../lib/oron/composition-runner');
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<unknown>; all: () => Promise<{ results: unknown[] }>; run: () => Promise<{ meta: { changes: number } }> };
function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...bound) => prepare(sql, bound), first: async () => sqlite.prepare(sql).get(...values) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  environment.DB = { prepare, batch: async (statements: Statement[]) => { sqlite.exec('BEGIN'); try { const output = []; for (const statement of statements) output.push(await statement.run()); sqlite.exec('COMMIT'); return output; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } };
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('conversation', 'owner', 'conversation', '{}', 1, 1);
  return { sqlite };
}
const formIntent: CompositionIntent = { request: 'check calendar and fill form', lanes: ['calendar', 'browser_form'], scopes: { calendar: 'check calendar', browser_form: 'fill form' } };

test('cancellation wins even when an invocation updates the parent between its read and atomic batch',async t=>{
 fixture(t);const reserved=await store.reserveComposition('owner',{conversationId:'conversation',intent:formIntent,head:null});
 const claim=await store.claimComposition('owner',reserved.parent.id);assert.ok(claim);
 const original=environment.DB.batch;let raced=false;
 environment.DB.batch=async(statements:Statement[])=>{if(!raced){raced=true;assert.equal(await store.reserveCompositionInvocation('owner',claim.id,claim.lease.fence),true);}return original(statements);};
 await store.cancelComposition('owner',claim.id);
 const cancelled=await store.compositionParent('owner',claim.id);assert.equal(cancelled?.cancelled,true);assert.equal(cancelled?.status,'cancelled');assert.ok(cancelled!.lease.fence>claim.lease.fence);
 assert.ok((await store.compositionChildren('owner',claim.id)).every(child=>child.status==='cancelled'));
 let calls=0;await runner.runComposition('owner',claim.id,{calendar:async()=>{calls++;return{};}},claim.lease.fence);assert.equal(calls,0);
});

test('an unknown linked receipt can be reconciled without dispatching or charging another write',async t=>{
 fixture(t);
 const intent:CompositionIntent={request:'calendar and task receipt recovery',lanes:['calendar','action_task'],scopes:{calendar:'check calendar',action_task:'create a task'}};
 const reserved=await store.reserveComposition('owner',{conversationId:'conversation',intent,head:null});
 let phase:'prepare'|'unknown'|'verified'='prepare',prepared=0,polls=0;
 const adapters:CompositionAdapters={calendar:async()=>({}),action_task:async child=>{
  if(!child.receiptRefs.length){prepared++;return{status:'awaiting_approval',receipt:{id:'linked-task-action',provider:'action',status:'pending_review'}};}
  polls++;if(phase==='unknown')throw Error('provider outcome unknown');
  return{receipt:{id:child.receiptRefs[0],provider:'action',status:'verified'}};
 }};
 let parent=await store.claimComposition('owner',reserved.parent.id);assert.ok(parent);
 await runner.runComposition('owner',parent.id,adapters,parent.lease.fence);
 await runner.runComposition('owner',parent.id,adapters,parent.lease.fence);
 phase='unknown';parent=await store.claimComposition('owner',reserved.parent.id);assert.ok(parent);
 await runner.runComposition('owner',parent.id,adapters,parent.lease.fence);
 assert.equal((await store.compositionChildren('owner',parent.id)).find(child=>child.lane==='action_task')?.status,'paused_unknown');
 phase='verified';parent=await store.claimComposition('owner',reserved.parent.id);assert.ok(parent);
 await runner.runComposition('owner',parent.id,adapters,parent.lease.fence);
 const done=await store.compositionParent('owner',parent.id);assert.equal(done?.status,'succeeded');
 assert.equal(prepared,1);assert.equal(polls,2);assert.equal(done?.budget.writes,1);assert.equal(done?.budget.invocations,2);
});

test('browser approval waits do not expire and resume uses its receipt poll without another budget charge', async t => {
  fixture(t);
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent: formIntent, head: null });
  assert.equal(reserved.parent.budget.reservedWrites, 2, 'fill plus the separately approved owned submit reserve two writes');
  const first = await store.claimComposition('owner', reserved.parent.id); assert.ok(first);
  let prepare = 0, resume = 0;
  const adapters = {
    calendar: async () => ({ evidence: [{ id: 'calendar', title: 'Calendar' }] }),
    browserForm: {
      prepare: async () => { prepare++; return { receipt: { id: 'browser-review', provider: 'browser', status: 'pending_review' as const } }; },
      resumeApproved: async () => { resume++; return { receipt: { id: 'browser-submitted', provider: 'browser', status: 'verified' as const } }; },
    },
  };
  await runner.runComposition('owner', reserved.parent.id, adapters, first!.lease.fence);
  await runner.runComposition('owner', reserved.parent.id, adapters, first!.lease.fence);
  const waiting = await store.compositionParent('owner', reserved.parent.id); assert.equal(waiting?.status, 'awaiting_approval');
  const before = waiting!.budget.invocations;
  const resumed = await store.claimComposition('owner', reserved.parent.id); assert.ok(resumed, 'a finished approval lease is deliberately resumable');
  await runner.runComposition('owner', reserved.parent.id, adapters, resumed!.lease.fence);
  const done = await store.compositionParent('owner', reserved.parent.id);
  assert.equal(done?.status, 'succeeded'); assert.equal(prepare, 1); assert.equal(resume, 1);
  assert.equal(done?.budget.invocations, before, 'pure receipt polling consumes no additional invocation budget');
  assert.equal(done?.budget.writes, 2, 'resumption does not reserve a second write');
});

test('private-read checkpoints skip already persisted providers after a recovered lease', async t => {
  const { sqlite } = fixture(t);
  const intent: CompositionIntent = { request: 'private fixture', lanes: ['private_reads', 'public_research'], scopes: { private_reads: 'reads', public_research: 'public' }, privateScopes: { calendar: 'calendar only', gmail: 'gmail only' } };
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  const first = await store.claimComposition('owner', reserved.parent.id); assert.ok(first);
  let calendar = 0, gmail = 0;
  await runner.runComposition('owner', reserved.parent.id, {
    calendar: async () => { calendar++; return { evidence: [{ id: 'calendar-evidence', title: 'Calendar' }] }; },
    gmail: async () => { gmail++; return { evidence: [{ id: 'gmail-evidence', title: 'Gmail' }] }; },
    public_research: async () => ({ evidence: [{ id: 'public', title: 'Public', url: 'https://example.test' }] }),
  }, first!.lease.fence);
  assert.equal(calendar, 1); assert.equal(gmail, 1);
  const child = (await store.compositionChildren('owner', reserved.parent.id)).find(item => item.lane === 'private_reads')!;
  // This models a crash after Calendar's durable checkpoint and before Gmail
  // could be committed. The runner must start at Gmail on the new fence.
  const data = JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(child.id)?.data));
  data.status = 'queued'; data.parentFence = 0; data.substeps[1].status = 'queued'; data.substeps[1].evidence = []; data.evidence = data.evidence.filter((item: { id: string }) => item.id === 'calendar-evidence');
  sqlite.prepare("UPDATE records SET data=?,updated_at=? WHERE id=?").run(JSON.stringify(data), Date.now() + 10, child.id);
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','planned','$.lease.until',0),updated_at=? WHERE id=?").run(Date.now() + 11, reserved.parent.id);
  const recovered = await store.claimComposition('owner', reserved.parent.id); assert.ok(recovered);
  await runner.runComposition('owner', reserved.parent.id, { calendar: async () => { calendar++; return {}; }, gmail: async () => { gmail++; return { evidence: [{ id: 'gmail-evidence', title: 'Gmail' }] }; }, public_research: async () => ({}) }, recovered!.lease.fence);
  assert.equal(calendar, 1, 'a succeeded checkpoint is never reread'); assert.equal(gmail, 2);
});

test('same-millisecond claims are exclusive, while two independent child reservations both succeed', async t => {
  fixture(t);
  const intent: CompositionIntent = { request: 'two reads', lanes: ['calendar', 'gmail'], scopes: { calendar: 'calendar', gmail: 'gmail' } };
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null, now: 100 });
  const claims = await Promise.all([store.claimComposition('owner', reserved.parent.id, 200), store.claimComposition('owner', reserved.parent.id, 200)]);
  assert.equal(claims.filter(Boolean).length, 1, 'one worker owns a live parent lease');
  const owner = claims.find(Boolean)!;
  await runner.runComposition('owner', reserved.parent.id, { now: () => 201, calendar: async () => ({ evidence: [{ id: 'calendar', title: 'Calendar' }] }), gmail: async () => ({ evidence: [{ id: 'gmail', title: 'Gmail' }] }) }, owner.lease.fence);
  const parent = await store.compositionParent('owner', reserved.parent.id);
  assert.equal(parent?.budget.invocations, 2, 'atomic counters allow both concurrent children to reserve their real call');
});

test('a late provider result cannot join after a new user head', async t => {
  const { sqlite } = fixture(t);
  const intent: CompositionIntent = { request: 'calendar and gmail', lanes: ['calendar', 'gmail'], scopes: { calendar: 'calendar', gmail: 'gmail' } };
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  const claimed = await store.claimComposition('owner', reserved.parent.id); assert.ok(claimed);
  await runner.runComposition('owner', reserved.parent.id, {
    calendar: async () => { sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('later-user', 'owner', 'message', JSON.stringify({ conversationId: 'conversation', role: 'user' }), Date.now() + 1, Date.now() + 1); return { evidence: [{ id: 'late', title: 'Late' }] }; },
    gmail: async () => ({ evidence: [{ id: 'gmail', title: 'Gmail' }] }),
  }, claimed!.lease.fence);
  const calendar = (await store.compositionChildren('owner', reserved.parent.id)).find(item => item.lane === 'calendar')!;
  assert.equal(calendar.evidence.length, 0, 'head change rejects the late evidence write');
  void sqlite;
});

test('a late provider result cannot join after its cited source is revoked', async t => {
  const { sqlite } = fixture(t);
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('source-1', 'owner', 'source', JSON.stringify({ status: 'ready', revision: 1 }), 1, 1);
  const intent: CompositionIntent = { request: 'calendar and gmail', lanes: ['calendar', 'gmail'], scopes: { calendar: 'calendar', gmail: 'gmail' } };
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  const claimed = await store.claimComposition('owner', reserved.parent.id); assert.ok(claimed);
  await runner.runComposition('owner', reserved.parent.id, {
    calendar: async () => { sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='source-1'").run(); return { evidence: [{ id: 'late-source', title: 'Late source' }], sourceRevisions: [{ id: 'source-1', revision: 1 }] }; },
    gmail: async () => ({ evidence: [{ id: 'gmail', title: 'Gmail' }] }),
  }, claimed!.lease.fence);
  const calendar = (await store.compositionChildren('owner', reserved.parent.id)).find(item => item.lane === 'calendar')!;
  assert.equal(calendar.evidence.length, 0, 'source revocation rejects the late evidence write');
});

test('a provider finishing after cancellation cannot persist evidence or a write receipt', async t => {
  fixture(t);
  const intent: CompositionIntent = { request: 'calendar and gmail', lanes: ['calendar', 'gmail'], scopes: { calendar: 'calendar', gmail: 'gmail' } };
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  const claimed = await store.claimComposition('owner', reserved.parent.id); assert.ok(claimed);
  await runner.runComposition('owner', reserved.parent.id, {
    calendar: async () => { await store.cancelComposition('owner', reserved.parent.id); return { evidence: [{ id: 'late-cancel', title: 'Late cancel' }], receipt: { id: 'late-write', provider: 'fixture', status: 'verified' as const } }; },
    gmail: async () => ({ evidence: [{ id: 'gmail', title: 'Gmail' }] }),
  }, claimed!.lease.fence);
  const calendar = (await store.compositionChildren('owner', reserved.parent.id)).find(item => item.lane === 'calendar')!;
  assert.equal(calendar.evidence.length, 0); assert.equal(calendar.receiptRefs.length, 0);
  assert.equal((await store.compositionParent('owner', reserved.parent.id))?.status, 'cancelled');
});

test('fresh review preparation is scheduled before existing approval polls', async t => {
  const { sqlite } = fixture(t);
  const intent: CompositionIntent = { request: 'review fixture', lanes: ['action_batch_a', 'action_batch_b', 'browser_form', 'vault_export'], scopes: { action_batch_a: 'email and calendar', action_batch_b: 'task and notion', browser_form: 'form', vault_export: 'export' } };
  const reserved = await store.reserveComposition('owner', { conversationId: 'conversation', intent, head: null });
  const claimed = await store.claimComposition('owner', reserved.parent.id); assert.ok(claimed);
  let browser = 0, vault = 0;
  const adapters: CompositionAdapters = {
    action_batch_a: async () => ({ status: 'awaiting_approval' as const, receipt: { id: 'action-a', provider: 'fixture', status: 'pending_review' as const } }),
    action_batch_b: async () => ({ status: 'awaiting_approval' as const, receipt: { id: 'action-b', provider: 'fixture', status: 'pending_review' as const } }),
    vault_export: async () => { vault++; return { status: 'awaiting_approval' as const, receipt: { id: 'vault-review', provider: 'fixture', status: 'pending_review' as const } }; },
    browserForm: { prepare: async () => { browser++; return { receipt: { id: 'browser-review', provider: 'browser', status: 'pending_review' as const } }; } },
  };
  for (const child of (await store.compositionChildren('owner', reserved.parent.id)).filter(item => item.lane.startsWith('action_'))) sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','awaiting_approval','$.parentFence',?,'$.receiptRefs',json(?)) WHERE id=?").run(claimed!.lease.fence, JSON.stringify([`${child.lane}-review`]), child.id);
  await runner.runComposition('owner', reserved.parent.id, adapters, claimed!.lease.fence);
  assert.equal(browser, 1); assert.equal(vault, 1, 'queued browser/vault reviews are not starved by action polls');
});
