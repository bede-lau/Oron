import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmailInvitationBookingProvider, type EmailInvitationProviderOverrides } from '../lib/oron/email-invitation-provider.ts';
import type { AgentSession, CreateAndRunOptions, CreateSessionRequest } from '../lib/oron/openai-agents-api.ts';
import type { DecisionResult } from '../lib/oron/openai-decisions-api.ts';
import type { OpenAIDecisionsApi } from '../lib/oron/openai-decisions-api.ts';
import type { EmailInvitationBookingDependencies } from '../lib/oron/sheffield-event-workflow.ts';
import type { ActionPayload } from '../lib/oron/action-types.ts';
import { GoogleClient } from '../lib/oron/providers.ts';

const request = { ownerId: 'owner-a', conversationId: 'telegram-1', ownerRequest: 'I was accepted for the Sheffield hackathon. Add it to my calendar.', executionId: 'telegram:1' };
const body = 'Congratulations, you have been accepted to Hack for Impact Sheffield. The main event is on 13 November 2026 from 09:00 to 20:00 at Pendo, Little Kelham St, Sheffield S3 8DH.';
const ics = [
  'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:hack-main@example.test', 'SUMMARY:Hack for Impact: Sheffield',
  'DTSTART;TZID=Europe/London:20261113T090000', 'DTEND;TZID=Europe/London:20261113T200000',
  'LOCATION:Pendo\\, Little Kelham St\\, Sheffield S3 8DH', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:hack-reception@example.test', 'SUMMARY:Optional drinks reception', 'X-ORON-OPTIONAL:TRUE',
  'DTSTART;TZID=Europe/London:20261112T180000', 'DTEND;TZID=Europe/London:20261112T190000', 'LOCATION:Pendo\\, Sheffield', 'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');
const decision: DecisionResult = { model: 'gpt-6-luna', answers: [
  { type: 'predicate', name: 'owner_explicitly_authorized_calendar_write', probability: 0.99 },
  { type: 'predicate', name: 'email_confirms_current_event', probability: 0.99 },
  { type: 'choice', name: 'requested_scope', choice: 'primary_event', confidence: 0.99 },
] };

function provider(overrides: Partial<EmailInvitationProviderOverrides> = {}) {
  let settingsReads = 0;
  let capturedDecisionInput: unknown;
  const base = {
    getRuntime: () => ({ OPENAI_API_KEY: 'test-key' }),
    getSettings: async (ownerId: string) => {
      assert.equal(ownerId, request.ownerId);
      settingsReads++;
      return { googleAccessToken: 'access-token', googleRefreshToken: 'connection-v1', googleConnectionId: 'connection-v1', googleScopes: [
        'https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/calendar.events',
      ], timeZone: 'Europe/London', actionConnectionRevision: '1' } as Awaited<ReturnType<NonNullable<EmailInvitationProviderOverrides['getSettings']>>>;
    },
    getGoogleToken: async (ownerId: string) => { assert.equal(ownerId, request.ownerId); return 'access-token'; },
    listSources: async (ownerId: string) => { assert.equal(ownerId, request.ownerId); return []; },
    createGoogleReader: (_token: string) => {
      const document = { id: 'gmail:message-1', title: 'Hack for Impact: Sheffield acceptance', url: 'https://mail.google.com/mail/u/0/#inbox/message-1', content: body, updatedAt: '2026-10-01T00:00:00.000Z', metadata: {
        messageId: 'message-1', threadId: 'thread-1', partial: false, calendarPartsIncomplete: false, from: 'events@example.test', calendarParts: [ics, ics], attachmentsRead: 2,
      } };
      return {
        listGmailWithCalendarParts: async (query: string) => { assert.match(query, /after:|newer_than:/); return [document]; },
        getGmailThreadWithCalendarParts: async (threadId: string) => { assert.equal(threadId, 'thread-1'); return [document]; },
      };
    },
    createOpenAIClients: (apiKey: string) => {
      assert.equal(apiKey, 'test-key');
      return {
        decisions: { createDecision: async (input: Parameters<OpenAIDecisionsApi['createDecision']>[0]) => { capturedDecisionInput = input.input; return decision; } },
        agents: { createAndRunSession: async (_body: CreateSessionRequest, options: CreateAndRunOptions) => {
          const action = { type: 'function_call', turn_id: 'turn', call_id: 'call', name: 'book_invitation_events', arguments: {} as unknown } as const;
          await options.handleFunctionCall?.(action, { id: 'session' } as AgentSession, new AbortController().signal);
          return { session: { id: 'session' }, completion: { type: 'agent.session.turn.completed' } };
        } },
      } as unknown as NonNullable<EmailInvitationProviderOverrides['createOpenAIClients']> extends (...args: never[]) => infer R ? R : never;
    },
    actionsForOwner: () => ({
      create: async () => { throw new Error('Calendar must not be written in this test.'); },
      inspect: async () => { throw new Error('unused'); }, confirmAndExecute: async () => { throw new Error('unused'); }, get: async () => { throw new Error('unused'); },
    } as unknown as EmailInvitationBookingDependencies['actions']),
    fetcher: async () => { throw new Error('unexpected external request'); },
  } satisfies EmailInvitationProviderOverrides;
  return { run: createEmailInvitationBookingProvider({ ...base, ...overrides }), getSettingsReads: () => settingsReads, getDecisionInput: () => capturedDecisionInput };
}

