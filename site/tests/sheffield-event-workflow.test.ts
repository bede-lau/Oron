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
    { type: 'predicate', name: 'email_confirms_accepted_invitation', probability: overrides.accepted ?? 0.99 },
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
function dependencies(options: { messages?: InvitationEmailEvidence[]; decisions?: DecisionResult; matches?: CalendarEventSnapshot[]; availability?: 'free' | 'busy' | 'unknown'; agentTool?: boolean; toolArgs?: unknown; actions?: EmailInvitationBookingDependencies['actions']; getEvent?: CalendarEventSnapshot | null; calendarId?: string; calendarIds?: string[] } = {}) {
  const calls = { gmail: 0, decision: 0, agent: 0, find: 0, availability: 0, create: 0, inspect: 0, execute: 0, readback: 0, toolResult: null as unknown };
  let lastPayload: ActionPayload | null = null;
  const actions = options.actions ?? {
    create: async (_owner: string, payload: ActionPayload) => { calls.create++; lastPayload = payload; return { id: 'action-1', revision: 1, payload, status: 'draft' } as ActionRecord; },
    inspect: async (_owner: string, id: string, revision: unknown) => { calls.inspect++; return { id, revision: Number(revision) + 1, payload: lastPayload!, status: 'draft' } as ActionRecord; },
    confirmAndExecute: async (_owner: string, id: string, revision: unknown) => { calls.execute++; return { id, revision: Number(revision) + 1, payload: lastPayload!, status: 'succeeded', receipt: { provider: 'calendar', externalId: 'calendar-event-1', url: 'https://calendar.google.com/calendar/event?eid=event', verified: true, detail: 'verified' } } as ActionRecord; },
    get: async () => { throw new Error('not used'); },
  } as EmailInvitationBookingDependencies['actions'];
  const deps: EmailInvitationBookingDependencies = {
    actions,
    gmail: { searchInvitationMessages: async input => { calls.gmail++; assert.equal(input.ownerId, ownerId); assert.equal(input.maxResults, 5); return options.messages ?? [email()]; } },
    decisions: { createDecision: async input => { calls.decision++; assert.equal(input.questions.length, 3); return options.decisions ?? decision(); } } as OpenAIDecisionsApi,
    agents: { createAndRunSession: async (body: CreateSessionRequest, runOptions: CreateAndRunOptions) => {
      calls.agent++; assert.equal(body.stream, true); assert.deepEqual(body.environment, { type: 'none' });
      const tools = (body.agent?.tools ?? []) as Array<Record<string, unknown>>;
      assert.deepEqual(tools[0], { type: 'function', name: 'book_primary_invitation_event', description: tools[0].description, parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } });
      if (options.agentTool !== false) {
        calls.toolResult = await runOptions.handleFunctionCall!({ type: 'function_call', turn_id: 'turn-1', call_id: 'call-1', name: 'book_primary_invitation_event', arguments: options.toolArgs ?? {} }, { id: 'session-1' } as AgentSession, new AbortController().signal);
      }
      return { session: { id: 'session-1' }, completion: { type: 'agent.session.turn.completed' } };
    } } as OpenAIAgentsApi,
    calendar: {
      getCalendarScope: async input => { assert.equal(input.ownerId, ownerId); return { primaryCalendarId: options.calendarId ?? 'primary', calendarIds: options.calendarIds ?? [options.calendarId ?? 'primary'] }; },
      findCalendarMatches: async input => { calls.find++; assert.equal(input.ownerId, ownerId); assert.equal(input.calendarId, options.calendarId ?? 'primary'); assert.deepEqual(input.calendarIds, options.calendarIds ?? [options.calendarId ?? 'primary']); return options.matches ?? []; },
      checkAvailability: async input => { calls.availability++; assert.equal(input.ownerId, ownerId); assert.deepEqual(input.calendarIds, options.calendarIds ?? [options.calendarId ?? 'primary']); return { status: options.availability ?? 'free' }; },
      getEvent: async input => { calls.readback++; assert.equal(input.ownerId, ownerId); return options.getEvent === undefined ? snapshot() : options.getEvent; },
    },
  };
  return { deps, calls, getPayload: () => lastPayload };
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

test('source owner mismatch, multiple invitation emails, and low-confidence Decisions fail closed', async () => {
  const wrongOwner = dependencies({ messages: [{ ...email(), ownerId: 'other-owner' }] });
  assert.equal((await runOwnerEmailInvitationBooking(request, wrongOwner.deps)).status, 'failed');
  const multiple = dependencies({ messages: [email(), { ...email(), messageId: 'gmail-message-2' }] });
  assert.equal((await runOwnerEmailInvitationBooking(request, multiple.deps)).status, 'needs_clarification');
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
    const action = { type: 'function_call', turn_id: 'turn-1', call_id: 'call-1', name: 'book_primary_invitation_event', arguments: {} } as AgentFunctionAction;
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
