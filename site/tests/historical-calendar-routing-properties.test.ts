import assert from 'node:assert/strict';
import test from 'node:test';
import { findActionContinuation } from '../lib/oron/action-continuation.ts';
import { publicVenueQuery, publicVenueSpan } from '../lib/oron/calendar-venue.ts';
import type { ActionTurn } from '../lib/oron/action-continuation.ts';

const timeZone = 'Europe/London';

test('an attachment booking request needs an explicit Calendar destination to draft a copy', async () => {
  const { requestsAttachmentEvent } = await import('../lib/oron/attachment-calendar.ts');
  for (const [booking, calendarCopy] of [
    ['Book this workshop', 'Book this workshop on my calendar'],
    ['Book this class', 'Book this class in my calendar'],
    ['Book this appointment', 'Book this appointment on my calendar'],
  ]) {
    assert.equal(requestsAttachmentEvent(booking), false, booking);
    assert.equal(requestsAttachmentEvent(calendarCopy), true, calendarCopy);
  }
  assert.equal(requestsAttachmentEvent('Add this to my calendar'), true);
});

test('the exact quoted Calendar venue keeps its typographic apostrophe', async () => {
  const { parseBookingRequest } = await import('../lib/oron/calendar-booking.ts');
  const options = { now: Date.UTC(2026, 9, 23, 12), timeZone, calendarId: 'primary' };
  for (const spelling of ['"Fisher’s Hall"', '“Fisher’s Hall”', '‘Fisher’s Hall’']) {
    const plan = parseBookingRequest('Add a calendar event called Visit tomorrow from 3pm to 4pm, location: ' + spelling, options);
    assert.ok(plan && plan.kind === 'draft', spelling);
    assert.equal(plan.payload.location, 'Fisher’s Hall', spelling);
  }
});

test('a verified event link stays outside legacy free-text Calendar state', async () => {
  const { activePendingEvent } = await import('../lib/oron/calendar-event-state.ts');
  const now = Date.UTC(2026, 9, 23, 12);
  const turns = (request: string) => [
    { id: 'fixture-request', role: 'user', content: request, createdAt: now - 1000 },
    {
      id: 'fixture-reply',
      role: 'assistant',
      content: { summary: 'What time?', followUp: null },
      completion: { status: 'needs_input' },
      actionIntent: { status: 'needs_input', request },
      createdAt: now - 500,
    },
  ];
  const linked = 'Add this event to my calendar https://example.test/verified-event';
  const ordinary = 'Schedule a meeting on my calendar tomorrow at 3pm';
  assert.equal(activePendingEvent(turns(linked), timeZone, now), null);
  assert.ok(activePendingEvent(turns(ordinary), timeZone, now));
});

test('a city answer keeps the original pending Calendar event details', () => {
  const request = 'Add a Google Calendar event called Fixture Dinner on 23 October at 7pm.';
  const pending = {
    calendarId: 'primary',
    title: 'Fixture Dinner',
    start: '2026-10-23T18:00:00.000Z',
    timeZone,
    description: '',
    location: '',
    pendingLocationArea: true,
    restaurantSearchTerm: 'Maple Grill',
  };
  const reply: ActionTurn = {
    role: 'assistant',
    content: { summary: 'What city or neighborhood should I search?' },
    completion: { status: 'needs_input' },
    actionIntent: { request, status: 'needs_input', pendingCalendarAction: pending },
  };
  const result = findActionContinuation([{ role: 'user', content: request }, reply], 'London');
  assert.equal(result?.kind, 'research');
  assert.equal(result?.locationArea, 'London');
  assert.deepEqual(result?.pendingCalendarAction, pending);
});

test('an imperative Calendar agenda read is independent of a pending title correction', async () => {
  const { isQuestionDetour } = await import('../lib/oron/calendar-event-state.ts');
  assert.equal(isQuestionDetour('Show my calendar tomorrow'), true);
  assert.equal(isQuestionDetour('Call it Review forum'), false);
});

