import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import type {SpendingLedger} from '../lib/oron/spending-ledger.ts';
import type {studentSubscriptions} from '../lib/oron/student-subscriptions.ts';
const endpoint='/api/student-workspace/spending-ledger/subscriptions';
test('private reviewed subscriptions forecast anchored dates with isolation, retry and stale changes',async t=>{
 const f=studentFixture();t.after(f.close);Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 const call=(actor:string|null,path=endpoint,body?:object)=>f.request(actor,path,body?'POST':'GET',body);
 const review=async(actor:string,body:object)=>{const r=await call(actor,endpoint,{operation:'review',...body});assert.equal(r.status,200);return await r.json() as {token:string}};
 const confirm=(actor:string,token:string)=>call(actor,endpoint,{operation:'confirm',confirmed:true,token});
 assert.equal((await call(null)).status,401);assert.equal((await call('private-owner')).status,404);
 const id=crypto.randomUUID(),fields={name:'Monthly service',amount:'9.99',currency:'GBP',billingDate:'2032-01-31',cadence:'monthly'};
 const draft=await review('student-a',{action:'add',id,expectedVersion:null,fields});
 assert.equal((await confirm('student-b',draft.token)).status,409);
 assert.equal((await confirm('student-a',draft.token)).status,200);assert.equal((await confirm('student-a',draft.token)).status,200);
 const r=await call('student-a',endpoint+'?month=2032-02');const data=await r.json() as {items:{id:string;version:string}[];occurrences:{date:string}[];totals:{amountMinor:number}[]};
 assert.equal(data.items.length,1);assert.equal(data.occurrences[0].date,'2032-02-29');assert.equal(data.totals[0].amountMinor,999);
 const peer=await (await call('student-b',endpoint+'?month=2032-02')).json() as {items:unknown[]};assert.equal(peer.items.length,0);
 const stop=await review('student-a',{action:'stop',id,expectedVersion:data.items[0].version});
 const edit=await review('student-a',{action:'edit',id,expectedVersion:data.items[0].version,fields:{...fields,amount:'10'}});
 assert.equal((await confirm('student-a',stop.token)).status,200);assert.equal((await confirm('student-a',edit.token)).status,409);
 const stopped=await (await call('student-a',endpoint+'?month=2032-03')).json() as {occurrences:unknown[]};assert.equal(stopped.occurrences.length,0);
});
test('annual leap anchor, currencies, revision race and revoked review stay private',async t=>{
 const f=studentFixture();t.after(f.close);Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 const call=(actor:string,path=endpoint,body?:object)=>f.request(actor,path,body?'POST':'GET',body);
 const review=async(id:string,fields:object,action='add',expectedVersion:string|null=null)=>{
  const r=await call('student-a',endpoint,{operation:'review',action,id,expectedVersion,fields});assert.equal(r.status,200);return (await r.json() as {token:string}).token;
 };
 const confirm=(token:string)=>call('student-a',endpoint,{operation:'confirm',confirmed:true,token});
 const id=crypto.randomUUID(),fields={name:'Annual',amount:'24.00',currency:'EUR',billingDate:'2032-02-29',cadence:'yearly'};
 const token=await review(id,fields);assert.equal((await confirm(token)).status,200);
 const view=async(month:string)=>await (await call('student-a',endpoint+'?month='+month)).json() as {items:{id:string;version:string}[];occurrences:{date:string}[];totals:{currency:string;amountMinor:number}[]};
 assert.equal((await view('2033-02')).occurrences[0].date,'2033-02-28');assert.equal((await view('2036-02')).occurrences[0].date,'2036-02-29');assert.equal((await view('2033-03')).occurrences.length,0);
 assert.deepEqual((await view('2033-02')).totals,[{currency:'EUR',amountMinor:2400}]);
 const version=(await view('2033-02')).items[0].version;
 const a=await review(id,{...fields,amount:'25'},'edit',version),b=await review(id,{...fields,amount:'26'},'edit',version);
 const results=await Promise.all([confirm(a),confirm(b)]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 const pending=await review(id,{...fields,amount:'27'},'edit',(await view('2033-02')).items[0].version);
 const revoke=await call('private-owner','/api/student-workspace-access',{actor:'student-a',active:false,generation:null});assert.equal(revoke.status,200);
 assert.equal((await confirm(pending)).status,404);
 const raw=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-subscriptions:v1:*'").get();assert.doesNotMatch(String(raw?.value),/"Annual"|"EUR"/);
});
test('concurrent distinct reviews preserve currency precision and reject invalid controls',async t=>{
 const f=studentFixture();t.after(f.close);Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify(['student-a'])});
 const call=(body?:object,path=endpoint)=>f.request('student-a',path,body?'POST':'GET',body);
 const fields={name:'Service',amount:'1',currency:'GBP',billingDate:'2032-01-31',cadence:'monthly'};
 for(const patch of [{amount:'0'},{amount:'1.0',currency:'JPY'},{amount:'1.0001',currency:'KWD'},{name:'Bad\u202ename'},{billingDate:'2032-02-30'},{cadence:'weekly'}]){
  assert.equal((await call({operation:'review',action:'add',id:crypto.randomUUID(),expectedVersion:null,fields:{...fields,...patch}})).status,400);
 }
 const drafts=await Promise.all([{...fields,name:'Yen',amount:'2000',currency:'JPY'},{...fields,name:'Dinar',amount:'0.005',currency:'KWD'}].map(async item=>{
  const response=await call({operation:'review',action:'add',id:crypto.randomUUID(),expectedVersion:null,fields:item});assert.equal(response.status,200);return (await response.json() as {token:string}).token;
 }));
 const confirms=await Promise.all(drafts.map(token=>call({operation:'confirm',confirmed:true,token})));
 assert.deepEqual(confirms.map(r=>r.status),[200,200]);
 const result=await (await call(undefined,endpoint+'?month=2032-02')).json() as {items:unknown[];totals:unknown[]};
 assert.equal(result.items.length,2);assert.deepEqual(result.totals,[{currency:'JPY',amountMinor:2000},{currency:'KWD',amountMinor:5}]);
 assert.equal((await call({operation:'confirm',confirmed:false,token:drafts[0]})).status,400);
});

