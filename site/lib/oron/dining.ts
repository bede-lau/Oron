/**
 * Dining reservations.
 *
 * Booking goes only through the venue's own website in the owner's authorized
 * Browser Companion, or is handed to the owner. OpenTable's APIs need approved
 * partner access and Google's end-to-end reservation flow is a merchant
 * partner integration, so neither is called, and no unofficial API is used.
 *
 * The Terra role `dining_request` only reads the owner's words. Everything
 * that decides whether a booking may happen is code: field validation, the
 * booking-link policy, the availability/confirmation distinction, approval
 * bound to the exact proposal, single execution and the receipt check.
 */
import type {InterpretationRole} from './interpretation-model';
import type {Data} from './store';
import {localDateTime} from './schedule-time';

export type DiningIntent='reservation'|'availability_only'|'calendar_only'|'none';
export type DiningRequest={intent:DiningIntent;venue:string;area:string;partySize:number|null;date:string;time:string;timeZone:string;notes:string};
export type DiningField='venue'|'partySize'|'date'|'time'|'timeZone';

const RESERVE=/\b(?:book|reserve|get|grab|find|make|secure)\b[^.?!]{0,60}\b(?:table|reservation|booking|seats?)\b|\b(?:book|reserve)\b[^.?!]{0,40}\b(?:dinner|lunch|brunch|breakfast|supper|restaurant)\b|\b(?:table|reservation)\s+(?:for|at)\b|\b(?:订位|訂位|订座|預約|预约|réserv\w+|reserva\w*|reservier\w+|prenota\w*)\b|(?:订位|訂位|订座|预约|予約)/i;
const CALENDAR_ONLY=/\b(?:add|put|create|schedule|block|note|log|pencil)\b[^.?!]{0,80}\b(?:calendar|event|diary|schedule)\b|\b(?:already|i(?:'ve| have)|we(?:'ve| have))\s+(?:booked|reserved|got a (?:table|reservation))\b/i;
const NO_BOOKING=/\b(?:do not|don't|never|no need to)\s+(?:book|reserve)\b|\bwithout\s+(?:booking|reserving)\b/i;
const CHECK_AVAILABILITY=/\b(?:check|see|verify|look up|confirm|find out)\b[^.?!\n]{0,80}\b(?:availability|available|(?:open|free) slots?)\b|\b(?:any|are there|is there)\s+(?:an?\s+)?(?:available\s+)?(?:tables?|reservations?|slots?)\b/i;
const CHECK_ONLY=/\b(?:check|look|availability|read)[ -]only\b|\b(?:only|just)\s+(?:check|look|read|see|verify)\b|\bbefore\s+(?:any\s+)?(?:booking|reserving)\b/i;
const BOOK_AFTER_CHECK=/\b(?:and|then|please|if available,?)\s+(?:(?:if so,?|go ahead and|please)\s+)*(?:book|reserve)\b/i;
export const requestsGoogleDining=(text:string)=>/\b(?:reserve with google|(?:on|through|via|using) google(?: maps)?)\b/i.test(text);
const MEAL=/\b(?:dinner|lunch|brunch|breakfast|supper|restaurant|bistro|cafe|café|table|reservation|omakase|izakaya|tapas)\b|(?:订位|訂位|订座|预约|予約|晚餐|午餐)/i;
/** Deterministic first cut. "Add dinner to my calendar" and "I already booked" never start a reservation. */
export function diningIntentOf(text:string):DiningIntent{
 const value=text.trim().replace(/’/g,"'");
 const googleTable=requestsGoogleDining(value)&&!/\b(?:flights?|hotels?|trains?|buses?|tickets?|appointments?|tours?|rentals?)\b/i.test(value)&&/\b(?:book|reserve)\b.{1,120}\bfor\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.test(value);
 if((!MEAL.test(value)&&!googleTable)||/\btable\s+(?:tennis|football|games?)\b|\bpool table\b/i.test(value))return 'none';
 if(CALENDAR_ONLY.test(value))return 'calendar_only';
 if(isDiningAvailabilityOnly(value))return 'availability_only';
 if(NO_BOOKING.test(value))return 'calendar_only';
 return googleTable||RESERVE.test(value)?'reservation':'none';
}
export const isDiningLookup=(intent:DiningIntent)=>intent==='reservation'||intent==='availability_only';

function isDiningAvailabilityOnly(text:string):boolean{
 const value=text.replace(/’/g,"'");
 const check=CHECK_AVAILABILITY.test(value),only=CHECK_ONLY.test(value),noBooking=NO_BOOKING.test(value);
 return (check||RESERVE.test(value))&&(only||noBooking||check&&!BOOK_AFTER_CHECK.test(value));
}

const clip=(value:unknown,max:number)=>typeof value==='string'?value.replace(/\0/g,'').trim().slice(0,max):'';
const requestSchema={type:'object',additionalProperties:false,required:['intent','venue','area','partySize','date','time','timeZone','notes'],properties:{intent:{type:'string',enum:['reservation','availability_only','calendar_only','none']},venue:{type:'string',maxLength:160},area:{type:'string',maxLength:160},partySize:{type:['integer','null']},date:{type:'string',maxLength:10},time:{type:'string',maxLength:5},timeZone:{type:'string',maxLength:60},notes:{type:'string',maxLength:300}}};
function outputJson(data:Data):Data{
 const text=(Array.isArray(data.output)?data.output as Data[]:[]).filter(item=>item.type==='message').flatMap(item=>Array.isArray(item.content)?item.content as Data[]:[]).filter(item=>item.type==='output_text').map(item=>String(item.text??'')).join('');
 try{const parsed=JSON.parse(text) as unknown;return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as Data:{};}catch{return {};}
}
const validZone=(zone:string)=>{try{new Intl.DateTimeFormat('en-GB',{timeZone:zone});return !!zone;}catch{return false;}};
const validDate=(date:string)=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(Date.parse(`${date}T00:00:00Z`))&&new Date(`${date}T00:00:00Z`).toISOString().slice(0,10)===date;
const validTime=(time:string)=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
export const MAX_PARTY=20;

/**
 * Reads dining details with the Terra `dining_request` role. A read-only request cannot be promoted to a booking.
 */
export async function interpretDiningRequest(input:{text:string;today:string;defaultTimeZone:string;previous?:DiningRequest;signal?:AbortSignal;call?:(role:InterpretationRole,body:Data)=>Promise<Data>}):Promise<DiningRequest>{
 const empty:DiningRequest={intent:'none',venue:'',area:'',partySize:null,date:'',time:'',timeZone:'',notes:''};
 const coded=input.previous?.intent==='availability_only'||input.previous&&isDiningAvailabilityOnly(input.text)
  ?'availability_only':input.previous?'reservation':diningIntentOf(input.text);
 if(!isDiningLookup(coded))return {...empty,intent:coded};
 const call=input.call??(async(role:InterpretationRole,body:Data)=>(await (await import('./interpretation-model')).callInterpretation({role,body,timeoutMs:30_000,signal:input.signal})).data);
 const result=outputJson(await call('dining_request',{max_output_tokens:600,reasoning:{effort:'low'},instructions:'Extract restaurant availability or reservation details from the owner message. Return only what the owner stated. Use an empty string or null for anything not stated: never guess a venue, party size, date or time. Resolve relative dates against today in the given time zone and return date as YYYY-MM-DD and time as 24-hour HH:MM. Set intent availability_only for a table availability check with no request to book, calendar_only for a calendar entry or a booking already made, and none for unrelated requests. If earlier details are given, keep them unless the owner changed them.',input:JSON.stringify({message:input.text.slice(0,2000),intent:coded,today:input.today,timeZone:input.defaultTimeZone,earlier:input.previous?{venue:input.previous.venue,area:input.previous.area,partySize:input.previous.partySize,date:input.previous.date,time:input.previous.time}:null}),text:{format:{type:'json_schema',name:'dining_request',strict:true,schema:requestSchema}}}));
 const intent:DiningIntent=coded==='availability_only'?'availability_only'
  :result.intent==='availability_only'||result.intent==='calendar_only'||result.intent==='none'?result.intent:'reservation';
 if(!isDiningLookup(intent))return {...empty,intent};
 const party=Number(result.partySize),zone=clip(result.timeZone,60),date=clip(result.date,10),time=clip(result.time,5),previous=input.previous;
 return {intent,venue:clip(result.venue,160)||previous?.venue||'',area:clip(result.area,160)||previous?.area||'',
  partySize:Number.isInteger(party)&&party>=1&&party<=MAX_PARTY?party:previous?.partySize??null,
  date:validDate(date)&&(intent==='availability_only'||date>=input.today)?date:previous?.date??'',time:validTime(time)?time:previous?.time??'',
  timeZone:validZone(zone)?zone:previous?.timeZone||(validZone(input.defaultTimeZone)?input.defaultTimeZone:''),notes:clip(result.notes,300)||previous?.notes||''};
}
export function missingDiningFields(request:DiningRequest):DiningField[]{
 const missing:DiningField[]=[];
 if(!request.venue&&!request.area)missing.push('venue');
 if(request.partySize===null)missing.push('partySize');
 if(!request.date)missing.push('date');
 if(!request.time)missing.push('time');
 if(!request.timeZone)missing.push('timeZone');
 return missing;
}
/** One specific question at a time. */
export function diningQuestion(request:DiningRequest):string|null{
 const next=missingDiningFields(request)[0];
 return next==='venue'?'Which restaurant, or which area should I look in?':next==='partySize'?'How many people?':next==='date'?'Which day?':next==='time'?'What time?':next==='timeZone'?'Which time zone is that in?':null;
}
/** Public search text: venue and area only. Party, date, names and any other owner detail stay out. */
const fold=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[’`]/g,"'").replace(/\s+/g,' ').trim();
/** A plain place name: letters, digits, spaces and a few name marks. No address, link, handle or long number. */
const PLAIN_NAME=/^[\p{L}\p{N}][\p{L}\p{N} &'.,\-]{0,58}[\p{L}\p{N}.]$|^[\p{L}\p{N}]$/u;
const plainName=(value:string)=>{const text=value.normalize('NFKC').replace(/[’`]/g,"'").replace(/\s+/g,' ').trim();return PLAIN_NAME.test(text)&&!/\d{5,}|https?:|www\.|@/i.test(text)?text:null;};
/**
 * Builds the public venue search, or returns null when it must not be sent yet. The venue and area are chosen by a
 * model, so each is sent only when it is a plain name AND either appears word for word in what the owner wrote
 * (positive validation) or the owner approved searching for exactly that text. Notes, guest names, dates, times
 * and party size never leave.
 */
