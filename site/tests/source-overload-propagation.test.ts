import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const env:Data={MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'fixture-scheduler-secret-'.repeat(2)};
(globalThis as Data).__sourceOverloadEnv=env;
registerHooks({resolve(specifier,context,next){
 if(specifier==='cloudflare:workers')return {url:'source-overload:env',shortCircuit:true};
 if(specifier==='@/app/chatgpt-auth')return {url:'source-overload:identity',shortCircuit:true};
 if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};
 if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);
 return next(specifier,context);
},load(url,context,next){
 if(url==='source-overload:env')return {format:'module',source:'export const env=globalThis.__sourceOverloadEnv;export const waitUntil=(promise)=>{globalThis.__sourceOverloadWait.push(promise);};',shortCircuit:true};
 if(url==='source-overload:identity')return {format:'module',source:'export const getChatGPTUser=async()=>null;',shortCircuit:true};
 return next(url,context);
}});
const {syncSource,syncAllSources,saveSourceDocuments,forgetSource,invalidateSource}=await import('../lib/oron/sources.ts');
const {HttpError}=await import('../lib/oron/auth.ts');
const {POST}=await import('../app/api/[...path]/route.ts');
const {tickHeaders}=await import('./fixtures/scheduler-service/index.mjs');
type Method='first'|'all'|'run';
type Operation={sql:string;values:SQLInputValue[];method:Method};
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
function fixture(t:{after:(fn:()=>void|Promise<void>)=>void}){
 const pending:Promise<unknown>[]=[];(globalThis as Data).__sourceOverloadWait=pending;
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 let hook:(op:Operation)=>Promise<void>=async()=>{};let afterBatch:()=>Promise<void>=async()=>{};const seen:Operation[]=[];
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>{const op={sql,values,method:'first' as const};seen.push(op);await hook(op);return sqlite.prepare(sql).get(...values)??null;},all:async()=>{const op={sql,values,method:'all' as const};seen.push(op);await hook(op);return {results:sqlite.prepare(sql).all(...values)};},run:async()=>{const op={sql,values,method:'run' as const};seen.push(op);await hook(op);return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 env.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');let result;try{result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');}catch(error){sqlite.exec('ROLLBACK');throw error;}await afterBatch();return result;}};
 const captures=new Map<string,string>();env.BUCKET={put:async(key:string,value:string)=>{captures.set(key,value);},delete:async(keys:string|string[])=>{for(const key of Array.isArray(keys)?keys:[keys])captures.delete(key);},list:async({prefix}:{prefix:string})=>({objects:[...captures.keys()].filter(key=>key.startsWith(prefix)).map(key=>({key})),truncated:false})};
 const previousFetch=globalThis.fetch;let providerFailure=false;
 globalThis.fetch=(async(input)=>{const url=new URL(String(input));assert.equal(url.hostname,'api.github.com','all provider calls are mocked');if(providerFailure)return Response.json({message:'fixture outage'},{status:503});if(/\/commits\/main$/.test(url.pathname))return Response.json({sha:'0123456789abcdef0123456789abcdef01234567'});if(url.pathname.includes('/contents/README.md'))return new Response('fixture readme');return Response.json({default_branch:'main',description:'fixture repository'});}) as typeof fetch;
 sqlite.prepare("INSERT INTO keys VALUES ('owner','owner',0)").run();
 const insert=(id:string,data:Data,owner='owner',kind='source')=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,owner,kind,JSON.stringify(data));
 const source=(id:string,owner='owner')=>insert(id,{provider:'github',repo:`fixture/${id}`,title:id,status:'ready',accessStatus:'available',revision:1,content:'saved evidence',selection:{includeIssues:false,includePulls:false,includeReleases:false}},owner);
 const row=(id:string)=>sqlite.prepare('SELECT * FROM records WHERE id=?').get(id);
 t.after(async()=>{while(pending.length)await Promise.allSettled(pending.splice(0));globalThis.fetch=previousFetch;delete env.DB;delete env.BUCKET;sqlite.close();});
 return {sqlite,seen,captures,insert,source,row,hook:(fn:(op:Operation)=>Promise<void>)=>{hook=fn;},afterBatch:(fn:()=>Promise<void>)=>{afterBatch=fn;},failProvider:(value:boolean)=>{providerFailure=value;}};
}
const overload=()=>new Error('D1 DB is overloaded. Too many resources consumed within a 10 second window');
const isSourceGet=(op:Operation,id:string)=>op.method==='first'&&op.sql==='SELECT * FROM records WHERE owner=? AND kind=? AND id=?'&&op.values[1]==='source'&&op.values[2]===id;
const signedTick=async()=>POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(env.SCHEDULER_SECRET) as Record<string,string>,body:'{}'}));

