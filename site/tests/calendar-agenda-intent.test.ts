import assert from 'node:assert/strict';
import test from 'node:test';
import { isCalendarAgendaFollowUp, isHighConfidenceCalendarRead, looksLikeCalendarAgendaRequest, parseCalendarAgendaRequest, parseCalendarRange, type CalendarAgendaClarification, type CalendarAgendaRequest } from '../lib/oron/calendar-agenda-intent.ts';

const now = Date.parse('2026-10-20T12:00:00Z');
const parse = (message: string, priorTurns?: { role: string; calendarAgenda?: unknown }[]) => parseCalendarAgendaRequest(message, { now, timeZone: 'Europe/London', priorTurns });
const date = (message: string, priorTurns?: { role: string; calendarAgenda?: unknown }[]) => {
  const result = parse(message, priorTurns); assert.ok(result && 'date' in result, message); return result as CalendarAgendaRequest;
};
const clarification = (message: string) => {
  const result = parse(message); assert.ok(result && 'clarification' in result, message); return result as CalendarAgendaClarification;
};

test('read-only agenda questions parse exact and relative dates in the owner timezone', () => {
  assert.equal(looksLikeCalendarAgendaRequest("What's on my calendar Fri 23 Oct?"), true);
  assert.deepEqual(parse("What's on my calendar Fri 23 Oct?"), { date: '2026-10-23', timeZone: 'Europe/London', label: 'Fri 23 Oct', followUp: false });
  assert.equal(date('Show my Google Calendar tomorrow').date, '2026-10-21');
  assert.equal(date('What is on my calendar next Friday').date, '2026-10-30');
  assert.equal(date("What's on my calendar 2026-12-01").date, '2026-12-01');
});

test('mismatched weekday, missing date, free-time checks, and write requests stay safe', () => {
  assert.match(clarification("What's on my calendar Monday 23 Oct?").clarification, /can’t match Monday/);
  assert.match(clarification("What's on my calendar?").clarification, /Which date/);
  assert.equal(looksLikeCalendarAgendaRequest('When am I free for dinner Friday?'), false);
  assert.equal(parse('Add dinner to my calendar Friday'), null);
  assert.equal(parse('Book dinner on Friday'), null);
});

test('an explicit no-change suffix preserves the owner agenda read, while positive writes and read negations stay excluded', () => {
  for (const message of [
    'Read my calendar agenda for Tuesday 27 October 2026. Do not create or change any event.',
    'Show my calendar tomorrow; never delete anything.',
    'Return my schedule tomorrow, don’t add any events.',
  ]) {
    assert.equal(isHighConfidenceCalendarRead(message), true, message);
    assert.ok(parse(message) && 'date' in parse(message)!, message);
  }
  assert.equal(date('Read my calendar agenda for Tuesday 27 October 2026. Do not create or change any event.').date, '2026-10-27');
  for (const message of [
    'Do not read my calendar tomorrow. Do not create any event.',
    'Read my calendar tomorrow and create an event. Do not delete anything.',
    'Show my calendar tomorrow. Do not create any event, but email Sam.',
    'If I asked you to read my calendar tomorrow. Do not create any event.',
    'Show her calendar tomorrow. Do not create any event.',
  ]) assert.equal(isHighConfidenceCalendarRead(message), false, message);
});

test('a short agenda follow-up reuses the prior date, or changes it when another date is named', () => {
  const prior = [{ role: 'assistant', calendarAgenda: { date: '2026-10-23', timeZone: 'Europe/London', label: 'Fri 23 Oct' } }];
  assert.deepEqual(parse('and what time does it start?', prior), { date: '2026-10-23', timeZone: 'Europe/London', label: 'Fri 23 Oct', followUp: true });
  assert.equal(date('what about Saturday?', prior).date, '2026-10-24');
});

test('a pending date clarification accepts the owner’s short date reply', () => {
  const prior = [{ role: 'assistant', calendarAgenda: { pending: true, request: "What's on my calendar?" } }];
  assert.deepEqual(parse('Friday', prior), { date: '2026-10-23', timeZone: 'Europe/London', label: 'Fri 23 Oct', followUp: true });
});

