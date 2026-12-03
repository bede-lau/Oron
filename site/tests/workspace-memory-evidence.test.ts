import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import test from 'node:test';

const origin='https://workspace-fixture.chatgpt.site';
const owner='fixture';
const runtime:Record<string,unknown>={SITE_ORIGIN:origin,SITE_OWNER_PRIVATE:'true'};
const user={userId:owner,email:'fixture@example.invalid',fullName:'Workspace fixture'};
const background:Promise<unknown>[]=[];
Object.assign(globalThis,{__oronWorkspaceMemory:{runtime,user,waitUntil:(promise:Promise<unknown>)=>background.push(promise)}});
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export const env=globalThis.__oronWorkspaceMemory.runtime;export const waitUntil=globalThis.__oronWorkspaceMemory.waitUntil;',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'data:text/javascript,export const getChatGPTUser=async()=>globalThis.__oronWorkspaceMemory.user;',shortCircuit:true};
  return next(specifier,context);
 },
});
const {GET}=await import('../app/api/[...path]/route.ts');
const {filterEligibleAutoMemories}=await import('../lib/oron/auto-memory.ts');
const now=Date.parse('2026-03-04T12:00:00Z');
const quote='My unit number for this delivery is 108.';
const digest=createHash('sha256').update(quote).digest('hex');
const chatUrl=(id:string)=>origin+'/chat-source/'+id;
const docUrl='https://example.invalid/notion/1';

