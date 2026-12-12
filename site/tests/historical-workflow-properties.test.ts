import assert from 'node:assert/strict';
import test from 'node:test';
import type { AssistantReply } from '../lib/oron/format.ts';
import type { StudentWatchReview } from '../lib/oron/student-public-watch.ts';

const CLOCK = Date.parse('2026-11-27T12:00:00Z');

// The workspace fixture installs the request header shim before the booking module can load the auth dependency.
test('Student watch reviews end at the exclusive midnight of the reviewed local date', async t => {
  const { env } = await import('cloudflare:workers');
  const { studentFixture } = await import('./student-workspace-fixture.ts');
  const fixture = studentFixture();
  t.after(fixture.close);
  Object.assign(env, { STUDENT_PUBLIC_WATCH_PARTICIPANTS: JSON.stringify(['student-a']) });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected external call during watch review'); });
  let now = CLOCK;
  t.mock.method(Date, 'now', () => now);
  const endpoint = '/api/student-workspace/watches';
  const cases = [
    { date: '2027-03-28', zone: 'Europe/London', midnightUtc: '2027-03-28T23:00:00Z' },
    { date: '2027-10-31', zone: 'Europe/London', midnightUtc: '2027-11-01T00:00:00Z' },
    { date: '2027-03-14', zone: 'America/New_York', midnightUtc: '2027-03-15T04:00:00Z' },
    { date: '2027-11-07', zone: 'America/New_York', midnightUtc: '2027-11-08T05:00:00Z' },
    { date: '2028-02-29', zone: 'Asia/Kathmandu', midnightUtc: '2028-02-29T18:15:00Z' },
    { date: '2028-02-29', zone: 'UTC', midnightUtc: '2028-03-01T00:00:00Z' },
  ];
  for (const { date, zone, midnightUtc } of cases) {
    const at = Date.parse(midnightUtc);
    for (const distance of [-1, 0, 1]) {
      now = at + distance;
      const label = `${date} ${zone} at ${distance}ms from the endpoint`;
      const response = await fixture.request('student-a', endpoint, 'POST', {
        operation: 'review', hours: 1, telegram: false, url: 'https://www.gov.uk/student-finance', endDate: date, endZone: zone,
      });
      assert.equal(response.status, distance < 0 ? 200 : 400, label);
      if (distance < 0) {
        const review = await response.json() as StudentWatchReview;
        assert.deepEqual(review.end, { date, zone, at }, label);
      }
    }
  }
});

test('Calendar date notation does not select a clock', async () => {
  const { parseBookingRequest } = await import('../lib/oron/calendar-booking.ts');
  const options = { now: Date.parse('2026-10-20T12:00:00Z'), timeZone: 'Europe/London' };
  const times = [
    { words: 'from 9:00 am to 10:00 am', start: '09:00', end: '10:00' },
    { words: 'from 1:40 pm to 2:05 pm', start: '13:40', end: '14:05' },
    { words: 'from 22:10 to 22:45', start: '22:10', end: '22:45' },
  ];
  for (const [day, weekday] of [[7, 'Saturday'], [11, 'Wednesday'], [18, 'Wednesday'], [28, 'Saturday']] as const) {
    const padded = String(day).padStart(2, '0');
    const isoDate = `2026-11-${padded}`;
    for (const date of [`${weekday} ${day} November 2026`, `${day} November 2026`, `${padded}/11/2026`, isoDate]) {
      const request = `Prepare a calendar event called Fixture for ${date}`;
      for (const time of times) {
        const message = `${request} ${time.words} Europe/London.`;
        const plan = parseBookingRequest(message, options);
        assert.ok(plan?.kind === 'draft', `${message} → ${JSON.stringify(plan)}`);
        assert.deepEqual([plan.payload.start, plan.payload.end],
          [`${isoDate}T${time.start}:00+00:00`, `${isoDate}T${time.end}:00+00:00`], message);
      }
      const missing = parseBookingRequest(request, options);
      assert.ok(missing?.kind === 'clarify', `${request} → ${JSON.stringify(missing)}`);
      assert.equal(missing.pending.missing, 'time', request);
    }
  }
});

test('Dead-link cleanup ignores tracking but preserves distinct resource queries', async () => {
  const { withoutDeadLinks } = await import('../lib/oron/format.ts');
  for (const host of ['venue.example', 'www.venue.example']) {
    for (const tracker of ['utm_source', 'fbclid', 'gclid', 'REF']) {
      for (const key of [null, 'edition']) {
        const dead = new URL('https://venue.example/programme');
        const candidate = new URL(`https://${host}/programme`);
        const distinct = new URL('https://venue.example/programme');
        if (key) {
          dead.searchParams.set(key, 'spring');
          candidate.searchParams.set(key, 'spring');
          distinct.searchParams.set(key, 'autumn');
        } else {
          distinct.pathname = '/schedule';
        }
        candidate.searchParams.set(tracker, 'sample');
        const reply: AssistantReply = {
          summary: candidate.href,
          sections: [{ title: 'Details', items: ['Doors at 5 pm', distinct.href] }],
          sources: [{ title: 'Unavailable', url: candidate.href }, { title: 'Alternative', url: distinct.href }],
          followUp: null,
        };
        const cleaned = withoutDeadLinks(reply, [dead.href]);
        assert.equal(cleaned.summary, 'That page is no longer available', candidate.href);
        assert.deepEqual(cleaned.sections, reply.sections, candidate.href);
        assert.deepEqual(cleaned.sources, [reply.sources[1]], candidate.href);
      }
    }
  }
});

test('Spoken commitment methods stay attached to the task and named person', async () => {
  const { extractStudentCommitment } = await import('../lib/oron/student-commitment-capture.ts');
  for (const recipient of ['Maya', 'Amélie', 'Noor Patel']) {
    for (const method of ['by this route', 'by this method', 'by hand', 'via courier']) {
      const task = `send the draft to ${recipient} ${method}`;
      for (const deadline of ['', ' by tomorrow at 16:00']) {
        const text = `Capture a commitment: ${task}${deadline}`;
        const captured = extractStudentCommitment(text, 'Europe/London', CLOCK);
        assert.deepEqual([captured.task, captured.person, captured.personState, captured.date, captured.time],
          [task, recipient, 'named', deadline ? '2026-11-28' : '', deadline ? '16:00' : ''], text);
      }
    }
  }
});

test('Unsupported spoken time zones preserve clock evidence without assigning a zone', async () => {
  const { extractStudentCommitment } = await import('../lib/oron/student-commitment-capture.ts');
  for (const zone of ['jst', 'hkt', 'pst', 'utc', 'gmt']) {
    const confirmedZone = zone === 'utc' || zone === 'gmt' ? zone.toUpperCase() : '';
    for (const [clock, canonical] of [['09:20', '09:20'], ['four pm', '16:00'], ['noon', '12:00']] as const) {
      for (const day of ['tomorrow', '2026-11-29']) {
        const date = day === 'tomorrow' ? confirmedZone ? '2026-11-28' : '' : day;
        const text = `I promised Maya I would call by ${day} at ${clock} ${zone}`;
        const captured = extractStudentCommitment(text, 'Europe/London', CLOCK);
        assert.deepEqual([captured.date, captured.time, captured.timeZone], [date, canonical, confirmedZone], text);
      }
    }
  }
});
