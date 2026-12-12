import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import {
  createService, LIMITS, sendStudentTopicWatchWake, sendTick, STUDENT_TOPIC_WATCH_PATH, TICK_PATH,
} from '../index.mjs';

const origin = 'https://scheduler-fixture.invalid';
const secret = 'scheduler-test-fixture-only'.repeat(2);
const epoch = Date.UTC(2026, 11, 3, 9);
const minuteMs = 60_000;
const ordinarySuccess = () => Response.json({ ok: true });
const topicSuccess = () => Response.json({ ok: true, checked: 2, changes: 1, sent: 1, failed: 0 });

function laneFor(url) {
  const path = new URL(url).pathname;
  if (path === TICK_PATH) return 'tick';
  if (path === STUDENT_TOPIC_WATCH_PATH) return 'topic';
  assert.fail(`unexpected fixture path ${path}`);
}

async function stateFixture(t, interval = LIMITS.minIntervalMs) {
  const directory = await mkdtemp(join(tmpdir(), 'oron-scheduler-invariants-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { enabled: true, studentTopicWatchWorker: true, siteUrl: origin, secret, interval, stateFile: join(directory, 'state.json') };
}

function eventsFixture() {
  const events = [];
  const waits = [];
  return {
    events,
    log(line) {
      events.push(JSON.parse(line));
      while (waits.length && waits[0].count <= events.length) waits.shift().resolve();
    },
    async drained(count) {
      if (events.length < count) await new Promise(resolve => waits.push({ count, resolve }));
      // The scheduled callback re-arms after its wake promise and finally handler resolve.
      await nextTurn();
    },
  };
}

test('both lanes accept only applicable retry headers and cap seconds and exact HTTP dates', async () => {
  const config = { siteUrl: origin, secret };
  const distant = new Date(epoch + 24 * 60 * minuteMs).toUTCString();
  const moderate = new Date(epoch + 95_000).toUTCString();
  const past = new Date(epoch - 1_000).toUTCString();
  const cases = [
    [429, '1', 1_000], [503, moderate, 95_000], [503, distant, LIMITS.backoffMaxMs],
    [429, '9999999999999999999999999999', LIMITS.backoffMaxMs],
    [503, past, undefined], [503, '1.5', undefined], [503, '9999-01-01', undefined],
    [500, '300', undefined], [404, moderate, undefined],
  ];
  for (const send of [sendTick, sendStudentTopicWatchWake]) {
    for (const [status, header, expected] of cases) {
      const result = await send(config, async () => new Response(null, { status, headers: { 'retry-after': header } }), epoch);
      assert.equal(result.retryAfterMs, expected, `${send.name}, ${status}, ${header}`);
      assert.equal(result.at, epoch);
    }
  }
  const body = () => Response.json({ ok: true, degraded: { category: 'fixture', retryAfterMs: LIMITS.backoffMaxMs * 3 } });
  assert.equal((await sendTick(config, body, epoch)).retryAfterMs, LIMITS.backoffMaxMs);
});

test('cooperative transport aborts at each lane deadline and reports the interrupted phase', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: epoch });
  const config = { siteUrl: origin, secret };
  for (const [send, timeout] of [[sendTick, LIMITS.requestTimeoutMs], [sendStudentTopicWatchWake, LIMITS.studentTopicWatchTimeoutMs]]) {
    let observed;
    const attempt = send(config, async (_url, { signal }) => {
      observed = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }, Date.now());
    t.mock.timers.tick(timeout - 1);
    assert.equal(observed.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(observed.aborted, true);
    const result = await attempt;
    assert.equal(result.ok, false);
    assert.equal(result.accepted, false);
    assert.equal(result.error, 'timeout');
    assert.deepEqual(result.failure, { phase: 'request', category: 'deadline' });
  }
});

function laneHealth(service, lane) {
  const health = service.health();
  return lane === 'tick'
    ? { count: health.ticks, failures: health.failures, delay: health.nextDelayMs, status: health.lastStatus }
    : { count: health.studentTopicWatchRuns, failures: health.studentTopicWatchFailures,
      delay: health.studentTopicWatchNextDelayMs, status: health.studentTopicWatchLastStatus };
}

