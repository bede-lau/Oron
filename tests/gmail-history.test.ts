import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data,RecordItem} from '../lib/oron/store.ts';

const environment:Data={OPENAI_API_KEY:'fixture-key'};
(globalThis as unknown as Data).__oronGmailHistoryEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-gmail-history:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-gmail-history:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-gmail-history:env')return {format:'module',source:'export const env=globalThis.__oronGmailHistoryEnv;',shortCircuit:true};
  if(url==='oron-gmail-history:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 },
});
const {searchGmailHistory,assertGmailHistoryConnection,gmailHistoryConnectionGuard,shouldSearchGmailHistory}=await import('../lib/oron/gmail-history.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare};
 const insert=(id:string,kind:string,data:Data,owner='owner')=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,owner,kind,JSON.stringify(data));
 const configure=(owner='owner',value:Data={googleAccessToken:'cipher-access',googleRefreshToken:'cipher-refresh'})=>sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:'+owner,JSON.stringify(value),1);
 return {sqlite,insert,configure};
}
const gmail=(id:string,subject:string,body:string,partial=false)=>({id:`gmail:${id}`,title:subject,url:`https://mail.google.com/mail/u/0/#inbox/${id}`,content:body,updatedAt:'2025-01-02T03:04:05.000Z',metadata:{messageId:id,from:'person@example.test',date:'Thu, 2 Jan 2025 03:04:05 +0000',partial}});
const datedGmail=(id:string,subject:string,body:string,date='Fri, 16 Oct 2026 10:00:00 +0100')=>{const result=gmail(id,subject,body);result.metadata.date=date;return result;};
const source:RecordItem={id:'gmail-source',createdAt:1,updatedAt:1,provider:'gmail',status:'ready',accessStatus:'available',revision:7};

test('retrieves an archived older Gmail match live, bounds evidence, and preserves the exact all-mail URL',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 const calls:{query:string;limit:number;selection:unknown}[]=[];
 const result=await searchGmailHistory('owner','Search my full Gmail history for the 2021 train booking confirmation',[source],{
  planner:async()=>['subject:(train booking) after:2021/01/01 before:2022/01/01'],getToken:async()=> 'token',
  createClient:()=>({listGmail:async(query:string,limit:number,selection:unknown)=>{calls.push({query,limit,selection});return [gmail('archived_2021','Train booking confirmation','Older archived receipt with platform details.')];}}),
 });
 assert.equal(result.status,'searched');assert.equal(calls.length,1);assert.equal(calls[0].limit,8);assert.deepEqual(calls[0].selection,{});assert.doesNotMatch(calls[0].query,/in:inbox|newer_than/i);
 assert.equal(result.documents[0].url,'https://mail.google.com/mail/u/0/#all/archived_2021');assert.match(result.documents[0].content,/Subject: Train booking confirmation/);assert.equal(result.documents[0].sourceId,source.id);assert.ok(gmailHistoryConnectionGuard(result));
});

test('strict saved-source scope and questions for other providers skip a live mailbox search',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();let calls=0;
 const client={listGmail:async()=>{calls++;return [];}};
 const selected=await searchGmailHistory('owner','From my Gmail, find the booking',[source],{sourceIds:[source.id],getToken:async()=> 'token',createClient:()=>client});
 const drive=await searchGmailHistory('owner','From my Google Drive file, what is the launch date?',[source],{getToken:async()=> 'token',createClient:()=>client});
 assert.equal(selected.status,'skipped');assert.equal(drive.status,'skipped');assert.equal(calls,0);
 assert.equal(shouldSearchGmailHistory('Hi!'),false);assert.equal(shouldSearchGmailHistory('My flight confirmation'),true);
});

test('does not issue an empty whole-mailbox search and limits live retrieval to eight messages and 48KB',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();let calls=0;
 const noTopic=await searchGmailHistory('owner','Search my full Gmail history',[source],{planner:async()=>[],getToken:async()=> 'token',createClient:()=>({listGmail:async()=>{calls++;return [];}})});
 assert.equal(noTopic.status,'skipped');assert.equal(calls,0);
 const rows=Array.from({length:12},(_,i)=>gmail(`m${i}`,`Receipt ${i}`,'x'.repeat(12_000)));
 const result=await searchGmailHistory('owner','Find my receipt',[source],{planner:async()=>['receipt'],getToken:async()=> 'token',createClient:()=>({listGmail:async()=>rows})});
 assert.equal(result.documents.length,4);assert.ok(result.documents.every(row=>row.content.length<=12_000));assert.ok(result.documents.reduce((sum,row)=>sum+row.content.length,0)<=48_000);
});

