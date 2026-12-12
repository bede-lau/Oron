import test from 'node:test';
import assert from 'node:assert/strict';
import {answerAvailability,describeAvailability,freeSlots,isAvailabilityClarification,looksLikeAvailabilityRequest,parseAvailabilityRequest,parseScope,readCalendarBusy,type AvailabilityRequest} from '../lib/oron/calendar-availability.ts';
import {slotLabel} from '../lib/oron/calendar-booking.ts';
const parsed=(message:string,options:Parameters<typeof parseAvailabilityRequest>[1])=>{const value=parseAvailabilityRequest(message,options);assert.ok(value&&!isAvailabilityClarification(value),message);return value as AvailabilityRequest;};
const clarification=(message:string,options:Parameters<typeof parseAvailabilityRequest>[1])=>{const value=parseAvailabilityRequest(message,options);assert.ok(isAvailabilityClarification(value),message);return (value as {clarification:string}).clarification;};

// Telegram report: Tuesday 20 Oct 2026, 12:27 Europe/London (BST, UTC+1).
const NOW=Date.parse('2026-10-20T11:27:00Z');
const london={now:NOW,timeZone:'Europe/London'};
const token=async()=>'synthetic-token';
const exact='What\'s a free time I can slot a dinner this week';
const page=(items:unknown[],nextPageToken?:string)=>Response.json(nextPageToken?{items,nextPageToken}:{items});
const timed=(id:string,start:string,end:string,extra:Record<string,unknown>={})=>({id,status:'confirmed',start:{dateTime:start},end:{dateTime:end},...extra});
function request(overrides:Partial<AvailabilityRequest>={}):AvailabilityRequest{
  return {kind:'dinner',durationMinutes:90,dayStart:'18:00',dayEnd:'22:00',scope:{label:'this week',startDate:'2026-10-20',endDate:'2026-10-25'},timeZone:'Europe/London',assumed:[],companion:null,followUp:false,fixedStart:null,...overrides};
}

test('the exact Telegram request parses to a dinner search over the rest of this week with stated defaults',()=>{
  assert.ok(looksLikeAvailabilityRequest(exact));
  const request=parsed(exact,london);
  assert.equal(request.kind,'dinner');assert.equal(request.durationMinutes,90);assert.equal(request.dayStart,'18:00');assert.equal(request.dayEnd,'22:00');
  assert.deepEqual(request.scope,{label:'this week',startDate:'2026-10-20',endDate:'2026-10-25'});
  assert.deepEqual(request.assumed,['90 min','6–10 pm London time']);
  assert.equal(request.companion,null);assert.equal(request.fixedStart,null);
});

test('supports today, tomorrow, next week, weekdays, explicit dates and explicit durations/windows',()=>{
  const scope=(message:string)=>parsed(message,london).scope;
  assert.deepEqual(scope('Am I free for a call today?'),{label:'today',startDate:'2026-10-20',endDate:'2026-10-20'});
  assert.deepEqual(scope('Any free time tomorrow for lunch?'),{label:'tomorrow',startDate:'2026-10-21',endDate:'2026-10-21'});
  assert.deepEqual(scope('When am I free for dinner next week?'),{label:'next week',startDate:'2026-10-26',endDate:'2026-11-01'});
  assert.deepEqual(scope('Do I have time for coffee on Friday?'),{label:'on Fri 23 Oct',startDate:'2026-10-23',endDate:'2026-10-23'});
  assert.deepEqual(scope('Free slots for a meeting next Thursday?'),{label:'next Thursday',startDate:'2026-10-29',endDate:'2026-10-29'});
  assert.deepEqual(scope('When am I free for dinner on 3 November?'),{label:'on Tue 3 Nov',startDate:'2026-11-03',endDate:'2026-11-03'});
  assert.deepEqual(scope('Any availability for dinner on Jan 5?'),{label:'on Tue 5 Jan 2027',startDate:'2027-01-05',endDate:'2027-01-05'});
  assert.deepEqual(scope('Free evening on 2026-10-24 for dinner?'),{label:'on Sat 24 Oct',startDate:'2026-10-24',endDate:'2026-10-24'});
  const explicit=parsed('Do I have a free 2 hour slot between 7pm and 11pm this week for dinner with Alex?',london);assert.equal(explicit.durationMinutes,120);assert.equal(explicit.dayStart,'19:00');assert.equal(explicit.dayEnd,'23:00');assert.deepEqual(explicit.assumed,[]);assert.equal(explicit.companion,'Alex');
  const general=parsed('When do I have free time this week?',london);assert.equal(general.kind,'general');assert.equal(general.durationMinutes,60);assert.equal(general.dayStart,'09:00');
});

