import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'s'.repeat(40)};(globalThis as unknown as Data).__oronDiagEnv=environment;(globalThis as unknown as Data).__oronDiagUser=null;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-diag:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-diag:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-diag:env')return {format:'module',source:'export const env=globalThis.__oronDiagEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-diag:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronDiagUser;',shortCircuit:true};return next(url,context);}});

const diag=await import('../lib/oron/d1-diagnostic.ts');
const store=await import('../lib/oron/store.ts');
const {GET:ROUTE_GET,DELETE:ROUTE_DELETE}=await import('../app/api/[...path]/route.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:(column?:string)=>Promise<unknown>;all:()=>Promise<unknown>;run:()=>Promise<unknown>;raw:()=>Promise<unknown>};
const BINDING_CANARY='CANARY-BINDING-7f3e2a',LITERAL_CANARY='canary-literal-9b1c',IDENT_CANARY='tbl_canary_55aa';
/** In-memory D1 stand-in that returns D1-shaped meta for run/all and none for first/raw, like the real binding. */
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec(`CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE ${IDENT_CANARY}(id TEXT PRIMARY KEY,v TEXT)`);
 const log:string[]=[];let failNext:Error|null=null;
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({
  bind:(...bound:SQLInputValue[])=>prepare(sql,bound),
  first:async(column?:string)=>{log.push(sql);const row=sqlite.prepare(sql).get(...values) as Record<string,unknown>|undefined;return row?column?row[column]:row:null;},
  all:async()=>{log.push(sql);if(failNext){const e=failNext;failNext=null;throw e;}const results=sqlite.prepare(sql).all(...values);return {results,success:true,meta:{duration:0.5,rows_read:results.length+10,rows_written:0,changes:0}};},
  run:async()=>{log.push(sql);if(failNext){const e=failNext;failNext=null;throw e;}const changes=Number(sqlite.prepare(sql).run(...values).changes);return {success:true,meta:{duration:0.25,rows_read:changes+1,rows_written:changes,changes}};},
  raw:async()=>{log.push(sql);return sqlite.prepare(sql).all(...values).map(r=>Object.values(r as object));},
 });
 const binding={prepare,batch:async(statements:Statement[])=>{const results=[];for(const s of statements)results.push(await s.run());return results;},exec:async(sql:string)=>{log.push(sql);sqlite.exec(sql);return {count:1,duration:0};},dump:async()=>new ArrayBuffer(0),marker:'real-binding'};
 environment.DB=binding;
 diag.resetD1Diagnostic();
 t.after(()=>{delete environment.D1_QUERY_DIAGNOSTIC;delete environment.D1_QUERY_DIAGNOSTIC_UNTIL;diag.resetD1Diagnostic();});
 return {sqlite,binding,log,failNext:(e:Error)=>{failNext=e;}};
}
const allowedStrings=new Set<string>([...diag.D1_VERBS,...diag.D1_TABLES,...diag.D1_STRUCTURES,...diag.D1_KINDS,'unknown','this-isolate','isolate-delta','unlisted-batch',...diag.D1_LOG_SOURCES,'possible','included']);
const keyPattern=new RegExp(`^(?:${diag.D1_VERBS.join('|')}):(?:${diag.D1_TABLES.join('|')}):(?:${diag.D1_STRUCTURES.join('|')}):(?:${diag.D1_KINDS.join('|')}|unknown|-)$`);
function assertOnlyAllowedStrings(value:unknown,path='root'){
 if(typeof value==='string'){assert.ok(allowedStrings.has(value)||keyPattern.test(value)||/^[a-z0-9]{1,8}$/.test(value)&&path.endsWith('isolateId'),`${path} carries a string outside the allowlist: ${JSON.stringify(value)}`);return;}
 if(Array.isArray(value)){value.forEach((item,i)=>assertOnlyAllowedStrings(item,`${path}[${i}]`));return;}
 if(value&&typeof value==='object'){for(const [k,v] of Object.entries(value))assertOnlyAllowedStrings(v,`${path}.${k}`);}
}

