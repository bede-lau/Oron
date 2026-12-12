import assert from 'node:assert/strict';
import { test } from 'node:test';
import { studentFixture } from './student-workspace-fixture.ts';
import { studentTelegramFixture } from './student-telegram-fixture.ts';
import type { JobSchedule } from '../lib/oron/jobs.ts';
import type { RecordItem } from '../lib/oron/store.ts';
import type { StudentRoutineSchedule } from '../lib/oron/student-workout-routine.ts';
import type { StudentDayResult } from '../lib/oron/student-reminder-brief.ts';
import type { StudentStudyGoal, StudyGoalReview } from '../lib/oron/student-study-goals.ts';

const { jobRunId, nextOccurrence, validateJobInput } = await import('../lib/oron/jobs.ts');
const { runtime, seal } = await import('../lib/oron/store.ts');
const { studyGoalView } = await import('../lib/oron/student-study-goals.ts');
const { tickStudentStudyGoals } = await import('../lib/oron/student-study-delivery.ts');
const { nextStudentGoalOccurrence, previousStudentGoalOccurrence, workoutSessionAt } = await import('../lib/oron/student-workout-routine.ts');

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
const weekdays = [0, 1, 2, 3, 4, 5, 6];
const utcDay = (instant: number) => Math.floor(instant / dayMs);
const weekdayAt = (instant: number) => ((utcDay(instant) + 4) % 7 + 7) % 7;
const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const anchors = [Date.UTC(2025, 11, 29), Date.UTC(2028, 1, 26)];

// Construct an independent series from ordinal UTC days and numeric offsets.
function utcSeries(anchor: number, minutesByWeekday: Map<number, number>): number[] {
  const series: number[] = [];
  for (let offset = -8; offset <= 17; offset++) {
    const midnight = anchor + offset * dayMs;
    const minute = minutesByWeekday.get(weekdayAt(midnight));
    if (minute !== undefined) series.push(midnight + minute * minuteMs);
  }
  return series;
}

function navigationProbes(anchor: number, series: number[]): number[] {
  const probes = [anchor, anchor + 155 * minuteMs, anchor + 5 * dayMs + 777 * minuteMs];
  for (const occurrence of series) {
    if (occurrence >= anchor && occurrence < anchor + 10 * dayMs) {
      probes.push(occurrence - 1, occurrence, occurrence + 1);
    }
  }
  return probes;
}

test('run identity separates job IDs and distinct safe integer occurrence instants', () => {
  const jobs = ['a', 'a:0', 'a:-9', 'job-run:a', 'α:β'];
  const instants = [Number.MIN_SAFE_INTEGER, -86_400_000, -1, 0, 1, 9, 60_000, 1_797_321_600_000, Number.MAX_SAFE_INTEGER];
  const observed = new Set<string>();
  for (const job of jobs) {
    for (const instant of instants) {
      const id = jobRunId(job, instant);
      assert.equal(id, jobRunId(job, instant));
      assert.ok(!observed.has(id), JSON.stringify({ job, instant }));
      observed.add(id);
    }
  }
});

test('a valid UTC one-shot occurrence is future only before its exact instant and retained thereafter', () => {
  for (const date of ['1999-12-31', '2000-02-29', '2026-12-31', '2028-02-29', '2028-03-01']) {
    for (const time of ['00:00', '09:13', '23:59']) {
      const at = Date.parse(`${date}T${time}:00Z`);
      const schedule = { type: 'once', date, time } as const;
      for (const lag of [-1, 0, 1, dayMs, 370 * dayMs]) {
        assert.equal(nextOccurrence(schedule, 'UTC', at + lag), lag < 0 ? at : null);
        assert.equal(nextStudentGoalOccurrence(schedule, 'UTC', at + lag), lag < 0 ? at : null);
        assert.equal(previousStudentGoalOccurrence(schedule, 'UTC', at + lag), lag >= 0 ? at : null);
      }
    }
  }
});

