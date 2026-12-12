import assert from 'node:assert/strict';
import test from 'node:test';
import { studentTelegramFixture } from './student-telegram-fixture.ts';
import { studentFixture } from './student-workspace-fixture.ts';
import type { StudentStudyGoal, StudyGoalReview } from '../lib/oron/student-study-goals.ts';

const endpoint = '/api/student-workspace/study-goals';
const actor = 'student-a';

async function goalRequest<T>(fixture: ReturnType<typeof studentFixture>, operation?: object) {
  const response = await fixture.request(actor, endpoint, operation ? 'POST' : 'GET', operation);
  assert.equal(response.status, 200);
  return await response.json() as T;
}

for (const total of [19, 20, 21, 43]) {
  test(`Gmail scheduled review cleanup independently bounds two row classes at population ${total}`, async t => {
    const fixture = studentFixture();
    t.after(fixture.close);
    const { purgeStudentGmailLabelReviews } = await import('../lib/oron/student-gmail-label.ts');
    const { seal, unseal } = await import('../lib/oron/store.ts');
    const now = Date.parse('2026-11-24T11:00:00Z');
    const write = fixture.sqlite.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)');
    const key = (group: string, index: number) => 'student-gmail-label:' + group + '-' + String(index).padStart(3, '0');
    const terminal = ['review', 'closed', 'applied'];
    for (let index = total; index >= 0; index--) {
      const expires = index === total ? now + 1 : now;
      const updatedAt = Math.floor(index / 2);
      write.run(key('terminal', index), JSON.stringify({ phase: terminal[index % terminal.length], expires }), updatedAt);
      const pendingKey = key('pending', index);
      const sealed = await seal(JSON.stringify({
        selection: 'fixture selection', sourceKey: 'fixture source', sourceId: String(index),
        header: { subject: 'fixture subject', from: 'fixture sender', received: 'fixture date' },
        labelId: 'fixture label id', labelName: 'fixture label', account: 'fixture account',
      }), pendingKey);
      write.run(pendingKey, JSON.stringify({ phase: index % 2 ? 'checking' : 'uncertain', expires, sealed }), updatedAt);
    }
    const terminalKeys = () => fixture.sqlite
      .prepare("SELECT key FROM keys WHERE key GLOB 'student-gmail-label:terminal-*' ORDER BY key")
      .all().map(row => row.key);
    const minimized = () => fixture.sqlite
      .prepare("SELECT key,value FROM keys WHERE key GLOB 'student-gmail-label:pending-*' AND json_extract(value,'$.minimized')=1 ORDER BY key")
      .all();

    for (let processed = 0; processed < total;) {
      const expected = Math.min(20, total - processed);
      assert.deepEqual(await purgeStudentGmailLabelReviews(now), { deleted: expected, minimized: expected });
      processed += expected;
      assert.deepEqual(
        terminalKeys(),
        Array.from({ length: total - processed + 1 }, (_, offset) => key('terminal', offset + processed)),
      );
      assert.deepEqual(minimized().map(row => row.key), Array.from({ length: processed }, (_, index) => key('pending', index)));
    }
    for (const [index, row] of minimized().entries()) {
      const envelope = JSON.parse(String(row.value)) as { phase: string; sealed: string };
      const retained = JSON.parse(await unseal(envelope.sealed, String(row.key)));
      assert.equal(envelope.phase, 'uncertain');
      assert.equal(retained.sourceId, String(index));
      assert.equal(retained.labelId, 'fixture label id');
      assert.deepEqual(retained.header, { subject: '', from: '', received: '' });
      assert.equal(retained.selection, '');
    }
    assert.deepEqual(await purgeStudentGmailLabelReviews(now), { deleted: 0, minimized: 0 });
  });
}

const quietWindows = [
  {
    name: 'London in winter',
    zone: 'Europe/London',
    setup: '2026-11-25T17:45:00Z',
    quiet: '2026-11-25T23:45:00Z',
    morning: '2026-11-26T07:00:00Z',
  },
  {
    name: 'London in summer',
    zone: 'Europe/London',
    setup: '2027-07-21T16:45:00Z',
    quiet: '2027-07-21T22:45:00Z',
    morning: '2027-07-22T06:00:00Z',
  },
  {
    name: 'Tokyo across midnight',
    zone: 'Asia/Tokyo',
    setup: '2026-11-25T08:45:00Z',
    quiet: '2026-11-25T14:45:00Z',
    morning: '2026-11-25T22:00:00Z',
  },
];

