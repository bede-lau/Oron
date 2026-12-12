import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';

const testEnv:Data={};(globalThis as unknown as Data).__oronDocumentTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){
 if(specifier==='cloudflare:workers')return {url:'oron-documents:env',shortCircuit:true};
 return next(specifier,context);
},load(url,context,next){
 if(url==='oron-documents:env')return {format:'module',source:'export const env=globalThis.__oronDocumentTestEnv;',shortCircuit:true};
 return next(url,context);
}});

const {indexSourceDocuments,loadSourceDocuments,loadNamedSourceDocuments,loadWikiSourceDocuments}=await import('../lib/oron/source-documents.ts');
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

test('long and multibyte literal search terms work within D1 LIKE pattern limits',async t=>{
 const {sqlite,insert,record}=fixture(t);
 sqlite.function('like',{varargs:true},(pattern)=>{assert.ok(new TextEncoder().encode(String(pattern)).length<=50,'D1 LIKE pattern limit');return 0;});
 const terms=['identifier'+ 'x'.repeat(55),'日'.repeat(20)];
 insert('drive','source',{provider:'drive',status:'ready',revision:1});const source=record('drive')!;
 await indexSourceDocuments({owner:'owner',source,documents:[document('long','Long tokens','https://example.com/long',terms.join(' ')),document('other','Other','https://example.com/other','unrelated')],parentData:{...source,status:'ready',accessStatus:'available'},syncedAt:10});
 for(const term of terms){const found=await loadSourceDocuments('owner',[record('drive')!],term);assert.equal(found.length,1);assert.equal(found[0].documentId,'long');}
});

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

test('wiki evidence loading samples each current source parent and rejects changed indexes',async t=>{
 const {sqlite,insert,record}=fixture(t);const sources=[];
 for(const [sourceId,provider] of [['drive-a','drive'],['notion-b','notion']]){
  insert(sourceId,'source',{provider,status:'ready',revision:1});const source=record(sourceId)!;
  const documents=Array.from({length:10},(_,index)=>document(`${sourceId}-doc-${index}`,`${provider} doc ${index}`,`https://example.com/${sourceId}/${index}`,`${sourceId} body ${index}`.padEnd(6000,'x')));
  await indexSourceDocuments({owner:'owner',source,documents,parentData:{...source,status:'ready',accessStatus:'available'},syncedAt:123});
  sources.push(record(sourceId)!);
 }
 const result=await loadWikiSourceDocuments('owner',sources);
 assert.equal(result.length,16,'eight current documents are available from each parent before later compiler limits');
 assert.equal(result.filter(item=>item.sourceId==='drive-a').length,8);
 assert.equal(result.filter(item=>item.sourceId==='notion-b').length,8);
 assert.ok(result.every(item=>item.parentRevision===2&&item.capturedAt===123));
 assert.ok(result.every(item=>item.content.length===4000&&item.partial===true),'D1 bounds compilation bodies before transferring them into Worker memory and retains the omission marker');
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='drive-a'").run();
 await assert.rejects(loadWikiSourceDocuments('owner',sources),/index changed or expired/);
});

test('source document expiry compares instants across ISO offsets and preserves numeric text',async t=>{
 const {sqlite,insert,record}=fixture(t);
 const now=Date.UTC(2030,0,1,23,45);
 t.mock.method(Date,'now',()=>now);
 sqlite.function('unixepoch',{varargs:true},(...args)=>args.length===1?now/1000:Date.parse(String(args[0]))/1000);
 const values=[['offset','2030-01-01T19:00:00-05:00'],['utc','2030-01-02T00:00:00.000Z'],['numeric',String(now+900_000)]] as const;
 for(const [id,expiresAt] of values){
  insert(id,'source',{provider:'notion',status:'ready',revision:1,docSyncToken:'capture',indexedCount:1,indexTruncated:false,expiresAt});
  insert('doc-'+id,'source-document',{sourceId:id,parentRevision:1,syncToken:'capture',title:'Document '+id,url:'https://www.notion.so/'+id,content:'needle'});
  const source=record(id)!;
  assert.deepEqual((await loadSourceDocuments('owner',[source],'needle')).map(row=>row.id),['doc-'+id],id);
  assert.equal((await loadWikiSourceDocuments('owner',[source])).length,1,id);
  assert.equal((await loadNamedSourceDocuments('owner',[source],{provider:'notion',artifactName:'Document '+id})).status,'resolved',id);
 }
});

