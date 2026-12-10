import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {test,type TestContext} from 'node:test';

const origin='https://memory-review-fixture.chatgpt.site';
const owner='fixture-owner';
const env:Record<string,unknown>={SITE_ORIGIN:origin,SITE_OWNER_PRIVATE:'true'};
const user={userId:owner,email:'fixture@example.invalid',fullName:'Memory fixture'};
Object.assign(globalThis,{__memoryConflictFixture:{env,user}});
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export const env=globalThis.__memoryConflictFixture.env;export function waitUntil(){}',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'data:text/javascript,export async function getChatGPTUser(){return globalThis.__memoryConflictFixture.user;}',shortCircuit:true};
  return next(specifier,context);
 },
});
const {GET,POST}=await import('../app/api/[...path]/route.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:<T>()=>Promise<T|null>;all:<T>()=>Promise<{results:T[]}>;run:()=>Promise<{meta:{changes:number}}>};
const timestamp=Date.parse('2026-03-04T12:00:00Z');
const quote='My emails are usually short.';
const prior={origin:'user',title:'Email length',content:'The owner sends long messages.'};
const candidate='The owner sends short messages.';
const fact={factKey:'preference.writing.email_length',category:'preference',title:'Email length'};
type StatusBody={conflicts:{id:string;candidate:string}[];counts:{conflicts:number}};
const statusBody=async(response:Response)=>await response.json() as StatusBody;

function fixture(t:TestContext){
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 let now=timestamp;
 t.mock.method(Date,'now',()=>now);
 sqlite.function('unixepoch',arg=>{assert.equal(arg,'subsec');return now/1000;});
 t.mock.method(globalThis,'fetch',()=>assert.fail('Memory review should not call a provider'));
 const expectedError=console.error;
 t.mock.method(console,'error',(...args:unknown[])=>{
  if(args.some(item=>String(item).includes('Memory review should not call')))expectedError(...args);
 });
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner',owner,timestamp);
 const hooks:{afterUpdate?:()=>void;beforeBatch?:()=>Promise<void>;beforeDelete?:()=>Promise<void>;snapshotPageSize?:number;snapshotError?:Error}={};
 const reads:string[]=[];
 const sql=(query:string,values:SQLInputValue[]=[]):Statement=>({
  bind:(...v)=>sql(query,v),
  first:async<T>()=>{reads.push(query);return (sqlite.prepare(query).get(...values) as T|undefined)??null;},
  all:async<T>()=>{
   reads.push(query);
   if(query.includes('requested_memory_snapshots')){
    if(hooks.snapshotError)throw hooks.snapshotError;
    if(hooks.snapshotPageSize&&JSON.parse(String(values[0])).length>hooks.snapshotPageSize)throw Error('D1 query result exceeded the maximum response size limit');
   }
   return {results:sqlite.prepare(query).all(...values) as T[]};
  },
  run:async()=>{
   if(hooks.beforeDelete&&query.startsWith('DELETE')&&query.includes("kind='memory-conflict'")){
    const before=hooks.beforeDelete;delete hooks.beforeDelete;await before();
   }
   const changes=Number(sqlite.prepare(query).run(...values).changes);
   if(query.startsWith('UPDATE records SET data=?,updated_at=?'))hooks.afterUpdate?.();
   return {meta:{changes}};
  },
 });
 env.DB={prepare:sql,batch:async(statements:Statement[])=>{
  const before=hooks.beforeBatch;delete hooks.beforeBatch;await before?.();
  sqlite.exec('BEGIN IMMEDIATE');
  try{
   const results=[];
   for(const statement of statements)results.push(await statement.run());
   sqlite.exec('COMMIT');
   return results;
  }catch(error){sqlite.exec('ROLLBACK');throw error;}
 }};
 const put=(id:string,kind:string,data:object,at=timestamp,who=owner)=>sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id,who,kind,JSON.stringify(data),at,at);
 const review=(id:string,suffix=id,overrides:object={})=>put(id,'memory-conflict',{
  memoryId:'memory-'+suffix,memorySnapshot:JSON.stringify(prior),memoryUpdatedAt:timestamp,
  anchorKind:'message',anchorId:'anchor-'+suffix,title:fact.title,current:prior.content,candidate,
  candidateFact:fact,candidateEvidence:[{quote}],...overrides,
 });
 const seed=(id:string,suffix=id)=>{
  put('memory-'+suffix,'memory',prior);
  put('anchor-'+suffix,'message',{role:'user',conversationId:'chat',content:quote});
  review(id,suffix);
 };
 const resolve=(id:string,decision:'accept'|'keep')=>POST(new Request(origin+'/api/memory/conflicts/'+id+'/resolve',{
  method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({decision}),
 }));
 const status=()=>GET(new Request(origin+'/api/memory/learning'));
 const content=(id:string)=>(sqlite.prepare("SELECT json_extract(data,'$.content') AS content FROM records WHERE id=?").get(id) as {content:string}).content;
 const count=(kind:string)=>Number((sqlite.prepare('SELECT count(*) AS n FROM records WHERE kind=?').get(kind) as {n:number}).n);
 put('chat','conversation',{title:'Owner conversation'});
 return {sqlite,hooks,reads,put,review,seed,resolve,status,content,count,advance:(ms:number)=>{now+=ms;}};
}