export function publicVenueQuery(request:DiningRequest,validation:{ownerText:string;approved?:string[]},destination:'web'|'maps'='web'):string|null{
 const said=fold(validation.ownerText),approved=new Set((validation.approved??[]).map(fold));
 const usable=(value:string)=>{const name=plainName(value);return name&&(said.includes(fold(name))||approved.has(fold(name)))?name:null;};
 const venue=request.venue?usable(request.venue):null,area=request.area?usable(request.area):null;
 if(!request.venue&&!request.area||request.venue&&!venue||request.area&&!area)return null;
 return [venue,area,destination==='web'?'restaurant official website reservations':'restaurant'].filter(Boolean).join(' ');
}
/** Asked when publicVenueQuery returns null for a venue the model named: the owner confirms the exact search text. */
export function venueSearchConsent(request:DiningRequest,validation?:{ownerText:string;approved:string[]}):{text:string;question:string}|null{
 const requested=[request.venue,request.area].filter(Boolean);
 const missing=validation?requested.find(value=>!fold(validation.ownerText).includes(fold(value))&&!validation.approved.some(approved=>fold(approved)===fold(value))):requested[0];
 const name=plainName(missing??'');
 return name?{text:name,question:`Search the web for “${name}”?`}:null;
}

/* ---------- Booking link policy ---------- */

