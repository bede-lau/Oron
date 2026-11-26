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

/**
 * Positive admission for skipping the router: the whole message must be one bounded literal retrieval in one of
 * the shapes below, in plain ASCII, with a short literal name or topic and nothing after it. The router's label is
 * always replaced for a typed source read, so its only contribution is `needsCalculation`; a message that could
 * ask for arithmetic, a second step, a correction, an earlier turn, or that is written in another language or
 * script, does not fit a shape and keeps the ordinary router path.
 */
const POLITE="(?:(?:can|could|would)\\s+you\\s+)?(?:please\\s+)?";
const FETCH="(?:return|show(?:\\s+me)?|get(?:\\s+me)?|find(?:\\s+me)?|open|read(?:\\s+me)?|pull\\s+up|bring\\s+up|look\\s+up|fetch|list|check)";
const WORD="[A-Za-z0-9][A-Za-z0-9'_.-]*";
const LITERAL=`(${WORD}(?:\\s+${WORD}){0,4})`;
const RECENCY="(?:latest|last|newest|most\\s+recent|recent|unread)";
const END="\\s*[.?!]?$";
const ADMITTED=[
 // "show me my latest emails", "check my inbox", "find my unread emails from Dana Lee", "get my latest email about the lease"
 new RegExp(`^${POLITE}${FETCH}\\s+my\\s+(?:${RECENCY}\\s+)?(?:(${WORD}(?:\\s+${WORD}){0,2})\\s+)?(?:e-?mails?|inbox|gmail|messages?)(?:\\s+(?:from|about)\\s+(?:the\\s+)?${LITERAL})?${END}`,'i'),
 // "open the Q3 Plan file in my Drive", "find Roadmap in my Notion", "look up tax notes in my vault"
 new RegExp(`^${POLITE}${FETCH}\\s+(?:the\\s+|my\\s+)?${LITERAL}\\s+(?:in|from|on)\\s+my\\s+(?:gmail|inbox|(?:google\\s+)?drive|notion|vault|obsidian|second\\s+brain)${END}`,'i'),
 // "open my Drive file Q3 Plan", "show my Notion page Roadmap"
 new RegExp(`^${POLITE}${FETCH}\\s+my\\s+(?:(?:google\\s+)?drive\\s+(?:file|doc|document)|notion\\s+(?:page|note|doc|database))\\s+${LITERAL}${END}`,'i'),
];
/** Words that may not appear in a literal name or topic: arithmetic, comparison, sequencing, correction and references to earlier turns. */
const NOT_LITERAL=/^(?:and|or|then|also|plus|minus|times|per|each|every|all|both|with|without|to|by|into|if|but|so|because|how|what|which|when|where|who|why|total|totals|sum|sums|add|added|adding|subtract|subtracted|multiply|multiplied|divide|divided|average|mean|median|difference|compare|compared|comparison|versus|vs|convert|converted|percent|percentage|ratio|budget|spend|spent|spending|cost|costs|price|prices|amount|amounts|count|counts|number|numbers|quantity|quantities|calculate|calculated|calculation|increase|decrease|more|less|most|least|highest|lowest|biggest|smallest|cheapest|best|worst|top|max|min|maximum|minimum|longer|shorter|bigger|larger|smaller|higher|lower|cheaper|earlier|later|older|newer|fewer|greater|longest|shortest|forget|ignore|scratch|actually|instead|undo|cancel|change|wrong|it|that|this|those|these|them|same|again|another|other|one|ones|first|second|third)$/i;
/** Any "-est" word may be a superlative ("longest layover"), which is a comparison across results, not a name. */
const SUPERLATIVE=/[a-z]{2,}est$/i;
export function routerFreeSourceRead(message:string,intent:SourceReadIntent|null):boolean{
 if(!intent)return false;
 const text=message.trim().replace(/\s+/g,' ');
 if(text.length>160||/[^\x20-\x7e]/.test(text))return false;
 for(const shape of ADMITTED){
  const match=shape.exec(text);if(!match)continue;
  const literal=match.slice(1).filter(Boolean).join(' ');
  // Digits beside an operator, a currency or percent sign, or any excluded word make the literal an instruction, not a name.
  return !/[%$#=+*/<>]|\d\s*[-x]\s*\d/.test(literal)&&!literal.split(' ').filter(Boolean).some(word=>{const plain=word.replace(/[.']+$/,'');return NOT_LITERAL.test(plain)||SUPERLATIVE.test(plain);});
 }
 return false;
}
