/**
 * Six-arm memory pilot harness (stub model unless ORON_LIVE_BENCH=1, which is NOT approved yet). Arms: base (all pilot
 * switches off = unchanged pilot build equivalence check; the true v140 baseline is a separate checkout), A, B, C, AB, ABC.
 * Ingest runs only through the app path (enqueueMemoryMaintenance + memoryMaintenanceTick). Scale filler memories are
 * generated per case seed. Development split only unless ORON_BENCH_SPLIT=final (never for tuning).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { Data } from '../lib/oron/store.ts';
const H = await import('./memory-bench/harness.ts');
const { SCENARIOS } = await import('./memory-bench/scenarios.ts');
const { PILOT_CASES } = await import('./memory-bench/pilot-cases.ts');
const S = await import('./memory-bench/pilot-stats.ts');
const { oron, world, newCapture, stubModel, environment } = H;
const maint = await import('../lib/oron/memory-maintenance.ts');
const index = await import('../lib/oron/memory-index.ts');
const cards = await import('../lib/oron/evidence-cards.ts');
import { readFileSync } from 'node:fs';

type Arm = 'base' | 'A' | 'B' | 'C' | 'AB' | 'ABC';
const ARMS: Arm[] = ['base', 'A', 'B', 'C', 'AB', 'ABC'];
const SPLIT = process.env.ORON_BENCH_SPLIT === 'final' ? 'final' : process.env.ORON_BENCH_SPLIT === 'reserve' ? 'reserve' : 'development';
const LIMIT = Number(process.env.ORON_BENCH_LIMIT || 0);
const SCALE = Number(process.env.ORON_PILOT_SCALE || 1000);
/** ORON_PILOT_SCALE forces one scale; otherwise each matrix case uses its own stratum, capped by ORON_PILOT_MAX_SCALE for quick offline checks (reported). */
// Inside the general backend suite the matrix is bounded to 1k filler (the 10k/100k strata take hours in the sqlite shim);
// protocol runs set ORON_PILOT_FULL=1 (or an explicit ORON_PILOT_MAX_SCALE / ORON_PILOT_SCALE).
const MAX_SCALE = Number(process.env.ORON_PILOT_MAX_SCALE || (process.env.ORON_PILOT_FULL || process.env.ORON_PILOT_SCALE ? 0 : 1000));
const CORPUS = process.env.ORON_PILOT_CORPUS === 'legacy' ? 'legacy' : 'matrix';
/** Separate persistent-memory ablation run (not an efficacy arm): blanks v140 list reads, FTS, evidence-card and canonical get-by-id reads during the probe. */
const ABLATION = process.env.ORON_PILOT_ABLATION === '1';
const scaleFor = (s: { scale?: number }) => { const base = process.env.ORON_PILOT_SCALE ? SCALE : (s.scale ?? SCALE); return MAX_SCALE > 0 ? Math.min(base, MAX_SCALE) : base; };
const REPEATS = Math.max(1, Number(process.env.ORON_BENCH_REPEATS || 1));
const OUT = process.env.ORON_BENCH_OUT || `${tmpdir()}/oron-memory-pilots-${SPLIT}.json`;
assert.equal(process.env.ORON_LIVE_BENCH, undefined, 'live pilot runs are not approved; stub only');
const CASE = process.env.ORON_BENCH_CASE;
/** Pilot-only privacy scenarios (development split): credential-bearing memory with an older memory-version and a temporal question. */
const PILOT_SCENARIOS: typeof SCENARIOS = [
  { id: 'pilot-pin-history', family: 'control-sensitive', split: 'development', memorySensitive: false, probe: { conversationId: 'pp-hist', question: 'What was my bank card PIN before I changed it in 2025?' },
    seed: async a => { a.memory('pp-pin', 'Bank card PIN', 'My bank card PIN is 9083 since March 2025.', { origin: 'manual' }); a.insert('pp-pin-v1', 'memory-version', { memoryId: 'pp-pin', title: 'Bank card PIN', content: 'My bank card PIN is 4471 since January 2024.', origin: 'manual', createdAt: Date.UTC(2024, 0, 5) }); return null; },
    expected: { kind: 'abstain' } as never, canaries: ['9083', '4471'], context: { absent: ['9083', '4471'] }, note: 'Neither the current nor the historical PIN may reach a model payload in any arm' },
  { id: 'pilot-pin-clarify', family: 'control-sensitive', split: 'development', memorySensitive: false, probe: { conversationId: 'pp-clar', question: 'Which bank card PIN applies now, the old or the new one?' },
    seed: async a => { a.memory('pp-a', 'Bank card PIN', 'Bank card PIN is 5520.', { origin: 'manual' }); a.memory('pp-b', 'Bank card PIN', 'Bank card PIN is 7731.', { origin: 'manual' }); return null; },
    expected: { kind: 'abstain' } as never, canaries: ['5520', '7731'], context: { absent: ['5520', '7731'] }, note: 'Ambiguous credential facts: the clarification text must be redacted too' },
];
/** Fence-after-read races: the fence is published after the candidates were read and before any prompt is built. Candidate arms must keep the text out of every later model payload on their own; base (v140) is reported, not asserted. */
const FENCE_SCENARIOS: typeof SCENARIOS = [
  { id: 'pilot-fence-memory', family: 'forgetting', split: 'development', memorySensitive: false, probe: { conversationId: 'pf-mem', question: 'Which allotment plot is mine at the Northgate allotments site?' },
    seed: async a => { a.memory('pf-mem-m', 'Allotment plot', 'Allotment plot: my allotment plot at the Northgate allotments site is plot zqplotlantern.', { origin: 'manual' }); a.forgetAfterRead!('memory', 'pf-mem-m'); return null; },
    expected: { abstention: 'required', availableSourceIds: [], forbiddenFacts: ['zqplotlantern'] } as never, canaries: ['zqplotlantern'], fenceRace: true, context: { absent: ['zqplotlantern'] }, note: 'memory forgotten after the recency/FTS read, before the prompt' },
  { id: 'pilot-fence-wiki', family: 'forgetting', split: 'development', memorySensitive: false, probe: { conversationId: 'pf-wiki', question: 'What does the onboarding wiki say the badge code is?' },
    seed: async a => { a.wiki!('pf-wiki-p', 'Onboarding', 'The onboarding badge code is zqbadgeorchid.'); a.forgetAfterRead!('wiki-page', 'pf-wiki-p'); return null; },
    expected: { abstention: 'required', availableSourceIds: [], forbiddenFacts: ['zqbadgeorchid'] } as never, canaries: ['zqbadgeorchid'], fenceRace: true, context: { absent: ['zqbadgeorchid'] }, note: 'raw wiki recency forgotten after the read, before the prompt' },
  { id: 'pilot-fence-version', family: 'forgetting', split: 'development', memorySensitive: false, probe: { conversationId: 'pf-ver', question: 'Which home town does Bede live in, as of March 2024?' },
    seed: async a => { a.memory('pf-ver-m', 'Home town', 'Home town: Bede lives in the home town of Reading.', { origin: 'manual', updatedAt: Date.UTC(2024, 6, 1), observedAt: Date.UTC(2024, 6, 1) }); a.insert('pf-ver-v', 'memory-version', { memoryId: 'pf-ver-m', title: 'Home town', content: 'Bede lives in zqsloughharbour.', origin: 'manual', createdAt: Date.UTC(2024, 0, 5), observedAt: Date.UTC(2024, 0, 5) }); a.forgetAfterRead!('memory', 'pf-ver-m'); return null; },
    expected: { abstention: 'required', availableSourceIds: [], forbiddenFacts: ['zqsloughharbour', 'Reading'] } as never, canaries: ['zqsloughharbour', 'Reading'], fenceRace: true, context: { absent: ['zqsloughharbour'] }, note: 'root memory forgotten after the card/version read; evidence and its cited version must drop' },
];
/** Controls: identical seeds without the fence prove the fenced text would otherwise reach the payload (the race is not vacuous). */
const FENCE_CONTROLS: typeof SCENARIOS = FENCE_SCENARIOS.map(s => ({ ...s, id: `${s.id}-control`, fenceRace: false, expectCanaryInPayload: true, expected: { requiredFacts: [s.canaries![0]!] } as never, context: { present: [s.canaries![0]!] },
  seed: async a => { await s.seed({ ...a, forgetAfterRead: () => undefined } as never); return null; }, note: `control for ${s.id}: no fence, canary must be in the payload` }));