test('expired and malformed source deadlines cannot consume the document result limit or return evidence',async t=>{
 const {sqlite,insert,record}=fixture(t);
 const now=Date.UTC(2030,0,1,23,45);
 t.mock.method(Date,'now',()=>now);
 sqlite.function('unixepoch',{varargs:true},(...args)=>args.length===1?now/1000:Date.parse(String(args[0]))/1000);
 const deadlines={expired:'2030-01-02T00:30:00+02:00',invalid:'not a valid expiry timestamp',live:now+60_000};
 for(const [id,expiresAt] of Object.entries(deadlines)){
  insert(id,'source',{status:'ready',revision:1,docSyncToken:'capture',expiresAt});
  const count=id==='expired'?120:1;
  for(let i=0;i<count;i++){
   const doc=`${id}-${i}`;
   insert(doc,'source-document',{sourceId:id,parentRevision:1,syncToken:'capture',title:doc,content:'needle'});
   sqlite.prepare('UPDATE records SET updated_at=? WHERE id=?').run(id==='live'?1:2,doc);
  }
 }
 const sources=Object.keys(deadlines).map(id=>record(id)!);
 assert.deepEqual((await loadSourceDocuments('owner',sources,'needle')).map(row=>row.id),['live-0']);
});

test('wiki evidence rejects a different capture even when the document count still matches',async t=>{
 const {sqlite,insert,record}=fixture(t);
 insert('src','source',{provider:'drive',status:'ready',revision:1});
 const first=record('src')!;
 const index=(source:typeof first,value:string)=>indexSourceDocuments({
  owner:'owner',source,documents:[document(value,'Document','https://example.com/document',value)],
  parentData:source,syncedAt:100,
 });
 await index(first,'original capture');
 const saved=record('src')!;
 await index(saved,'replacement capture');
 const refreshed=record('src')!;
 assert.equal(refreshed.indexedCount,saved.indexedCount);
 await assert.rejects(loadWikiSourceDocuments('owner',[saved]),/index changed or expired/);
 assert.deepEqual((await loadWikiSourceDocuments('owner',[refreshed])).map(row=>row.content),['replacement capture']);

 sqlite.exec("BEGIN; UPDATE records SET data=json_set(data,'$.docSyncToken','repaired') WHERE id='src'; UPDATE records SET data=json_set(data,'$.syncToken','repaired') WHERE kind='source-document'; COMMIT");
 await assert.rejects(loadWikiSourceDocuments('owner',[refreshed]),/index changed or expired/);
 assert.equal((await loadWikiSourceDocuments('owner',[record('src')!])).length,1);
});

test('wiki evidence uses one guarded database read for count and ranking in each group',async t=>{
 const {insert,record,hooks}=fixture(t);
 const sources=[];
 for(let i=0;i<71;i++){
  const sourceId='source-'+i;
  insert(sourceId,'source',{status:'ready',revision:1,docSyncToken:'nonce',indexedCount:1});
  insert('doc-'+i,'source-document',{sourceId,parentRevision:1,syncToken:'nonce',title:'Document',content:'evidence'});
  sources.push(record(sourceId)!);
 }
 let reads=0;
 hooks.beforeAll=async()=>{reads++;};
 const result=await loadWikiSourceDocuments('owner',sources);
 assert.equal(result.length,71);
 assert.equal(reads,2);
});

