/**
 * Contracts around the whole-owner messageCount recount and the learning candidate backlog, on the real migrations in node:sqlite
 * with the production store modules: a concurrent append between the dependency read and the deleting batch is still counted;
 * legacy messages without sourceIds are still erased by forgetSources; the recount is exact with and without the 0002 partial
 * conversation index; the backlog "remaining" counts stored candidates even when anchor() would reject them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {readFileSync,readdirSync} from 'node:fs';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'s'.repeat(40)};(globalThis as unknown as Data).__oronSchedulerEnv=environment;(globalThis as unknown as Data).__oronHealthUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-cost:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-cost:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-cost:env')return {format:'module',source:'export const env=globalThis.__oronSchedulerEnv;export function waitUntil(){}',shortCircuit:true};if(url==='oron-cost:identity')return {format:'module',source:'export async function getChatGPTUser(){return globalThis.__oronHealthUser;}',shortCircuit:true};return next(url,context);}});
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:<T=Data>()=>Promise<T|null>;all:<T=Data>()=>Promise<{results:T[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void},options:{dropConversationIndex?:boolean}={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 for(const f of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())for(const stmt of readFileSync(new URL(`../drizzle/${f}`,import.meta.url),'utf8').split('--> statement-breakpoint'))if(stmt.trim())sqlite.exec(stmt);
 if(options.dropConversationIndex)sqlite.exec('DROP INDEX records_owner_message_conversation_created');
 const hooks:{beforeBatch?:()=>void}={};
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>(sqlite.prepare(sql).get(...values) as never)||null,all:async()=>({results:sqlite.prepare(sql).all(...values) as never}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{hooks.beforeBatch?.();hooks.beforeBatch=undefined;const results=[];for(const stmt of statements)results.push(await stmt.run());return results;}};
 const now=Date.now();const insert=sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('legacy-conversations:owner','complete',now);
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify({memoryLearning:{enabled:true,updatedAt:now,generation:1}}),now);
 for(const c of ['c1','c2','c3','cEmpty'])insert.run(c,'owner','conversation',JSON.stringify({title:c,preview:'',messageCount:7}),now,now);
 let i=0;const message=(conversationId:string,data:Record<string,unknown>)=>{insert.run(`m${++i}`,'owner','message',JSON.stringify({conversationId,role:'user',content:'hello',memoryIds:[],wikiIds:[],...data}),now+i,now+i);return `m${i}`;};
 // c1: two messages citing source s1, one legacy message without sourceIds (dependency branch json_type IS NULL), one unrelated.
 message('c1',{sourceIds:['s1']});message('c1',{sourceIds:['s1']});message('c1',{content:'legacy',sourceIds:undefined});message('c1',{sourceIds:[]});
 // c2: unrelated messages only. c3: one citing s1.
 message('c2',{sourceIds:[]});message('c2',{sourceIds:[]});message('c3',{sourceIds:['s1'],memoryIds:['mem1']});
 insert.run('mem1','owner','memory',JSON.stringify({title:'t',content:'c'}),now,now);
 const trueCounts=()=>Object.fromEntries((sqlite.prepare("SELECT c.id,(SELECT COUNT(*) FROM records m WHERE m.owner='owner' AND m.kind='message' AND m.data ->> '$.conversationId'=c.id) AS n FROM records c WHERE c.owner='owner' AND c.kind='conversation'").all() as {id:string;n:number}[]).map(r=>[r.id,Number(r.n)]));
 const storedCounts=()=>Object.fromEntries((sqlite.prepare("SELECT id,json_extract(data,'$.messageCount') AS n FROM records WHERE owner='owner' AND kind='conversation'").all() as {id:string;n:number}[]).map(r=>[r.id,Number(r.n)]));
 return {sqlite,hooks,message,trueCounts,storedCounts};
}
for(const dropConversationIndex of [false,true])test(`forgetSources: a message appended between the dependency read and the deleting batch is counted; legacy sourceIds-less messages are erased; every stored count equals a fresh COUNT (conversation index ${dropConversationIndex?'dropped':'present'})`,async t=>{
 const f=fixture(t,{dropConversationIndex});
 const {conversationStore}=await import('../lib/oron/conversations.ts');const chats=conversationStore(environment.DB as D1Database);
 // Races with the dependency SELECT: appends landing before the batch commits (one into a chat that loses rows, one into an untouched chat, one into the empty chat).
 f.hooks.beforeBatch=()=>{f.message('c1',{sourceIds:[]});f.message('c2',{sourceIds:[]});f.message('cEmpty',{sourceIds:[]});};
 const result=await chats.forgetSources('owner',['s1']);
 assert.equal(result.deletedMessages,4,'two s1 citations in c1, the legacy message without sourceIds, and the s1 citation in c3');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='message' AND json_extract(data,'$.content')='legacy'").get()!.n,0,'the json_type(sourceIds) IS NULL branch still erases legacy messages');
 assert.deepEqual(f.storedCounts(),f.trueCounts(),'stored counts equal fresh counts after the batch, including the racing appends');
 assert.deepEqual(f.storedCounts(),{c1:2,c2:3,c3:0,cEmpty:1});
 // A later deletion that empties a chat writes 0, never a stale value.
 f.hooks.beforeBatch=undefined;await chats.forgetMemories('owner',['mem-none'],'op-1');
 f.sqlite.prepare("DELETE FROM records WHERE kind='message' AND json_extract(data,'$.conversationId')='cEmpty'").run();
 await chats.forgetSources('owner',['s-none']);
 assert.deepEqual(f.storedCounts(),f.trueCounts());assert.equal(f.storedCounts().cEmpty,0);
});
test('forgetMemories and the workflow purge recount in the same batch as their deletes; counts match a fresh COUNT after racing appends',async t=>{
 const f=fixture(t);
 const {conversationStore}=await import('../lib/oron/conversations.ts');const chats=conversationStore(environment.DB as D1Database);
 f.hooks.beforeBatch=()=>{f.message('c3',{sourceIds:[]});};
 const result=await chats.forgetMemories('owner',['mem1'],'op-2');
 assert.equal(result.deletedMessages,1);assert.deepEqual(f.storedCounts(),f.trueCounts());assert.equal(f.storedCounts().c3,1,'the racing append into c3 survives and is counted');
 const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('mem2','owner','memory',JSON.stringify({title:'t2',content:'c'}),1,1);
 const answer=f.message('c2',{role:'assistant',workflowRunId:'wf1',memoryIds:[]});const recalled=f.message('c1',{memoryIds:['mem2']});
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('wf1','owner','workflow-run',JSON.stringify({status:'done',lineage:{contextMessageRefs:[{id:recalled,conversationId:'c1'}]}}),1,1);
 f.hooks.beforeBatch=()=>{f.message('c2',{sourceIds:[]});};
 const forgotten=await forgetPrivateRecord('owner','memory','mem2');
 assert.ok(forgotten.forgotten.messageIds.includes(recalled)&&forgotten.forgotten.messageIds.includes(answer),'the recalled message and the workflow answer are purged');
 assert.deepEqual(f.storedCounts(),f.trueCounts(),'after the memory cleanup and the workflow purge every count is fresh');
});
test('learning backlog: remaining counts stored candidates by predicate, not anchor validity, and a job in any status removes its anchor from the backlog',async t=>{
 const f=fixture(t);
 const {memoryLearningStatus}=await import('../lib/oron/auto-memory.ts');
 const before=await memoryLearningStatus('owner');
 const orphan=f.message('c-missing',{sourceIds:[]});// its conversation does not exist: anchor() would return null, yet it is a stored candidate
 const after=await memoryLearningStatus('owner');
 assert.equal(after.backfill.remaining,before.backfill.remaining+1,'an anchor that anchor() would reject still counts as backlog until a job row exists for it');
 for(const status of ['queued','running','done','skipped','failed']){
  f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('job-'+status,'owner','memory-learning-job',JSON.stringify({anchorKind:'message',anchorId:orphan,status}),1,1);
  const withJob=await memoryLearningStatus('owner');
  assert.equal(withJob.backfill.remaining,before.backfill.remaining+(status==='queued'||status==='running'?1:status==='failed'?1:0),`status ${status}: the stored predicate no longer counts the anchor; queue/retry counters follow their own rules`);
  f.sqlite.prepare("DELETE FROM records WHERE id=?").run('job-'+status);
 }
});

for(const dropConversationIndex of [false,true])test(`recount with mixed-type JSON conversationIds equals the original correlated COUNT under TEXT affinity (conversation index ${dropConversationIndex?'dropped':'present'})`,async t=>{
 const f=fixture(t,{dropConversationIndex});
 const {messageCountRecount}=await import('../lib/oron/conversations.ts');
 const insert=f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');let n=100;
 for(const id of ['1','01','1.0','1000.0','1e3','true','0','-0','abc','ABC','','null','[1]','9007199254740993','x y','ünï'])insert.run(id,'owner','conversation',JSON.stringify({messageCount:99}),1,1);
 for(const cid of [1,1,'1',true,1.0,'1.0',1000,1e3,'1e3','01',0,-0,false,'0','abc','ABC','',null,undefined,'null',[1],'[1]',{a:1},9007199254740993,'9007199254740993',' 1','1 ','x y','ünï','ÜNÏ',2,'2'])insert.run(`mx${++n}`,'owner','message',JSON.stringify({role:'user',...(cid===undefined?{}:{conversationId:cid})}),1,1);
 await messageCountRecount(environment.DB as D1Database,'owner').run();
 // Oracle: the original correlated form, evaluated fresh.
 const expected=Object.fromEntries((f.sqlite.prepare("SELECT c.id,(SELECT COUNT(*) FROM records m WHERE m.owner=c.owner AND m.kind='message' AND m.data ->> '$.conversationId'=c.id) AS n FROM records c WHERE c.owner='owner' AND c.kind='conversation'").all() as {id:string;n:number}[]).map(r=>[r.id,Number(r.n)]));
 assert.deepEqual(f.storedCounts(),expected);
 assert.equal(expected['1'],5,'numeric 1, boolean true and the text "1" all count towards conversation "1", as in the original');assert.equal(expected['0'],4);assert.equal(expected['true'],0);
});