test('requires an owned eligible Gmail anchor before reading and rejects source and connection races',async t=>{
 const {sqlite,insert,configure}=fixture(t);const foreign:RecordItem={...source,id:'foreign-gmail'};insert(foreign.id,'source',foreign,'other');configure('other');let reads=0;
 const denied=await searchGmailHistory('owner','Find my receipt',[foreign],{planner:async()=>['receipt'],getToken:async()=>{reads++;return 'token';},createClient:()=>({listGmail:async()=>[]})});
 assert.equal(denied.status,'unavailable');assert.equal(reads,0);
 insert(source.id,'source',source);configure();
 await assert.rejects(searchGmailHistory('owner','Find my receipt',[source],{planner:async()=>['receipt'],getToken:async()=>{sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',8) WHERE id=?").run(source.id);return 'token';},createClient:()=>({listGmail:async()=>[]})}),/source changed/);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',7) WHERE id=?").run(source.id);
 const result=await searchGmailHistory('owner','Find my receipt',[source],{planner:async()=>['receipt'],getToken:async()=> 'token',createClient:()=>({listGmail:async()=>[gmail('one','Receipt','Useful receipt')]})});
 sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({googleAccessToken:'different-access',googleRefreshToken:'different-refresh'}),'settings:owner');
 await assert.rejects(assertGmailHistoryConnection('owner',result),/connection changed/);
});

test('uses a topic-and-date fallback after an empty planner result or wrong valid planner result',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();const emptyQueries:string[]=[];
 const empty=await searchGmailHistory('owner','Search my Gmail history: what was in the Daily Digest email dated 29 December 2025? Keep it under 50 words and cite the exact email.',[source],{planner:async()=>[],getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{emptyQueries.push(query);return [];}})});
 assert.equal(empty.status,'searched');assert.deepEqual(emptyQueries,['daily digest after:2025/12/28 before:2025/12/30']);assert.equal(empty.documents.length,0);
 const wrongQueries:string[]=[];
 const found=await searchGmailHistory('owner','From my Gmail, find the Home Living Exhibition invitation sent on 20 February 2024. What dates and opening hours does it give?',[source],{planner:async()=>['subject:wrong'],getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{wrongQueries.push(query);return query==='subject:wrong'?[]:[gmail('fallback','Home Living Exhibition','Opening hours')];}})});
 assert.deepEqual(wrongQueries,['subject:wrong','home living exhibition after:2024/02/19 before:2024/02/21']);assert.equal(found.documents[0].title,'Home Living Exhibition');
 const eventQueries:string[]=[];
 await searchGmailHistory('owner','Find my flight confirmation for 20 February 2024',[source],{planner:async()=>[],getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{eventQueries.push(query);return [];}})});
 assert.deepEqual(eventQueries,['flight confirmation']);
});

test('newest-digest searches select by digest identity rather than story topic',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 const cases=[
  {
   question:'In my newest Medium digest, who authored the story about tabular foundation models, and what publication is shown beneath their name? Under 35 words; include the exact email source.',
   query:'medium digest',
   message:gmail('1a1513e84c0cf3dd','Are Tabular Foundation Models Ready to Replace Gradient Boosting Models? | Hamza Boulahia in Towards AI','Hamza Boulahia\nTowards AI'),
   from:'Medium Daily Digest <digest@medium.example>',
  },
  {
   question:'In my latest Acme digest, what does the email say about Project Cedar, and who sent it? Keep it brief.',
   query:'acme digest',
   message:gmail('cedar','Project Cedar rollout notes','Alice sent the rollout notes.'),
   from:'Acme Daily Digest <digest@acme.example>',
  },
 ];
 for(const item of cases){
  const queries:string[]=[];const limits:number[]=[];let plans=0;
  item.message.metadata.from=item.from;
  const result=await searchGmailHistory('owner',item.question,[source],{planner:async()=>{plans++;return [];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string,limit:number)=>{queries.push(query);limits.push(limit);return query===item.query?[item.message]:[];}})});
  assert.deepEqual(queries,[item.query],item.question);
  assert.deepEqual(limits,[1],item.question);
  assert.equal(plans,0,item.question);
  const searchable=`${item.message.title} ${item.message.metadata.from} ${item.message.content}`.toLocaleLowerCase();
  for(const term of item.query.split(' '))assert.match(searchable,new RegExp(`(?:^|[^\\p{L}\\p{N}])${term}(?=$|[^\\p{L}\\p{N}])`,'u'),`query term ${term} must match the fixture's subject, sender, or body`);
  assert.deepEqual(result.documents.map(document=>document.id),[`gmail:${item.message.metadata.messageId}`],item.question);
  assert.match(result.coverage,/newest email matching the requested digest terms/,item.question);
 }
 const missQueries:string[]=[];const missLimits:number[]=[];let missPlans=0;
 const miss=await searchGmailHistory('owner',cases[0].question,[source],{planner:async()=>{missPlans++;return ['from:invented@example.test tabular foundation models'];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string,limit:number)=>{missQueries.push(query);missLimits.push(limit);return [];}})});
 assert.deepEqual(missQueries,['medium digest']);assert.equal(missPlans,0);assert.deepEqual(miss.documents,[],'a latest-digest request with no match must not invent a sender or source');
 assert.deepEqual(missLimits,[1]);
});

