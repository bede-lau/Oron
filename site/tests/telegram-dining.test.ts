import test from 'node:test';
import assert from 'node:assert/strict';
import {diningKey,recentDiningDetail,replyTelegramDining,startTelegramDining,type DiningVenue,type TelegramDiningDeps} from '../lib/oron/telegram-dining.ts';
import {diningIntentOf,interpretDiningRequest,normalizeAvailabilityPage,officialSiteFrom,readOnlyDiningBrowser,type Availability,type BookingResult,type DiningBrowser,type DiningRequest} from '../lib/oron/dining.ts';

const full:DiningRequest={intent:'reservation',venue:'Blue Heron',area:'Sheffield',partySize:4,date:'2026-12-04',time:'19:30',timeZone:'Europe/London',notes:''};
const ASK='book a table for 4 at Blue Heron in Sheffield on 4 Dec at 7:30pm';
const terms={deposit:'none' as const,cancellation:'Free up to 24 hours before'};
function harness(options:{requests?:DiningRequest[];venue?:DiningVenue|null;availability?:Availability[];book?:BookingResult;driver?:boolean;slowBook?:boolean;slowCheck?:boolean}={}){
 const sent:{chatId:string;text:string;id:number}[]=[],keys=new Map<string,string>(),queries:string[]=[],calls:string[]=[],parties:number[]=[],interpreted:{text:string;previous?:DiningRequest}[]=[];
 const requests=[...(options.requests??[full])],availability=[...(options.availability??[])];let next=500,booked:{slot:string;partySize:number}|null=null;
 const browser:DiningBrowser={
  availability:async input=>{calls.push(`availability:${input.partySize}@${input.time}`);if(options.slowCheck)await new Promise(resolve=>setTimeout(resolve,10));return availability.shift()??{state:'available',slot:input.time,terms};},
  book:async input=>{calls.push(`book:${input.idempotencyKey}`);parties.push(input.partySize);booked={slot:input.slot,partySize:input.partySize};if(options.slowBook)await new Promise(resolve=>setTimeout(resolve,10));return options.book??{state:'confirmed',reference:'BH-1',slot:input.slot,partySize:input.partySize};},
  readback:async()=>{calls.push('readback');return booked?{reference:'BH-1',...booked}:null;}
 };
 const deps:TelegramDiningDeps={
  send:async(chatId,text)=>{const id=next++;sent.push({chatId,text,id});return {message_id:id};},
  keyGet:async key=>keys.get(key)??null,
  keyCas:async(key,expected,value,guard)=>{if((keys.get(key)??null)!==expected||guard&&keys.get(guard.key)!==guard.value)return false;keys.set(key,value);return true;},
  interpret:async input=>{interpreted.push(input);return requests.length>1?requests.shift()!:requests[0];},
  findVenue:async query=>{queries.push(query);return options.venue===undefined?{name:'Blue Heron',officialSite:'https://blueheron.example',bookingLinks:['https://blueheron.example/book']}:options.venue;},
  browserFor:()=>options.driver===false?null:browser,
  guestName:async()=>'Alex',now:()=>1000,id:()=>'booking-1'
 };
 const last=()=>sent.at(-1)!;
 const reply=(text:string,to=last().id,chat='100',user='200')=>replyTelegramDining(deps,'owner',chat,user,to,text);
 const start=(text=ASK)=>startTelegramDining(deps,'owner','100','200',text);
 return {deps,sent,keys,queries,calls,parties,booked:()=>sent.filter(message=>message.text.startsWith('Booked:')),interpreted,last,reply,start,count:(prefix:string)=>calls.filter(call=>call.startsWith(prefix)).length};
}

test('calendar-only dinners and unrelated messages are left to normal handling, without a model call',async()=>{
 const h=harness();
 for(const text of ['add dinner with Sam to my calendar Friday 7pm','I already booked a table at Nobu, schedule the event','what should I cook for dinner?'])assert.equal(await h.start(text),false,text);
 assert.equal(h.interpreted.length,0);assert.equal(h.sent.length,0);
 const narrowed=harness({requests:[{...full,intent:'calendar_only'}]});assert.equal(await narrowed.start(),false);assert.equal(narrowed.sent.length,0);
});

