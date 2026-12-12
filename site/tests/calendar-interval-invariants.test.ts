import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerAvailability, freeSlots, type AvailabilityRequest, type BusyInterval, type FreeSlot } from '../lib/oron/calendar-availability.ts';

const minute = 60_000;
const date = '2026-12-15';
const start = Date.parse(`${date}T09:00:00Z`);
const scope = { label: 'on 15 December', startDate: date, endDate: date };
const availability = {
  kind: 'meeting', durationMinutes: 60, dayStart: '09:00', dayEnd: '10:00',
  scope, timeZone: 'UTC', assumed: [], companion: null, followUp: false, fixedStart: null,
} satisfies AvailabilityRequest;

function busyInterval(from: number, until: number, calendarId: string): BusyInterval {
  return { start: start + from * minute, end: start + until * minute, calendarId, allDay: false };
}

// Endpoints lie on a one-minute grid. Mark each minute independently and collect runs.
// This oracle does not merge intervals, sort by start, or advance to a busy endpoint.
function freeRuns(busy: BusyInterval[], firstMinute: number, duration: number): FreeSlot[] {
  const availabilityByMinute = Array.from({ length: 60 - firstMinute }, (_, index) => {
    const instant = start + (firstMinute + index) * minute;
    return busy.every(interval => instant < interval.start || instant >= interval.end);
  });
  const runs: FreeSlot[] = [];
  let freeMinutes = 0;
  for (let index = 0; index <= availabilityByMinute.length; index++) {
    if (availabilityByMinute[index]) {
      freeMinutes++;
      continue;
    }
    if (freeMinutes >= duration) {
      const end = start + (firstMinute + index) * minute;
      runs.push({ date, start: end - freeMinutes * minute, end });
    }
    freeMinutes = 0;
  }
  return runs;
}

test('freeSlots equals the maximal free runs of a finite independent occupancy grid', () => {
  const boundaries = [-15, 0, 15, 30, 45, 60, 75];
  const ranges = boundaries.flatMap((from, index) => boundaries.slice(index + 1).map(until => [from, until] as const));
  const leads = [
    { now: start - minute, firstMinute: 0 },
    { now: start + 1, firstMinute: 15 },
    { now: start + 31 * minute, firstMinute: 45 },
  ];
  for (const first of ranges) {
    for (const second of ranges) {
      const busy = [busyInterval(...first, 'primary'), busyInterval(...second, 'second')];
      for (const { now, firstMinute } of leads) {
        for (const duration of [15, 30, 60]) {
          assert.deepEqual(
            freeSlots({ ...availability, durationMinutes: duration }, busy, now),
            freeRuns(busy, firstMinute, duration),
            JSON.stringify({ first, second, firstMinute, duration }),
          );
        }
      }
    }
  }
});

function timedEvent(id: string, from: number, until: number) {
  return {
    id, status: 'confirmed',
    start: { dateTime: new Date(start + from * minute).toISOString() },
    end: { dateTime: new Date(start + until * minute).toISOString() },
  };
}

async function answer(items: unknown[], fixedStart: string | null) {
  return answerAvailability('fixture-owner', { ...availability, fixedStart }, {
    calendarIds: ['primary'],
    now: start - minute,
    token: async () => 'fixture-token',
    fetcher: async () => Response.json({ items }),
  });
}

const fullWindow = [{ date, start, end: start + 60 * minute }];

for (const fixedStart of [null, '09:00']) {
  const mode = fixedStart ? 'exact' : 'flexible';
  test(`adding a point-only timed provider event cannot change ${mode} availability`, async () => {
    const control = await answer([], fixedStart);
    assert.deepEqual(control.slots, fullWindow);
    for (const point of [0, 1, 15, 30, 45, 59, 60]) {
      const result = await answer([timedEvent('instant', point, point)], fixedStart);
      assert.equal(result.completion.status, 'evidence_ready');
      assert.match(result.completion.checks[0].detail, /^1 event read/);
      assert.deepEqual(result.slots, control.slots, `point at +${point} min`);
      assert.deepEqual(result.availability.offered, control.availability.offered);
    }
  });
}

function allDayEvent(from: string, until: string) {
  return { id: 'all-day', status: 'confirmed', start: { date: from }, end: { date: until } };
}

test('an empty all-day record cannot block an exact interval across midnight', async () => {
  const nextDay = '2026-12-16';
  const late = {
    date,
    start: Date.parse(`${date}T23:30:00Z`),
    end: Date.parse(`${nextDay}T00:30:00Z`),
  };
  const empty = await answer([allDayEvent(nextDay, nextDay)], '23:30');
  assert.deepEqual(empty.slots, [late]);
  assert.match(empty.completion.checks[0].detail, /^1 event read/);
  const occupied = await answer([allDayEvent(nextDay, '2026-12-17')], '23:30');
  assert.match(occupied.reply.summary, /is taken/);
  assert.ok(occupied.slots.every(slot => slot.start !== late.start));
});

test('positive timed and all-day provider events occupy half-open intervals', async () => {
  const touching = [timedEvent('before', -15, 0), timedEvent('after', 60, 75)];
  const overlapping = timedEvent('during', 30, 31);
  for (const fixedStart of [null, '09:00']) {
    assert.deepEqual((await answer(touching, fixedStart)).slots, fullWindow);
    assert.deepEqual((await answer([allDayEvent('2026-12-14', date)], fixedStart)).slots, fullWindow);
    for (const event of [overlapping, allDayEvent(date, '2026-12-16')]) {
      const result = await answer([...touching, event], fixedStart);
      assert.equal(result.completion.status, 'evidence_ready');
      assert.deepEqual(result.slots, []);
      assert.deepEqual(result.availability.offered, []);
    }
  }
});
