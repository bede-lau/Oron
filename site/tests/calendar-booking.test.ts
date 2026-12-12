import assert from 'node:assert/strict';
import test from 'node:test';
import {bookedInterval,describeBookingDraft,isoWithOffset,looksLikeBookingRequest,parseBookingRequest,recentAvailability,recoverSlots,type BookingTurn} from '../lib/oron/calendar-booking.ts';

// Tuesday 20 Oct 2026 12:27 Europe/London (BST).
const NOW=Date.UTC(2026,9,20,11,27);
const ZONE='Europe/London';
const FRI_7PM=Date.UTC(2026,9,23,18,0);
const fridayIntent={kind:'dinner',durationMinutes:90,dayStart:'18:00',dayEnd:'22:00',scope:{label:'on Fri 23 Oct',startDate:'2026-10-23',endDate:'2026-10-23'},calendars:['primary'],fixedStart:'19:00'};
const weekIntent={kind:'dinner',durationMinutes:90,dayStart:'18:00',dayEnd:'22:00',scope:{label:'this week',startDate:'2026-10-20',endDate:'2026-10-25'},calendars:['primary'],fixedStart:null,timeZone:ZONE,checkedAt:NOW,offered:[{start:Date.UTC(2026,9,20,17),end:Date.UTC(2026,9,20,21)},{start:Date.UTC(2026,9,21,17),end:Date.UTC(2026,9,21,21)},{start:Date.UTC(2026,9,24,17),end:Date.UTC(2026,9,24,21)}]};
const turns=(...items:BookingTurn[])=>items;
const assistant=(id:string,data:Partial<BookingTurn>):BookingTurn=>({id,role:'assistant',createdAt:NOW-60_000,...data});
const user=(content:string):BookingTurn=>({role:'user',createdAt:NOW-60_000,...({content} as object)});
const draftOf=(message:string,priorTurns?:BookingTurn[])=>{const plan=parseBookingRequest(message,{now:NOW,timeZone:ZONE,priorTurns});assert.ok(plan&&plan.kind==='draft',message+' → '+JSON.stringify(plan));return plan;};
const questionOf=(message:string,priorTurns?:BookingTurn[])=>{const plan=parseBookingRequest(message,{now:NOW,timeZone:ZONE,priorTurns});assert.ok(plan&&plan.kind==='clarify',message+' → '+JSON.stringify(plan));return plan;};

test('booking detection accepts clear single-event bookings and rejects status questions, research, links and other action kinds',()=>{
 for(const yes of ['Can you book that slot as "Bede <> Kassandra", no location yet','Book dinner Friday 7','book the first one','Put that in my calendar','Schedule a call with Sam at 3pm tomorrow','yes please book it','Lock it in'])assert.ok(looksLikeBookingRequest(yes),yes);
 for(const no of ['Research the current public event schedule.','Did you book it?','What is my schedule?','Add this event link to my calendar: https://www.eventbrite.co.uk/e/x-1','No location no action details','Book it and invite Kassandra','Email Sam to book dinner','Cancel the booking','Remind me to book dinner','Please summarize "book that slot"','Explain what “book dinner Friday” would do',"I don't want to book that slot","Please don't book that slot",'Please explain how to book dinner','Could you explain how to book dinner'])assert.ok(!looksLikeBookingRequest(no),no);
 assert.ok(looksLikeBookingRequest('Book that slot as "summarize this"'),'quoted text is title data, not authority');
});

test('negated and informational language cannot become booking intent or a pending title',()=>{
 const recent=turns(assistant('a2',{availability:fridayIntent}));
 const titleQuestion=questionOf('Book Friday at 7pm');
 const pending=turns(user('Book Friday at 7pm'),assistant('q-title',{booking:titleQuestion.pending}));
 for(const message of ["I don't want to book that slot","Please don't book that slot",'Please explain how to book dinner','Could you explain how to book dinner']){
  assert.equal(parseBookingRequest(message,{now:NOW,timeZone:ZONE,priorTurns:recent}),null,`recent availability: ${message}`);
  assert.equal(parseBookingRequest(message,{now:NOW,timeZone:ZONE,priorTurns:pending}),null,`pending title: ${message}`);
 }
 // Polite affirmative wording and a negative-looking quoted title remain valid.
 assert.ok(looksLikeBookingRequest('Please book that slot as "Don\'t Panic"'));
 const affirmative=draftOf('Please book that slot as "Don\'t Panic"',recent);
 assert.equal(affirmative.payload.title,"Don't Panic");
});