test('pending clarification retains its bounded owner context and only an exact missing answer resumes it', () => {
  const calendars = [{ id: 'team@group.calendar.google.com', name: 'Team calendar' }];
  const options = { now, timeZone: 'Europe/London', calendars };
  const unknownCalendar = parseCalendarAgendaRequest('What is on my Work calendar Monday?', options) as CalendarAgendaClarification;
  assert.deepEqual(unknownCalendar.pending, { pending: true, request: 'What is on my Work calendar Monday?', prompt: unknownCalendar.clarification, missing: 'calendar', date: '2026-10-26', timeZone: 'Europe/London' });
  const team = parseCalendarAgendaRequest('Team', { ...options, priorTurns: [{ role: 'assistant', calendarAgenda: unknownCalendar.pending }] });
  assert.deepEqual(team, { date: '2026-10-26', timeZone: 'Europe/London', label: 'Mon 26 Oct', followUp: true, calendarIds: ['team@group.calendar.google.com'] });
  const invalid = parseCalendarAgendaRequest('Marketing', { ...options, priorTurns: [{ role: 'assistant', calendarAgenda: unknownCalendar.pending }] });
  assert.deepEqual(invalid, unknownCalendar);

  const unknownZone = parseCalendarAgendaRequest('What is on my Atlantis calendar Monday?', { now, timeZone: 'Europe/London' }) as CalendarAgendaClarification;
  assert.equal(unknownZone.pending.missing, 'timeZone');
  assert.equal(unknownZone.pending.request, 'What is on my Atlantis calendar Monday?');
  assert.equal(unknownZone.pending.date, '2026-10-26');
  const newYork = parseCalendarAgendaRequest('New York', { now, timeZone: 'Europe/London', priorTurns: [{ role: 'assistant', calendarAgenda: unknownZone.pending }] });
  assert.deepEqual(newYork, { date: '2026-10-26', timeZone: 'America/New_York', label: 'Mon 26 Oct', followUp: true });
});

test('agenda follow-ups require an agenda-shaped continuation, while date clarification keeps named scope and zone', () => {
  const prior = [{ role: 'assistant', calendarAgenda: { date: '2026-10-26', timeZone: 'Europe/London', label: 'Mon 26 Oct' } }];
  for (const message of ['and Tuesday?', 'and next week?', 'and what time does it start?']) assert.equal(isCalendarAgendaFollowUp(message, prior), true, message);
  for (const message of ['and email Sam Tuesday', 'and weather Tuesday']) {
    assert.equal(isCalendarAgendaFollowUp(message, prior), false, message);
    assert.equal(parse(message, prior), null, message);
  }
  const scoped = parseCalendarAgendaRequest('What is on my Team calendar?', { now, timeZone: 'Europe/London', calendars: [{ id: 'team@group.calendar.google.com', name: 'Team calendar' }] }) as CalendarAgendaClarification;
  assert.deepEqual(scoped.pending.calendarIds, ['team@group.calendar.google.com']);
  const scopedDate = parseCalendarAgendaRequest('Monday', { now, timeZone: 'Europe/London', calendars: [{ id: 'team@group.calendar.google.com', name: 'Team calendar' }], priorTurns: [{ role: 'assistant', calendarAgenda: scoped.pending }] });
  assert.deepEqual(scopedDate && 'date' in scopedDate ? scopedDate.calendarIds : null, ['team@group.calendar.google.com']);
  const zoned = parseCalendarAgendaRequest('What is on my America/New_York calendar?', { now, timeZone: 'Europe/London' }) as CalendarAgendaClarification;
  assert.equal(zoned.pending.timeZone, 'America/New_York');
  const zonedDate = parseCalendarAgendaRequest('Monday', { now, timeZone: 'Europe/London', priorTurns: [{ role: 'assistant', calendarAgenda: zoned.pending }] });
  assert.equal(zonedDate && 'date' in zonedDate ? zonedDate.timeZone : null, 'America/New_York');
});

test('CAL-ACT retrieval verbs and nouns are admitted only with an owner-scoped calendar phrase', () => {
  for (const message of ['Can you return my schedule for monday', 'Get my calendar for tomorrow', 'Pull up my agenda Friday', 'Give me my schedule for Monday', 'Read me my appointments for Monday', 'Fetch my events for Monday', 'Send me my schedule for today', "What's my schedule Monday?", 'Tell me my plans for Monday', 'Show me my work week']) {
    assert.equal(looksLikeCalendarAgendaRequest(message), true, message);
    assert.equal(isHighConfidenceCalendarRead(message), true, message);
  }
  assert.equal(date('Can you return my schedule for monday').date, '2026-10-26');
  for (const message of ['Find the event email resources.', 'Get the meeting notes from Drive', 'Return the document to Sam', 'Find my event ticket email', 'Give me the agenda doc link']) {
    assert.equal(looksLikeCalendarAgendaRequest(message), false, message);
  }
});