test('production binder uses runtime key, owner Gmail source and asks to narrow calendar scope above six', async () => {
  const h = provider({ listSources: async () => Array.from({ length: 6 }, (_, index) => ({
    provider: 'calendar', status: 'ready', accessStatus: 'granted', selection: { calendarId: `calendar-${index}` },
  })) });
  const result = await h.run(request);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /more than six eligible calendars/i);
  assert.ok(h.getSettingsReads() >= 4);
});

test('Gmail connection changes during message retrieval stop before Decisions or Calendar writes', async () => {
  let reads = 0;
  const h = provider({
    getSettings: async () => {
      reads++;
      return { googleAccessToken: 'access-token', googleRefreshToken: reads > 3 ? 'connection-v2' : 'connection-v1', googleConnectionId: reads > 3 ? 'connection-v2' : 'connection-v1', googleScopes: [
        'https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/calendar.events',
      ], timeZone: 'Europe/London', actionConnectionRevision: '1' } as Awaited<ReturnType<NonNullable<EmailInvitationProviderOverrides['getSettings']>>>;
    },
  });
  const result = await h.run(request);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.message, /verify the invitation email/i);
});

test('verified provider action carries the original Google connection guard through the shared action store', async () => {
  let created = 0;
  const h = provider({
    fetcher: async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/freeBusy')) return Response.json({ calendars: { primary: { busy: [] } } });
      if (url.pathname.endsWith('/events/calendar-event-1')) return Response.json({
        id: 'calendar-event-1', status: 'confirmed', summary: 'Hack for Impact: Sheffield',
        start: { dateTime: '2026-11-13T09:00:00+00:00', timeZone: 'Europe/London' },
        end: { dateTime: '2026-11-13T20:00:00+00:00', timeZone: 'Europe/London' },
        location: 'Pendo, Little Kelham St, Sheffield S3 8DH',
      });
      return Response.json({ items: [] });
    },
    actionsForOwner: () => ({
      create: async (_owner: string, payload: ActionPayload, context: Parameters<EmailInvitationBookingDependencies['actions']['create']>[2]) => {
        created++;
        assert.deepEqual(context?.lookupConnectionGuard, { field: 'googleRefreshToken', value: 'connection-v1' });
        return { id: 'action-1', revision: 1, payload, status: 'draft' } as unknown as Awaited<ReturnType<EmailInvitationBookingDependencies['actions']['create']>>;
      },
      inspect: async (_owner: string, id: string, revision: number) => ({ id, revision: Number(revision) + 1, payload: { kind: 'calendar' }, status: 'draft' } as never),
      confirmAndExecute: async (_owner: string, id: string, revision: number) => ({ id, revision: Number(revision) + 1, payload: { kind: 'calendar' }, status: 'succeeded', receipt: { provider: 'calendar', externalId: 'calendar-event-1', verified: true } } as never),
      get: async () => { throw new Error('unused'); },
    } as unknown as EmailInvitationBookingDependencies['actions']),
  });
  const result = await h.run(request);
  assert.equal(result.status, 'created_verified');
  assert.equal(created, 1);
});

