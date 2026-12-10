import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import type {LedgerReview, SpendingLedger} from '../lib/oron/spending-ledger.ts';
import {unseal} from '../lib/oron/store.ts';
import {studentWorkspaceScope} from '../lib/oron/student-workspace.ts';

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
 const scope=await studentWorkspaceScope(owner,student);
 const peerScope=await studentWorkspaceScope(owner,peer);
 const raw=f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get('private-manual-ledger:v1:'+scope)?.value;
 assert.ok(typeof raw==='string'&&raw.length>0,'Expected a sealed record in the student ledger');
 const contents=JSON.parse(await unseal(raw,'private-manual-ledger/v1/'+scope+'/entries'));
 assert.equal(contents.entries.length,1);
 assert.equal(contents.entries[0].id,saved.id);
 assert.equal(contents.entries[0].category,fields.category);
 assert.equal(contents.entries[0].currency,fields.currency);
 await assert.rejects(unseal(raw,'private-manual-ledger/v1/'+peerScope+'/entries'));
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

test('CSV expense review is one-row, private, scope-deduped and remains editable through the normal ledger path',async t=>{
 const f=studentFixture();t.after(f.close);
 Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify([student,peer])});
 const call=(actor:string|null,path=endpoint,body?:object)=>f.request(actor,path,body?'POST':'GET',body);
 const digest='a8'.repeat(32),fields={date:'2026-11-25',amount:'12.80',currency:'GBP',category:'Books'};
 const importRow=(actor:string|null,row:number,digestValue=digest,extra:object={})=>call(actor,endpoint+'/import-review',{digest:digestValue,row,fields,...extra});
 const review=async(actor:string,path:string,body:object)=>{
  const response=await call(actor,path,body);assert.equal(response.status,200);return await response.json() as LedgerReview;
 };
 t.mock.method(globalThis,'fetch',async()=>{throw Error('CSV ledger import must not call a provider');});
 for(const [actor,status] of [[null,401],['private-owner',404],['outsider',404]] as const)assert.equal((await importRow(actor,2)).status,status);
 for(const invalid of [
  {digest:'not-a-digest',row:2,fields},
  {digest,row:1,fields},
  {digest,row:202,fields},
  {digest,row:2,fields:{...fields,kind:'income'}},
  {digest,row:2,fields:{...fields,description:'Private merchant'}},
  {digest,row:2,fields:{...fields,category:null}},
  {digest,row:2,fields,filename:'statement.csv'},
 ])assert.equal((await call(student,endpoint+'/import-review',invalid)).status,400);

 const first=await review(student,endpoint+'/import-review',{digest,row:2,fields});
 assert.equal(first.operation,'add');assert.equal(first.expectedVersion,null);assert.equal(first.fields?.amountMinor,1280);
 assert.deepEqual(first.fields&&{kind:first.fields.kind,basis:first.fields.basis,currency:first.fields.currency,date:first.fields.date,category:first.fields.category},
  {kind:'expense',basis:'recorded',currency:'GBP',date:'2026-11-25',category:'Books'});
 assert.deepEqual(first.source,{kind:'csv',row:2});assert.doesNotMatch(JSON.stringify(first),/a8{4}|digest|filename|Private merchant/);
 assert.equal((await call(student,endpoint)).status,200,'preview does not add an entry');
 const confirm=async(token:string)=>call(student,endpoint+'/confirm',{confirmed:true,token});
 const saved=await confirm(first.token);assert.equal(saved.status,200);const snapshot=await saved.json() as SpendingLedger;
 assert.equal(snapshot.entries.length,1);assert.deepEqual(snapshot.entries[0].source,{kind:'csv',row:2});
 assert.deepEqual((await confirm(first.token)).status,200,'same confirmation token reads back idempotently');
 const repeated=await importRow(student,2);assert.equal(repeated.status,409,'same file row is not added twice');
 assert.match(await repeated.text(),/This CSV row is already in your ledger\./);

 const sameValuesDifferentRow=await review(student,endpoint+'/import-review',{digest,row:3,fields});
 assert.notEqual(sameValuesDifferentRow.id,first.id);assert.deepEqual(sameValuesDifferentRow.source,{kind:'csv',row:3});
 const savedSecond=await confirm(sameValuesDifferentRow.token);assert.equal(savedSecond.status,200);
 const ledger=await (await call(student)).json() as SpendingLedger;assert.equal(ledger.entries.length,2);
 assert.deepEqual(new Set(ledger.entries.map(entry=>entry.id)),new Set([first.id,sameValuesDifferentRow.id]));

 const corrected=await review(student,endpoint+'/review',{operation:'edit',id:first.id,expectedVersion:ledger.entries.find(entry=>entry.id===first.id)!.version,
  fields:{date:'2026-11-25',amount:'13.00',currency:'GBP',kind:'expense',basis:'recorded',category:'Updated books'}});
 assert.equal((await confirm(corrected.token)).status,200);
 const afterEdit=await (await call(student)).json() as SpendingLedger;
 assert.deepEqual(afterEdit.entries.find(entry=>entry.id===first.id)?.source,{kind:'csv',row:2},'manual correction preserves CSV row provenance');
 assert.equal((await call(peer)).status,200);assert.equal(((await (await call(peer)).json()) as SpendingLedger).entries.length,0);
 const peerSameRow=await review(peer,endpoint+'/import-review',{digest,row:2,fields});assert.notEqual(peerSameRow.id,first.id);
 assert.deepEqual(peerSameRow.source,{kind:'csv',row:2});
 assert.equal((await importRow(student,2,digest,{comment:'unexpected'})).status,400);

 const revokeDigest='bc'.repeat(32),pending=await review(student,endpoint+'/import-review',{digest:revokeDigest,row:4,fields});
 const inactive=await call('private-owner','/api/student-workspace-access',{actor:student,active:false,generation:null});assert.equal(inactive.status,200);
 assert.equal((await confirm(pending.token)).status,404);
 const accessBody=await inactive.json() as {participants:{actor:string;generation:string|null}[]};
 const generation=accessBody.participants.find(item=>item.actor===student)?.generation;
 const reenable=await call('private-owner','/api/student-workspace-access',{actor:student,active:true,generation});assert.equal(reenable.status,200);
 assert.equal((await confirm(pending.token)).status,409,'old generation cannot confirm after re-enrollment');
 const raw=JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'private-manual-ledger:v1:*'").all());
 assert.doesNotMatch(raw,/a8{4}|bc{4}|Private merchant|statement\.csv|description/);
});
