import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { actionsStore, type ActionConnection } from '../lib/oron/actions-store.ts';
import type { ActionPayload, ActionProviderReceipt, ActionRecord, ActionReconcileOptions } from '../lib/oron/action-types.ts';
import type { AgentFunctionAction, AgentSession, CreateAndRunOptions, CreateSessionRequest, OpenAIAgentsApi } from '../lib/oron/openai-agents-api.ts';
import type { DecisionResult, OpenAIDecisionsApi } from '../lib/oron/openai-decisions-api.ts';
import { runOwnerEmailInvitationBooking, type CalendarEventSnapshot, type EmailInvitationBookingDependencies, type InvitationEmailEvidence, type InvitationEventEvidence } from '../lib/oron/sheffield-event-workflow.ts';

const ownerId = 'owner-1';
const conversationId = 'telegram-chat-1';
const mainEvent: InvitationEventEvidence = {
  uid: 'hack-for-impact-2026@example.test', title: 'Hack for Impact: Sheffield', start: '2026-11-13T09:00:00+00:00', end: '2026-11-13T20:00:00+00:00',
  timeZone: 'Europe/London', location: 'Pendo, Little Kelham St, Sheffield S3 8DH', optional: false, evidenceKind: 'ics',
  evidenceText: 'BEGIN:VEVENT\nUID:hack-for-impact-2026@example.test\nSUMMARY:Hack for Impact: Sheffield\nDTSTART;TZID=Europe/London:20261113T090000\nDTEND;TZID=Europe/London:20261113T200000\nLOCATION:Pendo, Little Kelham St, Sheffield S3 8DH\nEND:VEVENT',
};
const reception: InvitationEventEvidence = {
  uid: 'reception-2026@example.test', title: 'Optional drinks reception', start: '2026-11-12T18:00:00+00:00', end: '2026-11-12T19:00:00+00:00',
  timeZone: 'Europe/London', location: 'Pendo, Sheffield', optional: true, evidenceKind: 'ics',
  evidenceText: 'BEGIN:VEVENT\nUID:reception-2026@example.test\nSUMMARY:Optional drinks reception\nX-ORON-OPTIONAL:TRUE\nDTSTART;TZID=Europe/London:20261112T180000\nDTEND;TZID=Europe/London:20261112T190000\nEND:VEVENT',
};
function email(events: InvitationEventEvidence[] = [mainEvent, reception]): InvitationEmailEvidence {
  return { ownerId, messageId: 'gmail-message-1', sender: 'events@example.test', subject: 'Hack for Impact: Sheffield acceptance', bodyText: 'Congratulations, your application has been accepted. The main event is in Sheffield; optional drinks reception attendance needs a separate RSVP.', events };
}
function decision(overrides: { authorized?: number; accepted?: number; scope?: string; confidence?: number } = {}): DecisionResult {
  return { model: 'gpt-6-luna', answers: [
    { type: 'predicate', name: 'owner_explicitly_authorized_calendar_write', probability: overrides.authorized ?? 0.99 },
    { type: 'predicate', name: 'email_confirms_current_event', probability: overrides.accepted ?? 0.99 },
    { type: 'choice', name: 'requested_scope', choice: overrides.scope ?? 'primary_event', confidence: overrides.confidence ?? 0.99 },
  ] };
}
const request = { ownerId, conversationId, ownerRequest: 'I think you can check the acceptance email, then please add the main event to my calendar.', executionId: 'run-1' };
function snapshot(event: InvitationEventEvidence = mainEvent): CalendarEventSnapshot {
  return { externalId: 'calendar-event-1', title: event.title, start: new Date(Date.parse(event.start)).toISOString(), end: new Date(Date.parse(event.end)).toISOString(), timeZone: event.timeZone, location: event.location, sourceUid: event.uid, url: 'https://calendar.google.com/calendar/event?eid=event' };
}
function actionFixture(t: { after: (fn: () => void) => void }, execute: (owner: string, payload: ActionPayload, id: string, connection: ActionConnection) => Promise<ActionProviderReceipt>, now = 1_000) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  const prepare = (sql: string, values: Array<string | number | null> = []) => ({ bind: (...bound: Array<string | number | null>) => prepare(sql, bound), first: async <T>() => (sqlite.prepare(sql).get(...values) ?? null) as T | null, all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }), run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  const database = { prepare, batch: async (statements: Array<ReturnType<typeof prepare>>) => { sqlite.exec('BEGIN'); try { const values = []; for (const statement of statements) values.push(await statement.run()); sqlite.exec('COMMIT'); return values; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } } as unknown as D1Database;
  sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(conversationId, ownerId, 'conversation', '{}', now, now);
  sqlite.prepare('INSERT INTO keys VALUES (?,?,?)').run(`settings:${ownerId}`, JSON.stringify({ actionConnectionRevision: '1' }), now);
  const connection: ActionConnection = { fingerprint: 'google-v1', guards: [{ path: '$.actionConnectionRevision', value: '1' }], target: { id: 'primary', title: 'Google Calendar', url: 'https://calendar.google.com/calendar/u/0/r', type: 'account' } };
  const store = actionsStore(database, {
    connection: async () => connection,
    execute,
    reconcile: async () => ({ provider: 'calendar', externalId: 'calendar-event-1', url: 'https://calendar.google.com/calendar/event?eid=event', verified: true, detail: 'Calendar event was verified.' }),
    recheckAvailability: async () => ({ status: 'free' }),
    recheckDuplicate: async () => ({ status: 'clear' }),
    now: () => now,
  });
  return { sqlite, store };
}
function dependencies(options: { messages?: InvitationEmailEvidence[]; decisions?: DecisionResult; matches?: CalendarEventSnapshot[]; availability?: 'free' | 'busy' | 'unknown'; agentTool?: boolean; toolArgs?: unknown; actions?: EmailInvitationBookingDependencies['actions']; getEvent?: CalendarEventSnapshot | null; calendarId?: string; calendarIds?: string[]; failExecutionAt?: number } = {}) {
  const calls = { gmail: 0, decision: 0, agent: 0, find: 0, availability: 0, create: 0, inspect: 0, execute: 0, readback: 0, toolResult: null as unknown };
  let lastPayload: ActionPayload | null = null;
  const order: string[] = [];
  const actions = options.actions ?? {
    create: async (_owner: string, payload: ActionPayload) => { calls.create++; order.push('create'); lastPayload = payload; return { id: `action-${calls.create}`, revision: 1, payload, status: 'draft' } as ActionRecord; },
    inspect: async (_owner: string, id: string, revision: unknown) => { calls.inspect++; order.push('inspect'); return { id, revision: Number(revision) + 1, payload: lastPayload!, status: 'draft' } as ActionRecord; },
    confirmAndExecute: async (_owner: string, id: string, revision: unknown) => { calls.execute++; order.push('execute'); const failed = calls.execute === options.failExecutionAt; return { id, revision: Number(revision) + 1, payload: lastPayload!, status: failed ? 'failed' : 'succeeded', ...(failed ? {} : { receipt: { provider: 'calendar', externalId: `calendar-event-${calls.execute}`, url: 'https://calendar.google.com/calendar/event?eid=event', verified: true, detail: 'verified' } }) } as ActionRecord; },
    get: async () => { throw new Error('not used'); },
  } as EmailInvitationBookingDependencies['actions'];
  const deps: EmailInvitationBookingDependencies = {
    actions,
    gmail: { searchInvitationMessages: async input => { calls.gmail++; assert.equal(input.ownerId, ownerId); assert.equal(input.maxResults, 8); return options.messages ?? [email()]; } },
    decisions: { createDecision: async input => { calls.decision++; assert.equal(input.questions.length, 3); return options.decisions ?? decision(); } } as OpenAIDecisionsApi,
    agents: { createAndRunSession: async (body: CreateSessionRequest, runOptions: CreateAndRunOptions) => {
      calls.agent++; assert.equal(body.stream, true); assert.deepEqual(body.environment, { type: 'none' }); assert.equal(body.agent?.model, 'gpt-6.1-terra');
      const tools = (body.agent?.tools ?? []) as Array<Record<string, unknown>>;
      assert.deepEqual(tools[0], { type: 'function', name: 'book_invitation_events', description: tools[0].description, parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } });
      if (options.agentTool !== false) {
        calls.toolResult = await runOptions.handleFunctionCall!({ type: 'function_call', turn_id: 'turn-1', call_id: 'call-1', name: 'book_invitation_events', arguments: options.toolArgs ?? {} }, { id: 'session-1' } as AgentSession, new AbortController().signal);
      }
      return { session: { id: 'session-1' }, completion: { type: 'agent.session.turn.completed' } };
    } } as OpenAIAgentsApi,
    calendar: {
      getCalendarScope: async input => { assert.equal(input.ownerId, ownerId); return { primaryCalendarId: options.calendarId ?? 'primary', calendarIds: options.calendarIds ?? [options.calendarId ?? 'primary'] }; },
      findCalendarMatches: async input => { calls.find++; order.push('find'); assert.equal(input.ownerId, ownerId); assert.equal(input.calendarId, options.calendarId ?? 'primary'); assert.deepEqual(input.calendarIds, options.calendarIds ?? [options.calendarId ?? 'primary']); return options.matches ?? []; },
      checkAvailability: async input => { calls.availability++; order.push('availability'); assert.equal(input.ownerId, ownerId); assert.deepEqual(input.calendarIds, options.calendarIds ?? [options.calendarId ?? 'primary']); return { status: options.availability ?? 'free' }; },
      getEvent: async input => { calls.readback++; order.push('readback'); assert.equal(input.ownerId, ownerId); if (options.getEvent !== undefined) return options.getEvent; const payload = lastPayload; return payload?.kind === 'calendar' ? { externalId: `calendar-event-${calls.execute}`, title: payload.title, start: payload.start, end: payload.end, timeZone: payload.timeZone, location: payload.location } : snapshot(); },
    },
  };
  return { deps, calls, order, getPayload: () => lastPayload };
}