function gmailMimePayload(attachmentIds: string[]) {
  return {
    mimeType: 'multipart/mixed',
    headers: [{ name: 'Subject', value: 'Hack for Impact: Sheffield acceptance' }, { name: 'From', value: 'events@example.test' }],
    parts: [
      { mimeType: 'text/plain', body: { data: Buffer.from(body).toString('base64url') } },
      ...attachmentIds.map((attachmentId, index) => ({ mimeType: index % 2 ? 'application/ics' : 'text/calendar', filename: `invite-${index}.ics`, body: { attachmentId, size: Buffer.byteLength(ics) } })),
    ],
  };
}

function actualMimeProvider(attachmentIds: string[], unreadableId?: string, calendarContent = ics) {
  let writes = 0;
  let availabilityChecks = 0;
  let calendarItems: Array<Record<string, unknown>> = [];
  const fetchedAttachments: string[] = [];
  const h = provider({
    createGoogleReader: (token, options) => new GoogleClient(token, { timeoutMs: options.timeoutMs, fetcher: options.fetcher }),
    fetcher: async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/gmail/v1/users/me/messages')) return Response.json({ messages: [{ id: 'message-1' }] });
      if (url.pathname.endsWith('/gmail/v1/users/me/threads/thread-1')) return Response.json({ id: 'thread-1', messages: [{ id: 'message-1', threadId: 'thread-1' }] });
      if (url.pathname.endsWith('/gmail/v1/users/me/messages/message-1')) return Response.json({ id: 'message-1', threadId: 'thread-1', internalDate: String(Date.parse('2026-10-01T12:00:00Z')), snippet: '', payload: gmailMimePayload(attachmentIds) });
      const attachmentMatch = /\/messages\/message-1\/attachments\/([^/]+)$/.exec(url.pathname);
      if (attachmentMatch) {
        const id = attachmentMatch[1];
        fetchedAttachments.push(id);
        if (id === unreadableId) return new Response('provider failure', { status: 503 });
        return Response.json({ data: Buffer.from(calendarContent).toString('base64url') });
      }
      if (url.pathname.endsWith('/freeBusy')) return Response.json({ calendars: { primary: { busy: [] } } });
      if (url.pathname.endsWith('/events/calendar-event-1')) return Response.json({
        id: 'calendar-event-1', status: 'confirmed', summary: 'Hack for Impact: Sheffield',
        start: { dateTime: '2026-11-13T09:00:00+00:00', timeZone: 'Europe/London' },
        end: { dateTime: '2026-11-13T20:00:00+00:00', timeZone: 'Europe/London' },
        location: 'Pendo, Little Kelham St, Sheffield S3 8DH', iCalUID: 'calendar-event-1@google.com',
      });
      if (url.pathname.endsWith('/calendars/primary/events')) {
        if (url.searchParams.get('fields')?.includes('transparency')) availabilityChecks++;
        return Response.json({ items: calendarItems });
      }
      return Response.json({ items: [] });
    },
    actionsForOwner: () => ({
      create: async (_owner: string, payload: ActionPayload, context: Parameters<EmailInvitationBookingDependencies['actions']['create']>[2]) => {
        writes++;
        assert.deepEqual(context?.lookupConnectionGuard, { field: 'googleRefreshToken', value: 'connection-v1' });
        assert.equal(payload.kind, 'calendar');
        if (payload.kind === 'calendar') {
          assert.equal(payload.title, 'Hack for Impact: Sheffield');
          assert.equal(payload.start, '2026-11-13T09:00:00.000Z');
          assert.equal(payload.location, 'Pendo, Little Kelham St, Sheffield S3 8DH');
        }
        return { id: 'action-1', revision: 1, payload, status: 'draft' } as unknown as Awaited<ReturnType<EmailInvitationBookingDependencies['actions']['create']>>;
      },
      inspect: async (_owner: string, id: string, revision: number) => ({ id, revision: Number(revision) + 1, payload: { kind: 'calendar' }, status: 'draft' } as never),
      confirmAndExecute: async (_owner: string, id: string, revision: number) => ({ id, revision: Number(revision) + 1, payload: { kind: 'calendar' }, status: 'succeeded', receipt: { provider: 'calendar', externalId: 'calendar-event-1', verified: true } } as never),
      get: async () => { throw new Error('unused'); },
    } as unknown as EmailInvitationBookingDependencies['actions']),
  });
  return { run: h.run, writes: () => writes, availabilityChecks: () => availabilityChecks, fetchedAttachments, setCalendarItems: (items: Array<Record<string, unknown>>) => { calendarItems = items; } };
}

