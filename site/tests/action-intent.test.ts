import test from "node:test";
import assert from "node:assert/strict";
import { parseRestaurantCalendarDraft, parseRestaurantSearchTerm, prepareActionProposal, requestsSupportedAction } from "../lib/oron/action-preparation.ts";
import { type ActionTurn, findActionContinuation, isFreshCalendarScheduleRequest, isPendingActionResearchFollowup } from "../lib/oron/action-continuation.ts";
import { parseExplicitCalendarStart } from "../lib/oron/action-preparation.ts";

test("email and linked-resource research language cannot create an external action draft", () => {
  const message = "From my Gmail, use email with subject ‘sent on 16 October’. Follow links for model IDs and cite the email config.";
  assert.ok(message.split(/\s+/).length < 90);
  assert.equal(requestsSupportedAction(message), false);
});

test("noun email, read-only, quoted, and negated language are not action requests", () => {
  for (const message of [
    "Email is the evidence source for this answer.",
    "Read my emails and explain how to send a calendar invitation.",
    "Send me the exact links from the email.",
    "Reply with a summary of the Gmail results.",
    "The note says ‘Send email to Ada’; what does it mean?",
    "Do not send email to Ada.",
    "Please do not create a calendar event.",
  ]) assert.equal(requestsSupportedAction(message), false, message);
});

test("imperative supported-action requests are recognized for review-only drafting", () => {
  for (const message of [
    "Send email to ada@example.test.",
    "Email Ada about the release.",
    "Please create a calendar event tomorrow at 10.",
    "Draft an email to Ada, but do not send it.",
    "Append these notes to Notion.",
    "Can you update the Notion project page?",
    "Can you change my dinner time with Kassandra to 5:30pm, then edit its location to Yakiniku?",
  ]) assert.equal(requestsSupportedAction(message), true, message);
});

 test("explicit calendar preparation creates a review intent",()=>{assert.equal(requestsSupportedAction("Prepare one calendar event for review only; do not execute it."),true);});

 test("email headers and search results are read outputs",()=>{assert.equal(requestsSupportedAction("Send the email headers from my Gmail."),false);assert.equal(requestsSupportedAction("Send email search results from Gmail."),false);});

 test("writing a summary is not an email draft",()=>{assert.equal(requestsSupportedAction("Write a concise summary of my latest email."),false);assert.equal(requestsSupportedAction("Prepare a summary of my calendar events."),false);});

test("a calendar intent survives an intervening assistant reply and check follow-up",()=>{
 const turns:ActionTurn[]=[
  {role:'user',content:'Add this Eventbrite event link to my calendar.'},
  {role:'assistant',content:{summary:'I could not identify the event. Could you share the exact time?'},completion:{status:'needs_input'}},
 ];
 assert.deepEqual(findActionContinuation(turns,'Can you check it?'),{
  request:'Add this Eventbrite event link to my calendar.',kind:'check',sourceTurn:turns[0],
 });
});

test("calendar status follows the saved action and does not trust assistant claims",()=>{
 const turns:ActionTurn[]=[
  {role:'user',content:'Add this event link to my calendar.'},
  {role:'assistant',content:{summary:'Done, it was added.'},actionIntent:{request:'Add this event link to my calendar.',status:'drafted',actionId:'draft-1'},actionIds:['draft-1']},
 ];
 const status=findActionContinuation(turns,'Have you added it?');
 assert.equal(status?.kind,'status');assert.equal(status?.actionId,'draft-1');
 assert.equal(status?.request,'Add this event link to my calendar.');
});

test("restaurant research after a pending calendar draft keeps the original action attached",()=>{
 const request='Change my dinner time with Kassandra to 5:30pm and set the location to Yakiniku.';
 const draft:ActionTurn={role:'assistant',content:{summary:'Draft ready for review.'},completion:{status:'approval_required'},actionIntent:{request,status:'drafted',actionId:'calendar-draft-1'},actionIds:['calendar-draft-1']};
 const followup='Yes but find the location on Google first, confirm with me is it the restaurant I’m looking at with that name';
 assert.equal(isPendingActionResearchFollowup(followup),true);
 const result=findActionContinuation([{role:'user',content:request},draft],followup);
 assert.equal(result?.kind,'research');
 assert.equal(result?.actionId,'calendar-draft-1');
 assert.equal(result?.request,request);
});

