import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const env:Data={OPENAI_API_KEY:'fixture-key',OPENAI_MODEL_FAST:'fixture-model',SITE_ORIGIN:'https://example.invalid',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'fixture-secret-'.repeat(4),AUTOMATION_SECRET:'fixture-automation'};
(globalThis as Data).__memoryCostEnv=env;
registerHooks({resolve(specifier,context,next){
 if(specifier==='cloudflare:workers')return {url:'memory-cost:env',shortCircuit:true};
 if(specifier==='@/app/chatgpt-auth')return {url:'memory-cost:identity',shortCircuit:true};
 if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};
 if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);
 return next(specifier,context);
},load(url,context,next){
 if(url==='memory-cost:env')return {format:'module',source:'export const env=globalThis.__memoryCostEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};
 if(url==='memory-cost:identity')return {format:'module',source:'export const getChatGPTUser=async()=>null;',shortCircuit:true};
 return next(url,context);
}});
const memory=await import('../lib/oron/auto-memory.ts');
const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
const {serviceTick}=await import('../lib/oron/service.ts');
const {GOAL_RUN_SOURCE_PATHS}=await import('../lib/oron/jobs.ts');
const {POST}=await import('../app/api/[...path]/route.ts');
const {tickHeaders}=await import('./fixtures/scheduler-service/index.mjs');
type Operation={method:'first'|'all'|'run';sql:string;values:SQLInputValue[]};
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Cleanup={after:(fn:()=>void|Promise<void>)=>void};
const originalFetch=globalThis.fetch;
const counterKeys=['enqueued','processed','saved','updated','conflicts','rejected'] as const;
const counters=(r:Data)=>Object.fromEntries(counterKeys.map(k=>[k,r[k]]));
const statusGroup=(o:Operation)=>o.sql.includes("AS status,count(*) AS count FROM records WHERE owner=? AND kind='memory-learning-job'");
function clock(t:Cleanup){const original=Date.now;let now=original();Date.now=()=>now;t.after(()=>{Date.now=original;});return {now:()=>now,advance:(n:number)=>{now+=n;}};}
function fixture(t:Cleanup,now:number){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const seen:Operation[]=[];let hook:(op:Operation)=>Promise<void>=async()=>{};
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>{const op={method:'first' as const,sql,values};seen.push(op);await hook(op);return sqlite.prepare(sql).get(...values)??null;},all:async()=>{const op={method:'all' as const,sql,values};seen.push(op);await hook(op);return {results:sqlite.prepare(sql).all(...values)};},run:async()=>{const op={method:'run' as const,sql,values};seen.push(op);await hook(op);return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 env.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const s of statements)result.push(await s.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner','owner',now);
 const settings=(enabled:boolean)=>sqlite.prepare('INSERT OR REPLACE INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify({memoryLearning:{enabled,generation:1},memoryOwnerName:'Fixture Person'}),now);
 const insert=(id:string,kind:string,data:Data,created=now,updated=created)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),created,updated);
 const rows=()=>sqlite.prepare("SELECT id,kind,data,created_at,updated_at FROM records WHERE kind IN ('memory','memory-learning-job','memory-conflict','memory-suppression') ORDER BY id").all();
 const calls:Data[]=[];let onFetch:()=>Promise<void>=async()=>{};
 globalThis.fetch=async(url,init)=>{assert.equal(String(url),'https://api.openai.com/v1/responses','only the local model stub is allowed');const request=JSON.parse(String(init?.body)),input=JSON.parse(request.input),e=input.evidence[0];calls.push(request);await onFetch();const quote=e.content.includes('Fixture Person')?'Fixture Person prefers short emails.':'My emails are usually short.';return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts:[{factKey:'preference.writing.email_length',category:'preference',title:'Email length',content:'The owner prefers short emails.',quote,evidenceId:e.evidenceId,confidence:0.95}]})}]}]});};
 t.after(()=>{globalThis.fetch=originalFetch;sqlite.close();});
 return {sqlite,seen,calls,insert,settings,rows,hook:(fn:(op:Operation)=>Promise<void>)=>{hook=fn;},onFetch:(fn:()=>Promise<void>)=>{onFetch=fn;}};
}
function chat(f:ReturnType<typeof fixture>){f.insert('conversation','conversation',{title:'Chat'});f.insert('message','message',{role:'user',conversationId:'conversation',content:'My emails are usually short.',memoryIds:[]});}
function source(f:ReturnType<typeof fixture>){f.insert('source','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one'});f.insert('document','source-document',{provider:'drive',sourceId:'source',documentId:'drive:file',parentRevision:1,syncToken:'one',url:'https://example.invalid/doc',learningBody:'Fixture Person prefers short emails.'});}
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
const lightweight={omitStatus:true as const,limit:4,budgetMs:15000};
const boom=()=>new Error('D1 DB is overloaded. Too many resources consumed within a 10 second window');