export type BookingRoute={kind:'venue_browser';url:string}|{kind:'owner_handoff';url:string|null;reason:'no_official_site'|'third_party_platform'|'partner_only_api'|'unsafe_link'};
const PARTNER_API=/(?:^|\.)(?:platform\.opentable\.com|api\.opentable\.com|oauth\.opentable\.com|mapsbooking\.googleapis\.com|actions\.google\.com|partnerdev-pa\.googleapis\.com)$/i;
const PLATFORM=/(?:^|\.)(?:opentable\.[a-z.]+|resy\.com|sevenrooms\.com|exploretock\.com|tock\.com|thefork\.[a-z.]+|quandoo\.[a-z.]+|bookatable\.[a-z.]+|chope\.co|google\.[a-z.]+|yelp\.[a-z.]+|tripadvisor\.[a-z.]+)$/i;
/**
 * Picks where a booking may be attempted. Only the venue's own https site is driven by the companion. Partner-only
 * API hosts are never used, and booking platforms and Google surfaces are opened for the owner to finish.
 */
export function bookingRoute(venue:{officialSite:string|null;bookingLinks:string[]}):BookingRoute{
 const parse=(value:string|null)=>{try{const url=new URL(String(value));return url.protocol==='https:'&&!url.username&&!url.password?url:null;}catch{return null;}};
 const official=parse(venue.officialSite);
 const links=venue.bookingLinks.map(parse);
 if(venue.bookingLinks.length&&links.every(link=>!link))return {kind:'owner_handoff',url:null,reason:'unsafe_link'};
 const usable=links.filter((link):link is URL=>!!link);
 if(official&&!PLATFORM.test(official.hostname)&&!PARTNER_API.test(official.hostname)){
  const own=usable.find(link=>link.hostname===official.hostname||link.hostname.endsWith(`.${official.hostname.replace(/^www\./,'')}`));
  if(own)return {kind:'venue_browser',url:own.href};
 }
 const platform=usable.find(link=>PLATFORM.test(link.hostname)&&!PARTNER_API.test(link.hostname));
 if(platform)return {kind:'owner_handoff',url:platform.href,reason:'third_party_platform'};
 if(usable.some(link=>PARTNER_API.test(link.hostname)))return {kind:'owner_handoff',url:null,reason:'partner_only_api'};
 return {kind:'owner_handoff',url:official&&!PARTNER_API.test(official.hostname)?official.href:null,reason:'no_official_site'};
}

/* ---------- Availability, proposal, approval, booking ---------- */

export type DiningTerms={deposit:'none'|'required'|'unknown';cancellation:string};
/** What the venue page in the owner's paired browser was showing when it was read. Kept as exact evidence. */
export type PageShown={url:string;branch:string;date:string;partySize:number|null;slots:string[];readAt:number;/** What the reading could not establish, when the day and party did match. */unverified?:'branch'|'times'};
export type Availability={state:'available';slot:string;terms:DiningTerms;evidence?:PageShown}|{state:'changed_slot';slots:string[];terms:DiningTerms}|{state:'no_slots'}|{state:'handoff';reason:'login'|'captcha'|'payment'|'terms'|'unsupported'}|{state:'uncertain'}|{state:'needs_reading';shown?:PageShown};
export type BookingResult={state:'confirmed';reference:string;slot:string;partySize:number}|{state:'handoff';reason:'login'|'captcha'|'payment'|'terms'|'unsupported'}|{state:'uncertain'}|{state:'rejected'};
/** The authorized venue-site browser. Implemented by the Browser Companion; tests use a fixture. */
export type DiningBrowser={
 /** True when this browser can only read table times. Nothing can be booked through it. */
 readOnly?:boolean;
 availability:(input:{url:string;date:string;time:string;partySize:number;timeZone:string})=>Promise<Availability>;
 book:(input:{url:string;date:string;slot:string;partySize:number;timeZone:string;guestName:string;idempotencyKey:string})=>Promise<BookingResult>;
 /** Read the venue's confirmation page back. Used to check a receipt and to resolve an uncertain result without booking again. */
 readback:(input:{url:string;idempotencyKey:string})=>Promise<{reference:string;slot:string;partySize:number}|null>;
};
export type DiningStatus='needs_details'|'needs_owner_choice'|'awaiting_approval'|'availability_checked'|'no_availability'|'handoff'|'booking'|'confirmed'|'unknown'|'declined'|'failed';
export type DiningBooking={id:string;conversationId:string;revision:number;status:DiningStatus;request:DiningRequest;venueName:string;route:BookingRoute;
 proposal:{slot:string;partySize:number;date:string;timeZone:string;terms:DiningTerms;guestName:string;checkedAt:number}|null;
 alternatives:string[];handoffReason:string|null;evidence?:PageShown|null;officialVenueUrl?:string|null;receipt:{reference:string;slot:string;partySize:number;verifiedAt:number}|null;expiresAt:number};