test('book primary accepted event with Decisions + Agents, skips duplicate ICS attachments and excludes optional reception', async () => {
  const duplicateIcs = { ...mainEvent, evidenceText: mainEvent.evidenceText + '\nATTACHMENT COPY' };
  const h = dependencies({ messages: [email([mainEvent, duplicateIcs, reception])] });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'created_verified');
  if (result.status !== 'created_verified') return;
  assert.equal(result.event.title, 'Hack for Impact: Sheffield');
  assert.equal(result.event.location, 'Pendo, Little Kelham St, Sheffield S3 8DH');
  assert.deepEqual(h.calls, { gmail: 1, decision: 1, agent: 1, find: 1, availability: 1, create: 1, inspect: 1, execute: 1, readback: 1, toolResult: { success: true, output: JSON.stringify(result) } });
  const sentPayload = h.getPayload();
  assert.equal(sentPayload?.kind, 'calendar');
  if (sentPayload?.kind === 'calendar') {
    assert.equal(sentPayload.title, mainEvent.title);
    assert.equal(sentPayload.start, '2026-11-13T09:00:00.000Z');
    assert.equal(sentPayload.end, '2026-11-13T20:00:00.000Z');
    assert.equal(sentPayload.location, mainEvent.location);
    assert.doesNotMatch(sentPayload.title, /reception/i);
  }
});

