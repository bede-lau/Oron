/**
 * D1 cost inventory on representative fixtures. Numbers are EXPLAIN-QUERY-PLAN-derived ESTIMATES of rows visited in a
 * local SQLite copy of the real migrations, not measured D1 rows read (node:sqlite exposes no scanstatus). Run with
 * D1_INVENTORY_INDEXES=base (migrations 0000-0002) or v185 (0000-0003) and D1_INVENTORY_OUT=<file> to persist the report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {readFileSync,writeFileSync} from 'node:fs';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'s'.repeat(40)};(globalThis as unknown as Data).__oronSchedulerEnv=environment;(globalThis as unknown as Data).__oronHealthUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-cost:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-cost:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-cost:env')return {format:'module',source:'export const env=globalThis.__oronSchedulerEnv;export function waitUntil(){}',shortCircuit:true};if(url==='oron-cost:identity')return {format:'module',source:'export async function getChatGPTUser(){return globalThis.__oronHealthUser;}',shortCircuit:true};return next(url,context);}});

const INDEXES=process.env.D1_INVENTORY_INDEXES==='v185'?'v185':'base';
type Row={sql:string;values:SQLInputValue[];plan:string[];estimate:number;note:string};
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};

function schema(sqlite:DatabaseSync){
 const files=['0000_nice_vertigo','0001_sturdy_the_initiative','0002_dark_franklin_richards',...(INDEXES==='v185'?['0003_inbox_outbox_indexes']:[])];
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

function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());schema(sqlite);
 const log:Row[]=[];let recording=false;
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>{
  const record=()=>{if(recording)log.push({sql,values,...estimate(sqlite,sql,values)});};
  return {bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>{record();return (sqlite.prepare(sql).get(...values) as Data|undefined)||null;},all:async()=>{record();return {results:sqlite.prepare(sql).all(...values) as Data[]};},run:async()=>{record();return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}};
 };
 environment.DB={prepare,batch:async(statements:Statement[])=>{const results=[];for(const stmt of statements)results.push(await stmt.run());return results;}};
 const insert=sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)'),key=sqlite.prepare('INSERT INTO keys VALUES(?,?,?)');
 const now=Date.now(),DAY=86_400_000;
 key.run('owner','owner',0);
 key.run('settings:owner',JSON.stringify({telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'}),now);
 // Representative single-owner volumes after months of use (assumed, not production counts).
 for(let i=0;i<2000;i++)insert.run(`m${i}`,'owner','message',JSON.stringify({conversationId:`c${i%40}`,role:i%2?'user':'assistant',text:'x'.repeat(200)}),now-(i*37_000),now-(i*37_000));
 for(let i=0;i<300;i++)insert.run(`d${i}`,'owner','inbox-draft',JSON.stringify({text:i%3?'reply':'',event:{provider:'whatsapp',accountId:'acct',chatId:'c',text:'hello',senderName:'n',receivedAt:now-i*DAY/10},status:['superseded','sent','draft','approved'][i%4],expiresAt:now+60_000,revision:1,evidence:[],citations:[],connectionGuards:[]}),now-i*DAY/10,now-i*DAY/10);
 for(let i=0;i<40;i++)insert.run(`s${i}`,'owner','source',JSON.stringify({provider:'public-page',title:'t',connectionMode:'owner',content:'x'.repeat(500)}),now,now);
 for(let i=0;i<150;i++)insert.run(`mem${i}`,'owner','memory',JSON.stringify({text:'fact',status:'active'}),now,now);
 for(let i=0;i<120;i++)insert.run(`mlj${i}`,'owner','memory-learning-job',JSON.stringify({status:i%5?'done':'queued',messageId:`m${i}`}),now,now);
 for(let i=0;i<30;i++)insert.run(`job${i}`,'owner','job',JSON.stringify({type:'reminder',status:'active',nextRunAt:now+DAY,schedule:{type:'daily',time:'09:00'},timeZone:'Europe/London'}),now,now);
 for(let i=0;i<300;i++)insert.run(`run${i}`,'owner','job-run',JSON.stringify({jobId:`job${i%30}`,status:'sent',scheduledFor:now-i*DAY}),now-i*DAY,now-i*DAY);
 for(let i=0;i<200;i++)insert.run(`ev${i}`,'owner','event',JSON.stringify({type:'note',status:'handled'}),now-i*1000,now-i*1000);
 for(let i=0;i<50;i++)insert.run(`w${i}`,'owner','watch',JSON.stringify({kind:'watch',status:'active',nextCheckAt:now+DAY,title:'t'}),now,now);
 for(let i=0;i<20;i++)insert.run(`f${i}`,'owner','followup',JSON.stringify({kind:'followup',status:'open',dueAt:now+DAY,title:'t'}),now,now);
 for(let i=0;i<60;i++)insert.run(`wf${i}`,'owner','workflow-run',JSON.stringify({status:'done'}),now,now);
 for(let i=0;i<150;i++)key.run(`scheduler:nonce:${i.toString(16).padStart(16,'0')}`,'1',now-20*60_000);
 for(let i=0;i<300;i++)key.run(`proactive-email:owner:legacy:event:${i}`,JSON.stringify({status:'sent'}),now-i*1000);
 for(let i=0;i<100;i++)key.run(`inbox-review:owner:${i}`,JSON.stringify({expiresAt:now+1000}),now);
 const tables={records:Number((sqlite.prepare('SELECT count(*) AS n FROM records').get() as {n:number}).n),keys:Number((sqlite.prepare('SELECT count(*) AS n FROM keys').get() as {n:number}).n)};
 return {sqlite,log,tables,start:()=>{log.length=0;recording=true;},stop:()=>{recording=false;}};
}
const {POST:ROUTE_POST}=await import('../app/api/[...path]/route.ts');
const service=await import('./fixtures/scheduler-service/index.mjs');
const SECRET='s'.repeat(40);

function report(name:string,status:string,log:Row[]){
 const total=log.reduce((s,r)=>s+r.estimate,0);
 const shapes=new Map<string,{n:number;rows:number;plan:string;note:string}>();
 for(const r of log){const k=r.sql.replace(/\s+/g,' ').slice(0,150);const e=shapes.get(k)||{n:0,rows:0,plan:r.plan.join(' | ').slice(0,160),note:r.note};e.n++;e.rows+=r.estimate;shapes.set(k,e);}
 const top=[...shapes.entries()].sort((a,b)=>b[1].rows-a[1].rows).slice(0,10);
 return [`=== ${name} [${status}] indexes=${INDEXES}: ${log.length} statements, ${shapes.size} distinct shapes, est. rows visited ${total}`,
  ...top.map(([sql,e])=>`  ${String(e.rows).padStart(6)} rows  x${e.n}  ${sql}\n          plan: ${e.plan}${e.note?`\n          note: ${e.note}`:''}`)].join('\n');
}

test('D1 cost inventory per background workload (plan-derived estimates on fixtures)',async t=>{
 const f=fixture(t);const out:string[]=[`D1 cost inventory, indexes=${INDEXES}; fixture volumes: records=${f.tables.records}, keys=${f.tables.keys}. ESTIMATES from EXPLAIN QUERY PLAN on node:sqlite (no scanstatus available); not D1 rows read.`];
 f.start();const tick=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:service.tickHeaders(SECRET) as Record<string,string>,body:'{}'}));f.stop();
 out.push(report('signed full tick (idle: nothing due, Telegram polling, Google not connected)',String(tick.status),[...f.log]));
 assert.equal(tick.status,200);
 const tickLog=[...f.log];
 // Plan-level guarantees for the idle tick (estimates, but the plan shapes are exact): no owner-wide count without a kind bound, no full keys scan.
 assert.ok(!tickLog.some(r=>r.plan.some(line=>/records_owner_kind \(owner=\?\)$/.test(line))),'no owner-wide records scan (memoryLearningStatus) while learning is off');
 assert.ok(!tickLog.some(r=>r.plan.some(line=>/^SCAN keys/.test(line))),'no full keys scan in the tick');
 f.start();const goals=await ROUTE_POST(new Request('http://localhost/api/service/goals',{method:'POST',body:'{}'}));f.stop();
 out.push(report('narrow goal tick POST /api/service/goals',String(goals.status),[...f.log]));
 const inbox=(await import('../lib/oron/inbox.ts')).ownerInbox();
 f.start();await inbox.maintain('owner');f.stop();out.push(report('bridge outbox poll: inbox.maintain (every 2.5 s per connected bridge)','direct',[...f.log]));
 f.start();await inbox.claimDelivery('owner','whatsapp','acct').catch(()=>undefined);f.stop();out.push(report('bridge outbox poll: inbox.claimDelivery','direct',[...f.log]));
 f.start();await inbox.drain('owner');f.stop();out.push(report('tick segment: inbox.drain','direct',[...f.log]));
 const {refreshAutoMemory,refreshAutoMemoryForTick}=await import('../lib/oron/auto-memory.ts');
 f.start();await refreshAutoMemory('owner',{limit:4,budgetMs:2000});f.stop();out.push(report('web/API path: refreshAutoMemory with full learning status (learning disabled)','direct',[...f.log]));
 f.start();await refreshAutoMemoryForTick('owner',{limit:4,budgetMs:2000});f.stop();out.push(report('tick segment: refreshAutoMemoryForTick (learning disabled)','direct',[...f.log]));
 const {checkProactiveEmail}=await import('../lib/oron/proactive-email.ts');
 f.start();await checkProactiveEmail('owner').catch(()=>undefined);f.stop();out.push(report('tick segment: checkProactiveEmail (Google not connected)','direct',[...f.log]));
 const {codegraphService}=await import('../lib/oron/codegraph.ts');
 f.start();await codegraphService('owner',new Request('http://localhost/api/service/codegraph/claim',{method:'POST',body:JSON.stringify({})}),'claim').catch(()=>undefined);f.stop();out.push(report('codegraph bridge: claim','direct',[...f.log]));
 const text=out.join('\n\n');console.log(text);
 if(process.env.D1_INVENTORY_OUT)writeFileSync(process.env.D1_INVENTORY_OUT,text+'\n');
});
