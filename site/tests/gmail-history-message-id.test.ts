import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data,RecordItem} from '../lib/oron/store.ts';

const environment:Data={OPENAI_API_KEY:'fixture-key'};
(globalThis as unknown as Data).__oronGmailHistoryIdsEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-gmail-history-ids:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-gmail-history-ids:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-gmail-history-ids:env')return {format:'module',source:'export const env=globalThis.__oronGmailHistoryIdsEnv;',shortCircuit:true};
  if(url==='oron-gmail-history-ids:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 },
});
const {searchGmailHistory,gmailHistoryConnectionGuard}=await import('../lib/oron/gmail-history.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare};
 const source:RecordItem={id:'gmail-source',createdAt:1,updatedAt:1,provider:'gmail',status:'ready',accessStatus:'available',revision:7};
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(source.id,'owner','source',JSON.stringify(source));
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner',JSON.stringify({googleAccessToken:'cipher-access',googleRefreshToken:'cipher-refresh'}),1);
 return {source};
}
const doc=(id:string)=>({id:`gmail:${id}`,title:'Real-Time Video Agents Hack',url:`https://mail.google.com/mail/u/0/#inbox/${id}`,content:'Prep resources',updatedAt:'2026-10-14T10:00:00.000Z',metadata:{messageId:id,from:'organizer@example.test',date:'Wed, 14 Oct 2026 10:00:00 +0000',partial:false}});

test('an exact cited-message follow-up bypasses planning and broad search',async t=>{
 const {source}=fixture(t);const ids=['fixture-event-17','fixture-id_1'];let plannerCalls=0,listCalls=0,tokenCalls=0;let readIds:string[]=[];
 const result=await searchGmailHistory('owner','What prep resources were in that email?',[source],{
  messageIds:ids,planner:async()=>{plannerCalls++;return ['broad hackathon nvidia'];},getToken:async()=>{tokenCalls++;return 'token';},
  createClient:()=>({listGmail:async()=>{listCalls++;return [doc('wrong-event')];},readGmailMessages:async(requested:string[])=>{readIds=requested;return requested.map(doc);}}),
 });
 assert.equal(result.status,'searched');assert.equal(result.query,undefined);assert.deepEqual(readIds,ids);assert.equal(plannerCalls,0);assert.equal(listCalls,0);assert.equal(tokenCalls,1);
 assert.deepEqual(result.documents.map(item=>item.id),ids.map(id=>`gmail:${id}`));assert.match(result.coverage,/exact cited Gmail messages/);assert.ok(gmailHistoryConnectionGuard(result));
});

test('missing exact messages fail closed without substituting a fresh search result',async t=>{
 const {source}=fixture(t);let lists=0;
 const missing=await searchGmailHistory('owner','What prep resources were in that email?',[source],{
  messageIds:['fixture-event-17'],getToken:async()=> 'token',
  createClient:()=>({listGmail:async()=>{lists++;return [doc('different-event')];},readGmailMessages:async()=>[]}),
 });
 assert.equal(missing.status,'unavailable');assert.deepEqual(missing.documents,[]);assert.equal(lists,0);
 const unsupported=await searchGmailHistory('owner','What prep resources were in that email?',[source],{
  messageIds:['fixture-event-17'],getToken:async()=> 'token',createClient:()=>({listGmail:async()=>{lists++;return [doc('different-event')];}}),
 });
 assert.equal(unsupported.status,'unavailable');assert.equal(lists,0);
});

test('invalid or oversized exact message ID sets fail closed before reading credentials',async t=>{
 const {source}=fixture(t);let tokenCalls=0,reads=0;
 const result=await searchGmailHistory('owner','What was in that email?',[source],{
  messageIds:Array.from({length:9},(_,index)=>`id-${index}`),getToken:async()=>{tokenCalls++;return 'token';},
  createClient:()=>({listGmail:async()=>[],readGmailMessages:async()=>{reads++;return [];}}),
 });
 assert.equal(result.status,'unavailable');assert.equal(tokenCalls,0);assert.equal(reads,0);
});
