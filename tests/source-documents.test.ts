import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const testEnv:Data={};(globalThis as unknown as Data).__oronDocumentTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){
 if(specifier==='cloudflare:workers')return {url:'oron-documents:env',shortCircuit:true};
 return next(specifier,context);
},load(url,context,next){
 if(url==='oron-documents:env')return {format:'module',source:'export const env=globalThis.__oronDocumentTestEnv;',shortCircuit:true};
 return next(url,context);
}});

const {indexSourceDocuments,loadSourceDocuments}=await import('../lib/oron/source-documents.ts');
const {forgetSource}=await import('../lib/oron/sources.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const hooks:{beforeAll?:(sql:string,values:SQLInputValue[])=>Promise<void>}={};
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>{await hooks.beforeAll?.(sql,values);return {results:sqlite.prepare(sql).all(...values)};},run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 testEnv.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 testEnv.BUCKET={put:async()=>{},delete:async()=>{},list:async()=>({objects:[],truncated:false})};
 const insert=(id:string,kind:string,data:Data,owner='owner')=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,owner,kind,JSON.stringify(data));
 const record=(id:string,owner='owner')=>{const row=sqlite.prepare('SELECT data,created_at,updated_at FROM records WHERE id=? AND owner=?').get(id,owner) as Data|undefined;return row?{...JSON.parse(String(row.data)),id,createdAt:Number(row.created_at),updatedAt:Number(row.updated_at)}:null;};
 return {sqlite,insert,record,hooks};
}
function document(id:string,title:string,url:string,content:string){return {id,title,url,content,updatedAt:null,metadata:{}};}

test('indexes documents beyond the aggregate preview and returns the exact matching document URL',async t=>{
 const {insert,record}=fixture(t);insert('gmail','source',{provider:'gmail',status:'ready',revision:1,content:'old'});
 const source=record('gmail')!;const parentData={...source,content:'a'.repeat(60_000),status:'ready',accessStatus:'available'};
 await indexSourceDocuments({owner:'owner',source,documents:[document('early','Early','https://mail.example/early','a'.repeat(60_000)),document('late','Late receipt','https://mail.example/late','The unique needle arrives after the aggregate preview.')],parentData,syncedAt:10});
 const refreshed=record('gmail')!;const found=await loadSourceDocuments('owner',[refreshed],'needle');
 assert.equal(refreshed.indexedCount,2);assert.equal(refreshed.indexTruncated,false);assert.equal(found.length,1);assert.equal(found[0].url,'https://mail.example/late');assert.match(found[0].content,/unique needle/);assert.equal(found[0].sourceId,'gmail');assert.equal(found[0].parentRevision,2);
});

test('indexed documents retain their capture time and individual partial coverage',async t=>{
 const {sqlite,insert,record}=fixture(t);insert('src','source',{provider:'drive',status:'ready',revision:1});
 const source=record('src')!;
 const documents=[
  document('clipped','Clipped','https://example.com/clipped','needle'+'x'.repeat(60_000)),
  {...document('partial','Partial','https://example.com/partial','needle partial'),metadata:{partial:true}},
  {...document('truncated','Truncated','https://example.com/truncated','needle truncated'),metadata:{truncated:true}},
  document('complete','Complete','https://example.com/complete','needle complete'),
 ];
 await indexSourceDocuments({owner:'owner',source,documents,parentData:{...source,status:'ready',accessStatus:'available'},syncedAt:1234});
 const found=await loadSourceDocuments('owner',[record('src')!],'needle');
 const byTitle=new Map(found.map(item=>[item.title,item]));
 assert.equal(byTitle.get('Clipped')?.content.length,60_000);
 assert.equal(byTitle.get('Clipped')?.partial,true);assert.equal(byTitle.get('Partial')?.partial,true);assert.equal(byTitle.get('Truncated')?.partial,true);
 assert.equal(byTitle.get('Complete')?.partial,false);assert.ok(found.every(item=>item.capturedAt===1234));
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.capturedAt',?) WHERE kind='source-document' AND json_extract(data,'$.title')='Complete'").run('2026-01-02T03:04:05.000Z');
 const withString=await loadSourceDocuments('owner',[record('src')!],'needle');
 assert.equal(withString.find(item=>item.title==='Complete')?.capturedAt,'2026-01-02T03:04:05.000Z');
});

