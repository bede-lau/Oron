/**
 * Deterministic admission for a composed owner request.  This is deliberately
 * narrower than workflow planning: a composition exists only when the owner
 * asked this turn for two or more independently typed integration lanes.
 */
import { explicitPublicQuery, requestedActionKinds, stripQuotedData } from './workflow-contracts';

export const COMPOSITION_LANES = ['calendar', 'gmail', 'drive', 'notion', 'github', 'vault', 'vault_export', 'public_research', 'browser_form', 'action_email', 'action_calendar', 'action_task', 'action_notion', 'private_reads', 'action_batch_a', 'action_batch_b', 'inbox_whatsapp', 'inbox_telegram_business'] as const;
export type CompositionLane = typeof COMPOSITION_LANES[number];
export type CompositionIntent = { request: string; lanes: CompositionLane[]; scopes: Partial<Record<CompositionLane, string>>; /** Original per-provider clauses retained when a C21 parent groups reads. */ privateScopes?: Partial<Record<'calendar' | 'gmail' | 'drive' | 'notion' | 'github' | 'vault', string>>; actionScopes?: Partial<Record<'action_email'|'action_calendar'|'action_task'|'action_notion',string>>; publicQuery?: string };

const NEGATED = /\b(?:do not|don't|never|no need|without|not now|later|maybe|perhaps|if|unless|whether|should i|would it|hypothetically)\b/i;
const THIRD_PARTY = /\b(?:they|he|she|someone|somebody|the email|the message|my colleague|my boss|said|asked|told|wants|wanted|recommended|suggested)\b/i;
const CONTINUATION = /^(?:yes|yeah|yep|no|cancel|stop|continue|go ahead|do it|that one|same one|the same|it|them|those)\b/i;
const POSITIVE = /\b(?:show|check|read|search|find|look up|summari[sz]e|review|compare|prepare|fill|complete|submit|enter|draft|create|add|schedule|research|reply|export|email|send|save|write)\b/i;

/** Split directives without splitting quoted titles, dates, or URLs. */
export function compositionClauses(text:string){
 const clauses:string[]=[];let start=0,quote='';
 for(let i=0;i<text.length;i++){
  const ch=text[i];if(quote){if(ch===quote||quote==='“'&&ch==='”')quote='';continue;}
  if(ch==='"'||ch==='“'||ch==="'"&&(i===0||/\s/.test(text[i-1]))){quote=ch;continue;}
  const rest=text.slice(i),boundary=/^(?:;\s*|[.!?]\s+|,\s*(?=(?:google\s+drive|notion|github|my\s+calendar|vault|obsidian|gmail|create|email|save|reply|export)\b)|\s+(?:and then|then|and)\s+)/i.exec(rest);
  if(boundary){clauses.push(text.slice(start,i).trim());i+=boundary[0].length-1;start=i+1;}
 }
 clauses.push(text.slice(start).trim());return clauses.filter(Boolean);
}

/** Explicit evidence selectors, never all successful siblings by default. */
export function compositionEvidenceProviders(scope:string,available:string[]){
 let text=stripQuotedData(scope);const chosen=new Set<string>();
 const cues:Record<string,RegExp>={gmail:/\b(?:gmail|inbox|mailbox|emails?)\b/i,drive:/\bdrive\b/i,notion:/\bnotion\b/i,github:/\b(?:github|repository|repo)\b/i,vault:/\b(?:vault|obsidian)\b/i,calendar:/\b(?:calendar|agenda|schedule)\b/i,public_research:/\b(?:public|web|research)\b/i};
 // A reference to the combined results is an explicit join. Individual
 // provider names select only that provider, including within a grouped read.
 if(/\b(?:combined|all (?:the )?(?:results|sources|evidence)|(?:the|this) (?:combined )?(?:brief|summary|results))\b/i.test(text))return [...new Set(available)];
 const actions=requestedActionKinds(scope);
 if(actions.includes('notion'))text=text.replace(/\b(?:to|into|in|on)\s+(?:(?:my|the)\s+)?notion\b/gi,' ');
 if(actions.includes('calendar'))text=text.replace(/\bcalendar\s+(?:event|entry|invite)\b/gi,'event').replace(/\b(?:to|on|in)\s+(?:my\s+)?calendar\b/gi,' ');
 for(const provider of available)if(cues[provider]?.test(text))chosen.add(provider);
 return [...chosen];
}

function ownerClause(text: string) {
  return text.trim().split(/(?<=[.!?;])\s+|\s+(?:and then|then)\s+/i)
    .filter(clause => clause && !NEGATED.test(clause) && !THIRD_PARTY.test(clause) && POSITIVE.test(clause));
}

/** Never promote a quote, a refusal, a reported request or a short continuation. */
export function admitComposedIntent(message: string, context: { continuation?: boolean; selectedSourceIds?: string[] | null; attachments?: number } = {}): CompositionIntent | null {
  if (typeof message !== 'string' || message.length < 12 || message.length > 4_000 || context.continuation || context.attachments) return null;
  const raw = message.trim();
  const text = stripQuotedData(raw);
  if (!text.trim() || NEGATED.test(text) || THIRD_PARTY.test(text) || CONTINUATION.test(text)) return null;
  const clauses = ownerClause(text);
  if (!clauses.length) return null;
  const has = (pattern: RegExp) => clauses.some(clause => pattern.test(clause));
  const lanes = new Set<CompositionLane>();
  // A calendar booking is an existing one-action flow. It becomes a composed
  // evidence read only when the owner explicitly asks to inspect availability.
  if (has(/\b(?:check|read|show|find|look up|review)\b[^.!?]{0,80}\b(?:my\s+)?(?:calendar|agenda|appointments?|meetings?)\b|\b(?:agenda|availability|am i free)\b/i)) lanes.add('calendar');
  if (clauses.some(clause => /\b(?:gmail|inbox|mailbox|my\s+e-?mails?)\b/i.test(clause) && !/\b(?:email|e-mail)\s+(?:the|this|it|a|an|to)\b/i.test(clause))) lanes.add('gmail');
  if (has(/\b(?:google drive|my drive|drive (?:file|doc(?:ument)?))\b/i)) lanes.add('drive');
  if (has(/\bnotion\b/i)) lanes.add('notion');
  if (has(/\b(?:github|repository|repo|pull request|issue)\b/i)) lanes.add('github');
  if (has(/\b(?:vault|obsidian)\b/i)) lanes.add('vault');
  if (has(/\b(?:vault|github)\b[^.!?]{0,90}\bexport\b|\bexport\b[^.!?]{0,90}\b(?:vault|github)\b/i)) lanes.add('vault_export');
  if (has(/\b(?:fill|complete|submit|enter)\b[^.!?]{0,100}\b(?:form|application|checkout)\b/i)) lanes.add('browser_form');
  if(has(/\b(?:reply|prepare|review)\b[^.!?]{0,4000}\bwhatsapp\b/i))lanes.add('inbox_whatsapp');
  if(has(/\b(?:reply|prepare|review)\b[^.!?]{0,4000}\btelegram(?:\s+business)?\b/i))lanes.add('inbox_telegram_business');
  const publicQuery = explicitPublicQuery(raw);
  if (publicQuery && has(/\b(?:search (?:the web|online|the internet)|look up online|web search|research (?:online|the web|publicly))\b/i)) lanes.add('public_research');
  const actions = requestedActionKinds(raw);
  for (const kind of actions) lanes.add(`action_${kind}` as CompositionLane);
  // Existing durable workflow runs own ordinary evidence→action chains and
  // their replay metadata. Composition takes actions only for the explicit
  // full graph, where independently bounded children are required.
  if (actions.length && !lanes.has('browser_form') && !/\b(?:whatsapp|telegram(?:\s+business)?)\b/i.test(text) && lanes.size < 8) return null;
  const fragments = clauses.flatMap(clause => clause.split(/\s+(?:and then|then|and)\s+/i)).map(value => value.trim()).filter(Boolean);
  const rawFragments = compositionClauses(raw);
  const cue: Record<CompositionLane, RegExp> = {
    calendar: /\b(?:calendar|agenda|schedule|appointments?|meetings?)\b/i,
    gmail: /\b(?:gmail|inbox|mailbox|my\s+e-?mails?)\b/i,
    drive: /\b(?:google drive|my drive|drive (?:file|doc(?:ument)?))\b/i,
    notion: /\bnotion\b/i,
    github: /\b(?:github|repository|repo|pull request|issue)\b/i,
    vault: /\b(?:vault|obsidian)\b/i,
    vault_export: /\b(?:vault|github)\b[^.!?]{0,90}\bexport\b|\bexport\b[^.!?]{0,90}\b(?:vault|github)\b/i,
    public_research: /\b(?:search (?:the web|online|the internet)|look up online|web search|research (?:online|the web|publicly))\b/i,
    browser_form: /\b(?:form|application|checkout|owned fixture)\b/i,
    action_email: /\b(?:send|email|e-mail|draft|write|compose)\b/i,
    action_calendar: /\b(?:add|create|schedule|put|book|save)\b[^.!?]{0,100}\b(?:calendar|event|meeting|appointment)\b/i,
    action_task: /\b(?:add|create|make|set)\b[^.!?]{0,100}\b(?:task|to-?do|reminder)\b/i,
    action_notion: /\b(?:add|append|save|write|update|put)\b[^.!?]{0,100}\bnotion\b/i,
    private_reads: /$^/,
    action_batch_a: /$^/,
    action_batch_b: /$^/,
    inbox_whatsapp: /\bwhatsapp\b/i,
    inbox_telegram_business: /\btelegram(?:\s+business)?\b/i,
  };
  const scopes: Partial<Record<CompositionLane, string>> = {};
  for (const lane of lanes) {
    const selected = rawFragments.filter(fragment => lane.startsWith('action_')?requestedActionKinds(fragment).includes(lane.slice(7) as 'email'|'calendar'|'task'|'notion'):cue[lane].test(stripQuotedData(fragment))&&!requestedActionKinds(fragment).length).join('. ').trim() || fragments.filter(fragment => cue[lane].test(fragment)).join('. ').trim();
    if(lane.startsWith('inbox_')){
      const ids=[...selected.matchAll(/\b(?:inbox\s+)?draft\s+((?:inbox-)?[a-f0-9-]{16,128})\b/gi)].map(match=>match[1]);
      // Authority-bearing selectors are copied whole into a concise typed
      // clause. Never truncate an ID or infer which of several drafts to send.
      scopes[lane]=ids.length===1?`Reply in ${lane==='inbox_whatsapp'?'WhatsApp':'Telegram Business'} inbox draft ${ids[0]}`:'';
    }else scopes[lane] = lane === 'public_research' ? publicQuery || '' : (selected || raw).replace(/[.;]+$/,'').trim().slice(0, 600);
  }
  // A full C-21 request has more independent lanes than a single composition
  // parent may own.  Preserve every requested lane by representing it as seven
  // bounded typed children; this is deliberately not a truncation fallback.
  // The group scopes retain the original owner authority and the runner expands
  // only code-owned groups (six private reads and two review-only action pairs).
  if (lanes.size > 8) {
    const all = [...lanes];
    const privateLanes = all.filter(lane => ['calendar', 'gmail', 'drive', 'notion', 'github', 'vault'].includes(lane));
    const actionLanes = all.filter(lane => lane.startsWith('action_'));
    const grouped = new Set<CompositionLane>();
    if (privateLanes.length) grouped.add('private_reads');
    if (lanes.has('public_research')) grouped.add('public_research');
    if (actionLanes.length) grouped.add('action_batch_a');
    if (actionLanes.length > 2) grouped.add('action_batch_b');
    if (/\bwhatsapp\b/i.test(text)) grouped.add('inbox_whatsapp');
    if (/\btelegram(?:\s+business)?\b/i.test(text)) grouped.add('inbox_telegram_business');
    if (lanes.has('browser_form')) grouped.add('browser_form');
    if (lanes.has('vault_export')) grouped.add('vault_export');
    const groupScopes: Partial<Record<CompositionLane, string>> = {
      private_reads: privateLanes.map(lane => scopes[lane]).filter(Boolean).join('. ').slice(0, 600),
      public_research: publicQuery || '',
      action_batch_a: actionLanes.slice(0, 2).map(lane => scopes[lane]).filter(Boolean).join('. ').slice(0, 600),
      action_batch_b: actionLanes.slice(2, 4).map(lane => scopes[lane]).filter(Boolean).join('. ').slice(0, 600),
      inbox_whatsapp: scopes.inbox_whatsapp || '',
      inbox_telegram_business: scopes.inbox_telegram_business || '',
      browser_form: scopes.browser_form || raw,
      vault_export: scopes.vault_export || raw,
    };
    const privateScopes = Object.fromEntries(privateLanes.map(lane => [lane, scopes[lane]])) as CompositionIntent['privateScopes'];
    const actionScopes=Object.fromEntries(actionLanes.map(lane=>[lane,scopes[lane]])) as CompositionIntent['actionScopes'];
    return grouped.size >= 2 ? { request: raw, lanes: [...grouped].sort() as CompositionLane[], scopes: groupScopes, actionScopes, ...(privateLanes.length ? { privateScopes } : {}), ...(publicQuery ? { publicQuery } : {}) } : null;
  }
  return lanes.size >= 2 ? { request: raw, lanes: [...lanes].sort() as CompositionLane[], scopes, ...(publicQuery ? { publicQuery } : {}) } : null;
}
