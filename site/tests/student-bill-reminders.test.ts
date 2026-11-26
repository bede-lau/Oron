import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import {tickHeaders} from '../../scheduler-service/index.mjs';
import type {BillReview,BillView} from '../lib/oron/student-bill-reminders.ts';
import type {LedgerEntry,LedgerReview,SpendingLedger} from '../lib/oron/spending-ledger.ts';
const {tickStudentStudyGoals,STUDENT_DELIVERY_LIMITS}=await import('../lib/oron/student-study-delivery.ts');
const a='student-a',b='student-b',owner='private-owner',ledger='/api/student-workspace/spending-ledger',bills=ledger+'/bills';
const times={dueDate:'2027-04-03',dueTime:'12:00',remindDate:'2027-04-02',remindTime:'10:00',timeZone:'Europe/London'};
const remind=Date.parse('2027-04-02T09:00:00Z'),generic='You have a private bill reminder in Oron.';
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);let now=remind-300000;
 t.mock.method(Date,'now',()=>now);Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify([a,b])});
 const call=async<T>(actor:string,path:string,body?:object)=>{const r=await f.request(actor,path,body?'POST':'GET',body);return {status:r.status,data:await r.json() as T};};
 const add=async(actor:string,kind='expense',currency='GBP',amount='34.50')=>{
  const id=crypto.randomUUID(),fields={date:'2027-03-02',currency,basis:'estimated',kind,amount,category:'Private medical expense'};
  const review=await call<LedgerReview>(actor,ledger+'/review',{operation:'add',id,expectedVersion:null,fields});assert.equal(review.status,200);
  const saved=await call<SpendingLedger>(actor,ledger+'/confirm',{confirmed:true,token:review.data.token});assert.equal(saved.status,200);return saved.data.entries.find(e=>e.id===id)!;
 };
 const change=async(actor:string,e:LedgerEntry,operation='edit')=>{
  const fields={date:e.date,amount:'42.00',currency:e.currency,kind:e.kind,basis:e.basis,category:'Changed private category'};
  const r=await call<LedgerReview>(actor,ledger+'/review',{operation,id:e.id,expectedVersion:e.version,fields});assert.equal(r.status,200);
  const out=await call<SpendingLedger>(actor,ledger+'/confirm',{confirmed:true,token:r.data.token});assert.equal(out.status,200);
 };
 const list=async(actor:string)=>(await call<{reminders:BillView[]}>(actor,bills)).data.reminders;
 const review=(actor:string,e:LedgerEntry,opts:object={})=>call<BillReview>(actor,bills,{operation:'review',action:'save',entryId:e.id,entryVersion:e.version,expectedVersion:null,telegram:false,...times,...opts});
 const confirm=(actor:string,r:BillReview)=>call(actor,bills,{operation:'confirm',token:r.token,confirmed:true});
 const tick=()=>tickStudentStudyGoals(owner,now,'/api/scheduler/tick');
 const signed=async()=>{
  const secret='private-bill-scheduler-fixture-'.repeat(3);Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
  const {POST}=await import('../app/api/[...path]/route.ts');
  const r=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'student-bill-checks'}) as Record<string,string>,body:'{}'}));assert.equal(r.status,200);
 };
 return {...f,call,add,change,list,review,confirm,tick,signed,set:(n:number)=>{now=n;}};
}
test('reviewed manual expense only: two private identities, precise source/currency, distinct future deadline and reminder, stale and replay fences',async t=>{
 const f=await setup(t);f.allowGoals([]);const e=await f.add(a,'expense','KWD','34.501');const income=await f.add(a,'income','JPY','1200');
 assert.equal((await f.review(a,income)).status,409);assert.equal((await f.review(b,e)).status,409);
 assert.equal((await f.call(owner,bills)).status,404);assert.equal((await f.call('outsider',bills)).status,404);
 for(const opts of [{remindTime:'21:00',remindDate:times.dueDate},{dueDate:'2027-02-31'},{remindDate:'2027-10-31',remindTime:'01:30',dueDate:'2027-11-02'},{timeZone:'Missing/Zone'}])
  assert.equal((await f.review(a,e,opts)).status,400);
 const first=(await f.review(a,e)).data,second=(await f.review(a,e,{dueTime:'13:15'})).data;
 assert.equal(second.source.currency,'KWD');assert.equal(second.source.amountMinor,34501);assert.equal(second.source.basis,'estimated');assert.equal(second.source.date,'2027-03-02');
 assert.equal(second.times!.dueTime,'13:15');assert.equal(second.times!.remindTime,'10:00');assert.equal(second.message,null);
 assert.deepEqual(await f.list(a),[]);assert.equal((await f.confirm(a,first)).status,409);assert.equal((await f.confirm(b,second)).status,409);
 assert.equal((await f.confirm(a,second)).status,200);assert.equal((await f.confirm(a,second)).status,200);assert.equal((await f.list(a)).length,1);
 assert.equal((await f.review(a,e)).status,409);assert.deepEqual(await f.list(b),[]);
 const original=(await f.call<SpendingLedger>(a,ledger)).data;f.set(remind);await f.signed();assert.equal(f.sends.length,0);
 assert.deepEqual((await f.call<SpendingLedger>(a,ledger)).data,original);
 const old=(await f.list(a))[0],stop=(await f.review(a,e,{action:'stop',expectedVersion:old.version})).data;
 await f.confirm(a,stop);assert.equal((await f.list(a))[0].reason,'Stopped by you');assert.equal((await f.confirm(a,second)).status,409);
});
test('signed scheduler shares a bounded tick with real study goals and only sends generic messages to each consented channel',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 for(const actor of [a,b]){
  const e=await f.add(actor),r=(await f.review(actor,e,{telegram:true})).data;
  assert.equal(r.message,generic);assert.equal(r.chatSuffix,actor===a?'101':'202');await f.confirm(actor,r);
 }
 const path='/api/student-workspace/study-goals';
 const r=await f.call<{token:string}>(a,path,{operation:'review',title:'Math session',nextStep:'One question',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'10:00'}});
 const goal=await f.call<{id:string;version:string}>(a,path,{operation:'confirm',token:r.data.token});assert.equal(goal.status,200);
 await f.call(a,path,{operation:'enableTelegram',id:goal.data.id,version:goal.data.version});
 f.set(remind);await f.signed();await f.tick();
 assert.deepEqual(f.sends.filter(v=>v.text===generic).map(v=>v.chatId).sort(),['101','202']);
 assert.equal(f.sends.filter(v=>v.text.includes('Math session')).length,1);assert.doesNotMatch(JSON.stringify(f.sends),/medical|GBP|34.50/);
 for(const actor of [a,b]){const [bill]=await f.list(actor);assert.equal(bill.receipt?.status,'sent');assert.ok(bill.receipt?.messageId);}
 assert.doesNotMatch(JSON.stringify((await f.call(a,path)).data),/bill reminder|medical|34.50/i);
 assert.doesNotMatch(JSON.stringify((await f.call(a,'/api/student-workspace/day?day=today')).data),/bill reminder|medical|34.50/i);
});
test('source revision, review, revocation and uncertain outcome fence queued delivery; an unrelated correction leaves the bill permitted',async t=>{
 const f=await setup(t);await f.link(a,101);const e=await f.add(a),unrelated=await f.add(a);
 const initial=(await f.review(a,e,{telegram:true})).data;await f.change(a,unrelated);assert.equal((await f.confirm(a,initial)).status,200);
 f.set(remind);f.respond(()=>{throw Error('Lost provider acknowledgement');});await f.tick();await f.tick();
 assert.equal(f.sends.length,1);assert.equal((await f.list(a))[0].receipt?.status,'uncertain');f.respond(undefined);
 await f.change(a,e);const cancelled=(await f.list(a))[0];assert.equal(cancelled.reason,'Source edited');assert.equal(cancelled.previousReceipt?.status,'uncertain');assert.equal(cancelled.times,undefined);
 f.set(remind+STUDENT_DELIVERY_LIMITS.retryMs);await f.tick();assert.equal(f.sends.length,1);
 const fresh=await f.add(a);const review=(await f.review(a,fresh,{remindTime:'11:00',telegram:true})).data;await f.change(a,fresh,'forget');assert.equal((await f.confirm(a,review)).status,409);
 const last=await f.add(a);const granted=(await f.review(a,last,{remindTime:'11:00',telegram:true})).data;
 const access='/api/student-workspace-access';const denied=await f.call<{participants:{actor:string;generation:string}[]}>(owner,access,{actor:a,active:false,generation:null});
 assert.equal((await f.confirm(a,granted)).status,404);await f.call(owner,access,{actor:a,active:true,generation:denied.data.participants.find(p=>p.actor===a)!.generation});assert.equal((await f.confirm(a,granted)).status,409);
});
test('a provider response after source forgetting settles that old attempt exactly once without retaining bill data or restoring the queue',async t=>{
 const f=await setup(t);await f.link(a,101);const e=await f.add(a);await f.confirm(a,(await f.review(a,e,{telegram:true})).data);
 f.set(remind);const entered=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
 f.respond(async chat=>{entered.resolve();await resume.promise;return Response.json({ok:true,result:{message_id:9841,chat:{type:'private',id:Number(chat)}}});});
 const sending=f.tick();await entered.promise;await f.change(a,e,'forget');
 const pending=(await f.list(a))[0];assert.equal(pending.reason,'Source forgotten');assert.equal(pending.previousReceipt?.status,'uncertain');
 resume.resolve();await sending;await f.tick();
 const after=(await f.list(a))[0];assert.equal(after.status,'cancelled');assert.deepEqual(after.previousReceipt,{status:'sent',messageId:9841});assert.equal(f.sends.length,1);
 const stored=String(f.sqlite.prepare("SELECT data FROM records WHERE kind='student-bill-reminder'").get()!.data);
 assert.doesNotMatch(stored,/payload|medical|amount|currency|bill due|remindAt|bindingVersion/);
});

