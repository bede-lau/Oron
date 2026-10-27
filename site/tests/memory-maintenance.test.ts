import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const testEnv:Data={};(globalThis as unknown as Data).__oronMemoryMaintTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-memory-maint-test:env',shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url==='oron-memory-maint-test:env')return {format:'module',source:'export const env=globalThis.__oronMemoryMaintTestEnv;',shortCircuit:true};return next(url,context);}});

const index=await import('../lib/oron/memory-index.ts');
const {recallMemoryCandidates}=await import('../lib/oron/memory-recall.ts');
const maint=await import('../lib/oron/memory-maintenance.ts');
const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
const {list}=await import('../lib/oron/store.ts');

type Statement={sql:string;bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
async function fixture(t:{after:(fn:()=>void)=>void},options:{withIndex?:boolean;withCards?:boolean}={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 index.resetMemoryIndexReadiness();
 const migrate=(file:string)=>{for(const stmt of readFileSync(new URL(`../drizzle/${file}`,import.meta.url),'utf8').split('--> statement-breakpoint'))if(stmt.trim())sqlite.exec(stmt);};
 if(options.withIndex!==false)migrate('0003_memory_pilot_index.sql');
 if(options.withCards!==false)migrate('0004_memory_pilot_cards.sql');
 (await import('../lib/oron/evidence-cards.ts')).resetEvidenceCardReadiness();
 const executed:string[]=[];
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({sql,bind:(...bound)=>prepare(sql,bound),first:async()=>{executed.push(sql);return (sqlite.prepare(sql).get(...values) as Data|undefined)??null;},all:async()=>{executed.push(sql);return {results:sqlite.prepare(sql).all(...values) as Data[]};},run:async()=>{executed.push(sql);return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 let beforeBatch:null|(()=>Promise<void>)=null;
 testEnv.DB={prepare,batch:async(statements:Statement[])=>{if(beforeBatch){const hook=beforeBatch;beforeBatch=null;await hook();}sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(/^\s*SELECT/i.test(s.sql)?await s.all():await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 let clock=1000;
 const memory=(id:string,title:string,content:string,extra:Data={})=>{clock++;sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner','memory',JSON.stringify({title,content,origin:'manual',...extra}),clock,clock);return clock;};
 const memoryAt=(id:string,title:string,content:string,ts:number,extra:Data={})=>{sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner','memory',JSON.stringify({title,content,origin:'manual',...extra}),ts,ts);};
 const tombstone=(id:string)=>{clock++;sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(`fence-${id}`,'owner','forget-tombstone',JSON.stringify({targetKind:'memory',targetId:id}),clock,clock);};
 const record=(id:string,kind:string,data:Data)=>{clock++;sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),clock,clock);};
 const touch=(id:string)=>{clock++;sqlite.prepare('UPDATE records SET updated_at=? WHERE id=?').run(clock,id);return clock;};
 const vocab=()=>{sqlite.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.v USING fts5vocab(main,'memory_fts','row')");return sqlite.prepare('SELECT term FROM temp.v').all().map(r=>String(r.term));};
 const rawBlobsContaining=(term:string)=>Number(sqlite.prepare("SELECT count(*) c FROM memory_fts_data WHERE instr(block,CAST(? AS BLOB))>0").get(term)!.c);
 const ftsText=(id:string)=>(sqlite.prepare('SELECT title,body FROM memory_fts WHERE record_id=?').all(id) as Array<{title:string;body:string}>).map(r=>`${r.title}|${r.body}`);
 const ftsRows=(id:string)=>Number(sqlite.prepare('SELECT count(*) c FROM memory_fts WHERE record_id=?').get(id)!.c);
 return {sqlite,executed,memory,memoryAt,tombstone,record,touch,vocab,rawBlobsContaining,ftsRows,ftsText,setBeforeBatch:(fn:()=>Promise<void>)=>{beforeBatch=fn;},db:testEnv.DB as D1Database};
}
const seedMany=(f:Awaited<ReturnType<typeof fixture>>,count:number)=>{for(let i=0;i<count;i++)f.memory(`filler-${i}`,`Filler note ${i}`,`Routine detail number ${i} about groceries, calendar and commute ${i%7}`);};
const touchesIndex=(sql:string)=>/memory_fts|memory_index_meta/.test(sql);

const SCALE=Number(process.env.ORON_PILOT_MAINT_SCALE||5_000);
const ftsCount=(f:Awaited<ReturnType<typeof fixture>>)=>Number(f.sqlite.prepare('SELECT count(*) c FROM memory_fts').get()!.c);
const seedBulk=(f:Awaited<ReturnType<typeof fixture>>,n:number)=>{f.sqlite.exec('BEGIN');const ins=f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');for(let i=0;i<n;i++){const ts=1_000_000+Math.floor(i/700);ins.run(`bulk-${String(i).padStart(6,'0')}`,'owner','memory',JSON.stringify({title:`Fact ${i}`,content:`Detail number ${i} about topic ${i%97} and marker zq${i}`,origin:'manual'}),ts,ts);}f.sqlite.exec('COMMIT');};

const rejectSecureDelete=(f:{db:D1Database})=>{const orig=f.db.prepare.bind(f.db);const stub={bind(){return stub;},first:async()=>{throw new Error('secure-delete unsupported here');},all:async()=>{throw new Error('secure-delete unsupported here');},run:async()=>{throw new Error('secure-delete unsupported here');}};(f.db as unknown as {prepare:(sql:string)=>unknown}).prepare=(sql:string)=>sql.includes("'secure-delete'")?stub:orig(sql);};

test('flags off: tick is a no-op, no maintenance state and no index SQL',async t=>{
 const f=await fixture(t);delete testEnv.ORON_MEMORY_PILOT_RETRIEVAL;seedMany(f,5);
 const run=await maint.memoryMaintenanceTick('owner',f.db);
 assert.equal(run.ran,false);assert.equal(run.state.status,'idle');assert.ok(!f.executed.some(sql=>sql.includes('memory_fts')));
});

test(`drain to completion: ${SCALE} rows queued by a recall turn drain through bounded serviceTick runs, with v140 answers until complete`,async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';seedBulk(f,SCALE);
 const first=await recallMemoryCandidates('owner','marker zq17');
 assert.equal(first.mode,'fts-stale-fallback');assert.equal(first.memories.length,200,'v140 recency answer while backlog incomplete');
 assert.equal((await maint.memoryMaintenanceState('owner',f.db)).status,'queued');
 const started=Date.now();let ticks=0;let state=await maint.memoryMaintenanceState('owner',f.db);
 while(state.status!=='complete'){const run=await maint.memoryMaintenanceTick('owner',f.db);ticks++;assert.ok(run.ran||run.state.status==='complete');assert.ok(run.batches<=maint.MEMORY_MAINTENANCE_LIMITS.maxBatchesPerRun);state=run.state;assert.ok(ticks<200,'must converge');}
 const ms=Date.now()-started;
 assert.equal(ftsCount(f),SCALE);assert.equal(state.progress.indexed,SCALE-index.MEMORY_INDEX_INLINE_CATCHUP);
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,true);
 const after=await recallMemoryCandidates('owner','marker zq17');
 assert.equal(after.mode,'fts');assert.ok(after.memories.some(m=>m.id==='bulk-000017'),'beyond-cap row reachable after drain');
 const idle=await maint.memoryMaintenanceTick('owner',f.db);assert.equal(idle.ran,false,'complete owner is not re-run');
 console.log(`# maintenance drain: rows=${SCALE} ticks=${ticks} batches=${state.progress.indexBatches} wallMs=${ms} indexMs=${state.progress.ms}`);
});

test('interruption and restart: a run cut after two batches re-queues itself, the next run resumes from the cursor without duplicates; a live lease blocks a concurrent runner',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';seedBulk(f,2_600);
 await maint.enqueueMemoryMaintenance('owner',f.db);
 const partial=await maint.runMemoryMaintenance('owner',{db:f.db,maxBatches:2});
 assert.equal(partial.batches,2);assert.equal(partial.state.status,'queued');assert.equal(ftsCount(f),1_000);
 const expected=await maint.enqueueMemoryMaintenance('owner',f.db);assert.equal(expected.status,'queued','enqueue is idempotent while queued');
 // simulate a crashed runner holding a live lease
 const leased={...partial.state,status:'running',lease:{token:'crashed',until:Date.now()+60_000}};f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify(leased),'pilot:memory-maintenance:owner');
 const blocked=await maint.memoryMaintenanceTick('owner',f.db);assert.equal(blocked.ran,false,'live lease blocks a second runner');
 const expiredLease={...leased,lease:{token:'crashed',until:Date.now()-1}};f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify(expiredLease),'pilot:memory-maintenance:owner');
 const resumed=await maint.memoryMaintenanceTick('owner',f.db);
 assert.equal(resumed.ran,true);assert.equal(resumed.state.status,'complete');assert.equal(ftsCount(f),2_600);
 assert.equal(Number(f.sqlite.prepare('SELECT count(DISTINCT record_id) c FROM memory_fts').get()!.c),2_600,'no duplicate index rows after restart');
 assert.equal(resumed.state.runs,2);
});

test('disconnected Telegram owner (no settings row at all) still drains; the lane never reads settings, jobs or sends anything',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';seedMany(f,40);
 await maint.enqueueMemoryMaintenance('owner',f.db);
 const run=await maint.memoryMaintenanceTick('owner',f.db);
 assert.equal(run.state.status,'complete');assert.equal(ftsCount(f),40);
 assert.ok(!f.executed.some(sql=>/settings|kind='job'|job-run|telegram/i.test(sql)),'no settings/job/telegram SQL');
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE kind IN ('job','job-run')").get()!.c),0,'no user-visible job created');
});

test('blocked readiness: the lane records the reason and leaves the index empty instead of populating it',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 rejectSecureDelete(f);
 seedMany(f,5);await maint.enqueueMemoryMaintenance('owner',f.db);
 const run=await maint.memoryMaintenanceTick('owner',f.db);
 assert.equal(run.state.status,'blocked');assert.match(String(run.state.reason),/secure-delete/);assert.equal(ftsCount(f),0);
});

test('lease takeover: a worker whose lease expired mid-run loses its final write; the new owner\'s state stands and the index has no duplicates',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';seedBulk(f,1_200);
 await maint.enqueueMemoryMaintenance('owner',f.db);
 let second:Awaited<ReturnType<typeof maint.runMemoryMaintenance>>|null=null;
 f.setBeforeBatch(async()=>{
  const row=f.sqlite.prepare('SELECT value v FROM keys WHERE key=?').get('pilot:memory-maintenance:owner')!;const state=JSON.parse(String(row.v));
  f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({...state,lease:{...state.lease,until:Date.now()-1}}),'pilot:memory-maintenance:owner');
  second=await maint.runMemoryMaintenance('owner',{db:f.db});
 });
 const first=await maint.runMemoryMaintenance('owner',{db:f.db,maxBatches:1});
 const taken=second as Awaited<ReturnType<typeof maint.runMemoryMaintenance>>|null;assert.ok(taken);assert.equal(taken!.ran,true);assert.equal(taken!.state.status,'complete');
 assert.equal(first.lost,true,'stale worker finish is rejected');assert.equal(first.state.status,'complete');assert.equal(first.state.runs,2);
 assert.equal(Number(f.sqlite.prepare('SELECT count(*) c FROM memory_fts').get()!.c),1_200);assert.equal(Number(f.sqlite.prepare('SELECT count(DISTINCT record_id) c FROM memory_fts').get()!.c),1_200);
});

test('enqueue never clobbers a live claim; two concurrent claims resolve to exactly one runner',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';seedMany(f,20);
 const liveState={...(await maint.memoryMaintenanceState('owner',f.db)),status:'running',lease:{token:'live',until:Date.now()+60_000},runs:1};
 f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('pilot:memory-maintenance:owner',JSON.stringify(liveState),Date.now());
 const after=await maint.enqueueMemoryMaintenance('owner',f.db);
 assert.equal(after.status,'running');assert.equal(after.lease?.token,'live');
 f.sqlite.prepare('DELETE FROM keys').run();
 await maint.enqueueMemoryMaintenance('owner',f.db);
 const [a,b]=await Promise.all([maint.runMemoryMaintenance('owner',{db:f.db}),maint.runMemoryMaintenance('owner',{db:f.db})]);
 assert.equal([a,b].filter(r=>r.ran).length,1,'exactly one claim wins');
 assert.equal((await maint.memoryMaintenanceState('owner',f.db)).status,'complete');
});