test('both availability-only phrasings use the same read-only Telegram workflow',async()=>{
 const prefix='Please find a table for 2 at Dishoom in King’s Cross on Thursday 26 November 2026 at 16:45 London time.';
 const phrasings=[
  `${prefix} Check availability only using the current browser reading. Do not book anything.`,
  `${prefix} Check availability only and show me the official venue link before any booking.`
 ];
 const fields={...full,venue:'Dishoom',area:"King's Cross",partySize:2,date:'2026-11-26',time:'16:45'};
 const model=async()=>({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(fields)}]}]});
 const h=harness(),now=Date.parse('2026-11-24T20:10:00Z');
 const official='https://www.dishoom.com/kings-cross/';
 const origin='https://www.sevenrooms.com';
 const match=normalizeAvailabilityPage({url:`${origin}/explore/dishoomkingscross/reservations/create/search/`,provider:'sevenrooms',venue:"Dishoom King's Cross",branch:"Dishoom King's Cross",date:fields.date,partySize:2,slots:['16:45']})!;
 let reading={...match,id:'r',deviceId:'d',readAt:now-60_000};
 h.deps.now=()=>now;
 h.deps.id=()=>`dining-test-${h.sent.length}`;
 h.deps.interpret=input=>interpretDiningRequest({...input,today:'2026-11-24',defaultTimeZone:'Europe/London',call:model});
 h.deps.findVenue=async()=>({name:'Dishoom',...officialSiteFrom('Dishoom',[`${official}halal-restaurant-kings-cross/`,official],fields.area)});
 h.deps.browserFor=(_route,request)=>({
  ...readOnlyDiningBrowser(async source=>source===origin?reading:null,request.area,()=>now,request.venue),
  book:async()=>{assert.fail('availability checks cannot call book');}
 });
 for(const message of phrasings){
  assert.equal(diningIntentOf(message),'availability_only');
  assert.equal(await h.start(message),true);
  assert.match(h.last().text,/Dishoom \(King's Cross\) showed 16:45 for 2 people on Thu, 26 Nov 2026 \(Europe\/London\) as available/);
  assert.match(h.last().text,/in your browser showed that slot at 20:09\. Nothing was booked\./);
  assert.ok(h.last().text.endsWith(official));
  assert.doesNotMatch(h.last().text,/halal-restaurant|finish it|reply yes/i);
  await h.reply('yes');
  assert.match(h.last().text,/availability check only/);
 }
 const latestCheck=h.sent.at(-2)!.id;
 reading={...reading,readAt:now-11*60_000};
 await h.reply('check',latestCheck);
 assert.match(h.last().text,/couldn’t verify .*availability.*16:45.*Nothing was booked/);
 assert.doesNotMatch(h.last().text,/showed.*as available|finish it/i);
 const today=Date.parse('2026-11-27T12:00:00Z');
 h.deps.now=()=>today;
 h.deps.browserFor=()=>({availability:async()=>assert.fail('past dates have no live availability'),book:async()=>assert.fail(),readback:async()=>null});
 await h.start(phrasings[0]);
 assert.match(h.last().text,/Thu, 26 Nov 2026 has already passed/);
});

test('available path: one question at a time, proposal, yes, then a receipt only after read-back',async()=>{
 const h=harness({requests:[{...full,partySize:null,time:''},{...full,time:''},full]});
 assert.equal(await h.start('book a table at Blue Heron in Sheffield on 4 Dec'),true);
 assert.equal(h.last().text,'How many people?');assert.equal(h.queries.length,0);
 await h.reply('4');assert.match(h.last().text,/What time\?/);
 await h.reply('7:30pm');
 assert.deepEqual(h.interpreted[2].previous?.partySize,4);
 assert.deepEqual(h.queries,['Blue Heron Sheffield restaurant official website reservations']);
 assert.match(h.last().text,/^Blue Heron has a table, not booked yet/);assert.equal(h.count('book'),0);
 await h.reply('yes');
 assert.equal(h.last().text,'Booked: Blue Heron, Fri, 4 Dec 2026 at 19:30 for 4');
 assert.deepEqual(h.calls,['availability:4@19:30','book:dining:booking-1','readback']);
});

