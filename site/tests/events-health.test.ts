import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true'};(globalThis as unknown as Data).__oronHealthEnv=environment;(globalThis as unknown as Data).__oronHealthUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-health:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-health:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-health:env')return {format:'module',source:'export const env=globalThis.__oronHealthEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-health:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronHealthUser;',shortCircuit:true};return next(url,context);}});

const {recordEvent,handleEvent,listDeadLetters,eventsSummary,dismissDeadLetter,redactNote,readEvent,EVENT_LIMITS}=await import('../lib/oron/events.ts');
const {healthView}=await import('../lib/oron/health.ts');
const {createJob,tickJobs}=await import('../lib/oron/jobs.ts');
const {TelegramDeliveryError}=await import('../lib/oron/telegram.ts');
const {saveSettings,keySet}=await import('../lib/oron/store.ts');
const {GET:ROUTE_GET,POST:ROUTE_POST}=await import('../app/api/[...path]/route.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const insert=(id:string,kind:string,data:unknown,at=1)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),at,at);
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=(async()=>{throw new Error('no network in this fixture');}) as typeof fetch;
 return {sqlite,insert};
}
const T0=Date.parse('2026-03-02T09:00:30Z');

test('events dedupe by type and key, bound recursion depth and redact traces',async t=>{
 fixture(t);
 const first=await recordEvent('owner',{type:'job.run.sent',key:'run-1',note:'sent to chat 12345678:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA with https://t.me/x and owner@example.com',now:T0});
 assert.equal(first.duplicate,false);assert.equal(first.event.depth,0);
 assert.ok(!JSON.stringify(first.event).includes('AAAAAAAA'));
 assert.ok(!JSON.stringify(first.event).includes('t.me'));assert.ok(!JSON.stringify(first.event).includes('example.com'));
 const again=await recordEvent('owner',{type:'job.run.sent',key:'run-1',now:T0+1});
 assert.equal(again.duplicate,true);assert.equal(again.event.id,first.event.id);
 assert.equal((await eventsSummary('owner')).total,1);
 let parent=first.event;
 for(let depth=1;depth<=EVENT_LIMITS.maxDepth;depth++){const child=await recordEvent('owner',{type:'continuation.rebuilt',key:`d${depth}`,parentId:parent.id,now:T0});assert.equal(child.event.depth,depth);assert.equal(child.event.status,'recorded');parent=child.event;}
 const tooDeep=await recordEvent('owner',{type:'continuation.rebuilt',key:'d-too-deep',parentId:parent.id,now:T0});
 assert.equal(tooDeep.event.status,'dead_letter');assert.equal(tooDeep.event.reason,'recursion_bound');
 await assert.rejects(recordEvent('owner',{type:'shell.exec' as never,key:'x'}),/Unknown event type/);
 assert.equal(redactNote('password: hunter2 and token=abc'),'[redacted] and [redacted]');
 assert.equal(redactNote('x'.repeat(500))!.length,EVENT_LIMITS.maxNoteChars);
});

test('a failing handler retries up to the bound, then dead-letters; the owner can dismiss it',async t=>{
 fixture(t);
 const {event}=await recordEvent('owner',{type:'job.run.failed',key:'run-2',now:T0});
 let calls=0;
 for(let attempt=1;attempt<=EVENT_LIMITS.maxAttempts;attempt++){
  const result=(await handleEvent('owner',event.id,async()=>{calls++;throw new Error('provider down sk-abcdefghijklmnopqrstuvwxyz0123456789');},T0+attempt))!;
  assert.equal(result.attempts,attempt);
  assert.equal(result.status,attempt<EVENT_LIMITS.maxAttempts?'failed':'dead_letter');
 }
 assert.equal(calls,EVENT_LIMITS.maxAttempts);
 const dead=await listDeadLetters('owner');
 assert.equal(dead.length,1);assert.equal(dead[0].reason,'handler_failed');
 assert.ok(dead[0].trace.every(entry=>!(entry.note||'').includes('sk-abc')));
 const noop=await handleEvent('owner',event.id,async()=>{calls++;},T0+10);
 assert.equal(noop!.status,'dead_letter');assert.equal(calls,EVENT_LIMITS.maxAttempts,'a dead letter is never retried implicitly');
 const dismissed=await dismissDeadLetter('owner',event.id,T0+20);
 assert.equal(dismissed!.status,'handled');assert.equal(dismissed!.reason,'dismissed');
 assert.equal(await dismissDeadLetter('owner',event.id),null);
 const ok=await recordEvent('owner',{type:'job.run.sent',key:'run-3',now:T0});
 const handled=await handleEvent('owner',ok.event.id,async()=>{},T0+1);
 assert.equal(handled!.status,'handled');assert.equal(handled!.trace.at(-1)!.status,'handled');
});

test('the registry stays bounded, dropping handled events before open ones',async t=>{
 const {sqlite}=fixture(t);
 for(let i=0;i<EVENT_LIMITS.maxQueue;i++){const {event}=await recordEvent('owner',{type:'job.run.sent',key:`k${i}`,now:T0+i});if(i<10)await handleEvent('owner',event.id,async()=>{},T0+i);}
 await recordEvent('owner',{type:'job.run.sent',key:'overflow',now:T0+10_000});
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='event'").get()!.n,EVENT_LIMITS.maxQueue);
 assert.equal(await readEvent('owner','event:owner:job.run.sent:k0'),null,'the oldest handled event went first');
 assert.ok(await readEvent('owner','event:owner:job.run.sent:k10'),'open events survive');
 assert.ok(await readEvent('owner','event:owner:job.run.sent:overflow'));
});