test('same-ms edit between page read and batch: the stale snapshot is acknowledged by nothing, the same run re-reads the row and indexes the NEW term; old vocabulary gone',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 seedMany(f,10);f.memory('m','Office','The office is in Reading');
 await maint.enqueueMemoryMaintenance('owner',f.db);
 let batches=0;f.setBeforeBatch(async()=>{batches++;f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','The office is in Slough') WHERE id='m'").run();});
 const first=await maint.memoryMaintenanceTick('owner',f.db);
 assert.equal(first.ran,true);assert.equal(first.state.status,'complete');assert.ok(first.state.progress.indexBatches>=2,'stale snapshot forced a second read');
 assert.deepEqual(f.ftsText('m'),['Office|The office is in Slough']);
 assert.equal((await index.searchMemoryIndex('owner','slough',['memory'],64,f.db)).length,1);assert.ok(!f.vocab().includes('reading'));assert.equal(f.rawBlobsContaining('reading'),0);
 const flagged=await maint.memoryMaintenanceTick('owner',f.db);assert.equal(flagged.ran,true,'the in-run write re-armed the dirty flag');assert.equal(flagged.state.progress.indexed+flagged.state.progress.reconciled,first.state.progress.indexed+first.state.progress.reconciled,'nothing new to index');
 assert.equal((await maint.memoryMaintenanceTick('owner',f.db)).ran,false,'clean owner is not re-run');
});

test('raw edit far below the cursor after completion is discovered by the next tick through the app path (no manual reconcile)',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memoryAt('old','Old','ancient wording',100);seedBulk(f,600);
 await maint.enqueueMemoryMaintenance('owner',f.db);let run=await maint.memoryMaintenanceTick('owner',f.db);while(run.state.status!=='complete')run=await maint.memoryMaintenanceTick('owner',f.db);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','zqbelowcursor') WHERE id='old'").run();
 f.memoryAt('late-low','Late','zqlateinsert',50);
 const wake=await maint.memoryMaintenanceTick('owner',f.db);
 assert.equal(wake.ran,true);assert.equal(wake.state.status,'complete');assert.ok(wake.state.progress.reconciled>=2);
 assert.equal((await index.searchMemoryIndex('owner','zqbelowcursor',['memory'],64,f.db)).length,1);assert.equal((await index.searchMemoryIndex('owner','zqlateinsert',['memory'],64,f.db)).length,1);assert.ok(!f.vocab().includes('ancient'));
});

test('recall wakes the lane when the dirty flag is set, while still serving the current index',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memoryAt('old','Old','ancient wording',100);seedMany(f,5);
 await maint.enqueueMemoryMaintenance('owner',f.db);await maint.memoryMaintenanceTick('owner',f.db);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','zqwake') WHERE id='old'").run();
 const recall=await recallMemoryCandidates('owner','anything');
 assert.equal(recall.mode,'fts');assert.equal((await maint.memoryMaintenanceState('owner',f.db)).status,'queued');
 await maint.memoryMaintenanceTick('owner',f.db);
 assert.equal((await index.searchMemoryIndex('owner','zqwake',['memory'],64,f.db)).length,1);
});