test('no duplicate: a replayed or concurrent yes sends one booking',async()=>{
 const h=harness({slowBook:true});await h.start();const proposal=h.last().id;
 await Promise.all([h.reply('yes',proposal),h.reply('yes',proposal),h.reply('book it',proposal)]);
 await h.reply('yes',proposal);
 assert.equal(h.count('book'),1);
 assert.equal(h.sent.filter(message=>message.text.startsWith('Booked:')).length,1);
 assert.equal(h.sent.filter(message=>/already sent, so I won’t send it twice|won’t send it twice\. I’ll tell you|^That’s already booked: Blue Heron/.test(message.text)).length,3);
 await h.reply('make it 6 people',proposal);assert.equal(h.last().text,'That’s already booked: Blue Heron, Fri, 4 Dec 2026 at 19:30 for 4');assert.equal(h.count('availability'),1);
});

test('uncertain result: not retried, not reported as booked, and a later yes does not resend',async()=>{
 const h=harness({book:{state:'uncertain'}});h.deps.browserFor=()=>({availability:async input=>({state:'available',slot:input.time,terms}),book:async()=>{h.calls.push('book');return {state:'uncertain'};},readback:async()=>{h.calls.push('readback');return null;}});
 await h.start();const proposal=h.last().id;await h.reply('yes',proposal);
 assert.match(h.last().text,/^I sent the booking to Blue Heron but couldn’t confirm it, so it may or may not be booked\. I haven’t retried/);
 assert.doesNotMatch(h.last().text,/nothing (?:is|was) booked|haven’t booked/i);
 await h.reply('yes',proposal);
 assert.match(h.last().text,/^I sent the booking to Blue Heron but couldn’t confirm it/);
 assert.deepEqual(h.calls,['book','readback','readback'],'a later reply only reads the venue page back');assert.equal(h.sent.some(message=>message.text.startsWith('Booked')),false);
});

test('changed slot and no slots ask the owner; a guest edit re-checks availability and needs a fresh yes',async()=>{
 const h=harness({requests:[full,{...full,time:'20:15'},{...full,time:'20:15',partySize:6}],availability:[{state:'changed_slot',slots:['19:00','20:15'],terms}]});
 await h.start();assert.equal(h.last().text,'Blue Heron doesn’t have 19:30. It shows 19:00, 20:15. Which one?');
 const choice=h.last().id;
 await h.reply('yes',choice);assert.equal(h.last().text,'There’s nothing to confirm yet. Tell me which time you want');assert.equal(h.count('book'),0);
 await h.reply('20:15',choice);assert.match(h.last().text,/20:15 \(Europe\/London\)\n• 4 people/);
 const first=h.last().id;
 await h.reply('actually 6 of us',first);assert.match(h.last().text,/• 6 people/);
 assert.deepEqual(h.calls,['availability:4@19:30','availability:4@20:15','availability:6@20:15']);
 await h.reply('yes');assert.equal(h.last().text,'Booked: Blue Heron, Fri, 4 Dec 2026 at 20:15 for 6');assert.equal(h.count('book'),1);
 const none=harness({availability:[{state:'no_slots'}]});await none.start();
 assert.match(none.last().text,/shows nothing for 4 on Fri, 4 Dec 2026 around 19:30\. Want another time or day\?/);
 await none.reply('no');assert.equal(none.last().text,'Dropped. I hadn’t booked anything');assert.equal(none.count('book'),0);
});

