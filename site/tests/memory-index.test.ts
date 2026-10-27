import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const testEnv:Data={};(globalThis as unknown as Data).__oronMemoryIndexTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-memory-index-test:env',shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url==='oron-memory-index-test:env')return {format:'module',source:'export const env=globalThis.__oronMemoryIndexTestEnv;',shortCircuit:true};return next(url,context);}});

const index=await import('../lib/oron/memory-index.ts');
const {recallMemoryCandidates}=await import('../lib/oron/memory-recall.ts');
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

const rejectSecureDelete=(f:{db:D1Database})=>{const orig=f.db.prepare.bind(f.db);const stub={bind(){return stub;},first:async()=>{throw new Error('secure-delete unsupported here');},all:async()=>{throw new Error('secure-delete unsupported here');},run:async()=>{throw new Error('secure-delete unsupported here');}};(f.db as unknown as {prepare:(sql:string)=>unknown}).prepare=(sql:string)=>sql.includes("'secure-delete'")?stub:orig(sql);};

test('switch off: v140 recency list only, no index SQL at all',async t=>{
 const f=await fixture(t);delete testEnv.ORON_MEMORY_PILOT_RETRIEVAL;
 f.memory('gold','Zephyr allergy','Zephyrine is allergic to kiwi');seedMany(f,250);
 const recall=await recallMemoryCandidates('owner','kiwi allergy');
 assert.equal(recall.mode,'v140');assert.equal(recall.memories.length,200);
 assert.ok(!recall.memories.some(m=>m.id==='gold'),'gold is beyond the 200-row recency cap in v140');
 assert.ok(!f.executed.some(touchesIndex),'no index statement ran');
});

test('fts: beyond-cap memory is found via BM25, rehydrated from the canonical row and fused ahead of recency',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('gold','Zephyr allergy','Zephyrine is allergic to kiwi');seedMany(f,250);
 await index.rebuildMemoryIndex('owner',f.db);
 f.executed.length=0;
 const recall=await recallMemoryCandidates('owner','what is Zephyrine allergic to');
 assert.equal(recall.mode,'fts');assert.equal(recall.indexCandidates,1);assert.equal(recall.hydrated,1);
 assert.equal(recall.memories[0]!.id,'gold');assert.equal(recall.memories[0]!.content,'Zephyrine is allergic to kiwi');
 assert.equal(recall.memories.length,201);
 assert.ok(f.executed.includes('SELECT * FROM records WHERE owner=? AND kind=? AND id=?'),'hydrated through the canonical get-by-id read');
});

test('fts: small backlog is indexed inline, large backlog falls back to v140 and backfills off the critical path',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 seedMany(f,20);await index.rebuildMemoryIndex('owner',f.db);
 f.memory('fresh','Quokka fact','The quokka sanctuary opens in Marlow');
 let recall=await recallMemoryCandidates('owner','quokka sanctuary');
 assert.equal(recall.mode,'fts');assert.equal(recall.memories[0]!.id,'fresh');
 for(let i=0;i<index.MEMORY_INDEX_INLINE_CATCHUP+10;i++)f.memory(`late-${i}`,`Late ${i}`,`late content ${i}`);
 f.memory('fresh2','Wombat fact','The wombat trail starts at Henley');
 const deferred:Promise<unknown>[]=[];
 recall=await recallMemoryCandidates('owner','wombat trail',{waitUntil:work=>{deferred.push(work);}});
 assert.equal(recall.mode,'fts-stale-fallback');assert.equal(deferred.length,1);
 await Promise.all(deferred);
 recall=await recallMemoryCandidates('owner','wombat trail');
 assert.equal(recall.mode,'fts');assert.equal(recall.memories[0]!.id,'fresh2');
});

test('fts: missing index table falls back to v140 and forget still works without the index',async t=>{
 const f=await fixture(t,{withIndex:false});testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('a','Alpha','alpha content');
 const recall=await recallMemoryCandidates('owner','alpha');
 assert.equal(recall.mode,'fts-unavailable-fallback');assert.equal(recall.memories.length,1);
 const result=await forgetPrivateRecord('owner','memory','a');
 assert.equal(result.ok,true);assert.equal((await list('owner','memory')).length,0);
});

