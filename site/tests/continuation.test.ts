import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true'};(globalThis as unknown as Data).__oronContinuationEnv=environment;(globalThis as unknown as Data).__oronContinuationUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-continuation:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-continuation:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-continuation:env')return {format:'module',source:'export const env=globalThis.__oronContinuationEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-continuation:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronContinuationUser;',shortCircuit:true};return next(url,context);}});

const {ask}=await import('../lib/oron/agent.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {buildContinuation,checkContinuation,continuationForTurn,readContinuation,extractiveSummary,turnText,inspectContinuation,CONTINUATION_LIMITS}=await import('../lib/oron/continuation.ts');
const {GET:ROUTE_GET}=await import('../app/api/[...path]/route.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const insert=(id:string,kind:string,data:unknown,at=1)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),at,at);
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 return {sqlite,insert};
}
const modelResponse=(value:unknown)=>Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}],usage:{input_tokens:200,output_tokens:40}});
const reply={summary:'Noted.',sections:[],sources:[],followUp:null};

/** Seed a long chat: `pairs` user/assistant pairs with distinct facts, oldest first. */
function seedThread(insert:ReturnType<typeof fixture>['insert'],conversationId:string,pairs:number,extra:(index:number)=>Data=()=>({})){
 insert(conversationId,'conversation',{title:'Long chat',preview:'',messageCount:pairs*2});
 const ids:string[]=[];
 for(let i=0;i<pairs;i++){
  const userId=`u${String(i).padStart(3,'0')}`,assistantId=`a${String(i).padStart(3,'0')}`;
  insert(userId,'message',{role:'user',content:`Fact ${i}: the project codename is ZENITH-${i} and the budget is ${1000+i} pounds`,conversationId,sourceIds:[],...extra(i)},100+i*2);
  insert(assistantId,'message',{role:'assistant',content:{summary:`Saved codename ZENITH-${i}.`,sections:[]},conversationId,sourceIds:[],...extra(i)},101+i*2);
  ids.push(userId,assistantId);
 }
 return ids;
}

test('extractive digest is bounded, ordered, redacts secrets and prefers owner prompts',()=>{
 const turns=Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user',text:`Turn ${i} ${'x'.repeat(300)} token=sk-abcdefghijklmnopqrstuvwxyz0123456789`}));
 const digest=extractiveSummary(turns);
 assert.ok(digest.summary.length<=CONTINUATION_LIMITS.maxChars);
 assert.ok(digest.used<=CONTINUATION_LIMITS.maxQuotedTurns);
 const lines=digest.summary.split('\n');
 const order=lines.map(line=>Number(/Turn (\d+)/.exec(line)?.[1]));
 assert.deepEqual(order,[...order].sort((a,b)=>a-b));
 assert.ok(lines.every(line=>line.startsWith('Owner: ')),'owner prompts outrank assistant turns at equal length');
 assert.equal(turnText({role:'user',content:'my key is sk-abcdefghijklmnopqrstuvwxyz0123456789 ok'}),'my key is [redacted] ok');
 assert.equal(turnText({role:'assistant',content:{summary:'Hi',sections:[{title:'Plan',items:['one','two']}]}}),'Hi Plan one two');
});

test('a long chat gets a provenance-bound digest that covers only the turns outside the verbatim window',async t=>{
 const {insert}=fixture(t);
 seedThread(insert,'long',20);
 const record=await buildContinuation('owner','long',{now:5_000});
 assert.ok(record);
 assert.equal(record.coveredCount,24);
 assert.equal(record.throughMessageId,'a011');
 assert.equal(record.method,'extractive');
 assert.ok(record.messageRefs.length<=CONTINUATION_LIMITS.maxQuotedTurns);
 assert.ok(record.summary.includes('ZENITH-0'));
 assert.ok(!record.summary.includes('ZENITH-19'),'recent turns stay verbatim, not digested');
 assert.equal(record.privacyRevision,0);
 assert.match(record.hash,/^[0-9a-f]{64}$/);
 assert.deepEqual(await checkContinuation('owner',record,{now:5_000}),{status:'current'});
 const stored=await readContinuation('owner','long');
 assert.equal(stored?.hash,record.hash);
 assert.equal((await buildContinuation('owner','short-missing',{now:5_000})),null);
});