test('one-shot validation rejects Gregorian overflow and retains valid leap dates', () => {
  const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  for (const year of [2026, 2028, 2100, 2400]) {
    const monthLengths = [31, leap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for (const [monthIndex, length] of monthLengths.entries()) {
      for (const day of [length, length + 1]) {
        const date = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const schedule = { type: 'once', date, time: '09:00' } as const;
        const validate = () => validateJobInput({ title: 'Fixture', schedule, action: { type: 'reminder', text: 'Fixture' } }, 'UTC');
        if (day > length) assert.throws(validate, /Choose a valid date/, date);
        else {
          const parsed = validate();
          assert.deepEqual(parsed.schedule, schedule, date);
          assert.equal(nextOccurrence(parsed.schedule, 'UTC', Date.UTC(year, 0, 1)), Date.UTC(year, monthIndex, day, 9));
        }
      }
    }
  }
});

test('the owner jobs route rejects a rolled-over date without persisting a job', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2028, 1, 1) });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected fixture network request'); });
  const fixture = studentFixture();
  t.after(fixture.close);
  const submit = (date: string) => fixture.request('private-owner', '/api/jobs', 'POST', {
    title: 'Fixture', schedule: { type: 'once', date, time: '09:00' },
    action: { type: 'reminder', text: 'Fixture' }, timeZone: 'UTC',
  });
  const invalid = await submit('2028-02-30');
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json() as { error: string }).error, /Choose a valid date/);
  assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='job'").get()?.n, 0);
  const valid = await submit('2028-02-29');
  assert.equal(valid.status, 201);
  assert.equal((await valid.json() as { nextRunAt: number }).nextRunAt, Date.UTC(2028, 1, 29, 9));
  assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='job'").get()?.n, 1);
});

test('daily and weekly jobs match integer UTC recurrence across year and leap-month boundaries', () => {
  for (const anchor of anchors) {
    for (const minute of [0, 13, 540, 863, 1439]) {
      const time = clock(minute);
      const schedules: { schedule: JobSchedule; selected: number[] }[] = [
        { schedule: { type: 'daily', time }, selected: weekdays },
        ...weekdays.map(weekday => ({ schedule: { type: 'weekly' as const, weekday, time }, selected: [weekday] })),
      ];
      for (const { schedule, selected } of schedules) {
        const series = utcSeries(anchor, new Map(selected.map(weekday => [weekday, minute])));
        for (const at of navigationProbes(anchor, series)) {
          const expectedNext = series.find(occurrence => occurrence > at);
          const expectedPrevious = series.findLast(occurrence => occurrence <= at);
          assert.equal(nextOccurrence(schedule, 'UTC', at), expectedNext);
          assert.equal(nextStudentGoalOccurrence(schedule, 'UTC', at), expectedNext);
          assert.equal(previousStudentGoalOccurrence(schedule, 'UTC', at), expectedPrevious);
        }
      }
    }
  }
});

test('every nonempty set of distinct UTC workout weekdays navigates and identifies the actual session', () => {
  for (const anchor of anchors) {
    for (let mask = 1; mask < 2 ** weekdays.length; mask++) {
      const selected = weekdays.filter(weekday => mask & (1 << weekday));
      const minutesByWeekday = new Map(selected.map(weekday => [weekday, (weekday * 193 + 359) % 1440]));
      const schedule: StudentRoutineSchedule = {
        type: 'routine',
        slots: selected.map(weekday => ({ weekday, time: clock(minutesByWeekday.get(weekday)!), label: `weekday-${weekday}` })),
      };
      const series = utcSeries(anchor, minutesByWeekday);
      for (const at of navigationProbes(anchor, series)) {
        const next = nextStudentGoalOccurrence(schedule, 'UTC', at);
        const previous = previousStudentGoalOccurrence(schedule, 'UTC', at);
        assert.equal(next, series.find(occurrence => occurrence > at));
        assert.equal(previous, series.findLast(occurrence => occurrence <= at));
        assert.ok(next !== null && next > at);
        assert.ok(previous !== null && previous <= at);
        assert.equal(workoutSessionAt(schedule, 'UTC', next), `weekday-${weekdayAt(next)}`);
        assert.equal(workoutSessionAt(schedule, 'UTC', previous), `weekday-${weekdayAt(previous)}`);
      }
    }
  }
});

test('daily recurrence uses the selected local occurrence through a gap and a fold', () => {
  const cases = [
    { zone: 'America/New_York', time: '02:30', occurrence: '2026-03-08T07:00Z', following: '2026-03-09T06:30Z' },
    { zone: 'Europe/London', time: '01:30', occurrence: '2026-10-25T01:30Z', following: '2026-10-26T01:30Z' },
  ];
  for (const { zone, time, occurrence, following } of cases) {
    const schedule = { type: 'daily', time } as const;
    const at = Date.parse(occurrence);
    assert.equal(nextOccurrence(schedule, zone, at - 1), at);
    assert.equal(nextOccurrence(schedule, zone, at), Date.parse(following));
    assert.equal(previousStudentGoalOccurrence(schedule, zone, at), at);
    assert.equal(previousStudentGoalOccurrence(schedule, zone, Date.parse(following) - 1), at);
  }
});