test('textual dates require supported month names, while valid and impossible dates stay distinct',()=>{
  const today='2026-01-01';
  assert.equal(parseScope('42 Market Road, Bristol',today),null);
  assert.equal(parseScope('42 Marching Road, Bristol',today),null);
  assert.equal(parseScope('Market 42 Road',today),null);
  const prior=[{role:'assistant',availability:{kind:'dinner',durationMinutes:90,dayStart:'18:00',dayEnd:'22:00',scope:{label:'this week',startDate:'2026-10-20',endDate:'2026-10-25'},calendars:['primary']}}];
  assert.equal(parseAvailabilityRequest('42 Market Road',{...london,priorTurns:prior}),null);
  assert.deepEqual(parseScope('29 March',today),{label:'on Sun 29 Mar',startDate:'2026-03-29',endDate:'2026-03-29'});
  assert.deepEqual(parseScope('Sept 5',today),{label:'on Sat 5 Sep',startDate:'2026-09-05',endDate:'2026-09-05'});
  assert.deepEqual(parseScope('31 February',today),{invalid:'31 february'});
});

test('writes, invitations, other people\'s diaries and unrelated messages never take the deterministic path',()=>{
  for(const message of ['Book a dinner on Thursday at 7pm','Add dinner with Sam to my calendar this week','Schedule a meeting tomorrow','Is Alex free for dinner this week?','When are we both free this week?','Invite Sam to dinner on Friday','Hi there','Is the free trial still available?','What is the capital of France?','Summarise my emails from this week'])
    assert.equal(parseAvailabilityRequest(message,london),null,message);
});

test('a short follow-up inherits the previous availability request and only changes what it names',()=>{
  const prior={role:'assistant',availability:{kind:'dinner',durationMinutes:90,dayStart:'18:00',dayEnd:'22:00',scope:{label:'this week',startDate:'2026-10-20',endDate:'2026-10-25'},calendars:['primary']}};
  const followUp=parsed('What about next week?',{...london,priorTurns:[{role:'user'},prior]});assert.equal(followUp.followUp,true);assert.equal(followUp.kind,'dinner');assert.equal(followUp.durationMinutes,90);assert.deepEqual(followUp.scope,{label:'next week',startDate:'2026-10-26',endDate:'2026-11-01'});
  const shorter=parsed('and for just an hour?',{...london,priorTurns:[prior]});assert.equal(shorter.durationMinutes,60);assert.deepEqual(shorter.scope,prior.availability.scope);
  assert.equal(parseAvailabilityRequest('What about next week?',london),null,'no prior intent');
  assert.equal(parseAvailabilityRequest('What about next week?',{...london,priorTurns:[{role:'assistant',availability:{kind:'dinner'}}]}),null,'malformed intent');
  assert.equal(parseAvailabilityRequest('Thanks, that works',{...london,priorTurns:[prior]}),null);
  assert.equal(parseAvailabilityRequest('Book Thursday then',{...london,priorTurns:[prior]}),null);
});