for(const mode of ['direct','automatic','interactive'] as const)for(const stage of ['initial-get','settings','document-save','failure-cleanup'] as const)test(`${mode}: one-shot D1 overload during ${stage} preserves identity, source and retry`,async t=>{
 const f=fixture(t);f.source('one');f.source('foreign','other');const before=f.row('one'),foreign=f.row('foreign');const boom=overload();let fired=false,gets=0;f.failProvider(stage==='failure-cleanup');
 f.hook(async op=>{if(isSourceGet(op,'one'))gets++;const match=stage==='initial-get'?isSourceGet(op,'one')&&gets===1:stage==='settings'?op.method==='first'&&op.sql==='SELECT value FROM keys WHERE key=?'&&op.values[0]==='settings:owner':stage==='document-save'?op.method==='run'&&op.sql.startsWith("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source'"):isSourceGet(op,'one')&&gets===2;if(!fired&&match){fired=true;throw boom;}});
 const run=()=>mode==='direct'?syncSource('owner','one',{automatic:true}):syncAllSources('owner',undefined,{automatic:mode==='automatic'});
 await assert.rejects(run(),error=>error===boom,'the original D1 error escapes');assert.equal(fired,true);assert.deepEqual(f.row('one'),before,'no failure-path status mutation');assert.deepEqual(f.row('foreign'),foreign);assert.equal(f.captures.size,stage==='document-save'?1:0,'a batch rejection has an uncertain commit outcome');
 f.failProvider(false);const retry=await run();if(mode!=='direct')assert.equal((retry as Awaited<ReturnType<typeof syncAllSources>>).synced,1);assert.equal(JSON.parse(String(f.row('one')!.data)).status,'ready');assert.equal(JSON.parse(String(f.row('one')!.data)).revision,2);
});

test('interactive workers stop claiming after overload, prefer it over ordinary failures, and drain all started work',async t=>{
 const f=fixture(t);for(const id of ['a','b','c','d','e','f','g','h','i','j'])f.source(id);const boom=overload();const gates={a:deferred(),b:deferred(),c:deferred(),d:deferred()};const entered={a:deferred(),b:deferred(),c:deferred(),d:deferred()};t.after(()=>Object.values(gates).forEach(g=>g.resolve()));const starts:string[]=[];let failed=false;
 f.failProvider(true);f.hook(async op=>{if(op.method!=='first'||op.values[1]!=='source'||!op.sql.startsWith('SELECT * FROM records'))return;const id=String(op.values[2]);if(!Object.hasOwn(gates,id)||starts.includes(id))return;starts.push(id);entered[id as keyof typeof entered].resolve();await gates[id as keyof typeof gates].promise;if(id==='b'){failed=true;throw boom;}});
 let settled=false;const pending=syncAllSources('owner').then(value=>{settled=true;return {value};},error=>{settled=true;return {error};});await Promise.all([entered.a.promise,entered.b.promise,entered.c.promise]);gates.a.resolve();await entered.d.promise;gates.b.resolve();while(!failed)await new Promise<void>(resolve=>setImmediate(resolve));await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(settled,false);assert.deepEqual(starts,['a','b','c','d']);gates.c.resolve();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(settled,false,'the last active worker must settle');gates.d.resolve();const result=await pending;assert.ok('error' in result);assert.equal(result.error,boom);assert.deepEqual(starts,['a','b','c','d']);assert.equal(JSON.parse(String(f.row('a')!.data)).status,'stale','ordinary provider failure keeps its old behavior');assert.deepEqual(f.row('b')!.updated_at,1);
 f.failProvider(false);const retry=await syncAllSources('owner');assert.equal(retry.attempted,10);assert.equal(retry.synced,10);assert.equal(retry.nextCursor,'j');
});

test('ordinary provider errors retain per-source results, counts and cursor',async t=>{
 const f=fixture(t);for(const id of ['a','b','c','d'])f.source(id);f.failProvider(true);const first=await syncAllSources('owner',undefined,{automatic:true});assert.deepEqual({total:first.total,attempted:first.attempted,synced:first.synced,failed:first.failed,remaining:first.remaining,hasMore:first.hasMore,nextCursor:first.nextCursor},{total:4,attempted:3,synced:0,failed:3,remaining:1,hasMore:true,nextCursor:'c'});assert.ok(first.results.every(r=>!r.ok));assert.equal(JSON.parse(String(f.row('a')!.data)).status,'stale');const second=await syncAllSources('owner',first.nextCursor!,{automatic:true});assert.deepEqual(second.results.map(r=>r.id),['d']);
});

