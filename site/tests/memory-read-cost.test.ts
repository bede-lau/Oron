/**
 * Read-cost harness for conversationStore.ensureLegacy, the auto-memory learning job and whole-owner messageCount
 * recomputations. Plan-derived estimates (as d1-cost-inventory); the statement log (MEMORY_COST_OUT) is replayed against
 * a real D1 in workerd for measured rows_read (docs/memory-read-cost-2026-11-08/replay-d1.mjs).
 * Original header note: Numbers are EXPLAIN-QUERY-PLAN-derived ESTIMATES of rows visited in a
 * local SQLite copy of the real migrations, not measured D1 rows read (node:sqlite exposes no scanstatus). Run with
 * D1_INVENTORY_INDEXES=base (migrations 0000-0002) or v185 (0000-0003) and D1_INVENTORY_OUT=<file> to persist the report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'s'.repeat(40)};(globalThis as unknown as Data).__oronSchedulerEnv=environment;(globalThis as unknown as Data).__oronHealthUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-cost:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-cost:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-cost:env')return {format:'module',source:'export const env=globalThis.__oronSchedulerEnv;export function waitUntil(){}',shortCircuit:true};if(url==='oron-cost:identity')return {format:'module',source:'export async function getChatGPTUser(){return globalThis.__oronHealthUser;}',shortCircuit:true};return next(url,context);}});

const INDEXES='all';
type Row={sql:string;values:SQLInputValue[];plan:string[];estimate:number;note:string};
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};

function schema(sqlite:DatabaseSync){
 const files=readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort().map(f=>f.slice(0,-4));
 for(const f of files)for(const stmt of readFileSync(new URL(`../drizzle/${f}.sql`,import.meta.url),'utf8').split('--> statement-breakpoint'))if(stmt.trim())sqlite.exec(stmt);
}
/** Which positional bind feeds the first `?` after a column comparison such as `owner=?`. */
function bindFor(sql:string,column:RegExp,values:SQLInputValue[]):SQLInputValue|undefined{const m=column.exec(sql);if(!m)return undefined;const before=sql.slice(0,m.index+m[0].length);const n=(before.match(/\?/g)||[]).length;return values[n-1];}
function literal(sql:string,column:string):string|undefined{const m=new RegExp(column+"\\s*=\\s*'([^']*)'").exec(sql);return m?m[1]:undefined;}
/** Plan-derived estimate of rows the engine visits: index-prefix counts for SEARCH lines, table counts for SCAN lines, 1 for primary-key lookups. */
function estimate(sqlite:DatabaseSync,sql:string,values:SQLInputValue[]):{plan:string[];estimate:number;note:string}{
 let plan:string[]=[];
 try{plan=(sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...values) as {detail:string}[]).map(r=>r.detail);}catch(e){return {plan:[],estimate:0,note:'plan failed: '+(e as Error).message.slice(0,60)};}
 const count=(q:string,...b:SQLInputValue[])=>{try{return Number((sqlite.prepare(q).get(...b) as {n:number}).n);}catch{return 0;}};
 const resolve=(name:string)=>{if(['records','keys','telegram_updates'].includes(name))return name;const m=new RegExp(`\\b(records|keys|telegram_updates)(?:\\s+AS)?\\s+${name}\\b`,'i').exec(sql);return m?m[1]:name;};
 let total=0;const notes:string[]=[];
 for(const line of plan){
  if(/^(?:CO-ROUTINE|MATERIALIZE|USE TEMP B-TREE|COMPOUND|UNION|LIST SUBQUERY|SCALAR SUBQUERY|CORRELATED SCALAR SUBQUERY)/.test(line)){if(/CORRELATED/.test(line))notes.push('correlated subquery: inner cost repeats per outer row');continue;}
  let m:RegExpExecArray|null;
  if((m=/^SEARCH (\w+)(?: AS \w+)? USING (?:COVERING )?INDEX (\w+) \(([^)]*)\)/.exec(line))){
   const [,alias,index,terms]=m;const table=resolve(alias);
   if(/^sqlite_autoindex_/.test(index)&&/^(?:key|id)=\?$/.test(terms.trim())){total+=1;}
   else if(table==='records'&&index==='records_owner_kind'){
    const owner=bindFor(sql,/owner=\?/,values)??'owner';const kind=literal(sql,'kind')??bindFor(sql,/kind=\?/,values);
    total+=kind!==undefined&&/kind=\?/.test(terms)?count('SELECT count(*) AS n FROM records WHERE owner=? AND kind=?',owner,kind):count('SELECT count(*) AS n FROM records WHERE owner=?',owner);
   }else if(table==='records'&&index==='records_inbox_expiry'){const owner=bindFor(sql,/owner=\?/,values)??'owner',cutoff=bindFor(sql,/created_at<\?/,values);total+=count("SELECT count(*) AS n FROM records WHERE owner=? AND kind='inbox-draft' AND created_at<? AND (json_extract(data,'$.event.text')<>'' OR json_extract(data,'$.text')<>'')",owner,cutoff??0);notes.push('records_inbox_expiry (partial): rows = content-bearing drafts older than the cutoff');}
   else if(table==='records'&&index==='records_inbox_delivery'){const owner=bindFor(sql,/owner=\?/,values)??'owner';total+=count("SELECT count(*) AS n FROM records WHERE owner=? AND kind='inbox-draft' AND json_extract(data,'$.status') IN ('approved','sending')",owner);notes.push('records_inbox_delivery (partial): rows = approved/sending drafts, all providers (upper bound)');}
   else if(table==='records'&&/^records_inbox_/.test(index)){total+=count("SELECT count(*) AS n FROM records WHERE owner=? AND kind='inbox-draft'",bindFor(sql,/owner=\?/,values)??'owner');notes.push(index+' (partial): upper bound = all owner drafts');}
   else if(table==='records'&&index==='records_owner_message_conversation_created'){total+=count("SELECT count(*) AS n FROM records WHERE owner=? AND kind='message'",bindFor(sql,/owner=\?/,values)??'owner');notes.push('conversation index: upper bound = all owner messages');}
   else if(table==='keys'&&/key>/.test(terms)){const lo=bindFor(sql,/key(?: COLLATE BINARY)?>=?\?/,values),hi=bindFor(sql,/key(?: COLLATE BINARY)?<=?\?/,values);total+=lo!==undefined&&hi!==undefined?count('SELECT count(*) AS n FROM keys WHERE key>=? AND key<?',lo,hi):count('SELECT count(*) AS n FROM keys');}
   else if(/PRIMARY KEY|AUTOINDEX/.test(index)||/rowid=|id=\?/.test(terms)){total+=1;}
   else {total+=count(`SELECT count(*) AS n FROM ${table}`);notes.push('unknown index '+index+': table count');}
  }else if((m=/^SEARCH (\w+)(?: AS \w+)? USING (?:INTEGER )?PRIMARY KEY/.exec(line))){total+=1;}
  else if((m=/^SEARCH (\w+)(?: AS \w+)? USING (?:COVERING )?INDEX sqlite_autoindex_(\w+)_\d+ \((\w+)=\?\)/.exec(line))){total+=1;}
  else if((m=/^SCAN (\w+)(?: AS \w+)?/.exec(line))){const table=resolve(m[1]);if(table==='records'||table==='keys'||table==='telegram_updates'){total+=count(`SELECT count(*) AS n FROM ${table}`);notes.push('full scan of '+table);}else notes.push('scan '+table);}
  else if(/^SEARCH (\w+) USING (?:COVERING )?INDEX (\w+)$/.test(line)){total+=1;}
  else if((m=/^SEARCH (\w+) EXISTS USING (?:COVERING )?INDEX (\w+) \((\w+)=\?\)/.exec(line))){total+=1;}
  else notes.push('unparsed: '+line.slice(0,50));
 }
 return {plan,estimate:total,note:notes.join('; ')};
}