test('enabled core statements, writes, counters and model requests match full refresh; only final status is omitted',async t=>{
 const c=clock(t);let baseline:{seen:Operation[];rows:ReturnType<ReturnType<typeof fixture>['rows']>;calls:Data[];result:Data}|undefined;
 for(const mode of ['full','light'] as const){const f=fixture(t,c.now());f.settings(true);chat(f);const result=await memory.refreshAutoMemoryForTick('owner',mode==='full'?{limit:4,budgetMs:15000}:lightweight);const snap={seen:f.seen.slice(),rows:f.rows(),calls:f.calls.slice(),result};
  if(mode==='full'){baseline=snap;assert.equal(result.saved,1);assert.ok(result.status);assert.equal(typeof result.remaining,'number');}
  else {assert.ok(baseline);const index=baseline.seen.findIndex(statusGroup);assert.ok(index>0);assert.equal(baseline.seen[index-1].sql,'SELECT value FROM keys WHERE key=?');const core=baseline.seen.slice(0,index-1);assert.deepEqual(snap.seen,core);assert.equal(baseline.seen.length-snap.seen.length,7);assert.deepEqual(snap.rows,baseline.rows);assert.deepEqual(snap.calls,baseline.calls);assert.deepEqual(counters(result),counters(baseline.result));assert.deepEqual({remaining:result.remaining,hasMore:result.hasMore,status:result.status},{remaining:null,hasMore:null,status:null});assert.equal('skippedReason' in result,false);assert.equal(core.filter(o=>o.sql==='SELECT value FROM keys WHERE key=?').length,3,'two entry settings reads plus model settings');}
 }
});

test('direct refresh and default tick retain status; disabled entry keeps its prior skip shape',async t=>{
 const c=clock(t),f=fixture(t,c.now());f.settings(true);const direct=await memory.refreshAutoMemory('owner');assert.equal(direct.status.enabled,true);assert.equal(direct.remaining,0);const tick=await memory.refreshAutoMemoryForTick('owner');assert.equal(tick.status?.enabled,true);assert.equal(tick.hasMore,false);
 f.settings(false);for(const opts of [{},lightweight]){f.seen.length=0;const r=await memory.refreshAutoMemoryForTick('owner',opts);assert.deepEqual(r,{enqueued:0,processed:0,saved:0,updated:0,conflicts:0,rejected:0,remaining:null,hasMore:false,status:null,skippedReason:'disabled'});assert.equal(f.seen.length,1);}const directDisabled=await memory.refreshAutoMemory('owner');assert.equal(directDisabled.status.enabled,false);assert.equal(directDisabled.skippedReason,'disabled');
});

test('signed scheduler route omits status while internal service, automation and MCP source paths retain it',async t=>{
 const c=clock(t),f=fixture(t,c.now());f.settings(true);f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('scheduler:segment-cursor:owner','6',c.now());
 const scheduled=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(env.SCHEDULER_SECRET) as Record<string,string>,body:'{}'}));assert.equal(scheduled.status,200);const body=await scheduled.json() as Data;assert.equal(body.ok,true);assert.equal('memoryLearning' in body,false);assert.equal(f.seen.some(statusGroup),false);assert.ok(f.seen.some(o=>o.sql.includes("kind='memory-learning-job' AND json_extract(data,'$.status') IN ('queued','running')")));
 f.seen.length=0;const route=await POST(new Request('http://localhost/api/service/tick',{method:'POST'}));assert.equal(route.status,200);const serviceBody=await route.json() as Data;assert.equal(serviceBody.memoryLearning.status.enabled,true);assert.ok(f.seen.some(statusGroup));
 f.seen.length=0;const automation=await POST(new Request('http://localhost/api/automation/tick',{method:'POST',headers:{Authorization:'Bearer fixture-automation'}}));assert.equal(automation.status,200);assert.equal((await automation.json() as Data).memoryLearning.status.enabled,true);assert.ok(f.seen.some(statusGroup));
 for(const path of [GOAL_RUN_SOURCE_PATHS.internalServiceTick,GOAL_RUN_SOURCE_PATHS.mcpRunUpdates]){f.seen.length=0;const result=await serviceTick('owner',path);assert.equal((result.memoryLearning as Data).status.enabled,true);assert.ok(f.seen.some(statusGroup));}
});

