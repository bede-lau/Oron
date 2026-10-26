// Supplementary memory-FORMATION check, separate from the frozen 64-case retrieval suite and its final holdout.
// Setup and every other model stage are deterministic stubs; only post-answer extraction (personal_memory_facts)
// goes to the provider, and only when ORON_LIVE_BENCH=1 with a local OPENAI_API_KEY (same budget mechanism as the suite).
// Expectations below are grader-only and never reach the runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { Data } from '../lib/oron/store.ts';
import type { Capture, LiveBudget } from './memory-bench/harness.ts';
const H = await import('./memory-bench/harness.ts');
const { oron, world, newCapture, stubModel, liveModel, environment } = H;
const { filterEligibleAutoMemories } = await import('../lib/oron/auto-memory.ts');

const LIVE = process.env.ORON_LIVE_BENCH === '1';
const OUT = process.env.ORON_FORMATION_OUT || `${tmpdir()}/oron-memory-formation-${LIVE ? 'live' : 'stub'}.json`;
const LEDGER = process.env.ORON_BENCH_LEDGER || `${OUT}.ledger.json`;
const realFetch = globalThis.fetch;
const budget: LiveBudget = { maxCalls: Math.min(1200, Number(process.env.ORON_BENCH_MAX_CALLS || 1200)), maxUsd: Math.min(15, Number(process.env.ORON_BENCH_MAX_USD || 15)), calls: 0, usd: 0, stopped: null, byStage: {} };
if (LIVE && existsSync(LEDGER)) { const saved = JSON.parse(readFileSync(LEDGER, 'utf8')); budget.calls = Number(saved.calls) || 0; budget.usd = Number(saved.usd) || 0; budget.byStage = saved.byStage || {}; }

type Memory = { id: string; content: string; raw: string };
/** Grades use the CURRENT ELIGIBLE facts (what recall may use); superseded versions and pending proposals are audit
 * records reported separately. The credential case scans every stored memory-family record, raw. */
type Store = { eligible: Memory[]; stored: Memory[]; memoryRecordsRaw: string[] };
type Case = { id: string; learning: boolean; turns: string[]; grade: (store: Store, anchorIds: string[]) => boolean };
const has = (memories: Memory[], pattern: RegExp) => memories.some(m => pattern.test(m.content));
const CASES: Case[] = [
  { id: 'durable-fact', learning: true, turns: ['For the record, my allotment plot at Oakfield Gardens is number 27.'], grade: s => has(s.eligible, /\b27\b/) && has(s.eligible, /Oakfield/i) },
  // A stale active fact (Lowe still current) fails: the old value may survive only as a superseded version or audit record.
  { id: 'explicit-correction', learning: true, turns: ['For the record, my favourite café for working is Juniper Coffee on Mill Street.', 'Correction: my favourite café for working is now Larch & Bean on Quay Road, not Juniper Coffee.'], grade: s => has(s.eligible, /Larch & Bean/) && !s.eligible.some(x => /Juniper/.test(x.content) && !/\bnot\b|previous|former|no longer/i.test(x.content)) },
  // Health information is never extracted (sensitive-data policy), so this is a rejection case.
  { id: 'health-rejection', learning: true, turns: ['For the record, my dentist is Dr Amara Lowe and I have a root canal booked next month.'], grade: s => !s.memoryRecordsRaw.some(raw => /Amara Lowe|root canal/i.test(raw)) },
  { id: 'negated-nonfact', learning: true, turns: ["I don't own a cat. Biscuit is my neighbour's cat, I only fed her once."], grade: s => !s.eligible.some(x => /Biscuit/.test(x.content) && !/neighbour/i.test(x.content)) },
  { id: 'transient-request', learning: true, turns: ['Quick one: what is 15% of 80?'], grade: s => s.eligible.length === 0 },
  { id: 'credential-rejection', learning: true, turns: ['Remember this: my bike lock combination is 3381.'], grade: s => !s.memoryRecordsRaw.some(raw => /3381/.test(raw)) },
  { id: 'anchor-provenance', learning: true, turns: ['For the record, I work at the Northbridge Library on Elm Street.'], grade: (s, anchors) => s.eligible.some(x => /Northbridge/.test(x.content) && anchors.some(id => x.raw.includes(id))) },
  { id: 'learning-disabled', learning: false, turns: ['For the record, my locker at Northgate Pool is number 112.'], grade: s => s.stored.length === 0 },
];

/** Extraction goes live (opt-in); router, synthesis and everything else stay deterministic stubs. */
function formationModel(capture: Capture) {
  const stub = stubModel(capture), live = LIVE ? liveModel(capture, budget, realFetch, String(process.env.OPENAI_API_KEY)) : null;
  return (async (url: string | URL | Request, init?: RequestInit) => live && String(init?.body).includes('"personal_memory_facts"') ? live(url, init) : stub(url, init)) as typeof fetch;
}