test('actual Gmail MIME reader completes two equivalent ICS attachments and verifies main event from email alone', async () => {
  const h = actualMimeProvider(['attachment-1', 'attachment-2']);
  const result = await h.run(request);
  assert.equal(result.status, 'created_verified');
  assert.equal(h.writes(), 1);
  assert.deepEqual(h.fetchedAttachments, ['attachment-1', 'attachment-2', 'attachment-1', 'attachment-2']);
});

test('actual Gmail MIME reader preserves VCALENDAR METHOD:CANCEL after VEVENT extraction', async () => {
  const cancellation = ics.replace('BEGIN:VCALENDAR', 'BEGIN:VCALENDAR\r\nMETHOD:CANCEL');
  const h = actualMimeProvider(['attachment-1'], undefined, cancellation);
  const result = await h.run(request);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /cancellation/i);
  assert.equal(h.writes(), 0);
});

test('actual Gmail MIME reader preserves all-day semantics and refuses a timed substitute', async () => {
  const allDay = ics.replace('DTSTART;TZID=Europe/London:20261113T090000', 'DTSTART;VALUE=DATE:20261113')
    .replace('DTEND;TZID=Europe/London:20261113T200000', 'DTEND;VALUE=DATE:20261114');
  const h = actualMimeProvider(['attachment-1'], undefined, allDay);
  const result = await h.run(request);
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /all-day.*date-only/i);
  assert.equal(h.writes(), 0);
});

test('repeat booking recognizes the created Google event despite its provider-generated iCalUID', async () => {
  const h = actualMimeProvider(['attachment-1', 'attachment-2']);
  const created = await h.run(request);
  assert.equal(created.status, 'created_verified');
  assert.equal(h.writes(), 1);
  assert.equal(h.availabilityChecks(), 1);

  // Google Calendar assigns a new iCalUID when Oron creates an event; it need not
  // equal the invitation's UID. The event's exact canonical fields still identify it.
  h.setCalendarItems([{
    id: 'calendar-event-1', status: 'confirmed', summary: 'Hack for Impact: Sheffield',
    start: { dateTime: '2026-11-13T09:00:00+00:00', timeZone: 'Europe/London' },
    end: { dateTime: '2026-11-13T20:00:00+00:00', timeZone: 'Europe/London' },
    location: 'Pendo, Little Kelham St, Sheffield S3 8DH', iCalUID: 'calendar-event-1@google.com',
  }]);

  const repeated = await h.run(request);
  assert.equal(repeated.status, 'already_exists');
  if (repeated.status === 'already_exists') assert.equal(repeated.event.externalId, 'calendar-event-1');
  assert.equal(h.writes(), 1, 'repeat must not create a second action');
  assert.equal(h.availabilityChecks(), 1, 'duplicate match must short-circuit before availability');
  assert.deepEqual(h.fetchedAttachments, ['attachment-1', 'attachment-2', 'attachment-1', 'attachment-2', 'attachment-1', 'attachment-2', 'attachment-1', 'attachment-2']);
});

