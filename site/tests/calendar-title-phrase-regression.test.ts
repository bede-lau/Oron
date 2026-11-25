import assert from 'node:assert/strict';
import test from 'node:test';
import {ask,ownerActions,venueFixture,venueWebResult} from './calendar-venue-harness.ts';
const {extractExplicitCalendarTitle,parseBookingRequest}=await import('../lib/oron/calendar-booking.ts');
const {emptyEventState,extractEventText}=await import('../lib/oron/calendar-event-state.ts');

const NOW=Date.UTC(2026,10,10,12,0);
const ZONE='Europe/London';

test('an unquoted called title stops before the date, time and venue details',()=>{
 const request='Test only: prepare a calendar draft called Oron location smoke test for 24 November 2026 from 21:00 to 21:15 Europe/London at British Museum. No guests or notes. Do not create the event.';
 const plan=parseBookingRequest(request,{now:NOW,timeZone:ZONE});
 assert.ok(plan&&plan.kind==='draft',JSON.stringify(plan));
 assert.equal(plan.payload.title,'Oron location smoke test');
 assert.equal(plan.payload.start,'2026-11-24T21:00:00+00:00');
 assert.equal(plan.payload.end,'2026-11-24T21:15:00+00:00');
});

test('titles keep names and legitimate for/at phrases while quoted titles stay exact',()=>{
 const named=parseBookingRequest("Schedule a calendar event called Rita's Lunch for Two at the Old Bank on 24 November 2026 from 19:00 to 20:00",{now:NOW,timeZone:ZONE});
 assert.ok(named&&named.kind==='draft',JSON.stringify(named));
 assert.equal(named.payload.title,"Rita's Lunch for Two at the Old Bank");

 const quoted=parseBookingRequest('Prepare a calendar draft called "Dinner for Two at the Old Bank" for 24 November 2026 from 19:00 to 20:00 at "British Museum". No guests or notes.',{now:NOW,timeZone:ZONE});
 assert.ok(quoted&&quoted.kind==='draft',JSON.stringify(quoted));
 assert.equal(quoted.payload.title,'Dinner for Two at the Old Bank');
});

test('unquoted terminal punctuation is removed without truncating internal periods or a title containing with',()=>{
 assert.equal(extractExplicitCalendarTitle('Make a calendar event called Team meeting.'),'Team meeting');
 assert.equal(extractExplicitCalendarTitle('Make a calendar event called Dr. Smith for 24 November 2026'),'Dr. Smith');
 assert.equal(extractExplicitCalendarTitle('Make a calendar event called Lunch with Jane for 24 November 2026'),'Lunch with Jane');
 assert.equal(extractExplicitCalendarTitle('Make a calendar event called \"Team dinner\" at British Museum on 24 November 2026 from 19:00 to 20:00'),'Team dinner');
});

test('quoted titles with straight or curly apostrophes remain intact',()=>{
 for(const [quote,title] of [["'Rita's Lunch'","Rita's Lunch"],["‘Rita’s Lunch’",'Rita’s Lunch']] as const){
  const plan=parseBookingRequest(`Schedule a calendar event called ${quote} on 24 November 2026 from 19:00 to 20:00`,{now:NOW,timeZone:ZONE});
  assert.ok(plan&&plan.kind==='draft',JSON.stringify(plan));
  assert.equal(plan.payload.title,title);
 }
});

test('pending event text extraction uses the same title boundary',()=>{
 const request='Make a calendar event called Oron location smoke test for 24 November 2026 from 21:00 to 21:15 Europe/London at British Museum';
 const extracted=extractEventText(request,emptyEventState(ZONE),NOW).update;
 assert.equal(extracted.title,'Oron location smoke test');
 assert.equal(extracted.date,'2026-11-24');
 assert.equal(extracted.startTime,'21:00');
 assert.equal(extracted.endTime,'21:15');

 const ambiguous=extractEventText('Make a calendar event called it for 24 November 2026 from 21:00 to 22:00',emptyEventState(ZONE),NOW).update;
 assert.equal(ambiguous.title,undefined);
});

test('agent prepares the short title from the full smoke request even when router title includes schedule details',async context=>{
 // The request names 24 November 2026: ask() reads the wall clock, so it is frozen at the same NOW the parser tests use.
 context.mock.timers.enable({apis:['Date'],now:NOW});
 const fixture=venueFixture(context);await fixture.connect();
 const museum={name:'British Museum',address:'Great Russell Street, London, WC1B 3DG',url:'https://www.britishmuseum.org/visit'};
 fixture.webResults.push(venueWebResult(museum));fixture.selections.push({status:'found',...museum,question:null});
 fixture.insert('calendar-title-regression','conversation',{title:'Title regression',messageCount:0});
 const message='Test only: prepare a calendar draft called Oron location smoke test for 24 November 2026 from 21:00 to 21:15 Europe/London at British Museum. No guests or notes. Do not create the event.';
 fixture.enqueue('prepare_calendar_booking',{request:message,contextMode:'new_event',title:'Oron location smoke test for 24 November 2026 from 21:00 to 21:15 Europe/London at British Museum',date:'2026-11-24',startTime:'21:00',endTime:'21:15',durationMinutes:15,location:'British Museum',description:null,colour:null,venueSearchQuery:null});
 const pending=await ask('owner',message,false,undefined,'calendar-title-regression');
 assert.equal(pending.completion.status,'needs_input',JSON.stringify({summary:pending.reply.summary,details:fixture.assistant()}));
 const result=await ask('owner','yes, that’s right',false,undefined,'calendar-title-regression');
 assert.equal(result.completion.status,'approval_required',JSON.stringify({summary:result.reply.summary,details:fixture.assistant(),actionIds:result.actionIds}));assert.equal(result.actionIds.length,1);
 const action=await ownerActions().get('owner',result.actionIds[0]);
 assert.equal(action.status,'draft');assert.equal(action.payload.kind,'calendar');
 if(action.payload.kind!=='calendar')throw new Error('Expected a calendar draft');
 assert.equal(action.payload.title,'Oron location smoke test');
 assert.equal(fixture.requests.filter(request=>request.url.includes('googleapis.com')&&request.method!=='GET').length,0,'the regression only prepares a draft');
});