test('busy overlaps split evenings, past windows are skipped, and all-day busy blocks the day while transparent/cancelled/declined never do',()=>{
  const busy=[
    {start:Date.parse('2026-10-20T18:00:00+01:00'),end:Date.parse('2026-10-20T19:30:00+01:00'),calendarId:'primary',allDay:false}, // Tue: 7:30–10 pm remains
    {start:Date.parse('2026-10-21T19:00:00+01:00'),end:Date.parse('2026-10-21T21:00:00+01:00'),calendarId:'primary',allDay:false}, // Wed: 6–7 and 9–10 too short
    {start:Date.parse('2026-10-22T00:00:00+01:00'),end:Date.parse('2026-10-23T00:00:00+01:00'),calendarId:'primary',allDay:true}, // Thu all-day busy
  ];
  const slots=freeSlots(request(),busy,NOW);
  assert.deepEqual(slots.map(slot=>[slot.date,new Date(slot.start).toISOString(),new Date(slot.end).toISOString()]),[
    ['2026-10-20','2026-10-20T18:30:00.000Z','2026-10-20T21:00:00.000Z'],
    ['2026-10-23','2026-10-23T17:00:00.000Z','2026-10-23T21:00:00.000Z'],
    ['2026-10-24','2026-10-24T17:00:00.000Z','2026-10-24T21:00:00.000Z'],
    ['2026-10-25','2026-10-25T18:00:00.000Z','2026-10-25T22:00:00.000Z'],
  ]);
  // Today's window never starts before now (12:27 is before 6 pm, so the evening is intact minus the block).
  const late=freeSlots(request({scope:{label:'today',startDate:'2026-10-20',endDate:'2026-10-20'}}),[],Date.parse('2026-10-20T20:00:00+01:00'));
  assert.deepEqual(late.map(slot=>new Date(slot.start).toISOString()),['2026-10-20T19:00:00.000Z']);
  assert.equal(freeSlots(request({scope:{label:'today',startDate:'2026-10-20',endDate:'2026-10-20'}}),[],Date.parse('2026-10-20T21:00:00+01:00')).length,0);
});

test('the DST change inside the week is handled in the owner zone (BST on Saturday, GMT on Sunday)',async()=>{
  const read=await readCalendarBusy('owner',['primary'],Date.parse('2026-10-23T23:00:00Z'),Date.parse('2026-10-26T00:00:00Z'),'Europe/London',{token,fetcher:async()=>page([
    timed('sat','2026-10-24T18:00:00+01:00','2026-10-24T19:30:00+01:00'),
    timed('sun','2026-10-25T19:00:00Z','2026-10-25T20:30:00Z'),
  ])});
  assert.equal(read.status,'complete');
  const answer=describeAvailability(request({scope:{label:'this weekend',startDate:'2026-10-24',endDate:'2026-10-25'}}),read,NOW);
  assert.deepEqual(answer.slots.map(slot=>[slot.date,new Date(slot.start).toISOString(),new Date(slot.end).toISOString()]),[
    ['2026-10-24','2026-10-24T18:30:00.000Z','2026-10-24T21:00:00.000Z'],
    ['2026-10-25','2026-10-25T20:30:00.000Z','2026-10-25T22:00:00.000Z'],
  ]);
  assert.equal(answer.reply.summary,'Sat 24 Oct 7:30 pm–9 pm works for dinner (London time). Sun 25 Oct 8:30 pm–10 pm also works.');
});

test('another owner zone is respected end to end',()=>{
  const busy=[{start:Date.parse('2026-10-21T23:00:00Z'),end:Date.parse('2026-10-22T00:00:00Z'),calendarId:'primary',allDay:false}];
  const slots=freeSlots(request({timeZone:'America/New_York',scope:{label:'tomorrow',startDate:'2026-10-21',endDate:'2026-10-21'}}),busy,NOW);
  assert.deepEqual(slots.map(slot=>[new Date(slot.start).toISOString(),new Date(slot.end).toISOString()]),[['2026-10-22T00:00:00.000Z','2026-10-22T02:00:00.000Z']]);
});