function gate(){
 let arrived!:()=>void,release!:()=>void;
 const reached=new Promise<void>(resolve=>{arrived=resolve;});
 const resume=new Promise<void>(resolve=>{release=resolve;});
 return {reached,release,pause:async()=>{arrived();await resume;}};
}

for(const decision of ['accept','keep'] as const)test(`first committed ${decision} is the only effective resolution of a memory conflict`,{timeout:5000},async t=>{
 const f=fixture(t);
 f.seed('conflict');
 const delayed=gate();
 const pendingDecision=decision==='accept'?'keep':'accept';
 if(pendingDecision==='accept')f.hooks.beforeBatch=delayed.pause;
 else f.hooks.beforeDelete=delayed.pause;
 const pending=f.resolve('conflict',pendingDecision);
 try{
  await Promise.race([delayed.reached,pending.then(response=>assert.fail('Resolution bypassed gate with '+response.status))]);
  const winner=await f.resolve('conflict',decision);
  assert.equal(winner.status,200);
  assert.deepEqual((await statusBody(winner)).conflicts,[]);
 }finally{delayed.release();}
 const loser=await pending;
 assert.equal(loser.status,409);
 assert.equal(f.content('memory-conflict'),decision==='accept'?candidate:prior.content);
 assert.equal(f.count('memory-version'),decision==='accept'?1:0);
 assert.equal(f.count('memory-conflict'),0);
});

test('replacement under the same conflict ID cannot receive a captured acceptance', {timeout:5000},async t=>{
 const f=fixture(t);
 f.seed('conflict');
 const delayed=gate();
 f.hooks.beforeBatch=delayed.pause;
 const pending=f.resolve('conflict','accept');
 try{
  await Promise.race([delayed.reached,pending.then(response=>assert.fail('Acceptance bypassed gate with '+response.status))]);
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.candidate','A different suggestion'),updated_at=updated_at+1 WHERE id='conflict'").run();
 }finally{delayed.release();}
 assert.equal((await pending).status,409);
 assert.equal(f.content('memory-conflict'),prior.content);
 assert.equal(f.count('memory-version'),0);
 assert.equal(f.count('memory-conflict'),1);
 assert.equal((await statusBody(await f.status())).conflicts[0].candidate,'A different suggestion');
});

test('memory status reads a bounded conflict window and keeps exact evidence and retained snapshots',async t=>{
 const f=fixture(t);
 f.put('foreign-chat','conversation',{title:'Not the owner'},timestamp,'foreign');
 f.put('source','source',{status:'ready',revision:2,docSyncToken:'current'});
 f.put('document','source-document',{provider:'notion',sourceId:'source',parentRevision:2,syncToken:'current',learningBody:quote,content:'raw attachment',url:'https://example.invalid/note'});
 f.put('mail','source-document',{provider:'gmail',sourceId:'source',parentRevision:2,syncToken:'current',learningBody:quote,url:'https://example.invalid/mail'});
 f.put('missing-parent','message',{role:'user',conversationId:'foreign-chat',content:quote});
 f.seed('old','out-of-window');
 f.sqlite.prepare("UPDATE records SET created_at=0 WHERE id='old'").run();
 const expected=[];
 for(let index=0;index<50;index++){
  const id='review-'+index;
  f.seed(id);
  f.sqlite.prepare('UPDATE records SET created_at=? WHERE id=?').run(timestamp+index,id);
  if(index%5===0){
   f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.anchorKind','source-document','$.anchorId','document') WHERE id=?").run(id);
   expected.unshift(id);
  }else if(index%5===1){
   f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.anchorId','missing-parent') WHERE id=?").run(id);
  }else if(index%5===2){
   f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Changed bytes') WHERE id=?").run('memory-'+id);
  }else if(index%5===3){
   f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.anchorKind','source-document','$.anchorId','mail') WHERE id=?").run(id);
  }else{
   expected.unshift(id);
  }
 }
 const response=await f.status();
 assert.equal(response.status,200);
 const result=await statusBody(response);
 assert.deepEqual(result.conflicts.map(item=>item.id),expected);
 assert.equal(result.counts.conflicts,expected.length);
 assert.ok(f.reads.length<=10,'signed status makes bounded reads independent of the 50 candidate conflicts: '+f.reads.length);
});


test('a stale memory revision leaves the pending conflict and version history untouched',async t=>{
 const f=fixture(t);
 f.seed('conflict');
 f.sqlite.prepare("UPDATE records SET updated_at=updated_at+1 WHERE id='memory-conflict'").run();
 assert.equal((await f.resolve('conflict','accept')).status,409);
 assert.equal(f.content('memory-conflict'),prior.content);
 assert.equal(f.count('memory-version'),0);
 assert.equal(f.count('memory-conflict'),1);
});