const SCALE=Number(process.env.MEMORY_COST_SCALE||1);
type Logged=Row&{scenario:string};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());schema(sqlite);
 const log:Logged[]=[];let scenario='';
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>{
  const record=()=>{if(scenario)log.push({scenario,sql,values,...estimate(sqlite,sql,values)});};
  return {bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>{record();return (sqlite.prepare(sql).get(...values) as Data|undefined)||null;},all:async()=>{record();return {results:sqlite.prepare(sql).all(...values) as Data[]};},run:async()=>{record();return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}};
 };
 environment.DB={prepare,batch:async(statements:Statement[])=>{const results=[];for(const stmt of statements)results.push(await stmt.run());return results;}};
 const insert=sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)'),key=sqlite.prepare('INSERT INTO keys VALUES(?,?,?)');
 const now=Date.now(),MIN=60_000;
 const N={messages:Math.round(20_000*SCALE),conversations:Math.round(400*SCALE),memories:Math.round(500*SCALE),jobs:Math.round(3_000*SCALE),documents:Math.round(1_500*SCALE),sources:30,runs:Math.round(100*SCALE),tombstones:50};
 key.run('owner','owner',0);
 key.run('settings:owner',JSON.stringify({timeZone:'Europe/London',memoryLearning:{enabled:true,updatedAt:now,generation:1}}),now);
 key.run('legacy-conversations:owner','complete',now);
 for(let i=0;i<N.conversations;i++)insert.run(`c${i}`,'owner','conversation',JSON.stringify({title:`Chat ${i}`,preview:'p',messageCount:Math.round(N.messages/N.conversations)}),now-i*MIN*30,now-i*MIN);
 for(let i=0;i<N.messages;i++)insert.run(`m${i}`,'owner','message',JSON.stringify({conversationId:`c${i%N.conversations}`,role:i%2?'assistant':'user',content:i%2?JSON.stringify({summary:'hello there '+i}):'hello I usually work from home '+i,sourceIds:i%7?[]:['s1'],memoryIds:i%50?[]:['mem1'],wikiIds:[],sourceRevisions:[]}),now-i*MIN,now-i*MIN);
 for(let i=0;i<N.memories;i++)insert.run(`mem${i}`,'owner','memory',JSON.stringify({origin:i%2?'auto':'user',title:`Fact ${i}`,content:'c',learned:{factKey:`k${i}`,evidence:[{anchorId:`m${i*2}`,conversationId:`c${(i*2)%N.conversations}`,quote:'q'}]}}),now-i*MIN,now-i*MIN);
 for(let i=0;i<N.jobs;i++)insert.run(`memory-job-${i}`,'owner','memory-learning-job',JSON.stringify({anchorKind:'message',anchorId:`m${i*2}`,status:i%40===0?'queued':i%41===0?'failed':'done',attempts:i%41===0?1:1}),now-i*MIN,now-i*MIN);
 for(let i=0;i<N.sources;i++)insert.run(`s${i}`,'owner','source',JSON.stringify({provider:'notion',status:'ready',revision:1,title:'t'}),now,now);
 for(let i=0;i<N.documents;i++)insert.run(`sd${i}`,'owner','source-document',JSON.stringify({sourceId:`s${i%N.sources}`,provider:'notion',documentId:`doc${i}`,learningBody:'body',url:'https://example.test/'+i,parentRevision:1}),now-i*MIN,now-i*MIN);
 for(let i=0;i<N.runs;i++)insert.run(`wf${i}`,'owner','workflow-run',JSON.stringify({status:'done',lineage:{contextMessageRefs:[{id:`m${i*3}`,conversationId:`c${(i*3)%N.conversations}`}]}}),now,now);
 for(let i=0;i<N.tombstones;i++)insert.run(`ft${i}`,'owner','forget-tombstone',JSON.stringify({targetKind:'memory',targetId:`gone${i}`,operationId:`op${i}`}),now,now);
 const seed={records:sqlite.prepare('SELECT * FROM records').all(),keys:sqlite.prepare('SELECT * FROM keys').all()};
 const counts=Object.fromEntries((sqlite.prepare('SELECT kind,count(*) AS n FROM records GROUP BY kind').all() as {kind:string;n:number}[]).map(r=>[r.kind,Number(r.n)]));
 return {sqlite,log,counts,N,seed,run:async<T>(name:string,fn:()=>Promise<T>)=>{scenario=name;try{return await fn();}finally{scenario='';}}};
}
function report(log:Logged[]){
 const scenarios=[...new Set(log.map(r=>r.scenario))];const lines:string[]=[];
 for(const name of scenarios){const rows=log.filter(r=>r.scenario===name);const total=rows.reduce((s,r)=>s+r.estimate,0);
  const shapes=new Map<string,{n:number;rows:number;plan:string;note:string}>();
  for(const r of rows){const k=r.sql.replace(/\s+/g,' ').slice(0,170);const e=shapes.get(k)||{n:0,rows:0,plan:r.plan.join(' | ').slice(0,220),note:r.note};e.n++;e.rows+=r.estimate;shapes.set(k,e);}
  lines.push(`=== ${name}: ${rows.length} statements, est. rows visited ${total}`,...[...shapes.entries()].sort((a,b)=>b[1].rows-a[1].rows).slice(0,8).map(([sql,e])=>`  ${String(e.rows).padStart(7)} rows  x${e.n}  ${sql}\n           plan: ${e.plan}${e.note?`\n           note: ${e.note}`:''}`));}
 return lines.join('\n');
}
test('memory read-cost harness: ensureLegacy, learning job, whole-owner messageCount recomputes (plan-derived estimates; log replayed on real D1 separately)',async t=>{
 const f=fixture(t);
 const {conversationStore}=await import('../lib/oron/conversations.ts');const chats=conversationStore(environment.DB as D1Database);
 await f.run('ensureLegacy warm (marker present): per list/search/defaultConversation call',()=>chats.ensureLegacy('owner'));
 await f.run('setup: drop legacy marker',()=>(environment.DB as D1Database).prepare("DELETE FROM keys WHERE key=?").bind('legacy-conversations:owner').run());
 await f.run('ensureLegacy cold (marker absent, no legacy rows): first call after marker loss',()=>chats.ensureLegacy('owner'));
 await f.run('defaultConversation (Telegram, jobs, inbox advisories, scheduling)',()=>chats.defaultConversation('owner'));
 await f.run('list(owner) first page',()=>chats.list('owner'));
 await f.run("search(owner,'hello work')",()=>chats.search('owner','hello work'));
 const {memoryLearningStatus,refreshAutoMemory}=await import('../lib/oron/auto-memory.ts');
 await f.run('memoryLearningStatus (learning on): web status, end of every refresh',()=>memoryLearningStatus('owner'));
 await f.run('refreshAutoMemory limit 4 (learning on; anchors skip without SITE_ORIGIN, so selection/backfill/claim only)',()=>refreshAutoMemory('owner',{limit:4,budgetMs:5000}));
 await f.run('forgetSources(owner,[s1]) incl. whole-owner messageCount recompute',()=>chats.forgetSources('owner',['s1']));
 await f.run('forgetMemories(owner,[mem1]) incl. whole-owner messageCount recompute',()=>chats.forgetMemories('owner',['mem1'],'op-x'));
 await f.run('remove(owner,c5): conversation delete',()=>chats.remove('owner','c5'));
 const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
 await f.run('forgetPrivateRecord(memory mem3): closure read, fences, chat cleanup, workflow purge',()=>forgetPrivateRecord('owner','memory','mem3'));
 const text=`Fixture (scale ${SCALE}): ${JSON.stringify(f.counts)}\n`+report(f.log);console.log(text);
 if(process.env.MEMORY_COST_OUT){writeFileSync(process.env.MEMORY_COST_OUT,JSON.stringify({scale:SCALE,counts:f.counts,seed:{records:f.seed.records,keys:f.seed.keys},log:f.log.map(r=>({scenario:r.scenario,sql:r.sql,values:r.values,estimate:r.estimate,plan:r.plan}))}));writeFileSync(process.env.MEMORY_COST_OUT.replace(/\.json$/,'')+'.txt',text+'\n');}
 assert.ok(f.log.length>0);
});
