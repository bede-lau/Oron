import { createOpenAIAgentsApi } from './openai-agents-api.ts';
import { createOpenAIDecisionsApi } from './openai-decisions-api.ts';
import type { OpenAIAgentsApi } from './openai-agents-api.ts';
import type { OpenAIDecisionsApi } from './openai-decisions-api.ts';
import { describeOutsideEvent, evidenceQueries, findExistingInvite, parseIcsEvents, readEmailEvidence } from './calendar-evidence.ts';
import type { EmailEvidence, OutsideEvent } from './calendar-evidence.ts';
import { readCalendarBusy } from './calendar-availability.ts';
import { GoogleClient, type SourceDocument } from './providers.ts';
import { googleToken } from './google.ts';
import { ownerActions } from './actions.ts';
import { isSourceEligible } from './knowledge.ts';
import { listSourceMetadata, runtime, settings } from './store.ts';
import { runOwnerEmailInvitationBooking, type CalendarEventSnapshot, type EmailInvitationBookingDependencies, type EmailInvitationBookingRequest, type EmailInvitationBookingResult, type InvitationEmailEvidence, type InvitationEventEvidence } from './sheffield-event-workflow.ts';

const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const CALENDAR_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly';
const CALENDAR_WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const MAX_SOURCE_MESSAGES = 8;
const MAX_CALENDARS = 6;
const INVITATION_WINDOW = 'newer_than:120d';

type OwnerSettings = Awaited<ReturnType<typeof settings>>;
type GoogleReader = Pick<GoogleClient, 'listGmailWithCalendarParts' | 'getGmailThreadWithCalendarParts'>;
type OpenAIClients = { decisions: Pick<OpenAIDecisionsApi, 'createDecision'>; agents: Pick<OpenAIAgentsApi, 'createAndRunSession'> };
export type EmailInvitationProviderOverrides = {
  getRuntime?: () => { OPENAI_API_KEY?: string };
  getSettings?: (ownerId: string) => Promise<OwnerSettings>;
  getGoogleToken?: (ownerId: string) => Promise<string>;
  listSources?: (ownerId: string) => Promise<Array<Record<string, unknown>>>;
  createGoogleReader?: (token: string, options: { fetcher?: typeof fetch; timeoutMs: number }) => GoogleReader;
  createOpenAIClients?: (apiKey: string, fetcher?: typeof fetch) => OpenAIClients;
  actionsForOwner?: () => EmailInvitationBookingDependencies['actions'];
  fetcher?: typeof fetch;
  openAIFetcher?: typeof fetch;
  now?: () => number;
};

