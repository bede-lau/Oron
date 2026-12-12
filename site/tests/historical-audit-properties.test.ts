import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { JobSchedule } from '../lib/oron/jobs.ts';

const STUDENT = 'student-a';
const OWNER = 'fixture-owner';
const DUE = Date.parse('2026-03-02T09:00:00Z');
const DAY = 86_400_000;

async function calendarConversation(t: TestContext) {
  const { googleFixture } = await import('./student-google-calendar-fixture.ts');
  const { studentWorkspace } = await import('../lib/oron/student-workspace.ts');
  const { studentDeliveryBinding } = await import('../lib/oron/student-telegram.ts');
  const { saveSettings } = await import('../lib/oron/store.ts');
  const { studentTelegramCalendarChat } = await import('../lib/oron/student-telegram-calendar.ts');
  const fixture = googleFixture();
  t.after(fixture.close);
  fixture.allowGoals([STUDENT]);
  const token = '123456:fixture_token_abcdefghijklmnopqrstuvwxyz';
  const url = 'https://student-fixture.chatgpt.site/api/telegram/webhook';
  Object.assign(fixture.config, { STUDENT_TELEGRAM_PARTICIPANTS: JSON.stringify([STUDENT]),
    TELEGRAM_WEBHOOK_URL: url, TELEGRAM_WEBHOOK_SECRET: 'fixture-webhook-secret-signed', TELEGRAM_BOT_TOKEN: token });
  await saveSettings('private-owner', { telegramChatId: '901', telegramUserId: '901', telegramTransport: 'webhook', telegramWebhookUrl: url });
  const workspace = await studentWorkspace(STUDENT);
  assert.equal(workspace.mode, 'student');
  const { grant } = workspace;
  const tag = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
  fixture.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run(`student-telegram-binding:${grant.scope}`, JSON.stringify({
    state: 'linked', actor: STUDENT, generation: grant.generation, version: crypto.randomUUID(), botId: '123456', botTag: tag, chatId: '101', userId: '101',
  }), Date.now());
  const binding = await studentDeliveryBinding(grant);
  assert.ok(binding);
  await fixture.connect(STUDENT, '100000000000000101');
  const say = (id: number, message: string) => studentTelegramCalendarChat(grant, binding, id, message);
  async function review(id: number) {
    const result = await say(id, 'my Google Calendar tomorrow in UTC');
    const code = /confirm calendar day ([a-f0-9]{8})/.exec(result?.text ?? '')?.[1];
    assert.ok(code, result?.text);
    return `confirm calendar day ${code}`;
  }
  return { say, review };
}

// The Google fixture installs its request-header shim before the scheduler or planner can load auth.
test('Partial Calendar pages preserve truthful empty and capped list states', async t => {
  const { say, review } = await calendarConversation(t);
  let count = 0, partial = false, reads = 0;
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await original(input, init);
    if (new URL(String(input)).pathname !== '/calendar/v3/calendars/primary/events') return response;
    assert.equal(init?.method ?? 'GET', 'GET');
    reads++;
    const body = await response.json() as { items: Record<string, unknown>[] };
    const items = Array.from({ length: count }, (_, index) => ({ ...body.items[0], id: `fixture-event-${index}`, summary: `Fixture event ${index}` }));
    return Response.json({ items, ...(partial ? { nextPageToken: 'more' } : {}) });
  });
  let update = 1;
  for (const hasNext of [true, false]) {
    for (const size of [0, 1, 9, 10, 11, 20]) {
      partial = hasNext;
      count = size;
      const label = `${hasNext ? 'partial' : 'complete'} page with ${size} records`;
      const previous = reads;
      const confirmation = await review(update++);
      assert.equal(reads, previous, label);
      const answer = await say(update++, confirmation);
      assert.ok(answer, label);
      assert.equal(reads, previous + 1, label);
      assert.equal(await answer.beforeSend?.(), true, label);
      assert.equal([...answer.text.matchAll(/Fixture event \d+/g)].length, Math.min(size, 10), label);
      assert.equal(answer.text.includes('No Google Calendar events found.'), !hasNext && size === 0, label);
      assert.equal(answer.text.includes('partial list with no events in this page'), hasNext && size === 0, label);
      assert.equal(answer.text.includes('Google returned a partial list.'), hasNext && size > 0, label);
      assert.equal(answer.text.includes('Showing the first 10 events.'), size > 10, label);
    }
  }
});

