import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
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