test('verified booking uses the real ownerActions flow and persists its shared reservation', async t => {
  let providerWrites = 0;
  const { store, sqlite } = actionFixture(t, async (_owner, payload) => {
    providerWrites++;
    assert.equal(payload.kind, 'calendar');
    if (payload.kind === 'calendar') {
      assert.equal(payload.title, mainEvent.title);
      assert.equal(payload.start, '2026-11-13T09:00:00.000Z');
      assert.equal(payload.end, '2026-11-13T20:00:00.000Z');
      assert.equal(payload.location, mainEvent.location);
    }
    return { provider: 'calendar', externalId: 'calendar-event-1', url: 'https://calendar.google.com/calendar/event?eid=event', verified: true, detail: 'Calendar event was verified.' };
  });
  const h = dependencies({ actions: store as EmailInvitationBookingDependencies['actions'] });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'created_verified');
  assert.equal(providerWrites, 1);
  const action = (await store.list(ownerId))[0];
  assert.equal(action.status, 'succeeded');
  assert.equal(action.receipt?.verified, true);
  assert.equal(action.eventIdentity?.key, JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='calendar-reservation'").get()?.data)).identityKey);
  assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='calendar-reservation'").get()?.count), 1);
});

test('no explicit owner write instruction means no Gmail lookup, Decisions, Agents or Calendar action', async () => {
  const h = dependencies();
  const result = await runOwnerEmailInvitationBooking({ ...request, ownerRequest: 'Does my acceptance email say when the event is?' }, h.deps);
  assert.equal(result.status, 'denied');
  assert.deepEqual(h.calls, { gmail: 0, decision: 0, agent: 0, find: 0, availability: 0, create: 0, inspect: 0, execute: 0, readback: 0, toolResult: null });
});

