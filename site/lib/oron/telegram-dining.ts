/**
 * Dining reservations in Telegram.
 *
 * Every step is bound to the bot message the owner replies to, in the same chat and from the same user.
 * A booking is sent at most once: the proposal record is claimed with a compare-and-swap before the venue
 * site is touched, and an unconfirmed result is never retried.
 */
import {DiningError,approveDining,bookingRoute,checkDining,diningIntentOf,diningQuestion,diningReply,publicVenueQuery,venueSearchConsent,type BookingRoute,type DiningBooking,type DiningBrowser,type DiningRequest} from './dining';

export type DiningVenue={name:string;officialSite:string|null;bookingLinks:string[]};
type Stage='details'|'search_consent'|'proposal';
type DiningState={stage:Stage;chatId:string;userId:string;request:DiningRequest;ownerText:string;approved:string[];consentText?:string;booking?:DiningBooking};
export type TelegramDiningDeps={
 send:(chatId:string,text:string)=>Promise<{message_id?:number}>;
 keyGet:(key:string)=>Promise<string|null>;
 /** Compare-and-swap: writes only when the stored value still equals `expected` (null means absent). */
 keyCas:(key:string,expected:string|null,next:string)=>Promise<boolean>;
 interpret:(input:{text:string;previous?:DiningRequest})=>Promise<DiningRequest>;
 /** Public search. It receives only publicVenueQuery output. */
 findVenue:(query:string)=>Promise<DiningVenue|null>;
 /** The controlled browser for a venue's own site, or null when none can drive it (the owner then gets the link). */
 browserFor:(route:BookingRoute)=>DiningBrowser|null;
 guestName:(owner:string)=>Promise<string>;
 now?:()=>number;
 id?:()=>string;
};
export const diningKey=(owner:string,messageId:number)=>`dining:${owner}:${messageId}`;
const conversation=(chatId:string)=>`tg:${chatId}`;
const YES=/^(?:yes|y|yep|yeah|ok|okay|book it|go ahead|confirm|do it)[.! ]*$/i,NO=/^(?:no|n|nope|cancel|drop it|don'?t|stop)[.! ]*$/i;
const NO_DRIVER:DiningBrowser={availability:async()=>({state:'handoff',reason:'unsupported'}),book:async()=>({state:'handoff',reason:'unsupported'}),readback:async()=>null};

async function say(deps:TelegramDiningDeps,owner:string,state:DiningState,text:string,bind:boolean){
 const sent=await deps.send(state.chatId,text);
 if(bind&&Number.isSafeInteger(sent.message_id))await deps.keyCas(diningKey(owner,sent.message_id!),null,JSON.stringify(state));
}

/** Moves the request forward by exactly one step: one question, one consent, or one availability check. */
async function advance(deps:TelegramDiningDeps,owner:string,state:DiningState,revision=1,id?:string){
 const question=diningQuestion(state.request);
 if(question)return say(deps,owner,{...state,stage:'details'},question,true);
 const query=publicVenueQuery(state.request,{ownerText:state.ownerText,approved:state.approved});
 if(!query){
  const consent=venueSearchConsent(state.request);
  if(!consent)return say(deps,owner,{...state,stage:'details',request:{...state.request,venue:'',area:''}},'What’s the restaurant’s exact name?',true);
  return say(deps,owner,{...state,stage:'search_consent',consentText:consent.text},consent.question,true);
 }
 let venue:DiningVenue|null;
 try{venue=await deps.findVenue(query);}catch{venue=null;}
 const route=bookingRoute(venue??{officialSite:null,bookingLinks:[]});
 const browser=route.kind==='venue_browser'?deps.browserFor(route)??NO_DRIVER:NO_DRIVER;
 const booking=await checkDining({id:id??(deps.id??(()=>crypto.randomUUID()))(),conversationId:conversation(state.chatId),request:state.request,venueName:venue?.name||state.request.venue,route,guestName:await deps.guestName(owner),browser,now:(deps.now??Date.now)(),revision});
 const open=booking.status==='awaiting_approval'||booking.status==='needs_owner_choice'||booking.status==='no_availability';
 return say(deps,owner,{...state,stage:'proposal',booking},diningReply(booking),open);
}

/** Returns false when the message is not a reservation request, so normal handling (including Calendar) continues. */
export async function startTelegramDining(deps:TelegramDiningDeps,owner:string,chatId:string,userId:string,text:string):Promise<boolean>{
 if(diningIntentOf(text)!=='reservation')return false;
 let request:DiningRequest;
 try{request=await deps.interpret({text});}catch{await deps.send(chatId,'I couldn’t read that booking request just now. Nothing is booked, try again in a bit');return true;}
 if(request.intent!=='reservation')return false;
 await advance(deps,owner,{stage:'details',chatId,userId,request,ownerText:text.slice(0,2000),approved:[]});
 return true;
}

/** Returns false when the replied-to message is not a dining step. */
export async function replyTelegramDining(deps:TelegramDiningDeps,owner:string,chatId:string,userId:string,replyToMessageId:number,text:string):Promise<boolean>{
 if(!Number.isSafeInteger(replyToMessageId))return false;
 const key=diningKey(owner,replyToMessageId),raw=await deps.keyGet(key);if(!raw)return false;
 let state:DiningState;try{state=JSON.parse(raw) as DiningState;}catch{return false;}
 if(state.chatId!==chatId||state.userId!==userId){await deps.send(chatId,'That booking belongs to another chat');return true;}
 const answer=text.trim(),now=deps.now??Date.now;
 try{
  if(state.stage==='search_consent'&&state.consentText&&(YES.test(answer)||NO.test(answer))){
   if(NO.test(answer)){await say(deps,owner,{...state,stage:'details',consentText:undefined,request:{...state.request,venue:'',area:''}},'Ok, I won’t search for that. What’s the restaurant’s exact name?',true);return true;}
   await advance(deps,owner,{...state,approved:[...state.approved,state.consentText],consentText:undefined});return true;
  }
  const booking=state.booking;
  if(state.stage==='proposal'&&booking&&(YES.test(answer)||NO.test(answer))){
   if(booking.status!=='awaiting_approval'){
    if(NO.test(answer)){await deps.send(chatId,'Dropped, nothing was booked');await deps.keyCas(key,raw,JSON.stringify({...state,booking:{...booking,status:'declined'}}));return true;}
    throw new DiningError(409,'not_approvable',booking.status==='booking'||booking.status==='confirmed'||booking.status==='unknown'?'That booking was already sent, so I won’t send it twice.':'There’s nothing to confirm yet. Tell me which time you want.');
   }
   const approved=approveDining(booking,{conversationId:conversation(chatId),revision:booking.revision,answer:YES.test(answer)?'yes':'no',now:now()});
   // Claim before touching the venue site: a second yes, or a replay, finds the claimed record and stops.
   if(!await deps.keyCas(key,raw,JSON.stringify({...state,booking:approved.claimed})))throw new DiningError(409,'not_approvable','That booking was already sent, so I won’t send it twice.');
   if(!approved.run){await deps.send(chatId,diningReply(approved.claimed));return true;}
   const browser=booking.route.kind==='venue_browser'?deps.browserFor(booking.route):null;
   const done=browser?await approved.run(browser,now):{...approved.claimed,status:'handoff' as const,handoffReason:'unsupported' as const};
   await deps.keyCas(key,JSON.stringify({...state,booking:approved.claimed}),JSON.stringify({...state,booking:done}));
   await deps.send(chatId,diningReply(done));return true;
  }
  if(booking&&(booking.status==='booking'||booking.status==='confirmed'||booking.status==='unknown'))throw new DiningError(409,'not_editable','That booking was already sent. I can’t change it from here.');
  // Anything else is a detail or an edit: re-read it against the request so far, then check again from scratch.
  const request=await deps.interpret({text:answer,previous:state.request});
  if(request.intent!=='reservation'){await deps.send(chatId,'Not sure what to change. Tell me the restaurant, day, time or how many people');return true;}
  await advance(deps,owner,{...state,request,ownerText:`${state.ownerText}\n${answer}`.slice(0,4000),consentText:undefined,booking:undefined},(booking?.revision??0)+1,booking?.id);
 }catch(error){
  await deps.send(chatId,(error instanceof DiningError?error.message:'That didn’t work just now. Nothing was booked').replace(/\.$/,''));
 }
 return true;
}