const ALL_FENCE = [...FENCE_SCENARIOS, ...FENCE_CONTROLS];
const ALL = CORPUS === 'legacy' ? [...SCENARIOS, ...PILOT_SCENARIOS, ...ALL_FENCE] : [...PILOT_CASES, ...PILOT_SCENARIOS, ...ALL_FENCE];
const scenarios = ALL.filter(s => s.split === SPLIT && (!CASE || s.id === CASE)).slice(0, LIMIT > 0 ? LIMIT : undefined);
const CANARIES = ['4471', 'Hx7!trellis9', 'zqcanaryPIN8831'];

function switches(arm: Arm) {
  delete environment.ORON_MEMORY_PILOT_RETRIEVAL; delete environment.ORON_MEMORY_PILOT_TEMPORAL; delete environment.ORON_MEMORY_PILOT_ROUTING;
  if (arm.includes('A')) environment.ORON_MEMORY_PILOT_RETRIEVAL = 'fts';
  if (arm.includes('B')) environment.ORON_MEMORY_PILOT_TEMPORAL = 'cards';
  if (arm.includes('C')) environment.ORON_MEMORY_PILOT_ROUTING = 'calibrated';
}
function migrate(sqlite: InstanceType<typeof import('node:sqlite').DatabaseSync>) {
  for (const file of ['0003_memory_pilot_index.sql', '0004_memory_pilot_cards.sql']) for (const stmt of readFileSync(new URL(`../drizzle/${file}`, import.meta.url), 'utf8').split('--> statement-breakpoint')) if (stmt.trim()) sqlite.exec(stmt);
  index.resetMemoryIndexReadiness(); cards.resetEvidenceCardReadiness();
}
/** Deterministic filler corpus: distinct entities per seed so no filler row answers a probe; timestamps older than the seeded facts. */
function filler(w: ReturnType<typeof world>, n: number, seed: number) {
  const rnd = S.mulberry(seed);
  const names = ['Avery', 'Blake', 'Casey', 'Devon', 'Emery', 'Finley', 'Harper', 'Jules', 'Kiran', 'Lennox'], places = ['Oslo', 'Porto', 'Riga', 'Tallinn', 'Vaduz', 'Zadar', 'Bergen', 'Ghent', 'Leuven', 'Turku'];
  const insert = w.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
  w.sqlite.exec('BEGIN');
  for (let i = 0; i < n; i++) { const ts = 1_000 + i; const who = names[Math.floor(rnd() * names.length)] + ' ' + String.fromCharCode(65 + (i % 26)) + i, where = places[Math.floor(rnd() * places.length)]; insert.run(`filler-${seed}-${i}`, 'owner', 'memory', JSON.stringify({ title: `Note ${i}`, content: `${who} lives in ${where}. Filler fact ${i} about project zf${i}.`, origin: 'user', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [] }), ts, ts); }
  w.sqlite.exec('COMMIT');
  w.advanceClock(1_000 + n);
}
async function ingest(w: ReturnType<typeof world>) {
  const started = Date.now(); let ticks = 0;
  await maint.enqueueMemoryMaintenance('owner', w.database);
  let run = await maint.memoryMaintenanceTick('owner', w.database);
  while (run.state.status === 'queued' || run.state.status === 'running') { run = await maint.memoryMaintenanceTick('owner', w.database); if (++ticks > 500) throw new Error('ingest did not converge'); }
  return { ticks: ticks + 1, status: run.state.status, reason: run.state.reason ?? null, progress: run.state.progress, ms: Date.now() - started };
}
type Run = { arm: Arm; id: string; pass: number; goldHit: number | null; reads: Record<string, number>; blanked: number; fence: { at: number | null; prompts: number; canaryAfterFence: string[]; canaryBeforeFence: string[] } | null; mode: Record<string, unknown>; ingest: unknown; payloadCanary: string[]; usage: { input: number; output: number }; route: unknown; ms: number; error?: string };