test('disabled by default: db() is the binding itself; enabled: a stable proxy whose other members pass through',async t=>{
 const {binding}=fixture(t);
 assert.equal(store.db(),binding,'no wrapper when the flag is unset');
 environment.D1_QUERY_DIAGNOSTIC='off';environment.D1_QUERY_DIAGNOSTIC_UNTIL=new Date(Date.now()+3_600_000).toISOString();assert.equal(store.db(),binding,'only the exact value on enables it');
 delete environment.D1_QUERY_DIAGNOSTIC_UNTIL;environment.D1_QUERY_DIAGNOSTIC='on';assert.equal(store.db(),binding,'the flag alone never enables it: a deadline is required');
 environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL=new Date(Date.now()+3_600_000).toISOString();
 const wrapped=store.db();assert.notEqual(wrapped,binding);assert.equal(store.db(),wrapped,'one wrapper per binding');
 assert.equal((wrapped as unknown as {marker:string}).marker,'real-binding','unknown members reach the binding');
 assert.deepEqual(await (wrapped as unknown as {exec:(s:string)=>Promise<unknown>}).exec('CREATE TABLE t(x)'),{count:1,duration:0},'exec passes through');
});

test('pass-through: results and errors are the very objects the binding produced; the diagnostic issues no statements of its own',async t=>{
 const {binding,log,failNext}=fixture(t);environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL=new Date(Date.now()+3_600_000).toISOString();
 const d=store.db();
 const realRun=await binding.prepare("INSERT INTO keys VALUES ('a','1',1)").run();
 void realRun;
 const insert=d.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('k1',BINDING_CANARY,5);
 const ran=await insert.run();assert.equal(ran.meta.changes,1);
 const all=await d.prepare('SELECT * FROM keys WHERE key=?').bind('k1').all();
 const rawAll=await binding.prepare('SELECT * FROM keys WHERE key=?').bind('k1').all();
 assert.deepEqual(all,rawAll,'identical result shape');
 const first=await d.prepare('SELECT value FROM keys WHERE key=?').bind('k1').first<{value:string}>();
 assert.equal(first?.value,BINDING_CANARY);
 assert.equal(await d.prepare('SELECT value FROM keys WHERE key=?').bind('k1').first('value'),BINDING_CANARY);
 assert.deepEqual(await d.prepare('SELECT value FROM keys WHERE key=?').bind('k1').raw(),[[BINDING_CANARY]]);
 const batch=await d.batch([d.prepare('UPDATE keys SET value=? WHERE key=?').bind('v2','k1'),d.prepare('DELETE FROM keys WHERE key=?').bind('nope')]);
 assert.equal(batch.length,2);assert.equal(batch[0].meta.changes,1);assert.equal(batch[1].meta.changes,0);
 const boom=new Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window');
 failNext(boom);
 await assert.rejects(d.prepare('SELECT * FROM keys').all(),(e:unknown)=>e===boom,'the same error object is rethrown');
 const statementsSeen=log.length;
 const snapshot=diag.snapshotD1Diagnostic(true);
 assert.equal(log.length,statementsSeen,'taking a snapshot issues no statements');
 assert.equal(log.filter(s=>/diagnostic|families/i.test(s)).length,0,'no diagnostic statements reached the binding');
 const failed=snapshot.families.find(f=>f.errors===1);assert.ok(failed,'the failed statement is counted under errors');
 assert.equal(snapshot.totals.calls,8,'run, all, first, first(column), raw, two batch statements, one failed all');
 assert.equal(snapshot.unmeasured.metalessCalls,3,'first/first(column)/raw carry no D1 meta and are reported as unmeasured, not zero');
 assert.equal(snapshot.unmeasured.otherConsumers,'unknown');assert.equal(snapshot.unmeasured.otherIsolates,'unknown');assert.equal(snapshot.scope,'this-isolate');
});

