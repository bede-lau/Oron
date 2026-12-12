import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import test from 'node:test';

const runtime: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronActionRecoveryIndexEnv = runtime;
registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === 'cloudflare:workers'
      ? {url: 'data:text/javascript,export const env=globalThis.__oronActionRecoveryIndexEnv;', shortCircuit: true}
      : nextResolve(specifier, context);
  },
});
const {checkActionOutcomeWatches} = await import('../lib/oron/action-outcome-watch.ts');
const now = Date.parse('2026-03-04T12:00:00Z');
const minute = 60_000;
const day = 1440 * minute;

test('action recovery indexes handle legacy storage and preserve eligibility, order and the cap', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const migrations = new URL('../drizzle/', import.meta.url);
  const migration = '0010_action_recovery_candidates.sql';
  for (const file of readdirSync(migrations).filter(file => file.endsWith('.sql') && file < migration).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const insert = sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const add = (id: string, kind: string, data: object | string, updated = now, owner = 'owner', created = now - day) =>
    insert.run(id, owner, kind, typeof data === 'string' ? data : JSON.stringify(data), created, updated);
  const workflow = {status: 'running', realWorld: true, privacyRevision: 0, telegramOutcomePair: {}};
  const action = {workflowRunId: 'run', status: 'unknown', executionId: 'exec', executionStartedAt: now - 15 * minute, payload: {kind: 'calendar'}};
  const verified = {...action, status: 'succeeded', receipt: {verified: true, provider: 'calendar'}, executionSurface: 'web', executionStartedAt: now};
  const followup = (actionId: string) => ({status: 'active', commitment: {completionPlan: {actionId, state: 'tracking', privacyRevision: 0}}});

  sqlite.exec('BEGIN');
  for (let i = 0; i < 800; i++) {
    add('old-action-' + i, 'action', {...action, executionStartedAt: now - 8 * day});
    add('old-followup-' + i, 'followup', {status: 'stopped'});
  }
  add('broken-action', 'action', '{ invalid JSON');
  add('broken-followup', 'followup', '{ invalid JSON');
  add('run', 'workflow-run', workflow);
  add('run-no-pair', 'workflow-run', {...workflow, telegramOutcomePair: null});
  add('run-stale', 'workflow-run', {...workflow, privacyRevision: 1});
  add('run-malformed', 'workflow-run', '{ invalid JSON');
  add('ongoing-active', 'action', {...action, executionStartedAt: now - 15 * minute + 1}, now - 50);
  add('expired-boundary', 'action', {...action, executionStartedAt: now - 7 * day}, now - 50);
  add('unpaired-verified', 'action', {...verified, workflowRunId: 'run-no-pair'}, now - 50);
  add('telegram-verified', 'action', {...verified, executionSurface: 'telegram'}, now - 50);
  add('nontext-execution-id', 'action', {...action, executionId: true}, now - 50);
  add('stale-run', 'action', {...action, workflowRunId: 'run-stale'}, now - 50);
  add('malformed-run', 'action', {...action, workflowRunId: 'run-malformed'}, now - 50);
  add('different-owner', 'action', action, now - 50, 'other');
  add('z-related', 'action', action, now - 3);
  add('a-related', 'action', action, now - 3);
  add('c-fallback', 'action', {...action, executionStartedAt: null}, now - 2);
  add('d-verified', 'action', verified, now - 1);
  add('e-capped', 'action', action, now);
  add('f-stale', 'followup', {...followup('z-related'), commitment: {completionPlan: {actionId: 'z-related', state: 'tracking', privacyRevision: 1}}});
  add('f-absent', 'followup', followup('no-such-action'));
  add('f-unverified', 'followup', followup('ongoing-active'));
  add('f-other', 'followup', followup('different-owner'));
  add('f-z', 'followup', followup('z-related'));
  add('f-b', 'followup', followup('a-related'));
  add('f-a', 'followup', followup('a-related'));
  add('f-c', 'followup', followup('c-fallback'));
  add('f-cap', 'followup', followup('e-capped'));
  sqlite.exec('COMMIT');

  // Install against already-saved legacy records, including invalid JSON.
  sqlite.exec(readFileSync(new URL(migration, migrations), 'utf8'));
  const reads: {ids: string[]; plan: string[]}[] = [];
  function prepare(sql: string, bindings: SQLInputValue[] = []) {
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      first: async () => sqlite.prepare(sql).get(...bindings) ?? null,
      all: async () => {
        const results = sqlite.prepare(sql).all(...bindings);
        if (sql.startsWith('SELECT f.id FROM records f JOIN records a') ||
          sql.startsWith('SELECT a.id FROM records a JOIN records run') ||
          sql.startsWith("SELECT f.id,json_extract(f.data,'$.commitment.completionPlan.instructionMessageId')")) {
          const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + sql).all(...bindings).map(row => String(row.detail));
          reads.push({ids: results.map(row => String(row.id)), plan});
        }
        return {results};
      },
      run: async () => ({success: true, meta: {changes: Number(sqlite.prepare(sql).run(...bindings).changes)}}),
    };
  }
  runtime.DB = {prepare};
  const unexpected = () => assert.fail('An incomplete discovery row must never cause a provider or Telegram dispatch');
  t.mock.method(globalThis, 'fetch', unexpected);
  await checkActionOutcomeWatches('owner', now, 'UTC', {start: '00:00', end: '00:00'}, {
    text: unexpected,
    review: {post: unexpected, attach: unexpected},
  });

  assert.equal(reads.length, 2);
  assert.deepEqual(reads[0].ids, ['a-related', 'z-related', 'c-fallback', 'd-verified']);
  assert.deepEqual(reads[1].ids, ['f-a', 'f-b', 'f-z', 'f-c']);
  assert.ok(reads[0].plan.some(line => /records_workflow_action_recovery .*owner=\? AND <expr>>\?/.test(line)), reads[0].plan.join('\n'));
  assert.ok(reads[1].plan.some(line => /records_commitment_action_recovery .*owner=\?/.test(line)), reads[1].plan.join('\n'));
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='calendar-outcome-watch'").get()?.n, 0);

  const {settleDirectCommitmentOutcomes}=await import('../lib/oron/commitment-action-outcome.ts');
  await settleDirectCommitmentOutcomes('owner',now,'d-verified');
  await settleDirectCommitmentOutcomes('owner',now);
  assert.equal(reads.length,4);
  for(const read of reads.slice(2)){
    assert.deepEqual(read.ids,[]);
    assert.ok(read.plan.some(line=>line.includes('records_commitment_action_recovery')),read.plan.join('\n'));
  }
});