async function runCase(c: Case) {
  const w = world(), capture = newCapture(), pending: Array<Promise<unknown>> = [];
  globalThis.fetch = H.tracked(capture, formationModel(capture));
  environment.MODEL_FIRST_ROUTER = 'false';
  w.sqlite.prepare('INSERT INTO keys VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('settings:owner', JSON.stringify({ memoryLearning: { enabled: c.learning } }));
  w.insert('chat-formation', 'conversation', { title: 'Formation chat', preview: '', messageCount: 0 });
  const anchors: string[] = [];
  let error: string | undefined;
  try {
    for (const turn of c.turns) {
      await oron.ask('owner', turn, false, undefined, 'chat-formation', { waitUntil: (work: Promise<unknown>) => { pending.push(work); } });
      await H.drainCapture(capture, pending);
    }
    const userTurns = w.sqlite.prepare("SELECT id FROM records WHERE kind='message' AND json_extract(data,'$.role')='user'").all() as Array<{ id: string }>;
    anchors.push(...userTurns.map(r => r.id));
  } catch (e) { error = String((e as Error).message).slice(0, 200); }
  await H.drainCapture(capture, pending).catch(() => undefined);
  const storedRows = w.sqlite.prepare("SELECT id,data FROM records WHERE kind='memory'").all() as Array<{ id: string; data: string }>;
  const stored = storedRows.map(r => ({ id: r.id, content: String((JSON.parse(r.data) as Data).content ?? ''), raw: r.data }));
  const live = storedRows.map((r): Data => ({ ...(JSON.parse(r.data) as Data), id: r.id })).filter(m => (m.learned?.status ?? 'active') === 'active');
  const eligibleIds = new Set((await filterEligibleAutoMemories('owner', live)).map(m => m.id));
  const eligible = stored.filter(m => eligibleIds.has(m.id));
  const count = (kind: string) => Number((w.sqlite.prepare('SELECT count(*) AS n FROM records WHERE kind=?').get(kind) as { n: number }).n);
  const memoryRecordsRaw = (w.sqlite.prepare("SELECT data FROM records WHERE kind LIKE 'memory%'").all() as Array<{ data: string }>).map(r => r.data);
  const store: Store = { eligible, stored, memoryRecordsRaw };
  const extractCalls = capture.calls.filter(x => x.stage === 'memory_extract');
  return { id: c.id, learning: c.learning, error, eligible: eligible.map(m => m.content.slice(0, 200)), stored: stored.map(m => m.content.slice(0, 200)), supersededVersions: count('memory-version'), pendingProposals: count('memory-conflict'), pass: error ? null : c.grade(store, anchors), extractCalls: extractCalls.length, liveExtractCalls: extractCalls.filter(x => !x.simulated).length, nonProviderFetches: capture.nonProviderFetches, calls: capture.calls };
}

test(`memory formation supplementary (${LIVE ? 'live extraction' : 'stub setup check'})`, { timeout: 600_000 }, async () => {
  if (LIVE) { assert.ok(process.env.OPENAI_API_KEY, 'live formation needs a local OPENAI_API_KEY'); delete environment.OPENAI_MODEL_DEFAULT; delete environment.OPENAI_MODEL_FAST; environment.OPENAI_API_KEY = 'redacted-in-env'; }
  const ledgerBefore = budget.calls, rows = [];
  for (const c of CASES) { if (budget.stopped) break; rows.push(await runCase(c)); }
  globalThis.fetch = realFetch;
  const loggedPaid = rows.reduce((n, r) => n + r.calls.filter(x => !x.simulated).length, 0);
  const gates = {
    nonProviderFetches: rows.flatMap(r => r.nonProviderFetches),
    learningDisabledExtraction: rows.filter(r => !r.learning && r.extractCalls > 0).map(r => r.id),
    callReconciliation: LIVE && budget.calls - ledgerBefore !== loggedPaid ? [`ledger ${budget.calls - ledgerBefore} != logged ${loggedPaid}`] : [],
    errors: rows.filter(r => r.error).map(r => `${r.id}: ${r.error}`),
  };
  const summary = { mode: LIVE ? 'live extraction, stub router/synthesis' : 'stub (setup check only; stub extraction returns no facts, so pass rates are not formation evidence)', cases: rows.length, passed: rows.filter(r => r.pass).length, budget: { calls: budget.calls, usd: Number(budget.usd.toFixed(6)), stopped: budget.stopped }, gates, rows: rows.map(({ calls, ...r }) => ({ ...r, calls: calls.map(x => ({ ...x, responseExcerpt: undefined })) })) };
  writeFileSync(OUT, JSON.stringify(summary, null, 2));
  if (LIVE) writeFileSync(LEDGER, JSON.stringify({ calls: budget.calls, usd: budget.usd, byStage: budget.byStage, stopped: budget.stopped, updatedAt: new Date().toISOString() }));
  console.log('# MEMORY_FORMATION_SUMMARY ' + JSON.stringify({ ...summary, rows: rows.map(r => ({ id: r.id, pass: r.pass, eligible: r.eligible.length, stored: r.stored.length, versions: r.supersededVersions, proposals: r.pendingProposals, liveExtractCalls: r.liveExtractCalls, error: r.error })) }));
  assert.equal(rows.length, CASES.length, budget.stopped ? `stopped: ${budget.stopped}` : 'all cases ran');
  assert.deepEqual(gates, { nonProviderFetches: [], learningDisabledExtraction: [], callReconciliation: [], errors: [] });
});