test('a retained deferred study occurrence stays monotone as later regular times come due', async t => {
  const environment = runtime();
  const original = environment.TOKEN_ENCRYPTION_KEY;
  environment.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString('base64');
  t.after(() => { environment.TOKEN_ENCRYPTION_KEY = original; });
  const grant = { actor: 'fixture-student', owner: 'fixture-owner', scope: 'fixture-scope', generation: null };
  const id = 'fixture-study-goal';
  const regular = Date.UTC(2028, 1, 29, 9);
  const deferred = regular + 30 * minuteMs;
  const stored = {
    title: 'Fixture goal', nextStep: 'Fixture step', tone: 'gentle', timeZone: 'UTC',
    schedule: { type: 'daily', time: '09:00' }, status: 'active', nextDueAt: deferred,
    lastCheckedAt: null, deferredFrom: regular,
  };
  const payload = await seal(JSON.stringify(stored), `${grant.scope}:study-goal:${id}`);
  const row: RecordItem = { id, createdAt: regular, updatedAt: regular, payload, version: 'fixture-version' };
  const notDue = await studyGoalView(grant, row, deferred - 1);
  assert.equal(notDue.due, false);
  assert.equal(notDue.stepOccurrence, undefined);
  let last = deferred;
  for (let day = 0; day <= 7; day++) {
    for (const minuteOffset of [30, 60, 600, 1410]) {
      const at = regular + day * dayMs + minuteOffset * minuteMs;
      const goal = await studyGoalView(grant, row, at);
      const expected = Math.max(deferred, regular + Math.floor((at - regular) / dayMs) * dayMs);
      assert.equal(goal.due, true);
      assert.equal(goal.nextDueAt, deferred);
      assert.equal(goal.stepOccurrence, expected);
      assert.ok(expected >= last);
      last = expected;
    }
  }
});


const skippedDateZone = 'Pacific/Apia';
const displacedAt = Date.parse('2011-12-30T10:00:00Z');
const fridaySession = { weekday: 5, time: '09:00', label: 'Friday workout' };

function apiaRoutine(...otherSlots: StudentRoutineSchedule['slots']): StudentRoutineSchedule {
  return { type: 'routine', slots: [fridaySession, ...otherSlots] };
}

test('a workout displaced into a later date recovers the nominal label for its exact epoch', () => {
  const saturdaySession = { weekday: 6, time: '09:00', label: 'Saturday workout' };
  const saturdayAt = Date.parse('2011-12-30T19:00:00Z');
  for (const schedule of [apiaRoutine(), apiaRoutine(saturdaySession)]) {
    assert.equal(nextStudentGoalOccurrence(schedule, skippedDateZone, displacedAt - 1), displacedAt);
    assert.equal(previousStudentGoalOccurrence(schedule, skippedDateZone, displacedAt), displacedAt);
    assert.equal(workoutSessionAt(schedule, skippedDateZone, displacedAt), fridaySession.label);
    assert.equal(workoutSessionAt(schedule, skippedDateZone, displacedAt - 1), undefined);
    assert.equal(workoutSessionAt(schedule, skippedDateZone, displacedAt + 1), undefined);
  }
  const twoDays = apiaRoutine(saturdaySession);
  assert.equal(nextStudentGoalOccurrence(twoDays, skippedDateZone, displacedAt), saturdayAt);
  assert.equal(workoutSessionAt(twoDays, skippedDateZone, saturdayAt), saturdaySession.label);
});

test('a coincident exact session on the effective date retains its established priority', () => {
  const saturday = { weekday: 6, time: '00:00', label: 'Saturday midnight' };
  for (const slots of [[fridaySession, saturday], [saturday, fridaySession]]) {
    const schedule: StudentRoutineSchedule = { type: 'routine', slots };
    assert.equal(nextStudentGoalOccurrence(schedule, skippedDateZone, displacedAt - 1), displacedAt);
    assert.equal(previousStudentGoalOccurrence(schedule, skippedDateZone, displacedAt), displacedAt);
    assert.equal(nextStudentGoalOccurrence(schedule, skippedDateZone, displacedAt), Date.parse('2012-01-05T19:00:00Z'));
    assert.equal(workoutSessionAt(schedule, skippedDateZone, displacedAt), saturday.label);
  }
});

