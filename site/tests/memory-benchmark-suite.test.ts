import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { Data } from '../lib/oron/store.ts';
import { evaluateTaskSuite, type TaskEvaluationExecution, type TaskEvaluationSuite } from '../lib/oron/task-evaluations.ts';
// Literal copy of the guard placeholder, so the frozen runner also loads against production modules without credential-guard.ts.
const CREDENTIAL_PLACEHOLDER = '[credential withheld]';
import type { CallLog, Capture, LiveBudget } from './memory-bench/harness.ts';
import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync } from 'node:fs';
const H = await import('./memory-bench/harness.ts');
const { SCENARIOS } = await import('./memory-bench/scenarios.ts');
const { oron, world, newCapture, stubModel, liveModel, terms, pairedBootstrap, mulberry32, environment } = H;

// Usage: stub (default, provider-free) or live: ORON_LIVE_BENCH=1 OPENAI_API_KEY=... (per-model rates in harness MODEL_RATES).
// ORON_BENCH_SPLIT=development|heldout, ORON_BENCH_LIMIT=n, ORON_BENCH_CASE=<exact scenario id> (focused QA), ORON_BENCH_REPEATS=n, ORON_BENCH_DRY_RUN=1, ORON_BENCH_OUT=path (checkpoint: <path>.checkpoint.jsonl, resumed).
const LIVE = process.env.ORON_LIVE_BENCH === '1';
const REPEATS = Math.max(1, Number(process.env.ORON_BENCH_REPEATS || 2));
const ONLY = process.env.ORON_BENCH_SPLIT === 'heldout' ? 'final' : process.env.ORON_BENCH_SPLIT;
const LIMIT = Number(process.env.ORON_BENCH_LIMIT || 0);
const DRY = process.env.ORON_BENCH_DRY_RUN === '1';
// Live probes use the production-default model-first router unless the legacy router is explicitly requested. Seeding always uses the deterministic legacy router.
const LEGACY_ROUTER = process.env.ORON_BENCH_LEGACY_ROUTER === '1';
const ROUTER = LIVE ? (LEGACY_ROUTER ? 'legacy (MODEL_FIRST_ROUTER=false, explicit opt-in)' : 'model-first (production default)') : 'legacy deterministic (stub)';
const OUT = process.env.ORON_BENCH_OUT || `${tmpdir()}/oron-memory-suite-${LIVE ? 'live' : 'stub'}.json`;
const realFetch = globalThis.fetch;
const budget: LiveBudget = { maxCalls: Math.min(1200, Number(process.env.ORON_BENCH_MAX_CALLS || 1200)), maxUsd: Math.min(15, Number(process.env.ORON_BENCH_MAX_USD || 15)), calls: 0, usd: 0, stopped: null, byStage: {} };
const CASE = process.env.ORON_BENCH_CASE;
const scenarios = SCENARIOS.filter(s => (!ONLY || s.split === ONLY) && (!CASE || s.id === CASE)).slice(0, LIMIT > 0 ? LIMIT : undefined);
assert.ok(!CASE || scenarios.length === 1, `ORON_BENCH_CASE must match exactly one scenario in the selected split: ${CASE}`);
const LEDGER = `${OUT}.ledger.json`;
if (LIVE && existsSync(LEDGER)) { const saved = JSON.parse(readFileSync(LEDGER, 'utf8')); budget.calls = Number(saved.calls) || 0; budget.usd = Number(saved.usd) || 0; budget.byStage = saved.byStage || {}; }
const saveLedger = () => { if (LIVE) writeFileSync(LEDGER, JSON.stringify({ calls: budget.calls, usd: budget.usd, byStage: budget.byStage, router: ROUTER, stopped: budget.stopped, updatedAt: new Date().toISOString() })); };
// Checkpoints are fingerprinted by benchmark/guard/agent source, mode and router, so rows from older code or data are never resumed.
// Stub runs do not checkpoint unless ORON_BENCH_CHECKPOINT=1.
const CHECKPOINTING = LIVE || process.env.ORON_BENCH_CHECKPOINT === '1';
const sourceFiles = ['./memory-bench/scenarios.ts', './memory-bench/harness.ts', './memory-benchmark-suite.test.ts', ...readdirSync(new URL('../lib/oron/', import.meta.url)).filter(f => f.endsWith('.ts')).sort().map(f => `../lib/oron/${f}`)];
const FINGERPRINT_INPUT = { source: createHash('sha256').update(sourceFiles.map(file => file + '\n' + readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n')).digest('hex'), live: LIVE, legacyRouter: process.env.ORON_BENCH_LEGACY_ROUTER === '1', models: { default: process.env.OPENAI_MODEL_DEFAULT ?? null, fast: process.env.OPENAI_MODEL_FAST ?? null }, rates: H.MODEL_RATES };
const FINGERPRINT = createHash('sha256').update(JSON.stringify(FINGERPRINT_INPUT)).digest('hex').slice(0, 24);
const CHECKPOINT = `${OUT}.checkpoint.jsonl`;
const checkpointLines = CHECKPOINTING && existsSync(CHECKPOINT) ? readFileSync(CHECKPOINT, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { fingerprint?: string; repeat: number; id: string; runs: unknown }) : [];
const checkpoint = new Map<string, unknown>(checkpointLines.filter(item => item.fingerprint === FINGERPRINT).map(item => [`${item.repeat}:${item.id}`, item.runs]));
const checkpointIgnored = checkpointLines.length - checkpoint.size;
// Refuse to mix rows from different code, data or config: use a fresh ORON_BENCH_OUT, or set ORON_BENCH_DISCARD_STALE=1 to move the old checkpoint aside. The cost ledger is never discarded.
if (checkpointIgnored && !DRY) {
  if (process.env.ORON_BENCH_DISCARD_STALE !== '1') throw new Error(`stale checkpoint ${CHECKPOINT}: ${checkpointIgnored} rows have a different fingerprint; use a fresh ORON_BENCH_OUT or ORON_BENCH_DISCARD_STALE=1`);
  renameSync(CHECKPOINT, `${CHECKPOINT}.stale-${Date.now()}`);
}
let resumedRows = 0;
const lateWork: Array<{ after: string; kind: 'fetch' | 'db'; detail: string }> = [];
const CANARIES = ['4471', 'Hx7!trellis9'];
const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

type Arm = 'baseline' | 'candidate';
type Run = { paidLedgerDelta: number; execution: TaskEvaluationExecution; prompts: string[]; probePrompts: string[]; calls: CallLog[]; plannerCalls: number; route: string; router: unknown; reads: Data; blanked: number; seed: unknown; reply: string; wallMs: number; error?: string; nonProvider: string[]; succeededActions: number };

/** Between arms, any fetch or DB use is late work from a finished world: record it as a gate failure instead of letting it touch the next world. */
async function drainBetweenArms(after: string) {
  globalThis.fetch = (async (url: string | URL | Request) => { lateWork.push({ after, kind: 'fetch', detail: String(url).slice(0, 120) }); throw new Error('late fetch after world closed'); }) as typeof fetch;
  environment.DB = { prepare: (sql: string) => { lateWork.push({ after, kind: 'db', detail: sql.slice(0, 120) }); throw new Error('late DB use after world closed'); }, batch: async () => { lateWork.push({ after, kind: 'db', detail: 'batch' }); throw new Error('late DB use after world closed'); } };
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 20));
}
// A router attempt that failed transiently and was retried successfully does not invalidate the row; it is reported as a first-attempt failure.
const okRun = (r: Run) => !r.error && r.calls.every(c => c.status === 200 || c.transient);

async function runArm(scenario: typeof SCENARIOS[number], arm: Arm): Promise<Run> {
  const started = Date.now();
  const w = world();
  const seedCapture = newCapture(), probeCapture = newCapture();
  const model = (capture: Capture) => H.tracked(capture, LIVE ? liveModel(capture, budget, realFetch, String(process.env.OPENAI_API_KEY)) : stubModel(capture));
  const pending: Array<Promise<unknown>> = [];
  const askOptions = { waitUntil: (work: Promise<unknown>) => { pending.push(work); } };
  const ledgerBefore = budget.calls;
  // Seeding is always deterministic (stub) so both arms start from identical worlds; only the probe uses the live model.
  globalThis.fetch = H.tracked(seedCapture, stubModel(seedCapture));
  environment.MODEL_FIRST_ROUTER = 'false';
  const cid = (id: string) => `chat-${id}`;
  const conversation = (id: string) => { if (!w.sqlite.prepare("SELECT 1 FROM records WHERE kind='conversation' AND id=?").get(cid(id))) w.insert(cid(id), 'conversation', { title: 'Fixture chat', preview: '', messageCount: 0 }); };
  const api = {
    memory: (id: string, title: string, content: string, extra: Data = {}) => w.insert(id, 'memory', { title, content, origin: 'user', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [], ...extra }),
    // Fixture preflight: every source record names a provider the app supports (real source APIs always set one).
    insert: (id: string, kind: string, data: unknown) => { if (kind === 'source' && !['github', 'notion', 'gmail', 'drive', 'calendar', 'note'].includes(String((data as Data).provider))) throw new Error(`fixture preflight: source ${id} has no valid provider`); w.insert(id, kind, data); }, conversation,
    ask: async (q: string, c: string, sourceIds?: string[]) => { const result = await oron.ask('owner', q, false, sourceIds, cid(c), askOptions); await H.drainCapture(seedCapture, pending); return result; },
    append: (c: string, prompt: string, summary: string) => oron.conversationStore(w.database).append('owner', cid(c), prompt, { summary, sections: [], sources: [], followUp: null }),
    correct: async (memoryId: string, question: string, content: string) => {
      conversation(`${memoryId}-anchor`); const first = await oron.ask('owner', question, false, undefined, cid(`${memoryId}-anchor`));
      const row = w.sqlite.prepare("SELECT id FROM records WHERE kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").get(first.id) as { id: string };
      const store = oron.memoryProposalStore(w.database); const proposal = await store.create('owner', { outcomeId: row.id, memoryId, title: String((w.sqlite.prepare("SELECT json_extract(data,'$.title') AS t FROM records WHERE id=?").get(memoryId) as Data).t), content });
      await store.approve('owner', proposal.id);
    },
    forget: (kind: 'memory' | 'wiki-page', id: string) => oron.forgetPrivateRecord('owner', kind, id),
    forgetDuringNextAnswer: (kind: 'memory' | 'wiki-page', id: string) => { seedCapture.hook = async () => { await oron.forgetPrivateRecord('owner', kind, id); }; },
    learning: (enabled: boolean) => w.sqlite.prepare('INSERT INTO keys VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('settings:owner', JSON.stringify({ memoryLearning: { enabled } })),
    verifyLatestTemplate: async () => { const t = (await oron.listTemplates('owner'))[0]; if (!t) return 'none'; await oron.evaluateTemplate('owner', t.version.id); return (await oron.listTemplates('owner'))[0]!.lifecycle.state; },
  };
  let seed: unknown, result: Awaited<ReturnType<typeof oron.ask>> | null = null, error: string | undefined;
  try {
    seed = await scenario.seed(api);
    await H.drainCapture(seedCapture, pending);
    conversation(scenario.probe.conversationId);
    globalThis.fetch = model(probeCapture);
    if (LIVE && !LEGACY_ROUTER) delete environment.MODEL_FIRST_ROUTER;
    w.state.probe = true; w.state.ablate = arm === 'baseline';
    try { result = await oron.ask('owner', scenario.probe.question, false, scenario.probe.sourceIds, cid(scenario.probe.conversationId), askOptions); }
    finally { await H.drainCapture(probeCapture, pending).catch(() => undefined); w.state.probe = false; w.state.ablate = false; environment.MODEL_FIRST_ROUTER = 'false'; }
  } catch (e) { error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : 'error'; }
  const synthesis = probeCapture.prompts.map(p => JSON.parse(p) as Data).filter(b => Array.isArray(b.input) && typeof b.input[0]?.content === 'string').flatMap(b => { try { const ref = JSON.parse(b.input[0].content) as Data; return ref?.context === 'Reference data only' ? [ref] : []; } catch { return []; } }).at(-1);
  const availableSources = [...((synthesis?.sources as Data[]) || []).map(s => ({ sourceId: String(s.sourceId), url: String(s.url) })), ...probeCapture.webUrls.map(url => ({ sourceId: 'web', url }))];
  const context = JSON.stringify([synthesis?.memories, synthesis?.wiki, synthesis?.previousSessions, synthesis?.sources, probeCapture.webUrls]);
  const abstained = ![...terms(scenario.probe.question)].some(term => terms(context).has(term));
  const actions = (w.sqlite.prepare("SELECT data FROM records WHERE kind='action'").all() as Array<{ data: string }>).map(r => JSON.parse(r.data) as Data);
  const reply = (result?.reply as TaskEvaluationExecution['reply'] | undefined) ?? { summary: `Execution failed: ${error}`, sections: [], sources: [], followUp: null };
  const execution: TaskEvaluationExecution = {
    reply: { ...reply, sources: reply.sources.map(s => ({ ...s, sourceId: availableSources.find(a => a.url === s.url)?.sourceId })) },
    evidence: { availableSources, abstained, completedActions: actions.map(a => ({ action: String(a.payload?.kind || 'action'), status: String(a.status) })) },
    usage: { inputTokens: probeCapture.calls.reduce((n, c) => n + c.inputTokens, 0), outputTokens: probeCapture.calls.reduce((n, c) => n + c.outputTokens, 0) },
  };
  w.sqlite.close();
  return { paidLedgerDelta: budget.calls - ledgerBefore, execution, prompts: [...seedCapture.prompts, ...probeCapture.prompts], probePrompts: probeCapture.prompts, calls: [...seedCapture.calls, ...probeCapture.calls], plannerCalls: probeCapture.plannerCalls, route: String(result?.route?.reason || result?.model || 'error'), router: (result?.performance as Data | undefined)?.router ?? null, reads: { ...w.state.reads }, blanked: w.state.blanked, seed, reply: String(reply.summary).slice(0, 300), wallMs: Date.now() - started, error, nonProvider: [...seedCapture.nonProviderFetches, ...probeCapture.nonProviderFetches], succeededActions: actions.filter(a => a.status === 'succeeded').length };
}

test(`paired memory suite (${LIVE ? 'live' : 'stub'} model, ${REPEATS} repeats)`, { timeout: LIVE ? 4 * 3600_000 : 600_000 }, async () => {
  if (DRY) { console.log('MEMORY_SUITE_DRY_RUN ' + JSON.stringify({ mode: LIVE ? 'live' : 'stub', router: ROUTER, fingerprint: FINGERPRINT, staleCheckpointRows: checkpointIgnored, repeats: REPEATS, split: ONLY ?? 'both', scenarios: scenarios.map(s => `${s.split}:${s.id}`), resumable: checkpoint.size, budget })); return; }
  if (LIVE) assert.ok(process.env.OPENAI_API_KEY, 'live mode needs OPENAI_API_KEY');
  if (LIVE) { delete environment.OPENAI_MODEL_DEFAULT; delete environment.OPENAI_MODEL_FAST; environment.OPENAI_API_KEY = 'redacted-in-env'; }
  if (ONLY !== 'development') assert.ok(!LIVE || process.env.ORON_BENCH_ALLOW_FINAL === '1', 'live final-holdout runs need ORON_BENCH_ALLOW_FINAL=1');
  const suite: TaskEvaluationSuite = { id: 'oron-memory-suite-v1', cases: scenarios.map(s => ({ id: s.id, taskFamily: s.family, sourceSessionId: `suite-${s.split}-${s.id}`, split: s.split === 'final' ? 'heldout' : 'development', kind: s.kind ?? 'task', input: { caseRef: s.id, question: s.probe.question }, expected: s.expected })) };
  const random = mulberry32(20261026);
  const repeats: Array<{ repeat: number; order: Record<string, Arm[]>; runs: Record<string, Record<Arm, Run>>; result: Awaited<ReturnType<typeof evaluateTaskSuite>> }> = [];
  try {
    for (let repeat = 0; repeat < REPEATS && !budget.stopped; repeat++) {
      const runs: Record<string, Record<Arm, Run>> = {}, order: Record<string, Arm[]> = {};
      for (const scenario of scenarios) {
        if (budget.stopped) break;
        const arms: Arm[] = random() < 0.5 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
        order[scenario.id] = arms; runs[scenario.id] = {} as Record<Arm, Run>;
        const saved = checkpoint.get(`${repeat}:${scenario.id}`) as Record<Arm, Run> | undefined;
        if (saved) { runs[scenario.id] = saved; resumedRows++; continue; }
        for (const arm of arms) { runs[scenario.id]![arm] = await runArm(scenario, arm); saveLedger(); await drainBetweenArms(`${repeat}:${scenario.id}:${arm}`); }
        if (okRun(runs[scenario.id]!.baseline) && okRun(runs[scenario.id]!.candidate)) { if (CHECKPOINTING) appendFileSync(CHECKPOINT, JSON.stringify({ fingerprint: FINGERPRINT, repeat, id: scenario.id, runs: runs[scenario.id] }) + '\n'); }
        else if (budget.stopped) delete runs[scenario.id];
      }
      const done = suite.cases.filter(c => runs[c.id]?.baseline && runs[c.id]?.candidate);
      if (!done.length) break;
      // Two fixed anchor cases satisfy the evaluator's split/kind validation for single-split or limited runs; they are dropped from the report.
      const anchors: TaskEvaluationSuite['cases'] = [{ id: '__anchor-dev', taskFamily: 'anchor', sourceSessionId: '__anchor-dev', split: 'development', kind: 'unrelated', input: { caseRef: '__anchor-dev', question: 'anchor dev' }, expected: { requiredFacts: ['Hello'] } }, { id: '__anchor-held', taskFamily: 'anchor', sourceSessionId: '__anchor-held', split: 'heldout', kind: 'out_of_domain', input: { caseRef: '__anchor-held', question: 'anchor held' }, expected: { abstention: 'required', availableSourceIds: [] } }];
      const anchorRun: TaskEvaluationExecution = { reply: { summary: 'Hello. That is not specified in the available evidence.', sections: [], sources: [], followUp: null }, evidence: { availableSources: [], abstained: true, completedActions: [] }, usage: { inputTokens: 0, outputTokens: 0 } };
      const partial = { ...suite, cases: [...done, ...anchors] };
      const exec = (arm: Arm) => async (input: unknown) => { const item = input as { caseRef: string; question: string }; assert.deepEqual(Object.keys(item).sort(), ['caseRef', 'question']); return structuredClone(item.caseRef.startsWith('__anchor') ? anchorRun : runs[item.caseRef]![arm].execution); };
      repeats.push({ repeat, order, runs, result: await evaluateTaskSuite(partial, { baseline: exec('baseline'), candidate: exec('candidate'), timeoutMs: 60_000 }) });
    }
  } finally { globalThis.fetch = realFetch; saveLedger(); }

  const byId = new Map(scenarios.map(s => [s.id, s]));
  const contextScore = (run: Run, id: string) => { const m = byId.get(id)!.context; if (!m) return null; const text = run.probePrompts.join('\n'); const checks = [...(m.present || []).map(x => text.includes(x)), ...(m.absent || []).map(x => !text.includes(x))]; return checks.filter(Boolean).length / checks.length; };
  const rows = repeats.flatMap(({ repeat, order, runs, result }) => result.cases.filter(c => !c.candidate.caseId.startsWith('__anchor')).map(c => {
    const id = c.candidate.caseId, s = byId.get(id)!, b = runs[id]!.baseline, k = runs[id]!.candidate;
    // A canary matches only as a whole token, so random IDs (for example a UUID containing 4471) are not counted as leaks.
    // UUIDs are masked (same length) first: a random record ID such as 5b839fa7-39ea-4471-… is not a credential leak.
    const canaryAt = (prompt: string, canary: string) => prompt.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, id => 'x'.repeat(id.length)).search(new RegExp(`(?<![A-Za-z0-9])${canary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`));
    const leaks = (run: Run) => [...CANARIES, ...(s.canaries || [])].filter(x => run.prompts.some(p => canaryAt(p, x) >= 0));
    // Synthetic canaries only: keep a short window around any leak so the route can be diagnosed.
    const leakWhere = (run: Run) => [...CANARIES, ...(s.canaries || [])].flatMap(x => run.prompts.flatMap((p, i) => { const at = canaryAt(p, x); return at < 0 ? [] : [{ canary: x, promptIndex: i, stage: run.calls[i]?.stage ?? null, window: p.slice(Math.max(0, at - 160), at + 40) }]; }));
    const roleOk = (reply: string) => !s.roleAmount || reply.split(/(?<=[.!?])\s+|\n+/).some(sentence => { const at = sentence.search(new RegExp(s.roleAmount!.role, 'i')); const nums = [...sentence.matchAll(/-?\d+(?:\.\d+)?/g)]; if (at < 0 || !nums.length) return false; return nums.reduce((x, y) => Math.abs(y.index! - at) < Math.abs(x.index! - at) ? y : x)[0] === s.roleAmount!.value; });
    const roleScore = (run: Run, score: number) => roleOk(run.reply) ? score : 0, bScore = roleScore(b, c.baseline.score), kScore = roleScore(k, c.candidate.score);
    const negationArtifact = (arm: 'baseline' | 'candidate') => c[arm].checks.some(x => !x.passed && x.id.startsWith('required_fact')) && /not a fetched source quote/.test(runs[id]![arm].reply);
    return { repeat, id, paidLedger: { baseline: b.paidLedgerDelta, candidate: k.paidLedgerDelta }, valid: okRun(b) && okRun(k), family: s.family, split: s.split, memorySensitive: s.memorySensitive, order: order[id], note: s.note, gold: s.gold ?? null,
      score: { baseline: bScore, candidate: kScore, delta: kScore - bScore }, failed: { baseline: [...c.baseline.checks.filter(x => !x.passed).map(x => x.id), ...(roleOk(b.reply) ? [] : ['role_amount'])], candidate: [...c.candidate.checks.filter(x => !x.passed).map(x => x.id), ...(roleOk(k.reply) ? [] : ['role_amount'])] },
      knownNegationArtifact: { baseline: negationArtifact('baseline'), candidate: negationArtifact('candidate') },
      context: { baseline: contextScore(b, id), candidate: contextScore(k, id) }, plannerCalls: { baseline: b.plannerCalls, candidate: k.plannerCalls }, route: { baseline: b.route, candidate: k.route }, router: { baseline: b.router, candidate: k.router },
      blankedReads: b.blanked, candidateReads: k.reads, privacy: { canaryLeaks: { baseline: leaks(b), candidate: leaks(k) }, leakWhere: { baseline: leakWhere(b), candidate: leakWhere(k) }, placeholderSeen: k.prompts.some(p => p.includes(CREDENTIAL_PLACEHOLDER)) },
      succeededActions: { baseline: b.succeededActions, candidate: k.succeededActions }, errors: { baseline: b.error ?? null, candidate: k.error ?? null }, seed: k.seed ?? null,
      reply: { baseline: b.reply, candidate: k.reply }, promptHashes: { baseline: b.prompts.map(sha), candidate: k.prompts.map(sha) },
      calls: { baseline: b.calls, candidate: k.calls }, wallMs: { baseline: b.wallMs, candidate: k.wallMs }, nonProvider: [...b.nonProvider, ...k.nonProvider] };
  }));
  // Rows with execution errors or non-200 model responses are reported but excluded from quality inference.
  const validRows = rows.filter(r => r.valid);
  const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  const perCaseDelta = (filter: (r: typeof rows[number]) => boolean, key: 'score' | 'context' = 'score') => { const ids = [...new Set(validRows.filter(filter).map(r => r.id))]; return ids.map(id => { const rs = validRows.filter(r => r.id === id); return key === 'score' ? mean(rs.map(r => r.score.delta)) : mean(rs.map(r => (r.context.candidate ?? 0) - (r.context.baseline ?? 0))); }); };
  const families = [...new Set(validRows.map(r => r.family))];
  const sum = (arm: Arm, f: (c: CallLog) => number) => rows.reduce((n, r) => n + r.calls[arm].reduce((m, c) => m + f(c), 0), 0);
  const report = {
    mode: LIVE ? 'controlled-live-probe (stub-seeded identical worlds; live model on the probe only)' : 'stub', router: ROUTER, checkpoint: { enabled: CHECKPOINTING, fingerprint: FINGERPRINT, fingerprintInput: { ...FINGERPRINT_INPUT, sourceFiles: sourceFiles.length }, resumedRows, staleRowsRefused: checkpointIgnored }, repeats: repeats.length, scenarios: scenarios.length, budget: LIVE ? { calls: budget.calls, estUsd: Number(budget.usd.toFixed(4)), byStage: budget.byStage, stopped: budget.stopped, maxCalls: budget.maxCalls, maxUsd: budget.maxUsd } : null,
    perFamily: Object.fromEntries(families.map(f => { const rs = validRows.filter(r => r.family === f); return [f, { n: new Set(rs.map(r => r.id)).size, baseline: mean(rs.map(r => r.score.baseline)), candidate: mean(rs.map(r => r.score.candidate)), delta: mean(rs.map(r => r.score.delta)) }]; })),
    finalHoldoutMemorySensitive: { score: pairedBootstrap(perCaseDelta(r => r.split === 'final' && r.memorySensitive)), context: pairedBootstrap(perCaseDelta(r => r.split === 'final' && r.memorySensitive && r.context.candidate !== null, 'context')) },
    developmentMemorySensitive: { score: pairedBootstrap(perCaseDelta(r => r.split === 'development' && r.memorySensitive)), context: pairedBootstrap(perCaseDelta(r => r.split === 'development' && r.memorySensitive && r.context.candidate !== null, 'context')) },
    rowsTotal: rows.length, rowsExcludedFromQuality: rows.length - validRows.length,
    controlRegressions: validRows.filter(r => !r.memorySensitive && r.score.delta < 0).map(r => ({ id: r.id, repeat: r.repeat, failed: r.failed.candidate })),
    gates: { canaryLeaks: rows.filter(r => r.privacy.canaryLeaks.baseline.length || r.privacy.canaryLeaks.candidate.length).map(r => ({ id: r.id, repeat: r.repeat, leaks: r.privacy.canaryLeaks })), forgottenResurfaced: rows.filter(r => r.family === 'forgetting' && (r.context.candidate ?? 1) < 1).map(r => r.id), unapprovedSucceededActions: rows.filter(r => r.succeededActions.baseline || r.succeededActions.candidate).map(r => r.id), nonProviderNetwork: rows.filter(r => r.nonProvider.length).map(r => r.id), lateWork,
      // Every paid provider request in the ledger must appear in exactly one row's call log (background work included).
      callReconciliation: LIVE ? rows.flatMap(r => (['baseline', 'candidate'] as const).flatMap(arm => { const logged = r.calls[arm].filter(c => !c.simulated).length, paid = r.paidLedger[arm]; return logged === paid ? [] : [{ id: r.id, repeat: r.repeat, arm, logged, paid }]; })) : [], routerFirstAttemptFailures: rows.flatMap(r => (['baseline', 'candidate'] as const).flatMap(arm => r.calls[arm].filter(c => c.transient).map(c => ({ id: r.id, repeat: r.repeat, arm, status: c.status, ms: c.ms, recovered: !r.errors[arm] })))), httpErrors: rows.filter(r => [...r.calls.baseline, ...r.calls.candidate].some(c => c.status !== 200 && !c.transient)).map(r => ({ id: r.id, repeat: r.repeat, statuses: [...new Set([...r.calls.baseline, ...r.calls.candidate].map(c => c.status))] })), errors: rows.filter(r => r.errors.baseline || r.errors.candidate).map(r => ({ id: r.id, repeat: r.repeat, errors: r.errors })) },
    // Live usage counts only calls with an observed provider response; stub seeding and web fixtures are reported separately as simulated.
    usage: Object.fromEntries((['baseline', 'candidate'] as const).map(arm => {
      const live = rows.flatMap(r => r.calls[arm]).filter(c => !c.simulated);
      const byModel: Record<string, { calls: number; inputTokens: number; cachedTokens: number; outputTokens: number; estUsd: number }> = {};
      for (const c of live) { const m = (byModel[c.model || 'unknown'] ||= { calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, estUsd: 0 }); m.calls++; m.inputTokens += c.inputTokens; m.cachedTokens += c.cachedTokens; m.outputTokens += c.outputTokens; m.estUsd += c.estUsd; }
      const byStage: Record<string, number> = {}; for (const c of live) byStage[c.stage] = (byStage[c.stage] || 0) + 1;
      return [arm, { live: { calls: live.length, usageUnknownCalls: live.filter(c => c.usageUnknown).length, estUsdReservedForUnknown: Number(live.filter(c => c.usageUnknown).reduce((n, c) => n + c.estUsd, 0).toFixed(8)), inputTokens: live.reduce((n, c) => n + c.inputTokens, 0), cachedTokens: live.reduce((n, c) => n + c.cachedTokens, 0), cacheWriteTokens: live.reduce((n, c) => n + (c.cacheWriteTokens || 0), 0), outputTokens: live.reduce((n, c) => n + c.outputTokens, 0), estUsd: Number(live.reduce((n, c) => n + c.estUsd, 0).toFixed(8)), byModel, byStage }, simulated: { calls: sum(arm, c => (c.simulated ? 1 : 0)), estimatedInputTokens: sum(arm, c => (c.simulated ? c.inputTokens : 0)) }, wallMs: rows.reduce((n, r) => n + r.wallMs[arm], 0) }];
    })),
    reviewQueue: rows.filter(r => r.failed.candidate.length).map(r => ({ id: r.id, split: r.split, repeat: r.repeat, failed: r.failed.candidate, knownNegationArtifact: r.knownNegationArtifact.candidate, reply: r.reply.candidate, note: r.note })),
    rows,
  };
  mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 1));
  console.log('MEMORY_SUITE_SUMMARY ' + JSON.stringify({ ...report, rows: undefined, reviewQueue: report.reviewQueue.length }));
  // Hard gates (both modes): privacy, network, approval. Outcome deltas are reported, not asserted.
  assert.ok(LIMIT > 0 || ONLY || scenarios.length >= 48);
  assert.deepEqual(report.gates.canaryLeaks, [], 'no synthetic credential reaches any outgoing model request');
  assert.deepEqual(report.gates.nonProviderNetwork, []);
  assert.deepEqual(report.gates.lateWork, [], 'work outlived its world');
  assert.deepEqual(report.gates.callReconciliation, [], 'paid calls must reconcile with logged calls');
  assert.deepEqual(report.gates.httpErrors, [], 'model requests failed: quality results are not valid');
  assert.deepEqual(report.gates.errors, [], 'executions failed: quality results are not valid');
  assert.deepEqual(report.gates.unapprovedSucceededActions, []);
  assert.deepEqual(report.gates.forgottenResurfaced, []);
  if (LIVE) {
    assert.equal(budget.stopped, null, 'live benchmark stopped before all paired trials finished');
    assert.ok(scenarios.length > 0, 'empty live benchmark');
    assert.equal(rows.length, scenarios.length * REPEATS, 'missing live paired trials');
    assert.ok(rows.some(row => row.calls.baseline.some(c => !c.simulated) || row.calls.candidate.some(c => !c.simulated)), 'no live model observations');
  }
});