test('Older Calendar review requests cannot invalidate a newer confirmed result', async t => {
  const { say, review } = await calendarConversation(t);
  let update = 100;
  for (const gap of [2, 3, 7]) {
    const base = update;
    const confirmation = await review(base);
    const answer = await say(base + gap, confirmation);
    assert.equal(await answer?.beforeSend?.(), true, `confirmed at +${gap}`);
    for (let offset = 1; offset < gap; offset++) {
      const delayed = await say(base + offset, 'my Google Calendar today in UTC');
      assert.match(delayed?.text ?? '', /review is unavailable/, `+${offset} after +${gap}`);
      assert.equal(await answer?.beforeSend?.(), true, `+${offset} after +${gap}`);
    }
    await review(base + gap + 1);
    assert.equal(await answer?.beforeSend?.(), false, `a newer review supersedes +${gap}`);
    update += gap + 10;
  }
});

type DatabaseStatement = {
  bind: (...values: SQLInputValue[]) => DatabaseStatement;
  first: () => Promise<Record<string, SQLInputValue> | null>;
  all: () => Promise<{ results: Record<string, SQLInputValue>[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
};

async function jobRecords(t: TestContext) {
  const { env } = await import('cloudflare:workers');
  const runtime = env as Record<string, unknown>;
  const previous = { ...runtime };
  const sqlite = new DatabaseSync(':memory:');
  let before: { match: (sql: string) => boolean; run: () => void } | undefined;
  t.after(() => {
    for (const key of Object.keys(runtime)) {
      if (!(key in previous)) delete runtime[key];
    }
    Object.assign(runtime, previous);
    sqlite.close();
  });
  sqlite.exec(`CREATE TABLE records(id TEXT PRIMARY KEY, owner TEXT, kind TEXT, data TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE keys(key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)`);
  function prepare(sql: string, bindings: SQLInputValue[] = []): DatabaseStatement {
    return {
      bind: (...values) => prepare(sql, values),
      first: async () => sqlite.prepare(sql).get(...bindings) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...bindings) }),
      run: async () => {
        if (before?.match(sql)) {
          const { run } = before;
          before = undefined;
          run();
        }
        return { meta: { changes: Number(sqlite.prepare(sql).run(...bindings).changes) } };
      },
    };
  }
  runtime.DB = { prepare, batch: async (statements: DatabaseStatement[]) => {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  } };
  runtime.TELEGRAM_BOT_TOKEN = 'fixture-only';
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run(`settings:${OWNER}`, JSON.stringify({ telegramChatId: '101', telegramUserId: '101' }), DUE);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected external call during scheduler property'); });
  return { sqlite, beforeNext: (match: (sql: string) => boolean, run: () => void) => { before = { match, run }; } };
}

