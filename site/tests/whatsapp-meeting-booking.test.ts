import assert from 'node:assert/strict';
import test from 'node:test';
import type { MeetingBookingDependencies, RetainedWhatsAppMessage } from '../lib/oron/whatsapp-meeting-booking.ts';
import { runWhatsAppMeetingBooking } from '../lib/oron/whatsapp-meeting-booking.ts';

const source: RetainedWhatsAppMessage = {
  id: 'retained-1', advisoryId: 'wa-advisory-1', evidenceSourceId: 'wa-source-1', evidenceSourceRevision: 4, senderName: 'Matt', receivedAt: Date.parse('2026-10-01T10:00:00Z'),
  provenance: { provider: 'whatsapp', accountId: 'wa-account', accountGeneration: 'generation-1', chatId: 'chat-1', messageId: 'message-1', eventHash: 'event-hash' },
  text: 'Matt: Project review meeting, 18 November 2026, 2:00 pm to 3:00 pm. Join here: https://zoom.us/j/123456789',
  links: ['https://zoom.us/j/123456789'], redacted: false,
};
const extracted = {
  title: 'Project review meeting', start: '2026-11-18T14:00:00+00:00', end: '2026-11-18T15:00:00+00:00', timeZone: 'Europe/London', meetingUrl: 'https://zoom.us/j/123456789',
  titleEvidence: 'Project review meeting', dateEvidence: '18 November 2026', startEvidence: '2:00 pm', endEvidence: '3:00 pm',
};
function dependencies(overrides: Partial<MeetingBookingDependencies> = {}) {
  const calls: { decisions: number; agents: number; duplicates: number; availability: number; creates: number; inspections: number; executions: number; cancellations: number; actionContext?: Record<string, unknown> } = { decisions: 0, agents: 0, duplicates: 0, availability: 0, creates: 0, inspections: 0, executions: 0, cancellations: 0 };
  const deps = {
    findMessages: async () => [source],
    decisions: { createDecision: async () => { calls.decisions++; return { model: 'test', answers: [
      { type: 'predicate', name: 'owner_requested_calendar_draft', probability: 0.99 },
      { type: 'predicate', name: 'source_has_a_specific_meeting', probability: 0.99 },
    ] }; } },
    agents: { createAndRunSession: async (body: { agent?: { model?: string; tools?: unknown }; environment?: unknown }) => { calls.agents++; assert.equal(body.agent?.model, 'gpt-6.1-terra'); assert.equal(body.agent?.tools, undefined); assert.deepEqual(body.environment, { type: 'none' }); return { session: { id: 'session-1' }, completion: { type: 'agent.session.turn.completed', text: JSON.stringify(extracted) } }; }, listItems: async () => ({ data: [] }) },
    getTimeZone: async () => 'Europe/London',
    getCalendars: async () => ['primary'],
    findCalendarDuplicate: async () => { calls.duplicates++; return { status: 'none' as const, connectionGuard: { field: 'googleRefreshToken' as const, value: 'opaque-current-guard' } }; },
    checkAvailability: async () => { calls.availability++; return { complete: true, busy: false, connectionGuard: { field: 'googleRefreshToken' as const, value: 'opaque-current-guard' } }; },
    validateSource: async () => true,
    identity: async () => ({ key: 'identity', source: 'title-interval', calendars: ['primary'] }),
    actions: {
      create: async (_owner: string, payload: unknown, context: unknown) => { calls.creates++; calls.actionContext = context as Record<string, unknown>; return { id: 'action-1', revision: 1, status: 'draft', payload, context }; },
      inspect: async (_owner: string, action: { id: string; revision: number; status: string }) => { calls.inspections++; return action; },
      confirmAndExecute: async (_owner: string, id: string, _revision: number) => { calls.executions++; return { id, status: 'succeeded', receipt: { verified: true } }; },
      cancel: async () => { calls.cancellations++; return {}; },
    },
    ...overrides,
  } as unknown as MeetingBookingDependencies;
  return { deps, calls };
}
const request = { ownerId: 'owner-1', conversationId: 'conversation-1', ownerRequest: 'Find the meeting link Matt sent on WhatsApp and schedule the meeting', executionId: 'telegram:123:456:whatsapp-meeting' };

