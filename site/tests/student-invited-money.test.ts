import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {tickHeaders} from '../../scheduler-service/index.mjs';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {LedgerReview,SpendingLedger} from '../lib/oron/spending-ledger.ts';
import type {BillReview,BillView} from '../lib/oron/student-bill-reminders.ts';
import type {StudentBudgetTarget} from '../lib/oron/student-monthly-budget.ts';

const owner='private-owner',first='money-invitee-a',peer='money-invitee-b';
const invitations='/api/student-invitations',acceptance='/api/student-workspace/invitation';
const ledger='/api/student-workspace/spending-ledger',budgets=ledger+'/budgets',bills=ledger+'/bills';
const budgetMonth='2027-04',nowBase=Date.parse('2027-04-02T06:00:00Z');
const genericBill='You have a private bill reminder in Oron.';

test('F07 invited students review private expenses and budgets, and receive only an explicit generic bill alert',async t=>{
 let now=nowBase;t.mock.method(Date,'now',()=>now);
 const f=await studentTelegramFixture();t.after(f.close);
 const cfg=env as unknown as Record<string,unknown>;
 // These F00 actors are not members of the legacy journal, study, ledger, or Telegram rosters.
 f.allow([]);f.allowGoals([]);f.allowDelivery([]);
 Object.assign(cfg,{STUDENT_LEDGER_PARTICIPANTS:'[]'});
 const schedulerSecret='synthetic-invited-money-scheduler-secret';
 Object.assign(cfg,{SCHEDULER_SECRET:schedulerSecret,SERVICE_TICKS_ENABLED:'true'});
 const call=async<T=Record<string,unknown>>(actor:string|null,path:string,body?:object)=>{
  const response=await f.request(actor,path,body?'POST':'GET',body);
  return {status:response.status,response,data:await response.json() as T};
 };
 const invite=async(actor:string)=>{
  const created=await call(owner,invitations,{operation:'create',email:actor+'@example.test'});
  assert.equal(created.status,200);assert.equal(typeof created.data.code,'string');
  const code=String(created.data.code);
  assert.equal((await call(actor,acceptance,{operation:'accept',code,consentVersion:'student-workspace-consent-v1'})).status,200);
  return code;
 };
 const wake=async()=>{
  const {POST}=await import('../app/api/[...path]/route.ts');
  const request=new Request('http://localhost/api/scheduler/tick',{method:'POST',body:'{}',headers:
   tickHeaders(schedulerSecret,now,{automationId:'student-invited-money'}) as Record<string,string>});
  const response=await POST(request);assert.equal(response.status,200,await response.clone().text());
 };

 await invite(first);await invite(peer);
 assert.equal((await call('outsider',ledger)).status,404);
 assert.equal((await call(owner,ledger)).status,404);
 assert.equal((await call(first,ledger)).status,200,'accepted invite grants private ledger access without roster enrollment');
 assert.equal((await call(peer,ledger)).status,200);
 await f.link(first,101);await f.link(peer,202);

 const entryId=crypto.randomUUID();
 const expenseReview=await call<LedgerReview>(first,ledger+'/review',{operation:'add',id:entryId,expectedVersion:null,
  fields:{date:'2027-04-01',amount:'34.50',currency:'GBP',kind:'expense',basis:'recorded',category:'Health'}});
 assert.equal(expenseReview.status,200);
 assert.equal(((await call<SpendingLedger>(first,ledger)).data).entries.length,0,'review alone does not save an expense');
 assert.equal((await call(peer,ledger+'/confirm',{confirmed:true,token:expenseReview.data.token})).status,409,'a peer cannot confirm another invitee’s sealed expense review');
 const expenseSave=await call<SpendingLedger>(first,ledger+'/confirm',{confirmed:true,token:expenseReview.data.token});
 assert.equal(expenseSave.status,200);const expense=expenseSave.data.entries.find(entry=>entry.id===entryId)!;assert.ok(expense);
 assert.equal((await call<SpendingLedger>(peer,ledger)).data.entries.length,0);

 const budgetReview=await call<{token:string;target:StudentBudgetTarget}>(first,budgets,{operation:'review',month:budgetMonth,
  currency:'GBP',category:'Health',limit:'200.00',buffer:'20.00',expectedVersion:null});
 assert.equal(budgetReview.status,200);
 assert.deepEqual((await call<{targets:StudentBudgetTarget[]}>(first,budgets+'?month='+budgetMonth)).data.targets,[]);
 assert.equal((await call(peer,budgets,{operation:'confirm',token:budgetReview.data.token,approved:true})).status,409,
  'another invitee cannot apply this private budget review');
 assert.equal((await call(first,budgets,{operation:'confirm',token:budgetReview.data.token,approved:true})).status,200);
 const savedTargets=(await call<{targets:StudentBudgetTarget[]}>(first,budgets+'?month='+budgetMonth)).data.targets;
 assert.equal(savedTargets.length,1);assert.equal(savedTargets[0]!.category,'Health');

 const billReview=await call<BillReview>(first,bills,{operation:'review',action:'save',entryId:expense.id,entryVersion:expense.version,
  expectedVersion:null,dueDate:'2027-04-03',dueTime:'12:00',remindDate:'2027-04-02',remindTime:'10:00',timeZone:'Europe/London',telegram:true});
 assert.equal(billReview.status,200);assert.equal(billReview.data.message,genericBill);assert.equal(billReview.data.chatSuffix,'101');
 assert.equal((await call(peer,bills,{operation:'confirm',token:billReview.data.token,confirmed:true})).status,409,
  'a peer cannot confirm another invitee’s bill reminder');
 assert.equal((await call(first,bills,{operation:'confirm',token:billReview.data.token,confirmed:true})).status,200);
 assert.equal((await call(first,bills,{operation:'confirm',token:billReview.data.token,confirmed:true})).status,200,
  'repeated confirmation returns the saved bill reminder');
 assert.equal(((await call<{reminders:BillView[]}>(peer,bills)).data.reminders).length,0);

 now=Date.parse('2027-04-02T09:00:00Z');
 await wake();
 assert.deepEqual(f.sends,[{chatId:'101',text:genericBill}],
  'signed scheduler sends one generic alert to the linked, opted-in bill recipient');
 assert.doesNotMatch(JSON.stringify(f.sends),/Health|34\.50|GBP|money-invitee/);
 await wake();assert.equal(f.sends.length,1,'a repeated signed scheduler wake does not replay a sent bill');
 const [delivered]=((await call<{reminders:BillView[]}>(first,bills)).data.reminders);
 assert.equal(delivered?.receipt?.status,'sent');assert.ok(delivered?.receipt?.messageId);

 const staleBudget=await call<{token:string}>(first,budgets,{operation:'review',month:budgetMonth,currency:'GBP',category:'Books',
  limit:'50.00',buffer:'0',expectedVersion:null});assert.equal(staleBudget.status,200);
 const access='/api/student-workspace-access';
 const roster=await call<{participants:{actor:string;generation:string|null}[]}>(owner,access);
 const generation=roster.data.participants.find(item=>item.actor===first)?.generation;assert.equal(generation,null);
 const revoked=await call<{participants:{actor:string;generation:string|null}[]}>(owner,access,{actor:first,active:false,generation});
 assert.equal(revoked.status,200);
 assert.equal((await call(first,budgets+'?month='+budgetMonth)).status,404);
 assert.equal((await call(first,budgets,{operation:'confirm',token:staleBudget.data.token,approved:true})).status,404);
 const revokedGeneration=revoked.data.participants.find(item=>item.actor===first)?.generation;assert.ok(revokedGeneration?.startsWith('revoked:'));
 assert.equal((await call(owner,access,{actor:first,active:true,generation:revokedGeneration})).status,200);
 const restored=await call<{targets:StudentBudgetTarget[]}>(first,budgets+'?month='+budgetMonth);
 assert.equal(restored.status,200);assert.deepEqual(restored.data.targets,savedTargets,'access restoration preserves the already-saved monthly target');
 assert.equal((await call(first,budgets,{operation:'confirm',token:staleBudget.data.token,approved:true})).status,409,
  'an approval from before revocation cannot save after grant restoration');
 assert.equal((await call(first,bills)).status,200);
 assert.equal((await call(first,ledger)).status,200);
 assert.equal((await call(peer,ledger)).status,200);
 assert.deepEqual(f.sends,[{chatId:'101',text:genericBill}]);
});
