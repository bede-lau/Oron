import type {AssistantReply} from './format';
import type {ActionCapabilities,ActionRecord} from './action-types';

const names={email:'Email sending',calendar:'Timed and all-day calendar events',task:'Google Tasks',notion:'Notion appends'} as const;
export function liveCapabilityReply(capabilities:ActionCapabilities):AssistantReply{
 const entries=Object.entries(capabilities) as [keyof ActionCapabilities,ActionCapabilities[keyof ActionCapabilities]][];
 const ready=entries.filter(([,cap])=>cap.available).map(([kind])=>names[kind]);
 const blocked=entries.filter(([,cap])=>!cap.available).map(([kind,cap])=>`${names[kind]}: ${cap.reason||'Connection unavailable.'}`);
 return {summary:ready.length?`Available now: ${ready.join(', ')}. I can prepare an exact action in this chat; you review it and choose Approve & run, then I show the verified provider result.`:'No external action connection is currently available. You can still prepare drafts; connect the required service before confirming.',sections:blocked.length?[{title:'Connection needed',items:blocked}]:[],sources:[],followUp:null};
}

/** A saved provider receipt, rather than model prose, determines completion. */
export function actionStatusReply(action:ActionRecord):AssistantReply{
 const receipt=action.receipt;
 if(action.status==='succeeded'&&receipt?.verified){
  return {summary:'Completed. The provider read-back verified the approved action.',sections:[{title:'Proof',items:[`Provider: ${receipt.provider}.`,`Record ID: ${receipt.externalId}.`,`Verified record saved: ${new Date(action.updatedAt).toISOString()}.`,...(receipt.url?[`Result: ${receipt.url}`]:[])]}],sources:[],followUp:null};
 }
 const summary=action.status==='draft'||action.status==='approved'?'The action is ready for your review. Choose Approve & run on its card to carry it out. No verified external completion exists yet.':action.status==='executing'||action.status==='unknown'?'The outcome is not verified yet. Use Check status on the action card; it will inspect the provider without sending the action again.':action.status==='cancelled'?'The pending draft was cancelled. This did not delete or cancel any existing provider record.':'The provider rejected this attempt. There is no verified success receipt; review the error before preparing a new action.';
 return {summary,sections:[],sources:[],followUp:null};
}