test('ordinary same-date clock gaps and both sides of an autumn fold preserve exact label matching', () => {
  const cases = [
    { zone: 'America/New_York', time: '02:30', selected: '2026-03-08T07:00Z', unselected: '2026-03-08T07:30Z' },
    { zone: 'Europe/London', time: '01:30', selected: '2026-10-25T01:30Z', unselected: '2026-10-25T00:30Z' },
  ];
  for (const { zone, time, selected, unselected } of cases) {
    const label = 'Sunday workout';
    const schedule: StudentRoutineSchedule = { type: 'routine', slots: [{ weekday: 0, time, label }] };
    const at = Date.parse(selected);
    assert.equal(nextStudentGoalOccurrence(schedule, zone, at - 1), at);
    assert.equal(previousStudentGoalOccurrence(schedule, zone, at), at);
    assert.equal(workoutSessionAt(schedule, zone, at), label);
    assert.equal(workoutSessionAt(schedule, zone, Date.parse(unselected)), undefined);
  }
});

test('a shifted workout retains its label in the day brief, reminder and recorded outcome', async t => {
  let now = displacedAt - 2 * 60 * minuteMs;
  t.mock.method(Date, 'now', () => now);
  const fixture = await studentTelegramFixture();
  t.after(fixture.close);
  const student = 'student-a';
  await fixture.link(student, 101);
  const endpoint = '/api/student-workspace/study-goals';
  const review = await fixture.request(student, endpoint, 'POST', {
    operation: 'review', title: 'Fixture movement', nextStep: 'Prepare the mat', tone: 'gentle',
    schedule: apiaRoutine(), timeZone: skippedDateZone,
  });
  assert.equal(review.status, 200, await review.clone().text());
  const reviewed = await review.json() as StudyGoalReview;
  assert.equal(reviewed.nextDueAt, displacedAt);
  const saved = await fixture.request(student, endpoint, 'POST', { operation: 'confirm', token: reviewed.token });
  assert.equal(saved.status, 200, await saved.clone().text());
  const goal = await saved.json() as StudentStudyGoal;
  const web = (input?: object) => fixture.request(student, endpoint, input ? 'POST' : 'GET', input);
  const enabled = await web({ operation: 'enableTelegram', id: goal.id, version: goal.version });
  assert.equal(enabled.status, 200, await enabled.clone().text());
  const currentGoal = async () => ((await (await web()).json()) as { goals: StudentStudyGoal[] }).goals[0];
  const startCount = fixture.sends.length;
  now = displacedAt;

  await t.test('the private day brief labels the shifted midnight slot', async () => {
    const day = await fixture.request(student, `/api/student-workspace/day?day=today&zone=${encodeURIComponent(skippedDateZone)}`);
    assert.equal(day.status, 200);
    const brief = await day.json() as StudentDayResult;
    assert.equal(brief.date, '2011-12-31');
    assert.deepEqual(brief.items?.map(item => [item.at, item.title]), [[displacedAt, 'Fixture movement · Friday workout']]);
  });

  await t.test('the simulated reminder uses the nominal label and one persisted delivery identity', async () => {
    const held = await tickStudentStudyGoals('private-owner', now, '/internal/serviceTick');
    assert.equal(held.deferred, 1);
    assert.equal(fixture.sends.length, startCount);
    now += 7 * 60 * minuteMs;
    const wake = await tickStudentStudyGoals('private-owner', now, '/internal/serviceTick');
    assert.equal(wake.sent, 1);
    assert.equal(fixture.sends.length, startCount + 1);
    assert.match(fixture.sends.at(-1)!.text, /Session: Friday workout/);
    assert.equal((await currentGoal()).telegram?.latest?.scheduledFor, displacedAt);
    assert.equal((await tickStudentStudyGoals('private-owner', now, '/internal/serviceTick')).sent, 0);
    assert.equal(fixture.sends.length, startCount + 1);
  });

  await t.test('the workspace records completion for the original epoch and label', async () => {
    const current = await currentGoal();
    assert.equal(current.stepOccurrence, displacedAt);
    const recorded = await web({ operation: 'completeStep', id: current.id, version: current.version, occurrence: displacedAt });
    assert.equal(recorded.status, 200, await recorded.clone().text());
    const completed = await recorded.json() as StudentStudyGoal;
    assert.deepEqual(completed.workoutHistory, [{ status: 'completed', scheduledFor: displacedAt, recordedAt: now, session: fridaySession.label }]);
  });
});
