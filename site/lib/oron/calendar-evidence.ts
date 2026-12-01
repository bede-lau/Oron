import {HttpError} from './auth';
import {googleToken} from './google';
import {assertOperation} from './integration-operations';
import {GoogleClient,ProviderApiError,type SourceDocument} from './providers';
import {settings,type Data} from './store';
import type {GoogleConnectionGuard} from './conversations';
import {addLocalDays,localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {shortDate} from './calendar-availability';

/**
 * Evidence preflight for a booking that names an outside event or accepted
 * invitation. Before Oron asks for missing details or drafts anything it
 * (1) runs one typed, bounded Gmail confirmation search on the connected
 * account (body, MIME text/calendar parts and small .ics attachments), then
 * (2) reads the live Calendar for the anchored day and looks for an existing
 * copy. Everything here is read-only; drafts and writes stay in the action store.
 */

const GMAIL_READ_SCOPE='https://www.googleapis.com/auth/gmail.readonly';
const MAX_QUERIES=2;
const MAX_MESSAGES=8;
const SEARCH_TIMEOUT_MS=12_000;
const CALENDAR_TIMEOUT_MS=10_000;
const MAX_PAGES=3;
const MAX_RESPONSE_BYTES=256_000;
const RECENCY='newer_than:120d';

export type OutsideEvent={name:string;terms:string[];quoted:boolean};
export type EmailEvidence={messageId:string;url:string;subject:string;from:string;title:string;date:string;start:number|null;end:number|null;allDay:boolean;timeZone:string;location:string|null;uid:string|null;hasIcs:boolean;attachmentsRead:number};
export type EvidenceSearch={status:'searched'|'skipped'|'unavailable';messages:EmailEvidence[];pending:EvidenceRef[];detail:string;query?:string;conflicts:number;cancelled:number;registrationCancellations?:EvidenceRef[];guard?:GoogleConnectionGuard};
export type ExistingInvite={id:string;calendarId:string;title:string;start:number;end:number;allDay:boolean;location:string;url:string;iCalUID:string|null;eventType:string;level:'identity'|'exact'|'similar'};
export type InviteLookup={status:'match';event:ExistingInvite;events:ExistingInvite[]}|{status:'none';events:ExistingInvite[]}|{status:'ambiguous';events:ExistingInvite[]}|{status:'unavailable';reason:string;events:ExistingInvite[]};
import type {EventIdentity,EvidenceRef} from './action-types';
export type {EventIdentity,EvidenceRef};

const ACCEPTANCE=/\b(?:accepted|acceptance|got\s+in(?:to)?|got\s+(?:a|my)\s+(?:spot|place|ticket|tickets)|invited|invitation|invite|rsvp(?:'?d|ed)?|registered|registration|signed\s+up|confirmed|confirmation|tickets?)\b/i;
const EVENT_WORDS=/\b(?:hack(?:athon)?|conference|conf|summit|meetup|workshop|webinar|launch|demo\s+day|festival|gig|concert|exhibition|expo|tournament|retreat|bootcamp|seminar|symposium|gala|ceremony|open\s+day|training|course|devday|dev\s+day|keynote|showcase|pitch\s+night)\b/i;
const NAME_AFTER_ACCEPTANCE=/\b(?:accepted|got\s+in(?:to)?|got\s+(?:a|my)\s+(?:spot|place|ticket|tickets)|invited|invitation|invite|registered|signed\s+up|confirmed|tickets?)\s+(?:for|to|into|at)\s+(?:the\s+)?(.+?)(?=\s*(?:,|\.|\?|!|;|$)|\s+(?:for|on|this|next|tomorrow|today|at\s+\d|from|can\s+you|could\s+you|pls|please|add|put|book|schedule)\b)/i;
const NAME_BEFORE_EVENT_WORD=/((?:[\p{L}\p{N}&'’.:-]+\s+){0,4}(?:hack(?:athon)?|conference|conf|summit|meetup|workshop|webinar|launch|demo\s+day|festival|gig|concert|exhibition|expo|tournament|retreat|bootcamp|seminar|symposium|gala|ceremony|open\s+day|training|course|devday|dev\s+day|keynote|showcase|pitch\s+night))\b/iu;
const QUOTED=/[“"]([^“”"]{1,200})[”"]/;
const FILLER=new Set(['the','a','an','for','of','to','and','my','on','at','in','event','this','that','it','i','just','think','got','me','us','can','you','add','put','calendar','pls','please','sunday','monday','tuesday','wednesday','thursday','friday','saturday','sun','mon','tue','tues','wed','thu','thur','thurs','fri','sat','tomorrow','today','tonight','next','week','accepted','invited','invite','invitation','registered','confirmed','ticket','tickets','into','am','pm']);
const EXPANSIONS:Record<string,string[]>={hack:['hack','hackathon'],hackathon:['hackathon','hack'],conf:['conf','conference'],conference:['conference','conf'],devday:['devday','"dev day"'],meetup:['meetup','"meet up"']};
const ACCEPT_WORDS=/\b(?:accepted|acceptance|you'?re\s+in|you\s+are\s+in|congrat(?:s|ulations)|confirmed|confirmation|registration|registered|ticket|tickets|invitation|invited|rsvp|see\s+you|your\s+spot|your\s+place|order\s+confirmed|booking\s+confirmed)\b/i;
const CONFIRMED_REGISTRATION=/\b(?:you(?:'re|\s+are)\s+(?:confirmed|in(?=[ \t]*[.!:,—–-]|\s*$))|you(?:'ve|\s+have)\s+been\s+accepted|registration\s+(?:is|has\s+been)\s+(?:approved|confirmed)|registration\s+(?:approved|confirmed)\s+for|your\s+registration\s+confirmed|accepted\s+to)\b/i;
const UNCONFIRMED_REGISTRATION=/\b(?:not\s+(?:yet\s+)?(?:been\s+)?(?:confirmed|approved|accepted)|hasn'?t\s+been\s+(?:confirmed|approved|accepted)|(?:you(?:'re|\s+are)|you(?:'ve|\s+have)\s+been)\s+(?:on\s+(?:the|a|our)\s+wait[- ]?list|wait[- ]?listed))\b/i;
const PENDING_REGISTRATION=/\b(?:applied\s+to\s+attend|application\s+(?:received|submitted|pending)|receipt\s+of\s+your\s+application|pending\s+(?:approval|confirmation|acceptance)|we(?:'ll|\s+will)\s+contact\s+you.{0,100}\bconfirm|awaiting\s+confirmation|wait[- ]?list(?:ed)?)\b/i;
const LUMA_INFORMATIONAL_SUBJECT=/^(?:new message in|action needed before)\s|\s+is starting\s+(?:in\s+\d+\s+(?:minutes?|hours?)|tomorrow|now)[.!]?$/i;
const EXPLICIT_CANCELLATION=/\b(?:the\s+event|this\s+event|your\s+(?:registration|booking|reservation))\s+(?:is(?:\s+now)?|was|has\s+been)\s+cancel(?:l)?ed\b/i;
const LUMA_EVENT_LINK=/https:\/\/(?:luma\.com|lu\.ma)\/([a-z0-9-]{1,100})(?=[?#\s<>)]|$)/i;
const LUMA_CANCELLATION_TITLE=/^(?:new message in|registration (?:is )?cancel(?:l)?ed for)\s+(.+)$/i;
const MONTHS=['january','february','march','april','may','june','july','august','september','october','november','december'];
const WEEKDAYS=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];

const isRecord=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const clean=(value:string,limit:number)=>value.replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,'').replace(/[ \t]+/g,' ').trim().slice(0,limit);
export const titleKey=(title:string)=>title.normalize('NFKC').toLowerCase().replace(/[’'`"“”]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const tokens=(value:string)=>titleKey(value).split(' ').filter(token=>token.length>=2&&!FILLER.has(token));
const pad=(value:number)=>String(value).padStart(2,'0');

/** A booking that names an outside event or an accepted invitation, with searchable terms. */
export function describeOutsideEvent(request:string):OutsideEvent|null{
 if(typeof request!=='string'||request.length>600)return null;
 const text=request.trim();
 const quoted=QUOTED.exec(text)?.[1]?.trim()||null;
 const accepted=ACCEPTANCE.test(text),eventWord=EVENT_WORDS.test(text);
 // A quoted title alone is an ordinary personal booking; only acceptance or event language marks an outside event.
 if(!accepted&&!eventWord)return null;
 let name=quoted;
 if(!name&&accepted){const match=NAME_AFTER_ACCEPTANCE.exec(text);if(match)name=match[1].trim();}
 if(!name&&eventWord){const match=NAME_BEFORE_EVENT_WORD.exec(text);if(match)name=match[1].trim();}
 if(!name)return null;
 for(let i=0;i<4;i++)name=name.replace(/^(?:the|a|an|my|that|this|to|for|add|put|book|schedule|on|at|in|you|can|could|pls|please|me|us|into)\s+/i,'').trim();
 name=name.replace(/\s+(?:on|for|at|in|to|into)\s*$/i,'').replace(/[.,;!?]+$/,'').trim();
 if(name.length<2||name.length>120)return null;
 const terms=[...new Set(tokens(name))].slice(0,6);
 if(!terms.length)return null;
 if(!quoted&&!accepted&&!EVENT_WORDS.test(name))return null;
 return {name,terms,quoted:!!quoted};
}

/** Typed, bounded Gmail queries (at most two); never a rewrite of the owner's message. */
export function evidenceQueries(event:OutsideEvent):string[]{
 const groups=event.terms.map(term=>{const options=EXPANSIONS[term]??[term];return options.length>1?`(${options.join(' OR ')})`:options[0];});
 const all=`${groups.join(' ')} ${RECENCY}`;
 const any=event.terms.length>1?`(${event.terms.flatMap(term=>EXPANSIONS[term]??[term]).join(' OR ')}) ${RECENCY}`:null;
 const exact=event.quoted?`"${event.name.replace(/["\r\n]/g,'')}" ${RECENCY}`:null;
 return [...new Set([exact,all,any].filter((query):query is string=>!!query&&query.length<=200))].slice(0,MAX_QUERIES);
}

function deadline<T>(promise:Promise<T>,ms:number):Promise<T>{
 return new Promise<T>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('deadline')),Math.max(1,ms));promise.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});});
}

// ---------------------------------------------------------------- ICS parsing

export type IcsEvent={uid:string|null;title:string|null;location:string|null;start:number|null;end:number|null;allDay:boolean;date:string|null;timeZone:string;cancelled:boolean};
function unescapeIcs(value:string){return value.replace(/\\n/gi,'\n').replace(/\\,/g,',').replace(/\\;/g,';').replace(/\\\\/g,'\\').trim();}
function icsInstant(value:string,params:Record<string,string>,zone:string):{at:number|null;date:string|null;allDay:boolean}{
 const dateOnly=/^(\d{4})(\d{2})(\d{2})$/.exec(value);
 if(params.VALUE==='DATE'||dateOnly){
  const match=dateOnly??/^(\d{4})(\d{2})(\d{2})/.exec(value);
  if(!match)return {at:null,date:null,allDay:true};
  const date=`${match[1]}-${match[2]}-${match[3]}`;
  return {at:zonedTimeToUtc(date,'00:00',zone),date,allDay:true};
 }
 const match=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(value);
 if(!match)return {at:null,date:null,allDay:false};
 const date=`${match[1]}-${match[2]}-${match[3]}`,time=`${match[4]}:${match[5]}`;
 if(match[7]==='Z'){const at=Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3]),Number(match[4]),Number(match[5]),Number(match[6]||0));return {at,date:localDateTime(at,zone).date,allDay:false};}
 const tz=validTimeZone(params.TZID)?params.TZID:zone;
 const at=zonedTimeToUtc(date,time,tz);
 return {at,date:localDateTime(at,zone).date,allDay:false};
}
function icsDuration(value:string):number|null{
 const match=/^(-)?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
 if(!match||match[1])return null;
 return ((Number(match[2]||0)*7+Number(match[3]||0))*86_400+Number(match[4]||0)*3600+Number(match[5]||0)*60+Number(match[6]||0))*1000;
}
/** Parses VEVENT blocks from unfolded iCalendar text. Bounded, tolerant, never throws. */
export function parseIcsEvents(text:string,zone:string):IcsEvent[]{
 if(typeof text!=='string'||!text)return [];
 const unfolded=text.slice(0,64_000).replace(/\r\n?/g,'\n').replace(/\n[ \t]/g,'');
 const calendarCancelled=/^METHOD:CANCEL\s*$/im.test(unfolded.split(/^BEGIN:VEVENT\s*$/m)[0]??'');
 const events:IcsEvent[]=[];
 const blocks=unfolded.split(/^BEGIN:VEVENT\s*$/m).slice(1);
 for(const block of blocks.slice(0,10)){
  const body=block.split(/^END:VEVENT\s*$/m)[0];
  const props:Record<string,{value:string;params:Record<string,string>}>={};
  for(const line of body.split('\n')){
   const match=/^([A-Za-z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
   if(!match)continue;
   const params:Record<string,string>={};
   for(const param of match[2].split(';').filter(Boolean)){const [key,...rest]=param.split('=');if(key)params[key.toUpperCase()]=rest.join('=').replace(/^"|"$/g,'');}
   const name=match[1].toUpperCase();
   if(!(name in props))props[name]={value:match[3],params};
  }
  const start=props.DTSTART?icsInstant(props.DTSTART.value.trim(),props.DTSTART.params,zone):{at:null,date:null,allDay:false};
  let end:number|null=props.DTEND?icsInstant(props.DTEND.value.trim(),props.DTEND.params,zone).at:null;
  if(end===null&&start.at!==null){
   const duration=props.DURATION?icsDuration(props.DURATION.value):null;
   if(duration!==null)end=start.at+duration;
   else if(start.allDay)end=start.at+86_400_000;
  }
  events.push({uid:props.UID?clean(unescapeIcs(props.UID.value),300)||null:null,title:props.SUMMARY?clean(unescapeIcs(props.SUMMARY.value),200)||null:null,location:props.LOCATION?clean(unescapeIcs(props.LOCATION.value),300)||null:null,start:start.at,end:end!==null&&start.at!==null&&end>start.at?end:null,allDay:start.allDay,date:start.date,timeZone:zone,cancelled:calendarCancelled||(props.STATUS?.value||'').trim().toUpperCase()==='CANCELLED'});
 }
 return events;
}

// --------------------------------------------------------------- Text parsing

function dateVariants(date:string){
 const [y,m,d]=date.split('-').map(Number);
 const month=MONTHS[m-1],mon=month.slice(0,3),weekday=WEEKDAYS[new Date(date+'T00:00:00Z').getUTCDay()];
 const day=String(d),dd=pad(d),mm=pad(m);
 const ordinal=`${day}(?:st|nd|rd|th)?`;
 const monthPattern=`(?:${month}|${mon}\\.?)`;
 // A month/day mention followed by a different explicit year is a different date, never a match.
 const noOtherYear=`(?!,?\\s*(?!${y}\\b)\\d{4}\\b)`;
 const patterns=[
  `\\b${ordinal}\\s+(?:of\\s+)?${monthPattern}(?:,?\\s+${y})?\\b${noOtherYear}`,
  `\\b${monthPattern}\\s+${ordinal}(?:,?\\s+${y})?\\b${noOtherYear}`,
  `\\b${y}-${mm}-${dd}\\b`,
  `\\b${dd}/${mm}/${y}\\b`,`\\b${day}/${m}/${y}\\b`,`\\b${dd}\\.${mm}\\.${y}\\b`,
 ];
 return {regex:new RegExp(patterns.join('|'),'i'),weekday};
}
type FoundDate={date:string;index:number};
const GENERIC_DATE=/\b(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?,?\s+)?(?:(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:,?\s+(\d{4}))?|(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?|(\d{4})-(\d{2})-(\d{2}))\b/gi;
function genericDates(text:string,now:number,zone:string):FoundDate[]{
 const found:FoundDate[]=[];
 const today=localDateTime(now,zone).date;
 for(const match of text.matchAll(GENERIC_DATE)){
  let y:number,m:number,d:number;
  if(match[7]){y=Number(match[7]);m=Number(match[8]);d=Number(match[9]);}
  else{const mon=(match[2]||match[4]||'').slice(0,3).toLowerCase();m=MONTHS.findIndex(name=>name.startsWith(mon))+1;d=Number(match[1]||match[5]);const year=match[3]||match[6];y=year?Number(year):Number(today.slice(0,4));if(!year&&`${y}-${pad(m)}-${pad(d)}`<addLocalDays(today,-7))y+=1;}
  if(m<1||m>12||d<1||d>31)continue;
  const date=`${y}-${pad(m)}-${pad(d)}`;
  if(new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)continue;
  found.push({date,index:match.index??0});
 }
 return found;
}
const TIME_RANGE=/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|—|to|until|till|through|>)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?:\s*\(?\b(GMT|BST|UTC|GMT\+\d|BST\b|CET|CEST|EST|EDT|PST|PDT|UK time|London time)\)?)?/i;
function clockOf(hour:string,minute:string|undefined,meridiem:string|undefined,other:string|undefined,isStart:boolean,otherHour:number):string|null{
 let h=Number(hour);const m=Number(minute||'0');
 if(h>23||m>59)return null;
 const mer=(meridiem||'').replace(/\./g,'').toLowerCase();
 const otherMer=(other||'').replace(/\./g,'').toLowerCase();
 if(mer==='pm'&&h<12)h+=12;
 else if(mer==='am'&&h===12)h=0;
 // "1 - 3pm": a bare start borrows the end's pm only when it still ends up before the end.
 else if(!mer&&isStart&&otherMer==='pm'&&h<12&&h<=otherHour&&otherHour<12)h+=12;
 return `${pad(h)}:${pad(m)}`;
}
function parseTimeRange(window:string):{start:string;end:string;zone:string|null;index:number;length:number}|null{
 const match=TIME_RANGE.exec(window);
 if(!match)return null;
 const start=clockOf(match[1],match[2],match[3],match[6],true,Number(match[4]));
 const end=clockOf(match[4],match[5],match[6],match[3],false,Number(match[1]));
 if(!start||!end)return null;
 // Two bare numbers ("1 - 3") are not a time; require minutes or a meridiem somewhere.
 if(!match[2]&&!match[3]&&!match[5]&&!match[6])return null;
 const token=(match[7]||'').toUpperCase();
 const zone=token==='UTC'?'UTC':token==='GMT'||token==='BST'||token.startsWith('UK')||token.startsWith('LONDON')?'Europe/London':token==='CET'||token==='CEST'?'Europe/Paris':token==='EST'||token==='EDT'?'America/New_York':token==='PST'||token==='PDT'?'America/Los_Angeles':null;
 return {start,end,zone,index:match.index,length:match[0].length};
}
const LOCATION_LINE=/(?:^|\n)\s*(?:location|venue|where|address|place)\s*(?:[:\-–]\s*|\n\s*)([^\n]{3,200})/i;
const LOCATION_AFTER=/\b(?:at|@)\s+(?!\d)([\p{Lu}][^\n.;()]{2,80}(?:\s*\([^\n)]{2,80}\))?)/u;
function stripUrls(value:string){return value.replace(/https?:\/\/\S+/gi,'').replace(/\s*(?:view\s+map|get\s+directions|map)\s*$/i,'').replace(/\s{2,}/g,' ').trim();}
export function cleanSubjectTitle(subject:string):string{
 let title=clean(subject,300);
 for(let i=0;i<3;i++)title=title.replace(/^(?:re|fwd?|fw|aw|wg)\s*:\s*/i,'');
 const invitation=/^(?:updated\s+)?invitation:\s*(.+?)\s*@\s*/i.exec(title);
 if(invitation)title=invitation[1];
 title=title.replace(/^(?:you'?re\s+in[:!]?|you'?ve\s+been\s+(?:accepted|approved)(?:\s+(?:to|for|into))?[:!]?|you\s+(?:are|have\s+been)\s+(?:accepted|approved)(?:\s+(?:to|for|into))?[:!]?|accepted[:!]?|acceptance[:!]?|approved[:!]?|registration\s+approved[:!]?\s*(?:for)?|your\s+registration\s+(?:for|to)\s+(.+?)\s+(?:is|has\s+been|was)\s+(?:approved|confirmed|accepted)[.!]?$|congrats[:!,]?|congratulations[:!,]?|confirmation[:!]?|confirmed[:!]?|invitation[:!]?|invite[:!]?|reminder[:!]?|your\s+(?:ticket|tickets|registration|spot|place|invitation|order)\s+(?:for|to|is\s+confirmed\s+for)|welcome\s+to|see\s+you\s+at|registration\s+confirmed[:!]?\s*(?:for)?|order\s+confirmed[:!]?\s*(?:for)?)\s*/i,(match,inner:string|undefined)=>inner??'');
 title=title.replace(/\s+(?:is|has\s+been|was)\s+(?:approved|confirmed|accepted)[.!]?$/i,'');
 title=title.replace(/\s*[-|–—]\s*(?:luma|lu\.ma|eventbrite|meetup|partiful|tickets?|ticket\s+tailor|hopin|airmeet)\s*$/i,'');
 title=title.replace(/\s*[-–—:]\s*you'?re\s+in!?$/i,'').replace(/\s*[-–—:]?\s*\(?\s*(?:you'?re\s+in|accepted|acceptance|confirmed|confirmation|registration\s+confirmed|order\s+confirmed)\s*\)?!?$/i,'');
 return title.replace(/[\s:!.,-]+$/,'').trim();
}

type TextEvidence={title:string;date:string;start:string|null;end:string|null;zone:string|null;location:string|null};
/** Email text evidence anchored to a date: the date mention, the nearest time range, a labelled location. */
export function parseEventText(subject:string,content:string,anchor:{date:string|null;timeZone:string;now:number}):TextEvidence|null{
 const body=clean(content,48_000);
 const haystack=`${clean(subject,300)}\n${body}`;
 let date:string|null=anchor.date,index=-1;
 if(date){
  // The anchored date must be written in the email itself; a bare weekday or a different date is not evidence.
  const match=dateVariants(date).regex.exec(haystack);
  if(!match)return null;
  index=match.index;
 }
 else{
  const found=genericDates(haystack,anchor.now,anchor.timeZone);
  const distinct=[...new Set(found.map(item=>item.date))];
  if(distinct.length!==1)return null;
  date=distinct[0];index=found[0].index;
 }
 const window=haystack.slice(Math.max(0,index-200),index+320);
 const inWindow=parseTimeRange(window);
 const range=inWindow??parseTimeRange(/(?:^|\n)\s*(?:time|when|hours)\s*(?:[:\-–]\s*|\n\s*)([^\n]{3,120})/i.exec(haystack)?.[1]||'');
 const afterTime=inWindow?window.slice(inWindow.index+inWindow.length,inWindow.index+inWindow.length+160):'';
 const location=LOCATION_LINE.exec(haystack)?.[1]||LOCATION_AFTER.exec(afterTime)?.[1]||null;
 const title=cleanSubjectTitle(subject);
 if(!title)return null;
 return {title,date,start:range?.start??null,end:range?.end??null,zone:range?.zone??null,location:location?clean(stripUrls(location),300)||null:null};
}

function registrationText(subject:string,body:string){
 const currentBody=body.split(/(?:^|\r?\n)[ \t]*(?:>|On [^\r\n]{1,400} wrote:|[- ]{2,}Original Message[- ]{2,})/i,1)[0];
 return `${subject}\n${currentBody}`.replace(/’/g,"'");
}

function lumaRegistrationEvent(document:SourceDocument,state:'pending'|'approved'):string|null{
 const metadata=document.metadata;
 if(metadata?.authenticatedLumaRegistration!==true||metadata?.calendarPartsIncomplete!==false||typeof metadata.learningBody!=='string')return null;
 const prefix=`registration ${state==='pending'?'pending approval':'approved'} for `;
 if(!document.title.toLowerCase().startsWith(prefix))return null;
 return lumaReceiptEventPath(document,state==='approved');
}

function lumaReceiptEventPath(document:SourceDocument, preferInvite: boolean): string|null {
 const metadata = document.metadata;
 // The provider-generated invite can identify the event even if the host
 // prepended a custom note to the body. Conflicting invite links fail closed.
 if(preferInvite&&Array.isArray(metadata?.calendarParts)){
  const paths=new Set(metadata.calendarParts.flatMap((part:unknown)=>typeof part==='string'
   ? (part.replace(/\r\n?/g,'\n').replace(/\n[ \t]/g,'').match(/^DESCRIPTION(?:;[^:\n]*)?:[^\n]*$/gim)??[])
    .flatMap(line=>[...unescapeIcs(line).matchAll(new RegExp(LUMA_EVENT_LINK.source,'gi'))].map(match=>match[1]?.toLowerCase()).filter(Boolean))
   : []));
  if(paths.size===1)return paths.values().next().value??null;
  if(paths.size>1)return null;
 }
 const body=typeof metadata?.learningBody==='string'?metadata.learningBody:'';
 // The first event link in the unquoted provider message identifies the
 // registration. Never follow a join, guest ticket, or tracking URL.
 const first=LUMA_EVENT_LINK.exec(registrationText('',body))?.[1]?.toLowerCase();
 return first&&first!=='join'&&first!=='ticket'&&first!=='calendar'?first:null;
}

export type LumaSignupReceipt = { id:string; title:string; at:number; status:'waiting'|'confirmed'|'declined'|'cancelled' };

/** A provider notice for exactly one requested event path after the handoff. */
export function readLumaSignupReceipt(document:SourceDocument, slug:string, reviewedAt:number):LumaSignupReceipt|null {
 const metadata=document.metadata;
 const id=metadata?.messageId;
 const at=Date.parse(document.updatedAt??'');
 if(metadata?.authenticatedLumaRegistration!==true||metadata.calendarPartsIncomplete!==false||metadata.partial===true
  ||!Array.isArray(metadata.labels)||metadata.labels.some((label:unknown)=>['SPAM','TRASH','SENT','DRAFT'].includes(String(label)))
  ||typeof id!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(id)||!Number.isFinite(at)||at<=reviewedAt)return null;
 const subject=clean(document.title,200);
 const approved=/^registration (?:approved|confirmed) for (.+)$/i.exec(subject);
 const waiting=/^(?:registration pending approval for|waitlisted for|on the waitlist for) (.+)$/i.exec(subject);
 const declined=/^registration (?:declined|not approved) for (.+)$/i.exec(subject);
 const cancelled=/^registration cancel(?:l)?ed for (.+)$/i.exec(subject);
 const candidate=approved??waiting??declined??cancelled;
 if(!candidate||!candidate[1]?.trim()||lumaReceiptEventPath(document,!!approved)!==slug)return null;
 if(approved){
  const invites=(Array.isArray(metadata.calendarParts)?metadata.calendarParts:[]).flatMap((part:unknown)=>typeof part==='string'?parseIcsEvents(part,'UTC'):[]);
  if(invites.length!==1||invites[0]!.cancelled||!invites[0]!.uid||invites[0]!.start===null||invites[0]!.end===null
    ||invites[0]!.end<=invites[0]!.start||!invites[0]!.title||!titlesAgree(candidate[1],invites[0]!.title!))return null;
 }
 return {id,title:candidate[1].trim(),at,status:approved?'confirmed':waiting?'waiting':declined?'declined':'cancelled'};
}

/** An application acknowledgement can contain dates or an ICS without establishing attendance. */
export function hasPendingRegistration(subject:string,body:string):boolean{
 const text=registrationText(subject,body);
 return UNCONFIRMED_REGISTRATION.test(text)||(PENDING_REGISTRATION.test(text)&&!CONFIRMED_REGISTRATION.test(text));
}

export type EmailEvidenceRead=
 |{evidence:EmailEvidence|null;reason:'ok'|'none'|'cancelled'|'conflict'|'irrelevant'}
 |{evidence:null;reason:'pending';event:{title:string;uid:string|null}};
/** Requested-name relevance: every owner term (or alias) appears in the message, at least one in its title/subject. */
export function evidenceMatchesRequest(evidence:Pick<EmailEvidence,'title'|'subject'>,body:string,event:OutsideEvent):boolean{
 const head=`${evidence.title}\n${evidence.subject}`;
 if(event.quoted&&titleKey(head).includes(titleKey(event.name)))return true;
 const everywhere=tokens(`${head}\n${body}`);
 const hit=(term:string,pool:string[])=>(EXPANSIONS[term]??[term]).map(option=>option.replace(/"/g,'')).some(option=>pool.some(token=>token===option||token.startsWith(option)));
 return event.terms.every(term=>hit(term,everywhere))&&titlesOverlap(head,event.terms);
}
/** One email → event evidence (ICS first, then text). Null when the message has no anchored event. */
export function parseEmailEvidence(document:SourceDocument,anchor:{date:string|null;timeZone:string;now:number}):EmailEvidence|null{
 return readEmailEvidence(document,anchor).evidence;
}
/** Detailed read: cancellations and contradictory event data are reported, never resolved by guessing. */
export function readEmailEvidence(document:SourceDocument,anchor:{date:string|null;timeZone:string;now:number},request?:OutsideEvent):EmailEvidenceRead{
 const metadata=isRecord(document.metadata)?document.metadata as Data:{};
 const messageId=typeof metadata.messageId==='string'?metadata.messageId:document.id.replace(/^gmail:/,'');
 if(!/^[A-Za-z0-9_-]{1,200}$/.test(messageId))return {evidence:null,reason:'none'};
 const url=`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(messageId)}`;
 const subject=typeof document.title==='string'?document.title:'';
 const from=typeof metadata.from==='string'?clean(metadata.from,200):'';
 const parts=Array.isArray(metadata.calendarParts)?metadata.calendarParts.filter((part):part is string=>typeof part==='string'):[];
 const attachmentsRead=typeof metadata.attachmentsRead==='number'?metadata.attachmentsRead:0;
 const content=typeof document.content==='string'?document.content:'';
 const allIcs=parts.flatMap(part=>parseIcsEvents(part,anchor.timeZone)).filter(event=>event.start!==null&&(!anchor.date||event.date===anchor.date));
 const relevant=(evidence:EmailEvidence)=>!request||evidenceMatchesRequest(evidence,content,request);
 if(allIcs.some(event=>event.cancelled))return {evidence:null,reason:'cancelled'};
 if(metadata.authenticatedLumaRegistration===true&&!allIcs.length&&LUMA_INFORMATIONAL_SUBJECT.test(subject)){
  // Reminder and organizer-message templates can mention other people's approvals or waitlists.
  // They are not registration notices. An explicit cancellation for the requested event still matters.
  if(EXPLICIT_CANCELLATION.test(registrationText(subject,content))&&(!request||evidenceMatchesRequest({title:subject,subject},content,request)))return {evidence:null,reason:'cancelled'};
  return {evidence:null,reason:'irrelevant'};
 }
 if(hasPendingRegistration(subject,content)){
  const matchingIcs=allIcs.filter(event=>event.title&&(!request||evidenceMatchesRequest({title:event.title,subject},content,request)));
  const invite=matchingIcs.length===1?matchingIcs[0]:null;
  const title=invite?.title||cleanSubjectTitle(subject.replace(/^(?:re:\s*)*(?:application\s+(?:received|submitted|pending)|registration\s+pending\s+approval|wait[- ]?list(?:ed)?)\s*(?:[:–—-]|\bfor\b)\s*/i,''));
  if(request&&!evidenceMatchesRequest({title,subject},content,request))return {evidence:null,reason:'irrelevant'};
  return {evidence:null,reason:'pending',event:{title,uid:invite?.uid??null}};
 }
 if(allIcs.length){
  // Several different VEVENTs on the anchored day are contradictory evidence, never a silent first pick.
  const distinct=allIcs.filter((event,index,all)=>all.findIndex(other=>(other.uid&&other.uid===event.uid)||(titleKey(other.title||'')===titleKey(event.title||'')&&other.start===event.start&&other.end===event.end))===index);
  if(distinct.length>1)return {evidence:null,reason:'conflict'};
  const event=distinct[0];
  const text=parseEventText(subject,content,{...anchor,date:event.date});
  // Text that states a different time for the same day contradicts the ICS; do not draft from either.
  if(text?.start&&!event.allDay&&event.start!==null){const zone=text.zone&&validTimeZone(text.zone)?text.zone:anchor.timeZone;if(zonedTimeToUtc(text.date,text.start,zone)!==event.start)return {evidence:null,reason:'conflict'};}
  const evidence:EmailEvidence={messageId,url,subject,from,title:event.title||text?.title||cleanSubjectTitle(subject),date:event.date!,start:event.start,end:event.end,allDay:event.allDay,timeZone:anchor.timeZone,location:event.location??text?.location??null,uid:event.uid,hasIcs:true,attachmentsRead};
  return relevant(evidence)?{evidence,reason:'ok'}:{evidence:null,reason:'irrelevant'};
 }
 if(/\b(?:cancelled|canceled|has\s+been\s+cancelled|is\s+cancelled|event\s+cancelled)\b/i.test(`${subject}\n${content.slice(0,600)}`))return {evidence:null,reason:'cancelled'};
 if(!ACCEPT_WORDS.test(`${subject}\n${content}`))return {evidence:null,reason:'none'};
 const text=parseEventText(subject,content,anchor);
 if(!text)return {evidence:null,reason:'none'};
 const zone=text.zone&&validTimeZone(text.zone)?text.zone:anchor.timeZone;
 const start=text.start?zonedTimeToUtc(text.date,text.start,zone):null;
 let end=text.end?zonedTimeToUtc(text.date,text.end,zone):null;
 if(start!==null&&end!==null&&end<=start)end=null;
 const evidence:EmailEvidence={messageId,url,subject,from,title:text.title,date:text.date,start,end,allDay:false,timeZone:anchor.timeZone,location:text.location,uid:null,hasIcs:false,attachmentsRead};
 return relevant(evidence)?{evidence,reason:'ok'}:{evidence:null,reason:'irrelevant'};
}

// ------------------------------------------------------------- Gmail search

export type EvidenceSearchOptions={token?:()=>Promise<string>;createClient?:(token:string,timeoutMs:number)=>Pick<GoogleClient,'listGmailWithCalendarParts'>;now?:()=>number;onConnectionGuard?:(guard:GoogleConnectionGuard)=>void};
const connectionIdentity=(value:Record<string,unknown>)=>value.googleConnectionId??value.googleRefreshToken??value.googleAccessToken;
export function sameGuard(left:GoogleConnectionGuard|undefined,right:GoogleConnectionGuard|undefined){return !left||!right||(left.field===right.field&&left.value===right.value);}
function connectionGuardOf(current:Record<string,unknown>):GoogleConnectionGuard{
 return current.googleRefreshToken?{field:'googleRefreshToken',value:String(current.googleRefreshToken)}:{field:'googleAccessToken',value:String(current.googleAccessToken||'')};
}
/**
 * Bounded confirmation search on the connected Gmail account (no saved source
 * required). Returns parsed evidence only; message text is never persisted.
 */
export async function searchEventEvidence(owner:string,event:OutsideEvent,anchor:{date:string|null;timeZone:string},options:EvidenceSearchOptions={}):Promise<EvidenceSearch>{
 const now=options.now??Date.now;
 const started=now();
 const current=await settings(owner).catch(()=>null);
 const scopes=Array.isArray(current?.googleScopes)?current!.googleScopes as unknown[]:[];
 const none=(status:'skipped'|'unavailable',detail:string):EvidenceSearch=>({status,messages:[],pending:[],detail,conflicts:0,cancelled:0});
 if(!options.token&&(!current?.googleAccessToken||!scopes.includes(GMAIL_READ_SCOPE)))return none('skipped','Gmail is not connected with read access, so no email evidence was checked.');
 assertOperation('gmail.read',{kind:'read',provider:'gmail'});
 const queries=evidenceQueries(event);
 if(!queries.length)return none('skipped','The event name had no searchable terms.');
 let token:string;
 try{token=await deadline((options.token??(()=>googleToken(owner)))(),SEARCH_TIMEOUT_MS);}
 catch(error){
  if(error instanceof HttpError&&(error.status===401||error.status===409))return none('unavailable','Gmail access needs reconnecting, so the acceptance email could not be checked.');
  return none('unavailable','Gmail could not be reached just now, so the acceptance email could not be checked.');
 }
 // The same Google account must hold before the token, after it, and after the read; otherwise nothing read is trusted.
 const afterToken=current?await settings(owner).catch(()=>null):null;
 if(current&&(!afterToken||connectionIdentity(current)!==connectionIdentity(afterToken)))return none('unavailable','The Google connection changed during the Gmail check, so the acceptance email could not be confirmed.');
 const guard=afterToken?connectionGuardOf(afterToken):undefined;
 const timeoutMs=Math.max(1000,Math.min(10_000,SEARCH_TIMEOUT_MS-(now()-started)));
 const client=(options.createClient??((accessToken:string,ms:number)=>new GoogleClient(accessToken,{maxContentChars:24_000,timeoutMs:ms})))(token,timeoutMs);
 const messages:EmailEvidence[]=[];
 const seen=new Set<string>();
 const pendingObservations=new Map<string,{ref:EvidenceRef;threadId:string|null;at:number;event:Pick<EmailEvidence,'title'|'uid'>;lumaEvent:string|null}>();
 const confirmedByThread=new Map<string,Array<{at:number;event:EmailEvidence}>>();
 const confirmedByLumaEvent=new Map<string,Array<{at:number;event:EmailEvidence}>>();
 const confirmedAt=new Map<string,number>();
 const lumaCancellations=new Map<string,{at:number;ref:EvidenceRef}>();
 let usedQuery:string|undefined,conflicts=0,cancelled=0;
 const cancelledUids=new Set<string>();
 for(const query of queries){
  const remaining=SEARCH_TIMEOUT_MS-(now()-started);
  if(remaining<=0)return none('unavailable','The Gmail check timed out, so the acceptance email could not be confirmed.');
  let documents:SourceDocument[];
  try{documents=await deadline(client.listGmailWithCalendarParts(query,MAX_MESSAGES),remaining);}
  catch(error){
   if(error instanceof ProviderApiError&&(error.status===401||error.status===403))return none('unavailable','Gmail access needs reconnecting, so the acceptance email could not be checked.');
   return none('unavailable',error instanceof Error&&error.message==='deadline'?'The Gmail check timed out, so the acceptance email could not be confirmed.':'Gmail could not be read just now, so the acceptance email could not be checked.');
  }
  usedQuery=query;
  for(const document of documents.slice(0,MAX_MESSAGES)){
   const read=readEmailEvidence(document,{date:anchor.date,timeZone:anchor.timeZone,now:now()},event);
   const metadata=isRecord(document.metadata)?document.metadata as Data:{};
   const threadId=typeof metadata.threadId==='string'&&metadata.threadId?metadata.threadId:null;
   const at=Date.parse(document.updatedAt??'');
   const exactRef=():EvidenceRef=>{
    const id=typeof metadata.messageId==='string'?metadata.messageId:document.id.replace(/^gmail:/,'');
    return {kind:'gmail',id,url:`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}`,title:clean(document.title,200)||'Registration email'};
   };
   if(read.reason==='pending'){
    const ref=exactRef();
    pendingObservations.set(ref.id,{ref,threadId,at,event:read.event,lumaEvent:lumaRegistrationEvent(document,'pending')});
    continue;
   }
   if(read.reason==='cancelled'){
    cancelled++;
    const parts=Array.isArray(metadata.calendarParts)?metadata.calendarParts.filter((part):part is string=>typeof part==='string'):[];
    for(const part of parts)for(const item of parseIcsEvents(part,anchor.timeZone))if(item.uid)cancelledUids.add(item.uid);
    const title=metadata.authenticatedLumaRegistration===true?LUMA_CANCELLATION_TITLE.exec(document.title)?.[1]:undefined;
    const cancellationTime=Number.isFinite(at)?at:Infinity;
    if(title&&titlesAgree(title,event.name)){
     const key=titleKey(title);
     if(cancellationTime>=(lumaCancellations.get(key)?.at??-Infinity))lumaCancellations.set(key,{at:cancellationTime,ref:exactRef()});
    }
    continue;
   }
   if(read.reason==='conflict'){conflicts++;continue;}
   if(!read.evidence)continue;
   const evidence=read.evidence;
   confirmedAt.set(evidence.messageId,Number.isFinite(at)?at:-Infinity);
   const lumaEvent=evidence.hasIcs&&evidence.uid&&evidence.end!==null?lumaRegistrationEvent(document,'approved'):null;
   if(lumaEvent&&Number.isFinite(at)){
    const confirmations=confirmedByLumaEvent.get(lumaEvent)??[];
    confirmations.push({at,event:evidence});
    confirmedByLumaEvent.set(lumaEvent,confirmations);
   }
   if(threadId&&Number.isFinite(at)&&CONFIRMED_REGISTRATION.test(registrationText(evidence.subject,document.content??''))){
    const confirmations=confirmedByThread.get(threadId)??[];
    confirmations.push({at,event:evidence});
    confirmedByThread.set(threadId,confirmations);
   }
   const key=evidence.uid?`uid:${evidence.uid}`:`${titleKey(evidence.title)}|${evidence.date}|${evidence.start??''}|${evidence.end??''}`;
   if(seen.has(key))continue;
   seen.add(key);messages.push(evidence);
  }
  if(messages.length||conflicts)break;
 }
 const isLumaCancelled=(item:EmailEvidence)=>{
  const cancellation=lumaCancellations.get(titleKey(item.title));
  return !!cancellation&&cancellation.at>=(confirmedAt.get(item.messageId)??-Infinity);
 };
 const live=messages.filter(item=>(!item.uid||!cancelledUids.has(item.uid))&&!isLumaCancelled(item));
 if(live.length<messages.length)cancelled+=messages.length-live.length;
 const pending=[...pendingObservations.values()].filter(item=>{
  const isLaterMatching=({at,event}:{at:number;event:EmailEvidence})=>at>item.at&&(!event.uid||!item.event.uid||event.uid===item.event.uid)&&titlesAgree(event.title,item.event.title);
  if(item.threadId&&confirmedByThread.get(item.threadId)?.some(isLaterMatching))return false;
  // The registration provider can send an approval in its own Gmail thread. A later verified
  // approval for the same event link and exact title supersedes the earlier pending notice.
  return !item.lumaEvent||!confirmedByLumaEvent.get(item.lumaEvent)?.some(isLaterMatching);
 }).map(item=>item.ref);
 const afterRead=current?await settings(owner).catch(()=>null):null;
 if(current&&(!afterRead||connectionIdentity(current)!==connectionIdentity(afterRead)))return none('unavailable','The Google connection changed during the Gmail check, so the acceptance email could not be confirmed.');
 if(guard)options.onConnectionGuard?.(guard);
 return {status:'searched',messages:live,pending,detail:live.length?`Checked the connected Gmail account for the acceptance email (${live.length} match${live.length===1?'':'es'}).`:conflicts?'The matching email carries contradictory event details, so Oron did not draft from it.':cancelled?'The only matching email is a cancellation.':'No matching acceptance email was found in the connected Gmail account.',query:usedQuery,conflicts,cancelled,guard,...(!live.length&&lumaCancellations.size?{registrationCancellations:[...lumaCancellations.values()].map(item=>item.ref)}:{})};
}

// ------------------------------------------------------ Calendar duplicate read

async function boundedJson(response:Response):Promise<Record<string,unknown>>{
 if(!response.body)throw new Error('empty calendar response');
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_RESPONSE_BYTES)throw new Error('calendar response too large');chunks.push(value);}}
 catch(error){await reader.cancel().catch(()=>undefined);throw error;}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const value:unknown=JSON.parse(new TextDecoder().decode(bytes));
 if(!isRecord(value))throw new Error('invalid calendar response');
 return value;
}
const isSelfDeclined=(attendees:unknown)=>Array.isArray(attendees)&&attendees.some(item=>isRecord(item)&&item.self===true&&item.responseStatus==='declined');
function eventUrl(value:unknown,id:string){
 if(typeof value==='string'){try{const url=new URL(value);if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&(url.hostname==='calendar.google.com'||url.hostname==='www.google.com'&&url.pathname==='/calendar/event'))return url.href;}catch{/* fall through */}}
 return 'https://calendar.google.com/calendar/u/0/r/eventedit/'+encodeURIComponent(id);
}
/** Confirmation-grade title agreement: normalized exact equality, or equality after the known confirmation-subject
 * aliases ("Registration approved for X", "You're in! X") are stripped. Containment and token overlap are never
 * confirmation ("London Tech Meetup" vs "London Tech Meetup Afterparty"); callers treat them as ambiguity only. */