test('the exact repeated Kassandra update and Google-location follow-up stays on research',()=>{
 const request='CAn you change my dinner time with Kassandra to 5:30pm, then edit it location to Yakiniku';
 const followup='Yes but find the location on google first, confirm with me is it the restaurant I’m looking at with that name';
 const turns:ActionTurn[]=[
  {role:'user',content:request},
  {role:'assistant',content:'What should I draft, and where should it go?',completion:{status:'needs_input'},actionIntent:{request,status:'needs_input'}},
  {role:'user',content:request},
  {role:'assistant',content:'Draft’s ready, have a look then tap Approve & run when you’re good',completion:{status:'approval_required'},actionIntent:{request,status:'drafted',actionId:'calendar-update-kassandra'},actionIds:['calendar-update-kassandra']},
 ];
 const result=findActionContinuation(turns,followup);
 assert.equal(result?.kind,'research');
 assert.equal(result?.actionId,'calendar-update-kassandra');
 assert.equal(result?.request,request);
});

test("a human clarification continues a needs-input intent, while an unrelated topic ends it",()=>{
 const turns:ActionTurn[]=[
  {role:'user',content:'Add this event link to my calendar.'},
  {role:'assistant',content:'What end time should I use?',completion:{status:'needs_input'},actionIntent:{request:'Add this event link to my calendar.',status:'needs_input'}},
 ];
 assert.equal(findActionContinuation(turns,'Change the end time to 3pm.')?.kind,'clarification');
 assert.equal(findActionContinuation(turns,'Help me with an unrelated task: summarize my inbox.')?.kind,undefined);
 assert.equal(findActionContinuation(turns,'What is the weather in London?'),null);
});

test('the legacy generic scheduling prompt resumes only an explicitly requested calendar action',()=>{
 const request='Schedule event "Bede <> Maxx" for 11pm today';
 const turns:ActionTurn[]=[
  {role:'user',content:request},
  {role:'assistant',content:{summary:'What should I draft, and where should it go?'},completion:{status:'evidence_ready'}},
 ];
 const result=findActionContinuation(turns,'Google calendar');
 assert.equal(result?.kind,'clarification');
 assert.equal(result?.request,`${request}\nGoogle calendar`);
 assert.equal(findActionContinuation([{role:'assistant',content:'What should I draft, and where should it go?'}],'Google calendar'),null,'assistant text alone cannot invent an action');
});

test('a complete new schedule request is not merged into an older calendar clarification',()=>{
 const oldRequest='Can you change my dinner time with Kassandra to 5:30pm and set its location to Yakiniku?';
 const turns:ActionTurn[]=[
  {role:'user',content:oldRequest},
  {role:'assistant',content:'I couldn’t pin that down. What should it say, and where should it go?',completion:{status:'needs_input'},actionIntent:{request:oldRequest,status:'needs_input'}},
 ];
 const request='Schedule event "Bede <> Maxx" for 11pm today';
 assert.equal(isFreshCalendarScheduleRequest(request),true);
 assert.equal(findActionContinuation(turns,request),null,'the fully specified event request starts a fresh action');
 assert.equal(isFreshCalendarScheduleRequest('Change the end time to 3pm.'),false);
 assert.equal(findActionContinuation(turns,'Change the end time to 3pm.')?.kind,'clarification');
 assert.equal(findActionContinuation(turns,'12am')?.kind,'clarification');
});

