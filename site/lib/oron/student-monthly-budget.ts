import {HttpError} from './auth';
import {ledgerCategory,type LedgerCurrency} from './spending-ledger';
import {ledgerCurrencies,parseLedgerMinor,validLedgerDate} from './spending-ledger-summary';
import {budgetCategoryKey,parseBudgetSetAside} from './student-budget-math';
import {studentGrantCurrent,studentLedgerGrantEnabled,studentLedgerReviewContext,studentMutationGuard,type StudentGrant} from './student-workspace';
import {db,keyGet,seal,unseal,type Data} from './store';

export type StudentBudgetTarget={
 id:string;version:string;month:string;currency:LedgerCurrency;category:string;limitMinor:number;bufferMinor:number;updatedAt:number;
};
type BudgetSlot=Pick<StudentBudgetTarget,'month'|'currency'|'category'>;
type SavedTarget=StudentBudgetTarget&{reviewId:string};
type Removal={id:string;month:string;slot:string;reviewId:string;until:number};
type Budgets={targets:SavedTarget[];removals:Removal[]};
type Approval={target:StudentBudgetTarget;action:'save'|'remove';expectedVersion:string|null;emptyWitness:string|null;reviewId:string;expires:number};
const reviewDuration=10*60_000,receiptDuration=30*60_000,maxTargets=120,maxRemovals=240;
const unavailable=()=>new HttpError(404,'Student monthly budgets are unavailable.');
const changed=()=>new HttpError(409,'This budget changed. Refresh this month and review it again.');
const invalid=(message:string)=>new HttpError(400,message);
const key=(g:StudentGrant)=>'student-monthly-budget:v1:'+g.scope;
const context=(g:StudentGrant)=>studentLedgerReviewContext(g,JSON.stringify(['student-monthly-budget-v1',g.scope,g.generation]));
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);

