import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnectionLifecycle, formatDisconnectDiagnostic, validatedWebVersion } from '../scripts/personal-inbox-bridge/connection.mjs';

class FakeTimers {
  nextId = 1;
  timeouts = new Map();
  intervals = new Map();
  setTimeout = (fn, delay) => { const id = this.nextId++; this.timeouts.set(id, { fn, delay }); return id; };
  clearTimeout = id => { this.timeouts.delete(id); };
  setInterval = (fn, delay) => { const id = this.nextId++; this.intervals.set(id, { fn, delay }); return id; };
  clearInterval = id => { this.intervals.delete(id); };
  fireTimeout(id = this.timeouts.keys().next().value) {
    const timer = this.timeouts.get(id); assert.ok(timer, 'expected a pending timeout');
    this.timeouts.delete(id); timer.fn();
  }
  tickIntervals() { for (const { fn } of [...this.intervals.values()]) fn(); }
}

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const current = { isLatest: true, version: [1051015291, 1, 2] };

test('only latest three-part safe-integer WhatsApp revisions validate', () => {
  assert.deepEqual(validatedWebVersion(current), current.version);
  assert.deepEqual(validatedWebVersion({ isLatest: true, version: [0, 0, 0] }), [0, 0, 0]);
  for (const result of [
    { isLatest: false, version: [1, 2, 3] },
    { isLatest: true, version: [1, 2] },
    { isLatest: true, version: [1, 2, Number.MAX_SAFE_INTEGER + 1] },
    { isLatest: true, version: [1, -1, 3] },
    null,
  ]) assert.throws(() => validatedWebVersion(result));
});

test('stale, unavailable, and malformed revisions fail closed and retry without exposing errors', async () => {
  for (const fetchVersion of [
    async () => { throw new Error('https://api.example/bot/secret-token'); },
    async () => ({ isLatest: false, version: [1043857760, 0, 0] }),
    async () => ({ isLatest: true, version: [1, '2', 3] }),
  ]) {
    const timers = new FakeTimers(); const connects = []; const diagnostics = [];
    const lifecycle = createConnectionLifecycle({ fetchVersion, connect: version => connects.push(version), timers, onUnavailable: () => diagnostics.push('revision unavailable') });
    await lifecycle.start();
    assert.deepEqual(connects, []);
    assert.equal(timers.timeouts.size, 1);
    assert.deepEqual(diagnostics, ['revision unavailable']);
    lifecycle.stop();
    assert.equal(timers.timeouts.size, 0);
  }
});

test('version fetch retries with bounded backoff and connects after a validated response', async () => {
  const timers = new FakeTimers(); const calls = []; const connects = []; const diagnostics = [];
  const lifecycle = createConnectionLifecycle({
    fetchVersion: async () => { calls.push('fetch'); if (calls.length === 1) throw new Error('private token must not escape'); return current; },
    connect: version => connects.push(version), timers, onUnavailable: () => diagnostics.push('retrying'), retryBaseMs: 20, retryMaxMs: 40,
  });
  await lifecycle.start();
  assert.deepEqual(connects, []);
  assert.equal([...timers.timeouts.values()][0].delay, 20);
  timers.fireTimeout(); await flush();
  assert.deepEqual(connects, [current.version]);
  assert.deepEqual(diagnostics, ['retrying']);
  assert.equal(JSON.stringify(diagnostics).includes('private token'), false);
  lifecycle.stop();
});

test('socket reconnect backoff persists until the socket has stayed open for the stable interval', async () => {
  const timers = new FakeTimers(); const connects = [];
  const lifecycle = createConnectionLifecycle({
    fetchVersion: async () => current,
    connect: version => connects.push(version),
    timers,
    retryBaseMs: 10,
    retryMaxMs: 40,
    stableConnectionMs: 60,
  });
  await lifecycle.start();
  assert.equal(connects.length, 1);

  lifecycle.markConnected();
  assert.equal(lifecycle.reconnect(), 10);
  timers.fireTimeout(); await flush();
  assert.equal(connects.length, 2);

  lifecycle.markConnected();
  assert.equal(lifecycle.reconnect(), 20, 'a short-lived open socket must retain the failure backoff');
  timers.fireTimeout(); await flush();
  assert.equal(connects.length, 3);

  lifecycle.markConnected();
  const stableTimer = [...timers.timeouts.entries()].find(([, timer]) => timer.delay === 60)?.[0];
  assert.ok(stableTimer, 'a stable-connection timer is armed after open');
  timers.fireTimeout(stableTimer); await flush();
  assert.equal(lifecycle.reconnect(), 10, 'a socket stable for the full interval resets the backoff');
  lifecycle.stop();
  assert.equal(timers.timeouts.size, 0);
});

