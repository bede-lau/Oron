import { db, keyGet, runtime } from './store';
import {groupPilotActors,groupPreviewEnabled} from './group-access';
import {acceptedStudentActors,acceptedStudentInvitation,studentAdmissionGuard,validStudentActor} from './student-admission';

type StudentBinding='STUDENT_DINING_PARTICIPANTS'|'STUDENT_APPOINTMENT_PARTICIPANTS'|'STUDENT_CONTACTS_PARTICIPANTS'|'STUDENT_SEC_FILINGS_PARTICIPANTS'|'STUDENT_TUBE_TIMETABLE_PARTICIPANTS'|'STUDENT_GROCERY_PARTICIPANTS'|'STUDENT_JOURNAL_PARTICIPANTS'|'STUDENT_STUDY_GOAL_PARTICIPANTS'|'STUDENT_TELEGRAM_PARTICIPANTS'|'STUDENT_PUBLIC_WATCH_PARTICIPANTS'|'STUDENT_HEALTH_IMPORT_PARTICIPANTS'|'STUDENT_LEDGER_PARTICIPANTS'|'STUDENT_CALENDAR_CAPTURE_PARTICIPANTS'|'STUDENT_GROUP_TELEGRAM_PARTICIPANTS'|'STUDENT_GOOGLE_CALENDAR_PARTICIPANTS'|'STUDENT_GOOGLE_EVENT_PARTICIPANTS'|'STUDENT_SOCIAL_READ_PARTICIPANTS'|'STUDENT_GMAIL_PARTICIPANTS'|'STUDENT_GMAIL_CONTENT_PARTICIPANTS'|'STUDENT_WEB_SOCIAL_READ_PARTICIPANTS'|'STUDENT_SHOE_COMPARISON_PARTICIPANTS'|'STUDENT_TUBE_STATUS_PARTICIPANTS'|'STUDENT_BUS_ARRIVALS_PARTICIPANTS'|'STUDENT_GMAIL_DRAFT_WRITE_PARTICIPANTS'|'STUDENT_GMAIL_LABEL_WRITE_PARTICIPANTS'|'STUDENT_RAIL_JOURNEY_PARTICIPANTS';
function participants(binding:StudentBinding='STUDENT_JOURNAL_PARTICIPANTS'):string[]{
 const raw=(runtime() as Partial<Record<StudentBinding,string>>)[binding];
 if(!raw || raw.length>12000)return [];
 try{
  const ids:unknown=JSON.parse(raw);
  return Array.isArray(ids) && ids.length<=64 && ids.every(validStudentActor)?[...new Set(ids)]:[];
 }catch{return [];}
}
// Route checks read live settings. The owner list can supply a request-local reader.
function studentChecks(contains:(binding:StudentBinding,actor:string)=>boolean){
 const studentEnrolled=(actor:string)=>contains('STUDENT_JOURNAL_PARTICIPANTS',actor);
 const pilot=(binding:StudentBinding)=>(actor:string)=>studentEnrolled(actor)&&contains(binding,actor);
 const studentStudyEnabled=pilot('STUDENT_STUDY_GOAL_PARTICIPANTS');
 return {
  studentEnrolled,studentStudyEnabled,
  studentTelegramEnabled:(actor:string)=>studentStudyEnabled(actor)&&contains('STUDENT_TELEGRAM_PARTICIPANTS',actor),
  railAccess:(actor:string,invited:boolean)=>(invited||studentEnrolled(actor))&&contains('STUDENT_RAIL_JOURNEY_PARTICIPANTS',actor),
  studentCaptureEnabled:pilot('STUDENT_CALENDAR_CAPTURE_PARTICIPANTS'),
  studentSecFilingsEnabled:pilot('STUDENT_SEC_FILINGS_PARTICIPANTS'),
  studentTubeEnabled:pilot('STUDENT_TUBE_TIMETABLE_PARTICIPANTS'),
  studentGroceryEnabled:pilot('STUDENT_GROCERY_PARTICIPANTS'),
  studentAppointmentsEnabled:pilot('STUDENT_APPOINTMENT_PARTICIPANTS'),
  studentContactsEnabled:pilot('STUDENT_CONTACTS_PARTICIPANTS'),
  studentLedgerEnabled:pilot('STUDENT_LEDGER_PARTICIPANTS'),
  studentHealthEnabled:pilot('STUDENT_HEALTH_IMPORT_PARTICIPANTS'),
  studentWatchEnabled:pilot('STUDENT_PUBLIC_WATCH_PARTICIPANTS'),
 };
}
const live=studentChecks((key,actor)=>participants(key).includes(actor));
const {studentWatchEnabled,railAccess}=live;
export const {studentEnrolled,studentCaptureEnabled,studentSecFilingsEnabled,studentTubeEnabled,studentGroceryEnabled,
 studentAppointmentsEnabled,studentContactsEnabled,studentStudyEnabled,studentLedgerEnabled,studentHealthEnabled,studentTelegramEnabled}=live;