export function titlesAgree(left:string,right:string,_terms:string[]=[]):boolean{
 const a=titleKey(left),b=titleKey(right);
 if(!a||!b)return false;
 if(a===b)return true;
 const aliasA=titleKey(cleanSubjectTitle(left)),aliasB=titleKey(cleanSubjectTitle(right));
 return !!aliasA&&!!aliasB&&aliasA===aliasB;
}
/** Venue agreement when both sides state one: the shorter normalized venue must appear in the longer. */
export function venuesAgree(left:string|null|undefined,right:string|null|undefined):boolean|null{
 const a=titleKey(left||''),b=titleKey(right||'');
 if(!a||!b)return null;
 const shorter=a.length<=b.length?a:b,longer=a.length<=b.length?b:a;
 const head=shorter.split(' ').slice(0,3).join(' ');
 return longer.includes(shorter)||(head.length>=5&&longer.includes(head));
}
/** Weak overlap: at least one owner term (or expansion) appears in the title; enough to ask, never to confirm. */
export function titlesOverlap(title:string,terms:string[]):boolean{
 const inTitle=tokens(title);
 return inTitle.length>0&&terms.some(term=>{const key=titleKey(term);return (EXPANSIONS[key]??[key]).map(option=>titleKey(option)).some(option=>inTitle.some(token=>token===option||token.startsWith(option)));});
}
function titlesPlausiblyRelated(left:string,right:string):boolean{
 const a=new Set(tokens(left)),b=new Set(tokens(right));
 if(!a.size||!b.size)return false;
 let shared=0;for(const token of a)if(b.has(token))shared++;
 return shared>=2&&shared/(a.size+b.size-shared)>=0.4;
}
export type InviteTarget={calendarIds:string[];date:string;timeZone:string;title:string|null;terms?:string[];start?:number|null;end?:number|null;uid?:string|null;location?:string|null;/** Explicit owner title/time: a UID match with different details is a question, not completion. */explicitTitle?:boolean;explicitTime?:boolean};
export type InviteLookupOptions={fetcher?:typeof fetch;token?:()=>Promise<string>;onConnectionGuard?:(guard:GoogleConnectionGuard)=>void};
/**
 * Live, bounded read of the anchored day on primary plus connected calendars.
 * Identity (iCalUID) and exact interval + agreeing title count as a match;
 * cancelled, self-declined or merely similar events never confirm anything.
 */
