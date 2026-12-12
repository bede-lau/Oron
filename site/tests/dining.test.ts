import test from 'node:test';
import assert from 'node:assert/strict';
import {DiningError,venueSearchConsent,approveDining,availabilityFromEvidence,bookingRoute,checkDining,diningIdempotencyKey,diningIntentOf,diningQuestion,diningReply,editDining,interpretDiningRequest,missingDiningFields,normalizeAvailabilityPage,publicVenueQuery,reconcileDining,type Availability,type BookingResult,type DiningBrowser,type DiningRequest} from '../lib/oron/dining.ts';
import type {Data} from '../lib/oron/store.ts';

const reply=(value:unknown):Data=>({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
const request:DiningRequest={intent:'reservation',venue:'Blue Heron',area:'Sheffield',partySize:4,date:'2026-12-04',time:'19:30',timeZone:'Europe/London',notes:''};
const SITE='https://blueheron.example/book';
const route=bookingRoute({officialSite:'https://blueheron.example',bookingLinks:[SITE]});
const terms={deposit:'none' as const,cancellation:'Free cancellation up to 24 hours before'};
/** Fixture venue site. It records every call; nothing leaves the process. */
function venue(options:{availability?:Availability;book?:BookingResult|Error;readback?:{reference:string;slot:string;partySize:number}|null|Error}={}){
 const calls:{kind:string;input:Record<string,unknown>}[]=[];
 const browser:DiningBrowser={
  availability:async input=>{calls.push({kind:'availability',input});return options.availability??{state:'available',slot:input.time,terms};},
  book:async input=>{calls.push({kind:'book',input});if(options.book instanceof Error)throw options.book;return options.book??{state:'confirmed',reference:'BH-1001',slot:input.slot,partySize:input.partySize};},
  readback:async input=>{calls.push({kind:'readback',input});if(options.readback instanceof Error)throw options.readback;return options.readback===undefined?{reference:'BH-1001',slot:'19:30',partySize:4}:options.readback;}
 };
 return {browser,calls,count:(kind:string)=>calls.filter(call=>call.kind===kind).length};
}
const check=(v:ReturnType<typeof venue>,overrides:Partial<Parameters<typeof checkDining>[0]>={})=>checkDining({id:'booking-1',conversationId:'tg:100',request,venueName:'Blue Heron',route,guestName:'Alex',browser:v.browser,now:1000,...overrides});
const yes={conversationId:'tg:100',revision:1,answer:'yes' as const,now:2000};
const code=(expected:string)=>(error:unknown)=>error instanceof DiningError&&error.code===expected;

test('reservation intent is separated from calendar-only dinners, in varied and multilingual phrasing',()=>{
 for(const text of ['book a table for 4 at Blue Heron on Friday 7:30pm','Can you reserve dinner at Nobu tomorrow?','get us a reservation at the tapas place','table for two at Luigi’s restaurant tonight','帮我订位 晚餐 四个人','réserver une table au restaurant ce soir','make a dinner booking for six'])assert.equal(diningIntentOf(text),'reservation',text);
 for(const text of ['add dinner with Sam to my calendar Friday 7pm','put the restaurant booking in my calendar','I already booked a table at Nobu, schedule the event','we have reserved dinner, block 7 to 9 in my diary','dinner at 8, no need to book, just add an event','don’t book the restaurant, create a calendar event for lunch'])assert.equal(diningIntentOf(text),'calendar_only',text);
 for(const text of ['book a meeting room for 4','what should I cook for dinner?','reserve a train seat','is Blue Heron a good restaurant?','book a table tennis court'])assert.equal(diningIntentOf(text),'none',text);
});

test('the Terra dining_request role is used only for reservations and its output is validated in code',async()=>{
 const sent:{role:string;body:Data}[]=[];
 const call=(value:unknown)=>async(role:string,body:Data)=>{sent.push({role,body});return reply(value);};
 const base={today:'2026-11-24',defaultTimeZone:'Europe/London'};
 assert.equal((await interpretDiningRequest({...base,text:'add dinner with Sam to my calendar',call:call({intent:'reservation'}) as never})).intent,'calendar_only');
 assert.equal((await interpretDiningRequest({...base,text:'what is the weather',call:call({intent:'reservation'}) as never})).intent,'none');
 assert.equal(sent.length,0);
 const good=await interpretDiningRequest({...base,text:'book a table for 4 at Blue Heron Sheffield on 4 Dec at 7:30pm',call:call({intent:'reservation',venue:'Blue Heron',area:'Sheffield',partySize:4,date:'2026-12-04',time:'19:30',timeZone:'',notes:''}) as never});
 assert.deepEqual(good,request);
 assert.equal(sent[0].role,'dining_request');assert.match(String(sent[0].body.instructions),/never guess a venue, party size, date or time/);
 const bad=await interpretDiningRequest({...base,text:'book a table at Blue Heron',call:call({intent:'reservation',venue:'Blue Heron',area:'',partySize:400,date:'2026-02-31',time:'25:00',timeZone:'Mars/Olympus',notes:''}) as never});
 assert.deepEqual([bad.partySize,bad.date,bad.time,bad.timeZone],[null,'','','Europe/London']);
 assert.deepEqual(missingDiningFields(bad),['partySize','date','time']);assert.equal(diningQuestion(bad),'How many people?');
 assert.equal((await interpretDiningRequest({...base,text:'book a table at Blue Heron',call:call({intent:'reservation',venue:'Blue Heron',area:'',partySize:2,date:'2026-11-01',time:'19:00',timeZone:'',notes:''}) as never})).date,'');
 // Clarification keeps earlier details; the model may narrow to calendar_only but garbage output never invents fields.
 const followUp=await interpretDiningRequest({...base,text:'six of us',previous:bad,call:call({intent:'reservation',venue:'',area:'',partySize:6,date:'',time:'',timeZone:'',notes:''}) as never});
 assert.deepEqual([followUp.venue,followUp.partySize],['Blue Heron',6]);
 assert.equal((await interpretDiningRequest({...base,text:'book dinner at Nobu',call:call({intent:'calendar_only'}) as never})).intent,'calendar_only');
 const garbage=await interpretDiningRequest({...base,text:'book dinner at Nobu',call:(async()=>({output:[]})) as never});
 assert.deepEqual([garbage.intent,garbage.venue,garbage.partySize],['reservation','',null]);assert.equal(diningQuestion(garbage),'Which restaurant, or which area should I look in?');
});

test('public venue search sends only a plain venue and area the owner wrote or approved',()=>{
 const said='book a table for 4 at blue  heron in Sheffield on 4 Dec, anniversary, peanut allergy';
 const query=publicVenueQuery({...request,notes:'anniversary, peanut allergy'},{ownerText:said});
 assert.equal(query,'Blue Heron Sheffield restaurant official website reservations');
 // Model-chosen text the owner never wrote is not sent.
 assert.equal(publicVenueQuery({...request,venue:'Blue Heron Private Dining for Alex Example'},{ownerText:said}),null);
 assert.equal(publicVenueQuery({...request,area:'12 Secret Lane'},{ownerText:said}),null);
 // Even when the owner wrote it, addresses, handles, links and long numbers are not plain names.
 for(const venue of ['Blue Heron (ask for alex@example.com)','Blue Heron +44 7700 900123','https://blueheron.example','Blue Heron #invite-8f3a91c2','Blue Heron 07700900123'])assert.equal(publicVenueQuery({...request,venue},{ownerText:`book ${venue} in Sheffield`}),null,venue);
 // Owner approval covers exactly the text shown, nothing else.
 const guessed={...request,venue:'The Blue Heron Kitchen',area:''};
 assert.deepEqual(venueSearchConsent(guessed),{text:'The Blue Heron Kitchen',question:'Search the web for “The Blue Heron Kitchen”?'});
 assert.equal(publicVenueQuery(guessed,{ownerText:said}),null);
 assert.equal(publicVenueQuery(guessed,{ownerText:said,approved:['The Blue Heron Kitchen']}),'The Blue Heron Kitchen restaurant official website reservations');
 assert.equal(publicVenueQuery(guessed,{ownerText:said,approved:['Blue Heron']}),null);
 assert.equal(venueSearchConsent({...request,venue:'x@y.example',area:''}),null);
 assert.equal(publicVenueQuery({...request,venue:'',area:'Sheffield'},{ownerText:said}),'Sheffield restaurant official website reservations');
});

test('only the venue’s own https site is driven; platforms and partner-only APIs go to the owner',()=>{
 assert.deepEqual(route,{kind:'venue_browser',url:SITE});
 assert.deepEqual(bookingRoute({officialSite:'https://www.blueheron.example',bookingLinks:['https://book.blueheron.example/t']}),{kind:'venue_browser',url:'https://book.blueheron.example/t'});
 assert.deepEqual(bookingRoute({officialSite:'https://blueheron.example',bookingLinks:['https://www.opentable.co.uk/r/blue-heron']}),{kind:'owner_handoff',url:'https://www.opentable.co.uk/r/blue-heron',reason:'third_party_platform'});
 assert.deepEqual(bookingRoute({officialSite:'https://blueheron.example',bookingLinks:['https://www.google.com/maps/reserve/v/dine/c/abc']}).kind,'owner_handoff');
 for(const api of ['https://platform.opentable.com/sync/v2/booking','https://mapsbooking.googleapis.com/v1alpha/x','https://api.opentable.com/x'])assert.deepEqual(bookingRoute({officialSite:'https://blueheron.example',bookingLinks:[api]}),{kind:'owner_handoff',url:null,reason:'partner_only_api'});
 assert.equal(bookingRoute({officialSite:'https://www.opentable.com/r/x',bookingLinks:['https://www.opentable.com/r/x']}).kind,'owner_handoff');
 assert.deepEqual(bookingRoute({officialSite:'https://blueheron.example',bookingLinks:['http://blueheron.example/book','javascript:alert(1)']}),{kind:'owner_handoff',url:null,reason:'unsafe_link'});
 assert.deepEqual(bookingRoute({officialSite:'https://blueheron.example',bookingLinks:['https://evil.example/blueheron.example/book']}),{kind:'owner_handoff',url:'https://blueheron.example/',reason:'no_official_site'});
 assert.deepEqual(bookingRoute({officialSite:null,bookingLinks:[]}),{kind:'owner_handoff',url:null,reason:'no_official_site'});
});

test('available: the proposal shows exact time, party, venue and terms, and says it is not booked',async()=>{
 const v=venue(),booking=await check(v);
 assert.equal(booking.status,'awaiting_approval');assert.equal(v.count('book'),0);
 const text=diningReply(booking);
 assert.match(text,/^Blue Heron has a table, not booked yet/);
 for(const part of ['Fri, 4 Dec 2026, 19:30 (Europe/London)','4 people','Under: Alex','Deposit: none','Cancellation: Free cancellation up to 24 hours before','Reply yes to book it'])assert.equal(text.includes(part),true,part);
 assert.equal(/\bBooked:|confirmed/.test(text),false);assert.equal(/—|\.$/.test(text),false);
 assert.deepEqual(v.calls[0].input,{url:SITE,date:'2026-12-04',time:'19:30',partySize:4,timeZone:'Europe/London'});
});

test('no slots, changed slot, uncertain availability and handoffs never produce an approvable proposal',async()=>{
 const none=await check(venue({availability:{state:'no_slots'}}));
 assert.equal(none.status,'no_availability');assert.match(diningReply(none),/shows nothing for 4 on Fri, 4 Dec 2026 around 19:30/);
 const changed=await check(venue({availability:{state:'changed_slot',slots:['19:00','20:15','bad'],terms}}));
 assert.deepEqual([changed.status,changed.alternatives,changed.proposal],['needs_owner_choice',['19:00','20:15'],null]);assert.match(diningReply(changed),/doesn’t have 19:30\. It shows 19:00, 20:15\. Which one\?/);
 // The site answers "available" with a different time: treated as a changed slot, never silently accepted.
 const shifted=await check(venue({availability:{state:'available',slot:'19:45',terms}}));assert.deepEqual([shifted.status,shifted.alternatives],['needs_owner_choice',['19:45']]);
 const unsure=await check(venue({availability:{state:'uncertain'}}));assert.equal(unsure.status,'failed');assert.equal(unsure.handoffReason,'availability_unclear');
 for(const reason of ['login','captcha','payment','terms','unsupported'] as const){const b=await check(venue({availability:{state:'handoff',reason}}));assert.equal(b.status,'handoff');assert.match(diningReply(b),/Nothing is booked, you’ll need to finish it yourself\nhttps:\/\/blueheron\.example\/book$/);}
 const deposit=await check(venue({availability:{state:'available',slot:'19:30',terms:{deposit:'required',cancellation:'x'}}}));assert.deepEqual([deposit.status,deposit.handoffReason],['handoff','payment']);
 const unknownDeposit=await check(venue({availability:{state:'available',slot:'19:30',terms:{deposit:'unknown',cancellation:''}}}));assert.equal(unknownDeposit.status,'handoff');
 const platform=venue(),handed=await check(platform,{route:bookingRoute({officialSite:'https://blueheron.example',bookingLinks:['https://www.opentable.co.uk/r/blue-heron']})});
 assert.equal(handed.status,'handoff');assert.equal(platform.calls.length,0);assert.match(diningReply(handed),/platform I’m not allowed to drive/);
 for(const b of [none,changed,shifted,unsure,deposit,handed])assert.throws(()=>approveDining(b,yes),code('not_approvable'));
 const incomplete=await check(venue(),{request:{...request,partySize:null}});assert.equal(incomplete.status,'needs_details');assert.equal(diningReply(incomplete),'How many people?');
});

test('approval is bound to conversation, revision and freshness; no drops it',async()=>{
 const v=venue(),booking=await check(v);
 assert.throws(()=>approveDining(booking,{...yes,conversationId:'tg:999'}),code('wrong_conversation'));
 assert.throws(()=>approveDining(booking,{...yes,revision:2}),code('stale_revision'));
 assert.throws(()=>approveDining(booking,{...yes,now:booking.expiresAt}),code('expired'));
 const declined=approveDining(booking,{...yes,answer:'no'});
 assert.deepEqual([declined.claimed.status,declined.run],['declined',null]);assert.equal(diningReply(declined.claimed),'Dropped, nothing was booked');assert.equal(v.count('book'),0);
});

test('receipt path: one booking with a stable key, confirmed only after the venue page reads back the same booking',async()=>{
 const v=venue(),booking=await check(v),approved=approveDining(booking,yes);
 assert.equal(approved.claimed.status,'booking');
 const done=await approved.run!(v.browser,()=>3000);
 assert.equal(done.status,'confirmed');assert.deepEqual(done.receipt,{reference:'BH-1001',slot:'19:30',partySize:4,verifiedAt:3000});
 assert.equal(diningReply(done),'Booked: Blue Heron, Fri, 4 Dec 2026 at 19:30 for 4');
 assert.equal(v.count('book'),1);
 assert.deepEqual(v.calls.find(call=>call.kind==='book')!.input,{url:SITE,date:'2026-12-04',slot:'19:30',partySize:4,timeZone:'Europe/London',guestName:'Alex',idempotencyKey:diningIdempotencyKey(booking)});
 // No duplicate: the claimed and finished records refuse a second approval.
 for(const record of [approved.claimed,done])assert.throws(()=>approveDining(record,yes),e=>code('not_approvable')(e)&&/won’t send it twice/.test((e as Error).message));
 assert.equal(v.count('book'),1);
});

test('an unverified confirmation is unknown, is never retried, and is resolved by read-back only',async()=>{
 const cases:Parameters<typeof venue>[0][]=[{book:{state:'uncertain'},readback:null},{book:new Error('socket hang up'),readback:null},{readback:null},{readback:{reference:'BH-1001',slot:'20:00',partySize:4}},{readback:{reference:'BH-1001',slot:'19:30',partySize:2}},{readback:{reference:'OTHER-9',slot:'19:30',partySize:4}},{readback:{reference:'',slot:'19:30',partySize:4}},{readback:new Error('timeout')}];
 for(const options of cases){
  const v=venue(options),done=await approveDining(await check(v),yes).run!(v.browser,()=>3000);
  assert.equal(done.status,'unknown',JSON.stringify(options));assert.equal(done.receipt,null);assert.equal(v.count('book'),1);
  assert.match(diningReply(done),/I sent the booking to Blue Heron but couldn’t confirm it, so it may or may not be booked\. I haven’t retried/);assert.equal(/\bBooked\b/.test(diningReply(done)),false);
  assert.throws(()=>approveDining(done,yes),code('not_approvable'));
 }
 // The site timed out but did take the booking: read-back alone confirms it, with no second booking call.
 const v=venue({book:new Error('timeout')}),done=await approveDining(await check(v),yes).run!(v.browser,()=>3000);
 assert.equal(done.status,'confirmed');assert.equal(v.count('book'),1);
 const lost=venue({book:{state:'uncertain'},readback:null}),unknown=await approveDining(await check(lost),yes).run!(lost.browser,()=>3000);
 const later=venue(),resolved=await reconcileDining(unknown,later.browser,4000);
 assert.deepEqual([resolved.status,resolved.receipt?.reference,later.count('book')],['confirmed','BH-1001',0]);
 assert.equal((await reconcileDining(unknown,venue({readback:null}).browser,4000)).status,'unknown');
 assert.equal((await reconcileDining(resolved,venue({readback:null}).browser,5000)).status,'confirmed');
});

test('rejection and mid-booking handoff are reported as not booked',async()=>{
 const rejected=venue({book:{state:'rejected'}}),failed=await approveDining(await check(rejected),yes).run!(rejected.browser,()=>3000);
 assert.equal(failed.status,'failed');assert.equal(diningReply(failed),'Blue Heron didn’t accept the booking. Nothing is booked');assert.equal(rejected.count('readback'),0);
 const wall=venue({book:{state:'handoff',reason:'captcha'}}),handed=await approveDining(await check(wall),yes).run!(wall.browser,()=>3000);
 assert.deepEqual([handed.status,handed.handoffReason],['handoff','captcha']);assert.match(diningReply(handed),/the site has a captcha\. Nothing is booked/);
});

test('guest edits make a new revision that needs a fresh availability check and a fresh yes',async()=>{
 const v=venue(),booking=await check(v);
 assert.throws(()=>editDining(booking,{conversationId:'tg:100',revision:1,now:2000,partySize:0}),code('invalid_party'));
 assert.throws(()=>editDining(booking,{conversationId:'tg:100',revision:1,now:2000,time:'7pm'}),code('invalid_time'));
 assert.throws(()=>editDining(booking,{conversationId:'tg:999',revision:1,now:2000,partySize:6}),code('wrong_conversation'));
 const edit=editDining(booking,{conversationId:'tg:100',revision:1,now:2000,partySize:6});
 assert.deepEqual([edit.request.partySize,edit.revision,edit.guestName],[6,2,'Alex']);
 const next=await check(v,{request:edit.request,revision:edit.revision,guestName:edit.guestName,now:2000});
 assert.equal(next.proposal!.partySize,6);assert.match(diningReply(next),/6 people/);
 assert.equal(v.calls.filter(call=>call.kind==='availability').at(-1)!.input.partySize,6);
 // The yes for the old proposal no longer applies.
 assert.throws(()=>approveDining(next,yes),code('stale_revision'));
 const done=await approveDining(next,{...yes,revision:2}).run!(venue({book:{state:'confirmed',reference:'BH-2',slot:'19:30',partySize:6},readback:{reference:'BH-2',slot:'19:30',partySize:6}}).browser,()=>3000);
 assert.equal(done.receipt!.partySize,6);
 assert.throws(()=>editDining(done,{conversationId:'tg:100',revision:2,now:2500,partySize:2}),code('not_editable'));
});

test('read-only availability: only a fresh reading of the venue\'s own page with the exact day, party and branch counts',async()=>{
 const {availabilityFromEvidence,normalizeAvailabilityPage,readOnlyDiningBrowser,checkDining:check,approveDining:approve,diningReply:reply}=await import('../lib/oron/dining.ts');
 const page=normalizeAvailabilityPage({url:'https://blueheron.example/book?invite=PRIVATE#x',venue:'  Blue   Heron ',branch:'Sheffield City Centre',date:'2026-12-04',partySize:'4',slots:['7:30 pm','19.00','20:15','7:30 PM','lunch','25:00'],blocker:null})!;
 assert.deepEqual(page,{url:'https://blueheron.example/book',origin:'https://blueheron.example',venue:'Blue Heron',branch:'Sheffield City Centre',date:'2026-12-04',partySize:4,slots:['19:00','19:30','20:15'],soldOut:false,blocker:null});
 assert.equal(normalizeAvailabilityPage({url:'http://blueheron.example/book'}),null);
 assert.equal(normalizeAvailabilityPage({url:'https://blueheron.example/book',date:'4 Dec',partySize:'four',slots:[]})!.date,'');
 const reading={id:'r1',deviceId:'d1',readAt:1000,...page},want={url:'https://blueheron.example/book',date:'2026-12-04',time:'19:30',partySize:4,area:'Sheffield'};
 const found=availabilityFromEvidence(reading,want,2000);
 assert.equal(found.state,'available');assert.deepEqual(found.state==='available'&&found.evidence,{url:'https://blueheron.example/book',branch:'Sheffield City Centre',date:'2026-12-04',partySize:4,slots:['19:00','19:30','20:15'],readAt:1000});
 assert.deepEqual(availabilityFromEvidence(reading,{...want,time:'18:00'},2000),{state:'changed_slot',slots:['19:00','19:30','20:15'],terms:{deposit:'unknown',cancellation:''}});
 // Empty parsed times alone never mean sold out; only the page's own words do.
 const empty=availabilityFromEvidence({...reading,slots:[]},want,2000);
 assert.equal(empty.state,'needs_reading');assert.equal(empty.state==='needs_reading'&&empty.shown?.unverified,'times');
 assert.deepEqual(availabilityFromEvidence({...reading,slots:[],soldOut:true},want,2000),{state:'no_slots'});
 assert.equal(normalizeAvailabilityPage({url:'https://blueheron.example/book',soldOut:true,slots:['19:30']})!.soldOut,false,'listed times override a sold-out phrase');
 // A requested branch needs positive identity: the page's branch or its address path. Same origin is not enough.
 const noBranch=availabilityFromEvidence({...reading,branch:''},want,2000);
 assert.equal(noBranch.state,'needs_reading');assert.equal(noBranch.state==='needs_reading'&&noBranch.shown?.unverified,'branch');
 assert.equal(availabilityFromEvidence({...reading,branch:'',url:'https://blueheron.example/sheffield/book'},want,2000).state,'available');
 assert.equal(availabilityFromEvidence({...reading,branch:'',url:'https://blueheron.example/leeds/book'},want,2000).state,'needs_reading');
 // An apostrophe in the owner's wording does not hide the branch the page or its address names, and another branch still never counts.
 const cross={...want,area:"King’s Cross"};
 assert.equal(availabilityFromEvidence({...reading,branch:'',url:'https://blueheron.example/kings-cross/book'},cross,2000).state,'available');
 assert.equal(availabilityFromEvidence({...reading,branch:"King's Cross"},cross,2000).state,'available');
 assert.equal(availabilityFromEvidence({...reading,branch:'Shoreditch',url:'https://blueheron.example/kings-cross/book'},cross,2000).state,'needs_reading');
 assert.equal(availabilityFromEvidence({...reading,branch:'',url:'https://blueheron.example/kings-road/book'},cross,2000).state,'needs_reading');
 assert.equal(availabilityFromEvidence({...reading,branch:'Leeds',url:'https://blueheron.example/sheffield/book'},want,2000).state,'needs_reading','a contrary selected branch beats the path');
 assert.equal(availabilityFromEvidence({...reading,branch:''},{...want,area:''},2000).state,'available','no branch was requested');
 for(const [label,evidence,request] of [
  ['none',null,want],['other site',{...reading,origin:'https://evil.example'},want],['stale',reading,want,1000+10*60_000] as never,['future',{...reading,readAt:999_999},want]
 ] as [string,typeof reading|null,typeof want,number?][])assert.deepEqual(availabilityFromEvidence(evidence,request,label==='stale'?1000+10*60_000:2000),{state:'needs_reading'},label);
 for(const [label,evidence,request] of [['day',reading,{...want,date:'2026-12-05'}],['party',reading,{...want,partySize:5}],['branch',reading,{...want,area:'Leeds'}]] as [string,typeof reading,typeof want][]){
  const mismatch=availabilityFromEvidence(evidence,request,2000);assert.equal(mismatch.state,'needs_reading',label);assert.ok(mismatch.state==='needs_reading'&&mismatch.shown,label);
 }
 assert.deepEqual(availabilityFromEvidence({...reading,date:''},want,2000),{state:'handoff',reason:'unsupported'});
 assert.deepEqual(availabilityFromEvidence({...reading,partySize:null},want,2000),{state:'handoff',reason:'unsupported'});
 assert.deepEqual(availabilityFromEvidence({...reading,blocker:'login'},want,2000),{state:'handoff',reason:'login'});
 // Through the workflow: evidence is preserved, the reply never says booked, and it can never be approved.
 const browser=readOnlyDiningBrowser(async()=>reading,'Sheffield',()=>2000);
 const request={intent:'reservation' as const,venue:'Blue Heron',area:'Sheffield',partySize:4,date:'2026-12-04',time:'19:30',timeZone:'Europe/London',notes:''};
 const booking=await check({id:'b',conversationId:'c',request,venueName:'Blue Heron',route:{kind:'venue_browser',url:'https://blueheron.example/book'},guestName:'Alex',browser,now:2000});
 assert.equal(booking.status,'handoff');assert.equal(booking.handoffReason,'read_only');assert.deepEqual(booking.evidence?.slots,['19:00','19:30','20:15']);
 assert.equal(reply(booking),'Blue Heron (Sheffield City Centre) shows 19:30 for 4 people on Fri, 4 Dec 2026, read from your browser at 01:00. It isn’t booked: I can’t book this site for you yet, so finish it on the venue’s page\nhttps://blueheron.example/book');
 assert.throws(()=>approve(booking,{conversationId:'c',revision:1,answer:'yes',now:2000}),/nothing to approve/i);
 assert.deepEqual(await browser.book({url:'https://blueheron.example/book',date:'2026-12-04',slot:'19:30',partySize:4,timeZone:'Europe/London',guestName:'Alex',idempotencyKey:'k'}),{state:'handoff',reason:'unsupported'});
 const unread=await check({id:'b',conversationId:'c',request,venueName:'Blue Heron',route:{kind:'venue_browser',url:'https://blueheron.example/book'},guestName:'',browser:readOnlyDiningBrowser(async()=>null,'Sheffield',()=>2000),now:2000});
 assert.match(reply(unread),/^I can read Blue Heron’s table times from your paired browser, but I can’t book it for you\. Open the booking page there, pick Fri, 4 Dec 2026 and 4 people, press “Read table times”/);
});

test('read-only availability wording: an unverified branch or unreadable times is never reported as available or full',async()=>{
 const {readOnlyDiningBrowser,checkDining:check,diningReply:reply}=await import('../lib/oron/dining.ts');
 const base={id:'r1',deviceId:'d1',readAt:1000,url:'https://blueheron.example/book',origin:'https://blueheron.example',venue:'Blue Heron',branch:'',date:'2026-12-04',partySize:4,slots:['19:30'],soldOut:false,blocker:null};
 const request={intent:'reservation' as const,venue:'Blue Heron',area:'Sheffield',partySize:4,date:'2026-12-04',time:'19:30',timeZone:'Europe/London',notes:''};
 const run=(reading:typeof base)=>check({id:'b',conversationId:'c',request,venueName:'Blue Heron',route:{kind:'venue_browser',url:'https://blueheron.example/book'},guestName:'',browser:readOnlyDiningBrowser(async()=>reading,'Sheffield',()=>2000),now:2000});
 const branch=await run(base);assert.equal(branch.status,'handoff');assert.equal(branch.proposal,null);
 assert.match(reply(branch),/doesn’t say which branch it’s for, so I can’t tell if that’s Sheffield\. Nothing is booked/);
 const times=await run({...base,branch:'Sheffield',slots:[]});assert.equal(times.status,'handoff');
 assert.match(reply(times),/couldn’t find any times on it\. That doesn’t mean it’s full/);
 const full=await run({...base,branch:'Sheffield',slots:[],soldOut:true});assert.equal(full.status,'no_availability');
});

test('historical dining names preserve repeated venue words and branch phrases',async()=>{
 const {providerPageNames}=await import('../lib/oron/dining.ts');
 for(const [word,other,area] of [['North','House','Market Row'],['Lake','Hall','High Street'],['Blue','Room','King’s Cross']]){
  const venue=word+' '+word+' '+other;
  assert.equal(providerPageNames({venue:area+' '+venue,branch:''},venue,area),true);
  assert.equal(providerPageNames({venue:'',branch:area+' '+venue},venue+' '+area,area),true);
  assert.equal(providerPageNames({venue:area+' '+word+' '+other,branch:''},venue,area),false,word);
 }
});

test("provider slot evidence must name the exact venue and branch", () => {
  const now = Date.parse("2027-02-03T10:00:00Z");
  const request = {
    url: "https://example.test/blue-heron", venue: "Blue Heron", area: "Harbour",
    date: "2027-02-04", time: "19:00", partySize: 2,
  };
  const fromPage = (venue: string) => {
    const page = normalizeAvailabilityPage({
      url: "https://www.sevenrooms.com/explore/fixture/reservations/fixture",
      provider: "sevenrooms", venue, branch: "Harbour", date: request.date,
      partySize: request.partySize, slots: [request.time],
    });
    assert.ok(page);
    return { ...page, id: "fixture-reading", deviceId: "fixture-device", readAt: now };
  };
  const mismatched = availabilityFromEvidence(fromPage("Blue Heron Café Harbour"), request, now);
  assert.equal(mismatched.state, "needs_reading");
  const exact = availabilityFromEvidence(fromPage("Blue Heron Harbour"), request, now);
  assert.equal(exact.state, "available");
});