export const studentCaptureGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentCaptureEnabled(grant.actor);
export const studentTubeStatusEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_TUBE_STATUS_PARTICIPANTS').includes(actor);
export const studentBusArrivalsEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_BUS_ARRIVALS_PARTICIPANTS').includes(actor);
export const studentRailJourneyEnabled=(actor:string)=>railAccess(actor,false);
export const studentRailJourneyGrantEnabled=(grant:StudentGrant)=>railAccess(grant.actor,!!grant.invitation);
export const studentDiningEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_DINING_PARTICIPANTS').includes(actor);
export const studentGmailEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_GMAIL_PARTICIPANTS').includes(actor);
export const studentGmailContentEnabled=(actor:string)=>studentGmailEnabled(actor)&&participants('STUDENT_GMAIL_CONTENT_PARTICIPANTS').includes(actor);
export const studentGmailDraftWriteEnabled=(actor:string)=>studentGmailContentEnabled(actor)&&participants('STUDENT_GMAIL_DRAFT_WRITE_PARTICIPANTS').includes(actor);
export const studentGmailLabelWriteEnabled=(actor:string)=>studentGmailEnabled(actor)&&participants('STUDENT_GMAIL_LABEL_WRITE_PARTICIPANTS').includes(actor);
export const studentGoogleEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_GOOGLE_CALENDAR_PARTICIPANTS').includes(actor);
export const studentEventEnabled=(actor:string)=>studentGoogleEnabled(actor)&&participants('STUDENT_GOOGLE_EVENT_PARTICIPANTS').includes(actor);
export const studentStudyGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentStudyEnabled(grant.actor);
export const studentLedgerGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentLedgerEnabled(grant.actor);
// Keep old static reviews compatible while pinning new invitation-backed reviews to their exact admission.
export const studentLedgerReviewContext=(grant:StudentGrant,context:string)=>grant.invitation?JSON.stringify([context,grant.invitation,grant.generation]):context;
export const configuredStudentWatchActors=()=>participants('STUDENT_PUBLIC_WATCH_PARTICIPANTS').filter(studentEnrolled);
export const studentWatchGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentWatchEnabled(grant.actor);
export async function studentWatchActors(owner:string){
 const invited=(await acceptedStudentActors(owner)).filter(actor=>!studentEnrolled(actor));
 return [...new Set([...configuredStudentWatchActors(),...invited])].filter(actor=>actor!==owner);
}
export const studentDeliveryActors=()=>participants('STUDENT_TELEGRAM_PARTICIPANTS').filter(studentStudyEnabled);
export const studentTelegramGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentTelegramEnabled(grant.actor);
export async function studentMessagingActors(owner:string){
 return [...new Set([...studentDeliveryActors(),...await acceptedStudentActors(owner)])].filter(actor=>actor!==owner);
}
export const studentShoeComparisonEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_SHOE_COMPARISON_PARTICIPANTS').includes(actor);
const webSocialListed=(actor:string)=>participants('STUDENT_WEB_SOCIAL_READ_PARTICIPANTS').includes(actor);
const telegramSocialListed=(actor:string)=>participants('STUDENT_SOCIAL_READ_PARTICIPANTS').includes(actor);
export const studentWebSocialReadEnabled=(actor:string)=>studentEnrolled(actor)&&webSocialListed(actor);
export const studentSocialReadEnabled=(actor:string)=>studentTelegramEnabled(actor)&&telegramSocialListed(actor);
export const studentWebSocialReadGrantEnabled=(grant:StudentGrant)=>
 grant.invitation?webSocialListed(grant.actor):studentWebSocialReadEnabled(grant.actor);
