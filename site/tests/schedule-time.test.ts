import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isBriefDue, isQuietTime, localDateTime, quietHoursEnd, zonedTimeToUtc } from '../lib/oron/schedule-time.ts';

const londonBefore = Date.parse('2026-10-25T00:30:00.000Z');
const londonAfter = Date.parse('2026-10-25T01:30:00.000Z');
assert.equal(localDateTime(londonBefore, 'Europe/London').time, '01:30');
assert.equal(localDateTime(londonAfter, 'Europe/London').time, '01:30', 'both sides of the autumn clock change map to the same wall time');
assert.equal(isBriefDue(Date.parse('2026-01-02T08:00:00Z'), '08:00', 'Europe/London'), true);
assert.equal(isBriefDue(Date.parse('2026-01-02T07:59:00Z'), '08:00', 'Europe/London'), false);

const quiet = { start: '22:00', end: '07:00' };
assert.equal(isQuietTime(Date.parse('2026-02-02T23:30:00Z'), 'Europe/London', quiet), true);
assert.equal(isQuietTime(Date.parse('2026-02-03T06:59:00Z'), 'Europe/London', quiet), true);
assert.equal(isQuietTime(Date.parse('2026-02-03T07:00:00Z'), 'Europe/London', quiet), false);
assert.equal(isQuietTime(Date.parse('2026-02-03T12:00:00Z'), 'Europe/London', { start: '12:00', end: '12:00' }), false);

const regular = zonedTimeToUtc('2026-07-01', '08:00', 'Europe/London');
assert.equal(new Date(regular).toISOString(), '2026-07-01T07:00:00.000Z', 'summer brief time follows daylight saving');
const skipped = zonedTimeToUtc('2026-03-29', '01:30', 'Europe/London');
assert.deepEqual(localDateTime(skipped, 'Europe/London'), { date: '2026-03-29', time: '02:00', weekday: 'Sun' }, 'a skipped wall time advances to the first valid minute');

const minuteMs = 60_000;

// The expected instants come from the IANA transitions, independently of Oron's conversion.
test('every missing wall minute resolves to the beginning of the valid range after the gap', () => {
  const gaps = [
    { zone: 'America/New_York', firstMissing: '2026-03-08T02:00Z', transition: '2026-03-08T07:00Z', size: 60 },
    { zone: 'Europe/London', firstMissing: '2026-03-29T01:00Z', transition: '2026-03-29T01:00Z', size: 60 },
    { zone: 'Australia/Lord_Howe', firstMissing: '2026-10-04T02:00Z', transition: '2026-10-03T15:30Z', size: 30 },
    { zone: 'Pacific/Apia', firstMissing: '2011-12-30T00:00Z', transition: '2011-12-30T10:00Z', size: 1440 },
  ];
  for (const { zone, firstMissing, transition, size } of gaps) {
    for (let minute = 0; minute < size; minute++) {
      const wall = new Date(Date.parse(firstMissing) + minute * minuteMs).toISOString();
      assert.equal(zonedTimeToUtc(wall.slice(0, 10), wall.slice(11, 16), zone), Date.parse(transition), `${zone} ${wall.slice(0, 16)}`);
    }
  }
});

test('quiet hours use a future end during the repeated autumn hour', () => {
  const hours = { start: '00:00', end: '01:45' };
  for (const [zone, from, to] of [
    ['America/New_York', '2026-11-01T06:00Z', '2026-11-01T06:45Z'],
    ['Australia/Lord_Howe', '2026-04-04T15:00Z', '2026-04-04T15:15Z'],
  ]) {
    const end = Date.parse(to);
    for (let now = Date.parse(from); now < end; now += minuteMs) {
      assert.equal(isQuietTime(now, zone, hours), true);
      assert.equal(quietHoursEnd(now, zone, hours), end, `${zone} ${new Date(now).toISOString()}`);
      assert.equal(isQuietTime(end, zone, hours), false);
    }
  }
  assert.equal(quietHoursEnd(Date.parse('2026-11-01T05:15Z'), 'America/New_York', hours), Date.parse('2026-11-01T05:45Z'));
});

test('general wall-clock conversion preserves the existing exact selection in each autumn fold', () => {
  assert.equal(zonedTimeToUtc('2026-11-01', '01:30', 'America/New_York'), Date.parse('2026-11-01T05:30Z'));
  assert.equal(zonedTimeToUtc('2026-10-25', '01:30', 'Europe/London'), londonAfter);
  assert.equal(zonedTimeToUtc('2026-04-05', '01:45', 'Australia/Lord_Howe'), Date.parse('2026-04-04T15:15Z'));
});

test('quiet hours end at the first upcoming occurrence of a repeated end time', () => {
  const zone = 'Europe/London';
  const hours = { start: '00:00', end: '01:45' };
  for (const occurrence of ['2026-10-25T00:45Z', '2026-10-25T01:45Z']) {
    const end = Date.parse(occurrence);
    for (let lead = 1; lead <= 45; lead++) {
      const now = end - lead * minuteMs;
      assert.equal(isQuietTime(now, zone, hours), true);
      assert.equal(quietHoursEnd(now, zone, hours), end, `quiet at ${new Date(now).toISOString()}`);
    }
    assert.equal(isQuietTime(end, zone, hours), false);
  }
});
