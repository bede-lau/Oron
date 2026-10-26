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

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void},options:{withIndex?:boolean}={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 if(options.withIndex!==false)for(const sql of index.MEMORY_INDEX_SCHEMA_SQL)sqlite.exec(sql);
 const executed:string[]=[];
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>{executed.push(sql);return (sqlite.prepare(sql).get(...values) as Data|undefined)??null;},all:async()=>{executed.push(sql);return {results:sqlite.prepare(sql).all(...values) as Data[]};},run:async()=>{executed.push(sql);return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 testEnv.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 let clock=1000;
 const memory=(id:string,title:string,content:string,extra:Data={})=>{clock++;sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner','memory',JSON.stringify({title,content,origin:'manual',...extra}),clock,clock);return clock;};
 const touch=(id:string)=>{clock++;sqlite.prepare('UPDATE records SET updated_at=? WHERE id=?').run(clock,id);return clock;};
 const vocab=()=>{sqlite.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.v USING fts5vocab(main,'memory_fts','row')");return sqlite.prepare('SELECT term FROM temp.v').all().map(r=>String(r.term));};
 const rawBlobsContaining=(term:string)=>Number(sqlite.prepare("SELECT count(*) c FROM memory_fts_data WHERE instr(block,CAST(? AS BLOB))>0").get(term)!.c);
 return {sqlite,executed,memory,touch,vocab,rawBlobsContaining,db:testEnv.DB as D1Database};
}
const seedMany=(f:ReturnType<typeof fixture>,count:number)=>{for(let i=0;i<count;i++)f.memory(`filler-${i}`,`Filler note ${i}`,`Routine detail number ${i} about groceries, calendar and commute ${i%7}`);};
const touchesIndex=(sql:string)=>/memory_fts|memory_index_meta/.test(sql);

test('switch off: v140 recency list only, no index SQL at all',async t=>{
 const f=fixture(t);delete testEnv.ORON_MEMORY_PILOT_RETRIEVAL;
 f.memory('gold','Zephyr allergy','Zephyrine is allergic to kiwi');seedMany(f,250);
 const recall=await recallMemoryCandidates('owner','kiwi allergy');
 assert.equal(recall.mode,'v140');assert.equal(recall.memories.length,200);
 assert.ok(!recall.memories.some(m=>m.id==='gold'),'gold is beyond the 200-row recency cap in v140');
 assert.ok(!f.executed.some(touchesIndex),'no index statement ran');
});

test('fts: beyond-cap memory is found via BM25, rehydrated from the canonical row and fused ahead of recency',async t=>{
 const f=fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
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
 const f=fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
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
 const f=fixture(t,{withIndex:false});testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('a','Alpha','alpha content');
 const recall=await recallMemoryCandidates('owner','alpha');
 assert.equal(recall.mode,'fts-unavailable-fallback');assert.equal(recall.memories.length,1);
 const result=await forgetPrivateRecord('owner','memory','a');
 assert.equal(result.ok,true);assert.equal((await list('owner','memory')).length,0);
});

test('forget removes index rows atomically with the canonical delete; vocabulary and raw blobs no longer carry the term; backfill cannot resurrect it',async t=>{
 const f=fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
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

test('revise: a re-revised row is dropped at hydration until re-indexed, and the old wording leaves the vocabulary',async t=>{
 const f=fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
 f.memory('m','Office','The office is in Reading');seedMany(f,3);await index.rebuildMemoryIndex('owner',f.db);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','The office is in Slough') WHERE id='m'").run();f.touch('m');
 const candidates=await index.searchMemoryIndex('owner','office reading',['memory'],64,f.db);
 assert.equal(candidates.length,1);
 // Direct hydration with the stale index row drops it; the recall path catches up the backlog first.
 const stale=await recallMemoryCandidates('owner','office reading',{hydrate:async(owner,kind,id)=>{const row=await (await import('../lib/oron/store.ts')).get(owner,kind,id);return row;}});
 assert.equal(stale.mode,'fts');
 assert.ok(!f.vocab().includes('reading'));assert.ok(f.vocab().includes('slough'));
 assert.equal(stale.memories[0]!.content,'The office is in Slough');
});

test('query text cannot inject FTS syntax; diacritics fold both ways',async t=>{
 const f=fixture(t);testEnv.ORON_MEMORY_PILOT_RETRIEVAL='fts';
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