test('forget removes index rows atomically with the canonical delete; vocabulary and raw blobs no longer carry the term; backfill cannot resurrect it',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('secret','Private','The passphrase hint is zqxunicornbanana');f.memory('other','Other','ordinary note');
 await index.rebuildMemoryIndex('owner',f.db);
 assert.ok(f.vocab().includes('zqxunicornbanana'));
 delete testEnv.ORON_MEMORY_PILOT_RETRIEVAL; // deletion reaches the index even with the retrieval switch off
 await forgetPrivateRecord('owner','memory','secret');
 assert.ok(!f.vocab().includes('zqxunicornbanana'),'term gone from the index vocabulary');
 assert.equal(f.rawBlobsContaining('zqxunicornbanana'),0,'secure-delete removed the bytes from index blobs');
 assert.equal(f.sqlite.prepare("SELECT count(*) c FROM memory_fts WHERE record_id='secret'").get()!.c,0);
 testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 await index.rebuildMemoryIndex('owner',f.db);
 assert.ok(!f.vocab().includes('zqxunicornbanana'));
 assert.deepEqual(await index.searchMemoryIndex('owner','zqxunicornbanana',['memory'],64,f.db),[]);
});

test('revise: the update trigger drops the stale index row immediately (old vocabulary gone), recall catches up inline and finds the new wording',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('m','Office','The office is in Reading');seedMany(f,3);await index.rebuildMemoryIndex('owner',f.db);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','The office is in Slough') WHERE id='m'").run();f.touch('m');
 assert.equal(f.ftsRows('m'),0,'trigger removed the derived row');assert.ok(!f.vocab().includes('reading'));
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,false);
 assert.equal((await index.searchMemoryIndex('owner','office reading',['memory'],64,f.db)).length,0);
 const recall=await recallMemoryCandidates('owner','office slough');
 assert.equal(recall.mode,'fts');assert.equal(recall.indexCandidates,1);assert.equal(recall.memories[0]!.id,'m');
 assert.ok(f.vocab().includes('slough'));assert.ok(!f.vocab().includes('reading'));
});

test('same-millisecond re-revision: content changes without a timestamp change; the new term is retrievable and the old vocabulary is removed',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 seedMany(f,3);f.memory('m','Office','The office is in Reading');await index.rebuildMemoryIndex('owner',f.db);
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,true);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','The office is in Slough') WHERE id='m'").run();
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,false,'dirty at or before the cursor is visible');
 const step=await index.backfillMemoryIndex('owner',32,f.db);
 assert.ok(step.indexed>=1);
 assert.equal((await index.searchMemoryIndex('owner','slough',['memory'],64,f.db)).length,1);
 assert.equal((await index.searchMemoryIndex('owner','reading',['memory'],64,f.db)).length,0);
 assert.ok(!f.vocab().includes('reading'));assert.equal(f.rawBlobsContaining('reading'),0);
});

test('lower-id insert at the cursor timestamp and a raw write far below the cursor are both detected and reconciled',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 for(let i=0;i<5;i++)f.memoryAt(`tie-${i}`,`Tie ${i}`,`tied ${i}`,7000);f.memoryAt('old','Old','ancient wording',100);
 await index.rebuildMemoryIndex('owner',f.db);
 f.memoryAt('tie-#lower','Lower','zqlowerterm',7000);
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,false);
 await index.backfillMemoryIndex('owner',32,f.db);
 assert.equal((await index.searchMemoryIndex('owner','zqlowerterm',['memory'],64,f.db)).length,1);
 // raw content change on a row far below the cursor: trigger drops the row, reconcile restores it
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','zqreconciledterm') WHERE id='old'").run();
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,true,'turn-time freshness only inspects the cursor');
 assert.equal(await index.memoryIndexReconcilePending('owner',f.db),true);
 const sweep=await index.reconcileMemoryIndex('owner',500,f.db);
 assert.equal(sweep.indexed,1);assert.equal(sweep.complete,true);
 assert.equal((await index.searchMemoryIndex('owner','zqreconciledterm',['memory'],64,f.db)).length,1);assert.ok(!f.vocab().includes('ancient'));
});

