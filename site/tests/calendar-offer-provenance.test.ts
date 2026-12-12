import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeAvailability, type AvailabilityRequest } from '../lib/oron/calendar-availability.ts';
import { parseBookingRequest, recentAvailability, recoverSlots } from '../lib/oron/calendar-booking.ts';

const date = '2026-12-15';
const now = Date.parse(`${date}T08:00:00Z`);
const start = Date.parse(`${date}T09:00:00Z`);
const end = Date.parse(`${date}T10:00:00Z`);
const request = {
  kind: 'meeting', durationMinutes: 60, dayStart: '09:00', dayEnd: '10:00',
  scope: { label: 'on 15 December', startDate: date, endDate: date },
  timeZone: 'UTC', assumed: [], companion: null, followUp: false, fixedStart: '09:00',
} satisfies AvailabilityRequest;
const legacy = {
  kind: request.kind, durationMinutes: request.durationMinutes, dayStart: request.dayStart,
  dayEnd: request.dayEnd, scope: request.scope, timeZone: request.timeZone,
  calendars: ['primary'], fixedStart: request.fixedStart,
};
const turn = (id: string, availability: unknown, completionStatus?: string) => ({
  id, role: 'assistant', createdAt: now, availability,
  ...(completionStatus ? { completion: { status: completionStatus } } : {}),
});
const archive = turn('older-available', { ...legacy, checkedAt: now, offered: [{ start, end }] });

function assertNoOffer(availability: unknown, completionStatus?: string) {
  const history = [archive, turn('latest-answer', availability, completionStatus)];
  const recent = recentAvailability(history);
  assert.equal(recent?.messageId, 'latest-answer');
  assert.deepEqual(recent?.slots, []);
  const plan = parseBookingRequest('Book that slot as "Fixture meeting"', { now, timeZone: 'UTC', priorTurns: history });
  assert.equal(plan?.kind, 'clarify');
  assert.deepEqual(plan?.kind === 'clarify' ? plan.pending.options : undefined, []);
}

test('an incomplete answer saves an explicit empty offer without a checked time', () => {
  const answer = describeAvailability(request, { status: 'unavailable', reason: 'fixture unavailable', calendars: ['primary'] }, now);
  assert.equal(answer.completion.status, 'incomplete');
  assert.deepEqual(answer.slots, []);
  assert.deepEqual(answer.availability.offered, []);
  assert.equal(answer.availability.checkedAt, undefined);
  assert.equal(answer.availability.fixedStart, request.fixedStart);
  assertNoOffer(answer.availability, answer.completion.status);
});

test('a checked exact conflict with no alternatives retains zero booking offers', () => {
  const answer = describeAvailability(request, {
    status: 'complete', calendars: ['primary'], events: 1,
    busy: [{ start, end, calendarId: 'primary', allDay: false }],
  }, now);
  assert.equal(answer.completion.status, 'evidence_ready');
  assert.deepEqual(answer.availability.offered, []);
  assert.equal(answer.availability.checkedAt, now);
  assertNoOffer(answer.availability, answer.completion.status);
});

test('empty, invalid and partial modern offer receipts never fall back to fixedStart', () => {
  for (const fields of [
    { offered: [] }, { offered: false }, { offered: null }, { checkedAt: now }, { checkedAt: null },
    { offered: [{ start: end, end: start }] }, { offered: [{ start, end: start }] },
    { offered: [{ start: 'invalid', end }] }, { offered: [{ start: Number.NaN, end }] },
    { offered: [{ start: 1e20, end: 2e20 }] },
  ]) {
    assertNoOffer({ ...legacy, ...fields });
  }
  assert.deepEqual(recoverSlots({ ...legacy, checkedAt: now }), []);
  assert.deepEqual(recoverSlots({ ...legacy, offered: [] }), []);
});

test('saved incomplete completion metadata defeats the old fixed-only fallback', () => {
  assertNoOffer(legacy, 'incomplete');
});

test('successful modern offers and legacy fixed candidates still support exact selection', () => {
  const cases = [
    { availability: legacy, completion: undefined, from: 'fixed' },
    { availability: legacy, completion: 'evidence_ready', from: 'fixed' },
    { availability: { ...legacy, checkedAt: now, offered: [{ start: end, end: start }, { start, end }] }, completion: 'evidence_ready', from: 'offered' },
  ];
  for (const { availability, completion, from } of cases) {
    const history = [turn('candidate', availability, completion)];
    const recent = recentAvailability(history);
    assert.equal(recent?.checkedAt, now);
    assert.deepEqual(recent?.slots.map(slot => [slot.start, slot.end, slot.from]), [[start, end, from]]);
    const plan = parseBookingRequest('Book that slot as "Fixture meeting"', { now, timeZone: 'UTC', priorTurns: history });
    assert.equal(plan?.kind, 'draft');
    if (plan?.kind !== 'draft') assert.fail('expected an exact draft candidate');
    assert.equal(plan.availabilityMessageId, 'candidate');
    assert.equal(Date.parse(plan.payload.start), start);
    assert.equal(Date.parse(plan.payload.end), end);
  }
});