test('ambiguous retained messages ask which meeting without model calls or writes', async () => {
  const { deps, calls } = dependencies({ findMessages: async () => [source, { ...source, id: 'retained-2', senderName: 'Matt' }] });
  const result = await runWhatsAppMeetingBooking(request, deps);
  assert.equal(result.status, 'needs_clarification');
  assert.equal(calls.decisions, 0); assert.equal(calls.agents, 0); assert.equal(calls.creates, 0);
});

test('untrusted arbitrary meeting hosts and missing exact event evidence never create actions', async () => {
  const unsafe = { ...source, links: ['https://zoom.us.evil.example/j/123'] };
  const first = dependencies({ findMessages: async () => [unsafe] });
  assert.equal((await runWhatsAppMeetingBooking(request, first.deps)).status, 'needs_clarification');
  assert.equal(first.calls.creates, 0);

  const incomplete = dependencies({ findMessages: async () => [{ ...source, text: 'Matt: Project review meeting, 18 November 2026. Join here: https://zoom.us/j/123456789' }] });
  assert.equal((await runWhatsAppMeetingBooking(request, incomplete.deps)).status, 'needs_clarification');
  assert.equal(incomplete.calls.creates, 0);
});

test('forged model timestamps that do not match deterministic source date and time are rejected', async () => {
  const forged = dependencies({ agents: { createAndRunSession: async () => ({ session: { id: 'session-1' }, completion: { type: 'agent.session.turn.completed', text: JSON.stringify({ ...extracted, start: '2026-11-19T14:00:00+00:00', end: '2026-11-19T15:00:00+00:00', dateEvidence: '18 November 2026' }) } }), listItems: async () => ({ data: [] }) } });
  assert.equal((await runWhatsAppMeetingBooking(request, forged.deps)).status, 'needs_clarification');
  assert.equal(forged.calls.creates, 0);
  const fabricatedTitle = dependencies({ agents: { createAndRunSession: async () => ({ session: { id: 'session-1' }, completion: { type: 'agent.session.turn.completed', text: JSON.stringify({ ...extracted, title: 'Quarterly board review' }) } }), listItems: async () => ({ data: [] }) } });
  assert.equal((await runWhatsAppMeetingBooking(request, fabricatedTitle.deps)).status, 'needs_clarification');
  assert.equal(fabricatedTitle.calls.creates, 0);
});

test('complete source-backed meeting only prepares a canonical draft for review', async () => {
  const { deps, calls } = dependencies();
  const result = await runWhatsAppMeetingBooking(request, deps);
  assert.deepEqual(result, { status: 'draft_ready', actionId:'action-1' });
  assert.equal(calls.decisions, 1); assert.equal(calls.agents, 1); assert.equal(calls.creates, 1); assert.equal(calls.inspections, 0); assert.equal(calls.executions, 0);
  assert.equal(calls.duplicates,1);assert.equal(calls.availability,1);
  assert.deepEqual(calls.actionContext?.sourceRevisions,[{id:'wa-source-1',revision:4}]);
  assert.deepEqual(calls.actionContext?.lookupConnectionGuard,{field:'googleRefreshToken',value:'opaque-current-guard'});

  const duplicate = dependencies({ findCalendarDuplicate: async () => ({ status:'match',event:{title:extracted.title,start:extracted.start,end:extracted.end,timeZone:extracted.timeZone} }) });
  assert.equal((await runWhatsAppMeetingBooking(request,duplicate.deps)).status,'already_exists');
  assert.equal(duplicate.calls.availability,0);assert.equal(duplicate.calls.creates,0);

  const busy = dependencies({ checkAvailability: async () => ({ complete: true, busy: true, connectionGuard:{field:'googleRefreshToken',value:'opaque-current-guard'} }) });
  assert.equal((await runWhatsAppMeetingBooking(request, busy.deps)).status, 'needs_clarification');
  assert.equal(busy.calls.creates, 0);
  const unavailable = dependencies({ checkAvailability: async () => ({ complete: false, busy: false }) });
  assert.equal((await runWhatsAppMeetingBooking(request, unavailable.deps)).status, 'failed');
  assert.equal(unavailable.calls.creates, 0);
  const noGuard = dependencies({ checkAvailability: async () => ({ complete: true, busy: false }) });
  assert.equal((await runWhatsAppMeetingBooking(request,noGuard.deps)).status,'failed');
  assert.equal(noGuard.calls.creates,0);
});