test('each lane grows its own ordinary failure delay, saturates, and resets on success', async t => {
  for (const interval of [LIMITS.minIntervalMs, LIMITS.backoffMaxMs / 2, LIMITS.backoffMaxMs]) {
    const config = await stateFixture(t, interval);
    const successful = { tick: false, topic: false };
    const service = createService(config, { log: () => {}, now: () => epoch, fetchImpl: async url => {
      const lane = laneFor(url);
      if (!successful[lane]) return new Response(null, { status: 500 });
      return lane === 'tick' ? ordinarySuccess() : topicSuccess();
    } });
    await service.start();
    await service.stop(); // Drive individual wake transitions without arming the automatic timers.
    for (const [lane, wake] of [['tick', service.tickOnce], ['topic', service.studentTopicWatchOnce]]) {
      const other = lane === 'tick' ? 'topic' : 'tick';
      const unchanged = laneHealth(service, other);
      let previous = interval;
      for (let failures = 1; failures <= 8; failures++) {
        await wake();
        const actual = laneHealth(service, lane);
        assert.equal(actual.count, failures);
        assert.equal(actual.failures, failures);
        assert.equal(actual.status, 'failed:500');
        assert.equal(actual.delay, Math.min(LIMITS.backoffMaxMs, 2 * previous));
        assert.ok(actual.delay >= previous && actual.delay <= LIMITS.backoffMaxMs);
        assert.deepEqual(laneHealth(service, other), unchanged);
        previous = actual.delay;
      }
      assert.equal(previous, LIMITS.backoffMaxMs);
      successful[lane] = true;
      await wake();
      assert.deepEqual(laneHealth(service, lane), { count: 9, failures: 0, delay: interval, status: 'ok' });
      assert.deepEqual(laneHealth(service, other), unchanged);
    }
  }
});

test('automatic wakes progress from each completion while a different lane has a pending reply', { timeout: 20_000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: epoch });
  const config = await stateFixture(t);
  const log = eventsFixture();
  const dispatches = [];
  const calls = { tick: 0, topic: 0 };
  let releasePrimary;
  const mainReply = new Promise(resolve => { releasePrimary = resolve; });
  const service = createService(config, { now: Date.now, log: log.log, fetchImpl: async url => {
    const lane = laneFor(url);
    const count = ++calls[lane];
    dispatches.push([lane, Date.now() - epoch]);
    if (lane === 'tick') return count === 1 ? mainReply : ordinarySuccess();
    return count === 2 ? new Response(null, { status: 503, headers: { 'retry-after': '60' } }) : topicSuccess();
  } });
  await service.start();
  t.after(async () => { releasePrimary(ordinarySuccess()); await service.stop(); });
  const advanceTo = offset => t.mock.timers.tick(epoch + offset - Date.now());

  advanceTo(14_999);
  assert.deepEqual(dispatches, []);
  advanceTo(15_000);
  await log.drained(1);
  assert.deepEqual(dispatches, [['tick', 15_000], ['topic', 15_000]]);
  const current = service.tickOnce();
  assert.equal(service.tickOnce(), current);
  assert.equal(service.health().ticks, 0);
  assert.equal(service.health().studentTopicWatchLastAt, epoch + 15_000);

  advanceTo(30_000);
  await log.drained(2);
  assert.deepEqual(laneHealth(service, 'topic'), { count: 2, failures: 1, delay: minuteMs, status: 'failed:503' });
  assert.deepEqual(laneHealth(service, 'tick'), { count: 0, failures: 0, delay: config.interval, status: 'never' });
  assert.equal(service.health().lastTickAt, null);

  advanceTo(33_000);
  releasePrimary(Response.json({ ok: true, degraded: { segment: 'fixture', category: 'slow', retryAfterMs: 45_000 } }));
  await current;
  await log.drained(3);
  assert.deepEqual(laneHealth(service, 'tick'), { count: 1, failures: 0, delay: 45_000, status: 'degraded:slow' });
  assert.equal(service.health().lastTickAt, epoch + 15_000, 'health reports the dispatch timestamp');
  assert.equal((JSON.parse(await readFile(config.stateFile, 'utf8'))).lastStatus, 'degraded:slow');

  advanceTo(77_999);
  assert.equal(dispatches.length, 3);
  advanceTo(78_000);
  await log.drained(4);
  assert.deepEqual(laneHealth(service, 'tick'), { count: 2, failures: 0, delay: config.interval, status: 'ok' });
  assert.deepEqual(laneHealth(service, 'topic'), { count: 2, failures: 1, delay: minuteMs, status: 'failed:503' });
  advanceTo(89_999);
  assert.equal(dispatches.length, 4);
  advanceTo(90_000);
  await log.drained(5);
  assert.deepEqual(laneHealth(service, 'topic'), { count: 3, failures: 0, delay: config.interval, status: 'ok' });
  assert.deepEqual(dispatches, [['tick', 15_000], ['topic', 15_000], ['topic', 30_000], ['tick', 78_000], ['topic', 90_000]]);
  assert.deepEqual(log.events.map(event => event.status), ['ok', 'failed:503', 'degraded:slow', 'ok', 'ok']);
  await service.stop();
  advanceTo(300_000);
  assert.equal(dispatches.length, 5);
});