test('an otherwise matching cancelled Calendar readback is not a verified receipt', async t => {
  const { reconcileProviderAction } = await import('../lib/oron/action-providers.ts');
  const action = {
    kind: 'calendar' as const,
    calendarId: 'primary',
    title: 'Fixture rehearsal',
    start: '2031-05-03T10:00:00+01:00',
    end: '2031-05-03T10:30:00+01:00',
    timeZone,
    description: 'Fixture notes',
    location: 'Room 2',
  };
  const credentials = { googleAccessToken: 'fixture-access-token' };
  const execution = 'synthetic-verified-attempt';
  let status = 'confirmed';
  const requests = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'www.googleapis.com');
    assert.equal(init?.method ?? 'GET', 'GET');
    return Response.json({
      id: url.pathname.split('/').at(-1),
      status,
      summary: action.title,
      start: { dateTime: action.start, timeZone },
      end: { dateTime: action.end, timeZone },
      description: action.description,
      location: action.location,
    });
  });
  assert.equal((await reconcileProviderAction(action, credentials, execution))?.verified, true);
  status = 'cancelled';
  assert.equal(await reconcileProviderAction(action, credentials, execution), null);
  assert.equal(requests.mock.callCount(), 2);
});

test('explicit public venue research keeps the exact pending calendar draft',()=>{
 const request='Change my dinner reservation to 5:30pm and set the location to Maple Grill.';
 const draft={role:'assistant',content:{summary:'Draft ready for review.'},completion:{status:'approval_required'},
  actionIntent:{request,status:'drafted' as const,actionId:'calendar-draft-1'},actionIds:['calendar-draft-1']};
 const result=findActionContinuation([{role:'user',content:request},draft],
  'Yes but find the location on Google first, confirm with me is it the restaurant I’m looking at with that name');
 assert.equal(result?.kind,'research');
 assert.equal(result?.actionId,'calendar-draft-1');
 assert.equal(result?.request,request);
});

test('the exact candidate and draft survive affirmative venue confirmation',()=>{
 const request='Change my dinner time to 5:30pm and set the Calendar location to Maple Grill.';
 const pending={actionId:'fixture-action',revision:1,candidate:{name:'Maple Grill Soho',address:'47 Fixture Street, London',url:'https://venue.example.test/soho'}};
 const reply={role:'assistant',content:{summary:'Is Maple Grill Soho the one?'},completion:{status:'needs_input'},
  actionIntent:{request,status:'needs_input' as const,actionId:pending.actionId,pendingCalendarUpdateLocation:pending}};
 const result=findActionContinuation([{role:'user',content:request},reply],"Yes, that's the one");
 assert.equal(result?.kind,'calendar_update_location_confirmation');
 assert.equal(result?.actionId,pending.actionId);
 assert.deepEqual(result?.pendingCalendarUpdateLocation,pending);
});

test('a bare explicit location lookup stays with the existing partial Calendar action',()=>{
 const request='Add a Calendar event titled Test dinner tomorrow at 7pm.';
 const pending={calendarId:'primary',title:'Test dinner',start:'2031-05-02T18:00:00.000Z',
  description:'',location:'',timeZone:'Europe/London'};
 const turns=[{role:'user',content:request},
  {role:'assistant',content:{summary:'How long should the event last?'},completion:{status:'needs_input'},
   actionIntent:{request,status:'needs_input' as const,pendingCalendarAction:pending}}];
 const results=findActionContinuation(turns,'Find the Maple Grill location on Google first');
 assert.equal(results?.kind,'research');
 assert.equal(results?.request,request);
 assert.deepEqual(results?.pendingCalendarAction,pending);
});

test('a bare city narrows an active venue clarification while the same text stays inert by itself',()=>{
  const city='London';
  const venue='Synthetic Riverside Hall';
  assert.equal(publicVenueSpan(city),null);
  assert.equal(publicVenueSpan(city,venue,true),city);
  assert.equal(publicVenueQuery(city,city,'Synthetic private title',venue,'Synthetic private note',true),venue+' '+city);
});