test('a shared automatic-read deadline drains every source failure, preserves snapshots and advances the source cursor fairly',async t=>{
 const f=fixture(t);for(const id of ['a','b','c','d'])f.source(id);const before=Object.fromEntries(['a','b','c'].map(id=>[id,JSON.parse(String(f.row(id)!.data))]));const controller=new AbortController();const entered={a:deferred(),b:deferred(),c:deferred()};let delayed=true;
 globalThis.fetch=(async(input,init)=>{const url=new URL(String(input));assert.equal(url.hostname,'api.github.com');const id=/^\/repos\/fixture\/([a-z])(?:\/|$)/.exec(url.pathname)?.[1];if(delayed&&id&&Object.hasOwn(entered,id)){entered[id as keyof typeof entered].resolve();return await new Promise<Response>((_resolve,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));}if(/\/commits\/main$/.test(url.pathname))return Response.json({sha:'0123456789abcdef0123456789abcdef01234567'});if(url.pathname.includes('/contents/README.md'))return new Response('fixture readme');return Response.json({default_branch:'main',description:'fixture repository'});}) as typeof fetch;
 const pending=syncAllSources('owner',undefined,{automatic:true,signal:controller.signal});await Promise.all(Object.values(entered).map(g=>g.promise));controller.abort();const timedOut=await pending;
 assert.deepEqual({attempted:timedOut.attempted,synced:timedOut.synced,failed:timedOut.failed,remaining:timedOut.remaining,hasMore:timedOut.hasMore,nextCursor:timedOut.nextCursor},{attempted:3,synced:0,failed:3,remaining:1,hasMore:true,nextCursor:'c'});
 for(const id of ['a','b','c']){const source=JSON.parse(String(f.row(id)!.data));assert.equal(source.status,'stale');assert.equal(source.accessStatus,'available');assert.equal(source.revision,before[id].revision);assert.equal(source.content,before[id].content);}
 delayed=false;const tail=await syncAllSources('owner',timedOut.nextCursor!,{automatic:true});assert.deepEqual(tail.results.map(result=>result.id),['d']);assert.equal(tail.synced,1);const retry=await syncAllSources('owner',undefined,{automatic:true});assert.deepEqual(retry.results.map(result=>result.id),['a','b','c']);assert.equal(retry.synced,3,'the timed-out sources are retried only after the queue reaches its valid next cursor');
});

test('a provider fixture that finishes after the shared deadline cannot replace the last verified snapshot',async t=>{
 const f=fixture(t);f.source('one');const controller=new AbortController(),original=globalThis.fetch;
 const before=JSON.parse(String(f.row('one')!.data)) as Data;
 let aborted=false;
 globalThis.fetch=async(input,init)=>{
  const response=await original(input,init);
  if(new URL(String(input)).pathname.includes('/contents/README.md')){
   aborted=true;
   controller.abort(new DOMException('Source deadline elapsed.','TimeoutError'));
  }
  return response;
 };
 await assert.rejects(syncSource('owner','one',{automatic:true,signal:controller.signal}),error=>error instanceof HttpError&&error.status===502);
 assert.equal(aborted,true);
 const after=JSON.parse(String(f.row('one')!.data)) as Data;
 assert.equal(after.content,before.content);assert.equal(after.revision,before.revision);
 assert.equal(after.accessStatus,before.accessStatus);assert.equal(after.status,'stale');assert.equal(f.captures.size,0);
});

