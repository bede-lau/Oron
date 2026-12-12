import {HttpError} from './auth';
import {localDateTime} from './schedule-time';
import {parseLedgerMinor} from './spending-ledger-summary';
import {db,get,keyGet,seal,unseal,type Data} from './store';
import {actionHash} from './actions-store';
import {confirmStudyGoal,reviewStudyGoal,studyGoalView,type StudentStudyGoal} from './student-study-goals';
import {studentGrantCurrent,studentLedgerGrantEnabled,studentLedgerReviewContext,studentMutationGuard,studentStudyGrantEnabled,type StudentGrant} from './student-workspace';
import {ledgerCategory,recordSubscriptionExpense,subscriptionExpenseReceipt,subscriptionOccurrenceLedgerStatus} from './spending-ledger';

const scales={GBP:2,EUR:2,USD:2,JPY:0,KWD:3} as const;
type Currency=keyof typeof scales;
type Fields={name:string;amountMinor:number;currency:Currency;billingDate:string;cadence:'monthly'|'yearly'};
type Item=Fields&{id:string;version:string;status:'active'|'stopped';lastReview:string};
type Draft={action:'add'|'edit'|'stop';id:string;expectedVersion:string|null;fields:Fields|null;review:string;expires:number};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const key=(g:StudentGrant)=>'student-subscriptions:v1:'+g.scope;
const context=(g:StudentGrant)=>'student-subscriptions/v1/'+g.scope;
const reviewContext=(g:StudentGrant)=>studentLedgerReviewContext(g,context(g)+'/review/'+(g.generation??'initial'));
const conflict=()=>new HttpError(409,'Your subscription or access changed. Review it again.');
const invalid=()=>new HttpError(400,'Choose valid subscription details.');
const publicItem=(item:Item)=>({id:item.id,version:item.version,status:item.status,name:item.name,amountMinor:item.amountMinor,currency:item.currency,billingDate:item.billingDate,cadence:item.cadence});
async function access(g:StudentGrant){if(!studentLedgerGrantEnabled(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Student spending ledger unavailable.');}
async function read(g:StudentGrant){await access(g);const raw=await keyGet(key(g));return {raw,items:raw?JSON.parse(await unseal(raw,context(g))) as Item[]:[]};}
function validDate(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value)||value<'1900-01-01'||value>'9999-12-31')return false;
 const n=Date.parse(value+'T00:00:00Z');return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===value;
}
function fieldsOf(input:unknown):Fields{
 if(!input||typeof input!=='object'||Array.isArray(input))throw invalid();
 const f=input as Data;
 if(Object.keys(f).some(k=>!['name','amount','currency','billingDate','cadence'].includes(k))||typeof f.name!=='string'||!f.name.trim()||f.name.trim().length>60||/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(f.name)||typeof f.currency!=='string'||!Object.hasOwn(scales,f.currency)||!validDate(f.billingDate)||!['monthly','yearly'].includes(f.cadence))throw invalid();
 const currency=f.currency as Currency,amountMinor=parseLedgerMinor(f.amount,scales[currency]);if(amountMinor===null)throw invalid();
 return {name:f.name.trim(),amountMinor,currency,billingDate:f.billingDate,cadence:f.cadence};
}
export async function reviewSubscription(g:StudentGrant,input:Data,now=Date.now()){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['operation','action','id','expectedVersion','fields'].includes(k))||!uuid(input.id)||!['add','edit','stop'].includes(input.action)||(input.action==='add'?input.expectedVersion!==null:!uuid(input.expectedVersion))||(input.action==='stop'&&input.fields!==undefined))throw invalid();
 const fields=input.action==='stop'?null:fieldsOf(input.fields),{items}=await read(g),old=items.find(i=>i.id===input.id);
 if(input.action==='add'?!!old:!old||old.status!=='active'||old.version!==input.expectedVersion)throw conflict();
 if(input.action==='add'&&items.length>=100)throw new HttpError(400,'You can keep up to 100 subscriptions.');
 const draft:Draft={action:input.action,id:input.id,expectedVersion:input.expectedVersion,fields,review:crypto.randomUUID(),expires:now+900_000};
 const token=await seal(JSON.stringify(draft),reviewContext(g));await access(g);
 const item=input.action==='stop'?publicItem(old!):{id:input.id,...fields};
 return {action:draft.action,item,token};
}
export async function confirmSubscription(g:StudentGrant,input:Data,now=Date.now()){
 await access(g);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['operation','confirmed','token'].includes(k))||input.confirmed!==true||typeof input.token!=='string'||input.token.length>5000)throw invalid();
 let draft:Draft;try{draft=JSON.parse(await unseal(input.token,reviewContext(g)));}catch{throw conflict();}
 if(!draft||!uuid(draft.id)||!uuid(draft.review)||!Number.isFinite(draft.expires)||draft.expires<=now)throw conflict();
 for(let n=0;n<4;n++){
  const {raw,items}=await read(g),index=items.findIndex(i=>i.id===draft.id),old=items[index];
  if(old?.lastReview===draft.review){await access(g);return {saved:true};}
  if(draft.action==='add'){
   if(old||!draft.fields||items.length>=100)throw conflict();
   items.push({...draft.fields,id:draft.id,version:crypto.randomUUID(),status:'active',lastReview:draft.review});
  }else{
   if(!old||old.status!=='active'||old.version!==draft.expectedVersion)throw conflict();
   if(draft.action==='stop')items[index]={...old,status:'stopped',version:crypto.randomUUID(),lastReview:draft.review};
   else if(draft.action==='edit'&&draft.fields)items[index]={...draft.fields,id:draft.id,status:'active',version:crypto.randomUUID(),lastReview:draft.review};
   else throw conflict();
  }
  const encrypted=await seal(JSON.stringify(items),context(g));await access(g);const guard=studentMutationGuard(g);
  const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE ?>round(unixepoch(\'subsec\')*1000)'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE keys.value IS ?')
   .bind(key(g),encrypted,now,draft.expires,...guard.bindings,raw).run();
  if(result.meta.changes){await access(g);return {saved:true};}
 }
 throw conflict();
}
function occurrence(item:Item,period:string){
 if(item.status!=='active'||period<item.billingDate.slice(0,7)||(item.cadence==='yearly'&&Number(period.slice(5))!==Number(item.billingDate.slice(5,7))))return null;
 const year=Number(period.slice(0,4)),mon=Number(period.slice(5)),day=Math.min(Number(item.billingDate.slice(8,10)),new Date(Date.UTC(year,mon,0)).getUTCDate());
 const date=period+'-'+String(day).padStart(2,'0');return date<item.billingDate?null:date;
}
export async function studentSubscriptions(g:StudentGrant,month:string|null,now=Date.now()){
 const asOf=localDateTime(now,'Europe/London').date,period=month??asOf.slice(0,7);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)||period<'1900-01'||period>'9999-12')throw invalid();
 const {items}=await read(g),totals=new Map<Currency,number>();
 const occurrences=items.flatMap(item=>{
  const date=occurrence(item,period);if(!date||date<asOf)return [];
  totals.set(item.currency,(totals.get(item.currency)??0)+item.amountMinor);
  return [{id:item.id,date,name:item.name,currency:item.currency,amountMinor:item.amountMinor}];
 }).sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name));
 const recordableOccurrences=items.flatMap(item=>{
  const date=occurrence(item,period);
  return date&&date<=asOf?[{id:item.id,version:item.version,date,name:item.name,currency:item.currency,amountMinor:item.amountMinor}]:[];
 }).sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name));
 const sources=await Promise.all(recordableOccurrences.map(async item=>({id:item.id,occurrenceDate:item.date,entryId:await expenseId(g,item.id,item.date)})));
 const ledgerStatus=await subscriptionOccurrenceLedgerStatus(g,sources,now);
 const recordableWithReceipt=recordableOccurrences.map((item,index)=>({...item,...ledgerStatus[index]}));
 await access(g);
 return {month:period,asOf,remindersEnabled:studentStudyGrantEnabled(g),items:items.map(publicItem),occurrences,recordableOccurrences:recordableWithReceipt,totals:[...totals].sort(([a],[b])=>a.localeCompare(b)).map(([currency,amountMinor])=>({currency,amountMinor}))};
}