test('actual Gmail MIME reader blocks booking when a third ICS attachment is omitted', async () => {
  const h = actualMimeProvider(['attachment-1', 'attachment-2', 'attachment-3']);
  const result = await h.run(request);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.message, /verify the invitation email/i);
  assert.equal(h.writes(), 0);
  assert.deepEqual(h.fetchedAttachments, ['attachment-1', 'attachment-2']);
});

test('actual Gmail MIME reader blocks booking when one ICS attachment cannot be read', async () => {
  const h = actualMimeProvider(['attachment-1', 'attachment-2'], 'attachment-2');
  const result = await h.run(request);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.message, /verify the invitation email/i);
  assert.equal(h.writes(), 0);
  assert.deepEqual(h.fetchedAttachments, ['attachment-1', 'attachment-2']);
});

test('actual Gmail MIME reader rejects malformed and truncated ICS before booking', async () => {
  const malformed = actualMimeProvider(['attachment-1'], undefined, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR');
  assert.equal((await malformed.run(request)).status, 'failed');
  assert.equal(malformed.writes(), 0);

  const oversized = actualMimeProvider(['attachment-1'], undefined, ics.replace('END:VCALENDAR', `${'X-PADDING:large\r\n'.repeat(5000)}END:VCALENDAR`));
  assert.equal((await oversized.run(request)).status, 'failed');
  assert.equal(oversized.writes(), 0);
});

test('production binder does not turn an incomplete empty Gmail search into a not-found result', async () => {
  const incomplete = Object.assign(new Error('incomplete'), { name: 'GoogleIncompleteSearchError' });
  const h = provider({ createGoogleReader: () => ({ listGmailWithCalendarParts: async () => { throw incomplete; }, getGmailThreadWithCalendarParts: async () => { throw new Error('unused'); } }) });
  const result = await h.run(request);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.message, /incomplete search/i);
  assert.equal(h.getDecisionInput(), undefined, 'incomplete Gmail coverage never reaches Decisions');
});

test('GoogleClient rejects an oversized full Gmail thread instead of reading a truncated subset', async () => {
  let messageReads = 0;
  const client = new GoogleClient('token', { fetcher: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/threads/thread-1')) return Response.json({ id: 'thread-1', messages: Array.from({ length: 9 }, (_, index) => ({ id: `message-${index}`, threadId: 'thread-1' })) });
    if (url.pathname.includes('/messages/')) messageReads++;
    return Response.json({ id: 'unexpected' });
  } });
  await assert.rejects(client.getGmailThreadWithCalendarParts('thread-1'), /incomplete or oversized thread/i);
  assert.equal(messageReads, 0);
});

test('Gmail MIME reader flags a deeply nested calendar subtree it cannot fully inspect', async () => {
  let calendar: Record<string, unknown> = { mimeType: 'text/calendar', body: { data: Buffer.from(ics).toString('base64url') } };
  for (let depth = 0; depth < 34; depth++) calendar = { mimeType: 'multipart/mixed', parts: [calendar] };
  const client = new GoogleClient('token', { fetcher: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'deep-message' }] });
    return Response.json({ id: 'deep-message', payload: calendar });
  } });
  const [document] = await client.listGmailWithCalendarParts('subject:fixture', 1);
  assert.equal(document.metadata.calendarPartsIncomplete, true);
  assert.deepEqual(document.metadata.calendarParts, []);
});

