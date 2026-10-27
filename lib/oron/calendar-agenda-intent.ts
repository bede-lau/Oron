import { addLocalDays, localDateTime, validTimeZone } from './schedule-time';

export type CalendarAgendaRequest = {
  /** First local day of the read. */
  date: string;
  /** Last local day (inclusive) of a bounded range; absent for a single day. */
  endDate?: string;
  timeZone: string;
  label: string;
  followUp: boolean;
  /** Exact configured calendar ids named by the owner; absent reads primary + selected. */
  calendarIds?: string[];
};
/** Longest agenda range one deterministic read may cover. */
export const MAX_AGENDA_RANGE_DAYS = 31;
export type CalendarAgendaClarification = {
  clarification: string;
  pending: CalendarAgendaPending;
};
/**
 * The original bounded request is retained while asking for exactly one
 * missing piece.  Never infer a replacement context from a bare reply.
 */
export type CalendarAgendaPending = {
  pending: true;
  request: string;
  prompt: string;
  missing: 'calendar' | 'timeZone' | 'date';
  date?: string;
  endDate?: string;
  timeZone?: string;
  calendarIds?: string[];
};
type PriorTurn = { role: string; calendarAgenda?: unknown };
type ParseOptions = { now: number; timeZone: string; priorTurns?: PriorTurn[]; calendars?: { id: string; name: string }[]; /** Set on the re-parse after an explicit zone/named-calendar override: prior scope/zone must not be inherited. */ noInherit?: boolean };

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DATE_TOKEN = /\b(?:today|tonight|tomorrow|tmr|(?:next\s+)?(?:sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+\d{4})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)\b/i;
const NOUN = "(?:calendar|schedule|agenda|events?|appointments?|meetings?|plans|diary|itinerary|work(?:ing)?\\s+week|week\\s+ahead)";
const QUESTION_LEAD = "(?:what(?:'s|’s|\\s+is|\\s+are)\\s+(?:on|in)|what(?:'s|’s|\\s+is)\\s+my|what\\s+(?:do\\s+i\\s+have|have\\s+i\\s+got|am\\s+i\\s+doing)|(?:do|did)\\s+i\\s+have\\s+(?:anything|something|any)|(?:is|are)\\s+there\\s+anything|anything\\s+(?:on|in)|show(?:\\s+me)?|list|check|look\\s+at)";
// Retrieval verbs ("return/get/pull my schedule") are admitted only with an owner-scoped noun phrase.
const RETRIEVE_LEAD = "(?:return|get|give(?:\\s+me)?|fetch|pull(?:\\s+up)?|read(?:\\s+me|\\s+out)?|grab|tell\\s+me|send(?:\\s+me)?|share|display|print|see|view|find|retrieve|bring\\s+up|summari[sz]e|recap|run\\s+(?:me\\s+)?through|go\\s+through|walk\\s+me\\s+through|remind\\s+me\\s+(?:of|about))";
const MODIFIER = "(?:google\\s+)?(?:full\\s+|whole\\s+|entire\\s+|work\\s+|daily\\s+|weekly\\s+|complete\\s+)?";
const DATED_PLURAL = "(?:events|appointments|meetings|plans)\\s+(?:for|on|this|next|today|tomorrow|tonight|\\w+day)";
const OWNER_NOUN = "(?:my\\s+" + MODIFIER + "(?:calendar|schedule|agenda|diary|itinerary|work(?:ing)?\\s+week|week\\s+ahead)|the\\s+(?:google\\s+)?calendar|my\\s+" + MODIFIER + DATED_PLURAL + "|(?:today(?:'s|’s)?|tomorrow(?:'s|’s)?|this\\s+week(?:'s|’s)?|next\\s+week(?:'s|’s)?|\\w+day(?:'s|’s)?)\\s+" + MODIFIER + "(?:calendar|schedule|agenda|diary|plans|events|appointments|meetings))";
const AGENDA_QUERY = new RegExp(
  `\\b${QUESTION_LEAD}\\b.{0,100}\\b(?:my\\s+)?(?:google\\s+)?${NOUN}\\b` +
  `|\\b${RETRIEVE_LEAD}\\b.{0,60}\\b${OWNER_NOUN}\\b` +
  `|\\b(?:calendar|schedule|agenda|diary)\\b.{0,100}\\b(?:what|events?|on\\s+\\w+day|for\\s+(?:today|tomorrow|tonight|\\w+day|this\\s+\\w+|next\\s+\\w+|the\\s+\\w+))\\b` +
  `|^(?:my\\s+)?(?:calendar|schedule|agenda|diary|plans|events?|appointments?)\\s+(?:for|on)\\b` +
  `|^(?:\\w+day|today|tomorrow|tonight)(?:'s|’s)?\\s+(?:calendar|schedule|agenda|plans|events|appointments)\\s*\\??$` +
  `|\\b(?:anything|something)\\s+(?:planned|scheduled|on|happening|booked)\\b.{0,40}\\b(?:today|tonight|tomorrow|tmr|this\\s+(?:evening|afternoon|morning|week|weekend)|\\w+day)\\b|\\bam\\s+i\\s+doing\\s+anything\\b|\\bwhat\\s+(?:do\\s+i\\s+have|have\\s+i\\s+got|am\\s+i\\s+doing)\\s+(?:on\\s+)?(?:today|tonight|tomorrow|tmr|this\\s+(?:evening|afternoon|morning|week|weekend)|(?:next\\s+)?\\w+day)\\b`, 'i');
