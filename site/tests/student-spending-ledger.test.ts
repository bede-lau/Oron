import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import type {LedgerReview, SpendingLedger} from '../lib/oron/spending-ledger.ts';
import {seal,unseal} from '../lib/oron/store.ts';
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

test('CSV batch review is scope-bound, all-or-nothing, replay-safe and preserves concurrent ledger changes',async t=>{
 const f=studentFixture();t.after(f.close);
 Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify([student,peer])});
 const call=(actor:string|null,path=endpoint,body?:object)=>f.request(actor,path,body?'POST':'GET',body);
 const batchReview='/api/student-workspace/spending-ledger/import-batch-review',batchConfirm='/api/student-workspace/spending-ledger/import-batch-confirm';
 const digest='cd'.repeat(32),rows=[
  {row:4,fields:{date:'2026-11-28',amount:'13',currency:'JPY',category:'Transit'}},
  {row:3,fields:{date:'2026-11-27',amount:'12.80',currency:'GBP',category:'Books'}},
 ];
 const review=async(actor:string|null,items=rows,digestValue=digest)=>{
  const response=await call(actor,batchReview,{digest:digestValue,rows:items});
  assert.equal(response.status,200,await response.clone().text());
  return await response.json() as {entries:{row:number;fields:{date:string;amountMinor:number;currency:string;kind:string;basis:string;category:string}}[];token:string};
 };
 const confirm=(actor:string|null,token:string)=>call(actor,batchConfirm,{confirmed:true,token});
 for(const [actor,status] of [[null,401],['private-owner',404],['outsider',404]] as const)assert.equal((await call(actor,batchReview,{digest,rows})).status,status);
 for(const invalid of [
  {digest,rows:[rows[0]]},
  {digest,rows:Array.from({length:21},(_,i)=>({row:i+2,fields:rows[0].fields}))},
  {digest,rows:[rows[0],rows[0]]},
  {digest,rows:[rows[0],{row:3,fields:{...rows[1].fields,amount:'0'}}]},
  {digest,rows:[rows[0],{row:3,fields:{...rows[1].fields,currency:'GBP',amount:'12.80',merchant:'Private'}}]},
  {digest,rows:[rows[0],{row:3,fields:{...rows[1].fields,category:null}}]},
  {digest,rows,filename:'private.csv'},
 ])assert.equal((await call(student,batchReview,invalid)).status,400);

 const single=await call(student,endpoint+'/review',{operation:'add',id:crypto.randomUUID(),expectedVersion:null,fields:{date:'2026-11-20',amount:'1.00',currency:'GBP',kind:'expense',basis:'recorded',category:'Manual'}});
 assert.equal(single.status,200);const singleReview=await single.json() as LedgerReview;
 assert.equal((await call(student,endpoint+'/confirm',{confirmed:true,token:singleReview.token})).status,200);
 const preview=await review(student);
 assert.deepEqual(preview.entries.map(entry=>entry.row),[3,4],'review output has stable ascending source rows');
 assert.deepEqual(preview.entries.map(entry=>[entry.fields.amountMinor,entry.fields.currency,entry.fields.kind,entry.fields.basis]),[[1280,'GBP','expense','recorded'],[13,'JPY','expense','recorded']]);
 assert.equal(((await (await call(student)).json()) as SpendingLedger).entries.length,1,'review does not write selected rows');
 assert.equal((await confirm(peer,preview.token)).status,409,'a peer cannot confirm another student’s token');
 const rawBefore=String(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'private-manual-ledger:v1:*'").get()?.value);

 // Simulate an unrelated manual ledger write after the batch read and before its CAS.
 const ledgerKey=String(f.sqlite.prepare("SELECT key FROM keys WHERE key GLOB 'private-manual-ledger:v1:*'").get()?.key),scope=ledgerKey.slice('private-manual-ledger:v1:'.length);
 const binding='private-manual-ledger/v1/'+scope+'/entries';
 const contents=JSON.parse(await unseal(rawBefore,binding)) as {entries:Record<string,unknown>[];removed:unknown[]};
 assert.equal(contents.entries.length,1,'only the previously confirmed manual expense is stored');
 assert.equal('batchReceipts' in contents,false,'the review has no persisted receipt');
 contents.entries.push({id:crypto.randomUUID(),version:crypto.randomUUID(),lastReview:crypto.randomUUID(),date:'2026-11-26',amountMinor:300,currency:'GBP',kind:'expense',basis:'recorded',category:'Concurrent manual'});
 const concurrent=await seal(JSON.stringify(contents),binding);
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT ?,?,?',()=>f.sqlite.prepare('UPDATE keys SET value=? WHERE key=? AND value=?').run(concurrent,ledgerKey,rawBefore));
 const results=await Promise.all([confirm(student,preview.token),confirm(student,preview.token)]);
 for(const result of results)assert.equal(result.status,200,await result.clone().text());
 const afterRace=await (await call(student)).json() as SpendingLedger;
 assert.equal(afterRace.entries.length,4,'two rows are added once and unrelated concurrent ledger data survives');
 assert.equal(afterRace.entries.filter(entry=>entry.source?.kind==='csv').length,2);
 assert.equal(afterRace.entries.some(entry=>entry.category==='Concurrent manual'),true);
 assert.deepEqual(afterRace.totals.find(total=>total.currency==='GBP')&&[afterRace.totals.find(total=>total.currency==='GBP')!.recordedExpense,afterRace.totals.find(total=>total.currency==='JPY')!.recordedExpense],[1680,13]);
 const duplicateReview=await call(student,batchReview,{digest,rows});assert.equal(duplicateReview.status,409);assert.match(await duplicateReview.text(),/CSV rows 3, 4 were already recorded/);

 const csvRows=afterRace.entries.filter(entry=>entry.source?.kind==='csv').sort((a,b)=>a.source!.row-b.source!.row);
 const edit=await call(student,endpoint+'/review',{operation:'edit',id:csvRows[0].id,expectedVersion:csvRows[0].version,fields:{date:csvRows[0].date,amount:'14.00',currency:csvRows[0].currency,kind:'expense',basis:'recorded',category:'Edited batch row'}});
 assert.equal(edit.status,200);const editReview=await edit.json() as LedgerReview;
 assert.equal((await call(student,endpoint+'/confirm',{confirmed:true,token:editReview.token})).status,200);
 const latest=await (await call(student)).json() as SpendingLedger,remove=latest.entries.find(entry=>entry.source?.kind==='csv'&&entry.source.row===4)!;
 const forget=await call(student,endpoint+'/review',{operation:'forget',id:remove.id,expectedVersion:remove.version});assert.equal(forget.status,200);
 assert.equal((await call(student,endpoint+'/confirm',{confirmed:true,token:(await forget.json() as LedgerReview).token})).status,200);
 const receiptReplay=await confirm(student,preview.token);assert.equal(receiptReplay.status,200,'receipt survives an edited and a forgotten batch row');
 assert.equal(((await receiptReplay.json()) as SpendingLedger).entries.some(entry=>entry.id===remove.id),false,'replay does not restore a removed row');
 assert.equal(((await (await call(student)).json()) as SpendingLedger).entries.length,3,'replay does not duplicate rows');

 const partial=await review(student,[{row:7,fields:{date:'2026-11-29',amount:'2.00',currency:'GBP',category:'One'}},{row:8,fields:{date:'2026-11-30',amount:'3.00',currency:'GBP',category:'Two'}}]);
 const singleRow=await call(student,endpoint+'/import-review',{digest,row:8,fields:{date:'2026-11-30',amount:'3.00',currency:'GBP',category:'Two'}});assert.equal(singleRow.status,200);
 assert.equal((await call(student,endpoint+'/confirm',{confirmed:true,token:(await singleRow.json() as LedgerReview).token})).status,200);
 const blocked=await confirm(student,partial.token);assert.equal(blocked.status,409,'one pre-existing selected row blocks the whole batch');assert.match(await blocked.text(),/CSV row 8 was already recorded/);
 const afterPartial=await (await call(student)).json() as SpendingLedger;
 assert.equal(afterPartial.entries.some(entry=>entry.source?.kind==='csv'&&entry.source.row===7),false,'no partial row is written');
 const row8=afterPartial.entries.find(entry=>entry.source?.kind==='csv'&&entry.source.row===8)!;
 const forgotten=await call(student,endpoint+'/review',{operation:'forget',id:row8.id,expectedVersion:row8.version});assert.equal(forgotten.status,200);
 assert.equal((await call(student,endpoint+'/confirm',{confirmed:true,token:(await forgotten.json() as LedgerReview).token})).status,200);
 assert.equal((await call(student,endpoint+'/import-review',{digest,row:8,fields:{date:'2026-11-30',amount:'3.00',currency:'GBP',category:'Two'}})).status,409,'recently forgotten row cannot be silently re-imported');
 assert.equal((await call(peer)).status,200);assert.equal(((await (await call(peer)).json()) as SpendingLedger).entries.length,0,'all writes stay scoped to the confirming student');
});


test('a CSV batch whose review expires at the database write records no expenses',async t=>{
 const f=studentFixture();t.after(f.close);
 let now=Date.parse('2026-12-01T12:00:00Z');
 t.mock.method(Date,'now',()=>now);
 Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify([student,peer])});
 const fields={date:'2026-11-25',amount:'2.50',currency:'GBP',category:'Transit'};
 const response=await f.request(student,endpoint+'/import-batch-review','POST',{
  digest:'ab'.repeat(32),rows:[{row:2,fields},{row:3,fields}],
 });
 assert.equal(response.status,200);
 const {token}=await response.json() as {token:string};
 const scope=await studentWorkspaceScope(owner,student);
 const {expires}=JSON.parse(await unseal(token,'private-manual-ledger/v1/'+scope+'/review/initial')) as {expires:number};
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>{now=expires;});
 const confirm=await f.request(student,endpoint+'/import-batch-confirm','POST',{confirmed:true,token});
 assert.equal(confirm.status,409);
 const view=await f.request(student,endpoint,'GET');
 assert.equal(view.status,200);
 assert.deepEqual((await view.json() as SpendingLedger).entries,[]);
 assert.equal(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get('private-manual-ledger:v1:'+scope),undefined,'an expired review does not create a ledger receipt');
});
