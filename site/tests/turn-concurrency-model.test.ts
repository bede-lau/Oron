import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { TURN_KIND, turnFenceGuard, turnRecordId } from '../lib/oron/turn-guard.ts';

type Status = 'queued' | 'pending' | 'failed' | 'unknown' | 'cancelled' | 'succeeded';
type Turn = {
  status: Status;
  sequence: number;
  fence: number;
  leaseUntil: number;
  revision: number;
  commits: number;
};
type State = { now: number; revision: number; evidencePresent: boolean; turns: (Turn | null)[] };
type Action =
  | { kind: 'tick' | 'forget' | 'unrelated privacy change' }
  | { kind: 'admit' | 'retry' | 'claim' | 'cancel' | 'read' | 'reconcile'; key: number }
  | { kind: 'renew' | 'fail' | 'uncertain' | 'commit'; key: number; fence: number };
type RemovedGuard = 'capacity' | 'single claimant' | 'FIFO' | 'fence' | 'lease' | 'privacy' | 'replay evidence' | 'definite retry' | 'cancel tombstone';
type Step = { state: State; replayed?: boolean };

const capacity = 2;
const lifetime = 2;
const maxDepth = 10;
const initial: State = { now: 0, revision: 0, evidencePresent: true, turns: [null, null, null] };

function isOpen(turn: Turn | null) {
  return turn?.status === 'queued' || turn?.status === 'pending';
}

function actions(state: State): Action[] {
  const result: Action[] = [];
  if (state.now < 3) result.push({ kind: 'tick' });
  if (state.revision < 1) result.push({ kind: 'forget' }, { kind: 'unrelated privacy change' });
  state.turns.forEach((turn, key) => {
    for (const kind of ['admit', 'retry', 'claim', 'cancel', 'read', 'reconcile'] as const) {
      result.push({ kind, key });
    }
    if (turn?.status === 'pending') {
      for (const kind of ['renew', 'fail', 'uncertain', 'commit'] as const) {
        result.push({ kind, key, fence: turn.fence });
        if (turn.fence > 1) result.push({ kind, key, fence: turn.fence - 1 });
      }
    }
  });
  return result;
}

function transition(state: State, action: Action, removed?: RemovedGuard): Step {
  if (action.kind === 'tick') return { state: { ...state, now: state.now + 1 } };
  if (action.kind === 'forget' || action.kind === 'unrelated privacy change') {
    return { state: { ...state, revision: state.revision + 1, evidencePresent: action.kind !== 'forget' } };
  }
  if (!('key' in action)) return { state };

  const turn = state.turns[action.key];
  const replace = (row: Turn): Step => ({
    state: { ...state, turns: state.turns.map((other, key) => key === action.key ? row : other) },
  });
  const empty: Turn = { status: 'cancelled', sequence: 0, fence: 0, leaseUntil: 0, revision: state.revision, commits: 0 };
  const atCapacity = removed !== 'capacity' && state.turns.filter(isOpen).length >= capacity;

  if ((action.kind === 'admit' && (!turn || (removed === 'cancel tombstone' && turn.status === 'cancelled'))) ||
      (action.kind === 'retry' && (turn?.status === 'failed' ||
        (removed === 'definite retry' && turn?.status === 'unknown')))) {
    if (atCapacity) return { state };
    const sequence = Math.max(0, ...state.turns.map(other => other?.sequence ?? 0)) + 1;
    return replace({ ...(turn ?? empty), status: 'queued', sequence, leaseUntil: 0, revision: state.revision });
  }
  if (action.kind === 'cancel' && (!turn || isOpen(turn))) {
    return replace({ ...(turn ?? empty), status: 'cancelled', leaseUntil: 0 });
  }
  if (!turn) return { state };
  if (action.kind === 'read') {
    // All modeled receipts depend on the single evidence item initially present.
    return { state, replayed: turn.status === 'succeeded' && (removed === 'replay evidence' || state.evidencePresent) };
  }
  if (action.kind === 'reconcile') {
    if (turn.status === 'queued' && turn.revision !== state.revision) return replace({ ...turn, status: 'cancelled' });
    if (turn.status === 'pending' && turn.leaseUntil < state.now) {
      return replace({ ...turn, status: 'failed', leaseUntil: 0 });
    }
  }
  if (action.kind === 'claim' && turn.status === 'queued') {
    if (removed !== 'single claimant' && state.turns.some(other => other?.status === 'pending')) return { state };
    if (removed !== 'FIFO' && state.turns.some(other => other?.status === 'queued' && other.sequence < turn.sequence)) {
      return { state };
    }
    return replace({ ...turn, status: 'pending', fence: turn.fence + 1, leaseUntil: state.now + lifetime });
  }
  if (!('fence' in action) || turn.status !== 'pending') return { state };
  if (action.fence !== turn.fence && removed !== 'fence') return { state };
  switch (action.kind) {
    case 'renew':
      if (state.now < turn.leaseUntil) return replace({ ...turn, leaseUntil: state.now + lifetime });
      break;
    case 'commit':
      if (state.evidencePresent && (state.now < turn.leaseUntil || removed === 'lease') &&
          (state.revision === turn.revision || removed === 'privacy')) {
        return replace({ ...turn, status: 'succeeded', leaseUntil: 0, commits: turn.commits + 1 });
      }
      break;
    case 'fail':
      return replace({ ...turn, status: 'failed', leaseUntil: 0 });
    case 'uncertain':
      return replace({ ...turn, status: 'unknown', leaseUntil: 0 });
  }
  return { state };
}