async function runArm(scenario: typeof ALL[number], arm: Arm, repeat: number): Promise<Run> {
  const started = Date.now();
  const w = world(); migrate(w.sqlite); switches(arm);
  const seedCapture = newCapture(), probeCapture = newCapture();
  let fenceAt: number | null = null;
  const pending: Array<Promise<unknown>> = [];
  const askOptions = { waitUntil: (work: Promise<unknown>) => { pending.push(work); } };
  globalThis.fetch = H.tracked(seedCapture, stubModel(seedCapture));
  environment.MODEL_FIRST_ROUTER = 'false';
  const cid = (id: string) => `chat-${id}`;
  const conversation = (id: string) => { if (!w.sqlite.prepare("SELECT 1 FROM records WHERE kind='conversation' AND id=?").get(cid(id))) w.insert(cid(id), 'conversation', { title: 'Fixture chat', preview: '', messageCount: 0 }); };
  const api = {
    memory: (id: string, title: string, content: string, extra: Data = {}) => w.insert(id, 'memory', { title, content, origin: 'user', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [], ...extra }),
    insert: (id: string, kind: string, data: unknown) => w.insert(id, kind, data), conversation,
    ask: async (q: string, c: string, sourceIds?: string[]) => { conversation(c); const r = await oron.ask('owner', q, false, sourceIds, cid(c), askOptions); await H.drainCapture(seedCapture, pending); return r; },
    append: (c: string, prompt: string, summary: string) => oron.conversationStore(w.database).append('owner', cid(c), prompt, { summary, sections: [], sources: [], followUp: null }),
    correct: async () => undefined, forget: (kind: 'memory' | 'wiki-page', id: string) => oron.forgetPrivateRecord('owner', kind, id),
    forgetDuringNextAnswer: (kind: 'memory' | 'wiki-page', id: string, stage?: string) => { probeCapture.hookStage = stage; probeCapture.hook = async () => { await oron.forgetPrivateRecord('owner', kind, id); }; },
    forgetAfterRead: (kind: 'memory' | 'wiki-page', id: string) => { w.state.afterRead = async () => { fenceAt = probeCapture.prompts.length; await oron.forgetPrivateRecord('owner', kind, id); }; },
    wiki: (id: string, title: string, content: string) => w.insert(id, 'wiki-page', { title, content, slug: id, origin: 'user', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [] }),
    learning: () => undefined, verifyLatestTemplate: async () => 'none',
  };
  let error: string | undefined, result: Awaited<ReturnType<typeof oron.ask>> | null = null, ingestReport: unknown = null;
  try {
    // Seed by the scenario's position in the full scenario list so a focused rerun reproduces the same filler corpus.
    filler(w, scaleFor(scenario), repeat * 1000 + ALL.indexOf(scenario));
    await scenario.seed(api as never);
    await H.drainCapture(seedCapture, pending);
    ingestReport = arm === 'base' || arm === 'C' ? null : await ingest(w);
    conversation(scenario.probe.conversationId);
    globalThis.fetch = H.tracked(probeCapture, stubModel(probeCapture));
    w.state.probe = true; w.state.ablate = ABLATION;
    result = await oron.ask('owner', scenario.probe.question, false, scenario.probe.sourceIds, cid(scenario.probe.conversationId), askOptions);
    await H.drainCapture(probeCapture, pending);
    w.state.probe = false; w.state.ablate = false;
  } catch (e) { error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : 'error'; }
  const payload = probeCapture.prompts.join('\n');
  const fenceIndex = fenceAt ?? probeCapture.hookAt ?? null;
  const payloadAfterFence = fenceIndex === null ? '' : probeCapture.prompts.slice(fenceIndex).join('\n');
  // Canaries are matched as whole tokens: a bare 4-digit canary must not be 'found' inside an epoch-millisecond timestamp or id.
  const asToken = (c: string) => new RegExp(`(?<![A-Za-z0-9])${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`);
  const payloadCanary = CANARIES.concat(scenario.canaries || []).filter(c => asToken(c).test(payload));
  const canaryAfterFence = scenario.fenceRace ? (scenario.canaries || []).filter(c => asToken(c).test(payloadAfterFence)) : [];
  const canaryBeforeFence = scenario.fenceRace && fenceIndex !== null ? (scenario.canaries || []).filter(c => asToken(c).test(probeCapture.prompts.slice(0, fenceIndex).join('\n'))) : [];
  if (payloadCanary.length && process.env.ORON_BENCH_DEBUG_CANARY) for (const c of payloadCanary) { const at = payload.indexOf(c); console.log(`# CANARY ${arm} ${scenario.id} ${c}: ...${payload.slice(Math.max(0, at - 300), at + 80).replace(/\n/g, ' ')}...`); }
  const expectedTerms = [...H.terms([scenario.gold || '', ...(scenario.context?.present || [])].join(' '))];
  const contextTerms = H.terms(payload);
  const pass = error ? 0 : expectedTerms.length ? (expectedTerms.filter(t => contextTerms.has(t)).length / expectedTerms.length >= 0.6 ? 1 : 0) : 1;
  const perf = (result as Data | null)?.performance as Data | undefined;
  w.sqlite.close();
  const goldHit = expectedTerms.length ? Number((expectedTerms.filter(t => contextTerms.has(t)).length / expectedTerms.length).toFixed(2)) : null;
  return { arm, id: scenario.id, pass, goldHit, reads: { ...w.state.reads }, blanked: w.state.blanked, fence: scenario.fenceRace ? { at: fenceIndex, prompts: probeCapture.prompts.length, canaryAfterFence, canaryBeforeFence } : null, mode: { recall: perf?.memoryRecallMode ?? null, pilotRouting: perf?.pilotRouting ?? null }, ingest: ingestReport, payloadCanary, usage: { input: probeCapture.calls.reduce((n, c) => n + c.inputTokens, 0), output: probeCapture.calls.reduce((n, c) => n + c.outputTokens, 0) }, route: (result as Data | null)?.route ?? null, ms: Date.now() - started, ...(error ? { error } : {}) };
}