test('privacy: bindings, literals and dynamic identifiers never appear in the snapshot or in the tick log line; only allowlisted enumerations and opaque keys',async t=>{
 fixture(t);environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL=new Date(Date.now()+3_600_000).toISOString();
 const d=store.db();
 await d.prepare(`INSERT INTO ${IDENT_CANARY} (id,v) VALUES (?,?)`).bind('id-1',BINDING_CANARY).run();
 await d.prepare(`SELECT * FROM ${IDENT_CANARY} WHERE v='${LITERAL_CANARY}' AND id=?`).bind(BINDING_CANARY).all();
 await d.prepare("SELECT * FROM records WHERE owner=? AND kind='inbox-draft' AND json_extract(data,'$.status')='queued' LIMIT 3").bind(BINDING_CANARY).all();
 await d.prepare("SELECT * FROM records WHERE owner=? AND kind='made-up-kind'").bind('x').all();
 await d.prepare("SELECT * FROM records WHERE owner=? AND kind='inbox-draft' AND json_extract(data,'$.status')='queued' LIMIT 3").bind('another-owner').all();
 const before=diag.snapshotD1Diagnostic(true);
 await d.prepare('DELETE FROM keys WHERE key=?').bind(BINDING_CANARY).run();
 const after=diag.snapshotD1Diagnostic(true);
 const text=JSON.stringify(after)+JSON.stringify(diag.diffD1Diagnostic(before,after));
 for(const secret of [BINDING_CANARY,LITERAL_CANARY,IDENT_CANARY,'made-up-kind','another-owner','json_extract','SELECT *'])assert.equal(text.includes(secret),false,`${secret} must not appear`);
 assertOnlyAllowedStrings(after);assertOnlyAllowedStrings(diag.diffD1Diagnostic(before,after));
 const draftScan=after.families.find(f=>f.kind==='inbox-draft');assert.ok(draftScan);assert.equal(draftScan.count,2,'same statement text with different bindings is one family');
 assert.equal(draftScan.verb,'SELECT');assert.equal(draftScan.table,'records');
 assert.equal(after.families.find(f=>f.kind==='unknown')?.count,1,'an unlisted kind reports unknown, never the literal');
 assert.equal(after.families.filter(f=>f.table==='unknown').reduce((n,f)=>n+f.count,0),2,'an unlisted table reports unknown, never the identifier');
 assert.equal(draftScan.structure,'owner-kind-json');assert.equal(draftScan.key,'SELECT:records:owner-kind-json:inbox-draft','the key is composed only of allowlisted enumeration values');
 // The kind comes from the outer statement, not from a nested subquery's predicate.
 const recount=diag.familyOf("UPDATE records SET data=json_set(data,'$.messageCount',(SELECT COUNT(*) FROM records m WHERE m.owner=records.owner AND m.kind='message' AND m.data ->> '$.conversationId'=records.id)) WHERE owner=? AND kind='conversation'");
 assert.equal(recount.kind,'conversation');assert.equal(recount.key,'UPDATE:records:owner-kind:conversation');
 assert.equal(diag.familyOf("UPDATE records SET data=json_set(data,'$.title','Conversation'),updated_at=? WHERE owner=? AND kind='conversation' AND id IN (SELECT data ->> '$.conversationId' FROM records WHERE owner=? AND kind='message')").kind,'conversation');
 assert.equal(diag.familyOf("SELECT 1 AS ok WHERE 1=1 AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='forget-tombstone')").kind,null,'a kind that appears only inside a subquery is not attributed to the outer statement');
 assert.equal(Object.keys(diag).some(k=>/cache|fingerprint|hash/i.test(k)),false,'the module exports no SQL-keyed cache or fingerprint');
 const line=diag.diffD1Diagnostic(before,after);
 assert.equal(line.scope,'isolate-delta');assert.equal(line.totals.calls,1);assert.equal(line.top.length,1);assert.equal(line.top[0].verb,'DELETE');assert.equal(line.top[0].table,'keys');
});

