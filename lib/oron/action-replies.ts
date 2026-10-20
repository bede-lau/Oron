import type {AssistantReply} from './format';
import type {ActionCapabilities,ActionRecord} from './action-types';

const names={email:'Email sending',calendar:'Timed and all-day calendar events',task:'Google Tasks',notion:'Notion appends'} as const;
export function liveCapabilityReply(capabilities:ActionCapabilities):AssistantReply{
 const entries=Object.entries(capabilities) as [keyof ActionCapabilities,ActionCapabilities[keyof ActionCapabilities]][];
 const ready=entries.filter(([,cap])=>cap.available).map(([kind])=>names[kind]);
 const blocked=entries.filter(([,cap])=>!cap.available).map(([kind,cap])=>`${names[kind]}: ${cap.reason||'Connection unavailable.'}`);
 return {summary:ready.length?`I can prepare ${ready.join(', ').toLowerCase()} for you to review here.`:'I can’t prepare an action right now because no service is connected.',sections:blocked.length?[{title:'Connection needed',items:blocked}]:[],sources:[],followUp:null};
}

/** A saved provider receipt, rather than model prose, determines completion. */
export function actionStatusReply(action:ActionRecord):AssistantReply{
 const receipt=action.receipt;
 if(action.status==='succeeded'&&receipt?.verified){
  const completed:Record<ActionRecord['payload']['kind'],string>={email:'Ok sent',calendar:'Ok booked',task:'Ok added',notion:'Ok saved'};
  return {summary:completed[action.payload.kind],sections:[],sources:[],followUp:null};
 }
 const summary=action.status==='draft'||action.status==='approved'?'Ready for your review.':action.status==='executing'||action.status==='unknown'?'I can’t confirm the outcome yet. Check the action status for an update.':action.status==='cancelled'?'Cancelled.':'That action didn’t go through. Please review the error before trying again.';
 return {summary,sections:[],sources:[],followUp:null};
}