test('legacy v88 fixedStart metadata recovers the exact interval; offered slots recover as offered',()=>{
 assert.deepEqual(recoverSlots(fridayIntent as never),[{start:FRI_7PM,end:FRI_7PM+90*60_000,timeZone:ZONE,calendarId:'primary',kind:'dinner',from:'fixed',durationMinutes:90}]);
 assert.equal(recoverSlots(weekIntent as never).length,3);assert.equal(recoverSlots(weekIntent as never)[0].from,'offered');
 // Unrelated assistant replies between the availability answer and the booking do not hide it; a pending clarification is skipped.
 const recent=recentAvailability(turns(assistant('a2',{availability:fridayIntent}),user('book it'),assistant('a3',{}),user('no location'),assistant('a4',{availability:{pending:true,request:'x',missing:'date',token:'x'}})));
 assert.equal(recent?.messageId,'a2');assert.equal(recent?.checkedAt,NOW-60_000);
});

test('the exact live request becomes one Friday 19:00–20:30 draft with blank optional fields and no guests',()=>{
 const draft=draftOf('Can you book that slot as "Bede <> Kassandra", no location yet',turns(assistant('a2',{availability:fridayIntent})));
 assert.deepEqual(draft.payload,{kind:'calendar',calendarId:'primary',title:'Bede <> Kassandra',start:'2026-10-23T19:00:00+01:00',end:'2026-10-23T20:30:00+01:00',timeZone:ZONE,description:'',location:''});
 assert.deepEqual(draft.omitted,['location']);assert.equal(draft.availabilityMessageId,'a2');assert.deepEqual(draft.assumed,[]);
 assert.equal(describeBookingDraft(draft,'your primary Google Calendar'),'Draft’s ready. Have a look, then tap Approve & run when you’re good.');
 assert.equal(isoWithOffset(Date.UTC(2026,10,2,19),ZONE),'2026-11-02T19:00:00+00:00','GMT after the clocks change');
});

test('several offered slots need one targeted choice; ordinal, weekday and exact-time answers pick exactly one and book the requested duration',()=>{
 const prior=turns(assistant('w1',{availability:weekIntent}));
 const asked=questionOf('Book that slot as "Team dinner"',prior);
 assert.equal(asked.question,'Which one: Tue 20 Oct 6 pm–10 pm, or Wed 21 Oct 6 pm–10 pm, or Sat 24 Oct 6 pm–10 pm?');
 assert.equal(asked.pending.missing,'choice');assert.equal(asked.pending.title,'Team dinner');
 const pendingTurns=turns(...prior,user('Book that slot as "Team dinner"'),assistant('w2',{booking:asked.pending}));
 assert.equal(draftOf('the second one',pendingTurns).payload.start,'2026-10-21T18:00:00+01:00');
 assert.equal(draftOf('Saturday',pendingTurns).payload.start,'2026-10-24T18:00:00+01:00');
 assert.equal(draftOf('Saturday at 8pm',pendingTurns).payload.start,'2026-10-24T20:00:00+01:00');
 assert.equal(draftOf('Book the first one as "Team dinner"',prior).payload.end,'2026-10-20T19:30:00+01:00','the 90-minute dinner, not the whole free window');
 assert.deepEqual(bookedInterval({start:0,end:4*3_600_000,timeZone:ZONE,calendarId:'primary',kind:'dinner',from:'offered',durationMinutes:90}).end,90*60_000);
 assert.equal(parseBookingRequest('Thanks, that is all',{now:NOW,timeZone:ZONE,priorTurns:pendingTurns}),null,'a non-answer falls through');
});