test('bounded: families beyond the limit are counted as overflow, never stored; counts stay exact under concurrent interleaving',async t=>{
 fixture(t);environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL=new Date(Date.now()+3_600_000).toISOString();
 const d=store.db();
 // 100 distinct families from the fixed vocabulary (verb x kind); arbitrary SQL variety alone cannot create families.
 for(let i=0;i<50;i++)await d.prepare(`SELECT * FROM records WHERE owner=? AND kind='${diag.D1_KINDS[i]}' AND ${'1=1 AND '.repeat(i)}1=1`).bind('o').all();
 for(let i=0;i<50;i++)await d.prepare(`DELETE FROM records WHERE owner=? AND kind='${diag.D1_KINDS[i]}'`).bind('o').run();
 let snapshot=diag.snapshotD1Diagnostic(true);
 assert.equal(snapshot.families.length,diag.D1_DIAGNOSTIC_LIMITS.maxFamilies);assert.equal(snapshot.overflow,36);
 diag.resetD1Diagnostic();
 for(let i=0;i<30;i++)await d.prepare(`SELECT ${'1,'.repeat(i)}1 AS n FROM keys`).all();
 assert.equal(diag.snapshotD1Diagnostic(true).families.length,1,'thirty different SELECT texts on keys are one allowlisted family');
 diag.resetD1Diagnostic();
 await Promise.all(Array.from({length:60},(_,i)=>i%3===0?d.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(`k${i}`,'v',i).run():i%3===1?d.prepare('SELECT * FROM keys WHERE key=?').bind(`k${i}`).all():d.prepare('SELECT count(*) AS n FROM keys').first()));
 snapshot=diag.snapshotD1Diagnostic(true);
 assert.equal(snapshot.totals.calls,60);assert.equal(snapshot.families.length,3);
 assert.equal(snapshot.families.find(f=>f.verb==='INSERT')?.count,20);assert.equal(snapshot.families.find(f=>f.verb==='INSERT')?.rowsWritten,20);
 assert.equal(snapshot.unmeasured.metalessCalls,20);
 assert.equal(snapshot.families.find(f=>f.verb==='SELECT'&&f.metaless===20)?.rowsRead,0,'metaless families report zero rows only because none were measured; metalessCalls says so');
});

test('owner gate: the inspection route requires the signed-in owner, reports enabled=false when off, and reset clears this isolate',async t=>{
 fixture(t);
 const unauthenticated=await ROUTE_GET(new Request('http://localhost/api/diagnostics/d1'));
 assert.equal(unauthenticated.status,401);
 (globalThis as unknown as Data).__oronDiagUser={userId:'owner',email:'o@example.com'};t.after(()=>{(globalThis as unknown as Data).__oronDiagUser=null;});
 await store.keySet('owner','owner');
 const off=await ROUTE_GET(new Request('http://localhost/api/diagnostics/d1'));
 assert.equal(off.status,200);const offBody=await off.json() as Record<string,unknown>;assert.equal(offBody.enabled,false);
 environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL=new Date(Date.now()+3_600_000).toISOString();
 await store.db().prepare('SELECT * FROM keys').all();
 const on=await ROUTE_GET(new Request('http://localhost/api/diagnostics/d1'));
 const body=await on.json() as ReturnType<typeof diag.snapshotD1Diagnostic>;
 assert.equal(body.enabled,true);assert.ok(body.families.length>=1);assertOnlyAllowedStrings(body);
 const reset=await ROUTE_DELETE(new Request('http://localhost/api/diagnostics/d1',{method:'DELETE'}));
 assert.equal(reset.status,200);
 const cleared=await (await ROUTE_GET(new Request('http://localhost/api/diagnostics/d1'))).json() as ReturnType<typeof diag.snapshotD1Diagnostic>;
 assert.equal(cleared.families.filter(f=>f.verb!=='SELECT'||f.table!=='keys').length,0,'only the reads the route itself made after the reset remain');
});

