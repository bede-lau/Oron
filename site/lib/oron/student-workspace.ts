import { db, keyGet, runtime } from './store';
import {groupPilotActors,groupPreviewEnabled} from './group-access';
import {acceptedStudentActors,acceptedStudentInvitation,studentAdmissionGuard} from './student-admission';

type StudentBinding='STUDENT_DINING_PARTICIPANTS'|'STUDENT_APPOINTMENT_PARTICIPANTS'|'STUDENT_CONTACTS_PARTICIPANTS'|'STUDENT_SEC_FILINGS_PARTICIPANTS'|'STUDENT_TUBE_TIMETABLE_PARTICIPANTS'|'STUDENT_GROCERY_PARTICIPANTS'|'STUDENT_JOURNAL_PARTICIPANTS'|'STUDENT_STUDY_GOAL_PARTICIPANTS'|'STUDENT_TELEGRAM_PARTICIPANTS'|'STUDENT_PUBLIC_WATCH_PARTICIPANTS'|'STUDENT_HEALTH_IMPORT_PARTICIPANTS'|'STUDENT_LEDGER_PARTICIPANTS'|'STUDENT_CALENDAR_CAPTURE_PARTICIPANTS'|'STUDENT_GROUP_TELEGRAM_PARTICIPANTS'|'STUDENT_GOOGLE_CALENDAR_PARTICIPANTS'|'STUDENT_GOOGLE_EVENT_PARTICIPANTS'|'STUDENT_SOCIAL_READ_PARTICIPANTS'|'STUDENT_GMAIL_PARTICIPANTS'|'STUDENT_GMAIL_CONTENT_PARTICIPANTS'|'STUDENT_WEB_SOCIAL_READ_PARTICIPANTS'|'STUDENT_SHOE_COMPARISON_PARTICIPANTS'|'STUDENT_TUBE_STATUS_PARTICIPANTS'|'STUDENT_BUS_ARRIVALS_PARTICIPANTS'|'STUDENT_GMAIL_DRAFT_WRITE_PARTICIPANTS'|'STUDENT_GMAIL_LABEL_WRITE_PARTICIPANTS'|'STUDENT_RAIL_JOURNEY_PARTICIPANTS';
function participants(binding:StudentBinding='STUDENT_JOURNAL_PARTICIPANTS'):string[]{
 const raw=(runtime() as Partial<Record<StudentBinding,string>>)[binding];
 if(!raw || raw.length>12000)return [];
 try{
  const ids:unknown=JSON.parse(raw);
  return Array.isArray(ids) && ids.length<=64 && ids.every(id=>typeof id==='string' && /^[a-zA-Z0-9_:.-]{1,160}$/.test(id))?[...new Set(ids)]:[];
 }catch{return [];}
}
export const studentEnrolled=(actor:string)=>participants().includes(actor);
export const studentCaptureEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_CALENDAR_CAPTURE_PARTICIPANTS').includes(actor);
export const studentCaptureGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentCaptureEnabled(grant.actor);
export const studentSecFilingsEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_SEC_FILINGS_PARTICIPANTS').includes(actor);
export const studentTubeStatusEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_TUBE_STATUS_PARTICIPANTS').includes(actor);
export const studentBusArrivalsEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_BUS_ARRIVALS_PARTICIPANTS').includes(actor);
export const studentTubeEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_TUBE_TIMETABLE_PARTICIPANTS').includes(actor);
const railAccess=(actor:string,invited:boolean)=>(invited||studentEnrolled(actor))&&participants('STUDENT_RAIL_JOURNEY_PARTICIPANTS').includes(actor);
export const studentRailJourneyEnabled=(actor:string)=>railAccess(actor,false);
export const studentRailJourneyGrantEnabled=(grant:StudentGrant)=>railAccess(grant.actor,!!grant.invitation);
export const studentGroceryEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_GROCERY_PARTICIPANTS').includes(actor);
export const studentDiningEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_DINING_PARTICIPANTS').includes(actor);
export const studentAppointmentsEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_APPOINTMENT_PARTICIPANTS').includes(actor);
export const studentContactsEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_CONTACTS_PARTICIPANTS').includes(actor);
export const studentGmailEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_GMAIL_PARTICIPANTS').includes(actor);
export const studentGmailContentEnabled=(actor:string)=>studentGmailEnabled(actor)&&participants('STUDENT_GMAIL_CONTENT_PARTICIPANTS').includes(actor);
export const studentGmailDraftWriteEnabled=(actor:string)=>studentGmailContentEnabled(actor)&&participants('STUDENT_GMAIL_DRAFT_WRITE_PARTICIPANTS').includes(actor);
export const studentGmailLabelWriteEnabled=(actor:string)=>studentGmailEnabled(actor)&&participants('STUDENT_GMAIL_LABEL_WRITE_PARTICIPANTS').includes(actor);
export const studentGoogleEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_GOOGLE_CALENDAR_PARTICIPANTS').includes(actor);
export const studentEventEnabled=(actor:string)=>studentGoogleEnabled(actor)&&participants('STUDENT_GOOGLE_EVENT_PARTICIPANTS').includes(actor);
export const studentStudyEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_STUDY_GOAL_PARTICIPANTS').includes(actor);
export const studentStudyGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentStudyEnabled(grant.actor);
export const studentLedgerEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_LEDGER_PARTICIPANTS').includes(actor);
export const studentLedgerGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentLedgerEnabled(grant.actor);
// Keep old static reviews compatible while pinning new invitation-backed reviews to their exact admission.
export const studentLedgerReviewContext=(grant:StudentGrant,context:string)=>grant.invitation?JSON.stringify([context,grant.invitation,grant.generation]):context;
export const studentHealthEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_HEALTH_IMPORT_PARTICIPANTS').includes(actor);
export const configuredStudentWatchActors=()=>participants('STUDENT_PUBLIC_WATCH_PARTICIPANTS').filter(studentEnrolled);
const studentWatchEnabled=(actor:string)=>configuredStudentWatchActors().includes(actor);
export const studentWatchGrantEnabled=(grant:StudentGrant)=>!!grant.invitation||studentWatchEnabled(grant.actor);
export async function studentWatchActors(owner:string){
 const invited=(await acceptedStudentActors(owner)).filter(actor=>!studentEnrolled(actor));
 return [...new Set([...configuredStudentWatchActors(),...invited])].filter(actor=>actor!==owner);
}
export const studentDeliveryActors=()=>participants('STUDENT_TELEGRAM_PARTICIPANTS').filter(studentStudyEnabled);
export const studentTelegramEnabled=(actor:string)=>studentDeliveryActors().includes(actor);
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
export async function studentWorkspaceScope(owner:string,actor:string){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['student-journal-v1',owner,actor])));
 return 'student-journal:'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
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
 return Promise.all([...new Set([...participants(),...invited])].filter(id=>id!==owner).map(async actor=>{
  const value=await keyGet(studentWorkspaceAccessKey(await studentWorkspaceScope(owner,actor)));
  return {actor,active:activeGrant(value),generation:value,...(value?.startsWith('left:')?{canRestore:false}:{}),
   studyGoals:studentStudyEnabled(actor)||invited.includes(actor),telegram:studentTelegramEnabled(actor)||invited.includes(actor),publicWatches:studentWatchEnabled(actor)||(!studentEnrolled(actor)&&invited.includes(actor)),healthImport:studentHealthEnabled(actor),spendingLedger:studentLedgerEnabled(actor)||(!studentEnrolled(actor)&&invited.includes(actor)),calendarCapture:studentCaptureEnabled(actor)||(!studentEnrolled(actor)&&invited.includes(actor)),grocery:studentGroceryEnabled(actor),tubeTimetable:studentTubeEnabled(actor),railJourney:railAccess(actor,invited.includes(actor)),contacts:studentContactsEnabled(actor),appointments:studentAppointmentsEnabled(actor),secFilings:studentSecFilingsEnabled(actor)};
 }));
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
