import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const environment:Data={};(globalThis as unknown as Data).__oronTaskDetailEnv=environment;
registerHooks({resolve(specifier,context,next){
 if(specifier==='cloudflare:workers')return {url:'oron-task-detail:env',shortCircuit:true};
 if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
 return next(specifier,context);
},load(url,context,next){
 if(url==='oron-task-detail:env')return {format:'module',source:'export const env=globalThis.__oronTaskDetailEnv;',shortCircuit:true};
 return next(url,context);
}});

const {taskDetail,dismissTaskOutcomeQuestion}=await import('../lib/oron/task-detail.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:<T>()=>Promise<T|null>;all:<T>()=>Promise<{results:T[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async<T>()=>sqlite.prepare(sql).get(...values) as T||null,all:async<T>()=>({results:sqlite.prepare(sql).all(...values) as T[]}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare};
 let time=1;const insert=(id:string,kind:string,data:unknown,owner='owner')=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,owner,kind,JSON.stringify(data),time,time++);
 return {sqlite,insert};
}
const reply={summary:'Saved answer',sections:[],sources:[{title:'Exact evidence',url:'https://example.test/exact'}],followUp:'Should I continue?'};
function savedTask(insert:ReturnType<typeof fixture>['insert'],options:{owner?:string;revision?:number;selection?:string[]|null}={}){
 const owner=options.owner||'owner',revision=options.revision||1,selection=options.selection===undefined?['source']:options.selection;
 insert('source','source',{status:'ready',accessStatus:'available',revision},owner);
 insert('conversation','conversation',{title:'Task',preview:'',messageCount:2},owner);
 insert('answer','message',{conversationId:'conversation',role:'assistant',content:reply,sourceIds:['source'],sourceRevisions:[{id:'source',revision}]},owner);
 insert('capture','task-capture',{selectedSourceIds:selection,expiresAt:1},owner);
 insert('outcome','task-outcome',{result:'answered',conversationId:'conversation',taskCaptureId:'capture',route:{web:false},sourceIds:['source'],sourceRevisions:[{id:'source',revision}],observableResult:{messageId:'answer',stages:['validate','gather_context','synthesize','validate_and_persist']}},owner);
}

test('task details expose the saved reply, its exact citations, scope, and actual stages',async t=>{
 const {insert}=fixture(t);savedTask(insert);
 const detail=await taskDetail('owner','outcome');assert.ok(detail);assert.equal(detail.messageId,'answer');assert.deepEqual(detail.reply?.sources,reply.sources);assert.deepEqual(detail.scope,{sourceIds:['source'],web:false});assert.deepEqual(detail.stages,['validate','gather_context','synthesize','validate_and_persist']);assert.equal(detail.followUpPending,true);assert.equal(detail.canContinue,true);
});

test('task details are owner scoped and never recover a deleted message or conversation',async t=>{
 const {insert,sqlite}=fixture(t);savedTask(insert);assert.equal(await taskDetail('other','outcome'),null);
 sqlite.prepare("DELETE FROM records WHERE id='answer'").run();const missingMessage=await taskDetail('owner','outcome');assert.equal(missingMessage?.reply,null);assert.equal(missingMessage?.messageId,null);assert.match(missingMessage?.unavailableReason||'',/no longer available/);
 insert('answer','message',{conversationId:'conversation',role:'assistant',content:reply,sourceIds:['source'],sourceRevisions:[{id:'source',revision:1}]});sqlite.prepare("DELETE FROM records WHERE id='conversation'").run();const missingConversation=await taskDetail('owner','outcome');assert.equal(missingConversation?.canContinue,false);assert.equal(missingConversation?.reply,null);
});

test('failed tasks retain a usable original conversation and scope without inventing a reply',async t=>{
 const {insert}=fixture(t);insert('conversation','conversation',{title:'Task',preview:'',messageCount:0});insert('capture','task-capture',{selectedSourceIds:null,expiresAt:1});insert('failed','task-outcome',{result:'failure',conversationId:'conversation',taskCaptureId:'capture',route:{web:true},observableResult:{reason:'private_synthesis_timeout_or_network_failure',stages:['validate','gather_context','synthesize']}});
 const detail=await taskDetail('owner','failed');assert.ok(detail);assert.equal(detail.reply,null);assert.equal(detail.canContinue,true);assert.deepEqual(detail.scope,{sourceIds:null,web:true});assert.match(detail.failureReason||'',/timed out/);assert.deepEqual(detail.stages,['validate','gather_context','synthesize']);
});

test('failed tasks expose safe formatting, usage-limit, and unreadable-response guidance without provider details',async t=>{
 const {insert,sqlite}=fixture(t);insert('conversation','conversation',{title:'Task',preview:'',messageCount:0});insert('format-failure','task-outcome',{result:'failure',conversationId:'conversation',observableResult:{reason:'invalid_reply_schema'}});insert('limit-failure','task-outcome',{result:'failure',conversationId:'conversation',observableResult:{reason:'private_synthesis_http_429'}});insert('response-failure','task-outcome',{result:'failure',conversationId:'conversation',observableResult:{reason:'private_synthesis_invalid_response'}});
 assert.equal((await taskDetail('owner','format-failure'))?.failureReason,"The answer could not be formatted. Open the original chat to try again.");assert.match((await taskDetail('owner','limit-failure'))?.failureReason||'',/usage limit/);assert.match((await taskDetail('owner','response-failure'))?.failureReason||'',/unreadable response/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='message'").get()?.count,0);
});

test('task details hide replies when a source is revoked, revised, or a derived record is removed',async t=>{
 const {insert,sqlite}=fixture(t);savedTask(insert);sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='source'").run();assert.equal((await taskDetail('owner','outcome'))?.reply,null);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','available','$.revision',2) WHERE id='source'").run();assert.equal((await taskDetail('owner','outcome'))?.reply,null);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',1) WHERE id='source'").run();sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryIds',json_array('missing-memory')) WHERE id='answer'").run();assert.equal((await taskDetail('owner','outcome'))?.reply,null);
});

test('a follow-up is pending only for the latest assistant message without a later user answer',async t=>{
 const {insert}=fixture(t);savedTask(insert);assert.equal((await taskDetail('owner','outcome'))?.followUpPending,true);
 insert('later-user','message',{conversationId:'conversation',role:'user',content:'Yes'});assert.equal((await taskDetail('owner','outcome'))?.followUpPending,false);
});

test('dismissing a task question persists on its selected message and remains owner scoped',async t=>{
 const {insert,sqlite}=fixture(t);savedTask(insert);assert.equal(await dismissTaskOutcomeQuestion('other','outcome'),false);assert.equal(await dismissTaskOutcomeQuestion('owner','outcome'),true);assert.equal((await taskDetail('owner','outcome'))?.followUpPending,false);const message=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='answer'").get()?.data));assert.equal(typeof message.questionDismissedAt,'number');
});