export class DiningError extends Error{readonly status:number;readonly code:string;constructor(status:number,code:string,message:string){super(message);this.status=status;this.code=code;this.name='DiningError';}}
export const DINING_APPROVAL_TTL_MS=10*60_000;
const HANDOFF_TEXT:Record<string,string>={login:'the site wants you signed in',captcha:'the site has a captcha',payment:'it needs a deposit or card',terms:'it needs you to accept the venue’s terms',unsupported:'I can’t drive this booking page',no_official_site:'I couldn’t find the venue’s own booking page',third_party_platform:'it books through a platform I’m not allowed to drive',partner_only_api:'that booking service is partner-only',unsafe_link:'the booking link didn’t look safe'};

/** Checks live availability on the venue site and builds the proposal the owner must approve. Never books. */
export async function checkDining(input:{id:string;conversationId:string;request:DiningRequest;venueName:string;route:BookingRoute;officialVenueUrl?:string|null;guestName:string;browser:DiningBrowser;now:number;revision?:number}):Promise<DiningBooking>{
 const base:DiningBooking={id:input.id,conversationId:input.conversationId,revision:input.revision??1,status:'needs_details',request:input.request,venueName:clip(input.venueName,160)||input.request.venue,route:input.route,officialVenueUrl:input.officialVenueUrl,proposal:null,alternatives:[],handoffReason:null,receipt:null,expiresAt:input.now+DINING_APPROVAL_TTL_MS};
 if(!isDiningLookup(input.request.intent)||missingDiningFields(input.request).length||!input.request.venue)return base;
 const {date,time,timeZone}=input.request,partySize=input.request.partySize!;
 const availabilityOnly=input.request.intent==='availability_only';
 if(availabilityOnly&&date<localDateTime(input.now,timeZone).date)return {...base,status:'failed',handoffReason:'date_passed'};
 if(input.route.kind!=='venue_browser')return {...base,status:'handoff',handoffReason:input.route.reason};
 const found=await input.browser.availability({url:input.route.url,date,time,partySize,timeZone});
 if(found.state==='no_slots')return {...base,status:'no_availability'};
 if(found.state==='handoff')return {...base,status:'handoff',handoffReason:found.reason};
 if(found.state==='needs_reading')return {...base,status:'handoff',handoffReason:'needs_reading',evidence:found.shown??null};
 if(found.state==='uncertain')return {...base,status:'failed',handoffReason:'availability_unclear'};
 if(found.state==='changed_slot'){const slots=found.slots.filter(validTime).slice(0,6);return slots.length?{...base,status:'needs_owner_choice',alternatives:slots}:{...base,status:'no_availability'};}
 // The site must offer exactly the requested time. Anything else is a changed slot, never silently accepted.
 if(!validTime(found.slot)||found.slot!==time)return validTime(found.slot)?{...base,status:'needs_owner_choice',alternatives:[found.slot]}:{...base,status:'failed',handoffReason:'availability_unclear'};
 if(availabilityOnly)return {...base,status:'availability_checked',evidence:found.evidence??null};
 // A read-only browser proves what the page showed, nothing more: it is never approvable.
 if(input.browser.readOnly)return {...base,status:'handoff',handoffReason:'read_only',evidence:found.evidence??null,proposal:{slot:found.slot,partySize,date,timeZone,terms:found.terms,guestName:'',checkedAt:input.now}};
 if(found.terms.deposit!=='none')return {...base,status:'handoff',handoffReason:'payment',proposal:{slot:found.slot,partySize,date,timeZone,terms:found.terms,guestName:clip(input.guestName,120),checkedAt:input.now}};
 return {...base,status:'awaiting_approval',proposal:{slot:found.slot,partySize,date,timeZone,terms:{deposit:'none',cancellation:clip(found.terms.cancellation,300)},guestName:clip(input.guestName,120),checkedAt:input.now}};
}
function assertLive(booking:DiningBooking,at:{conversationId:string;revision:number;now:number}){
 if(at.conversationId!==booking.conversationId)throw new DiningError(403,'wrong_conversation','That booking belongs to another conversation.');
 if(at.revision!==booking.revision)throw new DiningError(409,'stale_revision','That reply was for an older version of the booking. Check the latest one.');
 if(at.now>=booking.expiresAt)throw new DiningError(409,'expired','That availability check is too old. Ask me to check again.');
}
/** Any edit (guests, time, date, name) makes a new revision that needs a fresh availability check and approval. */
export function editDining(booking:DiningBooking,edit:{conversationId:string;revision:number;now:number;partySize?:number;time?:string;date?:string;guestName?:string}):{request:DiningRequest;revision:number;guestName:string}{
 assertLive(booking,edit);
 if(['booking','confirmed','unknown'].includes(booking.status))throw new DiningError(409,'not_editable','That booking can’t be changed from here any more.');
 if(edit.partySize!==undefined&&(!Number.isInteger(edit.partySize)||edit.partySize<1||edit.partySize>MAX_PARTY))throw new DiningError(400,'invalid_party','Tell me a party size between 1 and 20.');
 if(edit.time!==undefined&&!validTime(edit.time))throw new DiningError(400,'invalid_time','Tell me the time like 19:30.');
 if(edit.date!==undefined&&!validDate(edit.date))throw new DiningError(400,'invalid_date','Tell me the date like 2026-12-01.');
 return {request:{...booking.request,partySize:edit.partySize??booking.request.partySize,time:edit.time??booking.request.time,date:edit.date??booking.request.date},revision:booking.revision+1,guestName:edit.guestName!==undefined?clip(edit.guestName,120):booking.proposal?.guestName??''};
}
export const diningIdempotencyKey=(booking:DiningBooking)=>`dining:${booking.id}`;
/**
 * Approves and books exactly the proposal the owner saw. Callers must persist the returned `claimed` record
 * with a compare-and-swap before awaiting `run`, so a second approval or a retry can never book again.
 */