function validMonth(value:unknown):value is string{
 return typeof value==='string'&&/^\d{4}-(?:0[1-9]|1[0-2])$/.test(value)&&validLedgerDate(value+'-01');
}
function strict(input:Data,keys:string[]){
 if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).some(k=>!keys.includes(k)))throw invalid('Use the monthly budget fields.');
}
async function access(g:StudentGrant){
 if(!studentLedgerGrantEnabled(g)||!await studentGrantCurrent(g))throw unavailable();
}
async function read(g:StudentGrant){
 await access(g);
 const raw=await keyGet(key(g));
 const data:Budgets=raw?JSON.parse(await unseal(raw,key(g))):{targets:[],removals:[]};
 return {raw,data};
}
function view({id,version,month,currency,category,limitMinor,bufferMinor,updatedAt}:StudentBudgetTarget):StudentBudgetTarget{
 return {id,version,month,currency,category,limitMinor,bufferMinor,updatedAt};
}
function sameSlot(a:BudgetSlot,b:BudgetSlot){
 return a.month===b.month&&a.currency===b.currency&&budgetCategoryKey(a.category)===budgetCategoryKey(b.category);
}
async function slotKey(g:StudentGrant,slot:BudgetSlot){
 const input=JSON.stringify([g.scope,slot.month,slot.currency,budgetCategoryKey(slot.category)]);
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input));
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
const absenceWitness=(removals:Removal[],slot:string)=>removals.findLast(item=>item.slot===slot)?.reviewId??null;
function parseSlot(input:Data):BudgetSlot{
 if(!validMonth(input.month))throw invalid('Choose a month in YYYY-MM format.');
 if(typeof input.currency!=='string'||!Object.hasOwn(ledgerCurrencies,input.currency))throw invalid('Choose a supported currency.');
 return {month:input.month,currency:input.currency as LedgerCurrency,category:ledgerCategory(input.category)};
}
function parseAmounts(input:Data,currency:LedgerCurrency){
 const digits=ledgerCurrencies[currency];
 const limitMinor=parseLedgerMinor(input.limit,digits);
 const bufferMinor=parseBudgetSetAside(input.buffer,digits);
 if(limitMinor===null||bufferMinor===null)
  throw invalid('Enter a positive spending target and an optional set-aside using the decimal places for '+currency+'.');
 return {limitMinor,bufferMinor};
}
export async function studentMonthlyBudgets(g:StudentGrant,month:unknown){
 if(!validMonth(month))throw invalid('Choose a month in YYYY-MM format.');
 const {data}=await read(g);await access(g);
 const targets=data.targets.filter(item=>item.month===month).map(view)
  .sort((a,b)=>a.currency.localeCompare(b.currency)||a.category.localeCompare(b.category));
 return {month,targets};
}
async function review(g:StudentGrant,input:Data){
 const remove=input.operation==='reviewRemove';
 strict(input,remove?['operation','month','currency','category','expectedVersion']:['operation','month','currency','category','expectedVersion','limit','buffer']);
 const slot=parseSlot(input),expectedVersion=input.expectedVersion;
 if(remove?!uuid(expectedVersion):expectedVersion!==null&&!uuid(expectedVersion))throw invalid('Refresh the budget before reviewing changes.');
 const {data}=await read(g),previous=data.targets.find(item=>sameSlot(item,slot));
 if((previous?.version??null)!==expectedVersion)throw changed();
 if(!previous&&data.targets.length>=maxTargets)throw new HttpError(409,'Your workspace has 120 saved budget targets. Remove a target before adding one.');
 const now=Date.now(),expires=now+reviewDuration;
 const target:StudentBudgetTarget=remove?view(previous!):{
  ...slot,...parseAmounts(input,slot.currency),id:previous?.id??crypto.randomUUID(),version:crypto.randomUUID(),updatedAt:now,
 };
 const action=remove?'remove' as const:'save' as const;
 const emptyWitness=expectedVersion===null?absenceWitness(data.removals.filter(item=>item.until>now),await slotKey(g,slot)):null;
 const approval:Approval={target,expectedVersion,emptyWitness,action,reviewId:crypto.randomUUID(),expires};
 await access(g);
 return {kind:'review' as const,action,target,expires,token:await seal(JSON.stringify(approval),context(g))};
}
async function readApproval(g:StudentGrant,token:unknown):Promise<Approval>{
 try{
  if(typeof token!=='string'||token.length>6000)throw changed();
  const approval=JSON.parse(await unseal(token,context(g))) as Approval;
  if(!uuid(approval.reviewId)||!Number.isSafeInteger(approval.expires)||!['save','remove'].includes(approval.action))throw changed();
  return approval;
 }catch{throw changed();}
}
async function storeBudget(g:StudentGrant,raw:string|null,next:Budgets,expires:number){
 await access(g);
 const guard=studentMutationGuard(g);
 const sealed=await seal(JSON.stringify(next),key(g));
 const now=Date.now();
 const result=await db().prepare(
  'INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ? AND ?>? AND ?>round(unixepoch(\'subsec\')*1000)'+guard.sql+
  ' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at'
 ).bind(key(g),sealed,now,key(g),raw,expires,now,expires,...guard.bindings).run();
 return !!result.meta.changes;
}
async function resolve(g:StudentGrant,input:Data){
 const status=input.operation==='status';
 strict(input,status?['operation','token']:['operation','token','approved']);
 if(!status&&input.approved!==true)throw invalid('Confirm the exact budget review.');
 const proposal=await readApproval(g,input.token);
 const {target,action,expectedVersion,emptyWitness,reviewId,expires}=proposal;
 const slot=await slotKey(g,target);
 for(let attempt=0;attempt<4;attempt++){
  const {raw,data}=await read(g),now=Date.now();
  const previous=data.targets.find(item=>sameSlot(item,target));
  const removals=data.removals.filter(item=>item.until>now);
  if(previous?.reviewId===reviewId)return {kind:'saved' as const,target:view(previous)};
  const removed=removals.find(item=>item.reviewId===reviewId);
  if(removed)return {kind:'removed' as const,id:removed.id,month:removed.month};
  if(expires<=now||(previous?.version??null)!==expectedVersion||(expectedVersion===null&&emptyWitness!==absenceWitness(removals,slot))){
   if(status)return {kind:'changed' as const};
   throw changed();
  }
  if(status)return {kind:'reviewable' as const};
  const next:Budgets={targets:data.targets.filter(item=>!sameSlot(item,target)),removals};
  if(action==='remove'){
   if(removals.length>=maxRemovals)throw new HttpError(429,'Several budgets were removed recently. Wait before removing another.');
   next.removals=[...removals,{id:target.id,month:target.month,slot,reviewId,until:now+receiptDuration}];
  }else{
   if(next.targets.length>=maxTargets)throw new HttpError(409,'Your workspace has 120 saved budget targets. Remove a target before adding one.');
   next.targets.push({...target,updatedAt:now,reviewId});
  }
  if(await storeBudget(g,raw,next,expires)){
   if(action==='remove')return {kind:'removed' as const,id:target.id,month:target.month};
   return {kind:'saved' as const,target:{...target,updatedAt:now}};
  }
 }
 throw changed();
}
export async function studentMonthlyBudgetAction(g:StudentGrant,input:Data){
 await access(g);
 if(input?.operation==='review'||input?.operation==='reviewRemove')return review(g,input);
 if(input?.operation==='confirm'||input?.operation==='status')return resolve(g,input);
 throw invalid('Choose a monthly budget action.');
}
