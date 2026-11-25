import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { env } from 'cloudflare:workers';
import { readStepSnapshot, weeklyStepsReport, HEALTHKIT_FORMAT } from '../lib/oron/healthkit-snapshot.ts';
import { readHealthImport, updateHealthImport } from '../lib/oron/healthkit-import.ts';

const at = Date.parse('2026-11-25T00:15:00Z');
const input = {format: HEALTHKIT_FORMAT, generatedAt: '2026-11-25T00:15:00Z', timeZone: 'America/Los_Angeles', days: [{date: '2026-11-23', steps: 5566}]};

test('accepts only complete local days, explicit empty readings, and the approved step fields', () => {
  assert.deepEqual(readStepSnapshot(input, at), input);
  for (const steps of [0, null]) {
    assert.equal(readStepSnapshot({...input, days: [{date: '2026-11-23', steps}]}, at).days[0].steps, steps);
  }
  for (const malformed of [
    {...input, rawSamples: []}, {...input, generatedAt: '2027-01-01T00:00:00Z'},
    {...input, timeZone: 'unknown'}, {...input, days: [{date: '2026-11-24', steps: 5}]},
    {...input, days: [{date: '2026-11-23', steps: -1}]}, {...input, days: [{date: '2026-11-23', device: 'watch', steps: 1}]},
    {...input, days: Array(7).fill(input.days[0])},
  ]) assert.throws(() => readStepSnapshot(malformed, at));
  const days = Array.from({length: 7}, (_, index) => ({date: '2026-11-' + (17 + index), steps: null}));
  assert.equal(readStepSnapshot({...input, days}, at).days.length, 7);
});

test('reviewed import, duplicate retry, stale approval, owner isolation, encrypted data, delete and disconnect', async t => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const database = {prepare: (sql: string) => ({bind: (...values: SQLInputValue[]) => ({
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    run: async () => ({meta: {changes: sqlite.prepare(sql).run(...values).changes}}),
  })})};
  Object.assign(env, {DB: database, TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64')});
  t.after(() => { sqlite.close(); Object.assign(env, {DB: undefined, TOKEN_ENCRYPTION_KEY: undefined}); });
  const save = {operation: 'import', snapshot: input, reviewed: true};
  assert.deepEqual(await readHealthImport('other'), {enabled: false, revision: null, snapshot: null});
  await assert.rejects(updateHealthImport('owner', {...save, revision: null}, at), /enable/i);
  const enabled = await updateHealthImport('owner', {operation: 'enable', revision: null}, at);
  await assert.rejects(updateHealthImport('owner', {...save, reviewed: false, revision: enabled.revision}, at), /review/i);
  const stored = await updateHealthImport('owner', {...save, revision: enabled.revision}, at);
  assert.deepEqual((await readHealthImport('owner')).snapshot, input);
  assert.deepEqual(await updateHealthImport('owner', {...save, revision: stored.revision}, at), stored);
  const prior = {...input, generatedAt: '2026-11-25T00:14:59Z'};
  await assert.rejects(updateHealthImport('owner', {...save, snapshot: prior, revision: stored.revision}, at), /recent/i);
  const raw = String(sqlite.prepare('SELECT value FROM keys').get()?.value);
  assert.equal(JSON.stringify(JSON.parse(raw)).includes('America/Los_Angeles'), false);
  assert.equal(JSON.stringify(JSON.parse(raw)).includes('steps'), false);
  assert.equal((await readHealthImport('other')).snapshot, null);
  // Even a copied ciphertext cannot decrypt under a different owner.
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('healthkit-reviewed-steps:other', raw, at);
  await assert.rejects(readHealthImport('other'));
  const removed = await updateHealthImport('owner', {operation: 'delete', revision: stored.revision}, at);
  assert.equal(removed.snapshot, null);
  await assert.rejects(updateHealthImport('owner', {...save, revision: stored.revision}, at), /changed/i);
  const again = await updateHealthImport('owner', {...save, revision: removed.revision}, at);
  const disconnected = await updateHealthImport('owner', {operation: 'disconnect', revision: again.revision}, at);
  assert.equal(disconnected.enabled, false);
  assert.equal((await readHealthImport('owner')).snapshot, null);
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT value FROM keys WHERE key='healthkit-reviewed-steps:owner'").get()?.value)).sealed, null);
  await assert.rejects(updateHealthImport('owner', {...save, revision: again.revision}, at), /changed/i);
  await assert.rejects(updateHealthImport('owner', {...save, revision: disconnected.revision}, at), /enable/i);
});

test('the optional weekly step report describes visible dates and preserves zero and missing days', () => {
  const weekly = (steps: (number | null)[]) => readStepSnapshot({
    ...input, days: steps.map((steps, i) => ({date: '2026-11-' + (17 + i), steps})),
  }, at);
  assert.equal(weeklyStepsReport(readStepSnapshot(input, at)), null);
  assert.match(weeklyStepsReport(weekly(Array(7).fill(null)))!, /No step totals/);
  assert.match(weeklyStepsReport(weekly([null, null, 0, null, null, null, null]))!, /1 of 7 days.*too little/);
  assert.match(weeklyStepsReport(weekly([0, 0, null, null, null, null, null]))!, /2 of 7 days.*0 steps/);
  assert.match(weeklyStepsReport(weekly([null, 3000, 0, null, 3000, 42, null]))!, /4 of 7 days.*0 to 3,000 steps.*2026-11-18, 2026-11-21/);
});