test('a venue the owner did not write is searched only after they approve the exact text',async()=>{
 const guessed={...full,venue:'The Blue Heron Kitchen',area:''};
 const h=harness({requests:[guessed]});await h.start('book a table for 4 at that heron place on 4 Dec at 7:30pm');
 assert.equal(h.last().text,'Search the web for “The Blue Heron Kitchen”?');assert.equal(h.queries.length,0);
 const consent=h.last().id;
 await h.reply('no',consent);assert.equal(h.last().text,'Ok, I won’t search for that. What’s the restaurant’s exact name?');assert.equal(h.queries.length,0);
 await h.reply('yes',consent);assert.match(h.last().text,/older version/);assert.equal(h.queries.length,0,'a yes on the withdrawn consent searches nothing');
 const agreed=harness({requests:[guessed]});await agreed.start('book a table for 4 at that heron place on 4 Dec at 7:30pm');await agreed.reply('yes');
 assert.deepEqual(agreed.queries,['The Blue Heron Kitchen restaurant official website reservations']);
 const odd=harness({requests:[{...full,venue:'x@y.example',area:''}]});await odd.start();
 assert.equal(odd.last().text,'What’s the restaurant’s exact name?');assert.equal(odd.queries.length,0);
});

test('handoffs: platform, no official site, and no driver give the link and say nothing is booked',async()=>{
 const platform=harness({venue:{name:'Blue Heron',officialSite:'https://blueheron.example',bookingLinks:['https://www.opentable.co.uk/r/blue-heron']}});await platform.start();
 assert.equal(platform.last().text,'I can’t book Blue Heron for you: it books through a platform I’m not allowed to drive. Nothing is booked, you’ll need to finish it yourself\nhttps://www.opentable.co.uk/r/blue-heron');
 assert.equal(platform.calls.length,0);
 const missing=harness({venue:null});await missing.start();
 assert.equal(missing.last().text,'I can’t book Blue Heron for you: I couldn’t find the venue’s own booking page. Nothing is booked, you’ll need to finish it yourself');
 const noDriver=harness({driver:false});await noDriver.start();
 assert.equal(noDriver.last().text,'I can’t book Blue Heron for you: I can’t drive this booking page. Nothing is booked, you’ll need to finish it yourself\nhttps://blueheron.example/book');
 for(const h of [platform,missing,noDriver]){
  assert.equal(h.keys.has(diningKey('owner',h.last().id)),false,'a handoff never binds an actionable reply');
  assert.equal(await recentDiningDetail(h.deps,'owner','100','200','2'),null,'a handoff never offers detail continuation');
  assert.equal(await h.reply('yes'),false);
 }
});

test('steps are bound to chat and user; an unrelated reply target is ignored',async()=>{
 const h=harness();await h.start();const proposal=h.last().id;
 assert.ok(h.keys.has(diningKey('owner',proposal)));
 await h.reply('yes',proposal,'999','200');assert.equal(h.last().text,'That booking belongs to another chat');
 await h.reply('yes',proposal,'100','201');assert.equal(h.last().text,'That booking belongs to another chat');
 assert.equal(await h.reply('yes',12345),false);
 assert.equal(await replyTelegramDining(h.deps,'someone-else','100','200',proposal,'yes'),false);
 assert.equal(h.count('book'),0);
});

test('the official site is chosen by positive match only',()=>{
 const urls=['https://www.opentable.co.uk/r/blue-heron','https://www.tripadvisor.com/blue-heron','https://www.blueheron.example/menu','https://www.blueheron.example/book-a-table?ref=1','http://blueheron.example/book','https://evil.example/blueheron','https://blog.example/blue-heron-review'];
 assert.deepEqual(officialSiteFrom('The Blue Heron',urls),{officialSite:'https://www.blueheron.example',bookingLinks:['https://www.blueheron.example/book-a-table']});
 assert.deepEqual(officialSiteFrom('Blue Heron',['https://www.opentable.co.uk/r/blue-heron','https://evil.example/blueheron']),{officialSite:null,bookingLinks:[]});
 assert.deepEqual(officialSiteFrom('Nok',['https://nok.example']),{officialSite:null,bookingLinks:[]});
 assert.deepEqual(officialSiteFrom('Café Zoë',['https://cafezoe.example/reservations']),{officialSite:'https://cafezoe.example',bookingLinks:['https://cafezoe.example/reservations']});
});

