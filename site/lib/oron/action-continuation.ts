import {requestsSupportedAction} from './action-preparation.ts';
import type {PendingCalendarAction,PendingCalendarUpdateLocation} from './action-types.ts';
import type {PendingLocationLookup} from './calendar-venue.ts';

export type ActionTurn={id?:string;role:string;content:unknown;completion?:{status?:string}|null;actionIntent?:ActionIntent;actionIds?:string[];sourceRevisions?:{id:string;revision?:number|string;expiresAt?:number|null}[];memoryIds?:string[];wikiIds?:string[];attachmentIds?:string[];unscopedContext?:boolean;createdAt?:number;calendarTask?:unknown;pausedEvent?:unknown};
const calendarTaskOf=(turn:{calendarTask?:unknown})=>turn.calendarTask&&typeof turn.calendarTask==='object'?turn.calendarTask as {v?:unknown;pausedIntent?:unknown}:null;
/** An assistant read-only answer that deliberately paused an older field prompt
 * (a calendar-task read, or `pausedEvent` while a Calendar event awaits details). */
export function isPausedReadDetour(turn:{role?:unknown;calendarTask?:unknown;pausedEvent?:unknown}){
 const task=calendarTaskOf(turn),paused=turn.pausedEvent&&typeof turn.pausedEvent==='object'?turn.pausedEvent as {v?:unknown}:null;
 return turn.role==='assistant'&&(task?.v===1&&task.pausedIntent===true||paused?.v===1);
}
/** A question is never a missing-field value (e.g. "Is there a dinner Friday?" is not an event title). */
function isQuestionTurn(message:string){const value=message.trim().replace(/^(?:ok(?:ay)?|so|um+|and)\b[,\s]*/i,'').replace(/^do\s?is\b/i,'is');return /^(?:is|are|was|were|do|does|did|have|has|what|when|where|why|how|which|who)\b/i.test(value)&&!isActionDetailAnswer(value);}
/** `pendingEvent` is the typed Calendar dialogue state (see calendar-event-state.ts). */
export type ActionIntent={request:string;status:'needs_input'|'drafted'|'status'|'checked';actionId?:string;anchorMessageId?:string;pendingCalendarAction?:PendingCalendarAction;pendingCalendarUpdateLocation?:PendingCalendarUpdateLocation;pendingEvent?:Record<string,unknown>;pendingLocationLookup?:PendingLocationLookup};
export type ActionContinuation={request:string;kind:'new'|'clarification'|'check'|'status'|'research'|'calendar_update_location_confirmation';anchorMessageId?:string;actionId?:string;pendingCalendarAction?:PendingCalendarAction;pendingCalendarUpdateLocation?:PendingCalendarUpdateLocation;locationArea?:string;locationBranchName?:string;sourceTurn:ActionTurn};
const text=(turn:ActionTurn)=>typeof turn.content==='string'?turn.content:turn.content&&typeof turn.content==='object'&&'summary' in turn.content?String((turn.content as {summary:unknown}).summary):'';