export const studentSocialReadGrantEnabled=(grant:StudentGrant)=>
 grant.invitation?telegramSocialListed(grant.actor):studentSocialReadEnabled(grant.actor);
export const studentGroupNoticeCandidates=()=>groupPreviewEnabled()?participants('STUDENT_GROUP_TELEGRAM_PARTICIPANTS'):[];
export function studentGroupNoticeGrantEnabled(grant:StudentGrant){
 return studentGroupNoticeCandidates().includes(grant.actor)&&studentTelegramGrantEnabled(grant)&&
  (!!grant.invitation||groupPilotActors().includes(grant.actor));
}
export async function studentGroupNoticeActors(owner:string){
 const configured=studentGroupNoticeCandidates();if(!configured.length)return [];
 const pilot=groupPilotActors(),invited=await acceptedStudentActors(owner);
 return configured.filter(actor=>actor!==owner&&(studentEnrolled(actor)?pilot.includes(actor)&&studentTelegramEnabled(actor):invited.includes(actor)));
}
const hexBytes=Array.from({length:256},(_,n)=>n.toString(16).padStart(2,'0'));
export async function studentWorkspaceScope(owner:string,actor:string){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['student-journal-v1',owner,actor])));
 let scope='student-journal:';
 for(const byte of new Uint8Array(bytes))scope+=hexBytes[byte];
 return scope;
}
export const studentWorkspaceAccessKey=(scope:string)=>'student-workspace-access:'+scope;
const activeGrant=(value:string|null)=>value===null || /^active:[a-f0-9-]{36}$/.test(value);
export type StudentGrant={actor:string;owner:string;scope:string;generation:string|null;invitation?:string};
export async function studentWorkspace(actor:string):Promise<{mode:'ordinary'|'unavailable'}|{mode:'student';grant:StudentGrant}>{
 const configured=studentEnrolled(actor);
 const owner=await keyGet('owner');
 if(owner===actor)return {mode:'ordinary'};
 if(!owner)return {mode:configured?'unavailable':'ordinary'};
 const invitation=configured?null:await acceptedStudentInvitation(owner,actor);
 if(!configured&&!invitation)return {mode:'ordinary'};
 const scope=await studentWorkspaceScope(owner,actor),generation=await keyGet(studentWorkspaceAccessKey(scope));
 if(scope===owner || !activeGrant(generation))return {mode:'unavailable'};
 return {mode:'student',grant:{scope,generation,owner,actor,...(invitation?{invitation}:{})}};
}
export function studentMutationGuard(grant?:StudentGrant){
 if(!grant)return {sql:'',bindings:[]};
 const admission=grant.invitation?studentAdmissionGuard(grant.owner,grant.actor,grant.invitation):{sql:'',bindings:[]};
 if(!grant.invitation&&!studentEnrolled(grant.actor))return {sql:' AND 0',bindings:[]};
 return {sql:" AND (SELECT value FROM keys WHERE key='owner')=? AND (SELECT value FROM keys WHERE key=?) IS ?"+admission.sql,
  bindings:[grant.owner,studentWorkspaceAccessKey(grant.scope),grant.generation,...admission.bindings]};
}
export async function studentGrantCurrent(grant:StudentGrant){
 const current=await studentWorkspace(grant.actor);
 return current.mode==='student' && current.grant.scope===grant.scope && current.grant.generation===grant.generation&&current.grant.invitation===grant.invitation;
}
export async function studentAccessList(owner:string){
 const invited=await acceptedStudentActors(owner);
 const configured=new Set(participants());
 const actors=[...new Set([...configured,...invited])].filter(id=>id!==owner);
 if(!actors.length)return [];
 const keys=await Promise.all(actors.map(async actor=>studentWorkspaceAccessKey(await studentWorkspaceScope(owner,actor))));
 const rows=await db().prepare('SELECT key,value FROM keys WHERE key IN (SELECT value FROM json_each(?))')
  .bind(JSON.stringify(keys)).all<{key:string;value:string}>();
 const generations=new Map(rows.results.map(row=>[row.key,row.value]));
 const lists=new Map<StudentBinding,Set<string>>([['STUDENT_JOURNAL_PARTICIPANTS',configured]]);
 const checks=studentChecks((key,actor)=>{
  if(!lists.has(key))lists.set(key,new Set(participants(key)));
  return lists.get(key)!.has(actor);
 });
 return actors.map((actor,index)=>{
  const value=generations.get(keys[index])??null,byInvitation=!configured.has(actor);
  return {actor,active:activeGrant(value),generation:value,...(value?.startsWith('left:')?{canRestore:false}:{}),
   studyGoals:byInvitation||checks.studentStudyEnabled(actor),telegram:byInvitation||checks.studentTelegramEnabled(actor),
   publicWatches:byInvitation||checks.studentWatchEnabled(actor),healthImport:checks.studentHealthEnabled(actor),
   spendingLedger:byInvitation||checks.studentLedgerEnabled(actor),calendarCapture:byInvitation||checks.studentCaptureEnabled(actor),
   grocery:checks.studentGroceryEnabled(actor),tubeTimetable:checks.studentTubeEnabled(actor),
   railJourney:checks.railAccess(actor,byInvitation),contacts:checks.studentContactsEnabled(actor),
   appointments:checks.studentAppointmentsEnabled(actor),secFilings:checks.studentSecFilingsEnabled(actor)};
 });
}
export async function updateStudentAccess(owner:string,actor:string,active:boolean,generation:string|null,studentLeft=false){
 if(actor===owner||generation?.startsWith('left:'))return false;
 const configured=studentEnrolled(actor),invitation=configured?null:await acceptedStudentInvitation(owner,actor);
 if(!configured&&!invitation)return false;
 const admission=invitation?studentAdmissionGuard(owner,actor,invitation):{sql:'',bindings:[]};
 const key=studentWorkspaceAccessKey(await studentWorkspaceScope(owner,actor)),value=(active?'active:':studentLeft&&invitation?'left:':'revoked:')+crypto.randomUUID();
 const write=db().prepare("INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key='owner')=? AND (SELECT value FROM keys WHERE key=?) IS ?"+admission.sql+" ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
  .bind(key,value,Date.now(),owner,key,generation,...admission.bindings);
 if(active)return Number((await write.run()).meta.changes)===1;
 const scope=key.slice('student-workspace-access:'.length);
 const labelKey='student-gmail-label:'+scope;
 // Colon begins the exact child-key range. Semicolon is its exclusive binary upper bound.
 const forget=db().prepare('DELETE FROM keys WHERE (key IN (?,?,?,?,?,?,?,?,?,?,?) OR (key>=? AND key<?)) AND (SELECT value FROM keys WHERE key=?)=?')
  .bind('student-telegram-binding:'+scope,'student-goal-chat:'+scope,'student-google-calendar:'+scope,'student-voice-consent:'+scope,'student-reminder-chat:telegram:'+scope,'student-google-event:'+scope,'student-social-read:'+scope,'student-gmail:'+scope,'student-gmail-content:'+scope,'student-grocery:'+scope,'student-contacts:'+scope,labelKey+':',labelKey+';',key,value);
 const clearWebReview=db().prepare("UPDATE keys SET value='{}',updated_at=? WHERE key=? AND (SELECT value FROM keys WHERE key=?)=?").bind(Date.now(),'student-web-social-read:'+scope,key,value);
 const [result]=await db().batch([write,forget,clearWebReview]);
 return Number(result.meta.changes)===1;
}