test('job runs emit typed events and the health view reports issues with recovery guidance',async t=>{
 const {sqlite,insert}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',schedulerConnected:true});
 await createJob('owner',{title:'Ping',schedule:{type:'daily',time:'09:00'},action:{type:'reminder',text:'ping'},timeZone:'Europe/London'},T0-3_600_000);
 await tickJobs('owner',T0,async()=>{throw new TelegramDeliveryError(true);});
 const summary=await eventsSummary('owner');
 assert.equal(summary.total,1);
 const events=sqlite.prepare("SELECT data FROM records WHERE kind='event'").all() as {data:string}[];
 assert.equal(JSON.parse(events[0].data).type,'job.run.uncertain');
 await keySet('last-service-tick:owner',new Date(T0-20*60_000).toISOString());
 sqlite.prepare("INSERT INTO telegram_updates VALUES(1,'uncertain','{}',NULL,3,?)").run(T0);
 sqlite.prepare("INSERT INTO telegram_updates VALUES(2,'pending','{}',NULL,0,?)").run(T0);
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('f1','owner','followup',JSON.stringify({text:'ping',status:'active'}),T0,T0);
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('f-other','someone-else','followup',JSON.stringify({text:'theirs',status:'active'}),T0,T0);
 await keySet('followup-delivery:f-other',JSON.stringify({status:'failed',startedAt:T0}));
 await keySet('followup-delivery:f1',JSON.stringify({status:'failed',startedAt:T0}));
 insert('wf1','workflow-run',{status:'paused_unknown'});insert('wf2','workflow-run',{status:'needs_input'});insert('wf3','workflow-run',{status:'succeeded'});
 insert('pair-1','browser-pairing',{deviceId:'d',extensionId:'a'.repeat(32),used:false,expiresAt:T0+60_000});insert('dev-1','browser-device',{deviceId:'d'});
 const dead=await recordEvent('owner',{type:'job.run.failed',key:'legacy',now:T0});
 for(let i=0;i<EVENT_LIMITS.maxAttempts;i++)await handleEvent('owner',dead.event.id,async()=>{throw new Error('x');},T0+i);
 const view=await healthView('owner',T0);
 assert.equal(view.status,'attention');
 assert.equal(view.scheduler.stale,true);assert.equal(view.scheduler.triggerReady,true);
 assert.equal(view.jobs.uncertainRuns,1);
 assert.deepEqual(view.telegram.queue,{uncertain:1,pending:1});assert.equal(view.telegram.exhausted,1);
 assert.equal(view.followups.failed,1);
 assert.equal(view.workflows.paused_unknown,1);assert.equal(view.workflows.waiting,1);
 assert.deepEqual(view.browser,{pairedDevices:1,pendingPairings:1});
 assert.equal(view.events.counts.dead_letter,1);assert.equal(view.deadLetters.length,1);
 const codes=view.issues.map(issue=>issue.code);
 for(const code of ['scheduler_stale','jobs_uncertain','telegram_uncertain','telegram_exhausted','followups_failed','workflows_paused_unknown','workflows_waiting','browser_pairing_pending','events_dead_letter'])assert.ok(codes.includes(code),code);
 assert.ok(view.issues.every(issue=>issue.recovery.length>10));
 assert.ok(!JSON.stringify(view).includes('fixture-telegram-token'));
 // Blocked when ticks are not connected at all.
 await saveSettings('owner',{telegramChatId:'1'});
 assert.equal((await healthView('owner',T0)).status,'blocked');
});

test('the health API is owner-scoped, read-only and lets the owner dismiss dead letters',async t=>{
 fixture(t);
 await saveSettings('owner',{telegramChatId:'1',schedulerConnected:true});
 await keySet('last-service-tick:owner',new Date().toISOString());
 const response=await ROUTE_GET(new Request('https://oron.test/api/health'));
 assert.equal(response.status,200);
 const body=await response.json() as Data;
 assert.equal(body.status,'ok');assert.deepEqual(body.issues,[]);
 const dead=await recordEvent('owner',{type:'job.run.failed',key:'api',now:Date.now()});
 for(let i=0;i<EVENT_LIMITS.maxAttempts;i++)await handleEvent('owner',dead.event.id,async()=>{throw new Error('x');});
 const list=await (await ROUTE_GET(new Request('https://oron.test/api/health/events'))).json() as Data;
 assert.equal(list.deadLetters.length,1);assert.equal(list.deadLetters[0].id,dead.event.id);
 assert.deepEqual(Object.keys(list.deadLetters[0]).sort(),['attempts','createdAt','depth','id','key','reason','status','trace','type','updatedAt']);
 const dismissed=await ROUTE_POST(new Request(`https://oron.test/api/health/events/${encodeURIComponent(dead.event.id)}/dismiss`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}));
 assert.equal(dismissed.status,200);
 const repeat=await ROUTE_POST(new Request(`https://oron.test/api/health/events/${encodeURIComponent(dead.event.id)}/dismiss`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}));
 assert.equal(repeat.status,404);
 assert.equal((await ROUTE_GET(new Request('https://oron.test/api/health/other'))).status,404);
});

test('event ids carry the owner: two owners with the same type and key each get their own event',async t=>{
 fixture(t);
 const a=await recordEvent('alice',{type:'job.run.uncertain',key:'job-run:shared:1',now:T0});
 const b=await recordEvent('bob',{type:'job.run.uncertain',key:'job-run:shared:1',now:T0});
 assert.equal(a.duplicate,false);assert.equal(b.duplicate,false);
 assert.notEqual(a.event.id,b.event.id);assert.ok(b.event,'the second owner gets a real event, not null');
 assert.equal((await recordEvent('bob',{type:'job.run.uncertain',key:'job-run:shared:1',now:T0+1})).duplicate,true);
});
