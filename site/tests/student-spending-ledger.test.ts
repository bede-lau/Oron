import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import type {LedgerReview, SpendingLedger} from '../lib/oron/spending-ledger.ts';

const endpoint='/api/student-workspace/spending-ledger';
const student='student-a', peer='student-b', owner='private-owner';

test('student ledger scopes reviews, receipts and totals to one student and prevents stale writes after revocation',async t=>{
 const f=studentFixture();t.after(f.close);
 const call=(actor:string|null,path=endpoint,body?:object)=>f.request(actor,path,body?'POST':'GET',body);
 const view=async(actor:string,path=endpoint)=>{
  const res=await call(actor,path);assert.equal(res.status,200);return res.json() as Promise<SpendingLedger>;
 };
 const roster=async(active:boolean,generation:string|null)=>{
  const res=await call(owner,'/api/student-workspace-access',{actor:student,active,generation});
  assert.equal(res.status,200);
  return (await res.json() as {participants:{actor:string;generation:string}[]}).participants.find(a=>a.actor===student)!.generation;
 };
 const fields={date:'2026-11-25',amount:'12.80',currency:'GBP',basis:'recorded',kind:'expense',category:'Books'};
 const review=async(actor:string,change:object)=>{
  const res=await call(actor,endpoint+'/review',change);assert.equal(res.status,200);return res.json() as Promise<LedgerReview>;
 };
 const confirm=(actor:string,token:string)=>call(actor,endpoint+'/confirm',{token,confirmed:true});
 assert.equal((await call(null)).status,401);
 assert.equal((await call(student)).status,404);
 Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify([student,peer])});
 assert.equal((await call('outsider')).status,404);
 assert.equal((await call(owner)).status,404);
 assert.equal((await call(student,'/api/spending-ledger')).status,403);
 const draft=await review(student,{operation:'add',id:crypto.randomUUID(),expectedVersion:null,fields});
 assert.equal((await confirm(peer,draft.token)).status,409);
 assert.equal((await confirm(student,draft.token)).status,200);
 assert.equal((await confirm(student,draft.token)).status,200);
 const saved=(await view(student)).entries[0];
 assert.equal((await view(student)).totals[0].recordedExpense,1280);
 assert.equal((await view(peer)).entries.length,0);
 assert.equal((await view(owner,'/api/spending-ledger')).entries.length,0);
 const raw=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'private-manual-ledger:v1:*'").get();
 assert.doesNotMatch(String(raw?.value),/Books|GBP/);
 const change={operation:'edit',id:saved.id,expectedVersion:saved.version,fields:{...fields,basis:'estimated'}};
 const pending=await review(student,change);
 const inactive=await roster(false,null);
 assert.equal((await confirm(student,pending.token)).status,404);
 const active=await roster(true,inactive);
 assert.equal((await confirm(student,pending.token)).status,409);
 const approved=await review(student,change);
 const revoked='revoked:'+crypto.randomUUID();
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>{
  f.sqlite.prepare("UPDATE keys SET value=? WHERE key GLOB 'student-workspace-access:*' AND value=?").run(revoked,active);
 });
 assert.equal((await confirm(student,approved.token)).status,404);
 await roster(true,revoked);
 assert.equal((await view(student)).entries[0].basis,'recorded');
 const forget=await review(student,{operation:'forget',id:saved.id,expectedVersion:saved.version});
 assert.equal((await confirm(student,forget.token)).status,200);
 assert.equal((await confirm(student,forget.token)).status,200);
 assert.equal((await view(student)).entries.length,0);
 assert.equal((await confirm(student,draft.token)).status,409);
});