test('reads every connected calendar completely with recurring expansion, bounded pagination and no calendarList/freeBusy call',async()=>{
  const urls:URL[]=[];
  const read=await readCalendarBusy('owner',['primary','team@group.calendar.google.com','primary'],Date.parse('2026-10-20T00:00:00+01:00'),Date.parse('2026-10-26T00:00:00Z'),'Europe/London',{token,fetcher:async(input,init)=>{
    const url=new URL(String(input));urls.push(url);
    assert.equal(init?.redirect,'manual');assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer synthetic-token');
    if(url.pathname.includes('team%40group.calendar.google.com'))return page([timed('team','2026-10-23T18:00:00+01:00','2026-10-23T22:00:00+01:00')]);
    if(!url.searchParams.get('pageToken'))return page([
      timed('r1','2026-10-20T19:00:00+01:00','2026-10-20T20:00:00+01:00',{recurringEventId:'series'}),
      timed('cancelled','2026-10-21T18:00:00+01:00','2026-10-21T22:00:00+01:00',{status:'cancelled'}),
      timed('free','2026-10-22T18:00:00+01:00','2026-10-22T22:00:00+01:00',{transparency:'transparent'}),
      timed('declined','2026-10-24T18:00:00+01:00','2026-10-24T22:00:00+01:00',{attendees:[{email:'other@example.test',responseStatus:'accepted'},{self:true,responseStatus:'declined'}]}),
      {id:'free-day',status:'confirmed',start:{date:'2026-10-25'},end:{date:'2026-10-26'},transparency:'transparent'},
    ],'page-2');
    assert.equal(url.searchParams.get('pageToken'),'page-2');
    return page([timed('r2','2026-10-21T19:00:00+01:00','2026-10-21T20:00:00+01:00',{recurringEventId:'series'}),{id:'busy-day',status:'confirmed',start:{date:'2026-10-22'},end:{date:'2026-10-23'}}]);
  }});
  assert.equal(read.status,'complete');
  if(read.status!=='complete')return;
  assert.deepEqual(read.calendars,['primary','team@group.calendar.google.com']);
  assert.equal(read.events,8);
  assert.deepEqual(read.busy.map(item=>item.calendarId+':'+new Date(item.start).toISOString()+(item.allDay?':all-day':'')),['primary:2026-10-20T18:00:00.000Z','primary:2026-10-21T18:00:00.000Z','primary:2026-10-21T23:00:00.000Z:all-day','team@group.calendar.google.com:2026-10-23T17:00:00.000Z']);
  assert.equal(urls.length,3);
  for(const url of urls){assert.equal(url.origin,'https://www.googleapis.com');assert.match(url.pathname,/^\/calendar\/v3\/calendars\/[^/]+\/events$/);assert.equal(url.searchParams.get('singleEvents'),'true');assert.equal(url.searchParams.get('maxResults'),'250');assert.ok(url.searchParams.get('timeMin'));assert.ok(url.searchParams.get('timeMax'));}
  assert.ok(!urls.some(url=>/calendarList|freeBusy/i.test(url.href)));
  const answer=describeAvailability(request({assumed:['90 min','6–10 pm London time']}),read,NOW);
  assert.deepEqual(answer.reply.sections,[]);
  assert.equal(answer.reply.summary,'Tue 20 Oct 8 pm–9:30 pm works for dinner (London time). Wed 21 Oct 8 pm–9:30 pm or Sat 24 Oct 6 pm–7:30 pm also works.');
  assert.deepEqual(answer.slots.map(slot=>slot.date),['2026-10-20','2026-10-21','2026-10-24','2026-10-25']);
  assert.equal(answer.completion.status,'evidence_ready');
  assert.deepEqual(answer.reply.sources,[{title:'Google Calendar (primary, team@group.calendar.google.com)',url:'https://calendar.google.com/calendar/u/0/r/week/2026/10/20'}]);
  const {offered,checkedAt,...intent}=answer.availability;
  assert.deepEqual(intent,{kind:'dinner',durationMinutes:90,dayStart:'18:00',dayEnd:'22:00',scope:request().scope,calendars:['primary','team@group.calendar.google.com'],fixedStart:null,timeZone:'Europe/London'});
  // The offered intervals are persisted exactly (lead slot first) so a later booking selects, never guesses.
  assert.equal(checkedAt,NOW);assert.deepEqual(offered,answer.slots.slice(0,3).map(slot=>({start:slot.start,end:slot.end})));
});