test('newer digest without the requested story is not replaced by an older topical digest',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();const queries:string[]=[];const limits:number[]=[];let plans=0;
 const newest=gmail('newest','Medium Daily Digest — Monday','A new issue with a different set of stories.');
 newest.metadata.from='Medium Daily Digest <digest@medium.example>';
 const older=gmail('older','Tabular Foundation Models — Medium Digest','The older issue contains the requested story.');
 older.metadata.from='Medium Daily Digest <digest@medium.example>';
 const result=await searchGmailHistory('owner','In my newest Medium digest, who authored the story about tabular foundation models, and what publication is shown beneath their name? Under 35 words; include the exact email source.',[source],{planner:async()=>{plans++;return ['tabular foundation models'];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string,limit:number)=>{queries.push(query);limits.push(limit);return query==='medium digest'?[newest]:query==='medium digest tabular foundation models'?[older]:[];}})});
 assert.deepEqual(queries,['medium digest']);assert.deepEqual(limits,[1]);assert.equal(plans,0);
 assert.deepEqual(result.documents.map(document=>document.id),['gmail:newest']);
 assert.doesNotMatch(result.documents[0].content,/tabular foundation models/i);
 assert.match(result.coverage,/newest email matching the requested digest terms/);
});

test('newsletter optimization leaves relative dates and subject conditions to the planner',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 const cases=[
  ['In my newest Medium digest this week, who authored the story about tabular foundation models, and what publication is shown beneath their name? Under 35 words; include the exact email source.','medium tabular foundation models newer_than:7d'],
  ['In my newest Medium digest, who authored the story about tabular foundation models since Monday, and what publication is shown beneath their name? Under 35 words; include the exact email source.','medium tabular foundation models after:2026/10/18'],
  ['In my newest Medium digest, what subject mentions tabular foundation models, and who authored it? Under 35 words; include the exact email source.','subject:tabular foundation models medium'],
 ] as const;
 for(const [question,plannedQuery] of cases){
  let plans=0;const queries:string[]=[];
  const result=await searchGmailHistory('owner',question,[source],{planner:async()=>{plans++;return [plannedQuery];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return query===plannedQuery?[gmail('constrained','Matching subject','Evidence')]:[];}})});
  assert.equal(plans,1,question);assert.deepEqual(queries,[plannedQuery],question);assert.equal(result.documents[0].id,'gmail:constrained',question);
 }
});

test('newsletter optimization leaves negative terms in either topic or digest label to the planner',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 const cases=[
  ['In my newest Medium digest, who authored the story about Project Cedar not Project Oak, and what publication is shown beneath their name? Under 35 words; include the exact email source.','medium project cedar -project oak'],
  ['In my newest excluding Medium digest, who authored the story about Project Cedar, and what publication is shown beneath their name? Under 35 words; include the exact email source.','-medium project cedar'],
 ] as const;
 for(const [question,plannedQuery] of cases){
  let plans=0;const queries:string[]=[];
  const result=await searchGmailHistory('owner',question,[source],{planner:async()=>{plans++;return [plannedQuery];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return query===plannedQuery?[gmail('negative','Project Cedar','Evidence')]:[];}})});
  assert.equal(plans,1,question);assert.deepEqual(queries,[plannedQuery],question);assert.equal(result.documents[0].id,'gmail:negative',question);
 }
});

