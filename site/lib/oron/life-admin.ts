import type { EmailAction } from './action-types';
import { addLocalDays, localDateTime } from './schedule-time';
import { commitmentFromTurn, type CommitmentProposal } from './commitment-conversation';

const categories = {
  refund:{recipientHint:'Use the customer support address on your receipt or order confirmation.',subject:'Refund request', question:'Please confirm whether a refund can be issued, its amount, and the expected timing.'},
  cancellation:{recipientHint:'Use the cancellation contact listed on your subscription or renewal notice.',subject:'Subscription cancellation request', question:'Please confirm the effective cancellation date and any remaining charges.'},
  negotiation:{recipientHint:'Use the billing contact on your latest bill.',subject:'Bill review request', question:'Please send any available adjustment and its terms for my review.'},
  reschedule:{recipientHint:'Use the service contact in your appointment confirmation.',subject:'Service rescheduling request', question:'Please confirm whether the requested change is available, along with any fees.'},
} as const;
export type AdminKind=keyof typeof categories;
type Pending = {kind:AdminKind; instruction:string; reminder:string|null; expiresAt:number};
type AdminResult = {type:'clarify'; prompt:string; pending?:Pending}
  | {type:'draft';kind:AdminKind;payload:EmailAction;commitment?:CommitmentProposal;followUp?:string};

function category(text:string):AdminKind|null {
  if (/\brefund\b/i.test(text)) return 'refund';
  if (/\b(?:cancel(?:lation)?|end)\b/i.test(text) && /\b(?:subscription|membership|renewal)\b/i.test(text)) return 'cancellation';
  if (/\b(?:negotiate|renegotiate|reduce|lower|dispute|review)\b/i.test(text) && /\b(?:bill|rate|fee|charge)\b/i.test(text)) return 'negotiation';
  if (/\b(?:reschedule|move|rearrange|change)\b/i.test(text) && /\b(?:clean(?:er|ing)|service|appointment|repair|visit)\b/i.test(text)) return 'reschedule';
  return null;
}
export function requestStatusKind(text:string):AdminKind|'latest'|null {
  if (!/^(?:(?:what(?:’s|'s| is)|check|show) (?:the )?status (?:of|on)|any (?:update|news) (?:on|about)|did (?:you|they))\b/i.test(text.trim())) return null;
  if (/\b(?:cancellation|subscription|membership)\b/i.test(text)) return 'cancellation';
  if (/\b(?:negotiation|bill)\b/i.test(text)) return 'negotiation';
  if (/\b(?:rescheduling|cleaning|cleaner)\b/i.test(text)) return 'reschedule';
  return category(text) ?? (/\b(?:my|the|that) request\b/i.test(text) ? 'latest' : null);
}

const email=/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}/gi;
const start=/^(?:(?:please|can you|could you|help me)\s+)*(?:draft|write|email|ask|request|cancel|end|negotiate|renegotiate|lower|dispute|reschedule|rearrange|move|change)\b/i;
const reminderTail=/(?:[,;.]\s*|\s+and\s+)(?:please\s+)?(?:remind me(?: to (?:follow up|check back))?|follow up(?: with me)?|check back(?: with me)?)\s+(?:on\s+)?(.+?)[.!]?$/i;

export function lifeAdminRequest(text:string, pending:Pending|undefined, timeZone:string, telegramReady:boolean, now=Date.now()):AdminResult|null {
  const message=text.trim();
  let request:Pending;
  if(pending && pending.expiresAt>now && /^(?:recipient:\s*)?[^\s<>@]+@[^\s<>@]+$/i.test(message)) {
    request={...pending,instruction:pending.instruction+' · Recipient: '+message.replace(/^recipient:\s*/i,'')};
  } else {
    const kind=category(message);
    if(!kind || !start.test(message) || /\b(?:how (?:do|can|to)|do not|don't|don’t)\b/i.test(message)) return null;
    if(message.length>1400 || /[\r\n]/.test(message))return {type:'clarify',prompt:'Describe one request in a single paragraph and include the provider’s email address.'};
    const reminder=reminderTail.exec(message);
    request={kind,instruction:(reminder ? message.slice(0,reminder.index) : message).trim(),reminder:reminder?.[1]??null,expiresAt:now+600_000};
  }
  const matches=request.instruction.match(email) ?? [];
  if(matches.length!==1) return matches.length ? {type:'clarify',prompt:'Use one recipient per request. Restate which provider and request to prepare.'}
    : {type:'clarify',prompt:`${categories[request.kind].recipientHint} Which email address should receive this request?`,pending:request};
  const to=matches[0], label=categories[request.kind];
  // Keep the owner's details separate from the email routing and private reminder.
  const instruction=request.instruction.replace(/\s*· Recipient:.*$/i,'').replace(new RegExp('(?:\\b(?:to|from|with|at|via|email|contact)\\s+)?'+to.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'ig'),'').replace(/\s+([.,;:])/g,'$1').replace(/\s{2,}/g,' ').replace(/^[,;:\s]+|[.,;:\s]+$/g,'');
  const body='Hello,\n\nCould you help with the following request?\n\n'+instruction+'\n\n'+label.question+'\n\nThank you';
  let reminder=request.reminder;
  const relative=reminder?.match(/^in (\d{1,3}) days?(.*)$/i);
  if(relative && Number(relative[1])>0)reminder=addLocalDays(localDateTime(now,timeZone).date,Number(relative[1]))+relative[2];
  const follow=commitmentFromTurn('Capture a commitment: Check the '+label.subject.toLowerCase()+' with '+to+(reminder ? '. Remind me '+reminder : ''),undefined,{timeZone,telegramReady,now});
  const proposal=follow?.kind==='reply' ? follow.draft : undefined;
  let followUp='Reply “confirm commitment” to track an unfinished follow-up for this request.';
  if(proposal?.pendingReminderDate) followUp='What time on '+proposal.pendingReminderDate+' ('+proposal.timeZone+') should I remind you?';
  else if(proposal?.reminder) followUp='Reply “confirm commitment” to save your follow-up for '+proposal.reminder.date+' at '+proposal.reminder.time+' ('+proposal.timeZone+'), '+(telegramReady?'via paired Telegram.':'with Telegram delivery pending setup.');
  else if(!proposal) followUp='To schedule a follow-up, give a date, time and timezone in a new reminder request.';
  return {type:'draft',kind:request.kind,payload:{kind:'email',to,subject:label.subject,body},commitment:proposal,followUp};
}
