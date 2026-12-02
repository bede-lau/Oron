import type { CommitmentDocumentSource } from './commitment-document-contract';

import type { GmailCommitmentSource } from './gmail-commitment-source';
import { addLocalDays, localDateTime, validClockTime, validTimeZone, zonedTimeToUtc } from './schedule-time';
import { parseCalendarDay, parseCalendarRange } from './calendar-agenda-intent';
import { redactCredentials } from './credential-guard';

export type CommitmentProposal = {
  id: string;
  title: string;
  person: string | null;
  deadline: string | null;
  timeZone: string;
  reminder: { date: string; time: string; at: number } | null;
  pendingReminderDate?: string;
  matchingContacts?: {connectionId:string; choices:{name:string;url:string}[]};
  selectedContact?: {connectionId:string; name:string; url:string; typedPerson:string};
  gmailSource?: GmailCommitmentSource;
  documentSource?: CommitmentDocumentSource;
  expiresAt: number;
};

const CAPTURE = /^(?:please\s+)?(?:capture|track|save|log|record) (?:a |an |this |my )?(?:unfinished )?commitment\s*[:–-]\s*/i;
const CONFIRM = /^confirm commitment[.!]?$/i;
export const isCommitmentConfirmation = (message: string) => CONFIRM.test(message.trim());
const CANCEL = /^cancel commitment[.!]?$/i;
const DAY = /^(?:today|tomorrow|\d{4}-\d{2}-\d{2})$/i;
const DEADLINE = /\s+(?:by|due(?: on)?)\s+([^.!?\n]+)[.!?]?$/i;
const PERSON = /(?:[.!?;]\s*|\n)person:\s*([^.!?;\n]+)[.!?]?$/i;
const REMINDER = /(?:[.!?;]\s*|\n)remind me\s+([^.!?;\n]+)[.!?]?$/i;
const SPOKEN_REMINDER = /^(?:please\s+)?remind me to\s+([^\n]+?)\s+((?:today|tomorrow|\d{4}-\d{2}-\d{2})(?:\s+at\s+[^\n]+)?)$/i;
const REMINDER_DAY_AND_TIME = /^(today|tomorrow|\d{4}-\d{2}-\d{2})(?:\s+at\s+(.+))?$/i;
const RECURRING = /\b(?:every|each)\s+(?:\d+\s+)?(?:days?|weeks?|months?|years?|hours?|minutes?|weekdays?|weekends?|mornings?|evenings?|afternoons?|nights?|sundays?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?)\b|\b(?:daily|weekly|monthly|annually|hourly)(?:\s*$|\s+(?:starting|from|until|through|at|by)\b)/i;
const PERSON_IN_TASK = /\b(?:to|with)\s+(\p{Lu}[\p{L}'’\-]*(?:\s+\p{Lu}[\p{L}'’\-]*){0,2})$|^(?:ask|call|contact|email|message|tell|text)\s+(\p{Lu}[\p{L}'’\-]*(?:\s+\p{Lu}[\p{L}'’\-]*){0,2})(?=\s+(?:about|for|to)\b|$)/u;
const FORMAT = 'Try “Capture a commitment: Send the slides to Maya by tomorrow. Person: Maya. Remind me today at 18:30.” Dates can be today, tomorrow or YYYY-MM-DD.';

type Transition =
  | { kind: 'reply'; summary: string; draft?: CommitmentProposal; closed?: boolean }
  | { kind: 'confirm'; draft: CommitmentProposal };

function resolveDate(text: string, today: string): string | null {
  const value = text.trim().toLowerCase();
  if (!DAY.test(value)) return null;
  if (value === 'today') return today;
  if (value === 'tomorrow') return addLocalDays(today, 1);
  const parsed = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? value : null;
}

export function reviewCommitment(draft: CommitmentProposal, telegramReady: boolean): string {
  if (draft.matchingContacts) {
    const choices = draft.matchingContacts.choices.map((contact,i)=>(i+1)+'. '+contact.name+' · '+contact.url);
    return ['Which saved contact do you mean by “'+draft.person+'”?', ...choices, 'Reply “use contact 1”, “use typed name”, or “cancel commitment”.'].join('\n\n');
  }
  if (draft.pendingReminderDate) {
    return `What time should I remind you on ${draft.pendingReminderDate} (${draft.timeZone}) to ${draft.title}? Try “17:30” or “5:30 pm”. Nothing has been saved.`;
  }
  const items = [
    'Here’s the commitment to review.',
    `Task: ${draft.title}`,
    `Person: ${draft.person ?? 'Not specified'}`,
    `Deadline: ${draft.deadline ? `${draft.deadline} (${draft.timeZone})` : 'Not specified'}`,
    draft.reminder
      ? `Reminder: ${draft.reminder.date} at ${draft.reminder.time} (${draft.timeZone})${telegramReady ? ' · paired Telegram' : ' · Telegram isn’t paired yet'}`
      : 'Reminder: None',
    'Nothing has been saved. Reply “confirm commitment” to save, “cancel commitment” to discard, or send a revised capture request.',
  ];
  return items.join('\n\n');
}

