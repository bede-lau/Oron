import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import {HEALTHKIT_FORMAT, type HealthImportView} from '../lib/oron/healthkit-snapshot.ts';

const path = '/api/student-workspace/healthkit';
const roster = '/api/student-workspace-access';
const fixtureSteps = {format: HEALTHKIT_FORMAT, generatedAt: '2025-03-31T00:15:00Z',
  timeZone: 'Europe/London', days: [{date: '2025-03-30', steps: 8123}]};

test('separate student step imports require enrollment and fresh review, isolate accounts and fence revocation at the write', async t => {
  const f = studentFixture();
  t.after(f.close);
  const allow = (actors: string[]) => Object.assign(env, {STUDENT_HEALTH_IMPORT_PARTICIPANTS: JSON.stringify(actors)});
  const a = 'student-a', b = 'student-b', owner = 'private-owner';
  const get = async (actor: string) => {
    const response = await f.request(actor, path);
    assert.equal(response.status, 200);
    return response.json() as Promise<HealthImportView>;
  };
  const change = (actor: string, body: object) => f.request(actor, path, 'POST', body);
  const access = async (active: boolean, generation: string | null) => {
    const response = await f.request(owner, roster, 'POST', {actor: a, active, generation});
    assert.equal(response.status, 200);
    const data = await response.json() as {participants: {actor: string;generation: string}[]};
    return data.participants.find(row => row.actor === a)!.generation;
  };
  assert.equal((await f.request(null, path)).status, 401);
  assert.equal((await f.request(a, path)).status, 404);
  allow([a,b]);
  assert.equal((await f.request(owner, path)).status, 404);
  assert.equal((await f.request('outsider', path)).status, 404);
  assert.equal((await f.request(a, '/api/healthkit')).status, 403);
  const emptyA = await get(a), emptyB = await get(b);
  assert.equal(emptyA.snapshot, null); assert.notEqual(emptyA.revision, emptyB.revision);
  assert.equal((await change(b, {operation: 'enable', revision: emptyA.revision})).status, 409);
  assert.equal((await change(a, {operation: 'enable', revision: emptyA.revision})).status, 200);
  const enabled = await get(a);
  const save = {operation: 'import', snapshot: fixtureSteps, revision: enabled.revision, reviewed: true};
  assert.equal((await change(a, {...save, reviewed: false})).status, 400);
  assert.equal((await change(a, save)).status, 200);
  const saved = await get(a);
  const replay = await change(a, save);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), saved);
  const changedFile = {...fixtureSteps, days: [{date: '2025-03-30', steps: 910}]};
  assert.equal((await change(a, {...save, snapshot: changedFile})).status, 409);
  assert.deepEqual(saved.snapshot, fixtureSteps); assert.equal((await get(b)).snapshot, null);
  const stored = f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'healthkit-reviewed-steps:*'").get();
  assert.doesNotMatch(String(stored?.value), /Europe\/London|8123/);
  const revoked = await access(false, null);
  assert.equal((await f.request(a, path)).status, 404);
  const restored = await access(true, revoked);
  assert.notEqual((await get(a)).revision, saved.revision);
  assert.equal((await change(a, save)).status, 409);
  assert.equal((await change(a, {operation: 'disconnect', revision: saved.revision})).status, 409);
  let current = await get(a);
  const denied = 'revoked:' + crypto.randomUUID();
  f.onNext("UPDATE keys SET value=?, updated_at=? WHERE key=? AND json_extract(value,'$.revision')=?", () => {
    f.sqlite.prepare("UPDATE keys SET value=? WHERE key GLOB 'student-workspace-access:*' AND value=?").run(denied, restored);
  });
  assert.equal((await change(a, {operation: 'disconnect', revision: current.revision})).status, 409);
  await access(true, denied);
  current = await get(a); assert.deepEqual(current.snapshot, fixtureSteps);
  assert.equal((await change(a, {operation: 'disconnect', revision: current.revision})).status, 200);
  assert.equal((await get(a)).snapshot, null);
  allow([b]); assert.equal((await f.request(a, path)).status, 404);
});
