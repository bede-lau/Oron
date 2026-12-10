import { db, keyGet, runtime } from './store';
import {groupPilotActors} from './group-access';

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
export const studentSecFilingsEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_SEC_FILINGS_PARTICIPANTS').includes(actor);
export const studentTubeStatusEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_TUBE_STATUS_PARTICIPANTS').includes(actor);
export const studentBusArrivalsEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_BUS_ARRIVALS_PARTICIPANTS').includes(actor);
export const studentTubeEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_TUBE_TIMETABLE_PARTICIPANTS').includes(actor);
export const studentRailJourneyEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_RAIL_JOURNEY_PARTICIPANTS').includes(actor);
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
export const studentLedgerEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_LEDGER_PARTICIPANTS').includes(actor);
export const studentHealthEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_HEALTH_IMPORT_PARTICIPANTS').includes(actor);
export const studentWatchActors=()=>participants('STUDENT_PUBLIC_WATCH_PARTICIPANTS').filter(studentEnrolled);
export const studentWatchEnabled=(actor:string)=>studentWatchActors().includes(actor);
export const studentDeliveryActors=()=>participants('STUDENT_TELEGRAM_PARTICIPANTS').filter(studentStudyEnabled);
export const studentTelegramEnabled=(actor:string)=>studentDeliveryActors().includes(actor);
export const studentShoeComparisonEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_SHOE_COMPARISON_PARTICIPANTS').includes(actor);
export const studentWebSocialReadEnabled=(actor:string)=>studentEnrolled(actor)&&participants('STUDENT_WEB_SOCIAL_READ_PARTICIPANTS').includes(actor);
export const studentSocialReadEnabled=(actor:string)=>studentTelegramEnabled(actor)&&participants('STUDENT_SOCIAL_READ_PARTICIPANTS').includes(actor);
export function studentGroupNoticeActors(){
 const admitted=groupPilotActors();
 return participants('STUDENT_GROUP_TELEGRAM_PARTICIPANTS').filter(actor=>admitted.includes(actor)&&studentTelegramEnabled(actor));
}
export async function studentWorkspaceScope(owner:string,actor:string){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['student-journal-v1',owner,actor])));
 return 'student-journal:'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
const accessKey=(scope:string)=>'student-workspace-access:'+scope;
const activeGrant=(value:string|null)=>value===null || /^active:[a-f0-9-]{36}$/.test(value);
export type StudentGrant={actor:string;owner:string;scope:string;generation:string|null};
export async function studentWorkspace(actor:string):Promise<{mode:'ordinary'|'unavailable'}|{mode:'student';grant:StudentGrant}>{
 if(!studentEnrolled(actor))return {mode:'ordinary'};
 const owner=await keyGet('owner');
 if(owner===actor)return {mode:'ordinary'};
 if(!owner)return {mode:'unavailable'};
 const scope=await studentWorkspaceScope(owner,actor),generation=await keyGet(accessKey(scope));
 if(scope===owner || !activeGrant(generation))return {mode:'unavailable'};
 return {mode:'student',grant:{scope,generation,owner,actor}};
}
export function studentMutationGuard(grant?:StudentGrant){
 if(!grant)return {sql:'',bindings:[]};
 if(!studentEnrolled(grant.actor))return {sql:' AND 0',bindings:[]};
 return {sql:" AND (SELECT value FROM keys WHERE key='owner')=? AND (SELECT value FROM keys WHERE key=?) IS ?",bindings:[grant.owner,accessKey(grant.scope),grant.generation]};
}
export async function studentGrantCurrent(grant:StudentGrant){
 const current=await studentWorkspace(grant.actor);
 return current.mode==='student' && current.grant.scope===grant.scope && current.grant.generation===grant.generation;
}
export async function studentAccessList(owner:string){
 return Promise.all(participants().filter(id=>id!==owner).map(async actor=>{
  const value=await keyGet(accessKey(await studentWorkspaceScope(owner,actor)));
  return {actor,active:activeGrant(value),generation:value,studyGoals:studentStudyEnabled(actor),telegram:studentTelegramEnabled(actor),publicWatches:studentWatchEnabled(actor),healthImport:studentHealthEnabled(actor),spendingLedger:studentLedgerEnabled(actor),calendarCapture:studentCaptureEnabled(actor),grocery:studentGroceryEnabled(actor),tubeTimetable:studentTubeEnabled(actor),railJourney:studentRailJourneyEnabled(actor),contacts:studentContactsEnabled(actor),appointments:studentAppointmentsEnabled(actor),secFilings:studentSecFilingsEnabled(actor)};
 }));
}
export async function updateStudentAccess(owner:string,actor:string,active:boolean,generation:string|null){
 if(!studentEnrolled(actor)||actor===owner)return false;
 const key=accessKey(await studentWorkspaceScope(owner,actor)),value=(active?'active:':'revoked:')+crypto.randomUUID();
 const write=db().prepare("INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key='owner')=? AND (SELECT value FROM keys WHERE key=?) IS ? ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
  .bind(key,value,Date.now(),owner,key,generation);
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
