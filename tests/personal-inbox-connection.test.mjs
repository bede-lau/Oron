import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnectionLifecycle, validatedWebVersion } from '../scripts/personal-inbox-bridge/connection.mjs';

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

test('reconnect and polling timers do not overlap, and shutdown cancels both', async () => {
  const timers = new FakeTimers(); const connects = []; let pollCalls = 0; let releasePoll;
  const pollPending = new Promise(resolve => { releasePoll = resolve; });
  const lifecycle = createConnectionLifecycle({
    fetchVersion: async () => current, connect: version => connects.push(version),
    poll: () => { pollCalls++; return pollPending; }, timers,
  });
  await lifecycle.start();
  lifecycle.startPolling(); lifecycle.startPolling();
  assert.equal(timers.intervals.size, 1);
  timers.tickIntervals(); await flush();
  timers.tickIntervals(); await flush();
  assert.equal(pollCalls, 1, 'a slow poll cannot overlap itself');
  lifecycle.reconnect(); lifecycle.reconnect();
  assert.equal(timers.timeouts.size, 1, 'only one reconnect timeout is pending');
  assert.equal(timers.intervals.size, 0, 'polling stops while reconnecting');
  lifecycle.startPolling();
  assert.equal(timers.intervals.size, 0, 'a late socket-open event cannot restart polling during reconnect');
  releasePoll(); await flush();
  timers.fireTimeout(); await flush();
  assert.equal(connects.length, 2);
  lifecycle.startPolling();
  assert.equal(timers.intervals.size, 1);
  lifecycle.stop();
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
  timers.tickIntervals();
  assert.equal(pollCalls, 1);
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