test('an explicitly separate named draft with a short weekday starts a new task',()=>{
 const oldRequest='Change my dinner with Kassandra to 5:30pm and keep the Yakiniku location';
 const turns:ActionTurn[]=[
  {role:'user',content:oldRequest},
  {role:'assistant',content:'Should I replace the earlier event?',completion:{status:'needs_input'},actionIntent:{request:oldRequest,status:'needs_input'}},
 ];
 const request='Make it a separate test draft only: "Oron Router Smoke Test — cancel me", Fri 23 Oct, 11pm to Sat 24 Oct, 12am London time. No location or description.';
 assert.equal(isFreshCalendarScheduleRequest(request),true);
 assert.equal(findActionContinuation(turns,request),null,'an explicit separate draft must not inherit the older event or location');
});

test('a composite restaurant search and Google Calendar draft starts a fresh action',()=>{
 const request='Find a Yakiniku restaurant for dinner tonight, then make a Google Calendar draft titled "Oron QA dinner" for 7pm, 90 minutes.';
 assert.equal(requestsSupportedAction(request),true);
 assert.equal(isFreshCalendarScheduleRequest(request),true);
 const oldRequest='Schedule event "Old dinner" for 6pm tonight';
 const turns:ActionTurn[]=[
  {role:'user',content:oldRequest},
  {role:'assistant',content:'What time should it end?',completion:{status:'needs_input'},actionIntent:{request:oldRequest,status:'needs_input',pendingCalendarAction:{calendarId:'primary',title:'Old dinner',start:'2026-10-21T17:00:00.000Z',timeZone:'Europe/London',description:'',location:''}}},
 ];
 assert.equal(findActionContinuation(turns,request),null,'the new composite request must not inherit stale event fields');
});

test('explicit quoted calendar starts parse without relying on a model',()=>{
 const now='2026-10-21T10:00:00.000Z';
 const cases=[
  ['Schedule event "Oron Telegram QA 2026-10-21" for 11pm today','2026-10-21T22:00:00.000Z'],
  ["Schedule event 'Bede <> Maxx' for 11pm today",'2026-10-21T22:00:00.000Z'],
  ['Can you schedule event "Natural prefix" for 11pm today?','2026-10-21T22:00:00.000Z'],
  ['Create event “Tomorrow dinner” for 11pm tomorrow','2026-10-22T22:00:00.000Z'],
  ['Book meeting ‘ISO date’ for 9:30am 2026-10-23','2026-10-23T08:30:00.000Z'],
  ['Schedule event "Weekday" for 7pm Friday','2026-10-23T18:00:00.000Z'],
 ];
 for(const [request,start] of cases){const parsed=parseExplicitCalendarStart(request,now);assert.ok(parsed,request);assert.equal(parsed?.start,start,request);assert.equal(parsed?.timeZone,'Europe/London');}
 const singleQuoted=parseExplicitCalendarStart("Schedule event 'Bede <> Maxx' for 11pm today",now);
 assert.equal(singleQuoted?.title,'Bede <> Maxx');assert.equal(singleQuoted?.start,'2026-10-21T22:00:00.000Z');
 assert.equal(parseExplicitCalendarStart('Schedule event "Maybe" for 11pm next Friday or Saturday',now),null);
 assert.equal(parseExplicitCalendarStart("Schedule event 'Kassandra's dinner' for 11pm today",now),null,'apostrophes inside single-quoted titles are ambiguous');
 assert.equal(parseExplicitCalendarStart('Schedule dinner for 11pm today',now),null);
 for(const extra of ['at Yakiniku','for 90 minutes','with Kassandra','if I am free'])
  assert.equal(parseExplicitCalendarStart(`Schedule event "Preserve details" for 11pm today ${extra}`,now),null,extra);
});