test('recording a subscription expense binds the exact forecast and creates one editable private ledger entry',async t=>{
 const f=studentFixture();t.after(f.close);
 t.mock.method(Date,'now',()=>Date.parse('2026-11-30T10:00:00Z'));
 const a='student-a',b='student-b',ledger='/api/student-workspace/spending-ledger';
 Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify([a,b])});
 const call=(actor:string,path=endpoint,body?:object)=>f.request(actor,path,body?'POST':'GET',body);
 const tokenOf=async(response:Response)=>{assert.equal(response.status,200);return (await response.json() as {token:string}).token;};
 const id=crypto.randomUUID(),fields={name:'Monthly student tools',amount:'9.99',currency:'GBP',billingDate:'2026-10-31',cadence:'monthly'};
 const addToken=await tokenOf(await call(a,endpoint,{operation:'review',action:'add',id,expectedVersion:null,fields}));
 assert.equal((await call(a,endpoint,{operation:'confirm',confirmed:true,token:addToken})).status,200);
 const forecast=async(actor:string,month:string)=>await (await call(actor,endpoint+'?month='+month)).json() as Awaited<ReturnType<typeof studentSubscriptions>>;
 const current=async(actor:string)=>await (await call(actor,ledger)).json() as SpendingLedger;
 const initial=await forecast(a,'2026-11');
 const draft={operation:'reviewExpense',id,version:initial.items[0].version,occurrenceDate:'2026-10-31',date:'2026-11-28',amount:'10.25',category:'Study tools'};
 assert.equal(initial.occurrences[0].date,'2026-11-30');
 assert.deepEqual((await forecast(a,'2026-10')).totals,[]);
 assert.equal((await call(b,endpoint,draft)).status,409);
 for(const form of [{...draft,date:'2026-12-01'},{...draft,amount:'-10'},{...draft,category:'Invalid\u202e'},{...draft,currency:'USD'},{...draft,occurrenceDate:'2026-10-30'}])
  assert.ok([400,409].includes((await call(a,endpoint,form)).status));
 const preview=await call(a,endpoint,draft);assert.equal(preview.status,200);
 const reviewed=await preview.json() as {token:string;entryId:string};
 assert.match(reviewed.entryId,/^[a-f0-9-]{36}$/);
 assert.deepEqual((await current(a)).entries,[]);
 const reviewAgain=await tokenOf(await call(a,endpoint,draft));
 assert.equal((await call(b,endpoint,{operation:'confirmExpense',token:reviewed.token})).status,409);
 const approvals=await Promise.all([reviewed.token,reviewAgain].map(token=>call(a,endpoint,{operation:'confirmExpense',token})));
 assert.deepEqual(approvals.map(r=>r.status),[200,200]);
 const after=await current(a);
 assert.equal(after.entries.length,1);
 const [paid]=after.entries;
 assert.deepEqual([paid.id,paid.amountMinor,paid.currency,paid.basis,paid.kind,paid.date,paid.category],
  [reviewed.entryId,1025,'GBP','recorded','expense','2026-11-28','Study tools']);
 assert.deepEqual((await current(b)).entries,[]);
 assert.deepEqual((await forecast(a,'2026-12')).totals,[{currency:'GBP',amountMinor:999}]);

 const staleToken=await tokenOf(await call(a,endpoint,{...draft,occurrenceDate:'2026-11-30'}));
 const updateToken=await tokenOf(await call(a,endpoint,{operation:'review',action:'edit',id,expectedVersion:draft.version,fields:{...fields,amount:'11'}}));
 assert.equal((await call(a,endpoint,{operation:'confirm',confirmed:true,token:updateToken})).status,200);
 assert.equal((await call(a,endpoint,{operation:'confirmExpense',token:staleToken})).status,409);
 assert.equal((await call(a,endpoint,{operation:'confirmExpense',token:reviewed.token})).status,200,'the committed receipt is readable after the source changes');
 assert.equal((await current(a)).entries.length,1);
 assert.deepEqual((await forecast(a,'2026-12')).totals,[{currency:'GBP',amountMinor:1100}]);
 const currentVersion=(await forecast(a,'2026-11')).items[0].version;
 const again=await tokenOf(await call(a,endpoint,{...draft,version:currentVersion,amount:'12'}));
 const duplicate=await call(a,endpoint,{operation:'confirmExpense',token:again});
 assert.equal(duplicate.status,200);
 assert.deepEqual((await duplicate.json() as {entry:SpendingLedger['entries'][number]}).entry,paid);
 assert.equal((await current(a)).entries.length,1);
 const adjust=await tokenOf(await call(a,ledger+'/review',{operation:'edit',id:paid.id,expectedVersion:paid.version,
  fields:{date:paid.date,amount:'10.50',kind:'expense',basis:'recorded',currency:'GBP',category:'Corrected tools'}}));
 assert.equal((await call(a,ledger+'/confirm',{confirmed:true,token:adjust})).status,200);
 const [corrected]=(await current(a)).entries;
 const correctedReceipt=await call(a,endpoint,{operation:'confirmExpense',token:again});
 assert.equal(correctedReceipt.status,200);
 assert.deepEqual((await correctedReceipt.json() as {entry:SpendingLedger['entries'][number]}).entry,corrected);
 const forget=await tokenOf(await call(a,ledger+'/review',{operation:'forget',id:paid.id,expectedVersion:corrected.version}));
 assert.equal((await call(a,ledger+'/confirm',{confirmed:true,token:forget})).status,200);
 assert.equal((await call(a,endpoint,{operation:'confirmExpense',token:again})).status,409);
 assert.deepEqual((await current(a)).entries,[]);
 const revokedToken=await tokenOf(await call(a,endpoint,{...draft,version:currentVersion,occurrenceDate:'2026-11-30'}));
 assert.equal((await call('private-owner','/api/student-workspace-access',{actor:a,active:false,generation:null})).status,200);
 assert.equal((await call(a,endpoint,{operation:'confirmExpense',token:revokedToken})).status,404);
 assert.equal((await current(b)).entries.length,0);
});
