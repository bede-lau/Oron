import assert from 'node:assert/strict';
import { isBriefDue, isQuietTime, localDateTime, zonedTimeToUtc } from '../lib/oron/schedule-time.ts';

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

console.log('Timezone-aware scheduling tests passed.');
