import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import test from 'node:test';
import {commitmentInventoryForTurn} from '../lib/oron/commitment-inventory.ts';
import {confirmedCommitments} from '../lib/oron/commitment-outcome-store.ts';
import {runtime} from '../lib/oron/store.ts';

test('commitment lookup preserves pinned and legacy receipt selection while using the sparse index',async t=>{
 const sqlite=new DatabaseSync(':memory:');
 const state=runtime();
 const prior=state.DB;
 t.after(()=>{state.DB=prior;sqlite.close();});
 t.mock.method(Date,'now',()=>Date.parse('2026-12-03T12:00:00Z'));
 const migrationRoot=new URL('../drizzle/',import.meta.url);
 const migrations=readdirSync(migrationRoot).filter(name=>name.endsWith('.sql')).sort();
 const indexMigration=migrations.find(name=>name.startsWith('0007_'));
 assert.ok(indexMigration);
 for(const migration of migrations.slice(0,migrations.indexOf(indexMigration))){
  sqlite.exec(readFileSync(new URL(migration,migrationRoot),'utf8'));
 }
 const owner='commitment-owner';
 const bound:Array<{sql:string;params:SQLInputValue[]}>=[];
 const prepare=(sql:string,params:SQLInputValue[]=[])=>( {
  bind:(...args:SQLInputValue[])=>prepare(sql,args),
  first:async()=>sqlite.prepare(sql).get(...params)??null,
  all:async()=>{bound.push({sql,params});return {results:sqlite.prepare(sql).all(...params)};},
 });
 state.DB={prepare} as unknown as D1Database;
 const insert=sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
 const add=(id:string,kind:string,data:object,created:number,updated=created,actor=owner)=>
  insert.run(id,actor,kind,JSON.stringify(data),created,updated);
 add('chat','conversation',{title:'Synthetic commitment chat'},1);
 add('other-chat','conversation',{title:'Second synthetic chat'},1);
 const base=(title:string,confirmationMessageId?:string,reviewMessageId?:string)=>({
  title,status:'active',commitment:{conversationId:'chat',confirmationMessageId,reviewMessageId,deadline:'2027-01-10',timeZone:'UTC'},
 });
 add('legacy','followup',base('A legacy commitment'),10);
 add('pinned','followup',base('Pinned commitment','exact-confirmation'),20);
 add('42','followup',base('Numeric legacy ID'),30);
 add('wrong-review','followup',base('Wrong review scope',undefined,'other-review'),40);
 add('not-confirmed','followup',base('Unconfirmed receipt'),50);
 const msg=(id:string,commitmentId:string|number,created:number,updated:number,role='assistant',conversationId='chat',actor=owner)=>
  add(id,'message',{role,conversationId,commitmentId,content:'Synthetic receipt'},created,updated,actor);
 msg('z-earlier-created','legacy',11,90);
 msg('a-earlier-created','legacy',11,95);
 msg('original-update','legacy',13,70);
 msg('tie-update','legacy',14,70);
 msg('too-early-foreign','legacy',1,1,'assistant','chat','foreign-owner');
 msg('too-early-other-chat','legacy',1,1,'assistant','other-chat');
 msg('too-early-user','legacy',1,1,'user');
 msg('other-pinned','pinned',21,22);
 msg('exact-confirmation','pinned',23,24);
 msg('numeric-confirmation',42,31,32);
 msg('would-confirm-wrong-review','wrong-review',41,42);
 msg('other-review','irrelevant',41,42,'assistant','other-chat');
 const priorView={slots:[{id:'legacy',confirmationId:'z-earlier-created'}],next:null,expiresAt:Date.now()+5000};
 const run=async()=>({
  listed:await commitmentInventoryForTurn(owner,{operation:'list'}),
  named:await commitmentInventoryForTurn(owner,{operation:'named_status',title:'A legacy commitment'}),
  ordinal:await commitmentInventoryForTurn(owner,{operation:'status',position:1},priorView),
  sameChat:await confirmedCommitments(owner,'chat','A legacy commitment'),
  numeric:await confirmedCommitments(owner,null,'Numeric legacy ID'),
 });
 const before=await run();
 sqlite.exec(readFileSync(new URL(indexMigration,migrationRoot),'utf8'));
 bound.length=0;
 const after=await run();
 assert.deepEqual(after,before);
 assert.ok('view' in after.listed&&after.listed.view);
 assert.deepEqual(after.listed.view.slots,[
  {id:'legacy',confirmationId:'a-earlier-created'},
  {id:'pinned',confirmationId:'exact-confirmation'},
  {id:'42',confirmationId:'numeric-confirmation'},
 ]);
 assert.equal(after.sameChat[0].confirmationId,'a-earlier-created');
 assert.equal(after.numeric[0].confirmationId,'numeric-confirmation');
 assert.equal(after.named.provenance?.contextMessageRefs[0].id,'original-update');
 assert.equal(after.ordinal.provenance?.contextMessageRefs[0].id,'z-earlier-created');
 const keyLookups=bound.filter(operation=>operation.sql.includes('AS confirmation_id'));
 assert.equal(keyLookups.length,4);
 for(const {sql,params} of keyLookups){
  const plan=sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...params);
  assert.ok(plan.some(row=>String(row.detail).includes('records_commitment_confirmation')));
 }
});