type ExpenseDraft={
 id:string;version:string;occurrenceDate:string;date:string;amountMinor:number;currency:Currency;
 category:string;entryId:string;generation:string|null;expires:number;
};
const expenseContext=(g:StudentGrant)=>studentLedgerReviewContext(g,context(g)+'/expense/'+(g.generation??'initial'));
async function expenseId(g:StudentGrant,id:string,date:string){
 const hash=await actionHash(['student-subscription-expense',g.scope,id,date]);
 return hash.slice(0,8)+'-'+hash.slice(8,12)+'-4'+hash.slice(13,16)+'-8'+hash.slice(17,20)+'-'+hash.slice(20,32);
}
async function expenseSource(g:StudentGrant,id:string,version:string,date:string,now:number){
 const snapshot=await read(g);
 const item=snapshot.items.find(entry=>entry.id===id);
 if(!item||item.version!==version||occurrence(item,date.slice(0,7))!==date||date>localDateTime(now,'Europe/London').date)throw conflict();
 return {item,raw:snapshot.raw};
}
export async function reviewExpense(g:StudentGrant,input:Data,now=Date.now()){
 await access(g);
 if(!input||Object.keys(input).some(key=>!['operation','id','version','occurrenceDate','date','amount','category'].includes(key))
  ||!uuid(input.id)||!uuid(input.version)||!validDate(input.occurrenceDate)||!validDate(input.date)
  ||input.date>localDateTime(now,'Europe/London').date||typeof input.amount!=='string')throw invalid();
 const category=ledgerCategory(input.category);
 const {item}=await expenseSource(g,input.id,input.version,input.occurrenceDate,now);
 const amountMinor=parseLedgerMinor(input.amount,scales[item.currency]);
 if(amountMinor===null)throw invalid();
 const entryId=await expenseId(g,item.id,input.occurrenceDate);
 const entry={date:input.date,amountMinor,currency:item.currency,category};
 const draft:ExpenseDraft={...entry,id:item.id,version:item.version,occurrenceDate:input.occurrenceDate,entryId,generation:g.generation,expires:now+600_000};
 const token=await seal(JSON.stringify(draft),expenseContext(g));
 await access(g);
 return {phase:'review' as const,token,entryId,source:{name:item.name,amountMinor:item.amountMinor,currency:item.currency,occurrenceDate:input.occurrenceDate},entry};
}
export async function confirmExpense(g:StudentGrant,input:Data,now=Date.now()){
 await access(g);
 if(!input||Object.keys(input).some(key=>!['operation','token'].includes(key))||typeof input.token!=='string'||input.token.length>5000)throw invalid();
 let draft:ExpenseDraft;
 try{draft=JSON.parse(await unseal(input.token,expenseContext(g)));}catch{throw conflict();}
 if(!draft||draft.generation!==g.generation||!Number.isFinite(draft.expires)||draft.entryId!==await expenseId(g,draft.id,draft.occurrenceDate))throw conflict();
 const lineage={id:draft.id,version:draft.version,occurrenceDate:draft.occurrenceDate};
 const existing=await subscriptionExpenseReceipt(g,draft.entryId,lineage);
 if(existing)return {phase:'saved' as const,entry:existing};
 const at=Math.max(now,Date.now());
 if(draft.expires<=at)throw conflict();
 const source=await expenseSource(g,draft.id,draft.version,draft.occurrenceDate,at);
 const entry=await recordSubscriptionExpense(g,{
  id:draft.entryId,date:draft.date,amountMinor:draft.amountMinor,currency:draft.currency,category:draft.category,
  source:lineage,expires:draft.expires,guard:{sql:' AND (SELECT value FROM keys WHERE key=?) IS ?',bindings:[key(g),source.raw]},
 },now);
 return {phase:'saved' as const,entry};
}