test('topic fast path yields to explicit Gmail constraints so the planner query is preserved',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 const cases=[
  ['Find my email about Project Oak and who sent it from Alice','from:(alice@example.test) project oak'],
  ['Find my email about Project Oak and what was the subject "Project Oak Launch"?','subject:"Project Oak Launch" project oak'],
  ['Find my email about Project Oak and what was in my inbox?','in:inbox project oak'],
  ['Find my email about Project Oak and who sent it last week?','newer_than:7d project oak'],
  ['Find my email about Project Oak and what was in spam?','in:anywhere project oak'],
  ['Find my email about Project Oak and what was not included?','project oak -excluded'],
 ] as const;
 for(const [question,plannedQuery] of cases){
  const queries:string[]=[];let plans=0;
  const result=await searchGmailHistory('owner',question,[source],{planner:async()=>{plans++;return [plannedQuery];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return query===plannedQuery?[gmail('constrained','Project Oak','Constrained result')]:[];}})});
  assert.equal(plans,1,question);assert.deepEqual(queries,[plannedQuery],question);
  assert.equal(result.documents[0].id,'gmail:constrained',question);
 }
});

test('conversational event lookup falls back to the event topic without using its date as a mail date',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();const queries:string[]=[];
 const result=await searchGmailHistory('owner','Are you able to access my recent email for the Real-Time Video Agents Hack on 17 October 2026?',[source],{planner:async()=>['subject:overly-specific'],getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return query==='real time video agents hack'?[gmail('event-details','Real-Time Video Agents Hack (Oct 17) - Location & Details','Preparation requirements')]:[];}})});
 assert.deepEqual(queries,['subject:overly-specific','real time video agents hack']);assert.equal(result.documents[0].id,'gmail:event-details');
 const topicQueries:string[]=[];
 await searchGmailHistory('owner','Find my email about access',[source],{planner:async()=>[],getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{topicQueries.push(query);return [];}})});
 assert.deepEqual(topicQueries,['access'],'access is retained when it is the requested topic rather than a conversational verb');
});

test('rejects unrequested spam/trash expansion, preserves an explicit caller query, and reports provider failures as unavailable',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();const queries:string[]=[];
 const scoped=await searchGmailHistory('owner','Find my hotel invoice',[source],{planner:async()=>['(in:spam hotel invoice)'],getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return [];}})});
 assert.equal(scoped.status,'searched');assert.deepEqual(queries,['hotel invoice']);
 const excludedQueries:string[]=[];
 await searchGmailHistory('owner','Find my hotel invoice without spam and trash',[source],{planner:async()=>['in:anywhere hotel invoice'],getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{excludedQueries.push(query);return [];}})});
 assert.deepEqual(excludedQueries,['hotel invoice']);
 const explicitQueries:string[]=[];
 await searchGmailHistory('owner','Find my hotel invoice',[source],{query:'subject:(hotel invoice)',getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{explicitQueries.push(query);return [];}})});
 assert.deepEqual(explicitQueries,['subject:(hotel invoice)']);
 const failure=await searchGmailHistory('owner','Find my hotel invoice',[source],{planner:async()=>['hotel invoice'],getToken:async()=> 'token',createClient:()=>({listGmail:async()=>{throw new Error('network');}})});
 assert.equal(failure.status,'unavailable');assert.equal(failure.documents.length,0);
});

test('quoted subject searches immediately with a validated mail date and skips planning on a hit',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();const queries:string[]=[];const limits:number[]=[];let plans=0;
 const result=await searchGmailHistory('owner','From my Gmail, use the email with subject "Real-Time Video Agents Hack (Oct 17) - Location & Details" sent on 16 October 2026. What should I bring?',[source],{planner:async()=>{plans++;return [];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string,limit:number)=>{queries.push(query);limits.push(limit);return [datedGmail('event','Real-Time Video Agents Hack (Oct 17) - Location & Details','Details')];}})});
 assert.deepEqual(queries,['subject:"Real-Time Video Agents Hack (Oct 17) - Location & Details" after:2026/10/15 before:2026/10/17']);assert.equal(plans,0);assert.equal(result.documents[0].id,'gmail:event');
 assert.deepEqual(limits,[8]);
});

