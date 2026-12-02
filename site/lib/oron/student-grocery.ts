import {previewStudentRecipe,type StudentRecipePreview} from './student-recipe-grocery';
import {HttpError} from './auth';
import {groceryBasketTurn,groceryMenu,interpretGroceryRequest,type GroceryBasketState,type GroceryInterpretation} from './grocery-basket';
import {db,get,keyGet,seal,unseal,type Data} from './store';
import {studentGrantCurrent,studentGroceryEnabled,studentMutationGuard,studentStudyEnabled,type StudentGrant} from './student-workspace';
import {confirmStudyGoal,reviewStudyGoal,studyGoalView,type StudentStudyGoal} from './student-study-goals';

type Line={product:string;pack:'500g'|'1kg';quantity:number};
type Selection={items:Line[];budget:string;strict:boolean};
type Review=Selection&{expires:number;sections:{title:string;items:string[]}[]};
type Stored={state:GroceryBasketState;review:Review};
type Envelope={version:string;generation:string|null;expires:number;sealed:string|null};
export type GroceryView={version:string|null;menu:typeof groceryMenu;review:Review|null;message?:string;href?:string;followUpAvailable?:true};
type FollowUpClaim={quoteVersion:string;quoteExpires:number;date:string;time:string;timeZone:string;nextDueAt:number;expires:number;generation:string|null;studyToken:string};
type FollowUpReceipt={id:string;version:string;title:string;status:StudentStudyGoal['status'];date:string;time:string;timeZone:string;nextDueAt:number|null};
export type GroceryFollowUpResult=
 |{phase:'review';version:string;token:string;expires:number;task:{title:string;date:string;time:string;timeZone:string;nextDueAt:number}}
 |{phase:'saved'|'conflict';reminder:FollowUpReceipt}
 |{phase:'removed'|'reviewable'|'changed'|'expired';task?:{title:string;date:string;time:string;timeZone:string;nextDueAt:number}};