test('core errors propagate and status-only errors affect full refresh; existing extraction catch marks jobs failed',async t=>{
 const c=clock(t),f=fixture(t,c.now());f.settings(true);const error=boom();f.hook(async o=>{if(o.sql.includes("kind='memory-learning-job' AND json_extract(data,'$.status') IN ('queued','running')"))throw error;});await assert.rejects(memory.refreshAutoMemoryForTick('owner',lightweight),e=>e===error);
 f.hook(async o=>{if(statusGroup(o))throw error;});await assert.rejects(memory.refreshAutoMemoryForTick('owner'),e=>e===error);assert.equal((await memory.refreshAutoMemoryForTick('owner',lightweight)).status,null);
 f.hook(async()=>{});chat(f);f.onFetch(async()=>{throw error;});const r=await memory.refreshAutoMemoryForTick('owner',lightweight);assert.equal(r.processed,1);assert.equal(JSON.parse(String(f.rows().find(row=>row.kind==='memory-learning-job')!.data)).status,'failed');
});

test('equal timestamps and queued, stale running, retryable and ineligible failed jobs keep fairness order',async t=>{
 const c=clock(t);let baseline:unknown;
 for(const mode of ['full','light'] as const){const f=fixture(t,c.now());f.settings(true);for(const [id,status,attempts,updated] of [['a','queued',0,c.now()],['b','running',1,c.now()-120001],['c','failed',1,c.now()-60001],['d','running',1,c.now()],['e','failed',3,c.now()-60001]] as const)f.insert(id,'memory-learning-job',{anchorKind:'message',anchorId:'missing-'+id,status,attempts},c.now(),updated);
  const r=await memory.refreshAutoMemoryForTick('owner',mode==='full'?{limit:4,budgetMs:15000}:lightweight);const claims=f.seen.filter(o=>o.method==='run'&&o.sql.startsWith("UPDATE records SET data=json_set(data,'$.status','running'")).map(o=>o.values[2]);assert.deepEqual(claims,['c','a','b']);assert.equal(r.processed,3);const value={claims,rows:f.rows(),counters:counters(r)};if(mode==='full')baseline=value;else assert.deepEqual(value,baseline);
 }
});

test('actual Date.now budget boundary allows equality and stops on deterministic advance',async t=>{
 const c=clock(t);for(const [advance,expected] of [[15000,1],[15001,0]] as const){const f=fixture(t,c.now());f.settings(true);chat(f);let moved=false;f.hook(async o=>{if(!moved&&o.sql.includes("COALESCE(sum(COALESCE(json_extract(data,'$.attempts')")){moved=true;c.advance(advance);}});const r=await memory.refreshAutoMemoryForTick('owner',lightweight);assert.equal(moved,true);assert.equal(r.processed,expected);assert.equal(f.calls.length,expected);}
});

test('concurrent full and lightweight refreshes cannot claim the same running job twice',async t=>{
 const c=clock(t);for(const lead of ['full','light'] as const){const f=fixture(t,c.now());f.settings(true);chat(f);const entered=deferred(),gate=deferred();t.after(()=>gate.resolve());f.onFetch(async()=>{entered.resolve();await gate.promise;});const first=memory.refreshAutoMemoryForTick('owner',lead==='full'?{limit:4,budgetMs:15000}:lightweight);await entered.promise;const second=await memory.refreshAutoMemoryForTick('owner',lead==='full'?lightweight:{limit:4,budgetMs:15000});assert.equal(second.processed,0);assert.equal(f.calls.length,1);gate.resolve();assert.equal((await first).saved,1);assert.equal(f.rows().filter(row=>row.kind==='memory').length,1);}
});