test('disconnect diagnostic includes safe status categories and timing, never provider error text', () => {
  assert.equal(formatDisconnectDiagnostic(408, 12_400, 8_000), 'WhatsApp connection closed (408: connection_lost_or_timed_out; open 12s); retrying in 8s.');
  assert.equal(formatDisconnectDiagnostic(401, null, null), 'WhatsApp connection closed (401: logged_out; open unknown); not retrying.');
  assert.equal(formatDisconnectDiagnostic(9999, 0, 3_000), 'WhatsApp connection closed (unknown: unknown; open 0s); retrying in 3s.');
});

test('reconnect and one-shot polling do not overlap, and shutdown cancels both', async () => {
  const timers = new FakeTimers(); const connects = []; let pollCalls = 0; let releasePoll;
  const pollPending = new Promise(resolve => { releasePoll = resolve; });
  const lifecycle = createConnectionLifecycle({
    fetchVersion: async () => current, connect: version => connects.push(version),
    poll: () => { pollCalls++; return pollPending; }, timers,
  });
  await lifecycle.start();
  lifecycle.startPolling(); lifecycle.startPolling();
  assert.equal(timers.timeouts.size, 1);
  assert.equal([...timers.timeouts.values()][0].delay, 2_500);
  const pollTimer = timers.timeouts.keys().next().value;
  timers.fireTimeout(pollTimer); await flush();
  lifecycle.startPolling();
  assert.equal(timers.timeouts.size, 0, 'an in-flight poll cannot schedule an overlapping poll');
  assert.equal(pollCalls, 1);
  lifecycle.reconnect(); lifecycle.reconnect();
  assert.equal(timers.timeouts.size, 1, 'only one reconnect timeout is pending');
  lifecycle.startPolling();
  assert.equal(timers.timeouts.size, 1, 'a late socket-open event cannot restart polling during reconnect');
  releasePoll(); await flush();
  timers.fireTimeout(); await flush();
  assert.equal(connects.length, 2);
  lifecycle.startPolling();
  assert.equal(timers.timeouts.size, 1);
  lifecycle.stop();
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
});

test('transient inbox polling errors back off exponentially to one minute and reset after success', async () => {
  const timers = new FakeTimers(); const delays = []; let calls = 0;
  const lifecycle = createConnectionLifecycle({
    fetchVersion: async () => current, connect: () => {}, timers,
    poll: async () => { calls++; if (calls <= 7) { const error = new Error('private response body'); error.status = 500; throw error; } },
    onPollUnavailable: (status, delay) => delays.push([status, delay]),
  });
  await lifecycle.start(); lifecycle.startPolling();
  const expected = [2_500, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 2_500];
  for (const delay of expected) {
    assert.equal([...timers.timeouts.values()][0].delay, delay);
    timers.fireTimeout(); await flush();
  }
  assert.equal(calls, 9);
  assert.deepEqual(delays, [[500, 5_000], [500, 10_000], [500, 20_000], [500, 40_000], [500, 60_000], [500, 60_000], [500, 60_000]]);
  assert.equal(JSON.stringify(delays).includes('private response'), false);
  lifecycle.stop();
});

test('unauthorized inbox polling halts instead of retrying and reports only status', async () => {
  const timers = new FakeTimers(); const diagnostics = [];
  const lifecycle = createConnectionLifecycle({
    fetchVersion: async () => current, connect: () => {}, timers,
    poll: async () => { const error = new Error('secret token or response'); error.status = 403; throw error; },
    onPollUnauthorized: status => diagnostics.push(status),
  });
  await lifecycle.start(); lifecycle.startPolling(); timers.fireTimeout(); await flush();
  assert.deepEqual(diagnostics, [403]);
  assert.equal(timers.timeouts.size, 0);
  lifecycle.stop();
});

test('shutdown aborts an in-flight version lookup and prevents a late socket connect', async () => {
  const timers = new FakeTimers(); let receivedSignal; let finishFetch; const connects = [];
  const lifecycle = createConnectionLifecycle({
    fetchVersion: ({ signal }) => { receivedSignal = signal; return new Promise(resolve => { finishFetch = resolve; }); },
    connect: version => connects.push(version), timers,
  });
  const starting = lifecycle.start();
  lifecycle.stop();
  assert.equal(receivedSignal.aborted, true);
  finishFetch(current); await starting;
  assert.deepEqual(connects, []);
  assert.equal(timers.timeouts.size, 0);
});