test('without availability context: explicit day and time drafts with the stated default duration; missing time asks only for timing; missing title asks only for a title',()=>{
 const dinner=draftOf('Book dinner Friday 7');
 assert.deepEqual([dinner.payload.title,dinner.payload.start,dinner.payload.end],['Dinner','2026-10-23T19:00:00+01:00','2026-10-23T20:30:00+01:00']);
 assert.deepEqual(dinner.assumed,['title “Dinner”','90 min']);
 const noTime=questionOf('Book a dinner on Friday');
 assert.equal(noTime.question,'What time on Fri 23 Oct?');
 assert.equal(draftOf('7pm',turns(user('Book a dinner on Friday'),assistant('q1',{booking:noTime.pending}))).payload.start,'2026-10-23T19:00:00+01:00');
 assert.equal(questionOf('Book a dinner').question,'Which day and time for the dinner?');
 const noTitle=questionOf('Book Friday at 7pm');
 assert.equal(noTitle.question,'What should I call it? (Fri 23 Oct 7 pm–8 pm)');
 assert.equal(draftOf('Bede <> Kassandra',turns(user('Book Friday at 7pm'),assistant('q2',{booking:noTitle.pending}))).payload.title,'Bede <> Kassandra');
 const ambiguous=questionOf('Schedule a call with Sam at 7 tomorrow');
 assert.equal(ambiguous.question,'Did you mean 7am or 7pm?');
 assert.equal(draftOf('pm',turns(user('Schedule a call with Sam at 7 tomorrow'),assistant('q3',{booking:ambiguous.pending}))).payload.start,'2026-10-21T19:00:00+01:00');
});

test('declined optional details are carried in the pending state and never re-asked; a past slot is never booked',()=>{
 const prior=turns(assistant('w1',{availability:weekIntent}));
 const asked=questionOf('Book that slot, no location and no notes',prior);
 assert.deepEqual(asked.pending.omitted,['location','description']);
 const done=draftOf('the first one',turns(...prior,user('Book that slot, no location and no notes'),assistant('w2',{booking:asked.pending})));
 assert.deepEqual([done.payload.title,done.payload.location,done.payload.description,done.omitted],['Dinner','','',['location','description']]);
 assert.deepEqual(done.assumed,['title “Dinner”']);
 const past={...fridayIntent,scope:{label:'on Mon 19 Oct',startDate:'2026-10-19',endDate:'2026-10-19'}};
 assert.match(questionOf('Book that slot as "Late"',turns(assistant('p1',{availability:past}))).question,/already passed/);
 assert.match(questionOf('Book that slot as "Old"',turns(assistant('s1',{availability:{...weekIntent,checkedAt:NOW-3*86_400_000,offered:weekIntent.offered.slice(0,1)}}))).question,/^I checked .* on 2026-10-17\. Want me to check again/);
});