test('fallback paths are fenced: stale/unready/error recall never returns a fenced memory, and a failing guard returns no memory text',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('secret','Private','zqfencedfallback');seedMany(f,40);
 f.tombstone('secret');
 const stale=await recallMemoryCandidates('owner','anything');
 assert.equal(stale.mode,'fts-stale-fallback');assert.ok(!stale.memories.some(m=>m.id==='secret'));assert.equal(stale.droppedFenced,1);
 rejectSecureDelete(f);index.resetMemoryIndexReadiness();
 const unready=await recallMemoryCandidates('owner','anything');
 assert.equal(unready.mode,'fts-unavailable-fallback');assert.ok(!unready.memories.some(m=>m.id==='secret'));
 const orig=f.db.prepare.bind(f.db);
 (f.db as unknown as {prepare:(sql:string)=>unknown}).prepare=(sql:string)=>{if(sql.includes('forget-tombstone'))throw new Error('guard down');return orig(sql);};
 const broken=await recallMemoryCandidates('owner','anything');
 assert.equal(broken.mode,'fence-guard-failed');assert.equal(broken.memories.length,0);
});

test('query text cannot inject FTS syntax; diacritics fold both ways',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('j','Contact','José Ångström lives in Malmö');await index.rebuildMemoryIndex('owner',f.db);
 for(const query of ['"unterminated','NEAR(a b','a OR 1=1 --','col:term','term*','(((('])await index.searchMemoryIndex('owner',query,['memory'],64,f.db);
 assert.equal((await index.searchMemoryIndex('owner','jose angstrom',['memory'],64,f.db)).length,1);
 assert.equal((await index.searchMemoryIndex('owner','MALMÖ',['memory'],64,f.db)).length,1);
 assert.equal(index.memoryIndexMatchExpression('say "hi" there'),'"say" OR "hi"'); // "there" is a knowledge stop word
});

test('migration 0003 matches the schema the code expects',()=>{
 const migration=readFileSync(new URL('../drizzle/0003_memory_pilot_index.sql',import.meta.url),'utf8').split('--> statement-breakpoint').map(s=>s.trim().replace(/;$/,''));
 assert.deepEqual(migration,index.MEMORY_INDEX_SCHEMA_SQL);
});

test('keyset cursor: >500 rows sharing one timestamp index completely, and a later same-timestamp row is still detected as pending',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 for(let i=0;i<600;i++)f.memoryAt(`tie-${String(i).padStart(3,'0')}`,`Tie ${i}`,`tied content ${i}`,5000);
 f.memory('after','After','later row');
 let steps=0;for(;;){const step=await index.backfillMemoryIndex('owner',index.MEMORY_INDEX_BACKFILL_BATCH,f.db);steps++;if(step.complete)break;assert.ok(steps<10,'cursor must advance through tied timestamps');}
 assert.equal(Number(f.sqlite.prepare('SELECT count(*) c FROM memory_fts').get()!.c),601);assert.equal(steps,4);
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,true);
 f.memoryAt('tie-zzz','Tie late','tied content late',5000);
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,false,'same-timestamp row with a greater id is pending');
 await index.backfillMemoryIndex('owner',index.MEMORY_INDEX_BACKFILL_BATCH,f.db);
 assert.equal(f.ftsRows('tie-zzz'),1);assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,true);
});

test('concurrent re-revision between page read and batch: old revision is not indexed, new revision is caught up, one index row per record',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 seedMany(f,5);await index.rebuildMemoryIndex('owner',f.db);
 f.memory('m','Office','The office is in Reading');
 f.setBeforeBatch(async()=>{f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','The office is in Slough') WHERE id='m'").run();f.touch('m');});
 await index.backfillMemoryIndex('owner',32,f.db);
 assert.equal(f.ftsRows('m'),0,'stale page row contributes nothing');
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,false);
 await index.backfillMemoryIndex('owner',32,f.db);
 assert.equal(f.ftsRows('m'),1);
 const [candidate]=await index.searchMemoryIndex('owner','office slough',['memory'],64,f.db);
 assert.equal(candidate!.revision,Number(f.sqlite.prepare("SELECT updated_at u FROM records WHERE id='m'").get()!.u));
 assert.ok(!f.vocab().includes('reading'));
});

test('fence before delete: a fenced memory, and a memory whose ancestry is fenced, are never copied into the index',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('secret','Private','passphrase zqxfencedterm');f.memory('derived','Derived','zqxderivedterm summary',{memoryIds:['secret']});f.memory('plain','Plain','ordinary');
 f.tombstone('secret'); // fence published, canonical delete not yet run
 await index.backfillMemoryIndex('owner',32,f.db);
 assert.deepEqual(f.ftsText('secret'),['|']);assert.deepEqual(f.ftsText('derived'),['|']);assert.equal(f.ftsRows('plain'),1);
 assert.ok(!f.vocab().includes('zqxfencedterm'));assert.ok(!f.vocab().includes('zqxderivedterm'));
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,true,'fenced rows are skipped, not retried forever');
});