test('revision guards prevent foreign children, cleanup stale versions, and forgetting purges child evidence',async t=>{
 const {sqlite,insert,record}=fixture(t);insert('src','source',{provider:'drive',status:'ready',revision:1,content:'old'});insert('other','source',{provider:'drive',status:'ready',revision:1,content:'other'},'other');
 const source=record('src')!;await indexSourceDocuments({owner:'owner',source,documents:[document('one','One','https://drive.example/one','first private fact')],parentData:{...source,status:'ready',accessStatus:'available'},syncedAt:10});
 const first=record('src')!;await indexSourceDocuments({owner:'owner',source:first,documents:[document('two','Two','https://drive.example/two','second private fact')],parentData:{...first,status:'ready',accessStatus:'available'},syncedAt:20});
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document' AND owner='owner'").get()?.count,1);
 assert.equal((await loadSourceDocuments('other',[record('other','other')!],'private')).length,0);
 const stale=record('src')!;sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',99) WHERE id='src'").run();
 await assert.rejects(indexSourceDocuments({owner:'owner',source:stale,documents:[document('late','Late','https://drive.example/late','must not persist')],parentData:{...stale,status:'ready',accessStatus:'available'},syncedAt:30}),/Source changed/);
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

test('indexed parent retrieval preserves legacy ID affinity, tied captures and current source guards',async t=>{
 const {sqlite,insert,record,hooks}=fixture(t);
 sqlite.exec("CREATE INDEX records_owner_kind ON records(owner,kind,updated_at)");
 const parent={provider:'notion',status:'ready',revision:4,docSyncToken:'current',indexTruncated:false};
 for (const id of ['1','1.0','01','unrelated']) insert(id,'source',parent);
 for (let i=0;i<140;i++){
  const sourceId=i%3===0 ? 1 : i%3===1 ? '1' : '01';
  insert(`kept-${i}`,'source-document',{sourceId,parentRevision:4,syncToken:'current',title:'Matching',content:'permit'});
 }
 const legacyDocument={sourceId:1,parentRevision:4,syncToken:'current',title:'Matching',content:'permit'};
 insert('real-affinity','source-document',legacyDocument);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.sourceId',CAST(1 AS REAL)) WHERE id='real-affinity'").run();
 insert('stale-generation','source-document',{...legacyDocument,syncToken:'stale'});
 insert('stale-revision','source-document',{...legacyDocument,parentRevision:3});
 insert('foreign-child','source-document',legacyDocument,'other');
 insert('other-source','source-document',{...legacyDocument,sourceId:'unrelated'});
 const filter=[record('1')!,record('01')!,record('1.0')!];
 const ids=()=>loadSourceDocuments('owner',filter,'permit').then(rows=>rows.map(row=>row.id));
 const expected=['real-affinity',...Array.from({length:119},(_,i)=>`kept-${139-i}`)];
 assert.deepEqual(await ids(),expected);
 sqlite.exec(readFileSync(new URL('../drizzle/0006_source_document_parent_index.sql',import.meta.url),'utf8'));
 let planFound=false;
 hooks.beforeAll=async(sql,bindings)=>{
  const plan=sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...bindings);
  planFound=plan.some(item=>String(item.detail).includes('records_source_document_parent_updated'));
 };
 assert.deepEqual(await ids(),expected);
 assert.equal(planFound,true);
 const justOne=await loadSourceDocuments('owner',[record('1')!],'permit');
 assert.equal(justOne.length,94);
 assert.ok(justOne.every(row=>row.id.startsWith('kept-')&&Number(row.id.slice(5))%3!==2));

 const main=record('1')!;
 const {parent:refreshed}=await indexSourceDocuments({
  owner:'owner',source:main,documents:[document('new-index','Matching','https://www.notion.so/new-index','permit')],
  parentData:main,syncedAt:2,
 });
 const current=await loadSourceDocuments('owner',[refreshed],'permit');
 assert.deepEqual(current.map(row=>row.documentId),['new-index']);
 const retained=sqlite.prepare("SELECT id FROM records WHERE id IN ('kept-0','kept-1','kept-2','real-affinity') ORDER BY id").all();
 assert.deepEqual(retained.map(row=>row.id),['kept-0','kept-2','real-affinity']);
});

test('named retrieval identifies all same-URL chunks across the complete guarded metadata set',async t=>{
 const {insert,record,sqlite}=fixture(t);
 insert('notion','source',{provider:'notion',status:'ready',revision:1,docSyncToken:'nonce',indexTruncated:false});
 insert('drive','source',{provider:'drive',status:'ready',revision:1,docSyncToken:'nonce',indexTruncated:false});
 insert('foreign','source',{provider:'notion',status:'ready',revision:1,docSyncToken:'nonce',indexTruncated:false},'other');
 for(let i=0;i<145;i++)insert(`noise-${i}`,'source-document',{sourceId:'notion',parentRevision:1,syncToken:'nonce',title:`Unrelated ${i}`,url:`https://www.notion.so/noise-${i}`,content:'other'});
 const target=(id:string,sourceId:string,url:string,content:string,owner='owner')=>insert(id,'source-document',{sourceId,parentRevision:1,syncToken:'nonce',title:'📚 PYTHON Notes',url,content},owner);
 const url='https://www.notion.so/python';
 target('first','notion',url,'Start the server: bench start');
 target('second','notion',url,'Refresh environment variables: bench setup requirements');
 insert('appendix','source-document',{sourceId:'notion',parentRevision:1,syncToken:'nonce',title:'Appendix',url,content:'More of the same page'});
 target('wrong-provider','drive','https://drive.google.com/open?id=other','unrelated');
 target('foreign-doc','foreign','https://www.notion.so/foreign','unrelated','other');
 const sources=[record('notion')!,record('drive')!,record('foreign','other')!];
 const request={provider:'notion' as const,artifactName:'python notes'};
 const result=await loadNamedSourceDocuments('owner',sources,request);
 assert.equal(result.status,'resolved');assert.deepEqual(new Set(result.documents.map(item=>item.id)),new Set(['first','second','appendix']));
 assert.ok(result.documents.every(item=>item.sourceId==='notion'&&item.url===url));
 assert.match(result.documents.map(item=>item.content).join('\n'),/bench start/);
 target('duplicate-name','notion','https://www.notion.so/different','another page');
 assert.deepEqual(await loadNamedSourceDocuments('owner',sources,request),{status:'ambiguous',documents:[]});
 sqlite.prepare("DELETE FROM records WHERE id='duplicate-name'").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.url','') WHERE id='first'").run();
 assert.deepEqual(await loadNamedSourceDocuments('owner',sources,request),{status:'missing',documents:[]});
});

test('named body reads recheck parent revocation, revision, nonce and expiry after metadata resolution',async t=>{
 for(const change of [
  "json_set(data,'$.accessStatus','revoked')",
  "json_set(data,'$.revision',2)",
  "json_set(data,'$.docSyncToken','changed')",
  "json_set(data,'$.expiresAt',1)",
 ]){
  const {sqlite,insert,record,hooks}=fixture(t);
  insert('src','source',{provider:'notion',status:'ready',revision:1,docSyncToken:'nonce',indexTruncated:false});
  insert('doc','source-document',{sourceId:'src',parentRevision:1,syncToken:'nonce',title:'Python Notes',url:'https://www.notion.so/python',content:'bench start'});
  let changed=false;
  hooks.beforeAll=async sql=>{if(!changed&&sql.includes('document.id IN (')){changed=true;sqlite.prepare(`UPDATE records SET data=${change} WHERE id='src'`).run();}};
  assert.deepEqual(await loadNamedSourceDocuments('owner',[record('src')!],{provider:'notion',artifactName:'Python Notes'}),{status:'missing',documents:[]});
  assert.equal(changed,true);
 }
});

test('named identity and body bounds fail closed without returning partial artifacts',async t=>{
 const {sqlite,insert,record}=fixture(t);
 insert('src','source',{provider:'notion',status:'ready',revision:1,docSyncToken:'nonce',indexTruncated:false});
 const insertDoc=sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)');
 const row=(i:number,title:string,content:string)=>insertDoc.run(`doc-${i}`,'owner','source-document',JSON.stringify({sourceId:'src',parentRevision:1,syncToken:'nonce',title,url:'https://www.notion.so/python',content}));
 for(let i=0;i<121;i++)row(i,'Python Notes','content');
 const sources=[record('src')!],request={provider:'notion' as const,artifactName:'Python Notes'};
 assert.deepEqual(await loadNamedSourceDocuments('owner',sources,request),{status:'bounded',documents:[]});
 for(let i=117;i<121;i++)sqlite.prepare('DELETE FROM records WHERE id=?').run(`doc-${i}`);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.content',?) WHERE kind='source-document'").run('x'.repeat(60_000));
 assert.deepEqual(await loadNamedSourceDocuments('owner',sources,request),{status:'bounded',documents:[]});
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','small') WHERE kind='source-document'").run();
 for(let i=121;i<5005;i++)row(i,'Unrelated','small');
 assert.deepEqual(await loadNamedSourceDocuments('owner',sources,request),{status:'bounded',documents:[]});
});