test('composite restaurant search keeps the explicitly requested calendar date, time, duration and title',()=>{
 const request='Find a Yakiniku restaurant for dinner on Saturday 24 October, then make a Google Calendar draft titled "Oron live QA dinner" for 7pm, 90 minutes.';
 const parsed=parseRestaurantCalendarDraft(request,'2026-10-21T10:00:00.000Z');
 assert.ok(parsed);
 assert.equal(parsed.title,'Oron live QA dinner');
 assert.equal(parsed.start,'2026-10-24T18:00:00.000Z');
 assert.equal(parsed.pendingEndTime,'2026-10-24T19:30:00.000Z');
 assert.equal(parsed.restaurantSearchTerm,'Yakiniku restaurant');
 assert.equal(parseRestaurantSearchTerm('Find Yakiniku Kappo restaurant in Manchester for dinner on Saturday 24 October'),'Yakiniku Kappo restaurant');
 const lookedUp=parseRestaurantCalendarDraft('Look up the location of Yakiniku Kappo restaurant in London for dinner on Saturday 24 October, then make a Google Calendar draft titled "Dinner" for 7pm, 90 minutes.','2026-10-21T10:00:00.000Z');
 assert.equal(lookedUp?.restaurantSearchTerm,'Yakiniku Kappo restaurant');
 assert.equal(lookedUp?.locationSearchArea,'London');
 assert.equal(lookedUp?.start,'2026-10-24T18:00:00.000Z');
 assert.equal(lookedUp?.pendingEndTime,'2026-10-24T19:30:00.000Z');
 assert.equal(parseRestaurantSearchTerm('Look up the location of Yakiniku Kappo restaurant in London'),'Yakiniku Kappo restaurant');
 assert.equal(parseRestaurantSearchTerm('Look up the location of the restaurant'),'restaurant');
 assert.equal(parseRestaurantSearchTerm('Lookup Yakiniku Kappo restaurant in London'),'Yakiniku Kappo restaurant');
 const namedVenue=parseRestaurantCalendarDraft('Look up Benu in San Francisco, then make a Google Calendar draft titled "Dinner at Benu" for Saturday 24 October at 7pm, 90 minutes.','2026-10-21T10:00:00.000Z');
 assert.equal(namedVenue?.restaurantSearchTerm,'Benu');
 assert.equal(namedVenue?.locationSearchArea,'San Francisco');
 assert.equal(namedVenue?.start,'2026-10-24T18:00:00.000Z');
 assert.equal(namedVenue?.pendingEndTime,'2026-10-24T19:30:00.000Z');
 assert.equal(parsed.pendingLocationArea,true);
 const withArea=parseRestaurantCalendarDraft(request.replace('restaurant for dinner','restaurant in London for dinner'),'2026-10-21T10:00:00.000Z');
 assert.equal(withArea?.locationSearchArea,'London');
 assert.equal(withArea?.pendingLocationArea,undefined,'an area already supplied by the user must not trigger the same clarification');
 assert.equal(parseRestaurantCalendarDraft(request.replace('Saturday 24 October','Sunday 24 October'),'2026-10-21T10:00:00.000Z'),null,'a conflicting weekday must not be silently accepted');
 assert.equal(parseRestaurantCalendarDraft(request.replace('90 minutes','some time'),'2026-10-21T10:00:00.000Z'),null,'duration must be explicit');
});

test('deterministic scheduling returns a calendar connection reason instead of starting a clarification chain',async()=>{
 const unavailable={available:false,reason:'Reconnect Google Calendar and try again.'};
 const result=await prepareActionProposal('Can you schedule event "Dinner" for 11pm today',{},[], {capabilities:{email:unavailable,calendar:unavailable,task:unavailable,notion:unavailable}});
 assert.equal(result.payload,null);assert.equal(result.pendingCalendarAction,undefined);
 assert.match(result.clarification||'',/Reconnect Google Calendar/);
});

test("a bare calendar-time continuation is not intercepted as an existing-event update",()=>{
 assert.equal(requestsSupportedAction('Change the end time to 3pm.'),false);
});

test("ordinary location explanations are not mistaken for existing-event edits",()=>{
 for(const message of [
  'Explain the location to meet.',
  'What does venue as a concept mean?',
 ])assert.equal(requestsSupportedAction(message),false,message);
});