test('status preserves legacy numeric bindings and splits only an oversized snapshot result',async t=>{
 const f=fixture(t);
 for(let index=0;index<4;index++)f.seed('review-'+index);
 f.put('42.0','memory',prior);
 f.put('43.0','message',{role:'user',conversationId:'chat',content:quote});
 f.review('legacy','legacy',{memoryId:42,anchorId:43});
 f.hooks.snapshotPageSize=2;
 const response=await f.status();
 assert.equal(response.status,200);
 assert.deepEqual((await statusBody(response)).conflicts.map(item=>item.id).sort(),['legacy','review-0','review-1','review-2','review-3']);
 assert.equal(f.reads.filter(query=>query.includes('requested_memory_snapshots')).length,3);
 f.reads.length=0;
 f.hooks.snapshotError=Error('Unrelated fixture database failure');
 assert.equal((await f.status()).status,500);
 assert.equal(f.reads.filter(query=>query.includes('requested_memory_snapshots')).length,1);
});

test('a source marked synthetic after evidence read cannot authorize memory acceptance',{timeout:5000},async t=>{
 const f=fixture(t);
 f.put('memory-source','memory',prior);
 f.put('source','source',{status:'ready',revision:2,docSyncToken:'current'});
 f.put('document','source-document',{provider:'notion',sourceId:'source',parentRevision:2,syncToken:'current',learningBody:quote,url:'https://example.invalid/note'});
 f.review('source-conflict','source',{anchorKind:'source-document',anchorId:'document'});
 const delayed=gate();
 f.hooks.beforeBatch=delayed.pause;
 const pending=f.resolve('source-conflict','accept');
 try{
  await Promise.race([delayed.reached,pending.then(response=>assert.fail('Acceptance bypassed gate with '+response.status))]);
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.syntheticQa',json('true')) WHERE id='source'").run();
 }finally{delayed.release();}
 assert.equal((await pending).status,409);
 assert.equal(f.content('memory-source'),prior.content);
 assert.equal(f.count('memory-version'),0);
 assert.equal(f.count('memory-conflict'),1);
 assert.deepEqual((await statusBody(await f.status())).conflicts,[]);
});

test('malformed legacy UTF-16 identifiers retain direct SQLite binding behavior',async t=>{
 const f=fixture(t);
 f.put('old-memory-\ufffd','memory',prior);
 f.put('old-message-\ufffd','message',{role:'user',conversationId:'chat',content:quote});
 f.review('legacy','legacy',{memoryId:'old-memory-\uddfa',anchorId:'old-message-\uddfa'});
 assert.deepEqual((await statusBody(await f.status())).conflicts.map(item=>item.id),['legacy']);
});


for(const mode of ['number','offset ISO','numeric text'] as const)test(`a source expiry at transaction time refuses memory review acceptance (${mode})`,{timeout:5000},async t=>{
 const f=fixture(t);
 const expiry=timestamp+100;
 const expiresAt=mode==='number'?expiry:mode==='numeric text'?String(expiry):'2026-03-04T13:00:00.100+01:00';
 f.put('memory-source','memory',prior);
 f.put('source','source',{status:'ready',revision:2,docSyncToken:'current',expiresAt});
 f.put('document','source-document',{provider:'notion',sourceId:'source',parentRevision:2,syncToken:'current',learningBody:quote,url:'https://example.invalid/note'});
 f.review('source-conflict','source',{anchorKind:'source-document',anchorId:'document'});
 const delayed=gate();
 f.hooks.beforeBatch=delayed.pause;
 const pending=f.resolve('source-conflict','accept');
 try{
  await Promise.race([delayed.reached,pending.then(response=>assert.fail('Acceptance bypassed gate with '+response.status))]);
  f.advance(100);
 }finally{delayed.release();}
 assert.equal((await pending).status,409);
 assert.equal(f.content('memory-source'),prior.content);
 assert.equal(f.count('memory-version'),0);
 assert.equal(f.count('memory-conflict'),1);
});

test('expiry after the admitted memory update keeps one complete atomic disposition',async t=>{
 const f=fixture(t);
 f.put('memory-source','memory',prior);
 f.put('source','source',{status:'ready',revision:2,docSyncToken:'current',expiresAt:timestamp+100});
 f.put('document','source-document',{provider:'notion',sourceId:'source',parentRevision:2,syncToken:'current',learningBody:quote,url:'https://example.invalid/note'});
 f.review('source-conflict','source',{anchorKind:'source-document',anchorId:'document'});
 f.hooks.afterUpdate=()=>f.advance(100);
 assert.equal((await f.resolve('source-conflict','accept')).status,200);
 assert.equal(f.content('memory-source'),candidate);
 assert.equal(f.count('memory-version'),1);
 assert.equal(f.count('memory-conflict'),0);
});