test('paired model outcomes preserve generation fences, source revocation, suppression and Forget',async t=>{
 const c=clock(t);
 for(const scenario of ['disable','disable-reenable','revoke','suppressed','forget','conflict'] as const){let baseline:unknown;
  for(const mode of ['full','light'] as const){const f=fixture(t,c.now());f.settings(true);if(scenario==='revoke')source(f);else chat(f);
   if(scenario==='suppressed')await memory.suppressAutoMemory('owner','preference.writing.email_length');
   if(scenario==='conflict')f.insert('manual','memory',{title:'Email length',content:'The owner prefers detailed emails.',origin:'user',reviewed:true});
   if(scenario==='forget'){const first=await memory.refreshAutoMemory('owner');assert.equal(first.saved,1);const saved=f.rows().find(row=>row.kind==='memory')!;await forgetPrivateRecord('owner','memory',String(saved.id));f.sqlite.prepare("DELETE FROM records WHERE kind='memory-learning-job'").run();f.calls.length=0;}
   f.onFetch(async()=>{if(scenario==='disable'||scenario==='disable-reenable'){await memory.setMemoryLearning('owner',false);if(scenario==='disable-reenable')await memory.setMemoryLearning('owner',true);}if(scenario==='revoke')f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='source'").run();});
   const result=await memory.refreshAutoMemoryForTick('owner',mode==='full'?{limit:4,budgetMs:15000}:lightweight);const snapshot={rows:f.rows(),calls:f.calls,counters:counters(result)};assert.equal(snapshot.rows.filter(row=>row.kind==='memory').length,scenario==='conflict'?1:0,scenario);assert.equal(result.conflicts,scenario==='conflict'?1:0,scenario);assert.equal(f.calls.length,1,scenario);if(mode==='full')baseline=snapshot;else{assert.deepEqual(snapshot,baseline,scenario);assert.equal('skippedReason' in result,false);assert.equal(result.status,null);}
  }
 }
});


test('scheduler breaker sees core overload, while a status-only overload remains visible to service callers',async t=>{
 const c=clock(t),f=fixture(t,c.now());f.settings(true);f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('scheduler:segment-cursor:owner','6',c.now());let target:'core'|'status'='core';const error=boom();f.hook(async o=>{if(target==='core'&&o.sql.includes("kind='memory-learning-job' AND json_extract(data,'$.status') IN ('queued','running')")||target==='status'&&statusGroup(o))throw error;});
 const signed=()=>POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(env.SCHEDULER_SECRET) as Record<string,string>,body:'{}'}));
 const failed=await signed();assert.equal(failed.status,503);assert.equal((await failed.json() as Data).degraded.segment,'memory-learning');assert.equal(failed.headers.get('Retry-After'),'120');
 target='status';f.sqlite.prepare("UPDATE keys SET value='6' WHERE key='scheduler:segment-cursor:owner'").run();f.seen.length=0;const scheduler=await signed();assert.equal(scheduler.status,200);assert.equal((await scheduler.json() as Data).ok,true);assert.equal(f.seen.some(statusGroup),false);
 const full=await POST(new Request('http://localhost/api/service/tick',{method:'POST'}));assert.equal(full.status,200);const result=await full.json() as Data;assert.equal(result.degraded.segment,'memory-learning');assert.equal(result.degraded.category,'database_overload');assert.ok(f.seen.some(statusGroup));
});

test('disable between the two entry reads does not invent a final state in lightweight mode',async t=>{
 const c=clock(t),f=fixture(t,c.now());f.settings(true);let reads=0;f.hook(async o=>{if(o.sql==='SELECT value FROM keys WHERE key=?'&&o.values[0]==='settings:owner'&&++reads===2)f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.memoryLearning.enabled',json('false'),'$.memoryLearning.generation',2) WHERE key='settings:owner'").run();});const result=await memory.refreshAutoMemoryForTick('owner',lightweight);assert.equal(reads,2);assert.deepEqual(counters(result),{enqueued:0,processed:0,saved:0,updated:0,conflicts:0,rejected:0});assert.equal(result.status,null);assert.equal(result.hasMore,null);assert.equal('skippedReason' in result,false);
});