export async function findExistingInvite(owner:string,target:InviteTarget,options:InviteLookupOptions={}):Promise<InviteLookup>{
 const calendars=[...new Set(target.calendarIds.filter(id=>typeof id==='string'&&id.length>0&&id.length<=200&&!/[\r\n\0]/.test(id)))];
 if(!calendars.length)return {status:'unavailable',reason:'no calendar is connected',events:[]};
 const before=options.token?null:await settings(owner).catch(()=>null);
 if(!options.token&&!before?.googleAccessToken)return {status:'unavailable',reason:'Google Calendar is not connected',events:[]};
 let token:string;
 try{token=await (options.token??(()=>googleToken(owner)))();}
 catch(error){return {status:'unavailable',reason:error instanceof Error&&/reconnect|expired|revoked/i.test(error.message)?'Google access needs reconnecting':'Google access could not be refreshed',events:[]};}
 const initial=options.token?null:await settings(owner).catch(()=>null);
 const identity=(value:Record<string,unknown>)=>value.googleConnectionId??value.googleRefreshToken??value.googleAccessToken;
 if(before&&(!initial||identity(before)!==identity(initial)))return {status:'unavailable',reason:'the Google connection changed during the check',events:[]};
 if(initial)options.onConnectionGuard?.(connectionGuardOf(initial));
 const fetcher=options.fetcher??fetch;
 const dayStart=zonedTimeToUtc(target.date,'00:00',target.timeZone);
 const dayEnd=Math.max(zonedTimeToUtc(addLocalDays(target.date,1),'00:00',target.timeZone),target.end??0);
 const signal=AbortSignal.timeout(CALENDAR_TIMEOUT_MS);
 const events:ExistingInvite[]=[];
 for(const calendarId of calendars){
  let pageToken:string|undefined;
  for(let page=0;;page++){
   if(page>=MAX_PAGES)return {status:'unavailable',reason:'the calendar has more events that day than one check can read',events:[]};
   const url=new URL('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events');
   url.search=new URLSearchParams({timeMin:new Date(dayStart).toISOString(),timeMax:new Date(dayEnd).toISOString(),singleEvents:'true',orderBy:'startTime',maxResults:'250',timeZone:target.timeZone,fields:'nextPageToken,items(id,status,summary,start,end,location,iCalUID,eventType,htmlLink,attendees(self,responseStatus))',...(pageToken?{pageToken}:{})}).toString();
   let response:Response;
   try{response=await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal});}
   catch{return {status:'unavailable',reason:'Google Calendar did not respond in time',events:[]};}
   if(response.status===401||response.status===403)return {status:'unavailable',reason:'Google denied read access to the calendar',events:[]};
   if(!response.ok)return {status:'unavailable',reason:'Google Calendar returned an error',events:[]};
   let result:Record<string,unknown>;
   try{result=await boundedJson(response);}catch{return {status:'unavailable',reason:'the calendar response could not be read completely',events:[]};}
   if(!Array.isArray(result.items))return {status:'unavailable',reason:'the calendar returned an invalid event list',events:[]};
   for(const item of result.items){
    if(!isRecord(item)||typeof item.id!=='string'||!/^[a-zA-Z0-9_@.-]{1,1024}$/.test(item.id))continue;
    if(item.status==='cancelled'||isSelfDeclined(item.attendees))continue;
    const start=isRecord(item.start)?item.start:{},end=isRecord(item.end)?item.end:{};
    let startMs:number,endMs:number,allDay=false;
    if(typeof start.date==='string'&&typeof end.date==='string'){if(!/^\d{4}-\d{2}-\d{2}$/.test(start.date)||!/^\d{4}-\d{2}-\d{2}$/.test(end.date))continue;startMs=zonedTimeToUtc(start.date,'00:00',target.timeZone);endMs=zonedTimeToUtc(end.date,'00:00',target.timeZone);allDay=true;}
    else{startMs=typeof start.dateTime==='string'?Date.parse(start.dateTime):NaN;endMs=typeof end.dateTime==='string'?Date.parse(end.dateTime):NaN;if(!Number.isFinite(startMs)||!Number.isFinite(endMs))continue;}
    const summary=typeof item.summary==='string'?item.summary:'';
    const iCalUID=typeof item.iCalUID==='string'?item.iCalUID:null;
    const base={id:item.id,calendarId,title:summary,start:startMs,end:endMs,allDay,location:typeof item.location==='string'?item.location:'',url:eventUrl(item.htmlLink,item.id),iCalUID,eventType:typeof item.eventType==='string'?item.eventType:'default'};
    const sameInterval=typeof target.start==='number'&&typeof target.end==='number'&&startMs===target.start&&endMs===target.end;
    const occurrenceDate=localDateTime(startMs,target.timeZone).date;
    if(target.uid&&iCalUID&&iCalUID===target.uid){
     // Same provider identity on the anchored occurrence; an explicit owner time or title that disagrees is a question, not completion.
     const timeDisagrees=target.explicitTime&&typeof target.start==='number'&&!sameInterval;
     const titleDisagrees=target.explicitTitle&&!!target.title&&!titlesAgree(summary,target.title);
     events.push({...base,level:occurrenceDate===target.date&&!timeDisagrees&&!titleDisagrees?'identity':'similar'});continue;
    }
    const agree=target.title?titlesAgree(summary,target.title,target.terms):false;
    if(!agree){
     const overlap=!!target.terms?.length&&titlesOverlap(summary,target.terms);
     // For an explicit meeting title and time, a single generic word (or the owner's name) elsewhere that day
     // is not a duplicate candidate. Keep same-slot overlap conservative and retain near-title checks for moved copies.
     const plausible=target.explicitTitle&&target.title?titlesPlausiblyRelated(summary,target.title):overlap;
     if(overlap&&(!target.explicitTitle||sameInterval||plausible))events.push({...base,level:'similar'});
     continue;
    }
    const venue=venuesAgree(base.location,target.location);
    events.push({...base,level:sameInterval&&venue!==false?'exact':'similar'});
   }
   if(result.nextPageToken===undefined||result.nextPageToken===null||result.nextPageToken==='')break;
   if(typeof result.nextPageToken!=='string'||result.nextPageToken.length>2000)return {status:'unavailable',reason:'the calendar returned an invalid continuation',events:[]};
   pageToken=result.nextPageToken;
  }
 }
 if(initial){const afterRead=await settings(owner).catch(()=>null);if(!afterRead||identity(initial)!==identity(afterRead))return {status:'unavailable',reason:'the Google connection changed during the check',events:[]};}
 const identityMatches=events.filter(event=>event.level==='identity'),exactMatches=events.filter(event=>event.level==='exact');
 if(identityMatches.length===1)return {status:'match',event:identityMatches[0],events};
 if(identityMatches.length>1)return {status:'ambiguous',events};
 if(exactMatches.length===1)return {status:'match',event:exactMatches[0],events};
 if(exactMatches.length>1)return {status:'ambiguous',events};
 if(events.length)return {status:'ambiguous',events};
 return {status:'none',events};
}

