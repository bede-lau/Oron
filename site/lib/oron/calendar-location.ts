/**
 * No-location semantics for Calendar events, shared by the conversation state, the draft builders and the
 * provider write boundary. "none", "blank", "empty", "remove" and similar mean the event has no location;
 * they are never written to Google as text. A venue really called one of those words (a bar named Blank)
 * is kept only when the owner names it literally: in quotes, or after "called"/"named".
 */
const NO_LOCATION_WORD=/^(?:no(?:ne|thing|where)?|nil|null|blank|empty|n\/?a|tbd|tbc|unknown|unset|not\s+set|not\s+(?:needed|known|yet)|later|remove(?:d|\s+it)?|clear(?:ed|\s+it)?|delete(?:d|\s+it)?|skip(?:\s+it)?|omit(?:\s+it)?|leave\s+(?:it\s+)?(?:blank|empty|out)|(?:no|without(?:\s+an?)?)\s+(?:location|venue|place|address)|[-–_.]+)$/i;
const QUOTES='"“”‘’\'';
const unwrap=(value:string)=>value.trim().replace(new RegExp(`^[${QUOTES}]+|[${QUOTES}]+$`,'g'),'').trim();
const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

/** The owner declined or removed the location in this message. A placeholder word counts only when it ends the clause, so "location is Blank Street Coffee" is a venue. */
const PLACE='(?:location|venue|place|address)';
export const NO_LOCATION_PHRASE=new RegExp(String.raw`(?<!\b(?:don['’]?t|do\s+not|never|not|shouldn['’]?t|won['’]?t)\s+(?:\w+\s+)?)\b(?:no|without(?:\s+an?)?|skip(?:\s+the)?|blank|omit(?:\s+the)?|remove(?:\s+the)?|drop(?:\s+the)?|clear(?:\s+the)?|delete(?:\s+the)?)\s+(?:a\s+)?${PLACE}\b|\bleave(?:\s+the)?\s+${PLACE}\s+(?:blank|empty|out|off)\b|\b${PLACE}\s*(?:[:=]\s*|\s+is\s+|\s+to\s+|\s+as\s+)?(?:tbd|tbc|none|blank|empty|unknown|not\s+(?:yet|needed|known|set)|later|n\/a|yet|removed|cleared)(?=\s*(?:[,;.!?\n]|$|\s+(?:and|but|please|for\s+now|thanks|needed)\b))`,'i');

/** True for a value that stands for "no location" rather than a place. */
export function isNoLocationWord(value:unknown):boolean{
 return typeof value==='string'&&(!value.trim()||NO_LOCATION_WORD.test(unwrap(value).replace(/\s+/g,' ')));
}
/** The owner's own words name this exact value as a venue: quoted, or after "called"/"named". */
export function namesLiteralVenue(value:string,message:string):boolean{
 const name=escape(unwrap(value));
 if(!name)return false;
 // Quotes count only where a place is being given ("location is “Blank”", "at 'Blank'"), and "called Blank" only
 // when it is not the event that is being named, so an event titled "Blank" is not taken for a venue.
 const quoted=new RegExp(`\\b(?:(?:location|venue|place|address)\\s*(?:[:=]|\\s+is|\\s+to|\\s+as)?|at|in)\\s*(?:called\\s+|named\\s+)?(?:the\\s+)?[${QUOTES}]\\s*${name}\\s*[${QUOTES}]`,'iu');
 const called=new RegExp(`(?<!\\b(?:event|meeting|call|session|appointment|reminder|title|it|one|this|that)\\s+(?:is\\s+)?)\\b(?:called|named)\\s+(?:the\\s+)?[${QUOTES}]?${name}[${QUOTES}]?(?![\\p{L}\\p{N}])`,'iu');
 return quoted.test(message)||called.test(message);
}

export type OwnerLocation={location:string|null;none:boolean;literal:boolean};
/** Reads a location value the router or a text rule produced, against the owner's message. */
export function ownerLocation(value:unknown,message=''):OwnerLocation{
 if(typeof value!=='string'||value.includes('\0'))return {location:null,none:false,literal:false};
 const location=unwrap(value).slice(0,500);
 if(!isNoLocationWord(location))return {location:location||null,none:false,literal:false};
 if(location&&namesLiteralVenue(location,message))return {location,none:false,literal:true};
 return {location:null,none:!!value.trim(),literal:false};
}
/** The location text to send to the provider. A no-location word is sent only when flagged as a literal venue. */
export function providerLocation(action:{location?:string;literalLocation?:boolean}):string{
 const location=typeof action.location==='string'?action.location.trim():'';
 return isNoLocationWord(location)&&action.literalLocation!==true?'':location;
}

/** The location Google may already hold for this action: the write-boundary value, or the exact stored one (events written before placeholders were dropped). */
export function locationMatches(found:string,action:{location?:string;literalLocation?:boolean}):boolean{
 return found===providerLocation(action)||found===(action.location??'');
}

/**
 * Applied where a draft is built from model or owner input, before it is stored: a placeholder word is not a place.
 * An update that leaves the event's existing location as it is keeps it untouched, whatever the venue is called.
 */
export function draftLocation<T>(payload:T):T{
 if(!payload||typeof payload!=='object'||Array.isArray(payload))return payload;
 const action=payload as {kind?:unknown;location?:unknown;literalLocation?:unknown;previous?:{location?:unknown}};
 if((action.kind!=='calendar'&&action.kind!=='calendar-update')||typeof action.location!=='string'||action.literalLocation===true||!action.location.trim()||!isNoLocationWord(action.location))return payload;
 if(action.kind==='calendar-update'&&action.previous&&action.previous.location===action.location)return payload;
 return {...payload,location:''};
}