test('quoted subject miss plans once and retries only with the same subject and date',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();const queries:string[]=[];let plans=0;
 const base='subject:"Project Launch" after:2026/10/15 before:2026/10/17';
 const result=await searchGmailHistory('owner','From my Gmail, find the email with subject "Project Launch" sent on 16 October 2026. What are the details?',[source],{planner:async()=>{plans++;return [base+' details'];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return queries.length===2?[datedGmail('launch','Project Launch','Details')]:[];}})});
 assert.deepEqual(queries,[base,base+' details']);assert.equal(plans,1);assert.equal(result.documents[0].id,'gmail:launch');
 const unsafe:string[]=[];
 await searchGmailHistory('owner','From my Gmail, find the email with subject "Project Launch" sent on 16 October 2026.',[source],{planner:async()=>['subject:other OR in:anywhere'],getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{unsafe.push(query);return [];}})});
 assert.deepEqual(unsafe,[base]);
});

test('ambiguous or unsafe quoted-subject syntax stays on the ordinary planner',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 for(const question of ['From my Gmail, find subject "one" or subject "two"','From my Gmail, find subject "Project: OR anything"','From my Gmail, find the email with subject "Launch" sent on 31 February 2026','From my Gmail, find the email with subject "Launch" from Alice']){
  const queries:string[]=[];let plans=0;
  await searchGmailHistory('owner',question,[source],{planner:async()=>{plans++;return ['planned'];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return [gmail('m','Planned','Body')];}})});
  assert.equal(plans,1,question);assert.deepEqual(queries,['planned'],question);
 }
});

test('planner overlaps token readiness and token failure never calls Gmail',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 let resolveToken!:(value:string)=>void,resolvePlan!:(value:string[])=>void;
 let tokenStarted=false,planStarted=false,calls=0;
 const token=new Promise<string>(resolve=>{resolveToken=resolve;});const plan=new Promise<string[]>(resolve=>{resolvePlan=resolve;});
 const pending=searchGmailHistory('owner','Find my Gmail receipt',[source],{getToken:async()=>{tokenStarted=true;return token;},planner:async()=>{planStarted=true;return plan;},createClient:()=>({listGmail:async()=>{calls++;return [gmail('m','Receipt','Body')];}})});
 for(let i=0;i<20&&(!tokenStarted||!planStarted);i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(tokenStarted,true);assert.equal(planStarted,true);assert.equal(calls,0);
 resolvePlan(['receipt']);resolveToken('token');assert.equal((await pending).status,'searched');assert.equal(calls,1);
 const denied=await searchGmailHistory('owner','Find my Gmail receipt',[source],{getToken:async()=>{throw new Error('no token');},planner:async()=>{throw new Error('planner failed');},createClient:()=>({listGmail:async()=>{calls++;return [];}})});
 assert.equal(denied.status,'unavailable');assert.equal(calls,1);
});

test('revocation during planning stops the initial search and a subject retry',async t=>{
 const {sqlite,insert,configure}=fixture(t);insert(source.id,'source',source);configure();let calls=0;
 await assert.rejects(searchGmailHistory('owner','Find my Gmail receipt',[source],{getToken:async()=> 'token',planner:async()=>{sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',8) WHERE id=?").run(source.id);return ['receipt'];},createClient:()=>({listGmail:async()=>{calls++;return [];}})}),/source changed/);
 assert.equal(calls,0);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',7) WHERE id=?").run(source.id);
 await assert.rejects(searchGmailHistory('owner','From my Gmail, find the email with subject "Project Launch"',[source],{getToken:async()=> 'token',planner:async()=>{sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',8) WHERE id=?").run(source.id);return ['subject:"Project Launch" details'];},createClient:()=>({listGmail:async()=>{calls++;return [];}})}),/source changed/);
 assert.equal(calls,1);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',7) WHERE id=?").run(source.id);
 await assert.rejects(searchGmailHistory('owner','From my Gmail, find the email with subject "Project Launch"',[source],{getToken:async()=> 'token',planner:async()=>{sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({googleAccessToken:'new',googleRefreshToken:'new'}),'settings:owner');return ['subject:"Project Launch" details'];},createClient:()=>({listGmail:async()=>{calls++;return [];}})}),/connection changed/);
 assert.equal(calls,2);
});

test('quoted subjects with inbox, archive, or category scope use the normal planner',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 for(const suffix of ['in my inbox','in the inbox','in the Important folder','in the Promotions tab','in the category Social','in archived mail']){
  const queries:string[]=[];let plans=0;
  const question=`From my Gmail, find the email with subject "Project Launch" ${suffix}`;
  await searchGmailHistory('owner',question,[source],{planner:async()=>{plans++;return ['planned-scope'];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return [gmail('m','Project Launch','Body')];}})});
  assert.equal(plans,1,suffix);assert.deepEqual(queries,['planned-scope'],suffix);
 }
});

test('body and relative date filters use the planner; similar subjects do not count as hits',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 for(const suffix of ['that mentions booking code ABC123','within the last 30 days']){
  let plans=0;const queries:string[]=[];
  await searchGmailHistory('owner',`From my Gmail, find the email with subject "Receipt" ${suffix}`,[source],{planner:async()=>{plans++;return ['planner-scope'];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return [gmail('m','Receipt','Body')];}})});
  assert.equal(plans,1);assert.deepEqual(queries,['planner-scope']);
 }
 let plans=0;
 const result=await searchGmailHistory('owner','From my Gmail, find the email with subject "Receipt"',[source],{planner:async()=>{plans++;return [];},getToken:async()=> 'token',createClient:()=>({listGmail:async()=>[gmail('wrong','Receipt reminder','Body')]})});
 assert.equal(plans,1);assert.deepEqual(result.documents,[]);
});

test('production quoted-subject question with answer format searches without the planner',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();const queries:string[]=[];let plans=0;
 const subject='Real-Time Video Agents Hack (Oct 17) - Location & Details';
 const question='From my Gmail, use the email with subject "Real-Time Video Agents Hack (Oct 17) - Location & Details", sent on 16 October 2026. What time do doors open and what is the address? Under 45 words with the exact email source.';
 const result=await searchGmailHistory('owner',question,[source],{planner:async()=>{plans++;return [];},getToken:async()=> 'token',createClient:()=>({listGmail:async(query:string)=>{queries.push(query);return [datedGmail('event',subject,'Doors open at 10.')];}})});
 assert.equal(plans,0);assert.deepEqual(queries,[`subject:"${subject}" after:2026/10/15 before:2026/10/17`]);assert.equal(result.documents[0].id,'gmail:event');
});