test('any error, truncation, unreadable event or connection change fails the whole read and the reply invents nothing',async()=>{
  const window=[Date.parse('2026-10-20T00:00:00+01:00'),Date.parse('2026-10-26T00:00:00Z')] as const;
  const failures:Array<[string,typeof fetch,RegExp]>=[
    ['denied',async()=>new Response(null,{status:403}),/denied read access/],
    ['missing calendar',async()=>new Response(null,{status:404}),/not found/],
    ['server error',async()=>new Response(null,{status:500}),/returned an error/],
    ['redirect',async()=>new Response(null,{status:302,headers:{location:'http://evil.test'}}),/returned an error/],
    ['network',async()=>{throw new TypeError('fetch failed');},/did not respond/],
    ['invalid list',async()=>Response.json({items:null}),/invalid event list/],
    ['oversized page',async()=>Response.json({items:[],padding:'x'.repeat(512_001)}),/could not be read completely/],
    ['bad continuation',async()=>page([],'x'.repeat(2001)),/invalid continuation/],
    ['unreadable time',async()=>page([{id:'x',start:{dateTime:'not a date'},end:{dateTime:'2026-10-21T19:00:00Z'}}]),/unreadable time/],
    ['unreadable all-day',async()=>page([{id:'x',start:{date:'2026-13-01'},end:{date:'2026-13-02'}}]),/unreadable date/],
    ['endless pages',async()=>page([],'more'),/more events than one check can read/],
  ];
  for(const [name,fetcher,reason] of failures){
    const read=await readCalendarBusy('owner',['primary'],window[0],window[1],'Europe/London',{token,fetcher});
    assert.equal(read.status,'unavailable',name);
    if(read.status==='unavailable')assert.match(read.reason,reason,name);
    const answer=describeAvailability(request(),read,NOW);
    assert.equal(answer.completion.status,'incomplete',name);assert.equal(answer.slots.length,0,name);assert.deepEqual(answer.reply.sources,[],name);
    assert.equal(answer.reply.summary,'I couldn’t check your calendar just now, so I can’t confirm a time yet.',name);
    assert.doesNotMatch(answer.reply.summary,/\b(?:could work|tentative)\b/i,name);
  }
  const expired=await readCalendarBusy('owner',['primary'],window[0],window[1],'Europe/London',{token:async()=>{throw new Error('Reconnect Google to refresh access.');},fetcher:async()=>page([])});
  assert.equal(expired.status,'unavailable');if(expired.status==='unavailable')assert.equal(expired.reason,'Google access needs reconnecting');
  assert.equal((await readCalendarBusy('owner',[],window[0],window[1],'Europe/London',{token,fetcher:async()=>page([])})).status,'unavailable');
});

test('a fully booked window says so plainly and a companion never gets implied availability',async()=>{
  const read=await readCalendarBusy('owner',['primary'],Date.parse('2026-10-22T00:00:00+01:00'),Date.parse('2026-10-23T00:00:00+01:00'),'Europe/London',{token,fetcher:async()=>page([timed('late','2026-10-22T17:00:00+01:00','2026-10-22T23:00:00+01:00')])});
  const answer=describeAvailability(request({scope:{label:'on Thu 22 Oct',startDate:'2026-10-22',endDate:'2026-10-22'},companion:'Sam'}),read,NOW);
  assert.equal(answer.slots.length,0);
  assert.equal(answer.reply.summary,'I couldn’t find a free 90-minute dinner on Thu 22 Oct between 6 pm and 10 pm (London time). I’ve only checked your calendar, not Sam’s.');
  assert.equal(answer.reply.followUp,null);
});