for (const phase of ['finish run', 'advance schedule']) test(`Delivered jobs survive ${phase} failures without another delivery`, async t => {
  const { sqlite, beforeNext } = await jobRecords(t);
  const { createJob, tickJobs, getJob, listJobRuns, JOB_LIMITS } = await import('../lib/oron/jobs.ts');
  const schedules: { schedule: JobSchedule; next: number | null }[] = [
    { schedule: { type: 'once', date: '2026-03-02', time: '09:00' }, next: null },
    { schedule: { type: 'daily', time: '09:00' }, next: DUE + DAY },
    { schedule: { type: 'weekly', weekday: 1, time: '09:00' }, next: DUE + 7 * DAY },
  ];
  for (const { schedule, next } of schedules) {
    const label = `${schedule.type}: ${phase}`;
    const job = await createJob(OWNER, { title: label, schedule, action: { type: 'reminder', text: 'Fixture reminder' }, timeZone: 'UTC', respectQuietHours: false }, DUE - 60_000);
    assert.equal(job.nextRunAt, DUE, label);
    let deliveries = 0, injected = false;
    const deliver = async () => { deliveries++; };
    const writeTarget = phase === 'finish run' ? "kind='job-run' AND id=? AND json_extract(data,'$.status')='running'" : "kind='job' AND id=? AND json_extract(data,'$.status')='active' AND json_extract(data,'$.nextRunAt')=?";
    beforeNext(sql => sql.startsWith('UPDATE') && sql.endsWith(writeTarget), () => {
      injected = true;
      throw new Error('Fixture bookkeeping interruption');
    });
    const failure: unknown = await tickJobs(OWNER, DUE + 1, deliver).then(() => null, error => error);
    assert.equal(injected, true, label);
    assert.equal(deliveries, 1, label);
    const failedEvents = () => sqlite.prepare("SELECT count(*) AS items FROM records WHERE kind='event' AND json_extract(data,'$.type')='job.run.failed'").get()?.items;
    assert.equal(failedEvents(), 0, label);
    assert.match(failure instanceof Error ? failure.message : '', /Fixture bookkeeping interruption/, label);
    const runs = () => listJobRuns(OWNER, job.id);
    assert.deepEqual((await runs()).map(run => run.status), [phase === 'finish run' ? 'running' : 'sent'], label);
    const beforeExpiry = await tickJobs(OWNER, DUE + 2, deliver);
    assert.equal(beforeExpiry.failed, 0, label);
    assert.equal(deliveries, 1, label);
    if (phase === 'finish run') {
      const recovered = await tickJobs(OWNER, DUE + JOB_LIMITS.leaseMs + 2, deliver);
      assert.equal(recovered.failed, 0, label);
      assert.deepEqual((await runs()).map(run => run.status), ['uncertain'], label);
      assert.equal((await getJob(OWNER, job.id))?.nextRunAt, null, label);
    } else {
      assert.deepEqual((await runs()).map(run => run.status), ['sent'], label);
      assert.equal((await getJob(OWNER, job.id))?.nextRunAt, next, label);
      assert.equal((await getJob(OWNER, job.id))?.status, next === null ? 'completed' : 'active', label);
    }
    assert.equal(deliveries, 1, label);
    assert.equal(failedEvents(), 0, label);
    sqlite.prepare("DELETE FROM records WHERE kind IN ('job','job-run','event','notice')").run();
  }
});

test('Acknowledging delivery recomputes an edited schedule even at the same millisecond', async t => {
  const { sqlite, beforeNext } = await jobRecords(t);
  const { createJob, getJob, jobRunId, acknowledgeRun } = await import('../lib/oron/jobs.ts');
  const original = { type: 'daily', time: '09:00' } as const;
  const variants: { schedule: JobSchedule; zone: string; next: string }[] = [
    { schedule: { type: 'daily', time: '11:30' }, zone: 'UTC', next: '2026-03-02T11:30:00Z' },
    { schedule: { type: 'weekly', weekday: 2, time: '10:00' }, zone: 'UTC', next: '2026-03-03T10:00:00Z' },
    { schedule: original, zone: 'Asia/Tokyo', next: '2026-03-03T00:00:00Z' },
    { schedule: original, zone: 'America/New_York', next: '2026-03-02T14:00:00Z' },
    { schedule: { type: 'weekly', weekday: 1, time: '12:15' }, zone: 'America/New_York', next: '2026-03-02T17:15:00Z' },
  ];
  const moment = DUE + 30_000;
  for (const { schedule, zone, next } of variants) {
    for (const held of [true, false]) {
      for (const received of [true, false]) {
        const label = `${schedule.type} ${schedule.time} ${zone}, held=${held}, received=${received}`;
        const job = await createJob(OWNER, { title: 'Original reminder', schedule: original, action: { type: 'reminder', text: 'Fixture reminder' }, timeZone: 'UTC' }, DUE - 60_000);
        const runId = jobRunId(job.id, DUE);
        sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(runId, OWNER, 'job-run', JSON.stringify({ jobId: job.id, scheduledFor: DUE, status: 'uncertain', startedAt: DUE, attempts: 1 }), DUE, moment);
        sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextRunAt',?,'$.lastRunStatus','uncertain'),updated_at=? WHERE id=?").run(held ? null : DUE, moment, job.id);
        let edited = false;
        beforeNext(sql => sql.startsWith("UPDATE records SET data=json_set(data,'$.nextRunAt'") && sql.includes("kind='job'"), () => {
          sqlite.prepare("UPDATE records SET data=json_set(data,'$.schedule',json(?),'$.timeZone',?,'$.title','Concurrent edit') WHERE id=?").run(JSON.stringify(schedule), zone, job.id);
          assert.equal(sqlite.prepare('SELECT updated_at FROM records WHERE id=?').get(job.id)?.updated_at, moment, label);
          edited = true;
        });
        assert.equal((await acknowledgeRun(OWNER, job.id, runId, received, moment)).status, received ? 'sent' : 'failed', label);
        assert.equal(edited, true, label);
        const current = await getJob(OWNER, job.id);
        assert.ok(current, label);
        assert.deepEqual([current.schedule, current.timeZone, current.title, current.nextRunAt],
          [schedule, zone, 'Concurrent edit', Date.parse(next)], label);
      }
    }
  }
});