function connectionIdentity(value: OwnerSettings): string {
  return String(value.googleConnectionId || value.googleRefreshToken || value.googleAccessToken || '');
}
function sameGoogleConnection(a: OwnerSettings, b: OwnerSettings): boolean {
  return connectionIdentity(a) === connectionIdentity(b) && JSON.stringify(a.googleScopes ?? []) === JSON.stringify(b.googleScopes ?? []);
}
function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}
function eventBlocks(part: string): string[] {
  const unfolded = part.slice(0, 64_000).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
  return unfolded.match(/^BEGIN:VEVENT[ \t]*\n[\s\S]*?^END:VEVENT[ \t]*$/gim)?.slice(0, 10) ?? [];
}
function optionalEvent(title: string, block: string, body: string): boolean | null {
  if (/\boptional\b/i.test(title) || /(?:^|\n)X-(?:ORON-)?OPTIONAL\s*:\s*TRUE\s*(?:\n|$)/i.test(block)) return true;
  const receptionLike = /\b(?:reception|drinks?|after[- ]party|social)\b/i.test(title);
  if (!receptionLike) return null;
  const titleTokens = title.toLocaleLowerCase('en-GB').split(/[^\p{L}\p{N}]+/u).filter(token => token.length > 2);
  const bodyLower = body.toLocaleLowerCase('en-GB');
  const index = titleTokens.length ? bodyLower.indexOf(titleTokens[0]) : -1;
  const nearby = index < 0 ? bodyLower.slice(0, 600) : bodyLower.slice(Math.max(0, index - 180), index + 400);
  return /\b(?:optional|separate\s+rsvp|rsvp\s+separately|additional\s+rsvp)\b/i.test(nearby) ? true : null;
}
function inviteEventFromEvidence(evidence: EmailEvidence, sourceText: string, optional: boolean | null, timezone: string, status: 'confirmed' | 'cancelled' = 'confirmed'): InvitationEventEvidence {
  return {
    uid: evidence.uid,
    title: evidence.title,
    start: evidence.start === null ? '' : new Date(evidence.start).toISOString(),
    end: evidence.end === null ? '' : new Date(evidence.end).toISOString(),
    timeZone: timezone,
    location: evidence.location ?? '',
    optional,
    evidenceKind: evidence.hasIcs ? 'ics' : 'email_body',
    evidenceText: sourceText.slice(0, 4000),
    status,
  };
}
function icsCandidateEvents(document: SourceDocument, outside: OutsideEvent, timezone: string, now: number): InvitationEventEvidence[] {
  const metadata = document.metadata && typeof document.metadata === 'object' ? document.metadata as Record<string, unknown> : {};
  const parts = Array.isArray(metadata.calendarParts) ? metadata.calendarParts.filter((part): part is string => typeof part === 'string') : [];
  const body = typeof document.content === 'string' ? document.content.slice(0, 24_000) : '';
  // METHOD belongs to VCALENDAR, outside VEVENT. Parsing detached VEVENT blocks
  // loses it, so retain the outer cancellation method explicitly.
  const calendarCancellation = parts.some(part => /(?:^|\n)METHOD\s*:\s*CANCEL\s*(?:\n|$)/im.test(part.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '')));
  const out: InvitationEventEvidence[] = [];
  for (const part of parts) for (const block of eventBlocks(part)) {
    const parsed = parseIcsEvents(block, timezone)[0];
    if (!parsed) continue;
    const singleSource: SourceDocument = { ...document, metadata: { ...metadata, calendarParts: [block], attachmentsRead: metadata.attachmentsRead ?? 0 } };
    const read = readEmailEvidence(singleSource, { date: parsed.date, timeZone: timezone, now }, outside);
    const title = parsed.title ?? '';
    const optional = optionalEvent(title, block, body);
    if (parsed.cancelled || calendarCancellation) {
      out.push({ uid: parsed.uid, title, start: parsed.start === null ? '' : new Date(parsed.start).toISOString(), end: parsed.end === null ? '' : new Date(parsed.end).toISOString(), allDay: parsed.allDay, timeZone: timezone, location: parsed.location ?? '', optional: optional ?? null, evidenceKind: 'ics', evidenceText: block.slice(0, 4000), status: 'cancelled' });
      continue;
    }
    if (read.evidence && read.reason === 'ok') {
      out.push({ ...inviteEventFromEvidence(read.evidence, block, optional === true ? true : false, timezone), allDay: parsed.allDay });
    } else if (optional === true) {
      out.push({ uid: parsed.uid, title, start: parsed.start === null ? '' : new Date(parsed.start).toISOString(), end: parsed.end === null ? '' : new Date(parsed.end).toISOString(), allDay: parsed.allDay, timeZone: timezone, location: parsed.location ?? '', optional: true, evidenceKind: 'ics', evidenceText: block.slice(0, 4000) });
    } else {
      // Non-matching VEVENTs in the same accepted invitation stay visible as unresolved scope.
      out.push({ uid: parsed.uid, title, start: parsed.start === null ? '' : new Date(parsed.start).toISOString(), end: parsed.end === null ? '' : new Date(parsed.end).toISOString(), allDay: parsed.allDay, timeZone: timezone, location: parsed.location ?? '', optional: null, evidenceKind: 'ics', evidenceText: block.slice(0, 4000) });
    }
  }
  return out;
}
function bodyCandidate(document: SourceDocument, outside: OutsideEvent, timezone: string, now: number): InvitationEventEvidence[] {
  const read = readEmailEvidence(document, { date: null, timeZone: timezone, now }, outside);
  if (read.reason !== 'ok' || !read.evidence) return [];
  const optional = optionalEvent(read.evidence.title, '', typeof document.content === 'string' ? document.content : '');
  return [inviteEventFromEvidence(read.evidence, document.content ?? '', optional === true ? true : false, timezone)];
}
function pendingConfirmation(subject: string, body: string): boolean {
  const text = `${subject}\n${body}`;
  const pending = /\b(?:applied\s+to\s+attend|application\s+(?:received|submitted|pending)|pending\s+(?:approval|confirmation|acceptance)|we(?:'ll|\s+will)\s+contact\s+you.{0,100}\bconfirm|awaiting\s+confirmation|wait[- ]?list|not\s+yet\s+confirmed)\b/i.test(text);
  const confirmed = /\b(?:you(?:'re|\s+are)\s+confirmed|registration\s+is\s+confirmed|your\s+registration\s+(?:has\s+been\s+)?confirmed|accepted\s+to)\b/i.test(text);
  return pending && !confirmed;
}
function documentMessageId(document: SourceDocument): string {
  const metadata = document.metadata && typeof document.metadata === 'object' ? document.metadata as Record<string, unknown> : {};
  const id = typeof metadata.messageId === 'string' ? metadata.messageId : document.id.replace(/^gmail:/, '');
  return /^[A-Za-z0-9_-]{1,200}$/.test(id) ? id : '';
}
function documentSender(document: SourceDocument): string {
  const metadata = document.metadata && typeof document.metadata === 'object' ? document.metadata as Record<string, unknown> : {};
  return typeof metadata.from === 'string' ? metadata.from.slice(0, 500) : '';
}
function searchEventTerms(outside: OutsideEvent): OutsideEvent {
  if (outside.quoted) return outside;
  const statusWords = new Set(['accepted', 'acceptance', 'confirmation', 'confirmed', 'update', 'updated', 'email', 'gmail', 'invitation', 'invite', 'registration', 'registered', 'booking', 'booked', 'rsvp', 'calendar']);
  const terms = outside.terms.filter(term => !statusWords.has(term.toLocaleLowerCase('en-GB')));
  return terms.length ? { ...outside, terms } : outside;
}
function sourceSnapshotValid(before: OwnerSettings, after: OwnerSettings): boolean {
  return !!connectionIdentity(before) && sameGoogleConnection(before, after);
}
function safeCalendarEvent(value: unknown, expectedId: string, timezone: string): CalendarEventSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const start = row.start && typeof row.start === 'object' ? row.start as Record<string, unknown> : {};
  const end = row.end && typeof row.end === 'object' ? row.end as Record<string, unknown> : {};
  if (row.id !== expectedId || row.status === 'cancelled' || typeof row.summary !== 'string') return null;
  const startText = typeof start.dateTime === 'string' ? start.dateTime : typeof start.date === 'string' ? `${start.date}T00:00:00Z` : '';
  const endText = typeof end.dateTime === 'string' ? end.dateTime : typeof end.date === 'string' ? `${end.date}T00:00:00Z` : '';
  if (!Number.isFinite(Date.parse(startText)) || !Number.isFinite(Date.parse(endText))) return null;
  const urlCandidate = typeof row.htmlLink === 'string' ? row.htmlLink : '';
  let url: string | undefined;
  try { const parsed = new URL(urlCandidate); if (parsed.protocol === 'https:' && parsed.hostname === 'calendar.google.com' && !parsed.port && !parsed.username && !parsed.password) url = parsed.href; } catch { /* Canonical URL is optional proof metadata. */ }
  return {
    externalId: expectedId, title: row.summary, start: new Date(Date.parse(startText)).toISOString(), end: new Date(Date.parse(endText)).toISOString(),
    timeZone: typeof start.timeZone === 'string' && validTimeZone(start.timeZone) ? start.timeZone : timezone,
    location: typeof row.location === 'string' ? row.location : '',
    ...(typeof row.iCalUID === 'string' ? { sourceUid: row.iCalUID } : {}), ...(url ? { url } : {}),
  };
}

/** Build the real owner-bound Agents/Decisions + Gmail/Calendar provider dependencies. */
export function createEmailInvitationBookingProvider(overrides: EmailInvitationProviderOverrides = {}) {
  const getRuntime = overrides.getRuntime ?? runtime;
  const getSettings = overrides.getSettings ?? settings;
  const getGoogleToken = overrides.getGoogleToken ?? googleToken;
  const listSources = overrides.listSources ?? (async ownerId => listSourceMetadata(ownerId));
  const createGoogleReader = overrides.createGoogleReader ?? ((token, options) => new GoogleClient(token, { maxContentChars: 24_000, timeoutMs: options.timeoutMs, fetcher: options.fetcher }));
  const createOpenAIClients = overrides.createOpenAIClients ?? ((apiKey, fetcher) => ({ decisions: createOpenAIDecisionsApi({ apiKey, fetcher }), agents: createOpenAIAgentsApi({ apiKey, fetcher }) }));
  const actionsForOwner = overrides.actionsForOwner ?? ownerActions;
  const fetcher = overrides.fetcher ?? fetch;
  const now = overrides.now ?? Date.now;

  return async function run(request: EmailInvitationBookingRequest): Promise<EmailInvitationBookingResult> {
    const apiKey = getRuntime().OPENAI_API_KEY;
    if (typeof apiKey !== 'string' || !apiKey.trim()) return { status: 'failed', message: 'Oron’s Agents API is not configured, so I did not change your calendar.' };
    const initial = await getSettings(request.ownerId).catch(() => null);
    const scopes = Array.isArray(initial?.googleScopes) ? initial.googleScopes : [];
    if (!initial || !scopes.includes(GMAIL_READ_SCOPE) || !(scopes.includes(CALENDAR_READ_SCOPE) || scopes.includes(CALENDAR_WRITE_SCOPE)) || !scopes.includes(CALENDAR_WRITE_SCOPE)) {
      return { status: 'failed', message: 'Connect Gmail read access and Google Calendar event access before I can check and add this invitation.' };
    }
    const ownerZone = validTimeZone(initial.timeZone) ? initial.timeZone : 'Europe/London';
    const connectionGuard: { field: 'googleRefreshToken' | 'googleAccessToken'; value: string } | undefined = typeof initial.googleRefreshToken === 'string' && initial.googleRefreshToken
      ? { field: 'googleRefreshToken', value: initial.googleRefreshToken }
      : typeof initial.googleAccessToken === 'string' && initial.googleAccessToken
        ? { field: 'googleAccessToken', value: initial.googleAccessToken }
        : undefined;
    const getCheckedToken = async (ownerId: string, expected = initial) => {
      if (ownerId !== request.ownerId) throw new Error('Owner mismatch.');
      const before = await getSettings(ownerId);
      if (!before.googleAccessToken || !Array.isArray(before.googleScopes) || !before.googleScopes.includes(GMAIL_READ_SCOPE) || !before.googleScopes.includes(CALENDAR_WRITE_SCOPE)) throw new Error('Google access unavailable.');
      const token = await getGoogleToken(ownerId);
      const after = await getSettings(ownerId);
      if (!sourceSnapshotValid(expected, before) || !sourceSnapshotValid(before, after)) throw new Error('Google connection changed.');
      return token;
    };

    let outside: OutsideEvent | null = null;
    const openAIClients = createOpenAIClients(apiKey, overrides.openAIFetcher);
    const deps: EmailInvitationBookingDependencies = {
      decisions: openAIClients.decisions,
      agents: openAIClients.agents,
      actions: actionsForOwner(),
      gmail: {
        searchInvitationMessages: async input => {
          if (input.ownerId !== request.ownerId) throw new Error('Owner mismatch.');
          outside ??= (() => { const described = describeOutsideEvent(request.ownerRequest); return described ? searchEventTerms(described) : null; })();
          if (!outside) return [];
          const searchSnapshot = await getSettings(input.ownerId);
          if (!sourceSnapshotValid(initial, searchSnapshot)) throw new Error('Google connection changed.');
          const token = await getCheckedToken(input.ownerId, searchSnapshot);
          const reader = createGoogleReader(token, { fetcher, timeoutMs: 12_000 });
          const timeZone = ownerZone;
          const messages = new Map<string, InvitationEmailEvidence>();
          const processDocuments = (documents: SourceDocument[], expectedThreadId?: string) => {
            if (documents.some(document => (document.metadata as Record<string, unknown> | undefined)?.partial === true)) throw new Error('The Gmail search or thread read was incomplete.');
            for (const document of documents) {
              const messageId = documentMessageId(document);
              if (!messageId || messages.has(messageId)) continue;
              const metadata = document.metadata && typeof document.metadata === 'object' ? document.metadata as Record<string, unknown> : {};
              if (expectedThreadId && metadata.threadId !== expectedThreadId) throw new Error('Gmail returned a message outside the selected thread.');
              const bodyText = typeof document.content === 'string' ? document.content.slice(0, 24_000) : '';
              const title = typeof document.title === 'string' ? document.title.slice(0, 500) : '';
              const cancellation = /\b(?:cancelled|canceled)\b/i.test(title) || /\b(?:event|registration|booking)\s+(?:has been|was|is now|is)\s+cancelled\b|\bwe regret to inform you.{0,120}\b(?:cancelled|canceled)\b/i.test(bodyText);
              if (metadata.calendarPartsIncomplete !== false) throw new Error('The invitation email has incomplete calendar attachment evidence.');
              const calendarParts = Array.isArray(metadata.calendarParts) ? metadata.calendarParts.filter((part): part is string => typeof part === 'string') : [];
              const calendarCancellation = calendarParts.some(part => /(?:^|\n)METHOD\s*:\s*CANCEL\s*(?:\n|$)/im.test(part.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '')) || parseIcsEvents(part, timeZone).some(event => event.cancelled));
              const pending = pendingConfirmation(title, bodyText);
              if (pending && !cancellation && !calendarCancellation) {
                messages.set(messageId, { ownerId: request.ownerId, messageId, sender: documentSender(document), subject: title, bodyText, events: [], status: 'pending', threadId: typeof metadata.threadId === 'string' ? metadata.threadId : null, receivedAt: document.updatedAt ?? null });
                continue;
              }
              const events = icsCandidateEvents(document, outside!, timeZone, now());
              const candidates = events.length ? events : bodyCandidate(document, outside!, timeZone, now());
              if (!candidates.length && !cancellation) continue;
              messages.set(messageId, {
                ownerId: request.ownerId, messageId, sender: documentSender(document), subject: title, bodyText, events: candidates,
                threadId: typeof metadata.threadId === 'string' ? metadata.threadId : null,
                receivedAt: document.updatedAt ?? null, ...(cancellation ? { status: 'cancelled' as const } : {}),
              });
            }
          };
          const queries = evidenceQueries(outside).slice(0, 2);
          for (let queryIndex = 0; queryIndex < queries.length; queryIndex++) {
            if (input.signal?.aborted) throw new Error('Request aborted.');
            const documents = await reader.listGmailWithCalendarParts(queries[queryIndex], Math.min(input.maxResults, MAX_SOURCE_MESSAGES));
            processDocuments(documents);
            // A complete narrow query with a usable source is authoritative for its
            // candidate threads. Hydrate those threads directly rather than letting
            // an unrelated, page-truncated OR fallback poison the evidence set.
            const hasUsableEvidence = [...messages.values()].some(message => message.status !== 'pending');
            if (queryIndex === 0 && hasUsableEvidence) break;
            if (queryIndex === 0) messages.clear();
          }
          const candidateMessages = [...messages.values()].filter(message => message.status !== 'pending');
          if (candidateMessages.length > 0) {
            const threadIds = new Set(candidateMessages.map(message => message.threadId).filter((id): id is string => typeof id === 'string' && !!id));
            if (candidateMessages.some(message => !message.threadId) || threadIds.size === 0 || threadIds.size > MAX_SOURCE_MESSAGES) throw new Error('A matching invitation message has no verifiable Gmail thread.');
            const selectedThreads = await Promise.all([...threadIds].map(threadId => reader.getGmailThreadWithCalendarParts(threadId, MAX_SOURCE_MESSAGES)));
            messages.clear();
            for (let index = 0; index < selectedThreads.length; index++) processDocuments(selectedThreads[index], [...threadIds][index]);
          } else {
            messages.clear();
          }
          const after = await getSettings(input.ownerId);
          if (!sourceSnapshotValid(searchSnapshot, after)) throw new Error('Google connection changed during Gmail read.');
          if (messages.size > input.maxResults) throw new Error('The matching Gmail message set is larger than the supported evidence window.');
          return [...messages.values()].sort((a, b) => Date.parse(b.receivedAt ?? '') - Date.parse(a.receivedAt ?? ''));
        },
      },
      calendar: {
        getCalendarScope: async input => {
          if (input.ownerId !== request.ownerId) throw new Error('Owner mismatch.');
          const sourceRows = await listSources(input.ownerId);
          const selected = sourceRows.filter(source => source.provider === 'calendar' && isSourceEligible(source as Parameters<typeof isSourceEligible>[0])).map(source => {
            const selection = source.selection && typeof source.selection === 'object' ? source.selection as Record<string, unknown> : {};
            return typeof selection.calendarId === 'string' && selection.calendarId.trim() ? selection.calendarId : 'primary';
          });
          const calendarIds = [...new Set(['primary', ...selected])];
          if (calendarIds.length > MAX_CALENDARS) throw new Error('Too many connected calendars to verify completely.');
          return { primaryCalendarId: 'primary', calendarIds, ...(connectionGuard ? { connectionGuard } : {}) };
        },
        findCalendarMatches: async input => {
          if (input.ownerId !== request.ownerId) throw new Error('Owner mismatch.');
          const token = await getCheckedToken(input.ownerId);
          const start = Date.parse(input.event.start), end = Date.parse(input.event.end);
          const date = new Intl.DateTimeFormat('en-CA', { timeZone: input.event.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(start);
          const titleTokens = input.event.title.split(/[^\p{L}\p{N}]+/u).filter(token => token.length >= 3);
          const lookup = await findExistingInvite(input.ownerId, {
            calendarIds: input.calendarIds, date, timeZone: input.event.timeZone, title: input.event.title, terms: titleTokens,
            start, end, uid: input.event.uid, location: input.event.location, explicitTitle: true, explicitTime: true,
          }, { token: async () => token, fetcher });
          if (lookup.status === 'unavailable') throw new Error('Calendar duplicate check unavailable.');
          return lookup.events.map(item => ({
            externalId: item.id, title: item.title, start: new Date(item.start).toISOString(), end: new Date(item.end).toISOString(),
            timeZone: input.event.timeZone, location: item.location, sourceUid: item.iCalUID, url: item.url,
            matchLevel: item.level === 'identity' ? 'identity' : item.level === 'exact' ? 'exact' : 'similar',
          }));
        },
        checkAvailability: async input => {
          if (input.ownerId !== request.ownerId) throw new Error('Owner mismatch.');
          if (input.signal?.aborted) return { status: 'unknown' as const };
          const token = await getCheckedToken(input.ownerId);
          const start = Date.parse(input.event.start), end = Date.parse(input.event.end);
          const read = await readCalendarBusy(input.ownerId, input.calendarIds, start, end, input.event.timeZone, { token: async () => token, fetcher, now: now() });
          if (read.status !== 'complete') return { status: 'unknown' as const };
          return { status: read.busy.some(interval => interval.end > start && interval.start < end) ? 'busy' as const : 'free' as const };
        },
        getEvent: async input => {
          if (input.ownerId !== request.ownerId || !/^[a-zA-Z0-9_@.-]{1,1024}$/.test(input.externalId)) throw new Error('Event readback is invalid.');
          if (input.signal?.aborted) throw new Error('Request aborted.');
          const before = await getSettings(input.ownerId);
          if (!sourceSnapshotValid(initial, before)) throw new Error('Google connection changed.');
          const token = await getCheckedToken(input.ownerId, before);
          const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
          const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(input.externalId)}`);
          url.searchParams.set('fields', 'id,status,summary,start,end,location,iCalUID,htmlLink');
          const response = await fetcher(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'manual', signal });
          if (!response.ok) throw new Error('Calendar readback failed.');
          const data: unknown = await response.json();
          const after = await getSettings(input.ownerId);
          if (!sourceSnapshotValid(initial, after)) throw new Error('Google connection changed during event readback.');
          return safeCalendarEvent(data, input.externalId, ownerZone);
        },
      },
    };
    return runOwnerEmailInvitationBooking(request, deps);
  };
}

/** Run one owner-authorized invitation booking using Oron’s configured runtime key and owner-bound providers. */
export function runEmailInvitationBookingForOwner(request: EmailInvitationBookingRequest, overrides: EmailInvitationProviderOverrides = {}): Promise<EmailInvitationBookingResult> {
  return createEmailInvitationBookingProvider(overrides)(request);
}