export function approveDining(booking:DiningBooking,approval:{conversationId:string;revision:number;answer:'yes'|'no';now:number}):{claimed:DiningBooking;run:((browser:DiningBrowser,now:()=>number)=>Promise<DiningBooking>)|null}{
 assertLive(booking,approval);
 if(booking.request.intent==='availability_only')throw new DiningError(409,'availability_only','This was an availability check only.');
 if(booking.status!=='awaiting_approval'||!booking.proposal||booking.route.kind!=='venue_browser')throw new DiningError(409,'not_approvable',booking.status==='booking'||booking.status==='confirmed'||booking.status==='unknown'?'That booking was already sent. I won’t send it twice.':'There’s nothing to approve yet.');
 if(approval.answer==='no')return {claimed:{...booking,status:'declined'},run:null};
 if(booking.proposal.terms.deposit!=='none')throw new DiningError(409,'payment_required','That booking needs payment, so you’ll need to finish it yourself.');
 const claimed:DiningBooking={...booking,status:'booking'},proposal=booking.proposal,url=booking.route.url,key=diningIdempotencyKey(booking);
 const verified=(result:{reference:string;slot:string;partySize:number}|null)=>!!result&&!!clip(result.reference,80)&&result.slot===proposal.slot&&result.partySize===proposal.partySize;
 const run=async(browser:DiningBrowser,now:()=>number):Promise<DiningBooking>=>{
  let result:BookingResult;
  try{result=await browser.book({url,date:proposal.date,slot:proposal.slot,partySize:proposal.partySize,timeZone:proposal.timeZone,guestName:proposal.guestName,idempotencyKey:key});}catch{result={state:'uncertain'};}
  if(result.state==='rejected')return {...claimed,status:'failed'};
  if(result.state==='handoff')return {...claimed,status:'handoff',handoffReason:result.reason};
  // A confirmation counts only when the venue's page reads back the same reference, slot and party. The booking is never re-sent.
  let read:{reference:string;slot:string;partySize:number}|null=null;
  try{read=await browser.readback({url,idempotencyKey:key});}catch{read=null;}
  if(verified(read)&&(result.state!=='confirmed'||result.reference===read!.reference))return {...claimed,status:'confirmed',receipt:{reference:clip(read!.reference,80),slot:read!.slot,partySize:read!.partySize,verifiedAt:now()}};
  return {...claimed,status:'unknown'};
 };
 return {claimed,run};
}
/** Resolves an unknown result by reading the venue page only. It never books. */
export async function reconcileDining(booking:DiningBooking,browser:Pick<DiningBrowser,'readback'>,now:number):Promise<DiningBooking>{
 if(booking.status!=='unknown'&&booking.status!=='booking')return booking;
 if(!booking.proposal||booking.route.kind!=='venue_browser')return booking;
 let read:{reference:string;slot:string;partySize:number}|null=null;
 try{read=await browser.readback({url:booking.route.url,idempotencyKey:diningIdempotencyKey(booking)});}catch{return {...booking,status:'unknown'};}
 return read&&clip(read.reference,80)&&read.slot===booking.proposal.slot&&read.partySize===booking.proposal.partySize?{...booking,status:'confirmed',receipt:{reference:clip(read.reference,80),slot:read.slot,partySize:read.partySize,verifiedAt:now}}:{...booking,status:'unknown'};
}

