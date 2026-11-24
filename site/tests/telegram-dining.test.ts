import test from 'node:test';
import assert from 'node:assert/strict';
import {diningKey,replyTelegramDining,startTelegramDining,type DiningVenue,type TelegramDiningDeps} from '../lib/oron/telegram-dining.ts';
import {officialSiteFrom,type Availability,type BookingResult,type DiningBrowser,type DiningRequest} from '../lib/oron/dining.ts';

const full:DiningRequest={intent:'reservation',venue:'Blue Heron',area:'Sheffield',partySize:4,date:'2026-12-04',time:'19:30',timeZone:'Europe/London',notes:''};
const ASK='book a table for 4 at Blue Heron in Sheffield on 4 Dec at 7:30pm';
const terms={deposit:'none' as const,cancellation:'Free up to 24 hours before'};
function harness(options:{requests?:DiningRequest[];venue?:DiningVenue|null;availability?:Availability[];book?:BookingResult;driver?:boolean;slowBook?:boolean}={}){
 const sent:{chatId:string;text:string;id:number}[]=[],keys=new Map<string,string>(),queries:string[]=[],calls:string[]=[],interpreted:{text:string;previous?:DiningRequest}[]=[];
 const requests=[...(options.requests??[full])],availability=[...(options.availability??[])];let next=500;
 const browser:DiningBrowser={
  availability:async input=>{calls.push(`availability:${input.partySize}@${input.time}`);return availability.shift()??{state:'available',slot:input.time,terms};},
  book:async input=>{calls.push(`book:${input.idempotencyKey}`);if(options.slowBook)await new Promise(resolve=>setTimeout(resolve,10));return options.book??{state:'confirmed',reference:'BH-1',slot:input.slot,partySize:input.partySize};},
  readback:async()=>{calls.push('readback');return {reference:'BH-1',slot:'19:30',partySize:4};}
 };
 const deps:TelegramDiningDeps={
  send:async(chatId,text)=>{const id=next++;sent.push({chatId,text,id});return {message_id:id};},
  keyGet:async key=>keys.get(key)??null,
  keyCas:async(key,expected,value)=>{if((keys.get(key)??null)!==expected)return false;keys.set(key,value);return true;},
  interpret:async input=>{interpreted.push(input);return requests.length>1?requests.shift()!:requests[0];},
  findVenue:async query=>{queries.push(query);return options.venue===undefined?{name:'Blue Heron',officialSite:'https://blueheron.example',bookingLinks:['https://blueheron.example/book']}:options.venue;},
  browserFor:()=>options.driver===false?null:browser,
  guestName:async()=>'Alex',now:()=>1000,id:()=>'booking-1'
 };
 const last=()=>sent.at(-1)!;
 const reply=(text:string,to=last().id,chat='100',user='200')=>replyTelegramDining(deps,'owner',chat,user,to,text);
 const start=(text=ASK)=>startTelegramDining(deps,'owner','100','200',text);
 return {deps,sent,keys,queries,calls,interpreted,last,reply,start,count:(prefix:string)=>calls.filter(call=>call.startsWith(prefix)).length};
}

test('calendar-only dinners and unrelated messages are left to normal handling, without a model call',async()=>{
 const h=harness();
 for(const text of ['add dinner with Sam to my calendar Friday 7pm','I already booked a table at Nobu, schedule the event','what should I cook for dinner?'])assert.equal(await h.start(text),false,text);
 assert.equal(h.interpreted.length,0);assert.equal(h.sent.length,0);
 const narrowed=harness({requests:[{...full,intent:'calendar_only'}]});assert.equal(await narrowed.start(),false);assert.equal(narrowed.sent.length,0);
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
 assert.equal(h.sent.filter(message=>message.text==='That booking was already sent, so I won’t send it twice').length,3);
 await h.reply('make it 6 people',proposal);assert.equal(h.last().text,'That booking was already sent. I can’t change it from here');assert.equal(h.count('availability'),1);
});

test('uncertain result: not retried, not reported as booked, and a later yes does not resend',async()=>{
 const h=harness({book:{state:'uncertain'}});h.deps.browserFor=()=>({availability:async input=>({state:'available',slot:input.time,terms}),book:async()=>{h.calls.push('book');return {state:'uncertain'};},readback:async()=>{h.calls.push('readback');return null;}});
 await h.start();const proposal=h.last().id;await h.reply('yes',proposal);
 assert.match(h.last().text,/^I couldn’t confirm whether Blue Heron took the booking\. I haven’t retried/);
 await h.reply('yes',proposal);
 assert.deepEqual(h.calls,['book','readback']);assert.equal(h.sent.some(message=>message.text.startsWith('Booked')),false);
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
 await h.reply('yes');assert.match(h.last().text,/^Booked|^I couldn’t confirm/);assert.equal(h.count('book'),1);
 const none=harness({availability:[{state:'no_slots'}]});await none.start();
 assert.match(none.last().text,/shows nothing for 4 on Fri, 4 Dec 2026 around 19:30\. Want another time or day\?/);
 await none.reply('no');assert.equal(none.last().text,'Dropped, nothing was booked');assert.equal(none.count('book'),0);
});

test('a venue the owner did not write is searched only after they approve the exact text',async()=>{
 const guessed={...full,venue:'The Blue Heron Kitchen',area:''};
 const h=harness({requests:[guessed]});await h.start('book a table for 4 at that heron place on 4 Dec at 7:30pm');
 assert.equal(h.last().text,'Search the web for “The Blue Heron Kitchen”?');assert.equal(h.queries.length,0);
 const consent=h.last().id;
 await h.reply('no',consent);assert.equal(h.last().text,'Ok, I won’t search for that. What’s the restaurant’s exact name?');assert.equal(h.queries.length,0);
 await h.reply('yes',consent);
 assert.deepEqual(h.queries,['The Blue Heron Kitchen restaurant official website reservations']);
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
 for(const h of [platform,missing,noDriver]){assert.equal(h.keys.size,0);assert.equal(await h.reply('yes'),false);}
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