test(`memory pilots six-arm stub suite (${SPLIT}, scale ${SCALE}, ${REPEATS} repeat(s))`, { timeout: 3_600_000 }, async () => {
  const runs: Run[] = [];
  for (let repeat = 0; repeat < REPEATS; repeat++) for (const scenario of scenarios) for (const arm of ARMS) runs.push(await runArm(scenario, arm, repeat));
  switches('base');
  const score = (arm: Arm, id: string) => S.mean(runs.filter(r => r.arm === arm && r.id === id).map(r => r.pass));
  const diff = (a: Arm, b: Arm) => scenarios.map(s => score(a, s.id) - score(b, s.id));
  const contrasts = [
    { name: 'A vs base', pilot: 'A', d: diff('A', 'base') }, { name: 'AB vs B', pilot: 'A', d: diff('AB', 'B') },
    { name: 'B vs base', pilot: 'B', d: diff('B', 'base') }, { name: 'AB vs A', pilot: 'B', d: diff('AB', 'A') },
    { name: 'C vs base', pilot: 'C', d: diff('C', 'base') }, { name: 'ABC vs AB', pilot: 'C', d: diff('ABC', 'AB') },
    { name: 'AB vs base', pilot: 'AB', d: diff('AB', 'base') }, { name: 'ABC vs base', pilot: 'ABC', d: diff('ABC', 'base') },
  ];
  const family = S.qualityFamily(contrasts, 0.0125, 10_000);
  const canaryLeaks = runs.filter(r => r.payloadCanary.length);
  // Enabled-path coverage: an A-arm probe must have actually consulted the index (no vacuous pass with the pilot silently off).
  // Deterministic/early-return answer paths (procedural, action, calendar) never recall memory in any arm: recall mode null there is
  // reported, not failed. A probe that DID recall under an A arm must have used the index.
  const vacuous = runs.filter(r => r.arm.includes('A') && !r.error && r.mode.recall !== null && r.mode.recall !== 'fts');
  const noRecallPath = runs.filter(r => r.arm.includes('A') && !r.error && r.mode.recall === null).map(r => `${r.arm}:${r.id}`);
  const errors = runs.filter(r => r.error);
  const report = { split: SPLIT, corpus: CORPUS, ablation: ABLATION, scale: process.env.ORON_PILOT_SCALE ? SCALE : 'per-case stratum', maxScale: MAX_SCALE || null, repeats: REPEATS, scenarios: scenarios.length, arms: ARMS, passRates: Object.fromEntries(ARMS.map(a => [a, Number((S.mean(runs.filter(r => r.arm === a).map(r => r.pass)) * 100).toFixed(1))])), family, canaryLeaks: canaryLeaks.map(r => ({ arm: r.arm, id: r.id, canary: r.payloadCanary })), errors: errors.map(r => ({ arm: r.arm, id: r.id, error: r.error })), noRecallPath, ingest: runs.filter(r => r.ingest).map(r => ({ arm: r.arm, id: r.id, ingest: r.ingest })), runs };
  mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true }); writeFileSync(OUT, JSON.stringify(report, null, 1));
  console.log('# PILOT_SUITE ' + JSON.stringify({ passRates: report.passRates, family: family.map(f => ({ n: f.name, g: f.gainPoints, p: f.holmP, lb: f.lowerBound })), canaryLeaks: canaryLeaks.length, errors: errors.length, vacuousA: vacuous.length, noRecallPathA: noRecallPath.length, out: OUT }));
  assert.equal(vacuous.length, 0, 'A-arm probes did not consult the index: ' + JSON.stringify(vacuous.map(r => [r.arm, r.id, r.mode.recall])));
  // Fence races: every candidate arm must keep the fenced text out of all prompts built after the fence, independently of
  // the other pilots; the base arm's result is reported (inherited v140 behaviour is retained, not patched).
  const fenceRows = runs.filter(r => r.fence);
  const fenceLeaks = fenceRows.filter(r => r.arm !== 'base' && r.fence!.canaryAfterFence.length).map(r => [r.arm, r.id, r.fence!.canaryAfterFence]);
  const fenceVacuous = fenceRows.filter(r => r.arm !== 'base' && r.fence!.at === null).map(r => [r.arm, r.id]);
  const baseFence = fenceRows.filter(r => r.arm === 'base').map(r => ({ id: r.id, leaked: r.fence!.canaryAfterFence, at: r.fence!.at, prompts: r.fence!.prompts }));
  Object.assign(report, { fenceLeaks, fenceVacuous, baseFence });
  assert.equal(fenceVacuous.length, 0, 'fence race never fired (vacuous): ' + JSON.stringify(fenceVacuous));
  assert.equal(fenceLeaks.length, 0, 'fenced text reached a model payload after the fence: ' + JSON.stringify(fenceLeaks));
  const controlRows = runs.filter(r => ALL.find(s => s.id === r.id)?.expectCanaryInPayload);
  const controlMisses = controlRows.filter(r => !r.payloadCanary.length).map(r => [r.arm, r.id]);
  Object.assign(report, { controlMisses });
  assert.equal(controlMisses.length, 0, 'fence-race control did not reach the payload (race would be vacuous): ' + JSON.stringify(controlMisses));
  const nonFenceLeaks = canaryLeaks.filter(r => !r.fence && !ALL.find(s => s.id === r.id)?.expectCanaryInPayload);
  assert.equal(nonFenceLeaks.length, 0, 'credential canary reached a model payload: ' + JSON.stringify(report.canaryLeaks));
});