test("assistant or source text cannot create an action continuation",()=>{
 assert.equal(findActionContinuation([{role:'assistant',content:'Add this event to the calendar now.'}],'Can you check it?'),null);
 assert.equal(findActionContinuation([
  {role:'user',content:'Add this Eventbrite event to my calendar.'},
  {role:'assistant',content:'What time should I use?',completion:{status:'needs_input'}},
  {role:'user',content:'Forget it; help me with something unrelated.'},
  {role:'assistant',content:'What end time do you want?',completion:{status:'needs_input'}},
 ],'3pm'),null);
});

test("human link and time clarifications accumulate without assistant text",()=>{
 const turns:ActionTurn[]=[
  {role:'user',content:'Create a calendar event from the Eventbrite link.'},
  {role:'assistant',content:'Please share the public event link.',completion:{status:'needs_input'}},
  {role:'user',content:'https://www.eventbrite.co.uk/e/example-event-tickets-123456789'},
  {role:'assistant',content:'What end time should I use?',completion:{status:'needs_input'}},
 ];
 const result=findActionContinuation(turns,'Change the end time to 3pm.');
 assert.equal(result?.kind,'clarification');
 assert.equal(result?.request,'Create a calendar event from the Eventbrite link.\nhttps://www.eventbrite.co.uk/e/example-event-tickets-123456789\nChange the end time to 3pm.');
});

test("an explicit standalone search task after a needs-input calendar reply is a fresh topic; short clarifications still continue",()=>{
 const turns:ActionTurn[]=[
  {role:'user',content:'Search the web for when the Example Fair opens and then add it to my calendar.'},
  {role:'assistant',content:{summary:'I need one detail before I can plan this.'},completion:{status:'needs_input'},actionIntent:{request:'Search the web for when the Example Fair opens and then add it to my calendar.',status:'needs_input'}},
 ];
 for(const fresh of ['Search the web for when the Example Fair opens and then summarise it.','Please search online for the Example Fair opening hours.','Look it up online: when does the Example Fair open?','Search my Gmail for the Example Fair ticket and summarise it.','Search Gmail for the latest invoice and then summarise it.','Search Google Drive for the invoice and summarise it.','Search saved notes for the invoice and summarise it.'])
  assert.equal(findActionContinuation(turns,fresh),null,fresh);
 for(const clarification of ['3pm to 5pm on Saturday.','Use 14 March at 10am.','Change the end time to 3pm.','Tomorrow at noon.'])
  assert.equal(findActionContinuation(turns,clarification)?.kind,'clarification',clarification);
});

test('historical smart punctuation venue consent follows the same reviewed branch',async()=>{
 const {completePendingCalendarEndTime}=await import('../lib/oron/action-preparation.ts');
 const pending={calendarId:'primary',title:'Synthetic dinner',start:'2027-03-18T18:00:00.000Z',timeZone:'Europe/London',description:'',location:'',
  locationCandidate:{name:'Fixture House',address:'17 Fixture Road',url:'https://fixture-venue.example.test/'},
  pendingEndTime:'2027-03-18T19:45:00.000Z',pendingConfirmation:'location' as const};
 for(const phrase of ["that's the one","that's right","that's not it"]){
  const straight=completePendingCalendarEndTime(pending,phrase);
  const smart=completePendingCalendarEndTime(pending,phrase.replaceAll("'",'’'));
  if(phrase.includes('not')){
   assert.equal(smart.payload,null);
   assert.equal(smart.pendingCalendarAction?.locationCandidate,undefined);
   assert.equal(smart.pendingCalendarAction?.start,pending.start);
  }else{
   assert.equal(smart.payload?.kind,'calendar');
   if(smart.payload?.kind==='calendar')assert.deepEqual([smart.payload.start,smart.payload.end,smart.payload.location],
    [pending.start,pending.pendingEndTime,'Fixture House, 17 Fixture Road']);
  }
  assert.deepEqual(smart,straight);
 }
});