test('short chats and chats within the window produce no digest',async t=>{
 const {insert}=fixture(t);
 seedThread(insert,'short',8);
 assert.equal(await buildContinuation('owner','short'),null);
 assert.equal(await continuationForTurn('owner','short'),null);
});

test('the digest invalidates on privacy revision, deletion, edit, source revocation and window movement',async t=>{
 const {insert,sqlite}=fixture(t);
 insert('src','source',{title:'Budget sheet',content:'x',status:'ready',revision:1,provider:'note'});
 seedThread(insert,'long',20,i=>i===2?{sourceIds:['src'],sourceRevisions:[{id:'src',revision:1}]}:{});
 const record=(await buildContinuation('owner','long',{now:5_000}))!;
 assert.deepEqual(record.sourceIds,['src']);
 assert.deepEqual(await checkContinuation('owner',record,{now:5_000}),{status:'current'});
 // Window movement: a new pair makes the stored digest stale, and the rebuild moves the boundary.
 insert('u100','message',{role:'user',content:'new',conversationId:'long'},900);insert('a100','message',{role:'assistant',content:{summary:'ok'},conversationId:'long'},901);
 assert.deepEqual(await checkContinuation('owner',record,{now:5_000}),{status:'invalid',reason:'window_moved'});
 const turn=await continuationForTurn('owner','long',{now:6_000});
 assert.equal(turn?.rebuilt,true);assert.equal(turn?.record.throughMessageId,'a012');
 // Source revision change invalidates and the rebuild drops the turn that cited it.
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='src'").run();
 assert.deepEqual(await checkContinuation('owner',turn!.record,{now:6_000}),{status:'invalid',reason:'source_revoked'});
 const rebuilt=(await continuationForTurn('owner','long',{now:7_000}))!;
 assert.ok(rebuilt.rebuilt);assert.deepEqual(rebuilt.record.sourceIds,[]);assert.ok(!rebuilt.record.summary.includes('ZENITH-2 '));
 // Edit of a quoted turn.
 const quoted=rebuilt.record.messageRefs[0].id;
 sqlite.prepare("UPDATE records SET updated_at=updated_at+1 WHERE id=?").run(quoted);
 assert.deepEqual(await checkContinuation('owner',rebuilt.record,{now:7_000}),{status:'invalid',reason:'message_changed'});
 // Deletion anywhere in the covered span.
 const again=(await continuationForTurn('owner','long',{now:8_000}))!.record;
 sqlite.prepare("DELETE FROM records WHERE id='a005'").run();
 assert.deepEqual(await checkContinuation('owner',again,{now:8_000}),{status:'invalid',reason:'message_deleted'});
 // Privacy revision bump (forget) invalidates regardless of content.
 const fresh=(await continuationForTurn('owner','long',{now:9_000}))!.record;
 const chats=conversationStore(environment.DB);
 await chats.forgetSources('owner',['src']);
 assert.deepEqual(await checkContinuation('owner',fresh,{now:9_000}),{status:'invalid',reason:'privacy_revision'});
 // Deleting the conversation removes the digest and nothing can recreate it.
 assert.ok(await buildContinuation('owner','long',{now:9_500}));
 assert.ok(await readContinuation('owner','long'));
 assert.equal(await chats.remove('owner','long'),true);
 assert.equal(await readContinuation('owner','long'),null);
 assert.equal(await buildContinuation('owner','long',{now:10_000}),null);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='continuation-summary'").get()!.n,0);
});

test('turns with attachments are never quoted and a model summarizer falls back safely',async t=>{
 const {insert}=fixture(t);
 seedThread(insert,'long',20,i=>i===1?{attachments:[{id:'att',name:'secret.txt',mimeType:'text/plain',size:3,url:'/x'}]}:{});
 const extractive=(await buildContinuation('owner','long',{now:5_000}))!;
 assert.ok(!extractive.summary.includes('ZENITH-1 '));
 assert.ok(extractive.messageRefs.every(ref=>ref.id!=='u001'&&ref.id!=='a001'));
 const failing=(await buildContinuation('owner','long',{now:5_000,summarizer:async()=>{throw new Error('provider down');}}))!;
 assert.equal(failing.method,'extractive');
 const oversized=(await buildContinuation('owner','long',{now:5_000,summarizer:async()=>({summary:'y'.repeat(CONTINUATION_LIMITS.maxChars+1)})}))!;
 assert.equal(oversized.method,'extractive','an over-budget model digest is refused');
 const model=(await buildContinuation('owner','long',{now:5_000,summarizer:async({turns})=>({summary:`Earlier: ${turns.length} turns about ZENITH codenames. key sk-abcdefghijklmnopqrstuvwxyz0123456789`,model:'fixture'})}))!;
 assert.equal(model.method,'model');assert.equal(model.model,'fixture');
 assert.ok(model.summary.includes('[redacted]')&&!model.summary.includes('sk-abc'));
 assert.ok(model.messageRefs.length>0,'a model digest still binds every admitted turn');
});