test('more than six selected calendars fails closed before duplicate or availability reads', async () => {
  const { deps, calls } = dependencies({ getCalendars: async () => ['cal-1', 'cal-2', 'cal-3', 'cal-4', 'cal-5', 'cal-6'] });
  const result = await runWhatsAppMeetingBooking(request, deps);
  assert.equal(result.status, 'failed');
  assert.match(result.message, /Too many selected calendars/);
  assert.equal(calls.duplicates, 0);
  assert.equal(calls.availability, 0);
  assert.equal(calls.creates, 0);
});

test('an exact owner reply replaces the conflicting time while keeping the original meeting source', async () => {
  assert.equal(source.provenance.provider,'whatsapp');
  if(source.provenance.provider!=='whatsapp')assert.fail('Expected a retained WhatsApp source');
  const latest='3 pm to 4 pm';
  const expectedSource={id:source.id,eventHash:source.provenance.eventHash,kind:'whatsapp' as const,accountGeneration:source.provenance.accountGeneration};
  const corrected={...extracted,start:'2026-11-18T15:00:00+00:00',end:'2026-11-18T16:00:00+00:00',startEvidence:'3 pm',endEvidence:'4 pm'};
  let checkedStart=0;
  const {deps,calls}=dependencies({
    agents:{createAndRunSession:async()=>({session:{id:'corrected'},completion:{type:'agent.session.turn.completed',text:JSON.stringify(corrected)}}),listItems:async()=>({data:[]})},
    checkAvailability:async(_owner,_calendars,start)=>{checkedStart=start;return {complete:true,busy:false,connectionGuard:{field:'googleRefreshToken' as const,value:'opaque-current-guard'}};},
  });
  const result=await runWhatsAppMeetingBooking({...request,expectedSource,ownerClarification:latest,ownerRequest:`${request.ownerRequest}\nOwner’s exact reply to the requested details: ${latest}`},deps);
  assert.equal(result.status,'draft_ready');
  assert.equal(checkedStart,Date.parse(corrected.start));
  assert.equal(calls.creates,1);
  assert.equal(calls.executions,0);
});

test('Google account switch between duplicate and availability reads prevents action creation', async () => {
  const { deps, calls } = dependencies({
    checkAvailability: async () => { calls.availability++; return { complete: true, busy: false, connectionGuard: { field: 'googleRefreshToken' as const, value: 'different-account-guard' as const } }; },
  });
  const result = await runWhatsAppMeetingBooking(request, deps);
  assert.equal(result.status, 'failed');
  assert.match(result.message, /connection changed/);
  assert.equal(calls.duplicates, 1);
  assert.equal(calls.availability, 1);
  assert.equal(calls.creates, 0);
});

test('low-confidence owner authorization denies the write before Agents or Calendar', async () => {
  const { deps, calls } = dependencies({ decisions: { createDecision: async () => ({ model: 'test', answers: [
    { type: 'predicate', name: 'owner_requested_calendar_draft', probability: 0.2 },
    { type: 'predicate', name: 'source_has_a_specific_meeting', probability: 0.99 },
  ] }) } });
  assert.equal((await runWhatsAppMeetingBooking(request, deps)).status, 'denied');
  assert.equal(calls.agents, 0); assert.equal(calls.creates, 0);
});

test('source invalidation before write blocks execution and after draft creation cancels the draft', async () => {
  const before = dependencies({ validateSource: async () => false });
  assert.equal((await runWhatsAppMeetingBooking(request, before.deps)).status, 'needs_clarification');
  assert.equal(before.calls.creates, 0);

  let checks = 0;
  const after = dependencies({ validateSource: async () => ++checks === 1 });
  assert.equal((await runWhatsAppMeetingBooking(request, after.deps)).status, 'needs_clarification');
  assert.equal(after.calls.creates, 1);
  assert.equal(after.calls.cancellations, 1);
  assert.equal(after.calls.executions, 0);
});