test('CAL-ACT negation, hypothetical, quoted, third-party, write and availability phrasings are excluded', () => {
  for (const message of ["Don't check my calendar for Monday", 'If I asked you to return my schedule for Monday, what would you do?', 'He wrote "return my schedule for monday" in the doc', "Return Sam's schedule for Monday", 'Show me her calendar for Monday', 'Can you book my schedule for Monday with dinner', 'When am I free Monday?', 'Send Sam my schedule for Monday']) {
    assert.equal(looksLikeCalendarAgendaRequest(message), false, message);
    assert.equal(isHighConfidenceCalendarRead(message), false, message);
  }
});

test('CAL-ACT bounded ranges resolve in the owner week (Monday start) and never exceed 31 days', () => {
  const range = (message: string) => parseCalendarRange(message, now, 'Europe/London');
  assert.deepEqual(range('this week'), { startDate: '2026-10-20', endDate: '2026-10-25', label: 'this week (Tue 20 Oct – Sun 25 Oct)' });
  assert.deepEqual(range('next week'), { startDate: '2026-10-26', endDate: '2026-11-01', label: 'next week (Mon 26 Oct – Sun 1 Nov)' });
  assert.deepEqual(range('this weekend'), { startDate: '2026-10-24', endDate: '2026-10-25', label: 'this weekend (Sat 24 Oct – Sun 25 Oct)' });
  assert.deepEqual(range('next weekend'), { startDate: '2026-10-31', endDate: '2026-11-01', label: 'next weekend (Sat 31 Oct – Sun 1 Nov)' });
  assert.deepEqual(range('the work week'), { startDate: '2026-10-20', endDate: '2026-10-23', label: 'this work week (Tue 20 Oct – Fri 23 Oct)' });
  assert.deepEqual(range('from 3 November to 10 November'), { startDate: '2026-11-03', endDate: '2026-11-10', label: '3 November to 10 November (Tue 3 Nov – Tue 10 Nov)' });
  assert.deepEqual(range('2026-11-02 - 2026-12-02'), { startDate: '2026-11-02', endDate: '2026-12-02', label: '2026-11-02 to 2026-12-02 (Mon 2 Nov – Wed 2 Dec)' });
  assert.deepEqual(range('next 7 days'), { startDate: '2026-10-20', endDate: '2026-10-26', label: 'next 7 days (Tue 20 Oct – Mon 26 Oct)' });
  assert.match((range('2026-11-01 to 2026-12-03') as { problem: string }).problem, /more than 31 days/);
  assert.match((range('next 45 days') as { problem: string }).problem, /more than 31 days/);
  assert.match((range('from 10 November to 3 November') as { problem: string }).problem, /ends before it starts/);
  assert.match((range('from 31 February to 3 March') as { problem: string }).problem, /couldn’t read/);
  assert.equal(range('Monday'), null);
  const week = date("What's on my calendar this week?");
  assert.deepEqual([week.date, week.endDate], ['2026-10-20', '2026-10-25']);
  assert.deepEqual([date('What is on my calendar Wednesday next week?').date, date('What is on my calendar Wednesday next week?').endDate], ['2026-10-28', undefined]);
  assert.match(clarification('Return my schedule from 1 November to 15 December').clarification, /more than 31 days/);
  const followUp = parse('and next week?', [{ role: 'assistant', calendarAgenda: { date: '2026-10-20', endDate: '2026-10-25', timeZone: 'Europe/London', label: 'this week' } }]);
  assert.deepEqual(followUp && 'date' in followUp ? [followUp.date, followUp.endDate] : null, ['2026-10-26', '2026-11-01']);
});

test('CAL-ACT-004/007 relative-day phrasings activate; invalid or locale-ambiguous numeric dates clarify without a read', () => {
  for (const message of ['what do I have today?', 'anything planned tonight?', 'am I doing anything Sunday?']) assert.equal(looksLikeCalendarAgendaRequest(message), true, message);
  assert.equal(date('anything planned tonight?').date, '2026-10-20');
  assert.equal(date('am I doing anything Sunday?').date, '2026-10-25');
  assert.match(clarification('what is on my schedule 2026-02-30?').clarification, /Which date/);
  assert.match(clarification("what's on my calendar 03/04?").clarification, /Which date/);
  assert.match(clarification('what is on my calendar 31 February?').clarification, /Which date/);
});