test('workspace reads distinct exact memory anchors and both owner parents without one query per memory',async t=>{
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 t.mock.method(Date,'now',()=>now);
 const migrations=new URL('../drizzle/',import.meta.url);
 for(const file of readdirSync(migrations).filter(name=>name.endsWith('.sql')).sort())sqlite.exec(readFileSync(new URL(file,migrations),'utf8'));
 const key=sqlite.prepare('INSERT INTO keys VALUES (?,?,?)');
 key.run('owner',owner,now);
 key.run('legacy-conversations:'+owner,'complete',now);
 const insert=sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
 let at=now-300;
 const row=(id:string,kind:string,data:object,who=owner)=>insert.run(id,who,kind,JSON.stringify(data),++at,at);
 const message=(id:string,data:object={},who=owner)=>row(id,'message',{conversationId:'chat',role:'user',content:quote,...data},who);
 const source=(id:string,data:object={},who=owner)=>row(id,'source',{status:'ready',revision:2,docSyncToken:'current',...data},who);
 const document=(id:string,data:object={})=>row(id,'source-document',{sourceId:'source',provider:'notion',learningBody:quote,url:docUrl,parentRevision:2,syncToken:'current',...data});
 const memory=(id:string,anchorId:string,kind='chat',overrides:object={},fields:object={})=>
  row(id,'memory',{origin:'auto',content:'learned',learned:{evidence:[{anchorId,kind,quote,url:kind==='chat'?chatUrl(anchorId):docUrl,contentHash:digest,...overrides}]},...fields});
 row('chat','conversation',{title:'Saved evidence'});
 row('','conversation',{title:'Legacy empty ID'});
 row('foreign-chat','conversation',{title:'Another owner'},'other');
 message('chat-evidence');
 message('empty-chat-evidence',{conversationId:''});
 message('wrong-kind',{role:'assistant'});
 message('generated',{generatedPrompt:true});
 message('foreign-anchor',{},'other');
 message('foreign-parent',{conversationId:'foreign-chat'});
 source('source');
 source('42.0');
 source('43');
 source('synthetic',{syntheticQa:true});
 source('foreign-source',{},'other');
 source('expired',{expiresAt:'2020-01-01T00:00:00.000Z'});
 document('doc');
 document('numeric-parent',{sourceId:42});
 document('numeric-parent-integer-text',{sourceId:43});
 document('synthetic-parent',{sourceId:'synthetic'});
 document('revoked-parent',{sourceId:'expired'});
 document('other-owner-parent',{sourceId:'foreign-source'});
 document('wrong-revision',{parentRevision:1});
 document('wrong-nonce',{syncToken:'old'});
 document('gmail-not-author',{provider:'gmail'});
 document('gmail-owner',{provider:'gmail',ownerAuthored:true});
 row('manual','memory',{origin:'user',content:'manual'});
 row('unproved','memory',{origin:'auto',content:'must not appear'});
 memory('m-chat','chat-evidence');
 memory('m-same-anchor','chat-evidence');
 memory('m-empty-conversation','empty-chat-evidence');
 memory('m-notion','doc','notion');
 memory('m-legacy-numeric','numeric-parent','notion');
 memory('m-legacy-integer-text','numeric-parent-integer-text','notion');
 memory('m-gmail','gmail-owner','gmail');
 memory('m-wrong-hash','chat-evidence','chat',{contentHash:'stale'});
 memory('m-wrong-quote','chat-evidence','chat',{quote:'another quote'});
 memory('m-wrong-url','chat-evidence','chat',{url:'https://example.invalid'});
 memory('m-wrong-kind','wrong-kind');
 memory('m-generated','generated');
 memory('m-foreign-anchor','foreign-anchor');
 memory('m-foreign-parent','foreign-parent');
 memory('m-synthetic','chat-evidence','chat',{}, {syntheticQa:true});
 memory('m-missing','missing');
 for(const id of ['synthetic-parent','revoked-parent','other-owner-parent','wrong-revision','wrong-nonce','gmail-not-author']){
  memory('m-'+id,id,'notion');
 }

 const queries:{sql:string;args:SQLInputValue[]}[]=[];
 let injectSizeLimit=false;
 let injectForeignError=false;
 function prepare(sql:string,args:SQLInputValue[]=[]){
  return {
   bind:(...values:SQLInputValue[])=>prepare(sql,values),
   first:async()=>sqlite.prepare(sql).get(...args)??null,
   all:async()=>{
    queries.push({sql,args});
    if(sql.includes('requested_memory_evidence')){
     if(injectForeignError)throw new Error('fixture unrelated DB failure');
     if(injectSizeLimit&&JSON.parse(String(args[0])).length>8)throw new Error('D1_ERROR: D1 query result exceeded the maximum response size limit of 50 MB');
    }
    return {results:sqlite.prepare(sql).all(...args)};
   },
  };
 }
 runtime.DB={prepare};
 t.mock.method(globalThis,'fetch',()=>assert.fail('workspace evidence must not issue an external request'));
 const load=async()=>{
  const response=await GET(new Request(origin+'/api/state'));
  assert.equal(response.status,200);
  const state=await response.json() as {memories:{id:string}[]};
  await Promise.all(background.splice(0));
  return state.memories.map(memory=>memory.id);
 };
 assert.deepEqual(await load(),['m-gmail','m-legacy-numeric','m-notion','m-empty-conversation','m-same-anchor','m-chat','manual']);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='source'").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','The stored evidence changed.') WHERE id='chat-evidence'").run();
 assert.deepEqual(await load(),['m-legacy-numeric','m-empty-conversation','manual']);

 const selections=queries.filter(({sql})=>sql.includes('requested_memory_evidence'));

 // The historical reader rejects the child before touching its invalid parent payload.
 insert.run('broken-parent',owner,'source','{ broken JSON',++at,at);
 insert.run('json5-parent',owner,'source','{status:"ready",revision:2,docSyncToken:"current"}',++at,at);
 document('unsupported-document',{sourceId:'broken-parent',provider:'unsupported'});
 document('broken-parent-document',{sourceId:'broken-parent'});
 document('json5-parent-document',{sourceId:'json5-parent'});
 const proof=(id:string)=>({origin:'auto',learned:{evidence:[{anchorId:id,kind:'notion',quote,url:docUrl,contentHash:digest}]}});
 assert.deepEqual(await filterEligibleAutoMemories(owner,[proof('unsupported-document')]),[]);
 await assert.rejects(filterEligibleAutoMemories(owner,[proof('broken-parent-document')]),SyntaxError);
 await assert.rejects(filterEligibleAutoMemories(owner,[proof('json5-parent-document')]),SyntaxError);
 sqlite.exec("DELETE FROM records WHERE id IN ('broken-parent','json5-parent')");
 assert.equal(selections.length,2,'one exact evidence statement per workspace request');
 const {sql,args}=selections[0];
 const pairs=JSON.parse(String(args[0])) as {kind:string;id:string}[];
 assert.equal(pairs.filter(({id})=>id==='chat-evidence').length,1);
 assert.equal(pairs.some(({id})=>id==='unproved'),false);
 const plan=sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(row=>String(row.detail)).join('\n');
 assert.match(plan,/SEARCH a .*sqlite_autoindex_records_1 \(id=\?\)/);
 assert.match(plan,/SEARCH p .*sqlite_autoindex_records_1 \(id=\?\)/);

 queries.length=0;
 injectSizeLimit=true;
 assert.deepEqual(await load(),['m-legacy-numeric','m-empty-conversation','manual']);
 const retried=queries.filter(({sql})=>sql.includes('requested_memory_evidence'));
 assert.ok(retried.length>1,'oversized provider response is split');
 assert.ok(retried.slice(1).every(({args})=>JSON.parse(String(args[0])).length<pairs.length));
 injectSizeLimit=false;

 const oneHundredAndOne=Array.from({length:101},(_,index)=>{
  const id='bounded-'+index;
  message(id);
  return {origin:'auto',learned:{evidence:[{anchorId:id,kind:'chat',quote,url:chatUrl(id),contentHash:digest}]}};
 });
 queries.length=0;
 assert.deepEqual(await filterEligibleAutoMemories(owner,oneHundredAndOne),oneHundredAndOne);
 const bounds=queries.filter(({sql})=>sql.includes('requested_memory_evidence')).map(({args})=>JSON.parse(String(args[0])).length);
 assert.deepEqual(bounds,[100,1]);
 injectForeignError=true;
 await assert.rejects(filterEligibleAutoMemories(owner,oneHundredAndOne),/fixture unrelated DB failure/);
 injectForeignError=false;


});
