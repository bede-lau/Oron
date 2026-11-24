import type {AgendaEvent, AgendaRead} from './calendar-agenda';
import {clockLabel} from './calendar-availability';
import {ASSISTANT_REPLY_LIMITS, normalizePlainText, type AssistantReply} from './format';

export function isCurrentClassQuestion(message: string): boolean {
  const question = message.trim().toLowerCase().replace(/[?.!]+$/, '').replace(/\s+/g, ' ');
  return /^(?:(?:do i have (?:a |any )?(?:class(?:es)?|lecture|tutorial|seminar)|am i in class) (?:right )?now|what class (?:do i have (?:right )?now|is on (?:right )?now)|is (?:a |my )?class (?:on|ongoing)(?: (?:right )?now)?)$/.test(question);
}

const teachingLabel = '(?:lecture|tutorial|seminar|lab(?:oratory)?|practical|workshop)';
const labelledClass = new RegExp(`^(?:class|${teachingLabel})\\s*[:–—-]\\s*\\S|(?:^|\\s)${teachingLabel}(?:\\s*(?:#?\\d+|[a-z]))?$`, 'i');
const timetableCode = /^\d[A-Z]{3}\d[A-Z0-9]{2,5}(?=\s|:|-|$)/i;
const timetableActivity = /\/(?:lec(?:ture)?|tut(?:orial)?|sem(?:inar)?|lab|pr(?:ac(?:tical)?)?|workshop|test)\d*(?=\/|\s|$)/i;

export function isTeachingEvent(title: string): boolean {
  return labelledClass.test(title) || (timetableCode.test(title) && timetableActivity.test(title));
}

function isCurrentClass(event: AgendaEvent, now: number): event is AgendaEvent & {start: number; end: number} {
  return !event.allDay && event.start !== null && event.end !== null && event.start <= now && now < event.end && isTeachingEvent(event.title);
}

function compactLabel(value: string, limit: number): string {
  const clean = normalizePlainText(value);
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
}

export function currentClassReply(read: AgendaRead, now: number, date: string, timeZone: string, limit: number): AssistantReply {
  const base = {sections: [], sources: [], followUp: null};
  if (read.status === 'unavailable') {
    const summary = read.reason === 'Google Calendar is not connected'
      ? 'Connect Google Calendar in Settings so I can check your timetable.'
      : 'I couldn’t read your Google Calendar, so I can’t tell whether you have a class right now.';
    return {...base, summary};
  }

  const classes = read.events.filter(event => isCurrentClass(event, now));
  const daySource = {title: 'Open Google Calendar', url: `https://calendar.google.com/calendar/u/0/r/day/${date.replace(/-/g, '/')}`};
  if (!classes.length) {
    return {...base, summary: 'I couldn’t find a class in progress on the Google calendars I checked.', sources: [daySource]};
  }

  const visible = classes.slice(0, limit).map(event => ({...event, title: compactLabel(event.title, 200), location: event.location ? compactLabel(event.location, 250) : null}));
  const items = visible.map(event => [event.title, `${clockLabel(event.start, timeZone)}–${clockLabel(event.end, timeZone)}`, event.location].filter(Boolean).join('\n'));
  if (classes.length > visible.length) items.push(`${classes.length - visible.length} more in Google Calendar`);
  const sources = visible.map(event => event.url.length <= ASSISTANT_REPLY_LIMITS.url ? {title: event.title, url: event.url} : daySource)
    .filter((source, index, all) => all.findIndex(item => item.url === source.url) === index);
  return {
    summary: classes.length === 1 ? 'Your calendar shows a class in progress.' : `Your calendar shows ${classes.length} overlapping classes.`,
    sections: [{title: `Scheduled now · ${timeZone}`, items}],
    sources,
    followUp: null
  };
}
