import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';

const path='/api/student-workspace/spending-ledger',actor='money-student',peer='money-peer';
async function setup(t:{after:(f:()=>void)=>void}){
 const fixture=studentFixture();t.after(fixture.close);
 const call=async<T>(url:string,body?:object,status=200,who=actor)=>{
  const r=await fixture.request(who,url,body?'POST':'GET',body);
  assert.equal(r.status,status,await r.clone().text());return await r.json() as T;
 };
 for(const who of [actor,peer]){
  await call(path,undefined,404,who);
  const {code}=await call<{code:string}>('/api/student-invitations',{operation:'create',email:who+'@example.test'},200,'private-owner');
  await call('/api/student-workspace/invitation',{operation:'accept',consentVersion:'student-workspace-consent-v1',code},200,who);
  await call('/api/bank-sandbox',undefined,403,who);
  await call('/api/spending-ledger',undefined,403,who);
  assert.equal((await fixture.landing(who)).props.spendingLedger,true);
 }
 return {...fixture,call};
}
const subscription={operation:'review',action:'add',expectedVersion:null,fields:{name:'Bike club',amount:'4.75',currency:'GBP',billingDate:'2032-01-31',cadence:'monthly'}};
test('an expired ledger, target or subscription approval cannot commit while queued',async t=>{
 let now=Date.parse('2026-12-12T12:00Z');t.mock.method(Date,'now',()=>now);
 const f=await setup(t);
 const cases=[
  {url:path+'/review',save:path+'/confirm',draft:{operation:'add',id:crypto.randomUUID(),expectedVersion:null,fields:{amount:'8',category:'Lunch',kind:'expense',date:'2026-12-11',currency:'GBP',basis:'recorded'}},approval:{confirmed:true},minutes:15},
  {url:path+'/budgets',save:path+'/budgets',draft:{operation:'review',month:'2026-12',currency:'GBP',category:'Lunch',limit:'90',buffer:'10',expectedVersion:null},approval:{operation:'confirm',approved:true},minutes:10},
  {url:path+'/subscriptions',save:path+'/subscriptions',draft:{...subscription,id:crypto.randomUUID()},approval:{operation:'confirm',confirmed:true},minutes:15}
 ];
 for(const c of cases){
  const {token}=await f.call<{token:string}>(c.url,c.draft);
  f.onNext('INSERT INTO keys(key,value,updated_at)',()=>{now+=c.minutes*60000;});
  await f.call(c.save,{...c.approval,token},409);
 }
 const saved=f.sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key LIKE 'private-manual-ledger:%' OR key LIKE 'student-subscriptions:%' OR key LIKE 'student-monthly-budget:%'").get();
 assert.equal(saved?.n,0);
});
test('invited renewal remains a forecast with a private, separately approved, once-only reminder',async t=>{
 let now=Date.parse('2026-12-12T12:00Z');t.mock.method(Date,'now',()=>now);
 const {call,onNext}=await setup(t),url=path+'/subscriptions',id=crypto.randomUUID();
 const {token}=await call<{token:string}>(url,{...subscription,id});
 const confirm={operation:'confirm',confirmed:true,token};
 await call(url,confirm,409,peer);await call(url,confirm);
 const period=url+'?month=2032-02';
 type Forecast={items:{version:string}[];occurrences:{date:string}[];remindersEnabled:boolean};
 const forecast=await call<Forecast>(period);
 assert.equal(forecast.remindersEnabled,true);assert.equal(forecast.occurrences[0].date,'2032-02-29');
 assert.deepEqual((await call<Forecast>(period,undefined,200,peer)).items,[]);
 const prepare=()=>call<{token:string}>(url,{operation:'review-reminder',id,version:forecast.items[0].version,occurrenceDate:'2032-02-29',date:'2032-02-28',time:'10:00'});
 const late=await prepare();
 onNext('INSERT OR IGNORE INTO records',()=>{now+=600000;});
 await call(url,{operation:'confirm-reminder',token:late.token},409);
 assert.deepEqual((await call<{goals:unknown[]}>('/api/student-workspace/study-goals')).goals,[]);
 const reminder=await prepare();
 const save={operation:'confirm-reminder',token:reminder.token};
 await call(url,save,409,peer);
 assert.deepEqual(await call(url,save),await call(url,save));
 const {goals}=await call<{goals:{workspaceOnly:boolean}[]}>('/api/student-workspace/study-goals');
 assert.equal(goals.length,1);assert.equal(goals[0].workspaceOnly,true);
 assert.deepEqual((await call<{entries:unknown[]}>(path)).entries,[]);
});