test('a brand with branches resolves to the brand site and only the requested branch page',()=>{
 const urls=['https://www.opentable.co.uk/r/marlowe-kings-cross','https://www.marlowe.example/kings-cross/','https://www.marlowe.example/shoreditch/reservations','https://www.marlowe.example/kings-cross/?utm=1','https://www.marlowe.example/menu'];
 assert.deepEqual(officialSiteFrom('Marlowe',urls,"King's Cross"),{officialSite:'https://www.marlowe.example',bookingLinks:['https://www.marlowe.example/kings-cross/']});
 // The collapsed name the search query used to produce no longer hides the brand, and resolves the same way.
 assert.deepEqual(officialSiteFrom("Marlowe King's Cross",urls),{officialSite:'https://www.marlowe.example',bookingLinks:['https://www.marlowe.example/kings-cross/']});
 // Only another branch's page was found: the site is known but that page is never offered.
 assert.deepEqual(officialSiteFrom('Marlowe',['https://www.marlowe.example/shoreditch/reservations'],'Kings Cross'),{officialSite:'https://www.marlowe.example',bookingLinks:[]});
 assert.deepEqual(officialSiteFrom('Marlowe Kings Cross',['https://www.marlowe.example/shoreditch/reservations']),{officialSite:null,bookingLinks:[]});
 // A site-wide booking page is fine for any branch; the reading must still name the branch before a time counts.
 assert.deepEqual(officialSiteFrom('Marlowe',['https://marlowe.co.uk/reservations','https://marlowe.co.uk/camden/book'],'Kings Cross'),{officialSite:'https://marlowe.co.uk',bookingLinks:['https://marlowe.co.uk/reservations']});
 assert.deepEqual(officialSiteFrom('Marlowe',['https://marlowekingscross.example/book'],'Kings Cross').officialSite,'https://marlowekingscross.example');
 assert.deepEqual(officialSiteFrom('The Marlowe',['https://www.themarlowerestaurant.example/book']).officialSite,'https://www.themarlowerestaurant.example');
});

test('a look-alike host is never the venue',()=>{
 const none={officialSite:null,bookingLinks:[]};
 for(const spoof of ['https://marlowe.evil.example/kings-cross/','https://marlowe-bookings.example/kings-cross/','https://marlowe-kings-cross.tables.example/book','https://evil.example/marlowe/kings-cross','https://notmarlowe.example/kings-cross/','https://marlowes.example/kings-cross/','https://user@marlowe.example/kings-cross/','http://marlowe.example/kings-cross/','https://marlowe.example.evil.co.uk/kings-cross/'])
  assert.deepEqual(officialSiteFrom('Marlowe',[spoof],'Kings Cross'),none,spoof);
 assert.deepEqual(officialSiteFrom('Marlowe Kings Cross',['https://marlowe.evil.example/kings-cross/','https://kings.example/cross']),none);
 assert.deepEqual(officialSiteFrom('Blue Heron',['https://blue.example/heron-review']),none);
});