function violation(before: State, action: Action, result: Step) {
  const after = result.state;
  if (after.turns.filter(isOpen).length > capacity) return 'capacity';
  if (after.turns.filter(turn => turn?.status === 'pending').length > 1) return 'single claimant';
  if (!('key' in action)) return;

  const prior = before.turns[action.key];
  const current = after.turns[action.key];
  if (prior?.status === 'cancelled' && current?.status !== 'cancelled') return 'cancel tombstone';
  if (current && current.commits > 1) return 'single commit';
  if (action.kind === 'read' && Boolean(result.replayed) !== (before.evidencePresent && prior?.status === 'succeeded')) {
    return 'replay evidence';
  }
  if (prior === current) return;
  if (action.kind === 'retry' && prior?.status !== 'failed') return 'definite retry';
  if (action.kind === 'claim' && before.turns.some(turn => turn?.status === 'queued' && turn.sequence < (prior?.sequence ?? 0))) {
    return 'FIFO';
  }
  if ('fence' in action && prior?.fence !== action.fence) return 'fence';
  if (action.kind === 'commit' || action.kind === 'renew') {
    if (!prior || prior.status !== 'pending' || prior.leaseUntil <= before.now) return 'lease';
    if (action.kind === 'commit' && prior.revision !== before.revision) return 'privacy';
  }
}

function explore(removed?: RemovedGuard) {
  type Visit = { state: State; depth: number; parent?: Visit; action?: Action };
  const queue: Visit[] = [{ state: initial, depth: 0 }];
  const seen = new Set([JSON.stringify(initial)]);
  const effects = new Set<string>();
  for (const visit of queue) {
    if (visit.depth === maxDepth) continue;
    for (const action of actions(visit.state)) {
      const result = transition(visit.state, action, removed);
      const problem = violation(visit.state, action, result);
      if (problem) {
        const trace = [action];
        for (let step: Visit | undefined = visit; step?.action; step = step.parent) trace.push(step.action);
        return { problem, trace: trace.reverse(), visited: seen.size, effects };
      }
      if (result.state !== visit.state || result.replayed) effects.add(action.kind);
      if (result.state === visit.state) continue;
      const hash = JSON.stringify(result.state);
      if (seen.has(hash)) continue;
      seen.add(hash);
      queue.push({ state: result.state, depth: visit.depth + 1, parent: visit, action });
    }
  }
  return { visited: seen.size, effects };
}