type ReminderDraft={id:string;version:string;occurrenceDate:string;reminderId:string;goalToken:string;generation:string|null;expires:number};
const reminderContext=(g:StudentGrant)=>studentLedgerReviewContext(g,context(g)+'/reminder/'+(g.generation??'initial'));
async function reminderAccess(g:StudentGrant){await access(g);if(!studentStudyGrantEnabled(g))throw new HttpError(404,'Private subscription reminders unavailable.');}
function savedReminder(goal:StudentStudyGoal){
 if(goal.schedule.type!=='once'||!goal.workspaceOnly)throw conflict();
 return {id:goal.id,title:goal.title,date:goal.schedule.date,time:goal.schedule.time,timeZone:goal.timeZone,status:goal.status};
}
async function reminderSource(g:StudentGrant,id:string,version:string,date:string,now:number){
 const snapshot=await read(g),item=snapshot.items.find(x=>x.id===id);
 if(!item||item.version!==version||occurrence(item,date.slice(0,7))!==date||date<localDateTime(now,'Europe/London').date)throw conflict();
 return {item,raw:snapshot.raw};
}
export async function reviewSubscriptionReminder(g:StudentGrant,input:Data,now=Date.now()){
 await reminderAccess(g);
 if(!input||Object.keys(input).some(k=>!['operation','id','version','occurrenceDate','date','time'].includes(k))||!uuid(input.id)||!uuid(input.version)||!validDate(input.occurrenceDate)||!validDate(input.date)||input.date>input.occurrenceDate||typeof input.time!=='string')throw invalid();
 const {item}=await reminderSource(g,input.id,input.version,input.occurrenceDate,now);
 const reminderId=await actionHash(['student-subscription-reminder',g.scope,input.id,input.occurrenceDate]);
 const title='Subscription reminder: '+item.name;
 const goal=await reviewStudyGoal(g,{title,nextStep:title,timeZone:'Europe/London',tone:'gentle',schedule:{type:'once',date:input.date,time:input.time}},now,undefined,undefined,{id:reminderId},true);
 const draft:ReminderDraft={id:input.id,version:input.version,occurrenceDate:input.occurrenceDate,reminderId,goalToken:goal.token,generation:g.generation,expires:now+600000};
 await reminderAccess(g);await reminderSource(g,draft.id,draft.version,draft.occurrenceDate,Math.max(now,Date.now()));
 return {phase:'review' as const,token:await seal(JSON.stringify(draft),reminderContext(g)),source:{name:item.name,amountMinor:item.amountMinor,currency:item.currency,occurrenceDate:input.occurrenceDate},reminder:{title,date:input.date,time:input.time,timeZone:'Europe/London'}};
}
export async function confirmSubscriptionReminder(g:StudentGrant,input:Data,now=Date.now()){
 await reminderAccess(g);if(!input||Object.keys(input).some(k=>!['operation','token'].includes(k))||typeof input.token!=='string'||input.token.length>16000)throw invalid();
 let draft:ReminderDraft;try{draft=JSON.parse(await unseal(input.token,reminderContext(g)));}catch{throw conflict();}
 if(!draft||draft.generation!==g.generation||!uuid(draft.id)||!uuid(draft.version)||!validDate(draft.occurrenceDate)||typeof draft.reminderId!=='string'||draft.reminderId!==await actionHash(['student-subscription-reminder',g.scope,draft.id,draft.occurrenceDate]))throw conflict();
 const existing=await get(g.scope,'student-study-goal',draft.reminderId);
 if(existing){const goal=await studyGoalView(g,existing,now);await reminderAccess(g);return {phase:'saved' as const,reminder:savedReminder(goal)};}
 if(draft.expires<=Math.max(now,Date.now()))throw conflict();
 const source=await reminderSource(g,draft.id,draft.version,draft.occurrenceDate,Math.max(now,Date.now()));
 const guard={sql:' AND (SELECT value FROM keys WHERE key=?) IS ?',bindings:[key(g),source.raw]};
 const goal=await confirmStudyGoal(g,draft.goalToken,now,guard,draft.expires,async()=>{await reminderAccess(g);await reminderSource(g,draft.id,draft.version,draft.occurrenceDate,Math.max(now,Date.now()));});
 await reminderAccess(g);return {phase:'saved' as const,reminder:savedReminder(goal)};
}
