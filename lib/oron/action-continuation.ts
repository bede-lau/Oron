import {requestsSupportedAction} from './action-preparation.ts';

export type ActionTurn={id?:string;role:string;content:unknown;completion?:{status?:string}|null;actionIntent?:ActionIntent;actionIds?:string[];sourceRevisions?:{id:string;revision?:number|string;expiresAt?:number|null}[];memoryIds?:string[];wikiIds?:string[];attachmentIds?:string[];unscopedContext?:boolean;createdAt?:number};
export type ActionIntent={request:string;status:'needs_input'|'drafted'|'status'|'checked';actionId?:string;anchorMessageId?:string};
export type ActionContinuation={request:string;kind:'new'|'clarification'|'check'|'status';anchorMessageId?:string;actionId?:string;sourceTurn:ActionTurn};
const text=(turn:ActionTurn)=>typeof turn.content==='string'?turn.content:turn.content&&typeof turn.content==='object'&&'summary' in turn.content?String((turn.content as {summary:unknown}).summary):'';

export function isActionStatusQuestion(message:string){return /\b(?:have you|did you|has it|was it|is it|what(?:'s| is) the status|check (?:the )?status)\b[\s\S]{0,100}\b(?:added|created|scheduled|booked|sent|drafted|done|saved|prepared|executed|happened|calendar|event|it)\b/i.test(message)||/\b(?:have you added it|did you add it|is it on my calendar|did it get added)\b/i.test(message);}
export function isActionCheckFollowup(message:string){return /\b(?:can|could|would) you\s+(?:(?:now|not)\s+)?(?:check|open|read|look at|inspect)\s+(?:it|this|that|the (?:event|calendar|event link|link|page))\b/i.test(message)||/^check (?:it|this|that|the (?:event|calendar|event link|link|page))\b/i.test(message);}
export function isActionCancellation(message:string){return /^(?:please\s+)?(?:cancel(?:\s+(?:it|that|the event|the draft|the request))?|never mind|nevermind|forget it|stop(?:\s+(?:it|that|the event|the draft))?|don't\s+(?:do|add|create|prepare|check)|do not\s+(?:do|add|create|prepare|check))\b/i.test(message.trim());}
function isClearNewTopic(message:string){
 const value=message.trim();
 return /\b(?:unrelated|different question|new topic|separately)\b/i.test(value)
  ||/^(?:also,?\s+)?(?:summari[sz]e|research|find|explain|compare|write|draft|tell me about|what(?:'s| is) the|who is|how does)\b/i.test(value)
  ||value.includes('?')&&!/\b(?:start|end|time|date|title|link|event|location|calendar|use|it|this|that)\b/i.test(value)
  ||/^what\b/i.test(value)&&/\b(?:weather|inbox|emails?|news|stocks?|sports?|recipe|meaning|definition|translate)\b/i.test(value);
}
function isClarification(message:string){return !isClearNewTopic(message)&&!isActionCancellation(message)&&!requestsSupportedAction(message);}

/**
 * Recover action intent exclusively from human turns in this conversation.
 * Assistant replies can carry the saved continuation marker but can never
 * create the underlying request or grant permission.
 */
export function findActionContinuation(turns:ActionTurn[],message:string):ActionContinuation|null{
 const history=turns.filter(turn=>turn.role==='user'||turn.role==='assistant');
 const current=message.trim();
 if(!current||isActionCancellation(current)||isClearNewTopic(current))return null;
 let anchor=-1;
 for(let i=history.length-1;i>=0;i--){
  const turn=history[i];
  if(turn.role==='user'&&requestsSupportedAction(text(turn))){anchor=i;break;}
 }
 if(anchor<0)return null;
 const sourceTurn=history[anchor];
 let actionId:string|undefined;
 let request=text(sourceTurn);
 const humanClarifications:string[]=[];
 for(let i=anchor+1;i<history.length;i++){
  const turn=history[i];
  if(turn.role==='assistant'){
   if(turn.actionIntent?.actionId)actionId=turn.actionIntent.actionId;
   if(turn.actionIds?.length)actionId=turn.actionIds[0];
   continue;
  }
  const prior=text(turn);
  if(isActionCancellation(prior)||isClearNewTopic(prior))return null;
  if(requestsSupportedAction(prior)){anchor=i;request=prior;actionId=undefined;continue;}
  if(isActionStatusQuestion(prior)||isActionCheckFollowup(prior))continue;
  // Clarifications are valid only directly after an assistant requested input.
  const lastAssistant=[...history.slice(anchor+1,i)].reverse().find(item=>item.role==='assistant');
  if(lastAssistant?.completion?.status==='needs_input'||lastAssistant?.actionIntent?.status==='needs_input'){humanClarifications.push(prior);continue;}
  return null;
 }
 const linkedHumanRequest=[request,...humanClarifications].join('\n');
 const marker=[...history.slice(anchor+1)].reverse().find(turn=>turn.role==='assistant'&&turn.actionIntent?.request)?.actionIntent;
 if(marker?.actionId)actionId=marker.actionId;
 if(isActionStatusQuestion(current))return {request:linkedHumanRequest,kind:'status',...(actionId?{actionId}:{}),sourceTurn};
 if(isActionCheckFollowup(current))return {request:linkedHumanRequest,kind:'check',...(actionId?{actionId}:{}),sourceTurn};
 const lastAssistant=[...history].reverse().find(turn=>turn.role==='assistant');
 if(lastAssistant?.completion?.status==='needs_input'||lastAssistant?.actionIntent?.status==='needs_input'){
  return isClarification(current)?{request:[linkedHumanRequest,current].join('\n'),kind:'clarification',...(actionId?{actionId}:{}),sourceTurn}:null;
 }
 return null;
}

export function actionIntentFor(request:string,status:ActionIntent['status'],actionId?:string,anchorMessageId?:string):ActionIntent{
 return {request:request.slice(0,12000),status,...(actionId?{actionId}:{}),...(anchorMessageId?{anchorMessageId}:{})};
}