test('bounded state exploration checks durable turn transitions and replays shortest counterexamples', t => {
  const checked = explore();
  assert.equal(checked.problem, undefined, JSON.stringify(checked));
  assert.ok(checked.visited > 1_000, `only ${checked.visited} reachable states`);
  t.diagnostic(`Checked ${checked.visited} distinct states and their paths through ${maxDepth} transitions`);
  assert.deepEqual([...checked.effects].sort(), [
    'admit', 'cancel', 'claim', 'commit', 'fail', 'forget', 'read', 'reconcile', 'renew', 'retry', 'tick', 'uncertain',
    'unrelated privacy change',
  ]);
  for (const guard of ['capacity', 'single claimant', 'FIFO', 'fence', 'lease', 'privacy', 'replay evidence', 'definite retry', 'cancel tombstone'] as const) {
    const found = explore(guard);
    assert.equal(found.problem, guard, JSON.stringify(found));
    assert.ok(found.trace?.length);
    t.diagnostic(`${guard}: ${found.trace.map(action => JSON.stringify(action)).join(' → ')}`);
    let original = initial;
    let weakened = initial;
    found.trace.forEach((action, index, trace) => {
      const allowed = transition(original, action);
      assert.equal(violation(original, action, allowed), undefined, JSON.stringify(trace));
      const result = transition(weakened, action, guard);
      assert.equal(violation(weakened, action, result), index === trace.length - 1 ? guard : undefined, JSON.stringify(trace));
      original = allowed.state;
      weakened = result.state;
    });
  }
});

test('the production SQL fence requires current authority in the same statement', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE records (id TEXT, owner TEXT, kind TEXT, data TEXT)');
  const insert = db.prepare('INSERT INTO records VALUES (?, ?, ?, ?)');
  const owner = 'model-owner';
  const id = turnRecordId(owner, 'key');
  const conversationId = 'modeled-conversation';
  const now = 1000;
  t.mock.method(Date, 'now', () => now);
  const guard = turnFenceGuard(owner, { id, conversationId, fence: 2 });
  const check = db.prepare(`SELECT 1 WHERE 1=1 ${guard.sql}`);
  for (const ownerMatches of [false, true])
    for (const conversationExists of [false, true])
      for (const status of ['queued', 'pending', 'failed', 'unknown', 'succeeded', 'cancelled'])
        for (const fence of [1, 2, 3])
          for (const leaseUntil of [now - 1, now, now + 1])
            for (const privacyRevision of [null, 4, 5]) {
              db.exec('DELETE FROM records');
              const rowOwner = ownerMatches ? owner : 'other-owner';
              insert.run(id, rowOwner, TURN_KIND, JSON.stringify({ conversationId, status, fence, leaseUntil, privacyRevision }));
              insert.run('revision', rowOwner, 'privacy-revision', '{"revision":5}');
              if (conversationExists) insert.run(conversationId, rowOwner, 'conversation', '{}');
              const expected = ownerMatches && conversationExists && status === 'pending' &&
                fence === 2 && leaseUntil > now && (privacyRevision === null || privacyRevision === 5);
              assert.equal(Boolean(check.get(...guard.bindings)), expected, JSON.stringify({
                ownerMatches, conversationExists, status, fence, leaseUntil, privacyRevision,
              }));
            }
});

test('a delayed statement witnesses the limit of the sampled-time SQL lease predicate', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE records (id TEXT, owner TEXT, kind TEXT, data TEXT)');
  const insert = db.prepare('INSERT INTO records VALUES (?, ?, ?, ?)');
  const owner = 'model-owner';
  const id = turnRecordId(owner, 'key');
  const conversationId = 'modeled-conversation';
  const token = { id, conversationId, fence: 2 };
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  insert.run(conversationId, owner, 'conversation', '{}');
  insert.run(id, owner, TURN_KIND, JSON.stringify({ conversationId, status: 'pending', fence: 2, leaseUntil: 1001, privacyRevision: 0 }));

  const earlier = turnFenceGuard(owner, token);
  now = 1002;
  const current = turnFenceGuard(owner, token);
  const check = db.prepare(`SELECT 1 WHERE 1=1 ${earlier.sql}`);
  assert.ok(check.get(...earlier.bindings));
  assert.equal(check.get(...current.bindings), undefined);
});
