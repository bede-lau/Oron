import assert from 'node:assert/strict';
import test from 'node:test';
import { looksLikeCalendarAgendaRequest, parseCalendarAgendaRequest, type CalendarAgendaClarification, type CalendarAgendaRequest } from '../lib/oron/calendar-agenda-intent.ts';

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

test('a short agenda follow-up reuses the prior date, or changes it when another date is named', () => {
  const prior = [{ role: 'assistant', calendarAgenda: { date: '2026-10-23', timeZone: 'Europe/London', label: 'Fri 23 Oct' } }];
  assert.deepEqual(parse('and what time does it start?', prior), { date: '2026-10-23', timeZone: 'Europe/London', label: 'Fri 23 Oct', followUp: true });
  assert.equal(date('what about Saturday?', prior).date, '2026-10-24');
});

test('a pending date clarification accepts the owner’s short date reply', () => {
  const prior = [{ role: 'assistant', calendarAgenda: { pending: true, request: "What's on my calendar?" } }];
  assert.deepEqual(parse('Friday', prior), { date: '2026-10-23', timeZone: 'Europe/London', label: 'Fri 23 Oct', followUp: true });
});