export function exactReminderTime(date:string,time:string,timeZone:string,now:number):number|string {
  const at = zonedTimeToUtc(date, time, timeZone);
  const matches = (timestamp: number) => {
    const local = localDateTime(timestamp, timeZone);
    return local.date === date && local.time === time;
  };
  if (!matches(at) || [-120, -60, -30, 30, 60, 120].some(minutes => matches(at + minutes * 60_000))) {
    return 'That clock time is affected by a time change. Choose another reminder time.';
  }
  if (at <= now) return 'That reminder time has passed. Choose a future reminder time.';
  return at;
}

function setReminder(draft: CommitmentProposal,date:string,time:string,now:number):CommitmentProposal|string {
  const at=exactReminderTime(date,time,draft.timeZone,now);
  return typeof at==='string'?at:{...draft,reminder:{date,time,at},pendingReminderDate:undefined};
}

function reminderClock(text: string): string | null {
  if (validClockTime(text)) return text;
  const match = /^(?:at\s+)?(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(am|pm)$/i.exec(text);
  if (!match) return null;
  const hour = Number(match[1]) % 12 + (match[3].toLowerCase() === 'pm' ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${match[2] ?? '00'}`;
}

type CaptureOptions = { timeZone?: string; telegramReady: boolean; now?: number; detached?: boolean };

/** The router selects the command. Only literal fields from this owner turn can enter the review. */
export function commitmentFromModel(message: string, fields: Record<string, unknown>, options: CaptureOptions): Transition {
  const question = (summary: string): Transition => ({ kind: 'reply', summary });
  const local = message.normalize('NFC').toLowerCase();
  const literal = (input: unknown, limit: number) => {
    if (typeof input !== 'string') return null;
    const value = input.trim();
    return value.length > 0 && value.length <= limit && !/[\r\n]/.test(value)
      && value === redactCredentials(value) && local.includes(value.normalize('NFC').toLowerCase()) ? value : null;
  };
  const title = literal(fields.task, 240);
  if (!title || redactCredentials(message) !== message) return question('What should I remember?');
  if (RECURRING.test(message)) return question('I can set a one-off reminder for this. Which day works?');
  const person = literal(fields.person, 100);
  if (fields.person != null && !person) return question('Who is this for?');
  const zone = literal(fields.timeZone, 80);
  if (fields.timeZone != null && !validTimeZone(zone)) return question('Which time zone should I use?');
  const timeZone = validTimeZone(zone) ? zone : validTimeZone(options.timeZone) ? options.timeZone : 'Europe/London';
  const now = options.now ?? Date.now();
  const today = localDateTime(now, timeZone).date;
  const day = (value: unknown) => {
    const phrase = literal(value, 60);
    if (!phrase || /\bor\b/i.test(phrase) || parseCalendarRange(phrase, now, timeZone)) return null;
    const parsed = parseCalendarDay(phrase, now, timeZone);
    return parsed && 'date' in parsed ? parsed.date : null;
  };
  const deadline = day(fields.deadlineDay);
  if (fields.deadlineDay != null && (!deadline || deadline < today)) return question('Which day is the deadline?');
  let draft: CommitmentProposal = { id: crypto.randomUUID(), title, person, deadline, timeZone, reminder: null, expiresAt: now + 15 * 60_000 };
  if (fields.reminderRequested === true) {
    const date = day(fields.reminderDay);
    if (!date || date < today) return question('Which day should I remind you?');
    const time = reminderClock(literal(fields.reminderTime, 25) ?? '');
    if (!time) draft = { ...draft, pendingReminderDate: date };
    else {
      const scheduled = setReminder(draft, date, time, now);
      if (typeof scheduled === 'string') return question(scheduled);
      draft = scheduled;
    }
  }
  return { kind: 'reply', summary: reviewCommitment(draft, options.telegramReady), draft };
}

function parseCommitment(raw: string, defaultZone: string, now: number, naturalReminder?: string): CommitmentProposal | string {
  let text = raw.replace(CAPTURE, '').trim();
  if (!text || text.length > 650) return FORMAT;
  const reminderMatch = REMINDER.exec(text);
  if (reminderMatch) text = text.slice(0, reminderMatch.index).trim();
  const personMatch = PERSON.exec(text);
  if (personMatch) text = text.slice(0, personMatch.index).trim();
  const deadlineMatch = DEADLINE.exec(text);
  let timeZone = defaultZone;
  const reminderText = (naturalReminder ?? reminderMatch?.[1])?.trim();
  const explicitZone = reminderText?.match(/\s+(UTC|[A-Za-z_]+(?:\/[A-Za-z_+-]+)+)$/)?.[1];
  if (explicitZone) {
    if (!validTimeZone(explicitZone)) return 'I couldn’t recognize that time zone. Use a name like Europe/London.';
    timeZone = explicitZone;
  }
  const today = localDateTime(now, timeZone).date;
  const deadline = deadlineMatch ? resolveDate(deadlineMatch[1], today) : null;
  if (deadlineMatch && !deadline) return 'Which day is the deadline? Use today, tomorrow or YYYY-MM-DD in your capture request.';
  if (deadline && deadline < today) return 'That deadline is already past. Use today or a future date in your capture request.';
  const title = (deadlineMatch ? text.slice(0, deadlineMatch.index) : text).trim().replace(/[.!?;]+$/, '');
  const named = PERSON_IN_TASK.exec(title.replace(/^\w+/, word => word.toLowerCase()));
  const person = personMatch?.[1]?.trim() || named?.[1] || named?.[2] || null;
  if (!title || title.length > 240 || (person && person.length > 100)) return FORMAT;
  const draft: CommitmentProposal = { id: crypto.randomUUID(), title, person, deadline, timeZone, reminder: null, expiresAt: now + 15 * 60_000 };
  if (reminderText) {
    const value = explicitZone ? reminderText.slice(0, -explicitZone.length).trimEnd() : reminderText;
    const match = REMINDER_DAY_AND_TIME.exec(value);
    const date = match && resolveDate(match[1], today);
    const time = naturalReminder ? reminderClock(match?.[2] ?? '') : match?.[2];
    if (!date || (!naturalReminder && !validClockTime(time))) return 'When should I remind you? Include the day and a time like 18:30 in your capture request.';
    if (date < today) return 'That reminder date has passed. Choose today or a future date.';
    if (!validClockTime(time)) return { ...draft, pendingReminderDate: date };
    return setReminder(draft, date, time, now);
  } else if (/\bremind me\b/i.test(text)) {
    return FORMAT;
  }
  return draft;
}

export function commitmentFromTurn(
  message: string,
  prior: CommitmentProposal | undefined,
  options: CaptureOptions,
): Transition | null {
  const text = message.trim();
  const now = options.now ?? Date.now();
  const active = prior && prior.expiresAt > now ? prior : undefined;
  if (isCommitmentConfirmation(text) || CANCEL.test(text)) {
    if (!active) return { kind: 'reply', summary: 'There’s no current commitment proposal in this chat. Start with “Capture a commitment: …”' };
    if (CANCEL.test(text)) return { kind: 'reply', summary: 'Commitment proposal discarded. Nothing was saved.', closed: true };
    if (active.matchingContacts || active.pendingReminderDate) return { kind: 'reply', summary: reviewCommitment(active, options.telegramReady), draft:active };
    if (active.deadline && active.deadline < localDateTime(now, active.timeZone).date) return { kind: 'reply', summary: 'The deadline has passed. Send a revised capture request to update it.' };
    if (active.reminder && active.reminder.at <= now) return { kind: 'reply', summary: 'The reminder time has passed. Send a revised capture request with a future time.' };
    return { kind: 'confirm', draft:active };
  }
  // Short replies belong to the immediately visible question. Only the named
  // controls can reopen a commitment after the owner has switched topics.
  const draft = options.detached ? undefined : active;
  if (draft?.matchingContacts && (/^use contact\b/i.test(text) || /^use typed name[.!]?$/i.test(text))) {
    const selected = /^use contact (\d{1,2})[.!]?$/i.exec(text);
    const choice = selected ? draft.matchingContacts.choices[Number(selected[1])-1] : null;
    if (!choice && !/^use typed name[.!]?$/i.test(text)) return {kind:'reply',summary:reviewCommitment(draft,options.telegramReady),draft};
    const next = {...draft};
    delete next.matchingContacts;
    if (choice) { next.person=choice.name; next.selectedContact={...choice,connectionId:draft.matchingContacts.connectionId,typedPerson:draft.person ?? ''}; }
    return {kind:'reply',summary:reviewCommitment(next,options.telegramReady),draft:next};
  }
  const natural = SPOKEN_REMINDER.exec(text.replace(/[.!?]$/, '').trimEnd());
  if (CAPTURE.test(text) || (natural && !RECURRING.test(natural[1]) && !/\b(?:by|due|on|at|and|or)\s*$/i.test(natural[1]) && !RECURRING.test(natural[2]))) {
    const parsed = parseCommitment(natural?.[1] ?? text, validTimeZone(options.timeZone) ? options.timeZone : 'Europe/London', now, natural?.[2]);
    return typeof parsed === 'string' ? { kind: 'reply', summary: parsed } : { kind: 'reply', summary: reviewCommitment(parsed, options.telegramReady), draft: parsed };
  }
  if (draft?.pendingReminderDate && /^(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?[.!]?$/i.test(text)) {
    const time = reminderClock(text.replace(/^at\s+/i, '').replace(/[.!]$/, '').trim());
    if (!time) return { kind: 'reply', summary: reviewCommitment(draft, options.telegramReady), draft };
    const next = setReminder(draft, draft.pendingReminderDate, time, now);
    return typeof next === 'string' ? { kind: 'reply', summary: next, draft } : { kind: 'reply', summary: reviewCommitment(next, options.telegramReady), draft: next };
  }
  if (draft && /^(?:yes|ok|okay|sure|save it|confirm)[.!]?$/i.test(text)) {
    return { kind: 'reply', summary: reviewCommitment(draft, options.telegramReady), draft };
  }
  return null;
}