test('source owner mismatch fails closed while exact related emails deduplicate and low-confidence Decisions fail closed', async () => {
  const wrongOwner = dependencies({ messages: [{ ...email(), ownerId: 'other-owner' }] });
  assert.equal((await runOwnerEmailInvitationBooking(request, wrongOwner.deps)).status, 'failed');
  const multiple = dependencies({ messages: [email(), { ...email(), messageId: 'gmail-message-2' }] });
  const related = await runOwnerEmailInvitationBooking(request, multiple.deps);
  assert.equal(related.status, 'created_verified');
  if (related.status === 'created_verified') assert.equal(related.sources?.length, 2);
  const uncertain = dependencies({ decisions: decision({ authorized: 0.7 }) });
  assert.equal((await runOwnerEmailInvitationBooking(request, uncertain.deps)).status, 'denied');
  assert.equal(uncertain.calls.agent, 0);
});

test('ambiguous scope, optional classification, and conflicting duplicate ICS fail closed', async () => {
  const scope = dependencies({ decisions: decision({ scope: 'multiple_events' }) });
  assert.equal((await runOwnerEmailInvitationBooking(request, scope.deps)).status, 'needs_clarification');
  const unknownOptional = dependencies({ messages: [email([{ ...mainEvent, optional: null }])] });
  assert.equal((await runOwnerEmailInvitationBooking(request, unknownOptional.deps)).status, 'needs_clarification');
  const conflict = dependencies({ messages: [email([mainEvent, { ...mainEvent, location: 'A different venue' }])] });
  assert.equal((await runOwnerEmailInvitationBooking(request, conflict.deps)).status, 'needs_clarification');
  assert.equal(conflict.calls.agent, 0);
});

test('related confirmation and newer explicit same-UID update resolve to the updated event with both source references', async () => {
  const updatedEvent: InvitationEventEvidence = { ...mainEvent, start: '2026-11-13T10:00:00+00:00', end: '2026-11-13T21:00:00+00:00', evidenceText: 'Updated DTSTART and DTEND.' };
  const original = { ...email([mainEvent]), threadId: 'hack-thread', receivedAt: '2026-10-20T09:00:00.000Z' };
  const update = { ...email([updatedEvent]), messageId: 'gmail-message-update', threadId: 'hack-thread', subject: 'Hack for Impact schedule updated', bodyText: 'The schedule has been updated. The new event time is shown in the attached calendar.', receivedAt: '2026-10-22T09:00:00.000Z' };
  const h = dependencies({ messages: [original, update], getEvent: snapshot(updatedEvent) });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'created_verified');
  if (result.status !== 'created_verified') return;
  assert.equal(result.event.start, '2026-11-13T10:00:00.000Z');
  assert.deepEqual(result.sources?.map(source => source.messageId), ['gmail-message-1', 'gmail-message-update']);
  assert.equal(h.calls.create, 1);
});

