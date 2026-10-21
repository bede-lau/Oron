import type {AssistantReply} from './format';

export type CompletionCheck={id:string;status:'satisfied'|'missing'|'not_required';detail:string};
export type CompletionReceipt={status:'evidence_ready'|'needs_input'|'incomplete'|'action_unavailable'|'approval_required';checks:CompletionCheck[];limitations:string[]};
export type CompletionEvidence={mailboxRequested:boolean;mailboxStatus:'searched'|'unavailable'|'skipped';mailboxMatches:number;linksRequested:boolean;pagesRead:number;linkFailures:number;externalActionRequested:boolean;linkedUrls?:string[];mailboxUrls?:string[];requiredTargetUrls?:string[];targetValues?:string[]};
/** A configuration page that was read to completion and whose extracted values
 * belong to that exact URL.  Callers must not construct this from discovery
 * citations or model output. */
export type VerifiedConfigurationCitation={url:string;identifiers:readonly string[];title?:string};

function hasExactIdentifier(text:string,identifier:string){
 if(!identifier)return false;
 const escaped=identifier.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 // IDs may contain '/', '.', and '-'. Treat those as part of the token so a
 // prefix such as "vendor/reason-v1-preview" cannot borrow a v1 receipt.
 // A period can close a sentence, but cannot introduce an extension such as
 // `.preview`. Other ID characters must never immediately follow.
 return new RegExp(`(^|[^A-Za-z0-9_./-])${escaped}(?=$|[^A-Za-z0-9_./-]|\\.(?=$|[\\s,;:!?)}\\]]))`).test(text);
}

/**
 * Bind a source the model omitted only when its exact, already-verified model
 * identifier is literally present in the answer. This is citation repair, not
 * answer generation: no identifier, URL, or semantic claim is invented.
 */
export function bindVerifiedConfigurationCitation(reply:AssistantReply,configs:readonly VerifiedConfigurationCitation[],maxSources=5):AssistantReply{
 if(!Number.isInteger(maxSources)||maxSources<1)return reply;
 const body=[reply.summary,...reply.sections.flatMap(section=>section.items)].join('\n');
 const config=configs.find(candidate=>candidate.url&&candidate.identifiers.some(identifier=>hasExactIdentifier(body,identifier)));
 if(!config)return reply;
 if(reply.sources.some(source=>source.url===config.url))return reply;
 const source={title:config.title||'Verified configuration',url:config.url};
 const sources=reply.sources.length<maxSources?[...reply.sources,source]:[...reply.sources.slice(0,Math.max(0,maxSources-1)),source];
 return {...reply,sources};
}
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
 const targetCited=evidence.requiredTargetUrls===undefined?undefined:evidence.requiredTargetUrls.some(url=>reply.sources.some(source=>source.url===url))&&(!evidence.targetValues?.length||evidence.targetValues.some(value=>hasExactIdentifier([reply.summary,...reply.sections.flatMap(section=>section.items)].join(' '),value)));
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
 if(/\b(?:in this chat|as an explanation)\b/i.test(message)&&/\bwithout\s+sending\s+(?:(?:an?|the)\s+)?(?:external\s+)?(?:e-?mail)\b/i.test(message))return false;
 return /^(?:(?:please|can you|could you|would you|go ahead and|i want you to)\s+)?(?:send|submit|buy|purchase|register me|pay|delete|archive|forward|unsubscribe|reply to|book|remember|forget|save (?:this |that |it )?(?:to |in )?(?:my )?memory|update my)\b/i.test(message.trim());
}