// ------------------------------------------------------------------ Identity

async function sha256(value:string){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');}
/** Owner-scoped canonical identity for any calendar create: normalized title + exact interval + target calendar (the ICS UID is lookup evidence only). */
export async function eventIdentity(owner:string,input:{uid?:string|null;title:string;start:string;end:string;calendarId:string;calendars:string[];allDay?:boolean;timeZone?:string}):Promise<EventIdentity>{
 const calendars=[...new Set([input.calendarId,...input.calendars])];
 const allDay=input.allDay===true;
 const start=allDay?input.start:new Date(input.start).toISOString(),end=allDay?input.end:new Date(input.end).toISOString();
 // One canonical key for evidence-backed, ordinary and legacy creates of the same event: owner + target calendar +
 // normalized title + exact interval (or all-day dates). The ICS UID is kept as lookup evidence, never as the key,
 // so an evidence draft and an ordinary draft of the same event share one reservation row.
 const key=await sha256(JSON.stringify({v:3,owner,title:titleKey(input.title),start,end,allDay,calendarId:input.calendarId}));
 return input.uid?{key,source:'ics-uid',uid:input.uid,calendars}:{key,source:'title-interval',calendars};
}
export function reservationId(owner:string,identityKey:string){return `calendar-reservation:${owner}:${identityKey}`;}

// ----------------------------------------------------------------- Preflight

export type PreflightInput={owner:string;event:OutsideEvent;anchorDate:string|null;timeZone:string;calendarIds:string[];now:number;user:{title:string|null;location:string|null;slot:{start:number;end:number}|null};options?:{gmail?:EvidenceSearchOptions;calendar?:InviteLookupOptions}};
export type PreflightDraft={title:string;start:number;end:number;timeZone:string;location:string;calendarId:string;allDay:boolean;date:string;/** Exclusive end date for all-day events (multi-day ICS DTEND preserved). */endDate:string};
export type PreflightResult=
 |{kind:'existing';event:ExistingInvite;evidence:EmailEvidence|null;refs:EvidenceRef[];guard?:GoogleConnectionGuard}
 |{kind:'evidence';evidence:EmailEvidence;draft:PreflightDraft;refs:EvidenceRef[];overrides:string[];guard?:GoogleConnectionGuard}
 |{kind:'pending_registration';question:string;refs:EvidenceRef[];guard?:GoogleConnectionGuard}
 |{kind:'ambiguous';question:string;known:{title:string|null;location:string|null;date:string|null};refs:EvidenceRef[];guard?:GoogleConnectionGuard}
 |{kind:'unavailable';detail:string;known:{title:string|null;location:string|null;date:string|null};refs:EvidenceRef[];guard?:GoogleConnectionGuard}
 |{kind:'none';detail:string;guard?:GoogleConnectionGuard};

export function formatInterval(start:number,end:number,timeZone:string,allDay=false){
 const from=localDateTime(start,timeZone),to=localDateTime(end,timeZone);
 if(allDay)return `${shortDate(from.date)} (all day)`;
 const clock=(time:string)=>{const [h,m]=time.split(':').map(Number);const hour=h%12||12;return `${hour}${m?':'+pad(m):''}${h<12?'am':'pm'}`;};
 return `${shortDate(from.date)}, ${clock(from.time)} to ${clock(to.time)}${to.date!==from.date?` (${shortDate(to.date)})`:''}`;
}
const gmailRef=(evidence:EmailEvidence):EvidenceRef=>({kind:'gmail',id:evidence.messageId,url:evidence.url,title:evidence.subject||'Acceptance email'});
const calendarRef=(event:ExistingInvite):EvidenceRef=>({kind:'calendar',id:event.id,url:event.url,title:event.title||'Existing calendar event'});

/** Gmail evidence, then the live duplicate lookup, then a typed verdict. Never writes. */
export async function runCalendarEvidencePreflight(input:PreflightInput):Promise<PreflightResult>{
 const {owner,event,timeZone}=input;
 // One Google account guard spans the Gmail read, the Calendar read and the draft save.
 let guard:GoogleConnectionGuard|undefined,guardConflict=false;
 const keep=(next:GoogleConnectionGuard)=>{if(guard&&!sameGuard(guard,next))guardConflict=true;guard=guard??next;};
 const gmailOptions:EvidenceSearchOptions={...input.options?.gmail,onConnectionGuard:next=>{keep(next);input.options?.gmail?.onConnectionGuard?.(next);}};
 const calendarOptions:InviteLookupOptions={...input.options?.calendar,onConnectionGuard:next=>{keep(next);input.options?.calendar?.onConnectionGuard?.(next);}};
 const gmail=await searchEventEvidence(owner,event,{date:input.anchorDate,timeZone},gmailOptions);
 const knownNow={title:input.user.title,location:input.user.location,date:input.anchorDate};
 if(guardConflict)return {kind:'unavailable',detail:'The Google connection changed while Oron was checking the email',known:knownNow,refs:[]};
 if(gmail.registrationCancellations?.length)return {kind:'ambiguous',question:'Gmail says this event was cancelled. I haven’t drafted anything',known:knownNow,refs:gmail.registrationCancellations.slice(0,3),guard};
 const pendingRegistration=():PreflightResult=>({kind:'pending_registration',question:'The matching Gmail message says your registration is still pending. Ask me to check again after you receive a confirmation email.',refs:gmail.pending.slice(0,3),guard});
 // Distinct confirmation candidates. Contradictory (conflicts) or several distinct emails are "unresolved": they are
 // never silently treated as approval to create, but the live Calendar is still read first so a unique matching
 // invitation can settle the question without asking the owner.
 const candidates=gmail.status==='searched'&&!gmail.pending.length?gmail.messages.filter((item,index,all)=>all.findIndex(other=>titleKey(other.title)===titleKey(item.title)&&other.start===item.start&&other.end===item.end)===index):[];
 const unresolvedEmails=gmail.status==='searched'&&!gmail.pending.length&&(gmail.conflicts>0||candidates.length>1);
 const evidence:EmailEvidence|null=!unresolvedEmails&&candidates.length===1?candidates[0]:null;
 const emailQuestion=()=>gmail.conflicts>0&&candidates.length<=1
  ?`The email I found for ${event.name} gives conflicting event details, so I can’t draft from it. What are the exact date, start and end times?`
  :`I found more than one email that could be it: ${candidates.slice(0,3).map(item=>`${item.title}${item.start!==null&&item.end!==null?` (${formatInterval(item.start,item.end,timeZone,item.allDay)})`:''}`).join('; ')}. Which one should I use?`;
 const title=input.user.title??evidence?.title??null;
 // The owner's anchor or the unique email fixes the date. Several candidate emails only give a bounded search window
 // (their distinct dates, at most three); no candidate date is ever persisted as the owner's anchor.
 const distinctDates=[...new Set(candidates.map(item=>item.date))];
 const candidateDates=distinctDates.slice(0,3);
 // Bounded read: with more candidate dates than one check reads, no 'unique existing' claim is possible; ask instead.
 const dateCoverageIncomplete=!input.anchorDate&&!evidence&&distinctDates.length>candidateDates.length;
 const date=input.anchorDate??evidence?.date??null;
 const windowDates=date?[date]:unresolvedEmails?candidateDates:[];
 const slot=input.user.slot??(evidence&&evidence.start!==null&&evidence.end!==null?{start:evidence.start,end:evidence.end}:null);
 const location=input.user.location??evidence?.location??null;
 const known={title,location,date};
 const refs=evidence?[gmailRef(evidence)]:candidates.slice(0,3).map(gmailRef);
 if(!windowDates.length){
  if(gmail.pending.length)return pendingRegistration();
  if(unresolvedEmails)return {kind:'ambiguous',question:emailQuestion(),known,refs,guard};
  if(gmail.status==='unavailable')return {kind:'unavailable',detail:gmail.detail,known,refs};
  return {kind:'none',detail:gmail.detail};
 }
 const allDay=!input.user.slot&&!!evidence?.allDay;
 const target=(day:string):InviteTarget=>({calendarIds:input.calendarIds,date:day,timeZone,title,terms:event.terms,start:slot?.start??null,end:slot?.end??null,uid:evidence?.uid??null,location,explicitTitle:!!input.user.title,explicitTime:!!input.user.slot});
 // One bounded live read per window date (in parallel, so one timeout bounds the whole check).
 const lookups=await Promise.all(windowDates.map(day=>findExistingInvite(owner,target(day),calendarOptions)));
 const lookup:InviteLookup=lookups.length===1?lookups[0]:lookups.some(item=>item.status==='unavailable')?{status:'unavailable',reason:lookups.find(item=>item.status==='unavailable')!.reason,events:[]}:{status:lookups.some(item=>item.events.length)?'ambiguous':'none',events:lookups.flatMap(item=>item.events)};
 if(guardConflict)return {kind:'unavailable',detail:'The Google connection changed while Oron was checking your calendar',known,refs};
 if(lookup.status==='unavailable')return {kind:'unavailable',detail:`I couldn’t read your calendar to check for an existing copy (${lookup.reason})`,known,refs,guard};
 if(unresolvedEmails){
  // Exactly one candidate email matching exactly one existing invitation settles it: the same ICS UID on the same
  // occurrence date, or the exact interval with an equal title. Explicit owner fields (time, title, venue) must
  // agree with that invitation too; otherwise the owner is asked and the known fields are kept.
  const occurrence=(item:ExistingInvite)=>item.allDay?localDateTime(item.start,timeZone).date:localDateTime(item.start,timeZone).date;
  const matches=(candidate:EmailEvidence,item:ExistingInvite)=>(!!candidate.uid&&item.iCalUID===candidate.uid&&occurrence(item)===candidate.date)||(candidate.start!==null&&candidate.end!==null&&item.start===candidate.start&&item.end===candidate.end&&titlesAgree(item.title,candidate.title));
  const ownerAgrees=(item:ExistingInvite)=>(!input.user.slot||(item.start===input.user.slot.start&&item.end===input.user.slot.end))&&(!input.user.title||titlesAgree(item.title,input.user.title))&&(!input.user.location||venuesAgree(item.location,input.user.location)!==false);
  const settled=candidates.map(candidate=>({candidate,events:lookup.events.filter(item=>matches(candidate,item))})).filter(entry=>entry.events.length===1);
  if(settled.length===1&&gmail.conflicts===0&&!dateCoverageIncomplete&&ownerAgrees(settled[0].events[0]))return {kind:'existing',event:settled[0].events[0],evidence:settled[0].candidate,refs:[calendarRef(settled[0].events[0]),gmailRef(settled[0].candidate)],guard};
  if(settled.length===1&&gmail.conflicts===0&&!dateCoverageIncomplete){
   const found=settled[0].events[0];
   return {kind:'ambiguous',question:`Your calendar already has ${found.title||'(untitled)'} (${formatInterval(found.start,found.end,timeZone,found.allDay)}${found.location?`, ${found.location}`:''}), which differs from what you gave me. Is that the same event, or should I add a separate one?`,known,refs:[calendarRef(found),...refs],guard};
  }
  return {kind:'ambiguous',question:emailQuestion(),known,refs:[...lookup.events.slice(0,3).map(calendarRef),...refs],guard};
 }
 if(!date)return {kind:'none',detail:gmail.detail,guard};
 if(lookup.status==='match')return {kind:'existing',event:lookup.event,evidence,refs:[calendarRef(lookup.event),...refs],guard};
 if(gmail.pending.length)return pendingRegistration();
 if(lookup.status==='ambiguous'){
  const listed=lookup.events.slice(0,3).map(item=>`${item.title||'(untitled)'} (${formatInterval(item.start,item.end,timeZone,item.allDay)})`);
  const wanted=slot?` for ${formatInterval(slot.start,slot.end,timeZone,allDay)}`:'';
  return {kind:'ambiguous',question:`Your calendar already has ${listed.join(' and ')} on ${shortDate(date)}. Is that the same event, or should I add a separate one${wanted}?`,known,refs:[...lookup.events.slice(0,3).map(calendarRef),...refs],guard};
 }
 if(gmail.status==='unavailable')return {kind:'unavailable',detail:gmail.detail,known,refs,guard};
 if(!evidence)return {kind:'none',detail:gmail.detail,guard};
 if(!slot||!title)return {kind:'ambiguous',question:`Found the email for ${evidence.title}${evidence.location?` at ${evidence.location}`:''} on ${shortDate(date)}, but no exact times. What time does it start and end?`,known,refs,guard};
 const overrides:string[]=[];
 if(input.user.slot&&evidence.start!==null&&evidence.end!==null&&(evidence.start!==input.user.slot.start||evidence.end!==input.user.slot.end))overrides.push(`your time ${formatInterval(input.user.slot.start,input.user.slot.end,timeZone)} over the email’s ${formatInterval(evidence.start,evidence.end,timeZone,evidence.allDay)}`);
 if(input.user.title&&titleKey(input.user.title)!==titleKey(evidence.title))overrides.push(`your title “${input.user.title}”`);
 const endDate=allDay?localDateTime(slot.end,timeZone).date:addLocalDays(date,1);
 return {kind:'evidence',evidence,draft:{title,start:slot.start,end:slot.end,timeZone,location:location??'',calendarId:'primary',allDay,date,endDate},refs,overrides,guard};
}

/** Approve/execute-time duplicate recheck for evidence-backed drafts: identity or exact interval match blocks the write. */
export type DuplicateRecheckResult={status:'clear'}|{status:'existing';detail:string;event:{id:string;url:string;title:string}}|{status:'ambiguous';detail:string;candidates:{id:string;url:string;title:string}[]}|{status:'unavailable';detail:string};
export async function recheckCalendarDuplicate(owner:string,payload:{calendarId:string;title:string;start:string;end:string;timeZone:string;allDay?:boolean;location?:string},identity:EventIdentity,options:InviteLookupOptions={}):Promise<DuplicateRecheckResult>{
 const allDay=payload.allDay===true;
 const zone=validTimeZone(payload.timeZone)?payload.timeZone:'Europe/London';
 const start=allDay?zonedTimeToUtc(payload.start,'00:00',zone):Date.parse(payload.start),end=allDay?zonedTimeToUtc(payload.end,'00:00',zone):Date.parse(payload.end);
 if(!Number.isFinite(start)||!Number.isFinite(end))return {status:'unavailable',detail:'The event times could not be re-checked, so nothing was added.'};
 const date=allDay?payload.start:localDateTime(start,zone).date;
 const terms=[...new Set(tokens(titleKey(payload.title)))].filter(token=>token.length>=3);
 const lookup=await findExistingInvite(owner,{calendarIds:[payload.calendarId,...identity.calendars],date,timeZone:zone,title:payload.title,terms,start,end,uid:identity.uid??null,location:payload.location||null},options);
 if(lookup.status==='unavailable')return {status:'unavailable',detail:`The calendar could not be checked for an existing copy before adding this event (${lookup.reason}). Nothing was added; try again.`};
 const blocking=lookup.events.find(event=>event.level==='identity')??lookup.events.find(event=>event.level==='exact');
 if(blocking)return {status:'existing',detail:`${blocking.title||'This event'} is already on your calendar for ${formatInterval(blocking.start,blocking.end,payload.timeZone,blocking.allDay)}, so nothing was added`,event:{id:blocking.id,url:blocking.url,title:blocking.title}};
 // A merely similar event (same day, overlapping title) is an unresolved match: it never silently authorizes the write.
 const near=(event:ExistingInvite)=>{const a=titleKey(event.title),b=titleKey(payload.title);return (event.start===start&&event.end===end)||(!!a&&!!b&&(a.includes(b)||b.includes(a)));};
 const similar=lookup.events.filter(event=>event.level==='similar'&&near(event)).filter(event=>!(identity.separateFrom??[]).includes(event.id));
 if(similar.length)return {status:'ambiguous',detail:`Your calendar already has ${similar.slice(0,3).map(event=>`${event.title||'(untitled)'} (${formatInterval(event.start,event.end,payload.timeZone,event.allDay)})`).join(' and ')}. Nothing was added; confirm it is a separate event before this draft can run.`,candidates:similar.slice(0,5).map(event=>({id:event.id,url:event.url,title:event.title}))};
 return {status:'clear'};
}