test('a later timestamp without explicit update semantics does not supersede a same-UID event', async () => {
  const changed: InvitationEventEvidence = { ...mainEvent, start: '2026-11-13T10:00:00+00:00', end: '2026-11-13T21:00:00+00:00' };
  const first = { ...email([mainEvent]), threadId: 'hack-thread', receivedAt: '2026-10-20T09:00:00.000Z' };
  const later = { ...email([changed]), messageId: 'gmail-message-later', threadId: 'hack-thread', subject: 'Hack for Impact', bodyText: 'Details attached.', receivedAt: '2026-10-22T09:00:00.000Z' };
  const h = dependencies({ messages: [first, later] });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /conflicting event revisions/i);
  assert.equal(h.calls.find, 0);
  assert.equal(h.calls.create, 0);
});

test('explicit same-UID update wording cannot merge revisions across distinct or missing Gmail threads', async () => {
  const updated: InvitationEventEvidence = { ...mainEvent, start: '2026-11-13T10:00:00+00:00', end: '2026-11-13T21:00:00+00:00' };
  const original = { ...email([mainEvent]), receivedAt: '2026-10-20T09:00:00.000Z' };
  const updateBase = { ...email([updated]), messageId: 'gmail-message-update', subject: 'Hack for Impact schedule updated', bodyText: 'The schedule was updated to the new time.', receivedAt: '2026-10-22T09:00:00.000Z' };
  for (const update of [{ ...updateBase, threadId: 'other-thread' }, { ...updateBase, threadId: null }]) {
    const h = dependencies({ messages: [original, update] });
    const result = await runOwnerEmailInvitationBooking(request, h.deps);
    assert.equal(result.status, 'needs_clarification');
    if (result.status === 'needs_clarification') assert.match(result.message, /conflicting event revisions/i);
    assert.equal(h.calls.find, 0);
    assert.equal(h.calls.create, 0);
  }
});

test('a newer or undated pending application in the confirmation thread blocks before Decisions', async () => {
  const confirmed = { ...email([mainEvent]), threadId: 'hack-thread', receivedAt: '2026-11-04T08:44:04.000Z' };
  const pending: InvitationEmailEvidence = { ...email([]), messageId: 'application-pending', subject: 'Applied to Attend Hack for Impact: Sheffield', bodyText: 'The team will contact you to confirm your attendance.', threadId: 'hack-thread', status: 'pending', receivedAt: '2026-11-05T08:44:04.000Z' };
  for (const message of [pending, { ...pending, receivedAt: null }]) {
    const h = dependencies({ messages: [confirmed, message] });
    const result = await runOwnerEmailInvitationBooking(request, h.deps);
    assert.equal(result.status, 'needs_clarification');
    if (result.status === 'needs_clarification') assert.match(result.message, /same thread is still pending/i);
    assert.equal(h.calls.decision, 0);
    assert.equal(h.calls.create, 0);
  }
});

test('an older pending application in the same thread is superseded by the later confirmed message', async () => {
  const confirmed = { ...email([mainEvent]), threadId: 'hack-thread', receivedAt: '2026-11-04T08:44:04.000Z' };
  const pending: InvitationEmailEvidence = { ...email([]), messageId: 'application-pending', subject: 'Applied to Attend Hack for Impact: Sheffield', bodyText: 'The team will contact you to confirm your attendance.', threadId: 'hack-thread', status: 'pending', receivedAt: '2026-10-21T14:05:04.000Z' };
  const h = dependencies({ messages: [confirmed, pending] });
  assert.equal((await runOwnerEmailInvitationBooking(request, h.deps)).status, 'created_verified');
  assert.equal(h.calls.decision, 1);
  assert.equal(h.calls.create, 1);
});