test('signed scheduler holds its lock until all source workers settle, returns 503, skips later work and retries without advancing cursor',async t=>{
 const f=fixture(t);for(const id of ['a','b','c','d'])f.source(id);const before=f.row('a');const boom=overload();const gates={a:deferred(),b:deferred(),c:deferred()};const entered={a:deferred(),b:deferred(),c:deferred()};t.after(()=>Object.values(gates).forEach(g=>g.resolve()));const starts:string[]=[];let fired=false;
 f.sqlite.prepare("INSERT INTO keys VALUES ('automation-sync-cursor:owner','0',1)").run();
 f.hook(async op=>{if(op.method!=='first'||op.values[1]!=='source'||!op.sql.startsWith('SELECT * FROM records'))return;const id=String(op.values[2]);if(!Object.hasOwn(gates,id)||starts.includes(id))return;starts.push(id);entered[id as keyof typeof entered].resolve();await gates[id as keyof typeof gates].promise;if(id==='a'){fired=true;throw boom;}});
 let settled=false;const tick=signedTick().then(response=>{settled=true;return response;});await Promise.all(Object.values(entered).map(g=>g.promise));gates.a.resolve();while(!fired)await new Promise<void>(resolve=>setImmediate(resolve));await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(settled,false);const second=await signedTick();assert.equal(second.status,200);assert.equal((await second.json() as Data).duplicate,true);gates.b.resolve();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(settled,false);gates.c.resolve();const response=await tick;const body=await response.json() as Data;assert.equal(response.status,503);assert.equal(response.headers.get('Retry-After'),'120');assert.deepEqual(body.degraded,{segment:'sources',category:'database_overload',retryAfterMs:120000,skippedRemaining:true});assert.deepEqual(starts,['a','b','c']);assert.deepEqual(f.row('a'),before);assert.equal(f.sqlite.prepare("SELECT value FROM keys WHERE key='automation-sync-cursor:owner'").get()?.value,'0');assert.equal(f.seen.some(op=>isSourceGet(op,'d')),false,'automatic refresh did not start another wave');assert.ok(!f.seen.some(op=>/memory-learning-job|workflow-run|inbox-image-cleanup/.test(op.sql)),'later segments do not run');
 const recovered=await signedTick();assert.equal(recovered.status,200);assert.equal((await recovered.json() as Data).ok,true);assert.equal(f.sqlite.prepare("SELECT value FROM keys WHERE key='automation-sync-cursor:owner'").get()?.value,'c');
});

for(const state of ['forget','revoking'] as const)test(`overload during ${state} cleanup remains retryable and owner fenced`,async t=>{
 const f=fixture(t);const data={provider:'mastodon-account',title:'social',status:state==='revoking'?'revoking':'ready',accessStatus:state==='revoking'?'revoked':'available',revision:2,content:'private',...(state==='forget'?{forgetRequested:true}:{revokedConnectionId:'generation'})};f.insert('social',data);f.insert('derived',{sourceIds:['social']},'owner','memory');f.insert('foreign',{sourceIds:['social']},'other','memory');const foreign=f.row('foreign');const boom=overload();let fired=false;f.hook(async op=>{if(!fired&&op.sql.startsWith('SELECT id,kind,data FROM records WHERE owner=? AND kind NOT IN')){fired=true;throw boom;}});
 await assert.rejects(syncAllSources('owner',undefined,{automatic:true}),error=>error===boom);assert.equal(fired,true);assert.equal(JSON.parse(String(f.row('social')!.data)).status,'revoking');assert.ok(f.row('derived'));assert.deepEqual(f.row('foreign'),foreign);const retry=await syncAllSources('owner',undefined,{automatic:true});assert.equal(retry.attempted,1);assert.equal(f.row('derived'),undefined);assert.deepEqual(f.row('foreign'),foreign);if(state==='forget')assert.equal(f.row('social'),undefined);else assert.equal(JSON.parse(String(f.row('social')!.data)).status,'revoked');
});


test('capture deletion failure does not replace an original D1 overload',async t=>{
 const f=fixture(t);f.source('one');const before=f.row('one'),boom=overload();let fired=false,cleanupAttempted=false;
 env.BUCKET.delete=async()=>{cleanupAttempted=true;throw new Error('fixture bucket unavailable');};
 const prepare=env.DB.prepare;env.DB.prepare=(sql:string)=>{if(!fired&&sql.startsWith("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source'")){fired=true;throw boom;}return prepare(sql);};
 await assert.rejects(syncSource('owner','one',{automatic:true}),error=>error===boom);assert.equal(fired,true);assert.equal(cleanupAttempted,true);assert.deepEqual(f.row('one'),before);assert.equal(f.captures.size,1,'failed bucket deletion leaves its existing cleanup limitation visible');
});

test('a recognized overload that is also an HttpError still trips the scheduler breaker',async t=>{
 const f=fixture(t);f.source('one');const boom=new HttpError(502,'D1 DB is overloaded. Too many resources consumed within a 10 second window');let fired=false;
 f.hook(async op=>{if(!fired&&isSourceGet(op,'one')){fired=true;throw boom;}});
 const response=await signedTick();const body=await response.json() as Data;assert.equal(fired,true);assert.equal(response.status,503);assert.equal(response.headers.get('Retry-After'),'120');assert.equal(body.degraded.segment,'sources');assert.equal(body.degraded.category,'database_overload');
});