const followUpTitle='Check whether I completed my reviewed grocery basket';
const stale=()=>new HttpError(409,'Your basket review changed or expired. Refresh the panel and review the current selection.');
const key=(g:StudentGrant)=>'student-grocery:'+g.scope;
const aad=(grant:StudentGrant,version:string)=>JSON.stringify(['student-grocery',grant.scope,grant.generation,version]);
const followUpAad=(grant:StudentGrant)=>JSON.stringify(['student-grocery-follow-up-v1',grant.scope,grant.generation]);
const goalKind='student-study-goal';
const goalRemovedKind=goalKind+'-removed';
async function access(grant:StudentGrant){
 if(!studentGroceryEnabled(grant.actor)||!await studentGrantCurrent(grant))throw new HttpError(404,'Student grocery baskets are unavailable.');
}
async function followUpAccess(grant:StudentGrant){
 await access(grant);
 if(!studentStudyEnabled(grant.actor))throw new HttpError(404,'Private study reminders are unavailable.');
}
function selection(input:Data):Selection{
 if(!Array.isArray(input.items)||input.items.length<1||input.items.length>groceryMenu.length)throw new HttpError(400,'Choose one to four different grocery items.');
 const seen=new Set<string>();
 const items:Line[]=input.items.map((line:Data)=>{
  if(!line||!groceryMenu.some(p=>p.id===line.product)||seen.has(line.product)||!['500g','1kg'].includes(line.pack)||!Number.isInteger(line.quantity)||line.quantity<1||line.quantity>6)
   throw new HttpError(400,'Choose each item once, with a 500g or 1kg pack and one to six packs per item.');
  seen.add(line.product);return {product:line.product,pack:line.pack,quantity:line.quantity};
 });
 if(typeof input.budget!=='string'||!/^\d{1,3}(?:\.\d{1,2})?$/.test(input.budget)||Number(input.budget)<=0)throw new HttpError(400,'Enter an item budget from £0.01 to £999.99.');
 const budget=Number(input.budget).toFixed(2);
 if(input.strict!==undefined&&typeof input.strict!=='boolean')throw new HttpError(400,'Choose whether your budget is strict.');
 const strict=input.strict===true;
 return {items,budget,strict};
}
async function snapshot(grant:StudentGrant){
 await access(grant);
 const raw=await keyGet(key(grant));
 let envelope:Envelope|null=null,saved:Stored|null=null;
 try{
  const record:Envelope|null=raw?JSON.parse(raw):null;
  if(record?.generation===grant.generation && typeof record.version==='string'){
   envelope=record;
   if(record.sealed && record.expires>Date.now())saved=JSON.parse(await unseal(record.sealed,aad(grant,record.version)));
  }
 }catch{envelope=null;saved=null;} // A corrupt/old draft can be replaced. It can never release a link.
 return {raw,envelope,saved};
}
function exactOperation(input:Data,keys:string[]){
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!keys.includes(k)))throw new HttpError(400,'Choose the displayed grocery follow-up action.');
}
function followUpTask(goal:StudentStudyGoal):FollowUpReceipt{
 if(goal.schedule.type!=='once')throw new HttpError(409,'The saved grocery follow-up changed. Check Your day for its current status.');
 return {id:goal.id,version:goal.version,title:goal.title,status:goal.status,date:goal.schedule.date,time:goal.schedule.time,timeZone:goal.timeZone,nextDueAt:goal.nextDueAt};
}
function followUpMatches(goal:StudentStudyGoal,claim:Pick<FollowUpClaim,'date'|'time'|'timeZone'>){
 return goal.title===followUpTitle&&goal.nextStep===followUpTitle&&goal.status==='active'&&goal.workspaceOnly===true&&goal.commitment?.person===null&&goal.schedule.type==='once'&&goal.schedule.date===claim.date&&goal.schedule.time===claim.time&&goal.timeZone===claim.timeZone;
}
async function existingFollowUp(grant:StudentGrant,claim:FollowUpClaim):Promise<GroceryFollowUpResult|null>{
 const row=await get(grant.scope,goalKind,claim.quoteVersion);
 if(row){
  const goal=await studyGoalView(grant,row,Date.now()),reminder=followUpTask(goal);
  if(row.appliedReview!==claim.quoteVersion&&(!goal.commitment||goal.schedule.type!=='once'))throw stale();
  return row.appliedReview===claim.quoteVersion&&followUpMatches(goal,claim)?{phase:'saved',reminder}:{phase:'conflict',reminder};
 }
 if(await get(grant.scope,goalRemovedKind,claim.quoteVersion))return {phase:'removed'};
 return null;
}
async function claimFromToken(grant:StudentGrant,input:Data):Promise<FollowUpClaim>{
 if(typeof input.token!=='string'||input.token.length>8000)throw new HttpError(400,'Review the private follow-up before saving.');
 try{
  const claim=JSON.parse(await unseal(input.token,followUpAad(grant))) as FollowUpClaim;
  if(claim.generation!==grant.generation||typeof claim.quoteVersion!=='string'||typeof claim.studyToken!=='string'||!Number.isSafeInteger(claim.quoteExpires)||!Number.isSafeInteger(claim.expires)||!Number.isSafeInteger(claim.nextDueAt)||typeof claim.date!=='string'||typeof claim.time!=='string'||typeof claim.timeZone!=='string')throw stale();
  return claim;
 }catch{throw stale();}
}
async function quoteState(grant:StudentGrant,claim:FollowUpClaim):Promise<Exclude<GroceryFollowUpResult,{phase:'review'|'saved'|'conflict'|'removed'}>>{
 const raw=await keyGet(key(grant));if(!raw)return {phase:'changed'};
 let envelope:Envelope,saved:Stored;
 try{
  envelope=JSON.parse(raw) as Envelope;
  if(envelope.version!==claim.quoteVersion||envelope.generation!==grant.generation)return {phase:'changed'};
  if(!envelope.sealed||envelope.expires!==claim.quoteExpires)return {phase:'changed'};
  saved=JSON.parse(await unseal(envelope.sealed,aad(grant,envelope.version))) as Stored;
 }catch{return {phase:'changed'};}
 if(Date.now()>=Math.min(claim.expires,claim.quoteExpires,envelope.expires,saved.review.expires))return {phase:'expired'};
 if(saved.review.expires!==claim.quoteExpires)return {phase:'changed'};
 return {phase:'reviewable',task:{title:followUpTitle,date:claim.date,time:claim.time,timeZone:claim.timeZone,nextDueAt:claim.nextDueAt}};
}
async function reviewFollowUp(grant:StudentGrant,input:Data,now:number):Promise<GroceryFollowUpResult>{
 await followUpAccess(grant);exactOperation(input,['operation','version','date','time','timeZone']);
 if(input.operation!=='reviewFollowUp'||typeof input.version!=='string'||!/^[a-f0-9-]{36}$/i.test(input.version)||typeof input.date!=='string'||typeof input.time!=='string'||typeof input.timeZone!=='string')throw new HttpError(400,'Choose a date, time and time zone for this private follow-up.');
 const requested={date:input.date,time:input.time,timeZone:input.timeZone};
 const current=await snapshot(grant);
 if(!current.envelope||current.envelope.version!==input.version||!current.saved||current.saved.review.expires<=now)throw stale();
 const existing=await get(grant.scope,goalKind,input.version);
 if(existing){
  const goal=await studyGoalView(grant,existing,now),reminder=followUpTask(goal);
  if(existing.appliedReview!==input.version&&(!goal.commitment||goal.schedule.type!=='once'))throw stale();
  return followUpMatches(goal,requested)?{phase:'saved',reminder}:{phase:'conflict',reminder};
 }
 if(await get(grant.scope,goalRemovedKind,input.version))return {phase:'removed'};
 const selected=await reviewStudyGoal(grant,{title:followUpTitle,nextStep:followUpTitle,timeZone:input.timeZone,tone:'gentle',schedule:{type:'once',date:input.date,time:input.time}},now,undefined,{person:null},{id:input.version},true);
 const expires=Math.min(current.saved.review.expires,now+10*60_000,selected.nextDueAt);
 if(await keyGet(key(grant))!==current.raw)throw stale();
 const claim:FollowUpClaim={quoteVersion:input.version,quoteExpires:current.saved.review.expires,...requested,nextDueAt:selected.nextDueAt,expires,generation:grant.generation,studyToken:selected.token};
 return {phase:'review',version:input.version,token:await seal(JSON.stringify(claim),followUpAad(grant)),expires,task:{title:followUpTitle,...requested,nextDueAt:selected.nextDueAt}};
}
async function confirmFollowUp(grant:StudentGrant,input:Data,now:number):Promise<GroceryFollowUpResult>{
 await followUpAccess(grant);exactOperation(input,['operation','token','approved']);
 if(input.operation!=='confirmFollowUp'||input.approved!==true)throw new HttpError(400,'Confirm the exact private follow-up before saving it.');
 const claim=await claimFromToken(grant,input),existing=await existingFollowUp(grant,claim);
 if(existing)return existing;
 const current=await snapshot(grant);
 if(!current.envelope||current.envelope.version!==claim.quoteVersion||!current.saved||current.saved.review.expires!==claim.quoteExpires||Date.now()>=Math.min(claim.expires,claim.quoteExpires))throw stale();
 const originGuard={sql:' AND (SELECT value FROM keys WHERE key=?) IS ? AND CAST((SELECT json_extract(value,\'$.expires\') FROM keys WHERE key=?) AS INTEGER)>CAST(? AS INTEGER)',bindings:[key(grant),current.raw,key(grant),String(now)]};
 const validateOrigin=async()=>{await followUpAccess(grant);if(await keyGet(key(grant))!==current.raw)throw stale();};
 await confirmStudyGoal(grant,claim.studyToken,now,originGuard,claim.quoteExpires,validateOrigin);
 const saved=await existingFollowUp(grant,claim);
 if(saved)return saved;
 throw stale();
}
async function statusFollowUp(grant:StudentGrant,input:Data):Promise<GroceryFollowUpResult>{
 await followUpAccess(grant);exactOperation(input,['operation','token']);
 if(input.operation!=='followUpStatus')throw new HttpError(400,'Choose a private follow-up status check.');
 const claim=await claimFromToken(grant,input),existing=await existingFollowUp(grant,claim);
 return existing??await quoteState(grant,claim);
}
async function write(grant:StudentGrant,previous:string|null,saved:Stored|null){
 await access(grant);
 const version=crypto.randomUUID(),guard=studentMutationGuard(grant);
 const row:Envelope={version,generation:grant.generation,expires:saved?.review.expires??0,sealed:saved?await seal(JSON.stringify(saved),aad(grant,version)):null};
 const raw=JSON.stringify(row);
 const updated=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(key(grant),raw,Date.now(),key(grant),previous,...guard.bindings).run();
 if(!updated.meta.changes)throw stale();
 return {raw,version};
}
export async function studentGrocery(grant:StudentGrant,input?:Data):Promise<GroceryView|GroceryInterpretation|GroceryFollowUpResult|StudentRecipePreview>{
 if(input?.operation==='previewRecipe'){
  await access(grant);
  const preview=await previewStudentRecipe(grant.scope,input);
  await access(grant);
  return preview;
 }
 if(input?.operation==='interpret'){
  await access(grant);
  if(Object.keys(input).sort().join(',')!=='operation,text'||typeof input.text!=='string')throw new HttpError(400,'Send only the grocery request text to interpret.');
  try{return interpretGroceryRequest(input.text);}catch(error){throw new HttpError(400,error instanceof Error?error.message:'Use a shorter grocery request.');}
 }
 if(input?.operation==='reviewFollowUp')return reviewFollowUp(grant,input,Date.now());
 if(input?.operation==='confirmFollowUp')return confirmFollowUp(grant,input,Date.now());
 if(input?.operation==='followUpStatus')return statusFollowUp(grant,input);
 const current=await snapshot(grant);
 const followUpAvailable=studentStudyEnabled(grant.actor)?{followUpAvailable:true as const}:{};
 const view:GroceryView={menu:groceryMenu,version:current.envelope?.version??null,review:current.saved?.review??null,...followUpAvailable};
 if(input===undefined){await access(grant);return view;}
 const op=input.operation;
 if(!['review','open','cancel'].includes(op))throw new HttpError(400,'Choose a grocery basket operation.');
 if(input.version!==view.version)throw stale();
 if(op!=='review'&&!current.saved)throw stale();
 if(op!=='cancel'&&input.consent!==true)throw new HttpError(400,'Review how the retailer lookup works and confirm your choice.');
 const chosen=op==='review'?selection(input):current.saved!.review;
 if(op!=='review'&&('items' in input||'budget' in input||'strict' in input))throw new HttpError(400,'Edit and review the basket before opening it.');
 // Claim a unique generation before external reads. Replays cannot reuse the previous approval.
 const claim=await write(grant,current.raw,null);
 const empty:GroceryView={menu:groceryMenu,version:claim.version,review:null,...followUpAvailable};
 if(op==='cancel')return {...empty,message:'Basket review cancelled.'};
 const stillCurrent=async()=>studentGroceryEnabled(grant.actor)&&await studentGrantCurrent(grant)&&await keyGet(key(grant))===claim.raw;
 const prompt=op==='open'?'Prepare basket link':'Grocery basket: '+chosen.items.map(l=>l.quantity+' x '+l.pack+' '+groceryMenu.find(p=>p.id===l.product)!.name).join(' and ')+', '+(chosen.strict?'under':'up to')+' £'+chosen.budget;
 const result=await groceryBasketTurn(grant.scope,prompt,op==='open'?current.saved!.state:undefined,Date.now(),stillCurrent);
 if(!result)throw new HttpError(503,'The grocery basket could not be checked.');
 await access(grant);if(!await stillCurrent())throw stale();
 const link=result.reply.sources[0]?.url;
 if(link){
  if(op!=='open'||result.status!=='evidence_ready'||!/^https:\/\/hodmedods\.co\.uk\/buy\/\d+:\d+(?:,\d+:\d+){0,3}\?continue_to=%2Fcart$/.test(link))throw new HttpError(503,'The retailer handoff could not be verified.');
  const finished=await write(grant,claim.raw,null);
  if(Date.now()>=current.saved!.review.expires)throw stale();
  return {...empty,version:finished.version,href:link,message:'Your reviewed basket is ready to open.'};
 }
 const message=result.reply.summary.replace(/ Reply “Prepare basket link” or “Cancel basket”\./,'');
 if(!result.pending?.offers)return {...empty,message};
 const review:Review={items:chosen.items,budget:chosen.budget,strict:chosen.strict,expires:result.pending.expires,sections:result.reply.sections};
 const next=await write(grant,claim.raw,{review,state:result.pending});
 return {menu:groceryMenu,version:next.version,review,message,...followUpAvailable};
}