test('impossible dates and ambiguous clock hours ask one concise question instead of guessing',()=>{
  assert.equal(clarification('Any free dinner time on 31 February?',london),'“31 february” isn’t a real date. What date should I check?');
  assert.equal(clarification('Free dinner slot on 2026-13-40?',london),'“2026-13-40” isn’t a real date. What date should I check?');
  assert.equal(clarification('Free dinner slot on 31/11?',london),'“31/11” isn’t a real date. What date should I check?');
  assert.equal(clarification('Any free time for a meeting between 7 and 9 this week?',london),'Did you mean 7am or 7pm?');
  assert.equal(clarification('Am I free for a call Friday at 7?',london),'Did you mean 7am or 7pm?');
  assert.equal(clarification('Am I free for dinner at 7pm?',london),'What day should I check at 7 pm?');
});

test('dinner and evening questions read bare hours as pm; explicit am/pm is always honoured',()=>{
  const between=parsed('Any free dinner time between 7 and 9 this week?',london);
  assert.equal(between.dayStart,'19:00');assert.equal(between.dayEnd,'21:00');assert.deepEqual(between.assumed,['90 min']);
  const after=parsed('Any free dinner time after 8 this week?',london);
  assert.equal(after.dayStart,'20:00');assert.equal(after.dayEnd,'23:00');
  const morning=parsed('Free slot for a meeting between 7am and 9am tomorrow?',london);
  assert.equal(morning.dayStart,'07:00');assert.equal(morning.dayEnd,'09:00');
  const evening=parsed('Any free time tomorrow evening after 8?',london);
  assert.equal(evening.dayStart,'20:00');
});

test('an explicit start time is checked exactly, never replaced by the default window',async()=>{
  const fixed=parsed('Am I free for dinner Friday at 7pm?',london);
  assert.equal(fixed.fixedStart,'19:00');assert.equal(fixed.durationMinutes,90);assert.deepEqual(fixed.scope,{label:'on Fri 23 Oct',startDate:'2026-10-23',endDate:'2026-10-23'});assert.deepEqual(fixed.assumed,['90 min']);
  const free=await readCalendarBusy('owner',['primary'],Date.parse('2026-10-22T23:00:00Z'),Date.parse('2026-10-23T23:00:00Z'),'Europe/London',{token,fetcher:async()=>page([timed('late','2026-10-23T21:00:00+01:00','2026-10-23T22:00:00+01:00')])});
  const yes=describeAvailability(fixed,free,NOW);
  assert.equal(yes.reply.summary,'Yep, Fri 23 Oct 7 pm–8:30 pm is free (London time).');
  assert.deepEqual(yes.slots.map(slot=>new Date(slot.start).toISOString()),['2026-10-23T18:00:00.000Z']);
  const busy=await readCalendarBusy('owner',['primary'],Date.parse('2026-10-22T23:00:00Z'),Date.parse('2026-10-23T23:00:00Z'),'Europe/London',{token,fetcher:async()=>page([timed('clash','2026-10-23T19:30:00+01:00','2026-10-23T20:00:00+01:00')])});
  const no=describeAvailability(fixed,busy,NOW);
  assert.equal(no.reply.summary,'Fri 23 Oct 7 pm–8:30 pm is taken. 6 pm–7:30 pm or 8 pm–9:30 pm works instead.');
  const past=describeAvailability({...fixed,scope:{label:'today',startDate:'2026-10-20',endDate:'2026-10-20'},fixedStart:'09:00'},free,NOW);
  assert.match(past.reply.summary,/^Tue 20 Oct 9 am–10:30 am has already passed\./);
});

