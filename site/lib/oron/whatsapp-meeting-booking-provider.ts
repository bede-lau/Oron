import { createOpenAIAgentsApi } from './openai-agents-api.ts';
import { createOpenAIDecisionsApi } from './openai-decisions-api.ts';
import { eventIdentity, findExistingInvite } from './calendar-evidence.ts';
import { readCalendarBusy } from './calendar-availability.ts';
import { ownerActions } from './actions.ts';
import { isSourceEligible } from './knowledge.ts';
import { listSourceMetadata, runtime, settings } from './store.ts';
import type { GoogleConnectionGuard } from './conversations.ts';
import { findRetainedWhatsAppMessages } from './inbox-advisory.ts';
import { runWhatsAppMeetingBooking, type MeetingBookingDependencies, type MeetingBookingRequest, type MeetingBookingResult } from './whatsapp-meeting-booking.ts';

function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}

export async function createWhatsAppMeetingBookingDependencies(): Promise<MeetingBookingDependencies> {
  const apiKey = runtime().OPENAI_API_KEY;
  if (!apiKey) throw new Error('The OpenAI connection is unavailable.');
  return {
    findMessages: (owner, query) => findRetainedWhatsAppMessages(owner, query),
    decisions: createOpenAIDecisionsApi({ apiKey }),
    agents: createOpenAIAgentsApi({ apiKey }),
    getTimeZone: async owner => {
      const prefs = await settings(owner);
      return validTimeZone(prefs.timeZone) ? prefs.timeZone : 'Europe/London';
    },
    getCalendars: async owner => {
      const rows = await listSourceMetadata(owner);
      const selected = rows.filter(source => source.provider === 'calendar' && isSourceEligible(source as never)).map(source => {
        const selection = source.selection && typeof source.selection === 'object' ? source.selection as Record<string, unknown> : {};
        return typeof selection.calendarId === 'string' && selection.calendarId.trim() ? selection.calendarId : 'primary';
      });
      return [...new Set(selected)];
    },
    findCalendarDuplicate: async (owner, calendars, event) => {
      const start = Date.parse(event.start), end = Date.parse(event.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return { status: 'unavailable' as const };
      let connectionGuard: GoogleConnectionGuard | undefined;
      const date = new Intl.DateTimeFormat('en-CA',{timeZone:event.timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(start);
      const terms = event.title.split(/[^\p{L}\p{N}]+/u).filter(term=>term.length>=3);
      const lookup = await findExistingInvite(owner,{calendarIds:calendars,date,timeZone:event.timeZone,title:event.title,terms,start,end,location:event.location,explicitTitle:true,explicitTime:true},{onConnectionGuard:guard=>{connectionGuard=guard;}});
      if (!connectionGuard || lookup.status === 'unavailable') return { status: 'unavailable' as const };
      if (lookup.status === 'ambiguous') return { status: 'ambiguous' as const, connectionGuard };
      if (lookup.status === 'match') return { status: 'match' as const, connectionGuard, event: { title: lookup.event.title, start: new Date(lookup.event.start).toISOString(), end: new Date(lookup.event.end).toISOString(), timeZone: event.timeZone } };
      return { status: 'none' as const, connectionGuard };
    },
    checkAvailability: async (owner, calendars, start, end, timeZone) => {
      let connectionGuard: GoogleConnectionGuard | undefined;
      const result = await readCalendarBusy(owner, calendars, start, end, timeZone, { onConnectionGuard: guard => { connectionGuard = guard; } });
      return { complete: result.status === 'complete', busy: result.status === 'complete' && result.busy.some(interval => interval.end > start && interval.start < end), ...(connectionGuard ? { connectionGuard } : {}) };
    },
    validateSource: async (owner, query, expected) => {
      const messages = await findRetainedWhatsAppMessages(owner, query);
      return messages.some(message => message.id === expected.id && message.provenance.eventHash === expected.eventHash && !message.redacted && !!message.text && (expected.kind === 'whatsapp'
        ? message.provenance.provider === 'whatsapp' && message.provenance.accountGeneration === expected.accountGeneration && !!message.advisoryId
        : message.provenance.provider === 'owner_supplied'));
    },
    identity: (owner, input) => eventIdentity(owner, input),
    actions: ownerActions(),
  };
}

export async function runWhatsAppMeetingBookingForOwner(request: MeetingBookingRequest): Promise<MeetingBookingResult> {
  try { return await runWhatsAppMeetingBooking(request, await createWhatsAppMeetingBookingDependencies()); }
  catch { return { status: 'failed', message: 'I could not access the required private connections to verify and schedule that meeting.' }; }
}
