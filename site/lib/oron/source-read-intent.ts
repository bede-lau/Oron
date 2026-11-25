import {directSourceRequest,type DirectSourceProvider} from './direct-source-reply';

/**
 * Typed deterministic decision for a clear owner personal-source read
 * (Gmail, Drive, Notion, GitHub repository, vault notes). Like the calendar
 * decision, it is the high-confidence fallback a wrong, malformed or
 * unavailable router label cannot suppress. It only ever authorizes a bounded
 * read of the owner's own already-connected/selected sources.
 */
export type SourceReadProvider='gmail'|'drive'|'notion'|'github'|'vault';
export type SourceReadIntent={provider:SourceReadProvider;operation:`${SourceReadProvider}.read`;query:string;direct:{provider:DirectSourceProvider;artifactName:string|null}|null};

const WRITE=/\b(?:send|forward|reply|draft|write|create|update|edit|delete|remove|archive|schedule|book|submit|publish|post|upload|export|move|append|share\s+(?:it|this|that|with))\b/i;
const NEGATION=/\b(?:don(?:'|’)?t|do\s+not|no\s+need\s+to|never|stop|without|rather\s+than|instead\s+of)\s+(?:\w+\s+){0,2}?(?:search(?:ing)?|check(?:ing)?|read(?:ing)?|return(?:ing)?|show(?:ing)?|look(?:ing)?|pull(?:ing)?|get(?:ting)?|find(?:ing)?|open(?:ing)?|fetch(?:ing)?)\b/i;
const HYPOTHETICAL=/\b(?:if\s+i\s+(?:asked|said|were\s+to|ask|say|wanted)|imagine|suppose|supposing|hypothetically|for\s+(?:example|instance)|e\.g\.|what\s+would\s+happen\s+if|would\s+you\s+be\s+able\s+to)\b/i;
const THIRD_PARTY=/\b(?:his|her|their|someone(?:'s|’s)?|[A-Z][a-z]+(?:'s|’s))\s+(?:inbox|e-?mails?|drive|notion|repo(?:sitory)?|vault|notes)\b/;
const QUOTED=/["“”][^"“”]{0,200}\b(?:inbox|e-?mail|drive|notion|repo|vault)\b[^"“”]{0,200}["“”]/i;
const READ_LEAD="(?:return|get|give\\s+me|fetch|pull(?:\\s+up)?|find|show(?:\\s+me)?|look\\s+up|search|check|read(?:\\s+me)?|retrieve|bring\\s+up|list|open|what(?:'s|’s|\\s+is|\\s+are|\\s+does|\\s+did)|which|when|where|who|tell\\s+me|summari[sz]e)";
const GMAIL=new RegExp(`\\b${READ_LEAD}\\b.{0,60}\\bmy\\s+(?:(?:latest|last|recent|newest|most\\s+recent|unread)\\s+)?(?:[\\p{L}\\p{N}&'’.-]+\\s+){0,3}?(?:e-?mails?|messages?|inbox|gmail)\\b|\\b(?:in|from)\\s+my\\s+(?:gmail|inbox|e-?mails?)\\b`,'iu');
const DRIVE=/\b(?:in|from|on)\s+my\s+(?:google\s+)?drive\b|\bmy\s+drive\s+(?:file|doc|document)\b|\b(?:find|look\s+up|open|search(?:\s+for)?)\b.{0,40}\b(?:in|on)\s+(?:google\s+)?drive\b/i;
const NOTION=/\b(?:in|from|on)\s+my\s+notion\b|\bmy\s+notion\s+(?:page|note|doc|database|roadmap)\b|\b(?:read|open|summari[sz]e|search)\b.{0,40}\bnotion\b/i;
const GITHUB=/\b(?:in|from|for|across)\s+(?:my\s+|the\s+|our\s+)?(?:selected\s+|connected\s+|current\s+|this\s+)?(?:repo|repository|repos|codebase|github(?:\s+repo(?:sitory)?)?)\b|\bgithub\s+(?:issues?|pull\s+requests?|prs?|releases?)\b/i;
const VAULT=/\b(?:my\s+)?(?:second\s+brain|obsidian|vault|notes?\s+vault|vault\s+notes?)\b/i;
const QUESTION_WORD=/\b(what|which|when|where|who|how\s+(?:many|much|long))\b/i;

/** Conversation-history and preference questions keep the regular context path; they are not fresh source reads. */
const HISTORY=/\b(?:what did (?:you|i) say|previously|earlier (?:you|we|i)|last time|based on my preferences?|my preferences?|do you remember|you (?:said|told|mentioned|recommended)|what would you recommend)\b/i;
function excluded(message:string){
 return HISTORY.test(message)||WRITE.test(message)||NEGATION.test(message)||HYPOTHETICAL.test(message)||THIRD_PARTY.test(message)||QUOTED.test(message)||/https?:\/\//i.test(message);
}
/** "from my Drive file Q3 Plan what is the launch date" → the existing compact grammar. */
function normalizeDirect(message:string):string{
 const trimmed=message.trim().replace(/\s+/g,' ');
 const normalized=trimmed.replace(/^(?:can|could|would)\s+you\s+(?:please\s+)?/i,'').replace(/^please\s+/i,'');
 const withComma=/^from my (?:gmail|notion|(?:google\s+)?drive)(?:\s+(?:page|file|doc|document)\s+[^,;:]+?)?\s*[,;:]/i.test(normalized)?normalized:normalized.replace(new RegExp(`^(from my (?:gmail|notion|(?:google\\s+)?drive)(?:\\s+(?:page|file|doc|document))?\\s+(.+?))\\s+${QUESTION_WORD.source.slice(2,-2)}\\b`,'i'),(_m,head:string,_name:string,word:string)=>`${head}, ${word}`);
 const capitalized=withComma.replace(/^from my notion\s+(?!page\b)/i,'From my Notion page ').replace(/^from my (?:google\s+)?drive\s+(?!(?:file|doc|document)\b)/i,'From my Drive file ');
 return /[?.!]$/.test(capitalized)?capitalized:`${capitalized}?`;
}

export function isHighConfidenceSourceRead(message:string):SourceReadIntent|null{
 if(typeof message!=='string'||message.length>400||/[\r\n]/.test(message))return null;
 const linked=directSourceRequest(message);
 if(linked?.provider==='notion'&&linked.artifactName?.startsWith('https://'))return {provider:'notion',operation:'notion.read',query:message,direct:linked};
 if(excluded(message))return null;
 const text=message.trim();
 const owned=/\bmy\b/i.test(text)||/\b(?:the|this)\s+(?:selected|connected|current)\s+(?:repo|repository|codebase)\b/i.test(text);
 if(!owned)return null;
 const intent=(provider:SourceReadProvider,direct:SourceReadIntent['direct']=null):SourceReadIntent=>({provider,operation:`${provider}.read`,query:text,direct});
 if(VAULT.test(text)&&/\b(?:search|find|look\s+(?:up|in|through)|check|what|which|open|show|read|pull)\b/i.test(text))return intent('vault');
 if(DRIVE.test(text)){const direct=directSourceRequest(normalizeDirect(text));return intent('drive',direct&&direct.provider==='drive'?direct:null);}
 if(NOTION.test(text)){const direct=directSourceRequest(normalizeDirect(text));return intent('notion',direct&&direct.provider==='notion'?direct:null);}
 if(GITHUB.test(text)&&!/\b(?:drive|notion|gmail|inbox|e-?mail)\b/i.test(text))return intent('github');
 if(GMAIL.test(text)&&!/\b(?:drive|notion|repo|github)\b/i.test(text)){const direct=/^from my gmail\b/i.test(text)?directSourceRequest(normalizeDirect(text)):null;return intent('gmail',direct&&direct.provider==='gmail'?direct:null);}
 return null;
}

const CALCULATION=/\b(?:how\s+(?:much|many)|total|sum|add(?:ed)?\s+up|average|mean|median|difference|compare|comparison|versus|vs\.?|convert|percent(?:age)?|ratio|budget|spen[dt]|cost|price|more\s+than|less\s+than|increase|decrease|calculate|count)\b|[%£$€]|\d\s*[-+*/x]\s*\d/i;
const MULTI_INTENT=/\b(?:and\s+(?:then|also|after|remind|tell|let|add|set|make|put|check|find|search|show|look|get|pull|open|read|list|summari[sz]e|what|when|where|who|which|how)|then|also|as\s+well\s+as|after\s+that|plus|while\s+you)\b|[;?].*\S/i;
const CORRECTION=/\b(?:forget|ignore|scratch|never\s*mind|nvm|actually|i\s+meant|i\s+mean|not\s+that|wrong|instead|correction|undo|cancel|change|that(?:'|’)?s\s+not|no,)\b|^no\b/i;
const FOLLOW_UP=/\b(?:it|that|this|those|these|them|same|again|another|the\s+other|the\s+(?:first|second|third|last)\s+one)\b/i;
/**
 * A source read the router cannot change: one read, no arithmetic, no second request, no correction and no
 * reference to an earlier turn. The router's label is always replaced for a typed source read, so its only
 * contribution is `needsCalculation`; anything that might need it, or might be ambiguous, keeps the router.
 */
export function routerFreeSourceRead(message:string,intent:SourceReadIntent|null):boolean{
 if(!intent)return false;
 const text=message.trim();
 return text.length<=200&&!CALCULATION.test(text)&&!MULTI_INTENT.test(text)&&!CORRECTION.test(text)&&!FOLLOW_UP.test(text);
}
