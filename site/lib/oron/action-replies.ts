import type {AssistantReply} from './format';
import type {ActionCapabilities,ActionRecord} from './action-types';

const names={contact:'Google contacts','gmail-label':'Gmail labels',email:'emails',calendar:'calendar events',task:'tasks',notion:'Notion updates'} as const;
export function liveCapabilityReply(capabilities:ActionCapabilities):AssistantReply{
 const entries=Object.entries(capabilities) as [keyof ActionCapabilities,NonNullable<ActionCapabilities[keyof ActionCapabilities]>][];
 const ready=entries.filter(([,cap])=>cap.available).map(([kind])=>names[kind]);
 const blocked=entries.filter(([,cap])=>!cap.available).map(([kind,cap])=>`${names[kind]}: ${cap.reason||'Connection unavailable.'}`);
 return {summary:ready.length?`I can draft ${ready.join(', ')} for you to check first.`:'I can’t draft that just yet; no service is connected.',sections:blocked.length?[{title:'Connection needed',items:blocked}]:[],sources:[],followUp:null};
}

/** A saved provider receipt, rather than model prose, determines completion. */
export function actionStatusReply(action:ActionRecord):AssistantReply{
 const receipt=action.receipt;
 if(action.status==='succeeded'&&receipt?.verified){
  const completed:Record<ActionRecord['payload']['kind'],string>={contact:'Contact created','gmail-label':'Label created',email:'Sent',calendar:'Booked','calendar-update':'Updated','calendar-cancel':'Cancelled',task:'Added',notion:'Saved'};
  // A calendar copy reviewed from an uploaded file is the owner's own entry, not a provider's confirmation.
  const sourcedCopy=action.payload.kind==='calendar'&&!action.inviteCommitment&&!action.whatsAppMeeting&&!!action.evidenceRefs?.length&&action.evidenceRefs.every(ref=>ref.kind==='attachment');
  return {summary:sourcedCopy?'Added to your calendar':completed[action.payload.kind],sections:[],sources:[],followUp:null};
 }
 if(action.status==='succeeded')return {summary:'I can’t confirm it yet. Check the action in Oron.',sections:[],sources:[],followUp:null};
 if(action.payload.kind==='calendar-cancel'&&action.status==='failed')return {summary:'I couldn’t cancel it. Check the current event before trying again',sections:[],sources:[],followUp:null};
 if(action.payload.kind==='calendar-cancel'&&action.status==='cancelled')return {summary:'Draft discarded',sections:[],sources:[],followUp:null};
 const summary=action.status==='draft'||action.status==='approved'?'Draft’s ready. Have a look when you’re free.':action.status==='executing'||action.status==='unknown'?'I can’t confirm it yet. Check the action status before trying again.':action.status==='cancelled'?'All good, it’s cancelled.':'That didn’t go through. Have a look at the error before trying again.';
 return {summary,sections:[],sources:[],followUp:null};
}
