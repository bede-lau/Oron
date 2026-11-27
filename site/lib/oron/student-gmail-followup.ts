import {HttpError} from './auth';
import {originalGmailHeader,type MailHeader} from './student-gmail';
import {studentReadBinding} from './student-google-calendar';
import {confirmStudyGoal,reviewStudyGoal} from './student-study-goals';
import {db,get,seal,unseal,type Data} from './store';
import {studentGmailEnabled,studentGrantCurrent,studentMutationGuard,studentStudyEnabled,type StudentGrant} from './student-workspace';

type Approval={id:string;selection:string;goalToken:string;link:string;generation:string|null;expires:number};
export type GmailFollowupReview={header:MailHeader;task:string;date:string;time:string;timeZone:string;due:number;token:string};
const cursor=(g:StudentGrant)=>'student-gmail-followup:'+g.scope;
const changed=()=>new HttpError(409,'The message, review or connection changed. Read the Inbox and review the follow-up again.');
const kind='student-study-goal';
async function allowed(g:StudentGrant){
 if(!studentGmailEnabled(g.actor)||!studentStudyEnabled(g.actor)||!await studentGrantCurrent(g))throw new HttpError(404,'Private Inbox follow-ups unavailable.');
}
function exactKeys(input:Data,keys:string[]){
 if(Object.keys(input).some(key=>!keys.includes(key)))throw new HttpError(400,'Use only the displayed private follow-up fields.');
}
export async function gmailFollowup(g:StudentGrant,input:Data){
 await allowed(g);
 const google={...g,readService:'gmail' as const};
 if(input.operation==='followupSource'){
  exactKeys(input,['operation','id','itemVersion']);
  if(typeof input.id!=='string'||typeof input.itemVersion!=='string')throw changed();
  const row=await get(g.scope,kind,input.id);
  if(!row||row.version!==input.itemVersion)throw changed();
  const source=row.gmailOrigin;
  if(typeof source!=='string')throw changed();
  const {header,version}=await originalGmailHeader(g,source,undefined,true);
  const connection=await studentReadBinding(google,version),grant=studentMutationGuard(g);
  const visible=await db().prepare("SELECT 1 AS ok FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=?"+connection.sql+grant.sql)
   .bind(g.scope,kind,row.id,row.version,...connection.bindings,...grant.bindings).first();
  if(!visible||!studentStudyEnabled(g.actor)||!studentGmailEnabled(g.actor))throw changed();
  return {header};
 }
 if(input.operation==='reviewFollowup'){
  exactKeys(input,['operation','version','selection','task','date','time','timeZone']);
  if(typeof input.selection!=='string'||typeof input.version!=='string'||typeof input.task!=='string'||!input.task.trim()||input.task.length>120)throw new HttpError(400,'Enter a task of up to 120 characters.');
  const {header,version,expires}=await originalGmailHeader(g,input.selection,input.version);
  const id=crypto.randomUUID(),now=Date.now(),goal=await reviewStudyGoal(g,{title:input.task,nextStep:input.task,timeZone:input.timeZone,tone:'gentle',schedule:{type:'once',date:input.date,time:input.time}},now,undefined,{person:null},{id,gmailSource:input.selection});
  const link=await studentReadBinding(google,version),guard=studentMutationGuard(g);
  const approval:Approval={id,selection:input.selection,goalToken:goal.token,link:version,generation:g.generation,expires:Math.min(expires,now+600000,goal.nextDueAt)};
  const token=await seal(JSON.stringify(approval),cursor(g)+':review');
  if(approval.expires<=Date.now())throw changed();
  const result=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1'+guard.sql+link.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
   .bind(cursor(g),id,now,...guard.bindings,...link.bindings).run();
  if(!result.meta.changes)throw changed();
  return {header,task:goal.fields.title,date:input.date,time:input.time,timeZone:goal.fields.timeZone,due:goal.nextDueAt,token} satisfies GmailFollowupReview;
 }
 const cancel=input.operation==='cancelFollowup';
 if(!cancel&&input.operation!=='confirmFollowup')throw new HttpError(400,'Review a follow-up first.');
 exactKeys(input,['operation','version','confirmed','token']);
 let approval:Approval;
 try{if((cancel?input.confirmed!==undefined:input.confirmed!==true)||typeof input.token!=='string'||input.token.length>18000)throw changed();approval=JSON.parse(await unseal(input.token,cursor(g)+':review'));}catch{throw changed();}
 if(approval.generation!==g.generation||approval.link!==input.version)throw changed();
 const connected=await studentReadBinding(google,approval.link);
 const workspace=studentMutationGuard(g);
 const acknowledged=async()=>!!await db().prepare("SELECT 1 AS acknowledged FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.gmailOrigin')=?"+connected.sql+workspace.sql)
  .bind(g.scope,kind,approval.id,approval.selection,...connected.bindings,...workspace.bindings).first();
 if(await acknowledged())return {saved:true};
 if(await get(g.scope,kind,approval.id)){
  if(await acknowledged())return {saved:true};
  throw changed();
 }
 if(cancel){
  const guard=studentMutationGuard(g);
  const changedCursor=await db().prepare("UPDATE keys SET value='',updated_at=? WHERE key=? AND value=? AND NOT EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=?)"+connected.sql+guard.sql)
   .bind(Date.now(),cursor(g),approval.id,g.scope,kind,approval.id,...connected.bindings,...guard.bindings).run();
  if(changedCursor.meta.changes)return {cancelled:true};
  if(await acknowledged())return {saved:true};
  throw changed();
 }
 if(approval.expires<=Date.now()||await get(g.scope,kind+'-removed',approval.id))throw changed();
 const latest=await db().prepare('SELECT 1 AS current FROM keys WHERE key=? AND value=?').bind(cursor(g),approval.id).first();
 if(!latest)throw changed();
 try{
  await originalGmailHeader(g,approval.selection,approval.link);
  const final=await studentReadBinding(google,approval.link);
  if(connected.sub!==final.sub)throw changed();
  const guard={sql:final.sql+' AND (SELECT value FROM keys WHERE key=?)=?',bindings:[...final.bindings,cursor(g),approval.id]};
  await confirmStudyGoal(g,approval.goalToken,Date.now(),guard,approval.expires);
 }catch(error){if(!await acknowledged())throw error;}
 return {saved:true};
}
