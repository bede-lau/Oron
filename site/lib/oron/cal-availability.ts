import type { AssistantReply } from './format';
import { readBounded } from './public-page-watch';
import { addLocalDays, localDateTime, zonedTimeToUtc } from './schedule-time';

const REQUEST = /^(?:please\s+)?(?:(?:check|show|find|list)\s+(?:me\s+)?(?:the\s+)?(?:availability|(?:appointment|booking) availability|available (?:appointments|(?:appointment |booking )?(?:times|slots)))|(?:what|which)\s+(?:appointment |booking )?(?:times|slots)\s+are\s+available)\b/i;
const PUBLIC_PATH = /^\/([a-z0-9][a-z0-9_-]{0,63})\/([a-z0-9][a-z0-9_-]{0,63})\/?$/i;
const DAY = /\b(today|tomorrow|\d{4}-\d{2}-\d{2})\b/gi;
const ISO_START = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

type PublicAppointment = { url: string; username: string; slug: string; day: string; timeZone: string };
type Availability = { reply: AssistantReply; status: 'evidence_ready' | 'needs_input' | 'incomplete' };

function isoDay(value: string) {
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

export function calAvailabilityRequest(message: string, timeZone: string, now = Date.now()): PublicAppointment | { clarification: string } | null {
  const text = message.trim().replace(/[.!?]$/, '');
  if (!REQUEST.test(text) || !/\bcal\.com\b/i.test(text)) return null;
  const links = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  const needLink = { clarification: 'Send one public Cal.com appointment link like https://cal.com/username/appointment.' };
  if (links.length !== 1 || links[0].length > 200) return needLink;
  let url: URL;
  try { url = new URL(links[0]); } catch { return needLink; }
  const path = PUBLIC_PATH.exec(url.pathname);
  if (!path || url.origin !== 'https://cal.com' || url.username || url.password || url.search || url.hash || url.port) return needLink;
  const dates = text.replace(links[0], ' ').match(DAY) ?? [];
  const today = localDateTime(now, timeZone).date;
  const selection = dates.length === 1 ? dates[0].toLowerCase() : '';
  const day = selection === 'today' ? today : selection === 'tomorrow' ? addLocalDays(today, 1) : selection;
  if (!isoDay(day) || day < today) return { clarification: 'Which day should I check? Use today, tomorrow or one future date like 2026-12-01.' };
  return { url: `https://cal.com/${path[1]}/${path[2]}`, username: path[1], slug: path[2], day, timeZone };
}

export async function readCalAvailability(request: PublicAppointment | { clarification: string }, now = Date.now()): Promise<Availability> {
  const unable = (summary: string): Availability => ({ status: 'incomplete', reply: { summary, sections: [], sources: [], followUp: null } });
  if ('clarification' in request) return { status: 'needs_input', reply: { summary: request.clarification, sections: [], sources: [], followUp: null } };
  const { day, timeZone, username, slug } = request;
  const start = Math.max(now, zonedTimeToUtc(day, '00:00', timeZone));
  const end = zonedTimeToUtc(addLocalDays(day, 1), '00:00', timeZone);
  if (start >= end) return unable('That day has already ended in your time zone.');
  const url = new URL('https://api.cal.com/v2/slots');
  url.search = new URLSearchParams({ username, eventTypeSlug: slug, start: new Date(start).toISOString(), end: new Date(end).toISOString(), timeZone }).toString();
  const error = 'I couldn’t verify appointment times with Cal.com right now.';
  try {
    const response = await fetch(url.href, { method: 'GET', headers: { 'cal-api-version': '2024-09-04', Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(7500) });
    if (!response.ok) {
      await response.body?.cancel();
      return unable(response.status === 404 ? 'I couldn’t find a public appointment for that Cal.com link. Check the link and try again.' : error);
    }
    const result = JSON.parse(await readBounded(response, 160_000));
    if (result?.status !== 'success' || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) return unable(error);
    const starts: number[] = [];
    for (const [date, rows] of Object.entries(result.data)) {
      if (!isoDay(date) || !Array.isArray(rows) || rows.length > 512 - starts.length) return unable(error);
      for (const row of rows) {
        const value = row?.start;
        if (typeof value !== 'string' || !ISO_START.test(value) || !isoDay(value.slice(0, 10))) return unable(error);
        const at = Date.parse(value);
        if (!Number.isFinite(at)) return unable(error);
        starts.push(at);
      }
    }
    const slots = [...new Set(starts.filter(at => at >= start && at < end))].sort((a, b) => a - b);
    const format = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset' });
    const items = slots.slice(0, 8).map(at => format.format(at));
    const more = slots.length - items.length;
    if (more) items.push(`${more} more ${more === 1 ? 'time' : 'times'} on the booking page`);
    return {
      status: 'evidence_ready',
      reply: {
        summary: slots.length ? `Cal.com lists these available start times for ${day} (${timeZone}).` : `Cal.com lists no available times for ${day} (${timeZone}).`,
        sections: items.length ? [{ title: 'Available start times', items }] : [],
        sources: [{ title: 'Open the Cal.com booking page', url: request.url }],
        followUp: null,
      },
    };
  } catch {
    return unable(error);
  }
}
