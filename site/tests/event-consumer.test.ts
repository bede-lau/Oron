import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true'};(globalThis as unknown as Data).__oronConsumerEnv=environment;(globalThis as unknown as Data).__oronHealthUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-consumer:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-consumer:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-consumer:env')return {format:'module',source:'export const env=globalThis.__oronConsumerEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-consumer:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronHealthUser;',shortCircuit:true};return next(url,context);}});

const {recordEvent,readEvent,EVENT_LIMITS}=await import('../lib/oron/events.ts');
const {consumeEvents,listNotices,dismissNotice,isSelectedEvent,recordNotice}=await import('../lib/oron/event-consumer.ts');
const {healthView}=await import('../lib/oron/health.ts');
const {serviceTick}=await import('../lib/oron/service.ts');
const {saveSettings}=await import('../lib/oron/store.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT, attempts INTEGER DEFAULT 0, payload TEXT, created_at INTEGER, updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{const results=[];for(const stmt of statements)results.push(await stmt.run());return results;}};
 const insert=(id:string,kind:string,data:unknown,at=1)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),at,at);
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=(async()=>{throw new Error('no network in this fixture');}) as typeof fetch;
 return {sqlite,insert};
}
const T0=Date.parse('2026-03-02T09:00:30Z');

test('a replayed selected event triggers exactly once and an unselected event triggers nothing',async t=>{
 const {sqlite}=fixture(t);
 assert.ok(isSelectedEvent('job.run.uncertain'));assert.ok(!isSelectedEvent('skill.imported'));assert.ok(!isSelectedEvent('bogus.type'));
 // The job.run.uncertain handler writes its notice only while the run named by the event key is still uncertain.
 sqlite.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES ('run-1','owner','job-run','{\"status\":\"uncertain\"}',?,?)").run(T0,T0);
 const first=await recordEvent('owner',{type:'job.run.uncertain',key:'run-1',now:T0});
 const replay=await recordEvent('owner',{type:'job.run.uncertain',key:'run-1',now:T0+5});
 assert.equal(first.duplicate,false);assert.equal(replay.duplicate,true);
 await recordEvent('owner',{type:'skill.imported',key:'pkg-1',now:T0});
 const one=await consumeEvents('owner',{now:T0+10});
 assert.equal(one.handled,1);assert.deepEqual(one.types,{'job.run.uncertain':1});
 const again=await consumeEvents('owner',{now:T0+20});
 assert.equal(again.considered,0,'a handled event is never consumed again');
 const notices=await listNotices('owner');
 assert.equal(notices.length,1);assert.equal(notices[0].eventId,first.event.id);assert.match(notices[0].text,/nothing is resent/);
 assert.equal((await readEvent('owner','event:owner:skill.imported:pkg-1'))!.status,'recorded','unselected events stay inspectable records');
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='notice'").get()!.n,1);
 // Re-recording the same event after it was handled is still a duplicate: no second notice, no second handling.
 await recordEvent('owner',{type:'job.run.uncertain',key:'run-1',now:T0+30});
 assert.equal((await consumeEvents('owner',{now:T0+40})).considered,0);
 assert.ok(await dismissNotice('owner',notices[0].id));assert.equal((await listNotices('owner')).length,0);
 assert.ok(!(await dismissNotice('owner',notices[0].id)));
});

test('a changed or revoked source invalidates the digests that quoted it and cancels live specialist reads of that slice',async t=>{
 const {sqlite,insert}=fixture(t);
 insert('src-a','source',{provider:'drive',title:'Plan',revision:2,status:'ready'});
 insert('continuation:owner:c1','continuation-summary',{conversationId:'c1',sourceIds:['src-a','src-b'],summary:'x'});
 insert('continuation:owner:c2','continuation-summary',{conversationId:'c2',sourceIds:['src-b'],summary:'y'});
 insert('child-1','specialist-child',{status:'running',slice:{kind:'selected_sources',sourceIds:['src-a']}});
 insert('child-2','specialist-child',{status:'queued',slice:{kind:'selected_sources',sourceIds:['src-c']}});
 insert('child-3','specialist-child',{status:'done',slice:{kind:'selected_sources',sourceIds:['src-a']}});
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('child-4','other','specialist-child',JSON.stringify({status:'running',slice:{kind:'selected_sources',sourceIds:['src-a']}}),1,1);
 await recordEvent('owner',{type:'source.revision.changed',key:'src-a:3',now:T0});
 const result=await consumeEvents('owner',{now:T0+1});
 assert.equal(result.handled,1);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='continuation-summary'").get()!.n,1);
 assert.ok(sqlite.prepare("SELECT id FROM records WHERE id='continuation:owner:c2'").get());
 const status=(id:string)=>JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(id)!.data)).status;
 assert.equal(status('child-1'),'cancelled');assert.equal(status('child-2'),'queued');assert.equal(status('child-3'),'done');assert.equal(status('child-4'),'running','another owner is untouched');
 const event=await readEvent('owner','event:owner:source.revision.changed:src-a:3');
 assert.equal(event!.status,'handled');assert.match(event!.trace.map(e=>e.note||'').join(' '),/digests 1, children 1/);
 // An event about a source that no longer exists still triggers nothing harmful: no digest matches, no child matches.
 await recordEvent('owner',{type:'source.revision.changed',key:'src-missing:1',now:T0+2});
 assert.equal((await consumeEvents('owner',{now:T0+3})).handled,1);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='continuation-summary'").get()!.n,1);
});