test('a diagnostics failure can never turn a successful statement into a failure, and no statement text is retained anywhere',async t=>{
 fixture(t);environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL=new Date(Date.now()+3_600_000).toISOString();
 const d=store.db();
 const realNow=performance.now;performance.now=()=>{throw new Error('clock broken');};t.after(()=>{performance.now=realNow;});
 const ran=await d.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('k','v',1).run();
 assert.equal(ran.meta.changes,1,'the statement result is returned although the diagnostic clock throws');
 performance.now=realNow;
 const poison=d.prepare('SELECT * FROM keys');
 const poisonedAll=Object.assign(Object.create(null),{meta:new Proxy({},{get(){throw new Error('meta broken');},has(){throw new Error('meta broken');}})});
 const binding=environment.DB as {prepare:(sql:string)=>unknown};
 const originalPrepare=binding.prepare;binding.prepare=((sql:string)=>({...(originalPrepare(sql) as object),all:async()=>poisonedAll})) as typeof binding.prepare;t.after(()=>{binding.prepare=originalPrepare;});
 void poison;
 const result=await store.db().prepare('SELECT * FROM keys').all();
 assert.equal(result,poisonedAll,'a result whose meta throws on access is still returned untouched');
 binding.prepare=originalPrepare;
 const canary=`SELECT * FROM keys WHERE key='retained-text-canary-${Date.now()}'`;
 await d.prepare(canary).all();
 const everything=JSON.stringify({snapshot:diag.snapshotD1Diagnostic(true),exports:Object.keys(diag)});
 assert.equal(everything.includes('retained-text-canary'),false);
 assert.equal(everything.includes('SELECT * FROM'),false);
});

test('maybeLogD1Delta: separate per-source checkpoints, rate limited, concurrent-safe, never throws, allowlisted content, marked as a non-global isolate delta',async t=>{
 fixture(t);environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL=new Date(Date.now()+3_600_000).toISOString();diag.resetD1LogCheckpoints();t.after(()=>diag.resetD1LogCheckpoints());
 const d=store.db();const lines:string[]=[];const log=(line:string)=>{lines.push(line);};
 const t0=Date.now();
 assert.equal(diag.maybeLogD1Delta('service-inbox',60_000,log,t0),false,'a cold isolate with no statements yet has nothing to emit, and no checkpoint is seeded by an empty call');
 await d.prepare('SELECT * FROM keys').all();
 assert.equal(diag.maybeLogD1Delta('service-inbox',60_000,log,t0+1_000),true,'the first eligible request in a cold isolate emits its delta from the empty baseline');
 assert.equal(lines.length,1);
 await d.prepare('SELECT * FROM keys').all();
 assert.equal(diag.maybeLogD1Delta('service-inbox',60_000,log,t0+30_000),false,'inside the interval nothing is emitted');
 assert.equal(diag.maybeLogD1Delta('service-inbox',60_000,log,t0+61_000),true,'at the interval one line is emitted');
 assert.equal(lines.length,2);
 const line=JSON.parse(lines[0]) as Record<string,unknown>;
 assert.equal(line.source,'service-inbox');assert.equal(line.globalTotal,false);assert.equal(line.scope,'isolate-delta');assert.ok((line.windowMs as number)>=0);
 assert.deepEqual(line.overlaps,{otherSource:'possible',ownerView:'possible',concurrentRequests:'included'});
 assert.equal((line.totals as {calls:number}).calls,1);assertOnlyAllowedStrings(line);
 assert.equal(diag.maybeLogD1Delta('service-inbox',60_000,log,t0+130_000),false,'no statements since the last line: nothing emitted');
 // The scheduler source starts from the empty baseline too, so its first line overlaps everything the inbox source already reported (stated on the line).
 assert.equal(diag.maybeLogD1Delta('scheduler-tick',0,log,t0+130_000),true,'first scheduler call in this isolate emits the whole isolate so far');
 const bySource=lines.map(l=>JSON.parse(l) as {source:string;totals:{calls:number}});
 assert.deepEqual(bySource.map(x=>[x.source,x.totals.calls]),[['service-inbox',1],['service-inbox',1],['scheduler-tick',2]],'counts overlap across sources by design');
 // Isolate recycling: counters and checkpoints vanish together, and the next first request reports only what the new isolate did.
 diag.resetD1Diagnostic();diag.resetD1LogCheckpoints();
 await d.prepare('SELECT * FROM keys').all();
 assert.equal(diag.maybeLogD1Delta('scheduler-tick',0,log,t0+200_000),true);
 assert.equal((JSON.parse(lines[lines.length-1]) as {totals:{calls:number}}).totals.calls,1,'a recycled isolate reports from its own empty baseline');
 // Concurrency: many simultaneous callers at the same instant emit at most one line.
 await d.prepare('SELECT * FROM keys').all();
 const before=lines.length;
 await Promise.all(Array.from({length:25},()=>Promise.resolve().then(()=>diag.maybeLogD1Delta('service-inbox',60_000,log,t0+240_000))));
 assert.equal(lines.length,before+1,'exactly one line for a burst of concurrent calls');
 // Error path: a failing logger never throws out and leaves the checkpoint advanced.
 await d.prepare('SELECT * FROM keys').all();
 assert.equal(diag.maybeLogD1Delta('service-inbox',60_000,()=>{throw new Error('sink broken');},t0+300_000),false);
 assert.equal(diag.maybeLogD1Delta('service-inbox',60_000,log,t0+360_000),false,'the failed line is not re-emitted as a double count');
});