test('the search names venue and area apart, and a real brand request ends in a handoff to its branch page',async()=>{
 const seen:unknown[]=[],h=harness({driver:false,requests:[{...full,venue:'Marlowe',area:"King's Cross"}]});
 const find=h.deps.findVenue;h.deps.findVenue=async(query,place)=>{seen.push(place);await find(query,place);return {name:place.venue,...officialSiteFrom(place.venue,['https://www.marlowe.example/kings-cross/','https://www.marlowe.example/soho/'],place.area)};};
 await h.start("book a table for 4 at Marlowe in King's Cross on 4 Dec at 7:30pm");
 assert.deepEqual(seen,[{venue:'Marlowe',area:"King's Cross"}]);
 assert.match(h.last().text,/https:\/\/www\.marlowe\.example\/kings-cross\//);assert.doesNotMatch(h.last().text,/soho/);
 assert.equal(h.count('book'),0);
});

const six={...full,partySize:6};
test('an edit supersedes the old proposal: a yes on the old message books nothing',async()=>{
 const h=harness({requests:[full,six]});await h.start();const old=h.last().id;
 await h.reply('actually 6 of us',old);const current=h.last().id;assert.match(h.last().text,/• 6 people/);
 await h.reply('yes',old);
 assert.equal(h.last().text,'That message is for an older version of this booking, so I haven’t acted on it. Reply to the latest one');assert.equal(h.count('book'),0);
 await h.reply('make it 8',old);assert.match(h.last().text,/older version/);assert.equal(h.interpreted.length,2,'an edit against an old message is not even read');
 await h.reply('yes',current);assert.equal(h.last().text,'Booked: Blue Heron, Fri, 4 Dec 2026 at 19:30 for 6');assert.deepEqual(h.parties,[6]);
 assert.equal([...h.keys.keys()].filter(key=>key.startsWith('dining-workflow:')).length,1,'one durable record per workflow');
});

test('races: old yes vs edit, and old yes vs new yes, send at most one booking for the revision that won',async()=>{
 for(const order of ['yes-first','edit-first'] as const){
  const h=harness({requests:[full,six],slowBook:true,slowCheck:true});await h.start();const old=h.last().id;
  await Promise.all(order==='yes-first'?[h.reply('yes',old),h.reply('actually 6 of us',old)]:[h.reply('actually 6 of us',old),h.reply('yes',old)]);
  assert.ok(h.count('book')<=1,order);
  if(h.count('book')===1){
   assert.deepEqual(h.parties,[4],order);assert.equal(h.booked().length,1,order);
   assert.equal(h.sent.some(message=>/• 6 people/.test(message.text)),false,'the losing edit published no proposal');
  }else{
   assert.equal(h.booked().length,0,order);assert.match(h.last().text,/• 6 people|Reply to the latest|still working/);
  }
  // Whatever happened, the old message can never book the old party size now.
  await h.reply('yes',old);assert.ok(h.parties.every(size=>size===h.parties[0]),order);assert.ok(h.count('book')<=1,order);
 }
 const h=harness({requests:[full,six],slowBook:true});await h.start();const old=h.last().id;
 await h.reply('actually 6 of us',old);const current=h.last().id;
 await Promise.all([h.reply('yes',old),h.reply('yes',current),h.reply('yes',old),h.reply('yes',current)]);
 assert.deepEqual(h.parties,[6]);assert.equal(h.booked().length,1);
 const edit=harness({requests:[full,six,{...full,partySize:8}],slowCheck:true});await edit.start();const first=edit.last().id;
 await Promise.all([edit.reply('6 of us',first),edit.reply('8 of us',first)]);
 assert.equal(edit.sent.filter(message=>/not booked yet/.test(message.text)).length,2,'one edit wins and publishes; the other publishes no proposal');
 assert.equal(edit.sent.filter(message=>message.text==='That changed while I was working on it. Reply to the latest message').length,1);
});

test('a failure after the claim is reported as unconfirmed, never as not booked, and is resolved by read-back only',async()=>{
 const h=harness();await h.start();const proposal=h.last().id;
 const real=h.deps.browserFor;let fail=true;
 h.deps.browserFor=(route,request)=>{if(fail)throw new Error('companion went away');return real(route,request);};
 await h.reply('yes',proposal);
 assert.match(h.last().text,/^I sent the booking to Blue Heron but couldn’t confirm it, so it may or may not be booked/);
 assert.equal(h.sent.some(message=>/haven’t booked|nothing (?:is|was) booked/i.test(message.text)),false);
 fail=false;
 await h.reply('yes',proposal);await h.reply('check',proposal);
 assert.equal(h.count('book'),0,'never re-sent');assert.equal(h.count('readback'),2);
 assert.match(h.last().text,/couldn’t confirm it/);
});

test('read-only paired browser: asks for a reading, matches it exactly on check, and never books on yes',async()=>{
 const {readOnlyDiningBrowser}=await import('../lib/oron/dining.ts');
 const h=harness();let reading:Parameters<typeof readOnlyDiningBrowser>[0] extends (origin:string)=>Promise<infer R>?R:never=null;
 const origins:string[]=[];
 h.deps.browserFor=(_route,request)=>readOnlyDiningBrowser(async origin=>{origins.push(origin);return reading;},request.area,()=>1000);
 await h.start();const ask=h.last().id;
 assert.match(h.last().text,/press “Read table times” in the Oron companion, then reply check\. If the times sit in an embedded SevenRooms box, open that booking page in its own tab first\nhttps:\/\/blueheron\.example\/book$/);
 reading={id:'r',deviceId:'d',url:'https://blueheron.example/book',origin:'https://blueheron.example',venue:'Blue Heron',branch:'Sheffield',date:'2026-12-05',partySize:4,slots:['19:30'],soldOut:false,blocker:null,readAt:900};
 await h.reply('check',ask);const wrongDay=h.last().id;
 assert.match(h.last().text,/^The page in your browser is showing Sat, 5 Dec 2026 for 4 people at Sheffield, not Fri, 4 Dec 2026 for 4 people at Sheffield\. Change it there/);
 reading={...reading,date:'2026-12-04'};
 await h.reply('check',ask);assert.match(h.last().text,/older version/,'the superseded prompt cannot be used');
 await h.reply('done',wrongDay);const shown=h.last().id;
 assert.match(h.last().text,/^Blue Heron \(Sheffield\) shows 19:30 for 4 people on Fri, 4 Dec 2026, read from your browser at \d\d:\d\d\. It isn’t booked: I can’t book this site for you yet/);
 await h.reply('yes',shown);assert.equal(h.last().text,'I can’t book this one for you. Finish it on the venue’s page');
 assert.equal(h.interpreted.length,1,'check and yes need no model call');assert.deepEqual([...new Set(origins)],['https://blueheron.example']);
 assert.equal(h.sent.some(message=>/^Booked|has a table, not booked yet|Reply yes/.test(message.text)),false);assert.equal(h.count('book'),0);
});

test('Google handoff preserves private details, guides contact refresh, and verifies a receipt on check',async()=>{
 const h=harness();
 let checks=0;
 h.deps.checkGoogleReceipt=async(owner,request,location)=>{
  assert.equal(owner,'owner');assert.equal(request.partySize,4);
  assert.equal(request.date,'2026-12-04');assert.equal(request.time,'19:30');
  checks++;
  return location==='trash'?'found':'missing';
 };
 await h.start(ASK+' through Google with my phone 07000123456');
 const handoff=h.last();
 assert.match(handoff.text,/Edit contact info.*Update info before Book/);
 const url=new URL(handoff.text.split('\n').at(-1)!);
 assert.equal(url.origin,'https://www.google.com');
 assert.equal(url.searchParams.get('query'),'Blue Heron Sheffield restaurant');
 assert.equal(url.searchParams.size,2);
 assert.doesNotMatch(handoff.text,/07000123456/);
 assert.deepEqual(h.queries,[]);assert.deepEqual(h.calls,[]);
 await h.reply('yes',handoff.id);
 assert.match(h.last().text,/Finish with Book in Google/);
 await h.reply('check',handoff.id);
 assert.match(h.last().text,/couldn’t find a matching confirmation.*check trash/);
 await h.reply('check trash',handoff.id);
 assert.match(h.last().text,/Google emailed a confirmation for Blue Heron on Friday, 4 December 2026 at 19:30 for 4 guests/);
 await h.reply('no',handoff.id);
 await h.reply('check',handoff.id);
 assert.match(h.last().text,/older version/);
 assert.equal(checks,2);assert.equal(h.count('book'),0);
});

test('Google handoff asks before using an area inferred from private context',async()=>{
 const h=harness();
 await h.start('Book a table at Blue Heron for four on 4 December at 19:30 through Google');
 assert.equal(h.last().text,'Search the web for “Sheffield”?');
 await h.reply('yes');
 assert.match(h.last().text,/www.google.com\/maps\/search/);
 assert.deepEqual(h.queries,[]);
});