test('a later same-thread confirmation supersedes pending only when event identity and chronology are clear', async () => {
  const before = { ...email([mainEvent]), messageId: 'confirmation-before', threadId: 'hack-thread', receivedAt: '2026-10-20T09:00:00.000Z' };
  const pending: InvitationEmailEvidence = { ...email([]), messageId: 'application-pending', subject: 'Applied to Attend Hack for Impact: Sheffield', bodyText: 'The team will contact you to confirm your attendance.', threadId: 'hack-thread', status: 'pending', receivedAt: '2026-10-21T09:00:00.000Z' };
  const after = { ...email([mainEvent, reception]), messageId: 'confirmation-after', threadId: 'hack-thread', receivedAt: '2026-10-22T09:00:00.000Z' };
  const current = dependencies({ messages: [before, pending, after] });
  assert.equal((await runOwnerEmailInvitationBooking(request, current.deps)).status, 'created_verified');
  assert.equal(current.calls.decision, 1);
  assert.equal(current.calls.create, 1);

  const omittedRequestedEvent = { ...email([reception]), messageId: 'confirmation-omitted-main', threadId: 'hack-thread', receivedAt: '2026-10-22T09:00:00.000Z' };
  const omitted = dependencies({ messages: [before, pending, omittedRequestedEvent] });
  const omittedResult = await runOwnerEmailInvitationBooking(request, omitted.deps);
  assert.equal(omittedResult.status, 'needs_clarification');
  if (omittedResult.status === 'needs_clarification') assert.match(omittedResult.message, /same thread is still pending/i);
  assert.equal(omitted.calls.decision, 0);
  assert.equal(omitted.calls.create, 0);

  const differentIdentity = { ...email([{ ...mainEvent, uid: 'different-hack@example.test' }]), messageId: 'confirmation-other-event', threadId: 'hack-thread', receivedAt: '2026-10-22T09:00:00.000Z' };
  const missingOrder = { ...after, receivedAt: null };
  for (const latest of [differentIdentity, missingOrder]) {
    const ambiguous = dependencies({ messages: [before, pending, latest] });
    const result = await runOwnerEmailInvitationBooking(request, ambiguous.deps);
    assert.equal(result.status, 'needs_clarification');
    if (result.status === 'needs_clarification') assert.match(result.message, /same thread is still pending/i);
    assert.equal(ambiguous.calls.decision, 0);
    assert.equal(ambiguous.calls.create, 0);
  }
});

test('a related cancellation prevents booking even when an earlier acceptance exists', async () => {
  const accepted = { ...email([mainEvent]), receivedAt: '2026-10-20T09:00:00.000Z' };
  const cancelled = { ...email([{ ...mainEvent, status: 'cancelled', evidenceText: 'METHOD:CANCEL' }]), messageId: 'gmail-message-cancel', subject: 'Cancelled: Hack for Impact Sheffield', status: 'cancelled' as const, receivedAt: '2026-10-22T09:00:00.000Z' };
  const h = dependencies({ messages: [accepted, cancelled] });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /cancellation/i);
  assert.equal(h.calls.find, 0);
  assert.equal(h.calls.create, 0);
});

test('explicit multiple-event request preflights every event before committing any action', async () => {
  const second: InvitationEventEvidence = { ...mainEvent, uid: 'second-session@example.test', title: 'Hack for Impact: Sheffield second session', start: '2026-11-14T09:00:00+00:00', end: '2026-11-14T12:00:00+00:00', evidenceText: 'Second confirmed session.' };
  const h = dependencies({ messages: [email([mainEvent, second])], decisions: decision({ scope: 'multiple_events' }) });
  const result = await runOwnerEmailInvitationBooking({ ...request, ownerRequest: 'Please add both confirmed Hack for Impact sessions to my calendar.' }, h.deps);
  assert.equal(result.status, 'multiple_completed');
  if (result.status !== 'multiple_completed') return;
  assert.deepEqual(result.events.map(item => item.status), ['created_verified', 'created_verified']);
  const firstWrite = h.order.indexOf('create');
  assert.ok(firstWrite > h.order.lastIndexOf('availability'), 'both availability checks finish before the first action is created');
  assert.equal(h.calls.create, 2);
  assert.equal(h.calls.execute, 2);
});

test('one conflict in a multi-event request blocks all writes during preflight', async () => {
  const second: InvitationEventEvidence = { ...mainEvent, uid: 'second-session@example.test', title: 'Hack for Impact: Sheffield second session', start: '2026-11-14T09:00:00+00:00', end: '2026-11-14T12:00:00+00:00', evidenceText: 'Second confirmed session.' };
  const h = dependencies({ messages: [email([mainEvent, second])], decisions: decision({ scope: 'multiple_events' }), availability: 'busy' });
  const result = await runOwnerEmailInvitationBooking({ ...request, ownerRequest: 'Please add both confirmed Hack for Impact sessions to my calendar.' }, h.deps);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /nothing was added/i);
  assert.equal(h.calls.availability, 2, 'every event is checked before a decision is returned');
  assert.equal(h.calls.create, 0);
});