test('an explicit clock, date or duration is resolved before any ordinal, reference or lone-option fallback and is never silently ignored',()=>{
 const prior=turns(assistant('a2',{availability:fridayIntent}));
 // A conflicting explicit time with a single offered option becomes that explicit interval, not the option.
 const eight=draftOf('book that slot at 8pm as "Late dinner"',prior);
 assert.deepEqual([eight.payload.start,eight.payload.end,eight.slot.from],['2026-10-23T20:00:00+01:00','2026-10-23T21:30:00+01:00','explicit']);
 assert.deepEqual(eight.assumed,[]);
 // An invalid date clarifies instead of falling back to the offered slot.
 const invalid=questionOf('book that slot on 31 February as "Dinner"',prior);
 assert.equal(invalid.question,'“31 February” isn’t a real date. Which date should I book?');
 assert.equal(draftOf('Saturday',turns(...prior,user('book that slot on 31 February as "Dinner"'),assistant('q4',{booking:invalid.pending}))).payload.start,'2026-10-24T19:00:00+01:00');
 // An invalid explicit clock is a question, never a silent fallback to the offered 19:00.
 const invalidClock=questionOf('book that slot at 25 pm as "Dinner"',prior);
 assert.equal(invalidClock.question,'“25 pm” isn’t a valid time. What time should I book (for example 7pm or 19:30)?');
 assert.equal(questionOf('book that slot at 25pm',prior).pending.missing,'time');
 assert.equal(draftOf('8pm',turns(...prior,user('book that slot at 25 pm as "Dinner"'),assistant('q5',{booking:invalidClock.pending}))).payload.start,'2026-10-23T20:00:00+01:00');
 // A changed duration overrides the inherited 90 minutes.
 const long=draftOf('book that for 2 hours as "Long dinner"',prior);
 assert.deepEqual([long.payload.start,long.payload.end],['2026-10-23T19:00:00+01:00','2026-10-23T21:00:00+01:00']);
 // Ambiguous bare hour on a non-evening kind asks am/pm rather than picking the option.
 const meeting=questionOf('book a meeting at 7 on Friday',turns(assistant('m1',{availability:{...fridayIntent,kind:'meeting',durationMinutes:60}})));
 assert.equal(meeting.question,'Did you mean 7am or 7pm?');
 // Later explicit omission clears an earlier value; a later value replaces an earlier omission.
 const located=questionOf('Book that slot at 7pm, location is Dishoom',turns(assistant('w1',{availability:weekIntent})));
 assert.equal(located.pending.location,'Dishoom');
 const cleared=draftOf('Tuesday, no location, title "Dinner"',turns(assistant('w1',{availability:weekIntent}),user('x'),assistant('w2',{booking:located.pending})));
 assert.deepEqual([cleared.payload.location,cleared.omitted],['',['location']]);
});

test('explicit dates do not mask the declared calendar clock or range',()=>{
 for(const date of ['Saturday 28 November 2026','Saturday 7 November 2026','Saturday 28/11/2026','2026-11-28']){
  const day=date.includes('7 November')?'07':'28';
  const draft=draftOf(`Prepare a calendar event called Railway QA Meet for ${date} from 9:00 am to 10:00 am Europe/London. Add Google Meet video conferencing. Set the Calendar event color to blue. Keep it as a draft for approval.`);
  assert.equal(draft.payload.title,'Railway QA Meet');
  assert.equal(draft.payload.start,`2026-11-${day}T09:00:00+00:00`);
  assert.equal(draft.payload.end,`2026-11-${day}T10:00:00+00:00`);
  assert.equal(draft.payload.location,'');
  assert.equal(draft.payload.description,'');
 }
 assert.equal(questionOf('Prepare a calendar event called Date only for Saturday 28 November 2026').pending.missing,'time');
 assert.match(questionOf('Prepare a calendar event called Invalid for Saturday 28 November 2026 at 25 pm').question,/25 pm.*isn’t a valid time/);
 assert.equal(draftOf('Book dinner Friday 7 as "Quick dinner"').payload.start,'2026-10-23T19:00:00+01:00');
});

test('a numeric date clause ends the title while literal slash text stays in the title',()=>{
 for(const date of ['7/11','07/11/26','07/11/2026']){
  const {payload}=draftOf(`Book called QA for ${date} at 9am`);
  assert.deepEqual([payload.title,payload.start],['QA','2026-11-07T09:00:00+00:00']);
 }
 const quotedTitles=[['"QA for 7/11"','QA for 7/11'],['“QA for 7/11”','QA for 7/11'],
  ["'QA for 7/11'",'QA for 7/11'],['‘QA for 7/11’','QA for 7/11'],
  ["'Rita's QA for 7/11'","Rita's QA for 7/11"],['‘Rita’s QA for 7/11’','Rita’s QA for 7/11']];
 for(const [quoted,title] of quotedTitles){
  const {payload}=draftOf(`Book meeting called ${quoted} for 8/11 at 9am`);
  assert.deepEqual([payload.title,payload.start],[title,'2026-11-08T09:00:00+00:00'],quoted);
 }
 for(const title of ['QA for 30/02','Review for 7/11 points']){
  const {payload}=draftOf(`Book meeting called ${title} on 2026-11-08 at 9am`);
  assert.deepEqual([payload.title,payload.start],[title,'2026-11-08T09:00:00+00:00']);
 }
});