test('more connected calendars than one check can read fails closed instead of silently omitting some',async()=>{
  const ids=['primary',...Array.from({length:6},(_,index)=>`cal-${index}@group.calendar.google.com`)];
  let calls=0;
  const read=await readCalendarBusy('owner',ids,Date.parse('2026-10-20T00:00:00+01:00'),Date.parse('2026-10-26T00:00:00Z'),'Europe/London',{token,fetcher:async()=>{calls++;return page([]);}});
  assert.equal(read.status,'unavailable');if(read.status==='unavailable')assert.equal(read.reason,'more calendars are connected (7) than one check can read');
  assert.equal(calls,0);
  assert.equal(describeAvailability(request(),read,NOW).completion.status,'incomplete');
});

test('compound durations are summed, late exact starts are read through their end, follow-ups keep the exact start, invalid ranges ask',async()=>{
  assert.equal(parsed('Do I have a free 1 hour 30 minutes dinner slot this week?',london).durationMinutes,90);
  assert.equal(parsed('Any free half an hour for coffee tomorrow?',london).durationMinutes,30);
  assert.equal(parsed('Free 2h 30m slot for dinner tomorrow?',london).durationMinutes,150);
  assert.equal(parsed('Free hour and a half for dinner tomorrow?',london).durationMinutes,90);
  assert.equal(clarification('Any free dinner time between 9pm and 7pm this week?',london),'I couldn’t read “between 9pm and 7pm”. What start and end times should I check?');
  assert.equal(clarification('Any free dinner time after 11pm this week?',london),'I couldn’t read “after 11pm”. What start and end times should I check?');
  // Exact 23:30 + 90 min ends 01:00 next day: the Google read must cover 00:30 busy time.
  const late=parsed('Am I free for dinner Friday at 11:30pm?',london);
  assert.equal(late.fixedStart,'23:30');
  const urls:URL[]=[];
  const answer=await answerAvailability('owner',late,{calendarIds:['primary'],token,now:NOW,fetcher:async(input)=>{urls.push(new URL(String(input)));return page([timed('after-midnight','2026-10-24T00:30:00+01:00','2026-10-24T01:30:00+01:00')]);}});
  assert.equal(urls[0].searchParams.get('timeMax'),'2026-10-24T00:00:00.000Z');
  assert.match(answer.reply.summary,/^Fri 23 Oct 11:30 pm–1 am is taken\./);
  assert.equal(answer.availability.fixedStart,'23:30');
  const prior={role:'assistant',availability:{...answer.availability,fixedStart:'19:00'}};
  const inherited=parsed('What about tomorrow?',{...london,priorTurns:[prior]});
  assert.equal(inherited.fixedStart,'19:00');assert.deepEqual(inherited.scope,{label:'tomorrow',startDate:'2026-10-21',endDate:'2026-10-21'});
  assert.equal(parsed('What about tomorrow evening instead?',{...london,priorTurns:[prior]}).fixedStart,null);
});

test('a one-word answer completes the pending clarification and is parsed as the original request',()=>{
  const invalid=parseAvailabilityRequest('Any free dinner time on 31 February?',london);
  assert.ok(isAvailabilityClarification(invalid));
  const pendingDate={role:'assistant',availability:invalid.pending};
  const friday=parsed('Friday',{...london,priorTurns:[{role:'user'},pendingDate]});
  assert.equal(friday.kind,'dinner');assert.deepEqual(friday.scope,{label:'on Fri 23 Oct',startDate:'2026-10-23',endDate:'2026-10-23'});
  assert.deepEqual(parsed('on 3 November please?',{...london,priorTurns:[pendingDate]}).scope,{label:'on Tue 3 Nov',startDate:'2026-11-03',endDate:'2026-11-03'});
  assert.equal(parseAvailabilityRequest('Thanks',{...london,priorTurns:[pendingDate]}),null);
  assert.equal(parseAvailabilityRequest('Book Friday',{...london,priorTurns:[pendingDate]}),null);
  const ambiguous=parseAvailabilityRequest('Am I free for a call Friday at 7?',london);
  assert.ok(isAvailabilityClarification(ambiguous));
  const pm=parsed('pm',{...london,priorTurns:[{role:'assistant',availability:ambiguous.pending}]});
  assert.equal(pm.fixedStart,'19:00');assert.equal(pm.kind,'meeting');assert.equal(pm.scope.startDate,'2026-10-23');
  assert.equal(parsed('in the morning',{...london,priorTurns:[{role:'assistant',availability:ambiguous.pending}]}).fixedStart,'07:00');
  assert.equal(parseAvailabilityRequest('Friday',{...london,priorTurns:[{role:'assistant',availability:ambiguous.pending}]}),null,'a weekday does not answer am/pm');
  const noDay=parseAvailabilityRequest('Am I free for dinner at 7pm?',london);
  assert.ok(isAvailabilityClarification(noDay));
  assert.deepEqual(parsed('tomorrow',{...london,priorTurns:[{role:'assistant',availability:noDay.pending}]}).scope,{label:'tomorrow',startDate:'2026-10-21',endDate:'2026-10-21'});
});