test('plural requests do not combine emails from separate or unlinked Gmail threads', async () => {
  const first = { ...email([mainEvent]), threadId: 'thread-a' };
  const secondEvent: InvitationEventEvidence = { ...reception, optional: false };
  const second = { ...email([secondEvent]), messageId: 'gmail-message-2', threadId: 'thread-b' };
  const h = dependencies({ messages: [first, second], decisions: decision({ scope: 'multiple_events' }) });
  const result = await runOwnerEmailInvitationBooking({ ...request, ownerRequest: 'Please add both confirmed event sessions to my calendar.' }, h.deps);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /separate or unlinked conversations/i);
  assert.equal(h.calls.decision, 0);
  assert.equal(h.calls.create, 0);
});

test('all-day ICS evidence is preserved and fails closed before calendar checks', async () => {
  const allDay = { ...mainEvent, allDay: true };
  const h = dependencies({ messages: [email([allDay])] });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /all-day.*date-only/i);
  assert.equal(h.calls.find, 0);
  assert.equal(h.calls.create, 0);
});

test('overlapping events inside a plural batch block all writes before commit', async () => {
  const overlapping: InvitationEventEvidence = { ...mainEvent, uid: 'overlap@example.test', title: 'Overlapping workshop', start: '2026-11-13T12:00:00+00:00', end: '2026-11-13T14:00:00+00:00' };
  const h = dependencies({ messages: [email([mainEvent, overlapping])], decisions: decision({ scope: 'multiple_events' }) });
  const result = await runOwnerEmailInvitationBooking({ ...request, ownerRequest: 'Please add both confirmed sessions to my calendar.' }, h.deps);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /overlap/i);
  assert.equal(h.calls.find, 0);
  assert.equal(h.calls.availability, 0);
  assert.equal(h.calls.create, 0);
});

test('multi-event write returns an honest partial receipt when a later provider write fails', async () => {
  const second: InvitationEventEvidence = { ...mainEvent, uid: 'second-session@example.test', title: 'Hack for Impact: Sheffield second session', start: '2026-11-14T09:00:00+00:00', end: '2026-11-14T12:00:00+00:00', evidenceText: 'Second confirmed session.' };
  const h = dependencies({ messages: [email([mainEvent, second])], decisions: decision({ scope: 'multiple_events' }), failExecutionAt: 2 });
  const result = await runOwnerEmailInvitationBooking({ ...request, ownerRequest: 'Please add both confirmed Hack for Impact sessions to my calendar.' }, h.deps);
  assert.equal(result.status, 'partial');
  if (result.status !== 'partial') return;
  assert.deepEqual(result.events.map(item => item.status), ['created_verified', 'failed']);
  assert.match(result.message, /completed part of the request/i);
  assert.match(result.message, /calendar provider rejected/i);
});

test('quoted plural language cannot expand a one-event owner request into multiple writes', async () => {
  const second: InvitationEventEvidence = { ...mainEvent, uid: 'second-session@example.test', title: 'Hack for Impact: Sheffield second session', start: '2026-11-14T09:00:00+00:00', end: '2026-11-14T12:00:00+00:00' };
  const h = dependencies({ messages: [email([mainEvent, second])], decisions: decision({ scope: 'multiple_events' }) });
  const result = await runOwnerEmailInvitationBooking({ ...request, ownerRequest: 'Please add the Sheffield event to my calendar; the email says “add both sessions.”' }, h.deps);
  assert.equal(result.status, 'needs_clarification');
  assert.equal(h.calls.find, 0);
  assert.equal(h.calls.create, 0);
});