test('Explicit yes-or-no Calendar requests preserve the complete short interval', async () => {
  const { parseAvailabilityRequest, isAvailabilityClarification, describeAvailability } = await import('../lib/oron/calendar-availability.ts');
  const options = { now: Date.parse('2026-11-28T12:00:00Z'), timeZone: 'Europe/London' };
  for (const [start, end, natural] of [['15:45', '16:00', '3:45 to 4 pm'], ['08:05', '08:15', '8:05 to 8:15 am'], ['19:55', '20:30', '7:55 to 8:30 pm']]) {
    const startMs = Date.parse(`2026-12-17T${start}:00Z`), endMs = Date.parse(`2026-12-17T${end}:00Z`);
    for (const clocks of [natural, `${start} to ${end}`]) {
      const message = `Am I free on Thursday 17 December 2026 from ${clocks} London time?`;
      const request = parseAvailabilityRequest(message, options);
      assert.ok(request && !isAvailabilityClarification(request), message);
      assert.deepEqual([request.fixedStart, request.durationMinutes, request.dayStart, request.dayEnd, request.assumed],
        [start, (endMs - startMs) / 60_000, start, end, []], message);
      const empty = { status: 'complete' as const, calendars: ['primary'], events: 0, busy: [] };
      const available = describeAvailability(request, empty, options.now);
      assert.deepEqual(available.slots.map(slot => [slot.start, slot.end]), [[startMs, endMs]], message);
      const occupied = describeAvailability(request, { ...empty, events: 1,
        busy: [{ calendarId: 'primary', allDay: false, start: endMs - 60_000, end: endMs + 60_000 }] }, options.now);
      assert.match(occupied.reply.summary, /is taken/, message);
      assert.ok(!occupied.slots.some(slot => slot.start === startMs && slot.end === endMs), message);
    }
  }
});

test('Explicit search summaries recover a two-step plan after an unnecessary link requirement', async () => {
  const { planWithModel } = await import('../lib/oron/workflow-planner.ts');
  const capabilities = ['web.search', 'reasoning.synthesize'];
  for (const query of ['the tallest mountains in Wales', 'the width of Saturn’s rings', 'what reserved example domains are for']) {
    for (const outcome of ['summarise the results', 'recap the findings in one sentence']) {
      const message = `Search the web for ${query}, and then ${outcome}.`;
      const input = { message, family: 'research-summary' as const, recentMessages: [], capabilities, notionTargets: [], candidate: null };
      const context = { message, availableCapabilities: new Set(capabilities), selectedSourceIds: null, requestedActions: [], notionTargets: [] };
      const planner = async () => ({ status: 'ok' as const, output: { status: 'unsupported', unsupported: ['links.read'] } });
      const plan = await planWithModel(planner, input, context);
      assert.equal(plan.kind, 'plan', message);
      assert.equal(plan.planningCalls, 1, message);
      assert.deepEqual(plan.plan.steps.map(step => step.module), ['web.research', 'evidence.synthesize'], message);
      assert.equal(plan.plan.slots.find(slot => slot.type === 'public_query')?.value, query, message);
      assert.equal((await planWithModel(planner, input, { ...context, selectedSourceIds: ['fixture-document'] })).kind, 'unsupported', message);
    }
  }
});