test('production Gmail binder follows a complete relevant thread and avoids incomplete broad fallback results', async () => {
  const updatedIcs = ics.replace('DTSTART;TZID=Europe/London:20261113T090000', 'DTSTART;TZID=Europe/London:20261113T100000')
    .replace('DTEND;TZID=Europe/London:20261113T200000', 'DTEND;TZID=Europe/London:20261113T210000');
  const document = (id: string, title: string, content: string, calendar: string, updatedAt: string, threadId = 'thread-confirmation') => ({
    id: `gmail:${id}`, title, url: `https://mail.google.com/mail/u/0/#all/${id}`, content, updatedAt,
    metadata: { messageId: id, threadId, partial: false, calendarPartsIncomplete: false, from: 'events@example.test', calendarParts: calendar ? [calendar] : [], attachmentsRead: calendar ? 1 : 0 },
  });
  const messages = [
    document('acceptance-1', 'Hack for Impact Sheffield acceptance', body, ics, '2026-10-20T09:00:00.000Z'),
    document('update-2', 'Hack for Impact Sheffield schedule updated', 'The schedule has been updated; use the revised attached calendar.', updatedIcs, '2026-10-22T09:00:00.000Z'),
  ];
  const pending = document('application-1', 'Applied to Attend Hack for Impact: Sheffield', 'Thank you for your interest in Hack for Impact: Sheffield on Friday, November 13, 2026. The team will contact you to confirm your attendance.', '', '2026-10-21T14:05:04.000Z', 'thread-application');
  const queries: string[] = [];
  const threadReads: string[] = [];
  let decisionInput: unknown;
  const h = provider({
    createGoogleReader: () => ({
      listGmailWithCalendarParts: async query => { queries.push(query); return [messages[0], pending] as never; },
      getGmailThreadWithCalendarParts: async threadId => { threadReads.push(threadId); return messages as never; },
    }),
    createOpenAIClients: (() => ({
      decisions: { createDecision: async (input: Parameters<OpenAIDecisionsApi['createDecision']>[0]) => { decisionInput = input.input; return decision; } },
      agents: { createAndRunSession: async () => ({ session: { id: 'session-no-tool' }, completion: { type: 'agent.session.turn.completed' } }) },
    })) as NonNullable<EmailInvitationProviderOverrides['createOpenAIClients']>,
  });
  const result = await h.run({ ...request, ownerRequest: 'Find my confirmation email for the Sheffield hackathon and put the main event on my calendar.' });
  assert.equal(result.status, 'needs_clarification', 'the fixture agent did not request a write');
  assert.equal(queries.length, 1, 'the complete narrow result prevents the broad OR fallback');
  assert.deepEqual(threadReads, ['thread-confirmation']);
  assert.ok(queries.every(query => !/\b(?:email|accepted|confirmation|update)\b/i.test(query)), 'request-status words do not narrow the Gmail event search');
  const requestData = JSON.parse(String((decisionInput as Array<{ content: string }>)[1].content));
  assert.deepEqual(requestData.gmail_messages.map((message: { messageId?: string; subject: string }) => message.subject).sort(), [
    'Hack for Impact Sheffield acceptance', 'Hack for Impact Sheffield schedule updated',
  ]);
  assert.ok(JSON.stringify(requestData.gmail_messages).includes('2026-10-22T09:00:00.000Z'));
  assert.ok(!JSON.stringify(requestData.gmail_messages).includes('Applied to Attend'));
});

test('an incomplete candidate Gmail thread fails closed before Decisions or Calendar writes', async () => {
  let searches = 0;
  let decisions = 0;
  const h = provider({
    createGoogleReader: () => ({
      listGmailWithCalendarParts: async () => { searches++; return [{ id: 'gmail:confirmation', title: 'Confirmed Hack for Impact Sheffield', url: '', content: body, updatedAt: '2026-10-20T09:00:00.000Z', metadata: { messageId: 'confirmation', threadId: 'thread-confirmation', partial: false, calendarPartsIncomplete: false, from: 'events@example.test', calendarParts: [ics], attachmentsRead: 1 } }] as never; },
      getGmailThreadWithCalendarParts: async () => { throw new Error('thread attachments incomplete'); },
    }),
    createOpenAIClients: (() => ({
      decisions: { createDecision: async () => { decisions++; return decision; } },
      agents: { createAndRunSession: async () => ({ session: { id: 'session-no-tool' }, completion: { type: 'agent.session.turn.completed' } }) },
    })) as NonNullable<EmailInvitationProviderOverrides['createOpenAIClients']>,
  });
  const result = await h.run({ ...request, ownerRequest: 'Find my confirmation email for the Sheffield hackathon and put the main event on my calendar.' });
  assert.equal(result.status, 'failed');
  assert.equal(searches, 1);
  assert.equal(decisions, 0);
});