test('fence after index: recall drops fenced candidates with the real guard before they reach selection',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('secret','Private','passphrase zqxlateterm');seedMany(f,3);await index.rebuildMemoryIndex('owner',f.db);
 f.tombstone('secret');
 const recall=await recallMemoryCandidates('owner','zqxlateterm passphrase');
 assert.equal(recall.mode,'fts');assert.equal(recall.droppedFenced,1);assert.ok(!recall.memories.some(m=>m.id==='secret'));
});

test('rebuild during an in-flight backfill: the old generation batch is a no-op and the cursor never regresses',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 seedMany(f,5);await index.rebuildMemoryIndex('owner',f.db);
 f.memory('late','Late','late content');
 f.setBeforeBatch(async()=>{await index.rebuildMemoryIndex('owner',f.db);});
 await index.backfillMemoryIndex('owner',32,f.db);
 const meta=f.sqlite.prepare('SELECT generation g, cursor_id c FROM memory_index_meta').get()!;
 assert.equal(meta.g,2);assert.equal(meta.c,'late');
 assert.equal(f.ftsRows('late'),1);assert.equal(Number(f.sqlite.prepare('SELECT count(*) c FROM memory_fts').get()!.c),6);
 assert.equal((await index.memoryIndexFreshness('owner',f.db)).fresh,true);
});

test('conversation deletion (flag off) sweeps index rows of the learned memories it deletes',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.record('c1','conversation',{title:'Chat'});
 f.memory('learned','Learned','zqxchatterm from chat',{origin:'auto',learned:{evidence:[{kind:'chat',anchorId:'msg1',conversationId:'c1',quote:'zqxchatterm'}]}});
 f.memory('keep','Keep','unrelated');
 await index.rebuildMemoryIndex('owner',f.db);
 delete testEnv.ORON_MEMORY_PILOT_RETRIEVAL;
 const {conversationStore}=await import('../lib/oron/conversations.ts');
 assert.equal(await conversationStore(f.db).remove('owner','c1'),true);
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE id='learned'").get()!.c),0,'v140 path deleted the learned memory');
 assert.equal(f.ftsRows('learned'),0);assert.equal(f.ftsRows('keep'),1);assert.ok(!f.vocab().includes('zqxchatterm'));
});

test('source revocation (flag off) sweeps index rows of dependent memories and wiki',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.record('s1','source',{provider:'manual',title:'Doc',content:'x',status:'ready'});
 f.memory('dep','Dependent','zqxsourceterm from doc',{sourceIds:['s1']});f.memory('keep','Keep','unrelated');
 await index.rebuildMemoryIndex('owner',f.db);
 delete testEnv.ORON_MEMORY_PILOT_RETRIEVAL;
 const {invalidateSource}=await import('../lib/oron/sources.ts');
 await invalidateSource('owner','s1');
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE id='dep'").get()!.c),0);
 assert.equal(f.ftsRows('dep'),0);assert.equal(f.ftsRows('keep'),1);assert.ok(!f.vocab().includes('zqxsourceterm'));
});

test('readiness: when secure-delete is rejected the index stays disabled with a recorded reason, nothing is indexed and v140 is served',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 rejectSecureDelete(f);
 seedMany(f,3);
 const step=await index.backfillMemoryIndex('owner',32,f.db);
 assert.equal(step.indexed,0);assert.match(String(step.blocked),/secure-delete/);
 assert.equal(Number(f.sqlite.prepare('SELECT count(*) c FROM memory_fts').get()!.c),0);
 const recall=await recallMemoryCandidates('owner','anything');
 assert.equal(recall.mode,'fts-unavailable-fallback');assert.match(String(recall.reason),/secure-delete/);assert.equal(recall.memories.length,3);
 const ready=await index.memoryIndexReadiness(f.db);assert.equal(ready.ready,false);
 const probes=f.executed.filter(sql=>sql.includes("'secure-delete'")).length;
 await recallMemoryCandidates('owner','again');
 assert.equal(f.executed.filter(sql=>sql.includes("'secure-delete'")).length,probes,'probed once per runtime, not per query');
});
