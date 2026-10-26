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