test('an unhinted failure cannot accelerate either autonomous lane below a long configured cadence', { timeout: 20_000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: epoch });
  const config = await stateFixture(t, LIMITS.maxIntervalMs);
  const log = eventsFixture();
  const dispatches = [];
  const counts = { tick: 0, topic: 0 };
  const service = createService(config, { now: Date.now, log: log.log, fetchImpl: async url => {
    const lane = laneFor(url);
    dispatches.push([lane, Date.now() - epoch]);
    if (++counts[lane] === 1) return new Response(null, { status: 503 });
    return lane === 'tick' ? ordinarySuccess() : topicSuccess();
  } });
  await service.start();
  t.after(() => service.stop());
  const advanceTo = offset => t.mock.timers.tick(epoch + offset - Date.now());
  advanceTo(config.interval);
  await log.drained(2);
  assert.deepEqual(dispatches, [['tick', config.interval], ['topic', config.interval]]);
  advanceTo(config.interval + LIMITS.backoffMaxMs);
  assert.equal(dispatches.length, 2, 'the retry cap cannot move the next dispatch earlier');
  assert.equal(service.health().nextDelayMs, config.interval);
  assert.equal(service.health().studentTopicWatchNextDelayMs, config.interval);
  advanceTo(2 * config.interval - 1);
  assert.equal(dispatches.length, 2);
  advanceTo(2 * config.interval);
  await log.drained(4);
  const nextWakes = dispatches.slice(2).sort(([left], [right]) => left.localeCompare(right));
  assert.deepEqual(nextWakes, [['tick', 2 * config.interval], ['topic', 2 * config.interval]]);
  await service.stop();
});

test('ordinary wake only accepts an explicit successful acknowledgement on a successful response', async () => {
  const config = { siteUrl: origin, secret };
  const mismatches = [];
  for (const status of [200, 202, 400, 429, 503]) {
    for (const ok of [true, false, undefined, null, 0, 1, 'true', 'false', [], {}]) {
      for (const duplicate of [undefined, true, false, 1, 'false', [], null]) {
        const result = await sendTick(config, async () => Response.json({ ok, duplicate }, { status }), epoch);
        const accepted = status < 300 && ok === true && (duplicate === undefined || typeof duplicate === 'boolean');
        if (result.accepted !== accepted || result.duplicate !== (accepted && duplicate === true))
          mismatches.push({ status, ok, duplicate });
      }
    }
  }
  assert.equal(mismatches.length, 0, JSON.stringify(mismatches.slice(0, 3)));
});

test('invalid acknowledgements advance backoff and never persist a healthy tick', async t => {
  const config = await stateFixture(t);
  const replies = [{ok:'false'}, {ok:true,duplicate:'false'}, {ok:true,degraded:'not-an-object'},
    {ok:true,duplicate:true,degraded:{category:'parse'}}, {ok:true}];
  const service = createService(config, {log: () => {}, fetchImpl: async () => Response.json(replies.shift())});
  await service.start();
  await service.stop();
  for (let i = 1; i <= 4; i++) {
    const result = await service.tickOnce();
    assert.equal(result.accepted, false);
    assert.equal(result.error, 'invalid_response');
    assert.equal(service.health().failures, i);
    assert.equal(service.health().nextDelayMs, config.interval * 2 ** i);
    assert.equal(JSON.parse(await readFile(config.stateFile, 'utf8')).lastStatus, 'failed:invalid_response');
  }
  await service.tickOnce();
  assert.equal(service.health().failures, 0);
  assert.equal(service.health().nextDelayMs, config.interval);
});

