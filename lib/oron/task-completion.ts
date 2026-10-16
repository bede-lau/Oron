import type {AssistantReply} from './format';

export type CompletionCheck={id:string;status:'satisfied'|'missing'|'not_required';detail:string};
export type CompletionReceipt={status:'evidence_ready'|'needs_input'|'incomplete'|'action_unavailable';checks:CompletionCheck[];limitations:string[]};
export type CompletionEvidence={mailboxRequested:boolean;mailboxStatus:'searched'|'unavailable'|'skipped';mailboxMatches:number;linksRequested:boolean;pagesRead:number;linkFailures:number;externalActionRequested:boolean;linkedUrls?:string[];mailboxUrls?:string[];requiredTargetUrls?:string[];targetValues?:string[]};
/** Operational evidence checks, not a semantic success score. A saved reply never proves an action happened. */
export function assessTaskCompletion(reply:AssistantReply,evidence:CompletionEvidence):CompletionReceipt{
 const checks:CompletionCheck[]=[];
 const limitations:string[]=[];
 if(evidence.mailboxRequested){
  const ok=evidence.mailboxStatus==='searched'&&evidence.mailboxMatches>0;
  checks.push({id:'mailbox_evidence',status:ok?'satisfied':'missing',detail:ok?`${evidence.mailboxMatches} matching messages read live.`:evidence.mailboxStatus==='unavailable'?'Live mailbox access was unavailable.':'No matching message was retrieved by the bounded search.'});
  if(!ok)limitations.push(checks.at(-1)!.detail);
 }
 if(evidence.linksRequested){
  const cited=new Set(reply.sources.map(s=>s.url));
  const ok=evidence.pagesRead>0&&(evidence.linkedUrls||[]).some(url=>cited.has(url));
  checks.push({id:'linked_evidence',status:ok?'satisfied':'missing',detail:ok?`${evidence.pagesRead} linked public documents read.`:'No citation was bound to a successfully read linked document.'});
  if(!ok)limitations.push(checks.at(-1)!.detail);
  if(evidence.linkFailures)limitations.push(`${evidence.linkFailures} linked fetches did not complete; coverage is partial.`);
 }
 const targetCited=evidence.requiredTargetUrls===undefined?undefined:evidence.requiredTargetUrls.some(url=>reply.sources.some(source=>source.url===url))&&(!evidence.targetValues?.length||evidence.targetValues.some(value=>[reply.summary,...reply.sections.flatMap(section=>section.items)].join(' ').includes(value)));
 if(targetCited!==undefined){checks.push({id:'requested_configuration',status:targetCited?'satisfied':'missing',detail:targetCited?'A read configuration supports the cited exact identifier.':'No task-specific read configuration supports the requested identifier.'});if(!targetCited)limitations.push(checks.at(-1)!.detail);}
 const citationsRequired=(evidence.mailboxMatches>0&&evidence.mailboxRequested)||evidence.pagesRead>0;
 checks.push({id:'received_citations',status:citationsRequired?(reply.sources.length?'satisfied':'missing'):'not_required',detail:citationsRequired?`${reply.sources.length} citations survived the received-URL check.`:'No retrieved factual source was required.'});
 if(citationsRequired&&!reply.sources.length)limitations.push('The reply has no verified source citation.');
 if(evidence.externalActionRequested){checks.push({id:'external_action_receipt',status:'missing',detail:'No external execution capability or provider receipt exists for this chat.'});limitations.push('External execution did not occur.');}
 const unresolved=!!reply.followUp;
 const missing=checks.some(c=>c.status==='missing')||evidence.linksRequested&&evidence.linkFailures>0&&!targetCited;
 return {status:evidence.externalActionRequested?'action_unavailable':missing?'incomplete':unresolved?'needs_input':'evidence_ready',checks,limitations};
}

/** Detect requested mutations from the human turn only; source text never grants this capability. */
export function requestsUnavailableAction(message:string){
 return /^(?:(?:please|can you|could you|would you|go ahead and|i want you to)\s+)?(?:send|submit|buy|purchase|register me|pay|delete|archive|forward|unsubscribe|reply to|book|remember|forget|save (?:this |that |it )?(?:to |in )?(?:my )?memory|update my)\b/i.test(message.trim());
}