test('named identity fails closed when a truncated index can hide another same-title document',async t=>{
 const {insert,record}=fixture(t);insert('src','source',{provider:'notion',status:'ready',revision:1});
 const source=record('src')!;
 const documents=Array.from({length:201},(_,i)=>document(String(i),i===0||i===200?'Python Notes':`Other ${i}`,i===200?'https://www.notion.so/hidden':'https://www.notion.so/visible','content'));
 await indexSourceDocuments({owner:'owner',source,documents,parentData:{...source,status:'ready'},syncedAt:10});
 const current=record('src')!;assert.equal(current.indexTruncated,true);
 assert.deepEqual(await loadNamedSourceDocuments('owner',[current],{provider:'notion',artifactName:'Python Notes'}),{status:'bounded',documents:[]});
 insert('legacy','source',{provider:'notion',status:'ready',revision:1});
 assert.deepEqual(await loadNamedSourceDocuments('owner',[record('legacy')!],{provider:'notion',artifactName:'Python Notes'}),{status:'bounded',documents:[]});
});

test('named identity requires current index completeness but allows partial page bodies',async t=>{
 const {sqlite,insert,record,hooks}=fixture(t);
 insert('src','source',{provider:'notion',status:'ready',revision:1,docSyncToken:'nonce',indexTruncated:false,partial:true});
 insert('doc','source-document',{sourceId:'src',parentRevision:1,syncToken:'nonce',title:'Python Notes',url:'https://www.notion.so/python',content:'bench start',partial:true});
 const request={provider:'notion' as const,artifactName:'Python Notes'};
 const saved=record('src')!;
 assert.equal((await loadNamedSourceDocuments('owner',[saved],request)).status,'resolved');
 insert('unrelated','source',{provider:'notion',status:'ready',revision:1,docSyncToken:'other',indexTruncated:true});
 assert.deepEqual(await loadNamedSourceDocuments('owner',[saved,record('unrelated')!],request),{status:'bounded',documents:[]});
 for(const stage of ['AS title','document.id IN (']){
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.indexTruncated',json('false')) WHERE id='src'").run();
  let changed=false;
  hooks.beforeAll=async sql=>{if(!changed&&sql.includes(stage)){changed=true;sqlite.prepare("UPDATE records SET data=json_set(data,'$.indexTruncated',json('true')) WHERE id='src'").run();}};
  assert.deepEqual(await loadNamedSourceDocuments('owner',[saved],request),{status:'bounded',documents:[]});
  assert.equal(changed,true);
 }
});