test('format-like words in a retrieval clause do not remove a mail filter',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();let plans=0;
 await searchGmailHistory('owner','From my Gmail, find the email with subject "Receipt" under 45 words',[source],{planner:async()=>{plans++;return ['planned'];},getToken:async()=> 'token',createClient:()=>({listGmail:async()=>[gmail('m','Receipt','Body')]})});
 assert.equal(plans,1);
});

test('dated subject accepts only the requested London sent day, and refuses ambiguous dates',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 const question='From my Gmail, find the email with subject "Receipt" sent on 16 October 2026.';
 const search=async(rows:ReturnType<typeof gmail>[])=>searchGmailHistory('owner',question,[source],{planner:async()=>[],getToken:async()=> 'token',createClient:()=>({listGmail:async()=>rows})});
 const adjacent=await search([datedGmail('wrong','Receipt','WRONG','Thu, 15 Oct 2026 10:00:00 +0100')]);
 assert.equal(adjacent.status,'searched');assert.deepEqual(adjacent.documents,[]);
 const target=await search([datedGmail('wrong','Receipt','WRONG','Thu, 15 Oct 2026 10:00:00 +0100'),datedGmail('right','Receipt','RIGHT','Fri, 16 Oct 2026 10:00:00 +0100')]);
 assert.deepEqual(target.documents.map(row=>row.id),['gmail:right']);
 const london=await search([datedGmail('right','Receipt','RIGHT','Thu, 15 Oct 2026 23:30:00 +0000')]);
 assert.deepEqual(london.documents.map(row=>row.id),['gmail:right']);
 const missing=await search([datedGmail('bad','Receipt','WRONG','16 October 2026')]);assert.equal(missing.status,'unavailable');assert.deepEqual(missing.documents,[]);
 const ambiguous=await search([datedGmail('one','Receipt','ONE'),datedGmail('two','Receipt','TWO')]);assert.equal(ambiguous.status,'unavailable');assert.deepEqual(ambiguous.documents,[]);
 const cap=await search(Array.from({length:8},(_,i)=>datedGmail('m'+i,'Receipt','BODY')));assert.equal(cap.status,'unavailable');assert.deepEqual(cap.documents,[]);
});

test('received and ambiguous dated mail use the normal planner',async t=>{
 const {insert,configure}=fixture(t);insert(source.id,'source',source);configure();
 for(const qualifier of ['received on','dated']){
  let plans=0;
  await searchGmailHistory('owner',`From my Gmail, find the email with subject "Receipt" ${qualifier} 16 October 2026.`,[source],{planner:async()=>{plans++;return ['planned'];},getToken:async()=> 'token',createClient:()=>({listGmail:async()=>[gmail('m','Receipt','Body')]})});
  assert.equal(plans,1,qualifier);
 }
});
