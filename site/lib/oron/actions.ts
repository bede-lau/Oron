import {contactsWriteScope} from './contact-create';
import {inspectContactTarget} from './action-providers';
import {db,settings,unseal} from './store';
import {googleToken,googleTasksScope as tasksScope} from './google';
import {actionsStore,actionHash,ActionError,type ActionConnection} from './actions-store';
import {executeProviderAction,reconcileProviderAction,inspectNotionActionTarget,inspectGoogleTaskListTarget,ActionProviderError} from './action-providers';
import type {ActionCapabilities,ActionPayload,AvailabilityCheck} from './action-types';
import {readCalendarBusy} from './calendar-availability';
import {recheckCalendarDuplicate} from './calendar-evidence';
import type {EventIdentity} from './action-types';
import {localDateTime} from './schedule-time';
export {ActionError};
const labelScope='https://www.googleapis.com/auth/gmail.labels';
const sendScope='https://www.googleapis.com/auth/gmail.send',calendarScope='https://www.googleapis.com/auth/calendar.events';
export async function actionCapabilities(owner:string):Promise<ActionCapabilities>{
 const s=await settings(owner),scopes=Array.isArray(s.googleScopes)?s.googleScopes:[];
 const probeNotion=async()=>{
  if(!s.notionToken)return false;
  try{
   const token=await unseal(s.notionToken,owner);
   const response=await fetch('https://api.notion.com/v1/users/me',{headers:{Authorization:`Bearer ${token}`,'Notion-Version':'2026-03-11'},redirect:'manual',signal:AbortSignal.timeout(5000)});
   return response.ok;
  }catch{return false;}
 };
 const notionResult=probeNotion();
 let liveGoogleToken='';if(s.googleAccessToken&&[sendScope,calendarScope,tasksScope,labelScope,contactsWriteScope].some(scope=>scopes.includes(scope))){try{liveGoogleToken=await googleToken(owner);}catch{/* The provider capabilities below are unavailable while the token is unusable. */}}
 const probe=async(scope:string,url:string)=>{
  if(!liveGoogleToken||!scopes.includes(scope))return false;
  try{const response=await fetch(url,{headers:{Authorization:`Bearer ${liveGoogleToken}`},redirect:'manual',signal:AbortSignal.timeout(5000)});return response.ok;}catch{return false;}
 };
 const [email,calendar,task,gmailLabel,contact,notion]=await Promise.all([
  probe(sendScope,'https://gmail.googleapis.com/gmail/v1/users/me/profile'),
  probe(calendarScope,'https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1'),
  probe(tasksScope,'https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=1'),
  probe(labelScope,'https://gmail.googleapis.com/gmail/v1/users/me/labels?fields=labels(id)'),
  probe(contactsWriteScope,'https://people.googleapis.com/v1/people/me?personFields=metadata'),
  notionResult,
 ]);
 const unavailable=(available:boolean,scope:string,verb:string)=>available?{}:{reason:!s.googleAccessToken?'Connect Google in Settings.':!scopes.includes(scope)?`Enable Google ${verb} permission before approving this action.`:'Google access could not be verified. Reconnect Google and try again.'};
 return {contact:{available:contact,...unavailable(contact,contactsWriteScope,'contact creation')},'gmail-label':{available:gmailLabel,...unavailable(gmailLabel,labelScope,'label management')},email:{available:email,...unavailable(email,sendScope,'email sending')},calendar:{available:calendar,...unavailable(calendar,calendarScope,'calendar editing')},task:{available:task,...unavailable(task,tasksScope,'Tasks')},notion:{available:notion,...(!notion?{reason:s.notionToken?'The Notion connection could not be verified. Reconnect Notion and try again.':'Connect Notion in Settings and share the target page with the integration.'}:{})}};
}
async function connection(owner:string,payload:ActionPayload):Promise<ActionConnection>{
 let s=await settings(owner);
 if(payload.kind==='notion'){
  if(!s.notionToken)throw new ActionError(409,'Connect Notion and share the target page first.');
  return {target:await inspectNotionActionTarget(payload.pageId,await unseal(s.notionToken,owner)),fingerprint:await actionHash(s.notionToken),guards:[{path:'$.notionToken',value:s.notionToken}]};
 }
 const required=payload.kind==='contact'?contactsWriteScope:payload.kind==='gmail-label'?labelScope:payload.kind==='email'?sendScope:payload.kind==='calendar'||payload.kind==='calendar-update'||payload.kind==='calendar-cancel'?calendarScope:tasksScope;
 if(!s.googleAccessToken||!Array.isArray(s.googleScopes)||!s.googleScopes.includes(required))throw new ActionError(409,'Enable Google action permissions from Action review before approving.');
 const initialId=s.googleConnectionId;
 const token=await googleToken(owner);s=await settings(owner);
 if(payload.kind==='contact'){
  if(!initialId || s.googleConnectionId!==initialId || !s.googleScopes?.includes(contactsWriteScope))throw new ActionError(409,'Reconnect Google Contacts and inspect this address book again.');
  const target=await inspectContactTarget(token);
  return {target,accountId:target.id,fingerprint:await actionHash({identity:initialId,scopes:s.googleScopes}),guards:[{path:'$.googleConnectionId',value:initialId},{path:'$.googleScopes',value:JSON.stringify(s.googleScopes)}]};
 }
 const profileResponse=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile',{headers:{Authorization:`Bearer ${token}`},redirect:'manual',signal:AbortSignal.timeout(10000)});
 if(!profileResponse.ok)throw new ActionError(409,'The connected Google account could not be verified. Reconnect Google.');
 const profile=await profileResponse.json() as {emailAddress?:unknown};
 if(typeof profile.emailAddress!=='string'||profile.emailAddress.length>254||!profile.emailAddress.includes('@'))throw new ActionError(409,'Google did not return a verified account address.');
 const target={id:profile.emailAddress,title:profile.emailAddress,url:payload.kind==='email'||payload.kind==='gmail-label'?'https://mail.google.com/':'https://calendar.google.com/',type:'account' as const};
 const verifiedTarget=payload.kind==='task'?await (async()=>{const list=await inspectGoogleTaskListTarget(payload.taskListId,await unseal(s.googleAccessToken!,owner));return {...list,title:`${list.title} · ${profile.emailAddress}`};})():target;
 const identity=s.googleConnectionId||s.googleRefreshToken||s.googleAccessToken;
 const identityPath=s.googleConnectionId?'$.googleConnectionId':s.googleRefreshToken?'$.googleRefreshToken':'$.googleAccessToken';
 return {target:verifiedTarget,accountId:profile.emailAddress,fingerprint:await actionHash({identity,scopes:s.googleScopes}),guards:[{path:identityPath,value:identity},{path:'$.googleScopes',value:JSON.stringify(s.googleScopes)}]};
}
async function credentials(owner:string,payload:ActionPayload,approved:ActionConnection){
 const googleAccessToken=payload.kind==='notion'?undefined:await googleToken(owner);
 const s=await settings(owner);
 const fingerprint=payload.kind==='notion'?await actionHash(s.notionToken):await actionHash({identity:s.googleConnectionId||s.googleRefreshToken||s.googleAccessToken,scopes:s.googleScopes});
 if(fingerprint!==approved.fingerprint)throw new ActionError(409,'The provider connection changed after approval.');
 const actualGoogleToken=googleAccessToken?await unseal(s.googleAccessToken,owner):undefined;
 if(actualGoogleToken && payload.kind==='contact'){
  const target=await inspectContactTarget(actualGoogleToken);
  if(!approved.accountId || target.id!==approved.accountId)throw new ActionError(409,'The Google address book differs from the approved account.');
 }else if(actualGoogleToken){const r=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile',{headers:{Authorization:`Bearer ${actualGoogleToken}`},redirect:'manual',signal:AbortSignal.timeout(10000)});if(!r.ok)throw new ActionError(409,'The Google sending account could not be verified.');const profile=await r.json() as {emailAddress?:unknown},expectedAccount=payload.kind==='task'?approved.accountId:approved.target?.id;if(!expectedAccount||profile.emailAddress!==expectedAccount)throw new ActionError(409,'The Google account differs from the approved account.');}
 return {googleAccessToken:actualGoogleToken,beforeContactCreate:payload.kind==='contact'?async()=>{
  const latest=await settings(owner);
  if(!latest.googleAccessToken || !latest.googleConnectionId || !latest.googleScopes?.includes(contactsWriteScope) || await actionHash({identity:latest.googleConnectionId,scopes:latest.googleScopes})!==approved.fingerprint)throw new ActionProviderError(409,'failed','The Google address book or permission changed during the duplicate check. Review again.');
 }:undefined,beforeCalendarCancellation:payload.kind==='calendar-cancel'?async()=>{
  const latest=await settings(owner);
  const identity=latest.googleConnectionId||latest.googleRefreshToken||latest.googleAccessToken;
  if(!latest.googleAccessToken||!latest.googleScopes?.includes(calendarScope)||await actionHash({identity,scopes:latest.googleScopes})!==approved.fingerprint)throw new ActionProviderError(409,'failed','The Google Calendar connection changed before cancellation. Review again.');
 }:undefined,notionToken:payload.kind==='notion'?await unseal(s.notionToken,owner):undefined};
}

/** Write-time guard for availability-backed bookings only: the current exact interval must still be free. */
async function recheckAvailability(owner:string,payload:ActionPayload,check:AvailabilityCheck){
 if(payload.kind!=='calendar')return {status:'free' as const};
 // A guarded timed draft edited into an all-day event has no exact interval to re-check: fail closed.
 if(payload.allDay===true)return {status:'unavailable' as const,detail:'This draft was checked as a timed slot but is now all-day, so its free time cannot be re-verified. Nothing was added; prepare a fresh draft for the all-day event.'};
 const start=Date.parse(payload.start),end=Date.parse(payload.end);
 if(!Number.isFinite(start)||!Number.isFinite(end))return {status:'unavailable' as const,detail:'The event times could not be re-checked, so nothing was added.'};
 const read=await readCalendarBusy(owner,[...new Set([payload.calendarId,...check.calendars])],start,end,payload.timeZone);
 if(read.status!=='complete')return {status:'unavailable' as const,detail:`The calendar could not be re-checked before adding this event (${read.reason}). Nothing was added; try again.`};
 if(check.allowOverlap?.calendarId===payload.calendarId&&check.allowOverlap.timeZone===payload.timeZone&&check.start===start&&check.end===end)return {status:'free' as const};
 const local=localDateTime(start,payload.timeZone),until=localDateTime(end,payload.timeZone);
 return read.busy.some(item=>item.end>start&&item.start<end)?{status:'busy' as const,detail:`${local.weekday} ${local.date} ${local.time}–${until.time} (${payload.timeZone}) is no longer free on your calendar, so this event was not added. Ask for a new time to get a fresh draft.`}:{status:'free' as const};
}
async function recheckDuplicate(owner:string,payload:ActionPayload,identity:EventIdentity){
 if(payload.kind!=='calendar')return {status:'clear' as const};
 return recheckCalendarDuplicate(owner,payload,identity);
}
async function executionGuard(owner:string,action:import('./action-types').ActionRecord) {
 if(action.commitmentTask){
  const {commitmentTaskExecutionGuard}=await import('./commitment-task');
  const guard=await commitmentTaskExecutionGuard(owner,action);
  if(!guard)throw new ActionError(409,'That commitment or its source changed. Review it again.');
  return guard;
 }
 if(action.workflowRunId){
  const { workflowActionExecutionGuard } = await import('./workflow-store');
  return workflowActionExecutionGuard(owner,action.workflowRunId,action.conversationId??'',action.id);
 }
 if(action.whatsAppMeeting){
  const { whatsAppMeetingExecutionGuard } = await import('./whatsapp-meeting-booking');
  return whatsAppMeetingExecutionGuard(owner,action);
 }
 if(!action.inviteCommitment) return;
 const { inviteCommitmentExecutionGuard } = await import('./calendar-commitment');
 const guard=await inviteCommitmentExecutionGuard(owner,action);
 if(!guard)throw new ActionError(409,'The invite or commitment changed. Check it again before booking.');
 return guard;
}
export function ownerActions(){return actionsStore(db(),{connection,recheckAvailability,recheckDuplicate,executionGuard,execute:async(owner,payload,id,c)=>{let tokens;try{tokens=await credentials(owner,payload,c);}catch{throw new ActionProviderError(409,'failed','Connection verification failed before any external write.');}return executeProviderAction(payload,tokens,id);},reconcile:async(owner,payload,id,c,options)=>reconcileProviderAction(payload,await credentials(owner,payload,c),id,options)});}