const memorySourceRead=(op:Operation)=>op.method==='all'&&op.sql.startsWith("SELECT id FROM records WHERE owner=? AND kind='source-document' AND json_extract(data,'$.sourceId')=?");
const eventWrite=(op:Operation)=>op.method==='run'&&op.sql.includes("'event'")&&op.sql.startsWith('INSERT OR IGNORE INTO records');
const documents=[{id:'fixture-doc',title:'Fixture',url:'https://example.invalid/doc',content:'new evidence',updatedAt:null,metadata:{}}];
function savedParent(f:ReturnType<typeof fixture>,id='one') {return JSON.parse(String(f.row(id)!.data)) as Data;}
function assertLiveCapture(f:ReturnType<typeof fixture>,id='one') {const parent=savedParent(f,id);assert.equal(parent.revision,2);assert.equal(parent.status,'ready');assert.ok(parent.captureKey);assert.equal(f.captures.get(parent.captureKey),parent.content);}

for(const stage of ['enqueue','event'] as const)test(`scheduler propagates postcommit ${stage} overload without leaking details or deleting its live capture`,async t=>{
 const f=fixture(t);f.source('one');const boom=overload();let fired=false;
 f.hook(async op=>{if(!fired&&(stage==='enqueue'?memorySourceRead(op):eventWrite(op))){fired=true;throw boom;}});
 const response=await signedTick(),body=await response.json() as Data;assert.equal(fired,true);assert.equal(response.status,503);assert.equal(response.headers.get('Retry-After'),'120');assert.deepEqual(body.degraded,{segment:'sources',category:'database_overload',retryAfterMs:120000,skippedRemaining:true});assert.ok(!JSON.stringify(body).includes(boom.message));assertLiveCapture(f);assert.ok(!f.seen.some(op=>/memory-learning-job|workflow-run|inbox-image-cleanup/.test(op.sql)),'later work did not start');
});

for(const stage of ['enqueue','event'] as const)test(`ordinary postcommit ${stage} failure remains best effort`,async t=>{
 const f=fixture(t);f.source('one');let fired=false;f.hook(async op=>{if(!fired&&(stage==='enqueue'?memorySourceRead(op):eventWrite(op))){fired=true;throw new Error('fixture temporary failure');}});
 const response=await signedTick();assert.equal(fired,true);assert.equal(response.status,200);assertLiveCapture(f);
});

for(const failure of ['overload','ordinary'] as const)test(`committed batch survives ${failure} during stale-child deletion`,async t=>{
 const f=fixture(t);f.source('one');f.insert('stale-child',{sourceId:'one',parentRevision:1,syncToken:'old'},'owner','source-document');const boom=failure==='overload'?overload():new Error('fixture cleanup outage');let fired=false;
 f.sqlite.function('fixture_fail_stale_delete',()=>{fired=true;throw boom;});
 f.sqlite.exec(`CREATE TEMP TRIGGER fixture_interrupt_stale_child BEFORE DELETE ON records
  WHEN OLD.id='stale-child' AND OLD.owner='owner' AND OLD.kind='source-document'
  BEGIN SELECT fixture_fail_stale_delete(); END;`);
 await assert.rejects(saveSourceDocuments('owner',{id:'one',revision:1},documents,'coverage',undefined,{automatic:true}),error=>error===boom);assert.equal(fired,true);assertLiveCapture(f);assert.ok(f.row('stale-child'));assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='source-document' AND json_extract(data,'$.parentRevision')=2").get()?.n,1);
});