test('recursion stays bounded and a failing handler dead-letters after bounded attempts without any external effect',async t=>{
 const {sqlite}=fixture(t);
 let fetched=0;const original=globalThis.fetch;globalThis.fetch=(async()=>{fetched++;throw new Error('no network');}) as typeof fetch;t.after(()=>{globalThis.fetch=original;});
 let parentId:string|undefined;
 for(let depth=0;depth<=EVENT_LIMITS.maxDepth+1;depth++){const {event}=await recordEvent('owner',{type:'telegram.delivery.uncertain',key:`chain-${depth}`,parentId,now:T0+depth});parentId=event.id;}
 const deep=await readEvent('owner',`event:owner:telegram.delivery.uncertain:chain-${EVENT_LIMITS.maxDepth+1}`);
 assert.equal(deep!.status,'dead_letter');assert.equal(deep!.reason,'recursion_bound');
 const consumed=await consumeEvents('owner',{now:T0+10});
 assert.equal(consumed.handled,EVENT_LIMITS.maxDepth+1,'only events within the depth bound are handled');
 assert.equal((await listNotices('owner',50)).length,EVENT_LIMITS.maxDepth+1);
 const failing=async()=>{throw new Error('handler broke with token=sk-abcdefghijklmnopqrstuvwxyz0123456789');};
 await recordEvent('owner',{type:'mcp.connection.invalidated',key:'conn-1:drift',now:T0});
 let last;
 for(let attempt=1;attempt<=EVENT_LIMITS.maxAttempts;attempt++)last=await consumeEvents('owner',{now:T0+20+attempt,handlers:{'mcp.connection.invalidated':failing}});
 assert.equal(last!.deadLetters,1);
 const dead=await readEvent('owner','event:owner:mcp.connection.invalidated:conn-1:drift');
 assert.equal(dead!.status,'dead_letter');assert.equal(dead!.attempts,EVENT_LIMITS.maxAttempts);
 assert.ok(!JSON.stringify(dead).includes('sk-abcdefghijklmnopqrstuvwxyz'),'traces redact secrets');
 assert.equal((await consumeEvents('owner',{now:T0+40,handlers:{'mcp.connection.invalidated':failing}})).considered,0,'dead letters are not retried automatically');
 assert.equal(fetched,0,'no handler reached the network');
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind NOT IN ('event','notice')").get()!.n,0,'handlers wrote nothing but notices');
});

test('the service tick consumes events and health shows notices with a recovery step',async t=>{
 const {sqlite,insert}=fixture(t);
 await saveSettings('owner',{schedulerConnected:true});
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner','owner',1);
 insert('conn-9','mcp-connection',{url:'https://mcp.example/mcp',status:'invalidated',tools:[],allowedTools:[]});
 await recordEvent('owner',{type:'mcp.connection.invalidated',key:'conn-9:rev2',now:T0});
 const tick=await serviceTick('owner') as {events:{handled:number}};
 assert.equal(tick.events.handled,1);
 const health=await healthView('owner',T0+5) as {notices:Array<{type:string}>;issues:Array<{code:string;recovery:string}>};
 assert.equal(health.notices.length,1);assert.equal(health.notices[0].type,'mcp.connection.invalidated');
 const issue=health.issues.find(i=>i.code==='notices_open');
 assert.ok(issue);assert.match(issue!.recovery,/dismiss/i);
 assert.ok(!JSON.stringify(health).includes('\u2014'),'no em dashes in owner text');
 const {event}=await recordEvent('owner',{type:'job.run.uncertain',key:'run-x',now:T0});
 for(let i=0;i<60;i++)await recordNotice('owner',{...event,id:`event:owner:job.run.uncertain:bulk-${i}`},'bulk',T0+i);
 assert.ok(Number(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='notice'").get()!.n)<=50,'notices stay bounded');
});