test('only known degradation categories reach logs, health and restart state', async t => {
  const config = await stateFixture(t);
  const logs = [];
  let category;
  const service = createService(config, {log: line => logs.push(line), fetchImpl: async () =>
    Response.json({ok:true, degraded:{segment:'delivery',category}})});
  await service.start();
  await service.stop();
  for (const input of ['database_json','database_schema','database_limit','database_other','http_429','parse','unknown',
    'fixture-private','unexpected response text', ['fixture-private'], {detail:'fixture-private'}, 'http_799']) {
    category = input;
    const result = await service.tickOnce();
    const expected = typeof input === 'string' && /^(database_|parse|http_429|unknown)/.test(input) ? input : 'unknown';
    assert.equal(result.degraded.category, expected);
    assert.equal(service.health().lastStatus, 'degraded:' + expected);
    assert.equal(JSON.parse(await readFile(config.stateFile, 'utf8')).lastStatus, 'degraded:' + expected);
    assert.equal(JSON.parse(logs.at(-1)).status, 'degraded:' + expected);
  }
});

test('both response readers enforce byte limits across arbitrary splits and cancel oversized bodies', async () => {
  const config = { siteUrl: origin, secret };
  const data = { ok:true, checked:2, changes:1, sent:1, failed:0, text:'✓' };
  const payload = Buffer.from(JSON.stringify(data));
  for (const send of [sendTick,sendStudentTopicWatchWake]) {
    for (const size of [LIMITS.maxBodyChars, LIMITS.maxBodyChars+1]) {
      const bytes = Buffer.concat([payload, Buffer.alloc(size-payload.length, 32)]);
      for (const split of [1, payload.indexOf(0xe2)+1, payload.length, size-1]) {
        let cancelled = false;
        const result = await send(config, async () => new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.subarray(0,split));
            controller.enqueue(bytes.subarray(split));
            if (size === LIMITS.maxBodyChars) controller.close();
          },
          cancel(){cancelled=true;},
        })), epoch);
        assert.equal(result.accepted, size === LIMITS.maxBodyChars);
        assert.equal(cancelled, size > LIMITS.maxBodyChars);
        if (cancelled) assert.deepEqual(result.failure, {phase:'body_limit',category:'size_limit'});
      }
    }
  }
});

test('restart redacts previously persisted unrecognized degradation categories before the first dispatch', async t => {
  const config = await stateFixture(t);
  const {writeFile} = await import('node:fs/promises');
  for (const category of ['database_schema','parse','http_409','fixture-private-notice']) {
    await writeFile(config.stateFile, JSON.stringify({ticks:7, lastStatus:'degraded:'+category}));
    const service = createService(config, {log: () => {}});
    await service.start();
    await service.stop();
    const expected = category.startsWith('fixture') ? 'degraded:unknown' : 'degraded:'+category;
    assert.equal(service.health().lastStatus, expected);
    assert.equal(JSON.parse(await readFile(config.stateFile,'utf8')).lastStatus, expected);
    assert.equal(service.health().ticks, 7);
  }
});

test('an overload receipt preserves its safe classification on HTTP failure', async () => {
  const degraded = {segment:'delivery', category:'database_overload'};
  const result = await sendTick({siteUrl:origin, secret}, async () =>
    Response.json({ok:false, duplicate:false, degraded:{...degraded, retryAfterMs:120000}},
      {status:503, headers:{'Retry-After':'60'}}));
  assert.equal(result.accepted, false);
  assert.equal(result.ok, false);
  assert.equal(result.retryAfterMs, 120000);
  assert.deepEqual(result.degraded, degraded);
});

test('failure to persist a tick cannot discard a received retry window', async t => {
  const config = await stateFixture(t);
  const service = createService(config, {log: () => {}, fetchImpl:async () =>
    new Response(null, {status:503,headers:{'Retry-After':'120'}})});
  await service.start();
  await service.stop();
  const file = config.stateFile;
  config.stateFile = join(file,'cannot-write');
  await assert.rejects(service.tickOnce(), { code: /^(?:EEXIST|ENOTDIR)$/ });
  assert.equal(service.health().nextDelayMs, 120000);
  config.stateFile = file;
  const result = await service.tickOnce();
  assert.equal(result.status, 503);
  assert.equal(JSON.parse(await readFile(file,'utf8')).ticks, 2);
});