const day=(date:string)=>{try{return new Intl.DateTimeFormat('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(`${date}T12:00:00Z`));}catch{return date;}};
const clock=(at:number,timeZone:string)=>{try{return new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone}).format(new Date(at));}catch{return new Date(at).toISOString().slice(11,16);}};
/** Chat reply. "Booked" appears only with a verified receipt; availability is never worded as a booking. */
export function diningReply(booking:DiningBooking):string{
 const where=booking.venueName||booking.request.venue||'the restaurant',link=booking.route.url?`\n${booking.route.url}`:'';
 if(booking.request.intent==='availability_only'){
  const {area,date,time,timeZone,partySize}=booking.request;
  const venue=`${where}${area&&!foldPlace(where).includes(foldPlace(area))?` (${area})`:''}`;
  const slot=`${time} for ${partySize} ${partySize===1?'person':'people'} on ${day(date)} (${timeZone})`;
  const official=booking.officialVenueUrl?`\n${booking.officialVenueUrl}`:'';
  if(booking.status==='needs_details')return diningQuestion(booking.request)??'Which restaurant should I check?';
  if(booking.handoffReason==='date_passed')return `${day(date)} has already passed. I can check a future date.${official}`;
  if(booking.status==='availability_checked'){
   const evidence=booking.evidence?` The booking page in your browser showed that slot at ${clock(booking.evidence.readAt,timeZone)}.`:'';
   return `${venue} showed ${slot} as available.${evidence} Nothing was booked.${official}`;
  }
  if(booking.status==='no_availability'||booking.status==='needs_owner_choice'){
   const alternatives=booking.alternatives.length?` The page showed ${booking.alternatives.join(', ')} instead.`:'';
   return `${venue} didn’t show availability at ${slot}.${alternatives} Nothing was booked.${official}`;
  }
  const retry=booking.handoffReason==='needs_reading'?' To check, select the date and party size on the booking page, use “Read table times” in the Oron companion, then reply “check”.':'';
  return `I couldn’t verify ${venue}’s availability for ${slot} from a matching booking-page reading.${retry} Nothing was booked.${official}`;
 }
 switch(booking.status){
  case 'needs_details':return diningQuestion(booking.request)??'Which restaurant should I book?';
  case 'no_availability':return `${where} shows nothing for ${booking.request.partySize} on ${day(booking.request.date)} around ${booking.request.time}. Want another time or day?`;
  case 'needs_owner_choice':return `${where} doesn’t have ${booking.request.time}. It shows ${booking.alternatives.join(', ')}. Which one?`;
  case 'awaiting_approval':{const p=booking.proposal!;return `${where} has a table, not booked yet\n\n• ${day(p.date)}, ${p.slot} (${p.timeZone})\n• ${p.partySize} ${p.partySize===1?'person':'people'}${p.guestName?`\n• Under: ${p.guestName}`:''}\n• Deposit: none\n• Cancellation: ${p.terms.cancellation||'not stated on the site'}\n\nReply yes to book it, or no to drop it`;}
  case 'handoff':{
   const people=`${booking.request.partySize} ${booking.request.partySize===1?'person':'people'}`,shown=booking.evidence;
   if(booking.handoffReason==='read_only'&&booking.proposal&&shown)return `${where}${shown.branch?` (${shown.branch})`:''} shows ${booking.proposal.slot} for ${people} on ${day(booking.proposal.date)}, read from your browser at ${clock(shown.readAt,booking.proposal.timeZone)}. It isn’t booked: I can’t book this site for you yet, so finish it on the venue’s page${link}`;
   if(booking.handoffReason==='needs_reading'&&shown?.unverified==='branch')return `I read ${where}’s page for ${day(booking.request.date)} and ${people}, but it doesn’t say which branch it’s for, so I can’t tell if that’s ${booking.request.area}. Nothing is booked. Check the branch and finish it on the venue’s page${link}`;
   if(booking.handoffReason==='needs_reading'&&shown?.unverified==='times')return `I read ${where}’s page for ${day(booking.request.date)} and ${people} but couldn’t find any times on it. That doesn’t mean it’s full, I just couldn’t read it. Nothing is booked. Check it on the venue’s page${link}`;
   if(booking.handoffReason==='needs_reading')return shown
    ?`The page in your browser is showing ${shown.date?day(shown.date):'no date'} for ${shown.partySize??'an unknown number of'} people${shown.branch?` at ${shown.branch}`:''}, not ${day(booking.request.date)} for ${people}${booking.request.area?` at ${booking.request.area}`:''}. Change it there, press “Read table times” in the Oron companion, then reply check${link}`
    :`I can read ${where}’s table times from your paired browser, but I can’t book it for you. Open the booking page there, pick ${day(booking.request.date)} and ${people}, press “Read table times” in the Oron companion, then reply check. If the times sit in an embedded SevenRooms box, open that booking page in its own tab first${link}`;
   return `I can’t book ${where} for you: ${HANDOFF_TEXT[booking.handoffReason??'unsupported']??HANDOFF_TEXT.unsupported}. Nothing is booked, you’ll need to finish it yourself${link}`;}
  case 'booking':return `Sending the booking to ${where} now`;
  case 'confirmed':return `Booked: ${where}, ${day(booking.proposal!.date)} at ${booking.receipt!.slot} for ${booking.receipt!.partySize}`;
  case 'unknown':return `I sent the booking to ${where} but couldn’t confirm it, so it may or may not be booked. I haven’t retried. Check with the venue before booking again, or reply check and I’ll look again${link}`;
  case 'declined':return 'Dropped, nothing was booked';
  default:return booking.handoffReason==='availability_unclear'?`I couldn’t read ${where}’s table times clearly. I haven’t tried to book anything${link}`:`${where} didn’t accept the booking. Nothing is booked`;
 }
}

/**
 * Picks the venue's own site from public search results, by positive match only. The brand is the venue name
 * alone, never the area: "Dishoom" in "King's Cross" is dishoom.com, not a host spelling out both. The host's
 * registrable name must be the brand itself (optionally with "the", the area, or a plain trade word), on https,
 * and not a booking platform or partner API. A brand as a subdomain or path of someone else's site, or with
 * anything else attached, is not the venue. With an area, only pages whose address names that branch, or
 * site-wide booking pages, are offered: another branch's page is never returned. Returns nothing when no
 * link matches, so the owner is told no official page was found rather than being sent to a guess.
 */
/** A booking platform, review site or partner API host: never a venue's own site. */
export const isBookingPlatformHost=(hostname:string)=>PLATFORM.test(hostname)||PARTNER_API.test(hostname);
const TRADE_WORD=/^(?:restaurants?|kitchen|bar|cafe|dining|group|uk|london)?$/;
const SECOND_LEVEL=new Set(['co','com','org','net','ac','gov']);
export function officialSiteFrom(venueName:string,urls:string[],area=''):{officialSite:string|null;bookingLinks:string[]}{
 const direct=siteFor(venueName,urls,area);if(direct.officialSite||area.trim())return direct;
 // A name given as one phrase ("Dishoom Kings Cross") may be brand then branch. That reading is accepted only on
 // evidence: the brand's host must itself have a page whose address names the rest as its branch.
 const words=venueName.trim().split(/\s+/);
 for(let cut=words.length-1;cut>=1;cut--){const split=siteFor(words.slice(0,cut).join(' '),urls,words.slice(cut).join(' '),true);if(split.officialSite)return split;}
 return direct;
}
function siteFor(venueName:string,urls:string[],area:string,branchPageRequired=false):{officialSite:string|null;bookingLinks:string[]}{
 const squash=(value:string)=>value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
 const slug=squash(venueName.replace(/^\s*the\s+/i,'')),place=squash(area);
 if(slug.length<4)return {officialSite:null,bookingLinks:[]};
 const brandHost=(hostname:string)=>{
  const labels=hostname.toLowerCase().split('.');labels.pop();
  if(labels.length>1&&SECOND_LEVEL.has(labels[labels.length-1]))labels.pop();
  const name=(labels.pop()??'').replace(/[^a-z0-9]/g,'').replace(/^the/,'');
  if(!name.startsWith(slug))return false;
  const rest=name.slice(slug.length);
  return TRADE_WORD.test(rest)||!!place&&rest===place;
 };
 const own:URL[]=[];
 for(const value of urls.slice(0,20)){try{const url=new URL(value);if(url.protocol==='https:'&&!url.username&&!url.password&&!PLATFORM.test(url.hostname)&&!PARTNER_API.test(url.hostname)&&brandHost(url.hostname))own.push(url);}catch{/* not a link */}}
 if(!own.length)return {officialSite:null,bookingLinks:[]};
 const site=own[0],same=own.filter(url=>url.hostname===site.hostname),bookingWord=/book|reserv|table/i;
 const segments=(url:URL)=>{try{return decodeURIComponent(url.pathname).split('/').filter(Boolean);}catch{return ['?'];}};
 const forBranch=same.filter(url=>!!place&&segments(url).some(segment=>squash(segment)===place))
  .sort((a,b)=>Number(squash(segments(b).at(-1)??'')===place)-Number(squash(segments(a).at(-1)??'')===place)||segments(a).length-segments(b).length);
 const siteWide=same.filter(url=>{const parts=segments(url);return parts.length>0&&(place?parts.every(part=>bookingWord.test(part)):bookingWord.test(url.pathname));});
 if(branchPageRequired&&!forBranch.length)return {officialSite:null,bookingLinks:[]};
 const links=[...new Set((forBranch.length?forBranch:siteWide).map(url=>`${url.origin}${url.pathname}`))];
 return {officialSite:site.origin,bookingLinks:links};
}

/* ---------- Read-only availability from the owner's paired browser ---------- */

export type AvailabilityEvidence={id:string;deviceId:string;url:string;origin:string;venue:string;branch:string;date:string;partySize:number|null;slots:string[];/** True only when the page itself said in words that it has no tables for the selection. */soldOut:boolean;blocker:'login'|'captcha'|'payment'|null;/** Set only for a reading of a known booking provider's own page for one venue. */provider?:'sevenrooms';readAt:number};
export const AVAILABILITY_EVIDENCE_TTL_MS=10*60_000;
const slotOf=(value:unknown)=>{
 const match=/^\s*(\d{1,2})[:.](\d{2})\s*(am|pm)?\s*$/i.exec(typeof value==='string'?value:'');if(!match)return '';
 let hour=Number(match[1]);const minute=Number(match[2]),half=match[3]?.toLowerCase();
 if(half){if(hour<1||hour>12)return '';hour=hour%12+(half==='pm'?12:0);}
 return hour>23||minute>59?'':`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
};
/**
 * Bounds and normalizes what the companion read from a venue page. It keeps only the page address without query
 * or fragment, the branch, date and party size the page had selected, and the times it listed. Nothing is inferred:
 * a date that is not YYYY-MM-DD or a party size that is not a whole number is stored as missing.
 */
export function normalizeAvailabilityPage(raw:unknown):Omit<AvailabilityEvidence,'id'|'deviceId'|'readAt'>|null{
 const input=raw&&typeof raw==='object'?raw as Record<string,unknown>:null;if(!input||typeof input.url!=='string'||input.url.length>2048)return null;
 let url:URL;try{url=new URL(input.url);}catch{return null;}
 if(url.protocol!=='https:')return null;
 url.hash='';url.search='';url.username='';url.password='';
 const text=(value:unknown,max:number)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,max):'';
 const date=text(input.date,10),party=typeof input.partySize==='string'&&/^\d{1,2}$/.test(input.partySize.trim())?Number(input.partySize.trim()):input.partySize;
 const slots=[...new Set((Array.isArray(input.slots)?input.slots.slice(0,60):[]).map(slotOf).filter(Boolean))].sort();
 return {url:url.toString(),origin:url.origin,venue:text(input.venue,160),branch:text(input.branch,120),date:validDate(date)?date:'',partySize:Number.isInteger(party)&&(party as number)>=1&&(party as number)<=MAX_PARTY?party as number:null,slots,soldOut:input.soldOut===true&&slots.length===0,blocker:input.blocker==='login'||input.blocker==='captcha'||input.blocker==='payment'?input.blocker:null,...(input.provider==='sevenrooms'&&isSevenRoomsVenuePage(url)?{provider:'sevenrooms' as const}:{})};
}
export const SEVENROOMS_ORIGIN='https://www.sevenrooms.com';
const isSevenRoomsVenuePage=(url:URL)=>url.origin===SEVENROOMS_ORIGIN&&/^\/explore\/[a-z0-9_-]+\/reservations\//i.test(url.pathname);
/** True when the provider page's own name is exactly the venue, or the venue with the requested branch, in either order. */
export function providerPageNames(page:{venue:string;branch:string},venue:string,area:string):boolean{
 // The page name is the venue's own words, plus the branch; the branch may be left off only when the venue was already given with it. Repeated words count each time.
 const words=(value:string)=>foldPlace(value).split(' ').filter(Boolean).sort().join(' '),name=foldPlace(venue),branch=foldPlace(area);
 if(!name)return false;
 const wanted=[words(`${venue} ${area}`),...(!branch||` ${name} `.includes(` ${branch} `)?[words(venue)]:[])];
 return [page.venue,page.branch].some(found=>!!foldPlace(found)&&wanted.includes(words(found)));
}
const foldPlace=(value:string)=>value.normalize('NFKD').replace(/[\u0300-\u036f'’]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
/**
 * Turns the newest reading into an availability answer for exactly the requested branch, day, time and party.
 * A reading from another site, an old reading, or one showing a different day, party or branch never counts.
 */
export function availabilityFromEvidence(evidence:AvailabilityEvidence|null,want:{url:string;date:string;time:string;partySize:number;area:string;/** The venue asked for. Needed to accept a booking provider's page in place of the venue's own site. */venue?:string},now:number):Availability{
 let origin='';try{origin=new URL(want.url).origin;}catch{return {state:'handoff',reason:'unsupported'};}
 // A provider page is on another origin, so it counts only when the page itself names the venue asked for
 // (and the branch, when one was asked for). Another venue's or branch's provider page never matches.
 // The page's name must be the venue itself (with the branch when one was asked for), not merely contain its words:
 // "Blue Heron Café" is not "Blue Heron".
 const providerPage=!!evidence&&evidence.provider==='sevenrooms'&&evidence.origin===SEVENROOMS_ORIGIN&&providerPageNames(evidence,want.venue??'',want.area);
 if(!evidence||(evidence.origin!==origin&&!providerPage)||now-evidence.readAt>=AVAILABILITY_EVIDENCE_TTL_MS||evidence.readAt>now+60_000)return {state:'needs_reading'};
 if(evidence.blocker)return {state:'handoff',reason:evidence.blocker};
 const shown:PageShown={url:evidence.url,branch:evidence.branch,date:evidence.date,partySize:evidence.partySize,slots:evidence.slots,readAt:evidence.readAt};
 // The page must state its own selected day and party size. Without both there is nothing exact to match.
 if(!evidence.date||evidence.partySize===null)return {state:'handoff',reason:'unsupported'};
 if(evidence.date!==want.date||evidence.partySize!==want.partySize)return {state:'needs_reading',shown};
 // A requested branch needs positive identity from the page: its selected branch, or its address path, must name
 // it. The same site alone proves nothing, and a page that shows no branch leaves the branch unverified.
 const area=foldPlace(want.area),branch=foldPlace(evidence.branch);let path='';try{path=foldPlace(decodeURIComponent(new URL(evidence.url).pathname));}catch{path='';}
 const names=(text:string)=>!!text&&(` ${text} `.includes(` ${area} `)||` ${area} `.includes(` ${text} `));
 if(area){
  if(branch&&!names(branch))return {state:'needs_reading',shown};
  if(!branch&&!` ${path} `.includes(` ${area} `))return {state:'needs_reading',shown:{...shown,unverified:'branch'}};
 }
 const terms:DiningTerms={deposit:'unknown',cancellation:''};
 if(evidence.slots.includes(want.time))return {state:'available',slot:want.time,terms,evidence:shown};
 if(evidence.slots.length)return {state:'changed_slot',slots:evidence.slots,terms};
 // No parsed times is not "sold out": the reader may simply not understand the page. Only the page's own words count.
 return evidence.soldOut?{state:'no_slots'}:{state:'needs_reading',shown:{...shown,unverified:'times'}};
}
/** The browser used when only reading is supported. `book` cannot send anything and `readback` reads nothing. */
export function readOnlyDiningBrowser(latest:(origin:string,accept?:(reading:AvailabilityEvidence)=>boolean)=>Promise<AvailabilityEvidence|null>,area:string,now:()=>number,venue=''):DiningBrowser{
 return {readOnly:true,
  availability:async input=>{let origin='';try{origin=new URL(input.url).origin;}catch{return {state:'handoff',reason:'unsupported'};}
   // The venue's own page first. When it has no usable reading (many venues only embed the provider's widget),
   // a reading of the provider's own page for this venue is used instead.
   const own=availabilityFromEvidence(await latest(origin),{...input,area,venue},now());
   if(!venue||origin===SEVENROOMS_ORIGIN||(own.state!=='needs_reading'&&!(own.state==='handoff'&&own.reason==='unsupported')))return own;
   // Only a provider reading of this venue is looked at, so reading another restaurant there does not hide it.
   const provider=await latest(SEVENROOMS_ORIGIN,reading=>reading.provider==='sevenrooms'&&providerPageNames(reading,venue,area));
   if(!provider?.provider)return own;
   const viaProvider=availabilityFromEvidence(provider,{...input,area,venue},now());
   // A provider reading that could not be matched or dated keeps the "read it again" prompt rather than ending the check.
   return (viaProvider.state==='needs_reading'&&!viaProvider.shown)||(viaProvider.state==='handoff'&&viaProvider.reason==='unsupported')?own:viaProvider;},
  book:async()=>({state:'handoff',reason:'unsupported'}),readback:async()=>null};
}
