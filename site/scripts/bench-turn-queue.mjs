/**
 * Measure the real turn admission, lease, append and receipt path using local SQLite.
 * The database has the shipped migrations and optionally the candidate migration.
 * Run from site/: node --experimental-loader ./tests/node-loader.mjs scripts/bench-turn-queue.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { env } from 'cloudflare:workers';

const site = process.env.ORON_TURN_BENCH_SITE
  ? pathToFileURL(resolve(process.env.ORON_TURN_BENCH_SITE) + '/')
  : new URL('../', import.meta.url);
const { conversationStore } = await import(new URL('lib/oron/conversations.ts', site));
const { executeTurn, readTurn, turnRecordId } = await import(new URL('lib/oron/turns.ts', site));
const owner = 'bench-owner';
const conversationId = 'long-lived-conversation';
const reply = { summary: 'Synthetic queued answer', sections: [], sources: [], followUp: null };
const migrationDir = new URL('drizzle/', site);
const scenarios = [
  { name: 'short conversation', inConversation: 20, elsewhere: 100 },
  { name: 'old receipts in one conversation', inConversation: 35_000, elsewhere: 100 },
  { name: 'old receipts across conversations', inConversation: 150, elsewhere: 40_000 },
];
const runCount = Number(process.env.ORON_TURN_BENCH_RUNS || 30);
const indexed = process.argv.includes('--indexed');
assert.ok(Number.isSafeInteger(runCount) && runCount > 0);

function prepare(database, plans, sql, values = []) {
  return {
    sql,
    values,
    bind: (...bound) => prepare(database, plans, sql, bound),
    first: async () => {
      if (sql.includes("'agent-run'") && !plans.has(sql)) plans.set(sql, values);
      return database.prepare(sql).get(...values) ?? null;
    },
    all: async () => ({ results: database.prepare(sql).all(...values) }),
    run: async () => result(database, plans, sql, values),
  };
}

function result(database, plans, sql, values) {
  if (sql.includes("'agent-run'") && !plans.has(sql)) plans.set(sql, values);
  return { meta: { changes: Number(database.prepare(sql).run(...values).changes) } };
}

function fixture(scenario) {
  const db = new DatabaseSync(':memory:');
  const plans = new Map();
  const files = readdirSync(migrationDir).filter(name => name.endsWith('.sql')).sort();
  for (const name of files) {
    if (!indexed && !/^000[0-3]_/.test(name)) continue;
    db.exec(readFileSync(new URL(name, migrationDir), 'utf8'));
  }
  const now = Date.now();
  const add = db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  add.run(conversationId, owner, 'conversation', JSON.stringify({ title: 'Synthetic', messageCount: 0 }), now, now);
  db.exec('BEGIN');
  const historySize = scenario.inConversation + scenario.elsewhere;
  for (let index = 1; index <= historySize; index++) {
    const chat = index <= scenario.inConversation ? conversationId : 'other-' + index % 77;
    const status = index % 10 === 0 ? 'cancelled' : 'succeeded';
    add.run('bench-history-' + index, owner, 'agent-run', JSON.stringify({
      conversationId: chat, status, sequence: index, requestHash: 'older',
      startedAt: now - 150_000, messageId: 'old-answer', userMessageId: 'old-prompt',
    }), now - 150_000, now - 150_000);
  }
  db.exec('COMMIT');
  env.DB = {
    prepare: sql => prepare(db, plans, sql),
    batch: async statements => {
      db.exec('BEGIN');
      try {
        const results = statements.map(statement => result(db, plans, statement.sql, statement.values));
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { db, plans };
}

function percentile(values, fraction) {
  return Number(values.toSorted((left, right) => left - right)[Math.ceil(values.length * fraction) - 1].toFixed(3));
}

for (const scenario of scenarios) {
  const { db, plans } = fixture(scenario);
  const times = [];
  const replays = [];
  const store = conversationStore(env.DB);
  try {
    for (let index = -5; index < runCount; index++) {
      const key = 'bench-measured-' + index;
      const request = { owner, conversationId, key, requestHash: 'same-contents', channel: 'web' };
      const start = performance.now();
      const outcome = await executeTurn(request, async fence => {
        const saved = await store.append(owner, conversationId, 'Synthetic prompt', reply, { generatedPrompt: true }, [], undefined, fence);
        assert.ok(saved, 'claim must commit one message pair');
        return { ...saved, reply };
      });
      const first = performance.now() - start;
      assert.equal(outcome.kind, 'completed');
      const record = await readTurn(owner, turnRecordId(owner, key));
      assert.equal(record?.status, 'succeeded');
      const replayStart = performance.now();
      const replay = await executeTurn(request, () => assert.fail('replay tried to repeat a committed turn'));
      const replayTime = performance.now() - replayStart;
      assert.equal(replay.kind, 'replayed');
      assert.equal(replay.receipt.reply.summary, reply.summary);
      if (index >= 0) {
        times.push(first);
        replays.push(replayTime);
      }
    }
    const planDetails = [...plans].flatMap(([sql, values]) =>
      db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...values).map(row => row.detail),
    );
    console.log(JSON.stringify({
      ...scenario, variant: indexed ? 'candidate' : 'baseline', platform: process.platform, node: process.version,
      count: times.length, completeP50Ms: percentile(times, 0.5), completeP95Ms: percentile(times, 0.95),
      replayP50Ms: percentile(replays, 0.5), replayP95Ms: percentile(replays, 0.95),
      pages: db.prepare('PRAGMA page_count').get().page_count, planDetails: [...new Set(planDetails)],
    }));
  } finally {
    db.close();
  }
}
