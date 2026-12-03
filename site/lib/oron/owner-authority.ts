/**
 * Positive owner authority for calendar task acquisition. Quoted spans are
 * titles or reported speech; reported, hypothetical, definitional, advice and
 * negated phrasing ask ABOUT an action and never authorize one.
 */
/** Harmless speech/typing slips (e.g. "DoIs there…") normalised before recognition only; never stored. */
export function normalizeCalendarMessage(message:string){
 let value=message.normalize('NFKC').replace(/[’‘]/g,"'").replace(/\s+/g,' ').trim();
 for(let i=0;i<3;i++)value=value.replace(/^(?:ok(?:ay)?|so|hey|um+|uh+|wait|also|and)\b[,\s]*/i,'');
 return value.replace(/\bdo\s?is\b/gi,'is').replace(/\bdoi\b/gi,'do i').replace(/\btmrw?\b/gi,'tomorrow');
}
const QUOTED=/"[^"\r\n]{1,200}"|“[^”\r\n]{1,200}”|‘[^\r\n]{1,200}?’(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])'[^\r\n]{1,200}?'(?![\p{L}\p{N}])/gu;
/** Quoted spans are titles or reported speech, never instructions. */
export function quotedTitle(message:string){const match=message.match(QUOTED);return match?match[0].slice(1,-1).trim()||null:null;}
const REPORTED=/\b(?!i\b)(?:he|she|they|someone|somebody|[a-z]+)\s+(?:said|says|asked|asks|told|wrote|writes|mentioned|wants me to)\b/i;
const HYPOTHETICAL=/^(?:if|suppose|supposing|imagine|hypothetically|what if|in case|say)\b/i;
const MEANING=/\bmean(?:s|ing|t)?\b|\bdefin(?:e|ition)\b|\btranslate\b/i;
/** Advice or capability questions ask about an action; they never authorize one ("can you…" commands still do). */
export const ADVICE=/^(?:should|shall|can|could|may|must|would|will|do|did)\s+(?:i|we)\b|^(?:would|will|could)\s+it\b|^is\s+it\s+(?:ok|okay|possible|a good idea|worth|better)\b|\bwhat if\b/i;
export const NEGATED=/\b(?:don't|do not|dont|never|no need to|not going to|shouldn't|won't|wouldn't)\b/i;
/**
 * The owner's own instruction with quoted spans removed, or null when the turn
 * only quotes, reports, defines or hypothesises an instruction.
 */
export function ownerDirectiveText(message:string):string|null{
 const text=normalizeCalendarMessage(message).replace(/^i mean\b[,\s]*/i,'');
 const unquoted=text.replace(QUOTED,' QUOTEDTITLE ').replace(/\s+/g,' ').trim();
 if(!unquoted||HYPOTHETICAL.test(unquoted)||REPORTED.test(unquoted)||MEANING.test(unquoted))return null;
 return unquoted;
}
const LOCATION_VALUE_PREFIX=/\b(?:location|venue|place|address)(?:\s+should\s+be|\s+(?:to|as|is))?\s*[:=]?\s*$/i;
/** Identify the quoted event target by its role in the request. */
export function quotedCalendarTarget(message:string){
 const text=ownerDirectiveText(message);
 const before=text?.split('QUOTEDTITLE')[0];
 return before===undefined||LOCATION_VALUE_PREFIX.test(before)?null:quotedTitle(message);
}
export function quotedCalendarLocation(message:string){
 const match=[...message.matchAll(QUOTED)].find(span=>LOCATION_VALUE_PREFIX.test(message.slice(0,span.index)));
 return match?.[0].slice(1,-1).trim()||null;
}
export const calendarTitleKey=(title:string)=>title.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
/** Conversational lead-ins that carry no meaning of their own. */
export const LEAD_IN=/^(?:(?:yes|yeah|yep|ok(?:ay)?|so|actually|also|and|then|now|hey|hi|right|sure|cool|great|alright)[,!.\s]+)*/i;
const EDIT_VERB='(?:edit|change|move|reschedule|update|modify|shift|push|bring|amend|make|set|put)';
const POLITE='(?:(?:please|just|kindly)\\s+)*';
/**
 * Code-owned positive command admission: an imperative edit verb, a direct
 * "can/could/would/will you <edit verb>" request, or an explicit "I want/need/would
 * like (you) to <edit verb>" / "let's <edit verb>" request. Anything else (advice,
 * explanation, recommendation, reported or quoted speech) asks ABOUT an edit.
 */
const COMMAND=new RegExp(`^${POLITE}(?:${EDIT_VERB}\\b|(?:can|could|would|will)\\s+you\\s+${POLITE}${EDIT_VERB}\\b|i\\s+(?:want|need|would\\s+like|'d\\s+like)\\s+(?:you\\s+)?to\\s+${POLITE}${EDIT_VERB}\\b|i\\s+wanna\\s+${EDIT_VERB}\\b|let'?s\\s+${EDIT_VERB}\\b|help\\s+me\\s+${EDIT_VERB}\\b)`,'i');
export function hasOwnerEditAuthority(message:string){
 const text=ownerDirectiveText(message);
 if(!text||ADVICE.test(text)||NEGATED.test(text))return false;
 return COMMAND.test(text.replace(LEAD_IN,''));
}
