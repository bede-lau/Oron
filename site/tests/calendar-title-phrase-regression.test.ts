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

test('pending-event corrections keep a quoted note out of the title and ask only for an explicit bare end hour',()=>{
 const state={...emptyEventState(ZONE),title:'Original meeting',date:'2026-11-24',startTime:'18:00'};
 const note=extractEventText('Notes: "meeting room"',state,NOW);
 assert.deepEqual(note.update,{description:'meeting room'});
 assert.deepEqual(note.ambiguous,[]);

 for(const text of ['Notes: "as agreed"','Notes: "ask for a room called Cedar"']){
  assert.deepEqual(extractEventText(text,state,NOW).update,{description:text.slice(8,-1)},text);
 }

 const named=extractEventText('Notes: "meeting room", call it "Renamed meeting"',state,NOW);
 assert.deepEqual(named.update,{description:'meeting room',title:'Renamed meeting'});

 assert.deepEqual(extractEventText('Call it "Renamed meeting". Notes: bring a marker',state,NOW).update,{description:'bring a marker',title:'Renamed meeting'});

 const end=extractEventText('end at 7',emptyEventState(ZONE),NOW);
 assert.deepEqual(end.update,{});
 assert.deepEqual(end.ambiguous,[{field:'end',ask:'Should it end at 7am or 7pm?'}]);

 const both=extractEventText('at 3 and end at 7',emptyEventState(ZONE),NOW);
 assert.deepEqual(both.update,{});
 assert.deepEqual(both.ambiguous,[
  {field:'startTime',ask:'Does it start at 3am or 3pm?'},
  {field:'end',ask:'Should it end at 7am or 7pm?'},
 ]);
});

test('agent prepares the short title from the full smoke request even when router title includes schedule details',async context=>{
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

test('quoted calendar notes are literal data regardless of the surrounding title clause',async()=>{
 const {mergeEventState}=await import('../lib/oron/calendar-event-state.ts');
 const state={...emptyEventState(ZONE),title:'Existing title',description:'Earlier text'};
 for(const label of ['Notes','Note','Description'])for(const sep of [': ',' is ',' = ',' should say ']){
  for(const [left,right]of [['"','"'],['“','”'],["'","'"],['‘','’']]){
   for(const description of ['as agreed','ask for a room called Cedar','no title','Google Meet','end at 7','every Thursday','location: Bath','bring paper; packs','verify on Friday','the meeting is private',"don't forget Friday",'don’t forget Friday',"meet at 7 o'clock",'don’t add Google Meet']){
    const note=label+sep+left+description+right;
    for(const [text,title]of [[note,state.title],[note+'; call it "Planning"','Planning'],['call it "Planning"; '+note,'Planning']]){
     const {update,ambiguous}=extractEventText(text,state,NOW);
     assert.deepEqual(ambiguous,[],text);
     assert.deepEqual(mergeEventState(state,update),{...state,title,description},text);
    }
   }
  }
 }
});

test('a qualified end hour asks only about that end and preserves an independent ambiguous start',()=>{
 const state=emptyEventState(ZONE);
 for(let hour=1;hour<=12;hour++)for(const verb of ['end at','finish at','until','end around']){
  const end=verb+' '+hour;
  for(const [text,fields]of [[end,['end']],['at '+(hour%12+1)+' and '+end,['startTime','end']]] as const){
   const {ambiguous,update}=extractEventText(text,state,NOW);
   assert.deepEqual(ambiguous.map(p=>p.field),fields,text);
   assert.equal(update.startTime,undefined,text);
   assert.equal(update.endTime,undefined,text);
  }
 }
});

test('nested quotes belong to the enclosing field and notes retain the stored length limit',()=>{
 const state=emptyEventState(ZONE);
 for(const description of ["location: 'Bath'","call it 'Planning'",'A'.repeat(8000)]){
  for(const [left,right]of [['"','"'],['‘','’'],['“','”']]){
   assert.deepEqual(extractEventText('Notes:'+left+description+right,state,NOW),{update:{description},ambiguous:[]});
  }
 }
 const title="Notes: 'Bring ID'";
 assert.deepEqual(extractEventText('call it "'+title+'"',state,NOW),{update:{title},ambiguous:[]});
});