test('definite parent compare-and-set collision rolls back only its capture',async t=>{
 const f=fixture(t);f.source('one');let fired=false;f.captures.set('captures/owner/one/r3/newer.txt','newer');
 f.hook(async op=>{if(!fired&&op.method==='run'&&op.sql.startsWith("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source'")){fired=true;f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',3,'$.content','newer') WHERE id='one'").run();}});
 await assert.rejects(saveSourceDocuments('owner',{id:'one',revision:1},documents,'coverage',undefined,{automatic:true}),error=>error instanceof HttpError&&error.status===409);assert.equal(fired,true);assert.deepEqual([...f.captures.entries()],[['captures/owner/one/r3/newer.txt','newer']]);assert.equal(savedParent(f).revision,3);
});

test('definite pre-batch preparation failure removes its capture',async t=>{
 const f=fixture(t);f.source('one');const boom=new Error('fixture prepare failed');let fired=false;const prepare=env.DB.prepare;env.DB.prepare=(sql:string)=>{if(!fired&&sql.startsWith("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source'")){fired=true;throw boom;}return prepare(sql);};
 await assert.rejects(saveSourceDocuments('owner',{id:'one',revision:1},documents,'coverage',undefined,{automatic:true}),error=>error===boom);assert.equal(fired,true);assert.equal(f.captures.size,0);assert.equal(savedParent(f).revision,1);
});

test('a lost batch response after durable commit retains the parent capture and original overload',async t=>{
 const f=fixture(t);f.source('one');const boom=overload();let fired=false,operationsAtFailure=0;f.afterBatch(async()=>{if(!fired){fired=true;operationsAtFailure=f.seen.length;throw boom;}});
 await assert.rejects(syncSource('owner','one',{automatic:true}),error=>error===boom);assert.equal(fired,true);assertLiveCapture(f);assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='source-document'").get()?.n,1);assert.equal(f.seen.length,operationsAtFailure,'no database operation after the batch overload');
});

test('overload in the post-upload fence cleans the definite pre-batch capture without further D1 queries',async t=>{
 const f=fixture(t);f.source('one');const before=f.row('one'),boom=overload();let gets=0,operationsAtFailure=0;f.hook(async op=>{if(isSourceGet(op,'one')&&++gets===3){operationsAtFailure=f.seen.length;throw boom;}});
 await assert.rejects(syncSource('owner','one',{automatic:true}),error=>error===boom);assert.equal(gets,3);assert.equal(f.seen.length,operationsAtFailure);assert.equal(f.captures.size,0);assert.deepEqual(f.row('one'),before);
});

test('missing parent batch metadata leaves the commit outcome uncertain',async t=>{
 const f=fixture(t);f.source('one');const batch=env.DB.batch;env.DB.batch=async(statements:Statement[])=>{const result=await batch(statements);result[0]={};return result;};
 await assert.rejects(saveSourceDocuments('owner',{id:'one',revision:1},documents,'coverage',undefined,{automatic:true}),error=>error instanceof HttpError&&error.status===409);assertLiveCapture(f);
});

for(const action of ['forget','revocation'] as const)test(`a retained capture from an uncertain rolled-back batch is removed by ${action}`,async t=>{
 const f=fixture(t);f.source('one');const boom=overload();let fired=false;f.hook(async op=>{if(!fired&&op.method==='run'&&op.sql.startsWith("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source'")){fired=true;throw boom;}});
 await assert.rejects(syncSource('owner','one',{automatic:true}),error=>error===boom);assert.equal(fired,true);assert.equal(f.captures.size,1);assert.equal(savedParent(f).revision,1);f.hook(async()=>{});
 if(action==='forget')await forgetSource('owner','one');else await invalidateSource('owner','one','fixture revoked',null,1);
 assert.equal(f.captures.size,0);assert.equal(action==='forget'?f.row('one'):savedParent(f).status,action==='forget'?undefined:'revoked');
});

for(const action of ['forget','revocation'] as const)test(`${action} during an ambiguous committed batch does not regenerate deleted captures`,async t=>{
 const f=fixture(t);f.source('one');const boom=overload(),entered=deferred(),gate=deferred();t.after(()=>gate.resolve());let fired=false;f.afterBatch(async()=>{if(!fired){fired=true;entered.resolve();await gate.promise;throw boom;}});
 const pending=syncSource('owner','one',{automatic:true}).then(()=>null,error=>error);await entered.promise;assertLiveCapture(f);
 if(action==='forget')await forgetSource('owner','one');else await invalidateSource('owner','one','fixture revoked',null,2);
 assert.equal(f.captures.size,0);gate.resolve();assert.equal(await pending,boom);assert.equal(f.captures.size,0);assert.equal(action==='forget'?f.row('one'):savedParent(f).status,action==='forget'?undefined:'revoked');
});

for(const action of ['forget','revocation'] as const)test(`${action} while the capture upload is in flight leaves no late orphan`,async t=>{
 const f=fixture(t);f.source('one');const entered=deferred(),gate=deferred();t.after(()=>gate.resolve());const put=env.BUCKET.put;env.BUCKET.put=async(key:string,value:string)=>{entered.resolve();await gate.promise;await put(key,value);};
 const pending=syncSource('owner','one',{automatic:true}).then(()=>null,error=>error);await entered.promise;
 if(action==='forget')await forgetSource('owner','one');else await invalidateSource('owner','one','fixture revoked',null,1);
 gate.resolve();const error=await pending;assert.ok(error instanceof HttpError);assert.equal(error.status,409);assert.equal(f.captures.size,0);assert.equal(action==='forget'?f.row('one'):savedParent(f).status,action==='forget'?undefined:'revoked');
});

for(const action of ['forget','revocation'] as const)test(`${action} during upload fences a later ambiguous batch and removes the late object`,async t=>{
 const f=fixture(t);f.source('one');const entered=deferred(),gate=deferred(),boom=overload();t.after(()=>gate.resolve());const put=env.BUCKET.put;env.BUCKET.put=async(key:string,value:string)=>{entered.resolve();await gate.promise;await put(key,value);};
 const pending=syncSource('owner','one',{automatic:true}).then(()=>null,error=>error);await entered.promise;
 if(action==='forget')await forgetSource('owner','one');else await invalidateSource('owner','one','fixture revoked',null,1);
 let dispatched=false;f.afterBatch(async()=>{dispatched=true;throw boom;});gate.resolve();const error=await pending;
 assert.ok(error instanceof HttpError);assert.equal(error.status,409);assert.equal(dispatched,false,'the vanished or revoked source is fenced before batch dispatch');assert.equal(f.captures.size,0);assert.equal(action==='forget'?f.row('one'):savedParent(f).status,action==='forget'?undefined:'revoked');
});

for(const failure of ['overload','ordinary'] as const)test(`revocation event ${failure} follows telemetry policy after privacy cleanup`,async t=>{
 const f=fixture(t);f.source('one');f.captures.set('captures/owner/one/r1/old.txt','private');const boom=failure==='overload'?overload():new Error('fixture telemetry outage');let fired=false;f.hook(async op=>{if(!fired&&eventWrite(op)){fired=true;throw boom;}});
 if(failure==='overload')await assert.rejects(invalidateSource('owner','one','fixture revoked',null,1),error=>error===boom);else assert.equal(await invalidateSource('owner','one','fixture revoked',null,1),true);
 assert.equal(fired,true);assert.equal(savedParent(f).status,'revoked');assert.equal(f.captures.size,0);
});

test('Forget resumes removal after an overload in revocation event telemetry',async t=>{
 const f=fixture(t);f.source('one');const boom=overload();let fired=false;f.hook(async op=>{if(!fired&&eventWrite(op)){fired=true;throw boom;}});
 await assert.rejects(forgetSource('owner','one'),error=>error===boom);assert.equal(fired,true);assert.equal(savedParent(f).status,'revoked');assert.equal(savedParent(f).forgetRequested,1);
 await assert.rejects(syncSource('owner','one',{automatic:true}),error=>error instanceof HttpError&&error.status===404);assert.equal(f.row('one'),undefined);assert.equal(f.captures.size,0);
});

for(const intent of [true,1] as const)test(`automatic retry removes finalized Forget after event overload with intent ${String(intent)}`,async t=>{
 const f=fixture(t);f.insert('one',{provider:'github',repo:'fixture/one',reference:'private-reference',title:'private title',status:'ready',accessStatus:'available',revision:1,content:'private'});f.insert('derived',{sourceIds:['one'],content:'private'},'owner','memory');f.insert('foreign-source',{provider:'github',status:'ready',content:'other private'},'other');f.insert('foreign-derived',{sourceIds:['one'],content:'other private'},'other','memory');const foreignSource=f.row('foreign-source'),foreignDerived=f.row('foreign-derived');
 f.captures.set('captures/owner/one/r1/old.txt','private');f.captures.set('captures/other/foreign-source/r1/old.txt','other private');let providerCalls=0;globalThis.fetch=(async()=>{providerCalls++;throw new Error('Unexpected provider request');}) as typeof fetch;
 const boom=overload();let fired=false;f.hook(async op=>{if(!fired&&eventWrite(op)){fired=true;throw boom;}});
 await assert.rejects(forgetSource('owner','one'),error=>error===boom);assert.equal(fired,true);assert.ok(eventWrite(f.seen.at(-1)!), 'no further D1 operation follows the overload');assert.equal(savedParent(f).status,'revoked');assert.equal(savedParent(f).forgetRequested,1);assert.equal(f.row('derived'),undefined);assert.deepEqual([...f.captures.keys()],['captures/other/foreign-source/r1/old.txt']);
 const tombstones=f.sqlite.prepare("SELECT key,value FROM keys WHERE key LIKE 'forgotten-source-reference:owner:%'").all();assert.equal(tombstones.length,1);assert.equal(tombstones[0].value,'one');
 if(intent===true)f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.forgetRequested',json('true')) WHERE id='one'").run();
 const retry=await syncAllSources('owner',undefined,{automatic:true});assert.equal(retry.attempted,1);assert.equal(f.row('one'),undefined);assert.deepEqual(f.row('foreign-source'),foreignSource);assert.deepEqual(f.row('foreign-derived'),foreignDerived);assert.deepEqual([...f.captures.keys()],['captures/other/foreign-source/r1/old.txt']);assert.deepEqual(f.sqlite.prepare("SELECT key,value FROM keys WHERE key LIKE 'forgotten-source-reference:owner:%'").all(),tombstones);assert.equal(providerCalls,0);
});

test('automatic retry still cools a finalized revoked source without Forget intent',async t=>{
 const f=fixture(t);f.insert('cooling',{provider:'github',repo:'fixture/cooling',status:'revoked',accessStatus:'revoked',revision:2,syncAttemptAt:Date.now(),content:''});const before=f.row('cooling');let providerCalls=0;globalThis.fetch=(async()=>{providerCalls++;throw new Error('Unexpected provider request');}) as typeof fetch;
 const retry=await syncAllSources('owner',undefined,{automatic:true});assert.equal(retry.attempted,0);assert.deepEqual(f.row('cooling'),before);assert.equal(providerCalls,0);
});

// Historical property for d7c052f2. A single automatic read deadline covers every started worker.
for (const width of [1, 2, 3]) {
 test(`Scheduled source deadline reaches all ${width} active readers`, { timeout: 5000 }, async t => {
  const f = fixture(t);
  const ids = ['a', 'b', 'c'].slice(0, width);
  const tail = width === 3 ? 'tail' : null;
  for (const id of tail ? [...ids, tail] : ids) f.source(id);
  const prior = new Map(ids.map(id => [id, JSON.parse(String(f.row(id)?.data)) as Data]));
  const entered = new Map(ids.map(id => ['/repos/fixture/' + id, deferred()]));
  const controller = new AbortController();
  const release = deferred();
  const seenAbort = new Set<string>();
  const original = globalThis.fetch;
  let firstWave = true;
  globalThis.fetch = async (input, init) => {
   const path = new URL(String(input)).pathname;
   const gate = firstWave ? entered.get(path) : undefined;
   if (gate) {
    gate.resolve();
    await release.promise;
    if (init?.signal?.aborted) seenAbort.add(path);
    init?.signal?.throwIfAborted();
   }
   return original(input, init);
  };
  t.after(() => release.resolve());

  const pending = syncAllSources('owner', undefined, { automatic: true, signal: controller.signal });
  await Promise.all([...entered.values()].map(gate => gate.promise));
  controller.abort(new DOMException('Fixture source read exceeded its deadline', 'TimeoutError'));
  firstWave = false;
  release.resolve();
  const result = await pending;
  assert.deepEqual([result.attempted, result.synced, result.failed, result.remaining], [width, 0, width, tail ? 1 : 0]);
  assert.deepEqual(seenAbort, new Set(entered.keys()));
  assert.equal(f.captures.size, 0);
  for (const [id, before] of prior) {
   const after = JSON.parse(String(f.row(id)?.data)) as Data;
   assert.deepEqual([after.content, after.revision, after.accessStatus, after.status], [before.content, before.revision, before.accessStatus, 'stale']);
  }
  if (tail) {
   const next = await syncAllSources('owner', result.nextCursor ?? undefined, { automatic: true });
   assert.deepEqual(next.results.map(row => row.id), [tail]);
   assert.equal(next.synced, 1);
  }
  const retry = await syncAllSources('owner', undefined, { automatic: true });
  assert.deepEqual(retry.results.map(row => row.id), ids);
  assert.equal(retry.synced, width);
 });
}

for (const automatic of [false,true]) test('Late successful GitHub responses preserve verified evidence (automatic=' + automatic + ')',async t=>{
 const f=fixture(t);f.source('one');f.source('neighbor');
 const controller=new AbortController(),original=globalThis.fetch;
 const before=JSON.parse(String(f.row('one')!.data)) as Data, neighbor=f.row('neighbor');
 let delivered=0;
 globalThis.fetch=async(input,init)=>{
  const response=await original(input,init);
  if(new URL(String(input)).pathname.includes('/contents/README.md')){
   delivered++;
   controller.abort(new DOMException('Fixture source deadline','TimeoutError'));
  }
  return response;
 };
 const result=await Promise.allSettled([syncSource('owner','one',{automatic,signal:controller.signal})]);
 assert.equal(delivered,1);
 assert.equal(result[0].status,'rejected','a transport success after cancellation is not a successful refresh');
 const after=JSON.parse(String(f.row('one')!.data)) as Data;
 assert.equal(after.content,before.content);
 assert.equal(after.revision,before.revision);
 assert.equal(after.accessStatus,before.accessStatus);
 assert.equal(f.captures.size,0);
 assert.deepEqual(f.row('neighbor'),neighbor);
});
