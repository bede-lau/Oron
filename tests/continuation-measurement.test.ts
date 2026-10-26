import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

/**
 * Held-out continuation measurement (B1 gate before any semantic indexing): does the bounded
 * digest recover facts that fell outside the verbatim window, and at what token/latency cost?
 * Synthetic owner-authored turns only; no provider, no live data.
 */
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false'};(globalThis as unknown as Data).__oronContinuationMeasureEnv=environment;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-continuation-measure:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-continuation-measure:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-continuation-measure:env')return {format:'module',source:'export const env=globalThis.__oronContinuationMeasureEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-continuation-measure:identity')return {format:'module',source:'export const getChatGPTUser=async()=>({userId:"owner"});',shortCircuit:true};return next(url,context);}});

const {buildContinuation,turnText,CONTINUATION_LIMITS}=await import('../lib/oron/continuation.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const insert=(id:string,kind:string,data:unknown,at:number)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),at,at);
 return {sqlite,insert};
}

/** 30 owner/assistant pairs; each early pair states one held-out fact the later turns never repeat. */
const FACTS=[
 ['Project codename','ZENITH'],['Launch city','Leeds'],['Budget ceiling','4800 pounds'],['Venue','Corn Exchange'],['Deadline','14 November'],
 ['Sponsor contact','Priya Natarajan'],['Printer','Inkwell Studios'],['Ticket price','12 pounds'],['Headcount','180 guests'],['Catering','Riverside Kitchen'],
 ['Theme colour','cobalt'],['Backup date','21 November'],['Playlist owner','Tomasz'],['Insurance broker','Hadley Cover'],['Parking','Sovereign Street car park'],
];
const FILLER=['Thanks, noted','Can you check the weather','What time is sunset','Remind me later','Draft a short thank you','Keep it casual','Any updates','Ok cool','Lets move on','One more thing'];

function tokens(text:string){return Math.ceil(text.length/4);}

test('held-out facts outside the verbatim window are recovered by the digest within budget',async t=>{
 const {insert}=fixture(t);
 insert('long','conversation',{title:'Launch planning',preview:'',messageCount:60},1);
 let at=100;const windowStart=60-CONTINUATION_LIMITS.recentWindow;
 for(let i=0;i<30;i++){
  const fact=FACTS[i];
  const prompt=fact?`${fact[0]} is ${fact[1]}. Please remember that for the launch plan`:`${FILLER[i%FILLER.length]} ${i}`;
  insert(`u${String(i).padStart(2,'0')}`,'message',{role:'user',content:prompt,conversationId:'long',sourceIds:[]},at++);
  insert(`a${String(i).padStart(2,'0')}`,'message',{role:'assistant',content:{summary:fact?'Got it':'Sure','sections':[]},conversationId:'long',sourceIds:[]},at++);
 }
 const chats=conversationStore(environment.DB);
 const thread=(await chats.messages('owner','long',null,CONTINUATION_LIMITS.recentWindow))!;
 assert.equal(thread.messages.length,CONTINUATION_LIMITS.recentWindow);
 const windowText=thread.messages.map(turnText).join('\n');
 const started=performance.now();
 const digest=(await buildContinuation('owner','long',{now:at}))!;
 const latencyMs=performance.now()-started;
 assert.ok(digest);
 const heldOut=FACTS.filter((_,i)=>i*2<windowStart);
 const recall=(text:string)=>heldOut.filter(([,value])=>text.includes(value)).length/heldOut.length;
 const metrics={
  heldOutFacts:heldOut.length,
  windowOnlyRecall:recall(windowText),
  windowPlusDigestRecall:recall(`${windowText}\n${digest.summary}`),
  rawOlderTurnsTokens:tokens((await chats.messages('owner','long',null,100))!.messages.slice(0,digest.coveredCount).map(turnText).join('\n')),
  digestTokens:tokens(digest.summary),
  digestChars:digest.summary.length,
  quotedTurns:digest.messageRefs.length,
  coveredTurns:digest.coveredCount,
  buildLatencyMs:Math.round(latencyMs*10)/10,
  method:digest.method,
 };
 console.log(`B1_MEASUREMENT ${JSON.stringify(metrics)}`);
 assert.equal(metrics.windowOnlyRecall,0,'held-out facts are absent from the verbatim window by construction');
 assert.ok(metrics.windowPlusDigestRecall>=0.75,`digest recall ${metrics.windowPlusDigestRecall}`);
 assert.ok(metrics.digestTokens<=CONTINUATION_LIMITS.maxChars/4+1);
 assert.ok(metrics.digestTokens<metrics.rawOlderTurnsTokens,'the digest costs fewer tokens than replaying the covered turns');
 assert.ok(metrics.buildLatencyMs<2_000);
});