test('revision guards prevent foreign children, cleanup stale versions, and forgetting purges child evidence',async t=>{
 const {sqlite,insert,record}=fixture(t);insert('src','source',{provider:'drive',status:'ready',revision:1,content:'old'});insert('other','source',{provider:'drive',status:'ready',revision:1,content:'other'},'other');
 const source=record('src')!;await indexSourceDocuments({owner:'owner',source,documents:[document('one','One','https://drive.example/one','first private fact')],parentData:{...source,status:'ready',accessStatus:'available'},syncedAt:10});
 const first=record('src')!;await indexSourceDocuments({owner:'owner',source:first,documents:[document('two','Two','https://drive.example/two','second private fact')],parentData:{...first,status:'ready',accessStatus:'available'},syncedAt:20});
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document' AND owner='owner'").get()?.count,1);
 assert.equal((await loadSourceDocuments('other',[record('other','other')!],'private')).length,0);
 const stale=record('src')!;sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',99) WHERE id='src'").run();
 await assert.rejects(indexSourceDocuments({owner:'owner',source:stale,documents:[document('late','Late','https://drive.example/late','must not persist')],parentData:{...stale,status:'ready',accessStatus:'available'},syncedAt:30}),/deleted or access changed/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document' AND owner='owner'").get()?.count,1);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',3) WHERE id='src'").run();
 await forgetSource('owner','src');assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document' AND owner='owner'").get()?.count,0);
});

test('document query batches overlap while preserving ordering, limits and live parent guards',async t=>{
 const {sqlite,insert,record,hooks}=fixture(t);const sources=[];
 const setUpdated=sqlite.prepare('UPDATE records SET updated_at=? WHERE id=?');
 for(let i=0;i<150;i++){
  const id=`src-${i}`;
  insert(id,'source',{status:'ready',accessStatus:'available',revision:1,docSyncToken:'nonce'});
  insert(`doc-${i}`,'source-document',{sourceId:id,parentRevision:1,syncToken:'nonce',title:`Document ${i}`,url:`https://example.com/${i}`,content:'needle'});
  setUpdated.run(i+1,`doc-${i}`);sources.push(record(id)!);
 }
 insert('foreign','source',{status:'ready',revision:1,docSyncToken:'nonce'},'other');
 insert('foreign-doc','source-document',{sourceId:'foreign',parentRevision:1,syncToken:'nonce',title:'Foreign',content:'needle'},'other');
 sources.push(record('foreign','other')!);
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 const bindings:number[]=[];
 hooks.beforeAll=async(sql,values)=>{if(sql.includes('FROM records document JOIN records parent')){bindings.push(values.length);await gate;}};
 const pending=loadSourceDocuments('owner',sources,'needle');
 await new Promise<void>(resolve=>setImmediate(resolve));
 const startedBeforeRelease=bindings.length;
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='src-149'").run();
 sqlite.prepare("DELETE FROM records WHERE id='src-148'").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='src-147'").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.docSyncToken','changed') WHERE id='src-146'").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',1) WHERE id='src-145'").run();
 release();const result=await pending;
 assert.equal(startedBeforeRelease,3);assert.ok(bindings.every(count=>count<100));
 assert.equal(result.length,120);
 assert.deepEqual(result.map(item=>item.sourceId),Array.from({length:120},(_,i)=>`src-${144-i}`));
 assert.ok(result.every(item=>item.parentRevision===1&&item.content==='needle'));
 assert.ok(result.every(item=>item.capturedAt===undefined&&item.partial===undefined));
 hooks.beforeAll=undefined;
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.content',?) WHERE kind='source-document'").run('needle'+'x'.repeat(59_994));
 const large=await loadSourceDocuments('owner',sources,'needle');
 assert.equal(large.length,116);assert.equal(large.reduce((sum,item)=>sum+item.content.length,0),6_960_000);
 assert.deepEqual(large.map(item=>item.sourceId),Array.from({length:116},(_,i)=>`src-${144-i}`));
});