export function isActionStatusQuestion(message:string){return /\b(?:have you|did you|has it|was it|is it (?:done|added|booked|scheduled|created|saved|sent|there|in|on|ready|confirmed|through)|did (?:it|that) go through|what(?:'s| is) the status|check (?:the )?status|did (?:it|that) (?:get )?(?:added|created|scheduled|sent|saved)|is it on my calendar|did it happen|was it done)\b/i.test(message)||/\b(?:added|created|scheduled|booked|sent|drafted|done|saved|prepared|executed)\b[\s\S]{0,80}\b(?:it|that|event|email|task|reminder|calendar)\b/i.test(message);}
export function isActionCheckFollowup(message:string){return /\b(?:can|could|would) you\s+(?:(?:now|not)\s+)?(?:check|open|read|look at|inspect|show me)\s+(?:it|this|that|the (?:event|calendar|event link|link|page|task|reminder))\b/i.test(message)||/^check (?:it|this|that|the (?:event|calendar|event link|link|page|task|reminder))\b/i.test(message);}
export function isPendingActionResearchFollowup(message:string,allowAnaphoricTarget=false){
 const lookup=/\b(?:find|look up|search|google|check|verify|confirm|see)\b/i.test(message);
 const target=/\b(?:restaurant|venue|location|address|place|branch)\b/i.test(message);
 const anaphoricWebTarget=allowAnaphoricTarget&&/\b(?:it|that|there|this)\b/i.test(message)&&/\b(?:web|online|internet|google)\b/i.test(message);
 // This predicate is used only after an existing human action request has
 // anchored the continuation. A bare “Find the Yakiniku location…” is a
 // natural follow-up there, even though it need not repeat “dinner” or
 // “calendar”. After a location lookup has already been requested, “go on the
 // web and find it” is also an unambiguous read-only continuation: the pronoun
 // refers to that location, not to a new calendar field.
 return lookup&&(target||anaphoricWebTarget);
}
/** A fully specified new schedule must not be swallowed by an older needs-input prompt. */
export function isFreshCalendarScheduleRequest(message:string){
 const value=message.trim();
 const command=/(?:^|[.!?;,]\s*|\b(?:and|then)\s+|\b(?:can|could|would)\s+you\s+|\bi want you to\s+)(?:(?:please|just)\s+)*(?:schedule|book|create|add|make|prepare|draft)\b/i.test(value);
 const target=/\b(?:(?:google|my|primary)\s+)?calendar\s+(?:draft|event|meeting|appointment)\b|\b(?:event|meeting|dinner|lunch|coffee|appointment)\b|\b(?:separate|new)\s+(?:test\s+)?(?:calendar\s+)?(?:draft|event|meeting|appointment)\b/i.test(value);
 const time=/\b(?:(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*[ap]m|(?:[01]?\d|2[0-3]):[0-5]\d|noon|midnight)\b/i.test(value);
 const date=/\b(?:today|tomorrow|tmr|tonight|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this\s+(?:week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day)?)\b|\b\d{4}-\d{2}-\d{2}\b/i.test(value);
 const separateDraft=/\b(?:make|create|prepare|draft)\b[\s\S]{0,80}\bseparate\s+(?:(?:private|test)\s+){0,2}(?:(?:google\s+)?calendar\s+)?(?:draft|event)\b/i.test(value);
 return command&&target&&(time||date)&&(requestsSupportedAction(value)||separateDraft);
}
export function isActionCancellation(message:string){return /^(?:please\s+)?(?:cancel(?:\s+(?:it|that|the event|the draft|the request))?|never mind|nevermind|forget it|stop(?:\s+(?:it|that|the event|the draft))?|don't\s+(?:do|add|create|prepare|check)|do not\s+(?:do|add|create|prepare|check))\b/i.test(message.trim());}
function isClearNewTopic(message:string){
 const value=message.trim();
 // Capability questions can refer back to a just-discussed action. Let the
 // classifier answer them with that bounded human-turn context.
 if(/\b(?:why|like actions?|changed settings?|settings? (?:are )?(?:changed|updated)|can you act now|act now|what can you do|what actions? can you|what are you able to do)\b/i.test(value))return false;
 return /\b(?:unrelated|different question|new topic|separately)\b/i.test(value)
  ||/^(?:also,?\s+)?(?:summari[sz]e|research|find|explain|compare|write|draft|tell me about|what(?:'s| is) the|who is|how does)\b/i.test(value)
  // A standalone new search is a new task, not a missing field in a prior workflow.
  ||/^(?:also,?\s+)?(?:(?:please|can you|could you)\s+)?(?:search (?:the web|online|the internet|(?:(?:my|the)\s+)?(?:gmail|inbox|e-?mails?|(?:google\s+)?drive|(?:saved\s+)?notes))|look (?:it )?up online|do a web search)\b/i.test(value)
  ||value.includes('?')&&!/\b(?:start|end|time|date|title|link|event|location|calendar|task|reminder|set|remind|use|it|this|that)\b/i.test(value)
  ||/^what\b/i.test(value)&&/\b(?:weather|inbox|emails?|news|stocks?|sports?|recipe|meaning|definition|translate)\b/i.test(value);
}
function isShortLocationAreaAnswer(message:string){const value=message.trim();return value.length>0&&value.length<=60&&value.split(/\s+/).length<=6&&/^[\p{L}\p{M}][\p{L}\p{M}\d\s,.'’\-]*$/u.test(value)&&!/[?;]/.test(value)&&!isClearNewTopic(value)&&!/^(?:yes|no|ok|okay|thanks|thank you|got it|no thanks)$/i.test(value);}
function confirmsLocationCandidate(message:string){const value=message.trim().toLocaleLowerCase().replace(/[’‘]/g,"'").replace(/[.!\s]+$/g,'');return /^(?:yes|yeah|yep|yup|ok|okay|that's the one|that is the one|yes,? (?:that's|that is) the one|yeah,? (?:that's|that is) the one|yep,? (?:that's|that is) the one|that's right|that is right|correct|right)$/.test(value);}
export function isActionDetailAnswer(message:string){
 const value=message.trim();
 if(/\b(?:unrelated|different question|new topic|new (?:task|event|email)|another (?:task|event|email)|instead create|also create)\b/i.test(value))return false;
 return /\b(?:title|name|date|time|due(?: date)?|location|description|notes|subject|body|recipient|task list)\b/i.test(value)
  ||/^(?:use|set|call it|name it|make it|it should be|the (?:title|name|date|time|due date|location|subject|recipient) is)\b/i.test(value)
  ||/^(?:today|tomorrow|next (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this (?:week|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i.test(value);
}
function isClarification(message:string,anchoredToInputRequest=false){return !isClearNewTopic(message)&&!isActionCancellation(message)&&!isQuestionTurn(message)&&(!requestsSupportedAction(message)||anchoredToInputRequest&&isActionDetailAnswer(message));}
function assistantNeedsInput(turns:ActionTurn[],from:number,to:number){
 const last=[...turns.slice(from,to)].reverse().find(turn=>turn.role==='assistant');
 if(last?.completion?.status==='needs_input'||last?.actionIntent?.status==='needs_input')return true;
 // Older replies could show the generic planner prompt without saving a needs-
 // input marker. Treat only these exact known prompts as clarification states,
 // and only after findActionContinuation has anchored a real human action.
 const normalized=text(last||{role:'assistant',content:''}).trim().toLowerCase().replace(/[’‘]/g,"'").replace(/[.!?]+$/,'');
 return normalized==='what should i draft, and where should it go'
  ||normalized==="i couldn't pin that down. what should it say, and where should it go";
}

/**
 * Recover action intent exclusively from human turns in this conversation.
 * Assistant replies can carry the saved continuation marker but can never
 * create the underlying request or grant permission.
 */
export function findActionContinuation(turns:ActionTurn[],message:string):ActionContinuation|null{
 const roles=turns.filter(turn=>turn.role==='user'||turn.role==='assistant');
 // A paused read detour (its human question and the read answer) is removed, so
 // the paused prompt resumes without absorbing the independent read.
 const history=roles.filter((turn,index)=>!isPausedReadDetour(turn)&&!(turn.role==='user'&&roles[index+1]&&isPausedReadDetour(roles[index+1])));
 const current=message.trim();
 if(!current||isActionCancellation(current)||isFreshCalendarScheduleRequest(current))return null;
 let anchor=-1;
 for(let i=history.length-1;i>=0;i--){
  const turn=history[i];
  const human=text(turn);
  // Saved server metadata binds a semantic intent to its exact human turn.
  // Assistant prose alone can never supply an action request or approval.
  const marked=turn.role==='user'&&history.slice(i+1).some(next=>next.role==='assistant'&&next.actionIntent&&(next.actionIntent.request===human||next.actionIntent.request.startsWith(human+'\n')));
  if(turn.role==='user'&&(requestsSupportedAction(human)||marked)){anchor=i;break;}
 }
 if(anchor<0)return null;
 const anchoredTurns=history.slice(anchor+1);
 const lastAnchoredAssistant=[...anchoredTurns].reverse().find(turn=>turn.role==='assistant');
 const pendingAreaPrompt=lastAnchoredAssistant?.actionIntent?.pendingCalendarAction?.pendingLocationArea===true&&lastAnchoredAssistant.completion?.status==='needs_input';
 const pendingBranchPrompt=lastAnchoredAssistant?.actionIntent?.pendingCalendarAction?.pendingLocationBranch===true&&lastAnchoredAssistant.completion?.status==='needs_input';
 const hasCalendarContinuation=anchoredTurns.some(turn=>turn.role==='assistant'&&!!turn.actionIntent?.pendingCalendarAction)
  ||anchoredTurns.some(turn=>turn.role==='assistant'&&turn.completion?.status==='approval_required'&&turn.actionIntent?.status==='drafted'&&!!turn.actionIntent.actionId);
 const hasPriorLocationLookup=anchoredTurns.some(turn=>turn.role==='user'&&isPendingActionResearchFollowup(text(turn)));
 const isAreaAnswer=pendingAreaPrompt&&isShortLocationAreaAnswer(current);
 const isBranchAnswer=pendingBranchPrompt&&isShortLocationAreaAnswer(current);
 const isResearchFollowup=(value:string)=>isPendingActionResearchFollowup(value)||(hasCalendarContinuation&&hasPriorLocationLookup&&isPendingActionResearchFollowup(value,true))||((isAreaAnswer||isBranchAnswer)&&value===current);
 if(isClearNewTopic(current)&&!isResearchFollowup(current))return null;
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
  if(isActionCancellation(prior)||(isClearNewTopic(prior)&&!isResearchFollowup(prior)))return null;
  // A human turn answered by a typed calendar task started a different task.
  const reply=history[i+1];
  if(reply?.role==='assistant'&&calendarTaskOf(reply)?.v===1)return null;
  // If the assistant explicitly requested a missing field, keep field-shaped
  // answers attached to the original request even when they contain words like
  // “set”, “task” or “calendar”. This preserves the original title/details.
  const waitingForInput=assistantNeedsInput(history,anchor+1,i);
  if(waitingForInput&&isClarification(prior,true)){humanClarifications.push(prior);continue;}
  // A web lookup requested while a calendar draft awaits approval is a read-only
  // detour in the same task. Keep it attached so the original draft survives.
  const priorAssistant=[...history.slice(anchor+1,i)].reverse().find(item=>item.role==='assistant');
  if((isResearchFollowup(prior)||isActionDetailAnswer(prior))&&actionId&&priorAssistant?.completion?.status==='approval_required'&&priorAssistant.actionIntent?.status==='drafted'){
   humanClarifications.push(prior);continue;
  }
  if(requestsSupportedAction(prior)){anchor=i;request=prior;actionId=undefined;continue;}
  if(isActionStatusQuestion(prior)||isActionCheckFollowup(prior))continue;
  // Clarifications are valid only directly after an assistant requested input.
  const lastAssistant=[...history.slice(anchor+1,i)].reverse().find(item=>item.role==='assistant');
  if(lastAssistant?.completion?.status==='needs_input'||lastAssistant?.actionIntent?.status==='needs_input'){humanClarifications.push(prior);continue;}
  return null;
 }
 const linkedHumanRequest=[request,...humanClarifications].join('\n');
 const marker=[...history.slice(anchor+1)].reverse().find(turn=>turn.role==='assistant'&&turn.actionIntent?.request)?.actionIntent;
 const pendingCalendarAction=[...history.slice(anchor+1)].reverse().find(turn=>turn.role==='assistant'&&turn.actionIntent?.status==='needs_input'&&turn.actionIntent.pendingCalendarAction)?.actionIntent?.pendingCalendarAction;
 const pendingCalendarUpdateLocation=[...history.slice(anchor+1)].reverse().find(turn=>turn.role==='assistant'&&turn.actionIntent?.status==='needs_input'&&turn.actionIntent.pendingCalendarUpdateLocation)?.actionIntent?.pendingCalendarUpdateLocation;
 if(marker?.actionId)actionId=marker.actionId;
 const lastAssistant=[...history].reverse().find(turn=>turn.role==='assistant');
 if(pendingCalendarUpdateLocation&&lastAssistant?.completion?.status==='needs_input'&&confirmsLocationCandidate(current))return {request:linkedHumanRequest,kind:'calendar_update_location_confirmation',actionId:pendingCalendarUpdateLocation.actionId,pendingCalendarUpdateLocation,sourceTurn};
 if(isResearchFollowup(current)&&pendingCalendarAction&&lastAssistant?.completion?.status==='needs_input'){
  // A location lookup is a read-only detour while a new event is waiting only
  // for its end time. Keep the typed partial event; the later time answer must
  // complete this same event rather than restart planning.
  return {request:linkedHumanRequest,kind:'research',...(pendingCalendarAction?{pendingCalendarAction}:{}),...(isAreaAnswer?{locationArea:current}:{}),...(isBranchAnswer?{locationBranchName:current,locationArea:pendingCalendarAction?.locationSearchArea}:{}),sourceTurn};
 }
 if(isResearchFollowup(current)&&actionId&&(
  lastAssistant?.completion?.status==='approval_required'&&lastAssistant.actionIntent?.status==='drafted'
  ||lastAssistant?.completion?.status==='needs_input'&&hasCalendarContinuation
 )){
  return {request:linkedHumanRequest,kind:'research',...(actionId?{actionId}:{}),sourceTurn};
 }
 if(isActionStatusQuestion(current))return {request:linkedHumanRequest,kind:'status',...(actionId?{actionId}:{}),sourceTurn};
 if(isActionCheckFollowup(current))return {request:linkedHumanRequest,kind:'check',...(actionId?{actionId}:{}),sourceTurn};
 if(assistantNeedsInput(history,anchor+1,history.length)){
  return isClarification(current,true)?{request:[linkedHumanRequest,current].join('\n'),kind:'clarification',...(actionId?{actionId}:{}),...(pendingCalendarAction?{pendingCalendarAction}:{}),sourceTurn}:null;
 }
 return null;
}

export function actionIntentFor(request:string,status:ActionIntent['status'],actionId?:string,anchorMessageId?:string,pendingCalendarAction?:PendingCalendarAction,pendingCalendarUpdateLocation?:PendingCalendarUpdateLocation,pendingEvent?:Record<string,unknown>):ActionIntent{
 return {request:request.slice(0,12000),status,...(actionId?{actionId}:{}),...(anchorMessageId?{anchorMessageId}:{}),...(status==='needs_input'&&pendingCalendarAction?{pendingCalendarAction}:{}),...(status==='needs_input'&&pendingCalendarUpdateLocation?{pendingCalendarUpdateLocation}:{}),...(status==='needs_input'&&pendingEvent?{pendingEvent}:{})};
}
