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