const WRITE_REQUEST = /\b(?:book|create|add|invite|cancel|delete|reschedule|move|put\s+on|add\s+to)\b|\bsend\b(?!\s+me\s+(?:my|the|today|tomorrow|this|next))|\bschedule\s+(?:a|an|the|this|that|it|me|my|us)\b/i;
// A separate, wholly negated write clause only restricts an agenda read. Keep
// every other clause, including positive writes and negated reads, under the
// unchanged exclusion checks. Anchoring the entire suffix prevents a later
// positive instruction from being hidden by "do not create ...".
const NO_CHANGE_SUFFIX = /[.;!,]\s*(?:please\s+)?(?:do\s+not|don['’]t|never)\s+(?:(?:create|add|change|edit|delete|cancel|move|reschedule|book)\s+(?:or|and)\s+)*(?:create|add|change|edit|delete|cancel|move|reschedule|book)\s+(?:any\s+)?(?:events?|appointments?|meetings?|anything)\s*[.!]?\s*$/i;
const AVAILABILITY = /\b(?:free\s+(?:time|slot|slots|evening|evenings|day|days|window|windows|gap|gaps)?|availability|available|open\s+(?:slot|slots|time)|gaps?|slots?|when\s+(?:am|can|could|would)\s+i|do\s+i\s+have\s+(?:any\s+)?(?:time|room|space)|spare\s+time)\b/i;
// A negated, quoted, hypothetical or third-party mention is not an instruction to read the owner's calendar.
const NEGATION = /\b(?:don(?:'|’)?t|do\s+not|no\s+need\s+to|never|stop|without|rather\s+than|instead\s+of)\s+(?:\w+\s+){0,2}?(?:check(?:ing)?|read(?:ing)?|return(?:ing)?|show(?:ing)?|list(?:ing)?|look(?:ing)?|pull(?:ing)?|get(?:ting)?|giv(?:e|ing)|fetch(?:ing)?|tell(?:ing)?|open(?:ing)?)\b/i;
const HYPOTHETICAL = /\b(?:if\s+i\s+(?:asked|said|were\s+to|ask|say|wanted)|imagine|suppose|supposing|hypothetically|for\s+(?:example|instance)|e\.g\.|what\s+would\s+happen\s+if|would\s+you\s+be\s+able\s+to|could\s+you\s+in\s+theory)\b/i;
const THIRD_PARTY = /\b(?:his|her|their|someone(?:'s|’s)?|somebody(?:'s|’s)?|[A-Z][a-z]+(?:'s|’s))\s+(?:google\s+)?(?:calendar|schedule|agenda|diary|events?|appointments?|plans|meetings?)\b/;
const QUOTED_INSTRUCTION = /["“”][^"“”]{0,200}\b(?:calendar|schedule|agenda)\b[^"“”]{0,200}["“”]/i;
const RANGE_TOKEN = /\b(?:this\s+week|next\s+week|the\s+week|rest\s+of\s+(?:the|this)\s+week|(?:this\s+|next\s+|the\s+)?weekend|(?:this\s+|next\s+|the\s+)?work(?:ing)?\s+week|next\s+\w+\s+days|this\s+month|next\s+month|(?:from|between)\s+\S)/i;

// A shared/team calendar is not the owner's primary: name a connected calendar or clarify, never read silently.
const SHARED_CALENDAR = /\b(?:our|the\s+team(?:'s|’s)?|team|shared|company|office|group|family)\s+(?:google\s+)?(?:calendar|schedule|agenda|diary)\b/i;
const CITY_ZONES: Record<string, string> = { 'new york': 'America/New_York', 'nyc': 'America/New_York', 'london': 'Europe/London', 'paris': 'Europe/Paris', 'berlin': 'Europe/Berlin', 'madrid': 'Europe/Madrid', 'rome': 'Europe/Rome', 'dublin': 'Europe/Dublin', 'lisbon': 'Europe/Lisbon', 'amsterdam': 'Europe/Amsterdam', 'zurich': 'Europe/Zurich', 'stockholm': 'Europe/Stockholm', 'dubai': 'Asia/Dubai', 'mumbai': 'Asia/Kolkata', 'delhi': 'Asia/Kolkata', 'singapore': 'Asia/Singapore', 'hong kong': 'Asia/Hong_Kong', 'shanghai': 'Asia/Shanghai', 'beijing': 'Asia/Shanghai', 'tokyo': 'Asia/Tokyo', 'seoul': 'Asia/Seoul', 'sydney': 'Australia/Sydney', 'melbourne': 'Australia/Melbourne', 'auckland': 'Pacific/Auckland', 'los angeles': 'America/Los_Angeles', 'san francisco': 'America/Los_Angeles', 'seattle': 'America/Los_Angeles', 'denver': 'America/Denver', 'chicago': 'America/Chicago', 'toronto': 'America/Toronto', 'vancouver': 'America/Vancouver', 'mexico city': 'America/Mexico_City', 'sao paulo': 'America/Sao_Paulo', 'johannesburg': 'Africa/Johannesburg', 'lagos': 'Africa/Lagos', 'nairobi': 'Africa/Nairobi', 'cairo': 'Africa/Cairo', 'utc': 'UTC', 'gmt': 'UTC' };
const ZONE_PHRASE = /\bmy\s+(?!(?:google|full|whole|entire|work(?:ing)?|daily|weekly|complete|own|personal|primary|main|current|busy|free|next|this|last|today|tomorrow|tonight|weekend|week|month|day|evening|morning|afternoon|\w+day)\b)([A-Za-z][A-Za-z._/]*(?:\s+[A-Za-z][A-Za-z.]*)?)\s+(?:calendar|schedule|agenda|diary|time)\b/i;
/** "my Work calendar": a named configured calendar (generic words and day names excluded). */
const NAMED_CALENDAR = /\bmy\s+(?!(?:google|full|whole|entire|daily|weekly|complete|own|personal|primary|main|current|busy|free|next|this|last|today|tomorrow|tonight|weekend|week|month|day|evening|morning|afternoon|\w+day)\b)([A-Za-z][A-Za-z.&'’-]*(?:\s+[A-Za-z][A-Za-z.&'’-]*){0,2}?)\s+calendar\b/i;
export function namedCalendarScope(message: string, calendars: { id: string; name: string }[] | undefined): { calendarIds: string[]; name: string } | { unknown: string; names: string[] } | null {
  const match = NAMED_CALENDAR.exec(message);
  if (!match || !calendars) return null;
  const wanted = match[1].trim().toLowerCase().replace(/\s+/g, ' ');
  const configured = calendars.filter(item => typeof item.id === 'string' && item.id && typeof item.name === 'string' && item.name.trim());
  const exact = configured.filter(item => item.name.trim().toLowerCase() === wanted);
  const partial = exact.length ? exact : configured.filter(item => item.name.toLowerCase().split(/\s+/).includes(wanted) || item.name.toLowerCase().replace(/\s*calendar$/, '') === wanted);
  if (partial.length === 1) return { calendarIds: [partial[0].id], name: partial[0].name };
  // With no configured calendars a non-city name falls through to the zone path, which clarifies with zero reads.
  if (partial.length > 1 || (configured.length && !CITY_ZONES[wanted] && !wanted.includes('/'))) return { unknown: match[1].trim(), names: configured.map(item => item.name) };
  return null;
}
/** An explicit zone phrase ("my New York calendar"): a validated IANA zone, an unknown city, or none. */
export function explicitCalendarZone(message: string): { zone: string } | { unknown: string } | null {
  const match = ZONE_PHRASE.exec(message);
  if (!match) return null;
  const token = match[1].trim();
  // "my calendar agenda" names the ordinary calendar, not a city called Calendar.
  if (/^(?:calendar|schedule|agenda|diary)$/i.test(token)) return null;
  if (token.includes('/')) return validTimeZone(token) ? { zone: token } : { unknown: token };
  const city = token.toLowerCase().replace(/\s+/g, ' ');
  const zone = CITY_ZONES[city];
  if (zone && validTimeZone(zone)) return { zone };
  const iana = /\b([A-Z][A-Za-z_]+\/[A-Z][A-Za-z_]+)\b/.exec(message);
  if (iana && validTimeZone(iana[1])) return { zone: iana[1] };
  return { unknown: match[1].trim() };
}

const FOLLOW_UP_LEAD = /^(?:(?:and|ok|okay|what\s+about|how\s+about|also|same\s+for)\b|what\s+(?:time|day|else)\b)/i;
const AGENDA_DETAIL = /\b(?:what\s+(?:time|day|else)|when\s+(?:does|is)|(?:does|is)\s+(?:it|that|the\s+(?:event|meeting|appointment|standup))\s+(?:start|begin|end|finish)|(?:time|start|begin|end|finish)\b)/i;
// Date words alone do not make an arbitrary continuation a Calendar request.
const UNRELATED_CONTINUATION = /^(?:and\s+)?(?:email|weather|message|text|call|send|draft|search|find|book|create|add|remind)\b/i;
function excluded(message: string) {
  return WRITE_REQUEST.test(message.replace(NO_CHANGE_SUFFIX, '')) || AVAILABILITY.test(message) || NEGATION.test(message) || HYPOTHETICAL.test(message) || THIRD_PARTY.test(message) || QUOTED_INSTRUCTION.test(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}
function ordinalDay(value: string) { return Number(value.replace(/(?:st|nd|rd|th)$/i, '')); }
function monthIndex(value: string) {
  const lower = value.toLowerCase();
  return MONTHS.findIndex(month => month.startsWith(lower.slice(0, 3)));
}
function makeDate(year: number, month: number, day: number) {
  const date = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return validDate(date) ? date : null;
}
function previousAgenda(priorTurns: PriorTurn[] | undefined): CalendarAgendaRequest | null {
  for (let i = (priorTurns?.length || 0) - 1; i >= 0; i--) {
    const turn = priorTurns![i];
    if (turn.role !== 'assistant') continue;
    const value = turn.calendarAgenda;
    if (!isRecord(value) || typeof value.date !== 'string' || !validDate(value.date) || typeof value.timeZone !== 'string' || !validTimeZone(value.timeZone)) return null;
    const endDate = typeof value.endDate === 'string' && validDate(value.endDate) && value.endDate >= value.date ? value.endDate : undefined;
    const calendarIds = Array.isArray(value.calendarIds) && value.calendarIds.length && value.calendarIds.every(id => typeof id === 'string' && id.length <= 200) ? [...(value.calendarIds as string[])] : undefined;
    return { date: value.date, ...(endDate ? { endDate } : {}), ...(calendarIds ? { calendarIds } : {}), timeZone: value.timeZone, label: typeof value.label === 'string' ? value.label : value.date, followUp: false };
  }
  return null;
}
function pendingAgenda(priorTurns: PriorTurn[] | undefined): CalendarAgendaPending | null {
  for (let i = (priorTurns?.length || 0) - 1; i >= 0; i--) {
    const turn = priorTurns![i];
    if (turn.role !== 'assistant') continue;
    const value = turn.calendarAgenda;
    if (!isRecord(value) || value.pending !== true || typeof value.request !== 'string' || !value.request.trim()) return null;
    const missing = value.missing === 'calendar' || value.missing === 'timeZone' || value.missing === 'date' ? value.missing : 'date';
    const date = typeof value.date === 'string' && validDate(value.date) ? value.date : undefined;
    const endDate = typeof value.endDate === 'string' && date && validDate(value.endDate) && value.endDate >= date ? value.endDate : undefined;
    const timeZone = typeof value.timeZone === 'string' && validTimeZone(value.timeZone) ? value.timeZone : undefined;
    const calendarIds = Array.isArray(value.calendarIds) && value.calendarIds.length && value.calendarIds.every(id => typeof id === 'string' && id.length <= 200) ? [...(value.calendarIds as string[])] : undefined;
    const prompt = typeof value.prompt === 'string' && value.prompt.trim() ? value.prompt : missing === 'calendar' ? 'Which calendar should I check?' : missing === 'timeZone' ? 'Which city or time zone should I use?' : 'Which date should I check?';
    return { pending: true, request: value.request, prompt, missing, ...(date ? { date } : {}), ...(endDate ? { endDate } : {}), ...(timeZone ? { timeZone } : {}), ...(calendarIds ? { calendarIds } : {}) };
  }
  return null;
}
function dateFromText(text: string, today: string): { date: string | null; mismatch?: string } {
  const lower = text.toLowerCase();
  if (/\b(?:today|tonight)\b/.test(lower)) return { date: today };
  if (/\b(?:tomorrow|tmr)\b/.test(lower)) return { date: addLocalDays(today, 1) };

  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) return { date: makeDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) };

  const monthFirst = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2}(?:st|nd|rd|th)?)(?:,?\s+(\d{4}))?\b/i.exec(text);
  const dayFirst = /\b(\d{1,2}(?:st|nd|rd|th)?)\s+(?:of\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/i.exec(text);
  const explicit = monthFirst || dayFirst;
  if (explicit) {
    const monthText = monthFirst ? explicit[1] : explicit[2];
    const dayText = monthFirst ? explicit[2] : explicit[1];
    const yearText = explicit[3];
    const year = yearText ? Number(yearText) : Number(today.slice(0, 4));
    const month = monthIndex(monthText), day = ordinalDay(dayText);
    const date = makeDate(year, month, day);
    if (!date) return { date: null };
    const weekdayMatch = /\b(sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)\b/i.exec(text);
    if (weekdayMatch) {
      const weekday = WEEKDAYS.findIndex(name => name.startsWith(weekdayMatch[1].slice(0, 3).toLowerCase()));
      if (new Date(`${date}T00:00:00Z`).getUTCDay() !== weekday) return { date: null, mismatch: weekdayMatch[0] };
    }
    return { date };
  }

  const weekdayMatch = /\b(next\s+)?(sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)\b/i.exec(text);
  if (!weekdayMatch) return { date: null };
  const desired = WEEKDAYS.findIndex(name => name.startsWith(weekdayMatch[2].slice(0, 3).toLowerCase()));
  const todayIndex = new Date(`${today}T00:00:00Z`).getUTCDay();
  let offset = (desired - todayIndex + 7) % 7;
  if (weekdayMatch[1]) offset += 7;
  return { date: addLocalDays(today, offset) };
}

type RangeParse = { startDate: string; endDate: string; label: string } | { problem: string } | null;
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fourteen: 14, thirty: 30 };
function daysBetween(start: string, end: string) { return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000); }
function weekdayIndex(date: string) { return new Date(`${date}T00:00:00Z`).getUTCDay(); }
/** Monday of the local week containing `date`. */
function mondayOf(date: string) { return addLocalDays(date, -((weekdayIndex(date) + 6) % 7)); }
function shortLabel(date: string, today: string) { return calendarDayLabel(date, today); }
function rangeLabel(phrase: string, start: string, end: string, today: string) { return `${phrase} (${shortLabel(start, today)} – ${shortLabel(end, today)})`; }
/** One bounded local date range in a message; never longer than MAX_AGENDA_RANGE_DAYS. */
export function parseCalendarRange(message: string, now: number, timeZone: string): RangeParse {
  const zone = validTimeZone(timeZone) ? timeZone : 'Europe/London';
  const today = localDateTime(now, zone).date;
  const text = message.toLowerCase();
  const bounded = (phrase: string, start: string, end: string): RangeParse => {
    if (end < start) return { problem: `“${phrase}” ends before it starts. Which dates should I check?` };
    if (daysBetween(start, end) + 1 > MAX_AGENDA_RANGE_DAYS) return { problem: `That’s more than ${MAX_AGENDA_RANGE_DAYS} days. Which dates should I check?` };
    return { startDate: start, endDate: end, label: rangeLabel(phrase, start, end, today) };
  };
  const explicit = new RegExp(`\\b(?:from\\s+|between\\s+)?(${DATE_TOKEN.source})\\s*(?:to|through|thru|until|till|and|[-–])\\s*(${DATE_TOKEN.source})`, 'i').exec(message);
  if (explicit) {
    const first = dateFromText(explicit[1], today);
    if (first.mismatch || !first.date) return { problem: `I couldn’t read “${explicit[1]}”. Which dates should I check?` };
    const second = dateFromText(explicit[2], first.date);
    if (second.mismatch || !second.date) return { problem: `I couldn’t read “${explicit[2]}”. Which dates should I check?` };
    return bounded(`${explicit[1]} to ${explicit[2]}`, first.date, second.date);
  }
  const nextDays = /\bnext\s+(\d{1,3}|[a-z]+)\s+days\b/.exec(text);
  if (nextDays) {
    const count = /^\d+$/.test(nextDays[1]) ? Number(nextDays[1]) : NUMBER_WORDS[nextDays[1]];
    if (!count || count < 1) return { problem: `I couldn’t read “${nextDays[0]}”. How many days should I check?` };
    return bounded(nextDays[0], today, addLocalDays(today, count - 1));
  }
  const monday = mondayOf(today), sunday = addLocalDays(monday, 6);
  if (/\bnext\s+week\b/.test(text) && !/\b(?:sun|mon|tue|wed|thu|fri|sat)\w*\s+next\s+week|next\s+week(?:'s|’s)?\s+(?:on\s+)?(?:sun|mon|tue|wed|thu|fri|sat)/.test(text)) return bounded('next week', addLocalDays(monday, 7), addLocalDays(sunday, 7));
  if (/\b(?:rest\s+of\s+(?:the|this)\s+week|this\s+week|the\s+week\s+ahead|the\s+coming\s+week)\b/.test(text) && !/\b(?:sun|mon|tue|wed|thu|fri|sat)\w*\b/.test(text)) return bounded(/rest\s+of/.test(text) ? 'the rest of this week' : 'this week', today, sunday);
  const weekend = /\b(this\s+|next\s+|the\s+)?weekend\b/.exec(text);
  if (weekend) {
    const saturday = addLocalDays(monday, 5);
    if (/next/.test(weekend[1] || '')) return bounded('next weekend', addLocalDays(saturday, 7), addLocalDays(saturday, 8));
    const start = today > saturday ? today : saturday;
    return bounded('this weekend', start, addLocalDays(saturday, 1));
  }
  const workWeek = /\b(this\s+|next\s+|the\s+)?work(?:ing)?\s+week\b/.exec(text);
  if (workWeek) {
    const friday = addLocalDays(monday, 4);
    if (/next/.test(workWeek[1] || '') || today > friday) return bounded('next work week', addLocalDays(monday, 7), addLocalDays(friday, 7));
    return bounded('this work week', today, friday);
  }
  if (/\bnext\s+month\b/.test(text)) {
    const [year, month] = today.split('-').map(Number);
    const first = makeDate(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1)!;
    const last = addLocalDays(makeDate(month >= 11 ? year + 1 : year, (month + 1) % 12, 1)!, -1);
    return bounded('next month', first, last);
  }
  if (/\b(?:this\s+month|rest\s+of\s+(?:the|this)\s+month)\b/.test(text)) {
    const [year, month] = today.split('-').map(Number);
    const last = addLocalDays(makeDate(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1)!, -1);
    return bounded('this month', today, last);
  }
  return null;
}

export function looksLikeCalendarAgendaRequest(message: string): boolean {
  if (typeof message !== 'string' || message.length > 600 || /[\r\n]/.test(message)) return false;
  if (excluded(message)) return false;
  return AGENDA_QUERY.test(message);
}

/**
 * Typed deterministic decision: a standalone owner agenda read with an explicit
 * day, bounded range, or a safe missing-detail clarification. This is the
 * high-confidence fallback a model route cannot suppress; it still only
 * authorizes a bounded read-only Calendar read after parsing a scope.
 */
export function isHighConfidenceCalendarRead(message: string): boolean {
  if (typeof message !== 'string' || message.length > 300) return false;
  if (!looksLikeCalendarAgendaRequest(message)) return false;
  if (!/\b(?:my|our|i)\b/i.test(message) && !/^(?:what(?:'s|’s|\s+is)\s+on\s+(?:the\s+)?(?:calendar|schedule|agenda)|(?:calendar|schedule|agenda|diary)\s+for\b)/i.test(message.trim())) return false;
  return true;
}

function pendingContext(request: string, missing: CalendarAgendaPending['missing'], prompt: string, options: ParseOptions, known: Partial<CalendarAgendaPending> = {}): CalendarAgendaClarification {
  const timeZone = known.timeZone || (missing === 'timeZone' ? undefined : validTimeZone(options.timeZone) ? options.timeZone : 'Europe/London');
  const parseZone = timeZone || (validTimeZone(options.timeZone) ? options.timeZone : 'Europe/London');
  let date = known.date, endDate = known.endDate;
  if (!date) {
    const range = parseCalendarRange(request, options.now, parseZone);
    if (range && !('problem' in range)) { date = range.startDate; endDate = range.endDate; }
    else {
      const parsed = dateFromText(request, localDateTime(options.now, parseZone).date);
      if (parsed.date) date = parsed.date;
    }
  }
  return { clarification: prompt, pending: { pending: true, request, prompt, missing, ...(date ? { date } : {}), ...(endDate ? { endDate } : {}), ...(timeZone ? { timeZone } : {}), ...(known.calendarIds?.length ? { calendarIds: [...known.calendarIds] } : {}) } };
}

function repeatPending(pending: CalendarAgendaPending): CalendarAgendaClarification {
  return { clarification: pending.prompt, pending };
}

function isAgendaFollowUpShape(message: string): boolean {
  const text = message.trim();
  if (!FOLLOW_UP_LEAD.test(text) || UNRELATED_CONTINUATION.test(text)) return false;
  return DATE_TOKEN.test(text) || RANGE_TOKEN.test(text) || AGENDA_DETAIL.test(text);
}

function pendingAnswerCandidate(message: string, pending: CalendarAgendaPending): boolean {
  const text = message.trim();
  if (!text || text.length > 80 || UNRELATED_CONTINUATION.test(text) || /[\r\n]/.test(text)) return false;
  if (pending.missing === 'date') return DATE_TOKEN.test(text) || RANGE_TOKEN.test(text);
  if (pending.missing === 'calendar') return /^[\p{L}\p{N}][\p{L}\p{N}.&'’-]*(?:\s+[\p{L}\p{N}.&'’-]+){0,2}$/u.test(text);
  return /^(?:[A-Za-z_]+\/[A-Za-z_]+|[A-Za-z][A-Za-z. ]{0,48})$/.test(text);
}

function pendingCalendarAnswer(message: string, calendars: ParseOptions['calendars']): { id?: string; name?: string } | null {
  const wanted = message.trim().toLowerCase().replace(/\s+/g, ' ');
  if (/^(?:my|primary)(?: calendar)?$/.test(wanted)) return {};
  const matches = (calendars || []).filter(item => {
    const name = item.name.trim().toLowerCase().replace(/\s+/g, ' ');
    return name === wanted || name.replace(/\s+calendar$/, '') === wanted;
  });
  return matches.length === 1 ? { id: matches[0].id, name: matches[0].name } : null;
}

function pendingZoneAnswer(message: string): string | null {
  const text = message.trim();
  if (validTimeZone(text)) return text;
  const zone = CITY_ZONES[String(text).toLowerCase().replace(/\s+/g, ' ')];
  return zone && validTimeZone(zone) ? zone : null;
}

function pendingScopeStillEligible(pending: CalendarAgendaPending, calendars: ParseOptions['calendars']): boolean {
  if (!pending.calendarIds?.length) return true;
  const configured = new Set((calendars || []).map(item => item.id));
  return pending.calendarIds.every(id => configured.has(id));
}

function resolvePendingAgenda(message: string, pending: CalendarAgendaPending, options: ParseOptions): CalendarAgendaRequest | CalendarAgendaClarification | null {
  if (!pendingScopeStillEligible(pending, options.calendars)) {
    return pendingContext(pending.request, 'calendar', 'That calendar is no longer connected. Which calendar should I check?', options, { timeZone: pending.timeZone });
  }
  if (!pendingAnswerCandidate(message, pending)) return null;
  let reconstructed = pending.request;
  if (pending.missing === 'calendar') {
    const answer = pendingCalendarAnswer(message, options.calendars);
    if (!answer) return repeatPending(pending);
    const calendarPhrase = answer.name ? `my ${/\s+calendar$/i.test(answer.name) ? answer.name : `${answer.name} calendar`}` : 'my calendar';
    reconstructed = pending.request.replace(NAMED_CALENDAR, calendarPhrase);
  } else if (pending.missing === 'timeZone') {
    const zone = pendingZoneAnswer(message);
    if (!zone) return repeatPending(pending);
    reconstructed = pending.request.replace(ZONE_PHRASE, `my ${message.trim()} calendar`);
    if (reconstructed === pending.request) return repeatPending(pending);
  } else {
    reconstructed = `${pending.request.replace(/\?\s*$/, '')} ${message.trim()}`;
  }
  const parsed = parseCalendarAgendaRequest(reconstructed, { ...options, priorTurns: undefined, noInherit: true });
  return parsed && !('clarification' in parsed) ? { ...parsed, followUp: true } : repeatPending(pending);
}

/** Parse one read-only agenda date; retain bounded clarification context for a precise short reply. */
export function parseCalendarAgendaRequest(message: string, options: ParseOptions): CalendarAgendaRequest | CalendarAgendaClarification | null {
  // The full exclusion policy (write, availability, negation, hypothetical, quoted, third-party) applies before any admission, standalone or contextual.
  if (typeof message !== 'string' || message.length > 600 || /[\r\n]/.test(message) || excluded(message)) return null;
  const text = message.trim();
  const standalone = looksLikeCalendarAgendaRequest(text);
  const prior = previousAgenda(options.priorTurns);
  const pending = pendingAgenda(options.priorTurns);
  if (!standalone && pending) {
    const resolved = resolvePendingAgenda(text, pending, options);
    if (resolved) return resolved;
    if (pendingAnswerCandidate(text, pending)) return repeatPending(pending);
    return null;
  }
  const followUp = !standalone && (!!prior && text.length <= 120 && isAgendaFollowUpShape(text));
  if (!standalone && !followUp) return null;
  // A genuine follow-up keeps the prior validated zone and named scope unless this message explicitly overrides them.
  const inherit = followUp && prior && !options.noInherit && !namedCalendarScope(text, options.calendars) && !explicitCalendarZone(text) ? prior : null;
  const timeZone = inherit ? inherit.timeZone : validTimeZone(options.timeZone) ? options.timeZone : 'Europe/London';
  const today = localDateTime(options.now, timeZone).date;
  if (inherit?.calendarIds && options.calendars) {
    // Re-validate the inherited scope against the currently configured calendars; a removed calendar clarifies with zero reads.
    const configured = new Set(options.calendars.map(item => item.id));
    if (!inherit.calendarIds.every(id => configured.has(id))) return pendingContext(text, 'calendar', 'That calendar is no longer connected. Which calendar should I check?', options, { timeZone: inherit.timeZone });
  }
  const scope = inherit?.calendarIds ? { calendarIds: [...inherit.calendarIds] } : {};
  // A named calendar resolves to exactly one configured calendar, or asks (zero reads); a city/IANA name is a zone.
  // An exact configured name ("my Team calendar") wins over the generic shared-calendar clarification.
  const named = namedCalendarScope(text, options.calendars);
  if (!(named && 'calendarIds' in named) && SHARED_CALENDAR.test(text)) return pendingContext(text, 'calendar', 'Which connected calendar should I check? Name it, or say “my calendar”.', options, { timeZone });
  if (named && 'unknown' in named) return pendingContext(text, 'calendar', named.names.length ? `Which calendar should I check: ${named.names.slice(0, 6).join(', ')} or “my calendar”?` : `I don’t have a calendar called “${named.unknown}”. Say “my calendar” or name a connected one.`, options, { timeZone });
  if (named) {
    const scoped = text.replace(NAMED_CALENDAR, 'my calendar');
    if (scoped === text || namedCalendarScope(scoped, options.calendars)) return pendingContext(text, 'calendar', 'Which calendar should I check? Name one, or say “my calendar”.', options, { timeZone });
    const inner = parseCalendarAgendaRequest(scoped, { ...options, calendars: undefined, noInherit: true });
    if (inner && !('clarification' in inner)) return { ...inner, calendarIds: named.calendarIds };
    return inner && 'clarification' in inner ? pendingContext(text, inner.pending.missing, inner.clarification, options, { timeZone, calendarIds: named.calendarIds, date: inner.pending.date, endDate: inner.pending.endDate }) : inner;
  }
  const explicitZone = explicitCalendarZone(text);
  if (explicitZone && 'unknown' in explicitZone) return pendingContext(text, 'timeZone', `I don’t know which time zone “${explicitZone.unknown}” is. Which city or time zone should I use?`, options);
  if (explicitZone) {
    const normalized = text.replace(ZONE_PHRASE, 'my calendar');
    if (normalized === text || explicitCalendarZone(normalized)) return pendingContext(text, 'timeZone', 'Which time zone should I use? Name one city or zone.', options);
    const inner = parseCalendarAgendaRequest(normalized, { ...options, timeZone: explicitZone.zone, calendars: undefined, noInherit: true });
    if (inner && !('clarification' in inner)) return inner;
    return inner && 'clarification' in inner ? pendingContext(text, inner.pending.missing, inner.clarification, options, { timeZone: explicitZone.zone, calendarIds: inner.pending.calendarIds, date: inner.pending.date, endDate: inner.pending.endDate }) : inner;
  }
  const range = parseCalendarRange(text, options.now, timeZone);
  if (range && 'problem' in range) return pendingContext(text, 'date', range.problem, options, { timeZone, ...scope });
  if (range) return { date: range.startDate, endDate: range.endDate, timeZone, label: range.label, followUp, ...scope };
  const parsed = dateFromText(text, today);
  if (parsed.mismatch) return pendingContext(text, 'date', `I can’t match ${parsed.mismatch} with that date. Which one should I check?`, options, { timeZone, ...scope });
  if (!parsed.date && followUp && prior && !DATE_TOKEN.test(text)) return { ...prior, followUp: true };
  if (!parsed.date) return pendingContext(text, 'date', 'Which date should I check?', options, { timeZone, ...scope });
  // "Monday next week" is one day inside that week, not the whole week.
  const date = /\bnext\s+week\b/i.test(text) && !/\bnext\s+(?:sun|mon|tue|wed|thu|fri|sat)/i.test(text) ? addLocalDays(mondayOf(today), 7 + (weekdayIndex(parsed.date) + 6) % 7) : parsed.date;
  return { date, timeZone, label: calendarDayLabel(date, today), followUp, ...scope };
}

/** A short follow-up ("and what time…") to the newest saved agenda answer; a non-agenda assistant turn is a boundary. */
export function isCalendarAgendaFollowUp(message: string, priorTurns: PriorTurn[] | undefined): boolean {
  if (typeof message !== 'string' || message.length > 120 || /[\r\n]/.test(message) || excluded(message)) return false;
  const text = message.trim();
  if (looksLikeCalendarAgendaRequest(text)) return false;
  const prior = previousAgenda(priorTurns);
  const pending = pendingAgenda(priorTurns);
  return !!(pending && pendingAnswerCandidate(text, pending)) || (!!prior && isAgendaFollowUpShape(text));
}

export function calendarDayLabel(date: string, today: string) {
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()].slice(0, 3);
  const [year, month, day] = date.split('-').map(Number);
  return `${weekday[0].toUpperCase()}${weekday.slice(1)} ${day} ${MONTHS[month - 1].slice(0, 3)[0].toUpperCase()}${MONTHS[month - 1].slice(0, 3).slice(1)}${year !== Number(today.slice(0, 4)) ? ` ${year}` : ''}`;
}

/** One explicit local day in a message, without deciding what the message asks for. */
export function parseCalendarDay(message: string, now: number, timeZone: string): { date: string; label: string } | { mismatch: string } | null {
  const zone = validTimeZone(timeZone) ? timeZone : 'Europe/London';
  const today = localDateTime(now, zone).date;
  const parsed = dateFromText(message, today);
  if (parsed.mismatch) return { mismatch: parsed.mismatch };
  return parsed.date ? { date: parsed.date, label: calendarDayLabel(parsed.date, today) } : null;
}
export const hasCalendarDateToken = (message: string) => DATE_TOKEN.test(message);
