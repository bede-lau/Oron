/**
 * Differential proof that the uncorrelated row-value NOT IN used by the learning-job candidate scan selects exactly the rows the
 * former correlated NOT EXISTS selected, under SQL three-valued logic and JSON typing. Both fragments are the production strings.
 *
 * Argument: NOT EXISTS(j: anchorId=r.id AND anchorKind=r.kind) is true iff no job row has both equalities true. Candidates are
 * exactly the rows with r.kind in ('message','source-document'), so the per-kind branches partition them: for a message
 * candidate the condition is r.id NOT IN {anchorId of jobs with anchorKind='message'}, and likewise for documents. A job with a
 * NULL or missing anchorId/anchorKind makes an equality NULL, so it never satisfied the EXISTS; the NOT IN list excludes exactly
 * those rows (IS NOT NULL), so the list has no NULL members and (r.id,r.kind) NOT IN (list) is true iff no member equals the
 * row value, which is the same condition. Each side compares json_extract(j.data,...) with the same column (r.id or r.kind) in
 * both forms, so affinity and type ordering apply identically (a numeric anchorId never equals a TEXT id in either form).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {readFileSync,readdirSync} from 'node:fs';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'s'.repeat(40)};(globalThis as unknown as Data).__oronSchedulerEnv=environment;(globalThis as unknown as Data).__oronHealthUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-cost:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-cost:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-cost:env')return {format:'module',source:'export const env=globalThis.__oronSchedulerEnv;export function waitUntil(){}',shortCircuit:true};if(url==='oron-cost:identity')return {format:'module',source:'export async function getChatGPTUser(){return globalThis.__oronHealthUser;}',shortCircuit:true};return next(url,context);}});
const {UNQUEUED_ANCHOR_SQL,QUEUED_ANCHOR_NOT_EXISTS_SQL}=await import('../lib/oron/auto-memory.ts');

function database(){
 const sqlite=new DatabaseSync(':memory:');
 for(const f of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())for(const stmt of readFileSync(new URL(`../drizzle/${f}`,import.meta.url),'utf8').split('--> statement-breakpoint'))if(stmt.trim())sqlite.exec(stmt);
 return sqlite;
}
const CANDIDATES=`r.owner=? AND ((r.kind='message' AND json_extract(r.data,'$.role')='user') OR r.kind='source-document')`;
const oldSelect=`SELECT r.id,r.kind FROM records r WHERE ${CANDIDATES} AND ${QUEUED_ANCHOR_NOT_EXISTS_SQL} ORDER BY r.created_at DESC,r.id`;
const newSelect=`SELECT r.id,r.kind FROM records r WHERE ${CANDIDATES} AND ${UNQUEUED_ANCHOR_SQL} ORDER BY r.created_at DESC,r.id`;
const oldCount=`SELECT count(*) AS c FROM records r WHERE ${CANDIDATES} AND ${QUEUED_ANCHOR_NOT_EXISTS_SQL}`;
const newCount=`SELECT count(*) AS c FROM records r WHERE ${CANDIDATES} AND ${UNQUEUED_ANCHOR_SQL}`;

/** Record IDs chosen to stress typing and collation: numeric-looking, leading zeros, unicode, quotes, whitespace, JSON-like, empty-ish. */
const IDS=['m1','m2','123','0123','1.0','1e3','true','null','','  spaced  ','Ünïcödé-ид','it\'s "quoted"','{"id":"m1"}','[1]','m1 ','M1','m-1','00','-0','9007199254740993'];
function seed(sqlite:DatabaseSync,jobs:{anchorId?:unknown;anchorKind?:unknown;status?:string;rawData?:string}[]){
 const ins=sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');let t=0;
 for(const id of IDS){ins.run(id,'owner','message',JSON.stringify({role:'user',content:'c',conversationId:'c1'}),++t,t);ins.run('doc:'+id,'owner','source-document',JSON.stringify({sourceId:'s1'}),++t,t);}
 ins.run('assistant-1','owner','message',JSON.stringify({role:'assistant',content:'c'}),++t,t);
 // records.id is a global primary key, so cross-owner scoping is exercised through another owner's job rows, not a duplicate id.
 ins.run('other-m2','other','message',JSON.stringify({role:'user',content:'c'}),++t,t);
 ins.run('other-job-1','other','memory-learning-job',JSON.stringify({anchorId:'m2',anchorKind:'message'}),++t,t);
 ins.run('other-job-2','other','memory-learning-job',JSON.stringify({anchorId:'doc:m2',anchorKind:'source-document'}),++t,t);
 jobs.forEach((job,i)=>ins.run(`job${i}`,'owner','memory-learning-job',job.rawData??JSON.stringify({...(job.anchorId===undefined?{}:{anchorId:job.anchorId}),...(job.anchorKind===undefined?{}:{anchorKind:job.anchorKind}),status:job.status??'done'}),++t,t));
}
function compare(sqlite:DatabaseSync,label:string){
 const before=sqlite.prepare(oldSelect).all('owner'),after=sqlite.prepare(newSelect).all('owner','owner','owner');
 assert.deepEqual(after,before,`${label}: the NOT IN form must select exactly the rows the NOT EXISTS form selected`);
 assert.equal(sqlite.prepare(newCount).get('owner','owner','owner')!.c,sqlite.prepare(oldCount).get('owner')!.c,`${label}: counts agree`);
 return before.length;
}