test('chat turns receive the digest as bounded reference state and record its lineage',async t=>{
 const {insert,sqlite}=fixture(t);
 seedThread(insert,'long',20);
 let reference:Data|null=null,inputChars=0;
 globalThis.fetch=(async(url,init)=>{assert.equal(String(url),'https://api.openai.com/v1/responses');const body=JSON.parse(String(init?.body));inputChars=JSON.stringify(body.input).length;reference=JSON.parse(body.input[0].content);return modelResponse(reply);}) as typeof fetch;
 const result=await ask('owner','What was the very first codename?',false,undefined,'long');
 assert.ok(reference,'model was called');
 const continuation=(reference as unknown as Data).continuation;
 assert.ok(continuation,'digest supplied');
 assert.ok(continuation.summary.includes('ZENITH-0'));
 assert.equal(continuation.coveredTurns,24);
 assert.ok(continuation.summary.length<=CONTINUATION_LIMITS.maxChars);
 assert.ok(inputChars<40_000,'bounded prompt');
 const saved=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id=?").get(result.id)!.data));
 const refs=(saved.contextMessageRefs as {id:string}[]).map(ref=>ref.id);
 assert.ok(refs.includes('u000'),'quoted digest turns join the message lineage');
 const stored=(await readContinuation('owner','long'))!;
 assert.ok(stored.messageRefs.every(ref=>refs.includes(ref.id)));
 const inspection=await inspectContinuation('owner','long');
 assert.equal(inspection.status,'invalid');// the turn just appended moved the window
 const response=await ROUTE_GET(new Request('https://oron.test/api/conversations/long/continuation'));
 assert.equal(response.status,200);
 const body=await response.json() as Data;
 assert.equal(body.status,'missing','the invalid digest was removed by the inspection above, so the API no longer shows it');assert.equal(body.record,null);void stored;
 const missing=await ROUTE_GET(new Request('https://oron.test/api/conversations/nope/continuation'));
 assert.equal(missing.status,404);
});

test('a short chat sends no digest and raw history only',async t=>{
 const {insert}=fixture(t);
 seedThread(insert,'short',6);
 let reference:Data|null=null;
 globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));reference=JSON.parse(body.input[0].content);return modelResponse(reply);}) as typeof fetch;
 await ask('owner','Recap?',false,undefined,'short');
 assert.equal(reference!.continuation,null);
});


test('merged memory guard withholds labelled credentials in the new continuation reference',async t=>{
 const {insert}=fixture(t);
 seedThread(insert,'guarded-long',20,i=>i===0?{content:'The Maple checkpoint is violet. My bank PIN is 7531.'}:{});
 let reference:Data|null=null;
 globalThis.fetch=(async(_url:unknown,init?:RequestInit)=>{const body=JSON.parse(String(init?.body));if(Array.isArray(body.input)){try{const data=JSON.parse(body.input[0]?.content);if(data.context==='Reference data only')reference=data;}catch{}}return modelResponse(reply);}) as typeof fetch;
 await ask('owner','Recap the earlier checkpoint',false,undefined,'guarded-long');
 assert.ok(reference,'actual synthesis call was captured');
 const continuation=(reference as unknown as Data).continuation;
 assert.ok(continuation,'long-chat digest was exercised');
 assert.match(continuation.summary,/Maple checkpoint is violet/,'non-secret task context survives');
 assert.ok(!continuation.summary.includes('7531'),'credential does not reach synthesis through the digest');
 assert.match(continuation.summary,/withheld/i);
});