test('exact calendar duplicate is returned without availability check or new action', async () => {
  const h = dependencies({ matches: [snapshot()] });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'already_exists');
  assert.equal(h.calls.availability, 0);
  assert.equal(h.calls.create, 0);
  assert.equal(h.calls.execute, 0);
});

test('a canonical duplicate with changed location or time zone never creates another event', async () => {
  const changed = { ...snapshot(), location: 'Different venue' };
  const h = dependencies({ matches: [changed] });
  assert.equal((await runOwnerEmailInvitationBooking(request, h.deps)).status, 'needs_clarification');
  assert.equal(h.calls.create, 0);
});

test('busy or unknown calendar availability prevents action creation', async () => {
  const busy = dependencies({ availability: 'busy' });
  assert.equal((await runOwnerEmailInvitationBooking(request, busy.deps)).status, 'needs_clarification');
  assert.equal(busy.calls.create, 0);
  const unknown = dependencies({ availability: 'unknown' });
  assert.equal((await runOwnerEmailInvitationBooking(request, unknown.deps)).status, 'failed');
  assert.equal(unknown.calls.create, 0);
});

test('more than six selected calendars asks the owner to narrow scope before any action', async () => {
  const h = dependencies();
  h.deps.calendar.getCalendarScope = async () => { throw new Error('Too many connected calendars to verify completely.'); };
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /more than six eligible calendars/i);
  assert.equal(h.calls.find, 0);
  assert.equal(h.calls.availability, 0);
  assert.equal(h.calls.create, 0);
});

test('unverified provider readback never claims success or auto-retries', async () => {
  const h = dependencies({ getEvent: null });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'unknown');
  assert.equal(h.calls.execute, 1);
  assert.equal(h.calls.readback, 1);
});

test('Agents tool arguments are empty-only and repeated tool calls cannot execute twice', async () => {
  const invalid = dependencies({ toolArgs: { ownerId, title: 'Different event' } });
  assert.equal((await runOwnerEmailInvitationBooking(request, invalid.deps)).status, 'needs_clarification');
  assert.equal(invalid.calls.find, 0);
  const h = dependencies();
  const original = h.deps.agents.createAndRunSession;
  h.deps.agents = { createAndRunSession: async (body, options) => {
    const action = { type: 'function_call', turn_id: 'turn-1', call_id: 'call-1', name: 'book_invitation_events', arguments: {} } as AgentFunctionAction;
    assert.ok(options?.handleFunctionCall);
    await options.handleFunctionCall(action, { id: 'session-1' } as AgentSession, new AbortController().signal);
    const second = await options.handleFunctionCall(action, { id: 'session-1' } as AgentSession, new AbortController().signal);
    assert.deepEqual(second, { success: false, error: 'This event booking tool can only be used once per owner request.' });
    return original(body, options);
  } };
  await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(h.calls.execute, 1);
});

test('existing ordinary Calendar action and email workflow share Oron canonical identity guard', async t => {
  let providerWrites = 0;
  const { store, sqlite } = actionFixture(t, async () => {
    providerWrites++;
    return { provider: 'calendar', externalId: 'calendar-event-1', url: 'https://calendar.google.com/calendar/event?eid=event', verified: true, detail: 'verified' };
  });
  const ordinaryPayload: ActionPayload = { kind: 'calendar', calendarId: 'primary', title: mainEvent.title, start: '2026-11-13T09:00:00.000Z', end: '2026-11-13T20:00:00.000Z', timeZone: mainEvent.timeZone, description: '', location: mainEvent.location };
  const ordinary = await store.create(ownerId, ordinaryPayload, { conversationId, idempotencyKey: 'ordinary-calendar-action' });
  assert.equal(ordinary.status, 'draft');
  const h = dependencies({ actions: store as EmailInvitationBookingDependencies['actions'] });
  const result = await runOwnerEmailInvitationBooking(request, h.deps);
  assert.equal(result.status, 'needs_clarification');
  assert.equal(h.calls.create, 0, 'the shared action store rejects a second active canonical identity');
  assert.equal(h.calls.execute, 0);
  assert.equal(providerWrites, 0);
  assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner=? AND kind='action'").get(ownerId)?.count), 1);
});
