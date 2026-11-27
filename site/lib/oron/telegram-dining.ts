/**
 * Dining reservations in Telegram.
 *
 * One durable record per dining workflow holds the only current revision. A Telegram message is just a pointer
 * to (workflow, revision): a reply to anything but the current revision is refused. Every step first supersedes
 * the current revision with a compare-and-swap, then does its work, then publishes; a step that lost the swap
 * publishes nothing. A booking is claimed on that record before the venue site is touched, is sent at most once,
 * and an unconfirmed result is reported as unconfirmed and resolved by read-back only.
 */
import {DiningError,approveDining,bookingRoute,checkDining,diningIntentOf,diningQuestion,diningReply,isDiningLookup,publicVenueQuery,requestsGoogleDining,reconcileDining,venueSearchConsent,type BookingRoute,type DiningBooking,type DiningBrowser,type DiningRequest} from './dining';

import {googleDiningCheckout,googleDiningReceiptReply} from './google-dining';

export type DiningVenue={name:string;officialSite:string|null;bookingLinks:string[]};
type Stage='working'|'details'|'search_consent'|'proposal'|'google_checkout';
type Workflow={id:string;revision:number;stage:Stage;chatId:string;userId:string;request:DiningRequest;ownerText:string;approved:string[];googleRequested?:boolean;consentText?:string;booking?:DiningBooking;claimedAt?:number};
type Pointer={workflow:string;revision:number};
export type TelegramDiningDeps={
 send:(chatId:string,text:string)=>Promise<{message_id?:number}>;
 keyGet:(key:string)=>Promise<string|null>;
 /** Compare-and-swap: writes only when the stored value still equals `expected` (null means absent). */
 keyCas:(key:string,expected:string|null,next:string)=>Promise<boolean>;
 interpret:(input:{text:string;previous?:DiningRequest})=>Promise<DiningRequest>;
 /** Public search. It receives only publicVenueQuery output. */
 /** `place` carries the venue name and area separately: the name alone identifies the brand's own site. */
 findVenue:(query:string,place:{venue:string;area:string})=>Promise<DiningVenue|null>;
 /** The browser for a venue's own site: a booking driver, a read-only reader, or null (the owner then gets the link). */
 browserFor:(route:BookingRoute,request:DiningRequest)=>DiningBrowser|null|Promise<DiningBrowser|null>;
 guestName:(owner:string)=>Promise<string>;
 checkGoogleReceipt?:(owner:string,request:DiningRequest,location:'mail'|'trash')=>Promise<'found'|'missing'|'unavailable'>;
 now?:()=>number;
 id?:()=>string;
};
export const diningKey=(owner:string,messageId:number)=>`dining:${owner}:${messageId}`;
export const diningWorkflowKey=(owner:string,id:string)=>`dining-workflow:${owner}:${id}`;
const conversation=(chatId:string)=>`tg:${chatId}`;
const YES=/^(?:yes|y|yep|yeah|ok|okay|book it|go ahead|confirm|do it)[.! ]*$/i,NO=/^(?:no|n|nope|cancel|drop it|don'?t|stop)[.! ]*$/i,CHECK=/^(?:check|check again|done|ready|read it|look again|try again)[.! ]*$/i;
const NO_DRIVER:DiningBrowser={availability:async()=>({state:'handoff',reason:'unsupported'}),book:async()=>({state:'handoff',reason:'unsupported'}),readback:async()=>null};
/** A claim older than this with no recorded outcome is treated as unconfirmed, never as free to book again. */
const CLAIM_SETTLE_MS=2*60_000;
const SENT=(booking?:DiningBooking)=>!!booking&&(booking.status==='booking'||booking.status==='confirmed'||booking.status==='unknown');
const MOVED='That changed while I was working on it. Reply to the latest message';
class Superseded extends Error{}

/** Publishes one message and points it at the workflow revision it describes. */
async function publish(deps:TelegramDiningDeps,owner:string,workflow:Workflow,text:string,bind:boolean){
 const sent=await deps.send(workflow.chatId,text);
 if(bind&&Number.isSafeInteger(sent.message_id))await deps.keyCas(diningKey(owner,sent.message_id!),null,JSON.stringify({workflow:workflow.id,revision:workflow.revision} satisfies Pointer));
}
/**
 * Moves the workflow forward by exactly one step: one question, one consent, or one availability check.
 * `raw` is the stored record this step was decided from (null for a new workflow). The next revision is written
 * first, so every older message stops being answerable before any search or venue page is touched.
 */
async function advance(deps:TelegramDiningDeps,owner:string,raw:string|null,next:Omit<Workflow,'revision'|'stage'>&{revision:number}){
 const key=diningWorkflowKey(owner,next.id),working:Workflow={...next,stage:'working',booking:undefined};
 let held=JSON.stringify(working);
 if(!await deps.keyCas(key,raw,held))throw new Superseded();
 const settle=async(result:Workflow,text:string,bind:boolean)=>{const value=JSON.stringify(result);if(!await deps.keyCas(key,held,value))throw new Superseded();held=value;await publish(deps,owner,result,text,bind);};
 const question=diningQuestion(working.request);
 if(question)return settle({...working,stage:'details'},question,true);
 const availabilityOnly=working.request.intent==='availability_only';
 const google=!availabilityOnly&&working.googleRequested===true;
 const validated={ownerText:working.ownerText,approved:working.approved};
 const query=publicVenueQuery(working.request,validated,google?'maps':'web');
 if(!query){
  const consent=venueSearchConsent(working.request,google?validated:undefined);
  if(!consent)return settle({...working,stage:'details',request:{...working.request,venue:'',area:''}},'What’s the restaurant’s exact name?',true);
  return settle({...working,stage:'search_consent',consentText:consent.text},consent.question,true);
 }
 if(google){
  if(!working.request.venue)return settle({...working,stage:'details'},'Which restaurant should I open in Google Maps?',true);
  return settle({...working,stage:'google_checkout'},googleDiningCheckout(working.request,query),true);
 }
 let venue:DiningVenue|null;
 try{venue=await deps.findVenue(query,{venue:working.request.venue,area:working.request.area});}catch{venue=null;}
 const offeredRoute=bookingRoute(venue??{officialSite:null,bookingLinks:[]});
 const officialVenueUrl=offeredRoute.kind==='venue_browser'?offeredRoute.url:venue?.officialSite??null;
 // For a check, the official origin also anchors eligible provider readings when search found no booking URL.
 const route:BookingRoute=availabilityOnly&&officialVenueUrl?{kind:'venue_browser',url:officialVenueUrl}:offeredRoute;
 const browser=route.kind==='venue_browser'?await deps.browserFor(route,working.request)??NO_DRIVER:NO_DRIVER;
 const booking=await checkDining({id:working.id,conversationId:conversation(working.chatId),request:working.request,venueName:venue?.name||working.request.venue,route,officialVenueUrl,guestName:availabilityOnly?'':await deps.guestName(owner),browser,now:(deps.now??Date.now)(),revision:working.revision});
 const open=availabilityOnly||booking.status==='awaiting_approval'||booking.status==='needs_owner_choice'||booking.status==='no_availability'||booking.handoffReason==='needs_reading'||booking.handoffReason==='read_only';
 return settle({...working,stage:'proposal',booking},diningReply(booking),open);
}

/** Returns false for messages outside dining availability and reservation requests. */
export async function startTelegramDining(deps:TelegramDiningDeps,owner:string,chatId:string,userId:string,text:string):Promise<boolean>{
 if(!isDiningLookup(diningIntentOf(text)))return false;
 let request:DiningRequest;
 try{request=await deps.interpret({text});}catch{await deps.send(chatId,'I couldn’t read that booking request just now. I haven’t searched or booked anything, try again in a bit');return true;}
 if(!isDiningLookup(request.intent))return false;
 try{await advance(deps,owner,null,{id:(deps.id??(()=>crypto.randomUUID()))(),revision:1,chatId,userId,request,ownerText:text.slice(0,2000),approved:[],googleRequested:requestsGoogleDining(text)});}
 catch{await deps.send(chatId,'That didn’t work just now. I haven’t booked anything');}
 return true;
}

/** Returns false when the replied-to message is not a dining step. */
export async function replyTelegramDining(deps:TelegramDiningDeps,owner:string,chatId:string,userId:string,replyToMessageId:number,text:string):Promise<boolean>{
 if(!Number.isSafeInteger(replyToMessageId))return false;
 const pointerRaw=await deps.keyGet(diningKey(owner,replyToMessageId));if(!pointerRaw)return false;
 let pointer:Pointer;try{pointer=JSON.parse(pointerRaw) as Pointer;}catch{return false;}
 if(typeof pointer.workflow!=='string'||!Number.isSafeInteger(pointer.revision))return false;
 const key=diningWorkflowKey(owner,pointer.workflow),raw=await deps.keyGet(key);if(!raw)return false;
 let state:Workflow;try{state=JSON.parse(raw) as Workflow;}catch{return false;}
 if(state.chatId!==chatId||state.userId!==userId){await deps.send(chatId,'That booking belongs to another chat');return true;}
 const answer=text.trim(),now=deps.now??Date.now,booking=state.booking;
 // Set once a booking is claimed. From then on nothing may say or imply that nothing was booked.
 let claimed:{held:string;workflow:Workflow}|null=null;
 try{
  // After a booking was sent, any reply (to any revision) can only read the venue page back. Nothing is sent again.
  if(booking&&SENT(booking)){
   if(booking.status==='confirmed'){await deps.send(chatId,`That’s already booked: ${diningReply(booking).replace(/^Booked: /,'')}`);return true;}
   if(booking.status==='booking'&&now()-(state.claimedAt??0)<CLAIM_SETTLE_MS){await deps.send(chatId,`I’m sending that booking to ${booking.venueName||'the restaurant'} now and won’t send it twice. I’ll tell you what the venue says`);return true;}
   const browser=booking.route.kind==='venue_browser'?await deps.browserFor(booking.route,booking.request):null;
   const read=browser&&!browser.readOnly?await reconcileDining(booking,browser,now()):{...booking,status:'unknown' as const};
   const settled=await deps.keyCas(key,raw,JSON.stringify({...state,booking:read}));
   await deps.send(chatId,settled?diningReply(read):diningReply({...booking,status:'unknown'}));return true;
  }
  if(pointer.revision!==state.revision||state.stage==='working'){await deps.send(chatId,state.stage==='working'?'I’m still working on the latest change. Reply to my next message':'That message is for an older version of this booking, so I haven’t acted on it. Reply to the latest one');return true;}
  if(state.stage==='search_consent'&&state.consentText&&(YES.test(answer)||NO.test(answer))){
   if(NO.test(answer)){
    const next:Workflow={...state,revision:state.revision+1,stage:'details',consentText:undefined,request:{...state.request,venue:'',area:''}};
    if(!await deps.keyCas(key,raw,JSON.stringify(next)))throw new Superseded();
    await publish(deps,owner,next,'Ok, I won’t search for that. What’s the restaurant’s exact name?',true);return true;
   }
   await advance(deps,owner,raw,{...state,revision:state.revision+1,approved:[...state.approved,state.consentText],consentText:undefined});return true;
  }
  if(state.stage==='google_checkout'){
   const checkTrash=/^check trash[.! ]*$/i.test(answer);
   if(CHECK.test(answer)||checkTrash){
    const receipt=await deps.checkGoogleReceipt?.(owner,state.request,checkTrash?'trash':'mail')??'unavailable';
    if(await deps.keyGet(key)!==raw)return true;
    await deps.send(chatId,receipt==='found'
      ?googleDiningReceiptReply(state.request)
      :receipt==='missing'
       ?(checkTrash?'I couldn’t find a matching confirmation in Gmail Trash. Check Google’s booking history before submitting again':'I couldn’t find a matching confirmation in your connected Gmail. If you put it in Trash, reply “check trash”. Check Google’s booking history before submitting again')
       :'I couldn’t check your connected Gmail. You can verify the reservation in Google’s booking history');
    return true;
   }
   if(YES.test(answer)){
    await deps.send(chatId,'Finish with Book in Google after reviewing the contact details and terms. Then reply “check” here');
    return true;
   }
   if(NO.test(answer)){
    if(!await deps.keyCas(key,raw,JSON.stringify({...state,revision:state.revision+1,stage:'details'})))throw new Superseded();
    await deps.send(chatId,'Dropped this request. To check or manage any reservation you made, open Google’s booking history');
    return true;
   }
  }
  if(state.stage==='proposal'&&booking&&(YES.test(answer)||NO.test(answer))){
   if(booking.request.intent==='availability_only'&&YES.test(answer)){
    await deps.send(chatId,'This was an availability check only. Reply “check” if you want me to refresh it.');
    return true;
   }
   if(booking.status!=='awaiting_approval'){
    if(NO.test(answer)){
     if(!await deps.keyCas(key,raw,JSON.stringify({...state,revision:state.revision+1,booking:{...booking,status:'declined'}})))throw new Superseded();
     await deps.send(chatId,'Dropped. I hadn’t booked anything');return true;
    }
    throw new DiningError(409,'not_approvable',booking.handoffReason==='read_only'||booking.handoffReason==='needs_reading'?'I can’t book this one for you. Finish it on the venue’s page':'There’s nothing to confirm yet. Tell me which time you want.');
   }
   const approved=approveDining(booking,{conversationId:conversation(chatId),revision:pointer.revision,answer:YES.test(answer)?'yes':'no',now:now()});
   // Claim on the workflow record before touching the venue site: a second yes, a replay, or a yes that raced an edit finds a different record and stops.
   const workflow:Workflow={...state,booking:approved.claimed,...(approved.run?{claimedAt:now()}:{})},held=JSON.stringify(workflow);
   if(!await deps.keyCas(key,raw,held))throw new Superseded();
   if(!approved.run){await deps.send(chatId,'Dropped. I hadn’t booked anything');return true;}
   claimed={held,workflow};
   const browser=booking.route.kind==='venue_browser'?await deps.browserFor(booking.route,booking.request):null;
   const done=browser&&!browser.readOnly?await approved.run(browser,now):{...approved.claimed,status:'handoff' as const,handoffReason:'unsupported' as const};
   await deps.keyCas(key,held,JSON.stringify({...workflow,booking:done}));
   await deps.send(chatId,diningReply(done));return true;
  }
  if(state.stage==='proposal'&&booking&&CHECK.test(answer)){await advance(deps,owner,raw,{...state,revision:state.revision+1,consentText:undefined});return true;}
  // Anything else is a detail or an edit: re-read it against the request so far, then check again from scratch.
  const request=await deps.interpret({text:answer,previous:state.request});
  if(!isDiningLookup(request.intent)){await deps.send(chatId,'Not sure what to change. Tell me the restaurant, day, time or how many people');return true;}
  await advance(deps,owner,raw,{...state,revision:state.revision+1,request,googleRequested:state.googleRequested||requestsGoogleDining(answer),ownerText:`${state.ownerText}\n${answer}`.slice(0,4000),consentText:undefined});
 }catch(error){
  if(claimed){
   // The booking may have reached the venue. Record and report it as unconfirmed; never as not booked.
   const unknown:DiningBooking={...claimed.workflow.booking!,status:'unknown'};
   try{await deps.keyCas(key,claimed.held,JSON.stringify({...claimed.workflow,booking:unknown}));}catch{/* the claim itself already blocks a second send */}
   await deps.send(chatId,diningReply(unknown));return true;
  }
  if(error instanceof Superseded){
   const latest=await deps.keyGet(key).then(value=>value?JSON.parse(value) as Workflow:null).catch(()=>null);
   await deps.send(chatId,SENT(latest?.booking)?'That booking was already sent, so I won’t send it twice or change it':MOVED);return true;
  }
  await deps.send(chatId,(error instanceof DiningError?error.message:'That didn’t work just now. I haven’t booked anything').replace(/\.$/,''));
 }
 return true;
}
