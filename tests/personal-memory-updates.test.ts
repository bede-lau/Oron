import test from 'node:test';
import assert from 'node:assert/strict';
import { runPersonalMemoryUpdate, type MemoryUpdateDependencies } from '../lib/oron/personal-memory-updates.ts';

const now = 1_000_000;
function fixture() {
  let enabled = true;
  let state: { afterId: string; lastRunAt: number } | null = null;
  const synced: string[] = [], calls: string[] = [];
  const sources = Array.from({ length: 6 }, (_, index) => ({ id: String(index + 1), provider: 'notion', status: 'ready' }));
  const deps: MemoryUpdateDependencies = {
    enabled: async () => enabled,
    claim: async () => { calls.push('claim'); return 'lease'; },
    renew: async () => true,
    release: async () => { calls.push('release'); },
    sources: async () => sources,
    readState: async () => state,
    writeState: async (_owner, value) => { state = value; },
    sync: async (_owner, id) => { synced.push(id); },
    learn: async () => { calls.push('learn'); return { saved: 1 }; },
  };
  return { deps, synced, calls, sources, setEnabled: (value: boolean) => { enabled = value; } };
}

test('disabled automatic memory performs no provider reads or model work', async () => {
  const f = fixture(); f.setEnabled(false);
  const result = await runPersonalMemoryUpdate('owner', f.deps, now);
  assert.equal(result.status, 'disabled');
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.synced, []);
});

test('unattended refresh uses only eligible saved Gmail, Notion and Drive selections', async () => {
  const f = fixture();
  f.deps.sources = async () => [
    { id: 'gmail', provider: 'gmail', status: 'ready' },
    { id: 'drive', provider: 'drive', status: 'stale' },
    { id: 'notion', provider: 'notion', status: 'ready' },
    { id: 'calendar', provider: 'calendar', status: 'ready' },
    { id: 'github', provider: 'github', status: 'ready' },
    { id: 'revoked', provider: 'notion', status: 'ready', accessStatus: 'revoked' },
    { id: 'expired', provider: 'drive', status: 'ready', expiresAt: now - 1 },
    { id: 'visitor', provider: 'gmail', status: 'ready', connectionMode: 'sites' },
  ];
  await runPersonalMemoryUpdate('owner', f.deps, now);
  assert.deepEqual(f.synced, ['drive', 'gmail', 'notion']);
  assert.deepEqual(f.calls, ['claim', 'learn', 'release']);
});

test('source cursor rotates bounded batches and same-hour retries only drain learning', async () => {
  const f = fixture();
  await runPersonalMemoryUpdate('owner', f.deps, now);
  assert.deepEqual(f.synced, ['1', '2', '3', '4']);
  await runPersonalMemoryUpdate('owner', f.deps, now + 1);
  assert.equal(f.synced.length, 4);
  await runPersonalMemoryUpdate('owner', f.deps, now + 3_600_000);
  assert.deepEqual(f.synced, ['1', '2', '3', '4', '5', '6']);
  await runPersonalMemoryUpdate('owner', f.deps, now + 7_200_000);
  assert.deepEqual(f.synced.slice(-4), ['1', '2', '3', '4']);
  assert.equal(f.calls.filter(call => call === 'learn').length, 4);
});

test('concurrent updater does not duplicate provider reads or learning', async () => {
  const f = fixture(); f.deps.claim = async () => null;
  const result = await runPersonalMemoryUpdate('owner', f.deps, now);
  assert.equal(result.status, 'running');
  assert.deepEqual(f.synced, []);
  assert.deepEqual(f.calls, []);
});

test('one provider failure is reported while other saved selections continue', async () => {
  const f = fixture();
  f.deps.sync = async (_owner, id) => { f.synced.push(id); if (id === '2') throw new Error('provider unavailable'); };
  const result = await runPersonalMemoryUpdate('owner', f.deps, now);
  assert.equal(result.status, 'needs_attention');
  assert.equal(result.failed, 1);
  assert.equal(result.synced, 3);
  assert.deepEqual(f.synced, ['1', '2', '3', '4']);
  assert.equal(f.calls.at(-1), 'release');
});

test('an updater that loses its lease during a stalled sync stops before another read or model call', async () => {
  const f = fixture();
  let ownsLease = true;
  f.deps.renew = async () => ownsLease;
  f.deps.sync = async (_owner, id) => { f.synced.push(id); ownsLease = false; };
  const result = await runPersonalMemoryUpdate('owner', f.deps, now);
  assert.equal(result.status, 'superseded');
  assert.deepEqual(f.synced, ['1']);
  assert.deepEqual(f.calls, ['claim', 'release']);
});

test('disabling mid-refresh stops further reads and learning; failures release the claim', async () => {
  const f = fixture();
  f.deps.sync = async (_owner, id) => { f.synced.push(id); f.setEnabled(false); };
  const result = await runPersonalMemoryUpdate('owner', f.deps, now);
  assert.equal(result.status, 'disabled');
  assert.deepEqual(f.synced, ['1']);
  assert.deepEqual(f.calls, ['claim', 'release']);
  f.setEnabled(true);
  f.deps.sync = async () => undefined;
  f.deps.learn = async () => { throw new Error('learning unavailable'); };
  await assert.rejects(runPersonalMemoryUpdate('owner', f.deps, now), /learning unavailable/);
  assert.equal(f.calls.at(-1), 'release');
});