test('an explicit yes-or-no 15-minute range checks the whole slot without assuming an hour',()=>{
 const question='Am I free on Thursday 17 December 2026 from 3:45 to 4 pm London time? Check my Google Calendar.';
 const exact=parsed(question,london);
 assert.deepEqual([exact.fixedStart,exact.durationMinutes,exact.dayStart,exact.dayEnd,exact.scope.startDate],
  ['15:45',15,'15:45','16:00','2026-12-17']);
 assert.deepEqual(exact.assumed,[]);
 const exact24=parsed('Am I free on Thursday 17 December 2026 from 15:45 to 16:00 London time?',london);
 assert.deepEqual([exact24.fixedStart,exact24.durationMinutes],['15:45',15]);
 const ok={status:'complete' as const,busy:[],calendars:['primary'],events:0};
 const free=describeAvailability(exact,ok,NOW);
 assert.match(free.reply.summary,/3:45 pm–4 pm is free/);
 assert.deepEqual(free.slots.map(slot=>[slot.start,slot.end]),[[Date.parse('2026-12-17T15:45Z'),Date.parse('2026-12-17T16:00Z')]]);
 const clash={start:Date.parse('2026-12-17T15:55Z'),end:Date.parse('2026-12-17T16:10Z'),calendarId:'primary',allDay:false};
 assert.match(describeAvailability(exact,{...ok,busy:[clash],events:1},NOW).reply.summary,/3:45 pm–4 pm is taken/);
 const flexible=parsed("Find a free slot on Thursday 17 December 2026 between 3 and 6 pm",london);
 assert.deepEqual([flexible.fixedStart,flexible.durationMinutes,flexible.dayStart,flexible.dayEnd],[null,60,'15:00','18:00']);
});

test('availability names both UTC offsets when an autumn repeat makes the wall-clock range misleading',()=>{
  const zone='America/New_York';
  const date='2026-11-01';
  const now=Date.parse('2026-11-01T04:30Z');
  for(const [durationMinutes, expected, end] of [
    [60,'1:30 am GMT-4–1:30 am GMT-5','2026-11-01T06:30Z'],
    [45,'1:30 am GMT-4–1:15 am GMT-5','2026-11-01T06:15Z'],
    [15,'1:30 am–1:45 am','2026-11-01T05:45Z'],
  ] as const){
    const result=describeAvailability(request({kind:'meeting',dayStart:'01:00',dayEnd:'03:00',durationMinutes,
      scope:{label:'on Sunday',startDate:date,endDate:date},timeZone:zone,fixedStart:'01:30'}),
    {status:'complete',calendars:['primary'],events:0,busy:[]},now);
    assert.ok(result.reply.summary.includes(expected),result.reply.summary);
    assert.deepEqual(result.availability.offered,[{start:Date.parse('2026-11-01T05:30Z'),end:Date.parse(end)}]);
    assert.ok(slotLabel({start:Date.parse('2026-11-01T05:30Z'),end:Date.parse(end),timeZone:zone}).includes(expected));
  }
});