test('a newer same-thread application is retained and blocks the older confirmed email before Decisions', async () => {
  const confirmed = { id: 'gmail:confirmed', title: 'You are confirmed for Hack for Impact: Sheffield', url: '', content: body, updatedAt: '2026-11-04T08:44:04.000Z', metadata: { messageId: 'confirmed', threadId: 'thread-confirmation', partial: false, calendarPartsIncomplete: false, from: 'events@example.test', calendarParts: [ics], attachmentsRead: 1 } };
  const pending = { id: 'gmail:pending', title: 'Applied to Attend Hack for Impact: Sheffield', url: '', content: 'The team will contact you to confirm your attendance.', updatedAt: '2026-11-05T08:44:04.000Z', metadata: { messageId: 'pending', threadId: 'thread-confirmation', partial: false, calendarPartsIncomplete: false, from: 'events@example.test', calendarParts: [], attachmentsRead: 0 } };
  let decisions = 0;
  const queries: string[] = [];
  const h = provider({
    createGoogleReader: () => ({
      listGmailWithCalendarParts: async query => { queries.push(query); return [confirmed] as never; },
      getGmailThreadWithCalendarParts: async threadId => { assert.equal(threadId, 'thread-confirmation'); return [confirmed, pending] as never; },
    }),
    createOpenAIClients: (() => ({
      decisions: { createDecision: async () => { decisions++; return decision; } },
      agents: { createAndRunSession: async () => ({ session: { id: 'session-no-tool' }, completion: { type: 'agent.session.turn.completed' } }) },
    })) as NonNullable<EmailInvitationProviderOverrides['createOpenAIClients']>,
  });
  const result = await h.run({ ...request, ownerRequest: 'Find my confirmation email for the Sheffield hackathon and put the main event on my calendar.' });
  assert.equal(result.status, 'needs_clarification');
  if (result.status === 'needs_clarification') assert.match(result.message, /same thread is still pending/i);
  assert.equal(queries.length, 1);
  assert.equal(decisions, 0);
});

test('application receipt language stays pending despite generic pleased-to-confirm wording', async () => {
  const application = { id: 'gmail:application', title: 'We are pleased to confirm receipt of your application', url: '', content: 'We are pleased to confirm receipt of your application to Hack for Impact Sheffield. We will contact you to confirm attendance.', updatedAt: '2026-11-05T08:44:04.000Z', metadata: { messageId: 'application', threadId: 'thread-application', partial: false, calendarPartsIncomplete: false, from: 'events@example.test', calendarParts: [ics], attachmentsRead: 1 } };
  let searches = 0;
  let decisions = 0;
  const h = provider({
    createGoogleReader: () => ({
      listGmailWithCalendarParts: async () => { searches++; return [application] as never; },
      getGmailThreadWithCalendarParts: async () => { throw new Error('A pending application is not a confirmed event source.'); },
    }),
    createOpenAIClients: (() => ({
      decisions: { createDecision: async () => { decisions++; return decision; } },
      agents: { createAndRunSession: async () => ({ session: { id: 'session-no-tool' }, completion: { type: 'agent.session.turn.completed' } }) },
    })) as NonNullable<EmailInvitationProviderOverrides['createOpenAIClients']>,
  });
  const result = await h.run({ ...request, ownerRequest: 'Find my confirmation email for the Sheffield hackathon and put the main event on my calendar.' });
  assert.equal(result.status, 'needs_clarification');
  assert.equal(searches, 2, 'pending-only narrow evidence allows the bounded fallback query');
  assert.equal(decisions, 0);
});