test('learning candidate scan: row-value NOT IN equals the correlated NOT EXISTS across null, missing, numeric, malformed, duplicate and cross-kind jobs and unusual IDs',()=>{
 const sqlite=database();
 seed(sqlite,[
  {anchorId:'m1',anchorKind:'message'},{anchorId:'m1',anchorKind:'message'},{anchorId:'m1',anchorKind:'message',status:'queued'},// duplicates in several statuses
  {anchorId:'m2'},{anchorKind:'message'},{},// missing anchorKind, missing anchorId, both missing
  {anchorId:null,anchorKind:'message'},{anchorId:'123',anchorKind:null},{anchorId:null,anchorKind:null},// explicit nulls
  {anchorId:123,anchorKind:'message'},{anchorId:0,anchorKind:'message'},{anchorId:1.0,anchorKind:'message'},{anchorId:true,anchorKind:'message'},{anchorId:1e3,anchorKind:'message'},// numeric/boolean anchorId against text ids '123','0','1.0','true','1e3'
  {anchorId:'0123',anchorKind:'message'},{anchorId:'00',anchorKind:'message'},{anchorId:'-0',anchorKind:'message'},{anchorId:'9007199254740993',anchorKind:'message'},// numeric-looking strings
  {anchorId:{id:'m1'},anchorKind:'message'},{anchorId:['m1'],anchorKind:'message'},{anchorId:'{"id":"m1"}',anchorKind:'message'},// object/array/JSON-string anchorId
  {anchorId:'doc:m2',anchorKind:'message'},{anchorId:'m2',anchorKind:'source-document'},// right id, wrong kind
  {anchorId:'doc:123',anchorKind:'source-document'},{anchorId:'Ünïcödé-ид',anchorKind:'message'},{anchorId:'it\'s "quoted"',anchorKind:'message'},{anchorId:'  spaced  ',anchorKind:'message'},{anchorId:'m1 ',anchorKind:'message'},{anchorId:'M1',anchorKind:'message'},// unicode, quotes, whitespace, case
  {anchorId:'',anchorKind:'message'},{anchorId:'null',anchorKind:'message'},{anchorId:'true',anchorKind:'message'},// empty and keyword-like strings
  {anchorId:'m-1',anchorKind:'MESSAGE'},{anchorId:'m-1',anchorKind:'message '},{anchorId:'m-1',anchorKind:7},// kind case, kind whitespace, numeric kind
  {rawData:'{"anchorId":"m1","anchorKind":"message","status":"failed","attempts":3}'},{rawData:'{"anchorId":"[1]","anchorKind":"message"}'},{rawData:'{"anchorId":"m1","anchorKind":"message"'},// terminal failed job; bracket string; malformed JSON (json_extract raises) 
 ]);
 // Malformed JSON makes json_extract throw in both forms; neither query may be used with it, so drop that row and prove the rest.
 assert.throws(()=>sqlite.prepare(oldSelect).all('owner'));assert.throws(()=>sqlite.prepare(newSelect).all('owner','owner','owner'));
 sqlite.prepare("DELETE FROM records WHERE kind='memory-learning-job' AND NOT json_valid(data)").run();
 const selected=compare(sqlite,'adversarial fixture');
 assert.ok(selected>0&&selected<IDS.length*2,'the fixture suppresses some candidates and leaves others');
 const picked=new Set(sqlite.prepare(newSelect).all('owner','owner','owner').map(r=>r.id as string));
 assert.equal(picked.has('m1'),false,'a queued/done/failed job suppresses its anchor');assert.equal(picked.has('m2'),true,'a job with missing anchorKind suppresses nothing, and another owner\'s job for m2 does not either');
 assert.equal(picked.has('doc:m2'),true,'another owner\'s document job does not suppress this owner\'s anchor');
 assert.equal(picked.has('123'),false,'the TEXT anchorId "123" job is not needed: numeric 123 vs TEXT id compare equal under TEXT affinity? asserted by equality with NOT EXISTS');
 assert.equal(picked.has('doc:m2'),true,'a message-kind job never suppresses the source-document anchor of the same id');
 assert.equal(picked.has('M1'),false);assert.equal(picked.has('m1 '),false);assert.equal(picked.has('m-1'),true,'kind must match exactly: MESSAGE, "message " and 7 suppress nothing');
});

test('learning candidate scan: every job status suppresses its anchor in both forms, and no job row leaves the sets different',()=>{
 for(const status of ['queued','running','done','skipped','failed','blocked','weird-status','']){
  const sqlite=database();seed(sqlite,[{anchorId:'m1',anchorKind:'message',status},{anchorId:'doc:m1',anchorKind:'source-document',status}]);
  compare(sqlite,`status ${JSON.stringify(status)}`);
  const picked=new Set(sqlite.prepare(newSelect).all('owner','owner','owner').map(r=>r.id as string));
  assert.equal(picked.has('m1'),false,`status ${status} suppresses the message anchor`);assert.equal(picked.has('doc:m1'),false,`status ${status} suppresses the document anchor`);
  sqlite.close();
 }
 const empty=database();seed(empty,[]);assert.equal(compare(empty,'no jobs'),IDS.length*2,'with no jobs every candidate is selected by both forms');
});

test('learning candidate scan: randomised jobs agree with NOT EXISTS on every draw',()=>{
 let x=12345;const rnd=()=>(x=(x*1103515245+12345)&0x7fffffff)/0x7fffffff;
 const values=[...IDS,...IDS.map(id=>'doc:'+id),null,undefined,0,1,123,true,false,'message','source-document','MESSAGE',{a:1},[]];
 for(let round=0;round<40;round++){
  const sqlite=database();const jobs=Array.from({length:Math.floor(rnd()*30)},()=>({anchorId:values[Math.floor(rnd()*values.length)],anchorKind:values[Math.floor(rnd()*values.length)]}));
  seed(sqlite,jobs);compare(sqlite,`round ${round}`);sqlite.close();
 }
});