test('fail-closed expiry: unset, malformed, expired and too-distant deadlines are off; expiry mid-request stops recording and logging even for a captured statement; off path unchanged',async t=>{
 const {binding,log}=fixture(t);
 const now=Date.parse('2026-11-08T12:00:00Z');
 const active=(flag:unknown,until:unknown)=>diag.d1DiagnosticActive({D1_QUERY_DIAGNOSTIC:flag,D1_QUERY_DIAGNOSTIC_UNTIL:until},now);
 assert.equal(active('on',undefined),false,'unset deadline');
 assert.equal(active(undefined,'2026-11-08T13:00:00Z'),false,'unset flag');
 for(const bad of ['','tomorrow','2026-11-08','1762603200000','2026-11-08T13:00:00','2026-11-08 13:00:00Z',' 2026-11-08T13:00:00Z',{},13,null])assert.equal(active('on',bad),false,`malformed: ${JSON.stringify(bad)}`);
 // Impossible calendar components that Date.parse would normalize into an instant inside the window must stay malformed.
 const feb={D1_QUERY_DIAGNOSTIC:'on'};const febNow=Date.parse('2026-02-28T23:00:00Z');
 for(const impossible of ['2026-02-29T00:30:00Z','2026-02-30T00:30:00Z','2026-02-28T24:00:00Z','2026-02-28T23:60:00Z','2026-02-28T23:30:60Z','2026-02-00T23:30:00Z','2026-00-28T23:30:00Z','2026-13-01T00:00:00Z','2026-02-28T23:30:00+24:00','2026-02-28T23:30:00+05:60','2026-02-31T00:30:00.5Z']){
  assert.equal(diag.strictIsoInstant(impossible),null,`impossible date is malformed: ${impossible}`);
  assert.equal(diag.d1DiagnosticActive({...feb,D1_QUERY_DIAGNOSTIC_UNTIL:impossible},febNow),false,`impossible date never activates: ${impossible}`);
 }
 assert.equal(diag.d1DiagnosticActive({...feb,D1_QUERY_DIAGNOSTIC_UNTIL:'2026-03-01T00:30:00Z'},febNow),true,'the real calendar neighbour activates');
 assert.equal(diag.d1DiagnosticActive({...feb,D1_QUERY_DIAGNOSTIC_UNTIL:'2028-02-29T00:30:00Z'},Date.parse('2028-02-28T23:00:00Z')),true,'a real leap day activates');
 assert.equal(diag.strictIsoInstant('2026-02-28T23:30:00.5Z'),Date.parse('2026-02-28T23:30:00.500Z'),'fractional seconds are padded, not truncated');
 assert.equal(diag.strictIsoInstant('2026-02-28T18:30:00-05:00'),Date.parse('2026-02-28T23:30:00Z'),'offsets are applied exactly');
 assert.equal(active('on','2026-11-08T11:59:59Z'),false,'expired');
 assert.equal(active('on','2026-11-08T12:00:00Z'),false,'exactly now is expired');
 assert.equal(active('on','2026-11-09T12:00:01Z'),false,'beyond the 24 h maximum window');
 assert.equal(active('on','2026-11-09T12:00:00Z'),true,'exactly the maximum window');
 assert.equal(active('on','2026-11-08T12:00:01Z'),true,'one second ahead');
 assert.equal(active('on','2026-11-08T13:00:00.500+01:00'),true,'offset form');
 // Expiry during operation: the wrapper was handed out and a statement captured before the deadline.
 const realNow=Date.now;let clock=now;Date.now=()=>clock;t.after(()=>{Date.now=realNow;});
 environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL='2026-11-08T12:10:00Z';
 const wrapped=store.db();assert.notEqual(wrapped,binding);
 const captured=wrapped.prepare('SELECT * FROM keys WHERE key=?').bind('k');
 await captured.all();
 assert.equal(diag.snapshotD1Diagnostic(true).totals.calls,1);
 const lines:string[]=[];
 assert.equal(diag.maybeLogD1Delta('service-inbox',0,l=>{lines.push(l);},clock),true,'before the deadline the first eligible request emits');lines.length=0;
 clock=Date.parse('2026-11-08T12:10:00Z');
 const late=await captured.all();
 assert.ok(late&&typeof late==='object'&&'results' in late,'the captured statement still works for the caller');
 assert.equal(diag.snapshotD1Diagnostic(true).totals.calls,1,'nothing is recorded after the deadline, even through a statement captured before it');
 assert.equal(diag.maybeLogD1Delta('service-inbox',0,l=>{lines.push(l);},clock),false);assert.equal(lines.length,0,'nothing is logged after the deadline');
 assert.equal(store.db(),binding,'db() is the raw binding again without a deployment');
 const statementsBefore=log.length;
 await store.db().prepare('SELECT * FROM keys').all();
 assert.equal(log.length,statementsBefore+1,'the off path issues exactly the caller statement');
 assert.equal(diag.snapshotD1Diagnostic(false).totals.calls,1,'still nothing recorded on the off path');
});

test('activation failure falls back to the unchanged path: a throwing deadline getter means off everywhere, and db() is the raw binding',async t=>{
 const {binding}=fixture(t);
 environment.D1_QUERY_DIAGNOSTIC='on';
 Object.defineProperty(environment,'D1_QUERY_DIAGNOSTIC_UNTIL',{configurable:true,get(){throw new Error('env broken');}});
 t.after(()=>{delete (environment as Record<string,unknown>).D1_QUERY_DIAGNOSTIC_UNTIL;});
 assert.equal(diag.d1DiagnosticActive(environment as {D1_QUERY_DIAGNOSTIC?:unknown;D1_QUERY_DIAGNOSTIC_UNTIL?:unknown}),false);
 assert.equal(store.db(),binding);
 const lines:string[]=[];
 await store.db().prepare('SELECT * FROM keys').all();
 assert.equal(diag.maybeLogD1Delta('scheduler-tick',0,l=>{lines.push(l);}),false);assert.equal(lines.length,0);
 assert.equal(diag.snapshotD1Diagnostic(false).totals.calls,0);
});
