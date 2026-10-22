import { addLocalDays, localDateTime, validTimeZone } from './schedule-time';

export type CalendarAgendaRequest = {
  date: string;
  timeZone: string;
  label: string;
  followUp: boolean;
};
export type CalendarAgendaClarification = {
  clarification: string;
  pending: { pending: true; request: string };
};
type PriorTurn = { role: string; calendarAgenda?: unknown };
type ParseOptions = { now: number; timeZone: string; priorTurns?: PriorTurn[] };

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DATE_TOKEN = /\b(?:today|tonight|tomorrow|tmr|(?:next\s+)?(?:sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+\d{4})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)\b/i;
const AGENDA_QUERY = /\b(?:what(?:'s|\s+is)\s+(?:on|in)|what\s+do\s+i\s+have|show(?:\s+me)?|list|check|look\s+at)\b.{0,100}\b(?:my\s+)?(?:google\s+)?(?:calendar|schedule|agenda|events?)\b|\b(?:calendar|schedule|agenda)\b.{0,100}\b(?:what|events?|on\s+\w+day)\b/i;
const WRITE_REQUEST = /\b(?:book|create|add|invite|send|cancel|delete|reschedule|move|put\s+on|add\s+to)\b|\bschedule\s+(?:a|an|the|this|that|it|me|my|us)\b/i;
const AVAILABILITY = /\b(?:free\s+(?:time|slot|slots|evening|evenings|day|days|window|windows|gap|gaps)?|availability|available|open\s+(?:slot|slots|time)|gaps?|slots?|when\s+(?:am|can|could|would)\s+i|do\s+i\s+have\s+(?:any\s+)?(?:time|room|space)|spare\s+time)\b/i;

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
    return { date: value.date, timeZone: value.timeZone, label: typeof value.label === 'string' ? value.label : value.date, followUp: false };
  }
  return null;
}
function hasPendingAgenda(priorTurns: PriorTurn[] | undefined) {
  for (let i = (priorTurns?.length || 0) - 1; i >= 0; i--) {
    const turn = priorTurns![i];
    if (turn.role !== 'assistant') continue;
    return isRecord(turn.calendarAgenda) && turn.calendarAgenda.pending === true;
  }
  return false;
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

export function looksLikeCalendarAgendaRequest(message: string): boolean {
  if (typeof message !== 'string' || message.length > 600 || /[\r\n]/.test(message)) return false;
  if (WRITE_REQUEST.test(message) || AVAILABILITY.test(message)) return false;
  return AGENDA_QUERY.test(message);
}

/** Parse one read-only agenda date; store only the date and zone for a precise short follow-up. */
export function parseCalendarAgendaRequest(message: string, options: ParseOptions): CalendarAgendaRequest | CalendarAgendaClarification | null {
  if (typeof message !== 'string' || message.length > 600 || /[\r\n]/.test(message) || WRITE_REQUEST.test(message) || AVAILABILITY.test(message)) return null;
  const text = message.trim();
  const timeZone = validTimeZone(options.timeZone) ? options.timeZone : 'Europe/London';
  const today = localDateTime(options.now, timeZone).date;
  const standalone = looksLikeCalendarAgendaRequest(text);
  const prior = previousAgenda(options.priorTurns);
  const pending = hasPendingAgenda(options.priorTurns);
  const followUp = !standalone && (pending || (!!prior && text.length <= 120 && /^(?:(?:and|ok|okay|what\s+about|how\s+about|also|same\s+for)\b|what\s+(?:time|day|else)\b)/i.test(text)));
  if (!standalone && !followUp) return null;
  const parsed = dateFromText(text, today);
  if (parsed.mismatch) return { clarification: `I can’t match ${parsed.mismatch} with that date. Which one should I check?`, pending: { pending: true, request: text } };
  if (!parsed.date && followUp && prior && !DATE_TOKEN.test(text)) return { ...prior, followUp: true };
  if (!parsed.date) return { clarification: `Which date should I check?`, pending: { pending: true, request: text } };
  const date = parsed.date;
  return { date, timeZone, label: calendarDayLabel(date, today), followUp };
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