test('source correction while the final permission read is waiting prevents dispatch and settles the suppressed attempt',async t=>{
 const f=await setup(t);await f.link(a,101);const e=await f.add(a);await f.confirm(a,(await f.review(a,e,{telegram:true})).data);
 const entered=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
 type Statement={bind:(...values:unknown[])=>Statement;first:()=>Promise<unknown>};
 const db=(env as unknown as {DB:{prepare:(sql:string)=>Statement}}).DB,prepare=db.prepare.bind(db);let gate=true;
 t.mock.method(db,'prepare',(sql:string)=>{
  const stmt=prepare(sql);
  if(gate&&sql.startsWith('SELECT 1 AS ok FROM records WHERE id=?')){
   gate=false;const bind=stmt.bind.bind(stmt);
   t.mock.method(stmt,'bind',(...values:unknown[])=>{const bound=bind(...values),first=bound.first.bind(bound);t.mock.method(bound,'first',async()=>{entered.resolve();await resume.promise;return first();});return bound;});
  }
  return stmt;
 });
 f.set(remind);const sending=f.tick();await entered.promise;await f.change(a,e);resume.resolve();await sending;await f.tick();
 const [row]=await f.list(a);assert.equal(row.reason,'Source edited');assert.equal(row.previousReceipt?.status,'not sent');assert.equal(f.sends.length,0);
});
for(const action of ['stop','save'])test('reviewed '+action+' during an issued send preserves the truthful previous receipt and the new schedule',async t=>{
 const f=await setup(t);await f.link(a,101);const e=await f.add(a);await f.confirm(a,(await f.review(a,e,{telegram:true})).data);f.set(remind);
 const entered=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
 f.respond(async chat=>{entered.resolve();await resume.promise;return Response.json({ok:true,result:{message_id:8844,chat:{type:'private',id:Number(chat)}}});});
 const sending=f.tick();await entered.promise;const [old]=await f.list(a);
 const replace=await f.review(a,e,{action,expectedVersion:old.version,remindTime:'11:00',telegram:true});assert.equal(replace.status,200);assert.equal((await f.confirm(a,replace.data)).status,200);
 resume.resolve();await sending;const [newer]=await f.list(a);assert.deepEqual(newer.previousReceipt,{status:'sent',messageId:8844});
 assert.equal(newer.status,action==='stop'?'stopped':'active');assert.equal(newer.receipt,undefined);assert.equal(f.sends.length,1);
 f.respond(undefined);f.set(remind+3600000);await Promise.all([f.tick(),f.tick()]);assert.equal(f.sends.length,action==='stop'?1:2);
});
test('quiet policy and definite retry apply to the ledger source, and restore plus edit cannot revive its old receipt',async t=>{
 const f=await setup(t);await f.link(a,101);const e=await f.add(a),prefs='/api/student-workspace/notification-preferences';
 const p=(await f.call<{version:string|null;grantVersion:string|null}>(a,prefs)).data;
 assert.equal((await f.call(a,prefs,{version:p.version,grantVersion:p.grantVersion,timeZone:'Europe/London',quietHours:{start:'09:00',end:'11:00'}})).status,200);
 await f.confirm(a,(await f.review(a,e,{telegram:true})).data);f.set(remind-1);assert.equal((await f.list(a))[0].timing,'Upcoming');
 f.set(remind);await f.tick();assert.equal((await f.list(a))[0].timing,'Reminder due');assert.equal(f.sends.length,0);
 f.set(remind+3600000);f.respond(()=>Response.json({ok:false,error_code:429},{status:429}));await f.tick();assert.equal((await f.list(a))[0].receipt?.status,'failed');assert.equal(f.sends.length,1);
 f.respond(undefined);f.set(remind+3600000+STUDENT_DELIVERY_LIMITS.retryMs);await f.tick();assert.equal((await f.list(a))[0].receipt?.status,'sent');assert.equal(f.sends.length,2);
 f.set(Date.parse('2027-04-03T11:00:00Z'));assert.equal((await f.list(a))[0].timing,'Bill due time reached');
 const path='/api/student-workspace-access',d=await f.call<{participants:{actor:string;generation:string}[]}>(owner,path,{actor:a,active:false,generation:null});
 await f.call(owner,path,{actor:a,active:true,generation:d.data.participants.find(x=>x.actor===a)!.generation});await f.change(a,e);
 assert.deepEqual(await f.list(a),[]);const saved=String(f.sqlite.prepare("SELECT data FROM records WHERE kind='student-bill-reminder'").get()!.data);assert.doesNotMatch(saved,/receipt|attemptId|payload|messageId/i);
});
test('an unapplied approval cannot cross its expiry or reminder instant during a store lookup; a consumed review still acknowledges after expiry',async t=>{
 const f=await setup(t);const e=await f.add(a),start=remind-300000,ttl=start+600000;
 const expired=(await f.review(a,e,{remindTime:'11:00'})).data;
 f.set(ttl-1);f.onNext('SELECT * FROM records WHERE owner=? AND kind=? AND id=?',()=>f.set(ttl));assert.equal((await f.confirm(a,expired)).status,409);
 assert.deepEqual(await f.list(a),[]);
 f.set(start);const passed=(await f.review(a,e)).data;f.set(remind-1);
 f.onNext('SELECT * FROM records WHERE owner=? AND kind=? AND id=?',()=>f.set(remind));assert.equal((await f.confirm(a,passed)).status,409);
 f.set(start);const saved=(await f.review(a,e)).data;assert.equal((await f.confirm(a,saved)).status,200);
 f.set(ttl+1);assert.equal((await f.confirm(a,saved)).status,200);assert.equal((await f.list(a)).length,1);
});