for (const window of quietWindows) {
  for (const time of ['18:00', '23:00']) {
    test(`Study check-in quiet hours preserve its original window: ${window.name}, ${time}`, async t => {
      const fixture = await studentTelegramFixture();
      t.after(fixture.close);
      let now = Date.parse(window.setup);
      t.mock.method(Date, 'now', () => now);
      await fixture.link(actor, 101);
      const review = await goalRequest<StudyGoalReview>(fixture, {
        operation: 'review', title: 'Fixture check-in', nextStep: 'Read one page',
        schedule: { type: 'daily', time }, timeZone: window.zone, tone: 'gentle',
      });
      const goal = await goalRequest<StudentStudyGoal>(fixture, { operation: 'confirm', token: review.token });
      await goalRequest(fixture, { operation: 'enableTelegram', id: goal.id, version: goal.version });
      const { tickStudentStudyGoals } = await import('../lib/oron/student-study-delivery.ts');

      now = Date.parse(window.quiet);
      assert.equal((await tickStudentStudyGoals('private-owner', now, '/api/scheduler/tick')).deferred, 1);
      assert.equal(fixture.sends.length, 0);
      now = Date.parse(window.morning);
      const report = await tickStudentStudyGoals('private-owner', now, '/api/scheduler/tick');
      const expected = time === '18:00' ? 'missed' : 'sent';
      assert.equal(report[expected], 1);
      assert.equal(fixture.sends.length, expected === 'sent' ? 1 : 0);
      const { goals } = await goalRequest<{ goals: StudentStudyGoal[] }>(fixture);
      assert.equal(goals[0].telegram?.latest?.scheduledFor, review.nextDueAt);
      assert.equal(goals[0].telegram?.latest?.status, expected);
      await tickStudentStudyGoals('private-owner', now, '/api/scheduler/tick');
      assert.equal(fixture.sends.length, expected === 'sent' ? 1 : 0);
    });
  }
}

const recurringRevisions = [
  { before: { type: 'daily', time: '18:00' }, after: { type: 'daily', time: '19:00' } },
  { before: { type: 'weekly', weekday: 3, time: '18:00' }, after: { type: 'daily', time: '19:00' } },
  { before: { type: 'daily', time: '18:00' }, after: { type: 'weekly', weekday: 3, time: '19:00' } },
];

for (const { before, after } of recurringRevisions) {
  test(`Workspace-only study goal revision leaves delivery unset: ${before.type} to ${after.type}`, async t => {
    const fixture = studentFixture();
    t.after(fixture.close);
    fixture.allowGoals([actor]);
    t.mock.method(Date, 'now', () => Date.parse('2026-11-25T16:00:00Z'));
    t.mock.method(globalThis, 'fetch', () => assert.fail('Workspace-only revisions must stay in the local fixture'));
    const fields = { title: 'Fixture goal', nextStep: 'Read one page', timeZone: 'Europe/London', tone: 'gentle' };
    const createdReview = await goalRequest<StudyGoalReview>(fixture, { operation: 'review', ...fields, schedule: before });
    const created = await goalRequest<StudentStudyGoal>(fixture, { operation: 'confirm', token: createdReview.token });
    assert.equal(created.telegram, undefined);

    const revision = await goalRequest<StudyGoalReview>(fixture, {
      operation: 'reviewRevision', ...fields, nextStep: 'Read two pages', schedule: after,
      id: created.id, version: created.version,
    });
    const confirmation = { operation: 'confirm', token: revision.token };
    const revised = await goalRequest<StudentStudyGoal>(fixture, confirmation);
    assert.equal(revised.id, created.id);
    assert.notEqual(revised.version, created.version);
    assert.equal(revised.nextStep, 'Read two pages');
    assert.equal(revised.nextDueAt, revision.nextDueAt);
    assert.equal(revised.telegram, undefined);
    assert.deepEqual(await goalRequest<StudentStudyGoal>(fixture, confirmation), revised);
    assert.deepEqual(await goalRequest(fixture), { goals: [revised] });
  });
}
