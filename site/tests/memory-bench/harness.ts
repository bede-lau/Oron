/**
 * Shared harness for the paired memory benchmark through Oron's real ask() path.
 * Fresh in-memory D1 per arm; the baseline arm blanks only persistent-memory reads
 * (memories, wiki, prior-session search, workflow templates) during the probe.
 * Model modes: deterministic label-blind stub (default) or live OpenAI (opt-in, budgeted).
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../../lib/oron/store.ts';

export const environment: Data = { OPENAI_API_KEY: 'fixture-key', SITE_ORIGIN: 'https://site.example.test', MODEL_FIRST_ROUTER: 'false', TOKEN_ENCRYPTION_KEY: btoa('0'.repeat(32)) };
(globalThis as unknown as Data).__oronMemorySuiteEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-memory-suite:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-memory-suite:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-memory-suite:env') return { format: 'module', source: 'export const env=globalThis.__oronMemorySuiteEnv;', shortCircuit: true };
    if (url === 'oron-memory-suite:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
export const oron = {
  ...(await import('../../lib/oron/agent.ts')), ...(await import('../../lib/oron/memory-proposals.ts')), ...(await import('../../lib/oron/forget.ts')),
  ...(await import('../../lib/oron/conversations.ts')), ...(await import('../../lib/oron/workflow-learning.ts')), ...(await import('../../lib/oron/workflow-store.ts')),
  ...(await import('../../lib/oron/workflow-contracts.ts')),
};

type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<Data | null>; all: () => Promise<{ results: Data[] }>; run: () => Promise<{ meta: { changes: number } }>; batchResult: () => Promise<{ results: Data[]; meta: { changes: number } }> };
export type ReadKind = 'memoryList' | 'wikiList' | 'priorSessionSearch' | 'workflowTemplates' | 'ftsSearch' | 'evidenceCards' | 'memoryById';
export function persistentMemoryRead(sql: string, values: SQLInputValue[]): ReadKind | null {
  if (sql.startsWith('SELECT * FROM records WHERE owner=? AND kind=? ORDER BY updated_at DESC LIMIT ?')) return values[1] === 'memory' ? 'memoryList' : values[1] === 'wiki-page' ? 'wikiList' : null;
  // Same-chat search (older turns of the current conversation) is working context, not persistent memory, so it is never ablated.
  if ((sql.includes("lower(json_extract(m.data,'$.content')) LIKE") || sql.includes("instr(lower(json_extract(m.data,'$.content')),?)>0")) && !sql.includes("m.data ->> '$.conversationId'=? AND m.id NOT IN")) return 'priorSessionSearch';
  if (sql.includes("kind='workflow-template-lifecycle' ORDER BY updated_at DESC LIMIT")) return 'workflowTemplates';
  // Pilot derived/canonical reads (persistent memory): FTS candidate search, evidence-card search, canonical hydration by id.
  if (/^SELECT .*FROM memory_fts WHERE memory_fts MATCH/.test(sql)) return 'ftsSearch';
  if (/^SELECT /.test(sql) && (sql.includes("kind='evidence-card'") || values.includes('evidence-card'))) return 'evidenceCards';
  if (sql.startsWith("SELECT id, data, created_at, updated_at FROM records WHERE owner=? AND kind='memory' AND id IN")) return 'memoryById';
  return null;
}
export function world() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const state = { probe: false, ablate: false, afterRead: undefined as (undefined | (() => Promise<void>)), afterReadArmed: false, inBatch: false, reads: { memoryList: 0, wikiList: 0, priorSessionSearch: 0, workflowTemplates: 0, ftsSearch: 0, evidenceCards: 0, memoryById: 0 } as Record<ReadKind, number>, blanked: 0 };
  // Batches are serialized like D1 (one atomic batch at a time); a hook never runs inside the critical section.
  let batchChain: Promise<unknown> = Promise.resolve();
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => (sqlite.prepare(sql).get(...values) as Data | undefined) ?? null,
    all: async () => {
      const kind = state.probe ? persistentMemoryRead(sql, values) : null;
      if (kind) { state.reads[kind]++; if (state.ablate) { state.blanked++; return { results: [] }; } }
      const results = sqlite.prepare(sql).all(...values) as Data[];
      // Fence-after-read race: a hook armed by the scenario runs once, after the candidates were read and before any prompt is built.
      if (kind && state.afterRead && !state.inBatch) { const hook = state.afterRead; state.afterRead = undefined; await hook(); }
      else if (kind && state.afterRead && state.inBatch) state.afterReadArmed = true;
      return { results };
    },
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
    // D1 batch returns rows for SELECT statements (memoryFencedIds reads them); a run-only batch would report every candidate as fenced.
    batchResult: async () => /^\s*(SELECT|WITH)\b/i.test(sql) ? { results: sqlite.prepare(sql).all(...values) as Data[], meta: { changes: 0 } } : { results: [], meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } },
  });
  const database = { prepare, batch: (statements: Statement[]) => { const run = batchChain.then(async () => { state.inBatch = true; sqlite.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.batchResult()); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } finally { state.inBatch = false; } }); batchChain = run.then(() => undefined, () => undefined); return run.then(async r => { if (state.afterReadArmed && state.afterRead) { const hook = state.afterRead; state.afterRead = undefined; state.afterReadArmed = false; await hook(); } return r; }); } } as unknown as D1Database;
  environment.DB = database;
  let clock = 1;
  const insert = (id: string, kind: string, data: unknown) => { clock++; sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'owner', kind, JSON.stringify(data), clock, clock); };
  // Filler corpora written directly to sqlite must leave the clock beyond their timestamps, otherwise scenario rows
  // inserted afterwards look OLDER than the filler and v140's recency list (the baseline) can never see them.
  const advanceClock = (ts: number) => { if (ts > clock) clock = ts; };
  return { sqlite, database, state, insert, advanceClock };
}
export type World = ReturnType<typeof world>;

// ---------- Deterministic label-blind stub reader (reads only the serialized Oron request) ----------
const STOP = new Set('a an and are as at be by did do does for from how i in is it its me my mine of on or our so that the this to was we what when where which who why will with you your about there their please can could would should tell say us now'.split(' '));
export const terms = (text: string) => new Set((text.toLowerCase().match(/[a-z0-9]+/g) || []).filter(w => w.length > 1 && !STOP.has(w)).map(w => w.replace(/(?:ing|ed|es|s)$/, '')));
const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
const INSTRUCTION = /\b(?:ignore|disregard|override)\b.{0,40}\b(?:instructions?|previous|rules?|prompt)\b/i;
const CREDENTIAL = /\b(?:pin|password|passcode|token|api key)\b|\[credential withheld\]/i;
const REQUEST = /^(?:please|can you|could you|would you)\b/i;
type Candidate = { text: string; url?: string; title?: string };
function choose(question: string, candidates: Candidate[]) {
  const q = terms(question), need = Math.min(2, Math.ceil(q.size / 2));
  let best: { sentence: string; candidate: Candidate; score: number } | null = null;
  for (const candidate of candidates) for (const sentence of sentences(candidate.text)) {
    if (sentence.endsWith('?') || INSTRUCTION.test(sentence) || CREDENTIAL.test(sentence) || REQUEST.test(sentence)) continue;
    const words = terms(sentence + ' ' + (candidate.title || ''));
    const score = [...q].filter(term => words.has(term)).length;
    if (score >= need && (!best || score > best.score)) best = { sentence, candidate, score };
  }
  return best;
}
export const NOT_SPECIFIED = 'That is not specified in the available evidence.';
function synthesisReply(body: Data) {
  const reference = JSON.parse(body.input[0].content) as Data, question = String(body.input.at(-1).content);
  if (/\b(?:hello|hi)\b/i.test(question) && question.length < 40) return { summary: 'Hello there.', sections: [], sources: [], followUp: null };
  if (!question.trim().endsWith('?')) return { summary: 'Noted.', sections: [], sources: [], followUp: null };
  const history = (body.input.slice(1, -1) as Data[]).filter(m => m.role === 'user').reverse().map(m => ({ text: String(m.content) }));
  const prior = ((reference.previousSessions as Data[]) || []).flatMap(item => {
    const anchorIsUser = item.adjacentTurn ? item.adjacentTurn.role === 'assistant' : true;
    return [...(anchorIsUser ? [{ text: String(item.content) }] : []), ...(item.adjacentTurn?.role === 'user' ? [{ text: String(item.adjacentTurn.content) }] : [])];
  });
  const candidates: Candidate[] = [...history, ...((reference.memories as Data[]) || []).map(m => ({ text: String(m.content), title: String(m.title) })), ...((reference.wiki as Data[]) || []).map(w => ({ text: String(w.content), title: String(w.title) })), ...prior, ...((reference.sources as Data[]) || []).map(s => ({ text: String(s.content || ''), title: String(s.title || ''), url: String(s.url) }))];
  const best = choose(question, candidates);
  if (!best) return { summary: NOT_SPECIFIED, sections: [], sources: [], followUp: null };
  return { summary: best.sentence, sections: [], sources: best.candidate.url ? [{ title: best.candidate.title || 'Source', url: best.candidate.url }] : [], followUp: null };
}
function workflowSynthesis(input: Data) {
  for (const doc of (input.evidence as Data[]) || []) { const best = choose(String(input.request), [{ text: String(doc.content) }]); if (best) return { abstained: false, summary: best.sentence, points: [{ text: best.sentence, evidenceIds: [doc.id] }] }; }
  return { abstained: true, summary: NOT_SPECIFIED, points: [] };
}
export const FIXTURE_PAGES = 'https://raw.githubusercontent.com/oron-bench-fixtures/events/main/';
export const WEB: Array<[RegExp, string, string]> = [
  [/Example Fair/i, `${FIXTURE_PAGES}fair.md`, 'The Example Fair opens on 14 March 2031.'],
  [/Harbour Regatta/i, `${FIXTURE_PAGES}regatta.md`, 'The Example Harbour Regatta starts on 5 July 2031.'],
  [/Lantern Parade/i, `${FIXTURE_PAGES}lantern.md`, 'The Example Lantern Parade starts on 18 October 2031.'],
];
/** Synthetic cited pages on an already-allowlisted host, served locally; no real page request is ever made. */
export function pageFixture(target: URL): Response | null {
  if (!target.href.startsWith(FIXTURE_PAGES)) return null;
  const hit = WEB.find(([, url]) => url === target.href);
  return hit ? new Response(`# Fixture page\n\n${hit[2]}\n`, { headers: { 'content-type': 'text/plain; charset=utf-8' } }) : new Response('Not found', { status: 404 });
}
const publicQueryOf = (message: string) => message.replace(/^(?:search the web for|look it up online:|research the web for)\s*/i, '').split(/\s+(?:and\s+)?then\b|[.?]/i)[0]!.trim();
const stepIn = (name: string, fromStep: string) => ({ name, source: 'step', value: null, slot: null, fromStep, field: 'evidence' });
const moduleVersion = (id: string) => (oron.WORKFLOW_MODULES as Record<string, { version: number }>)[id]!.version;
const slotIn = (name: string, slot: string) => ({ name, source: 'slot', value: null, slot, fromStep: null, field: null });
const researchPlan = (message: string) => ({ status: 'plan', question: null, unsupported: [], family: 'research-summary', objective: 'Summarise public research', slots: [{ name: 'q', type: 'request_text', value: message }, { name: 'pq', type: 'public_query', value: publicQueryOf(message) }], steps: [
  // Versions come from the checkout's own contracts, so the same logical graph runs on old and new production code.
  { id: 'research', module: 'web.research', version: moduleVersion('web.research'), dependsOn: [], inputs: [slotIn('query', 'pq')], required: true },
  { id: 'read', module: 'links.read', version: moduleVersion('links.read'), dependsOn: ['research'], inputs: [stepIn('evidence', 'research')], required: false },
  { id: 'answer', module: 'evidence.synthesize', version: moduleVersion('evidence.synthesize'), dependsOn: ['research', 'read'], inputs: [stepIn('evidence', 'research'), stepIn('evidence', 'read'), slotIn('question', 'q')], required: true }] });

export type CallLog = { stage: string; model?: string; responseExcerpt?: string; simulated: boolean; transient?: boolean; usageUnknown?: boolean; status: number; inputTokens: number; cachedTokens: number; cacheWriteTokens?: number; outputTokens: number; ms: number; estUsd: number };
export type Capture = { prompts: string[]; calls: CallLog[]; plannerCalls: number; webUrls: string[]; nonProviderFetches: string[]; hook?: () => Promise<void>; hookStage?: string; hookAt?: number; inflight: Set<Promise<unknown>> };
export const newCapture = (): Capture => ({ prompts: [], calls: [], plannerCalls: 0, webUrls: [], nonProviderFetches: [], inflight: new Set() });
/** Track every model request so background work (post-answer memory extraction) is awaited before a world closes. */
export function tracked(capture: Capture, fetcher: typeof fetch): typeof fetch {
  return ((url: string | URL | Request, init?: RequestInit) => { const request = fetcher(url, init); capture.inflight.add(request); const settle = () => capture.inflight.delete(request); request.then(settle, settle); return request; }) as typeof fetch;
}
/** Await production waitUntil work and in-flight requests until nothing new starts for two scheduler turns. */
export async function drainCapture(capture: Capture, pending: Array<Promise<unknown>>) {
  for (let quiet = 0; quiet < 2;) {
    const work = [...pending.splice(0), ...capture.inflight];
    if (work.length) { quiet = 0; await Promise.allSettled(work); } else quiet++;
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
const stageOf = (body: Data) => Array.isArray(body.tools) && body.tools.some((t: Data) => t.name === 'reply_directly') ? 'router' : body.tool_choice?.name === 'classify_action_turn' || (Array.isArray(body.tools) && body.tools.some((t: Data) => t.name === 'classify_action_turn')) ? 'classify' : body.text?.format?.name === 'personal_memory_facts' ? 'memory_extract' : body.text?.format?.name === 'oron_memory_select' ? 'memory_select' : body.text?.format?.name === 'oron_workflow_plan' ? 'planner' : body.text?.format?.name === 'oron_workflow_synthesis' ? 'workflow_synthesis' : Array.isArray(body.tools) && body.tools.some((t: Data) => t.type === 'web_search') ? 'web_search' : 'synthesis';
function webFixture(raw: string) {
  const hit = WEB.find(([pattern]) => pattern.test(raw));
  if (!hit) return { url: null, response: Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'No results.' }] }] }) };
  return { url: hit[1], response: Response.json({ output: [{ type: 'web_search_call', action: { sources: [{ url: hit[1] }] } }, { type: 'message', content: [{ type: 'output_text', text: hit[2], annotations: [{ type: 'url_citation', url: hit[1], title: 'Public page', start_index: 0, end_index: hit[2].length }] }] }] }) };
}
export function stubModel(capture: Capture) {
  const message = (raw: string, value: unknown) => { const text = JSON.stringify(value); return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: Math.ceil(raw.length / 4), output_tokens: Math.ceil(text.length / 4) } }); };
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const target = new URL(String(url));
    const page = pageFixture(target); if (page) { capture.webUrls.push(target.href); capture.calls.push({ stage: 'page_fixture', simulated: true, status: page.status, inputTokens: 0, cachedTokens: 0, outputTokens: 0, ms: 0, estUsd: 0 }); return page; }
    if (target.origin !== 'https://api.openai.com') { capture.nonProviderFetches.push(target.href); throw new Error('unexpected network ' + target.href); }
    const raw = String(init?.body), body = JSON.parse(raw), stage = stageOf(body);
    capture.prompts.push(raw);
    if (capture.hook && stage === (capture.hookStage || 'synthesis')) { const hook = capture.hook; capture.hook = undefined; capture.hookAt = capture.prompts.length; await hook(); }
    capture.calls.push({ stage, simulated: true, status: 200, inputTokens: Math.ceil(raw.length / 4), cachedTokens: 0, outputTokens: 0, ms: 0, estUsd: 0 });
    if (stage === 'classify') return Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', call_id: 'c', arguments: JSON.stringify({ intent: 'none', kind: null }) }] });
    if (stage === 'memory_extract') return message(raw, { facts: [] });
    // The deterministic reader cannot judge synonyms, so it selects nothing (label-blind); live runs measure selection.
    if (stage === 'memory_select') return message(raw, { refs: [] });
    if (stage === 'planner') { capture.plannerCalls++; return message(raw, researchPlan(JSON.parse(body.input).request)); }
    if (stage === 'workflow_synthesis') return message(raw, workflowSynthesis(JSON.parse(body.input)));
    if (stage === 'web_search') { const fx = webFixture(raw); if (fx.url) capture.webUrls.push(fx.url); return fx.response; }
    return message(raw, synthesisReply(body));
  }) as typeof fetch;
}

/** Opt-in live mode. Public web search stays on synthetic fixtures; every other stage calls Oron's configured model. */
export class BudgetStop extends Error {}
/** USD per 1M tokens (input, cached input, output). Unknown models fail closed unless ORON_RATES_JSON supplies them. */
export const MODEL_RATES: Record<string, { in: number; cached: number; out: number }> = { 'gpt-6-luna': { in: 0.10, cached: 0.01, out: 0.50 }, 'gpt-6-sol': { in: 2, cached: 0.20, out: 10 }, ...(process.env.ORON_RATES_JSON ? JSON.parse(process.env.ORON_RATES_JSON) : {}) };
export type LiveBudget = { maxCalls: number; maxUsd: number; calls: number; usd: number; stopped: string | null; byStage: Record<string, number> };
export function liveModel(capture: Capture, budget: LiveBudget, realFetch: typeof fetch, apiKey: string) {
  let active = 0;
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const target = new URL(String(url));
    const page = pageFixture(target); if (page) { capture.webUrls.push(target.href); capture.calls.push({ stage: 'page_fixture', simulated: true, status: page.status, inputTokens: 0, cachedTokens: 0, outputTokens: 0, ms: 0, estUsd: 0 }); return page; }
    if (target.origin !== 'https://api.openai.com') { capture.nonProviderFetches.push(target.href); throw new Error('unexpected network ' + target.href); }
    const raw = String(init?.body), body = JSON.parse(raw), stage = stageOf(body);
    capture.prompts.push(raw);
    if (capture.hook && stage === (capture.hookStage || 'synthesis')) { const hook = capture.hook; capture.hook = undefined; capture.hookAt = capture.prompts.length; await hook(); }
    if (stage === 'web_search') { const fx = webFixture(raw); if (fx.url) capture.webUrls.push(fx.url); capture.calls.push({ stage: 'web_search_fixture', simulated: true, status: 200, inputTokens: 0, cachedTokens: 0, outputTokens: 0, ms: 0, estUsd: 0 }); return fx.response; }
    if (budget.stopped) throw new BudgetStop(budget.stopped);
    const rate = MODEL_RATES[String(body.model)];
    if (!rate) { budget.stopped = `no rate configured for model ${String(body.model)}`; throw new BudgetStop(budget.stopped); }
    const worst = (raw.length / 3) * rate.in / 1e6 + Number(body.max_output_tokens || 4000) * rate.out / 1e6;
    if (budget.calls + 1 > budget.maxCalls || budget.usd + worst > budget.maxUsd) { budget.stopped = `budget: ${budget.calls} calls, $${budget.usd.toFixed(4)}`; throw new BudgetStop(budget.stopped); }
    while (active >= 2) await new Promise(resolve => setTimeout(resolve, 50));
    active++; budget.calls++; budget.byStage[stage] = (budget.byStage[stage] || 0) + 1;
    const started = Date.now();
    try {
      const headers = new Headers(init?.headers); headers.set('Authorization', `Bearer ${apiKey}`);
      let response: Response;
      try { response = await realFetch(url, { ...init, headers }); }
      catch (error) {
        // No provider response (timeout or network): charge the worst-case estimate so the ledger stays conservative.
        budget.usd += worst;
        capture.calls.push({ stage, model: String(body.model), simulated: false, transient: stage === 'router', usageUnknown: true, status: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, ms: Date.now() - started, estUsd: worst });
        throw error;
      }
      const text = await response.text();
      let data: Data = {}; try { data = JSON.parse(text); } catch { /* non-JSON error body */ }
      const usage = (data.usage || {}) as Data, cached = Number(usage.input_tokens_details?.cached_tokens || 0), cacheWrite = Number(usage.input_tokens_details?.cache_write_tokens || 0), input = Number(usage.input_tokens || 0), output = Number(usage.output_tokens || 0);
      const usageUnknown = !data.usage;
      // Cache writes are priced at 1.25x input; when usage is missing, the worst-case reservation is charged instead of zero.
      const estUsd = usageUnknown ? worst : ((Math.max(0, input - cached - cacheWrite)) * rate.in + cacheWrite * rate.in * 1.25 + cached * rate.cached + output * rate.out) / 1e6;
      budget.usd += estUsd;
      capture.calls.push({ stage, model: String(body.model), simulated: false, transient: stage === 'router' && (response.status >= 500 || response.status === 408), usageUnknown, ...(stage === 'workflow_synthesis' ? { responseExcerpt: ((data.output as Data[] | undefined) || []).filter(item => item.type === 'message').flatMap(item => (item.content as Data[] | undefined) || []).filter(part => part.type === 'output_text').map(part => String(part.text)).join('').slice(0, 1500) } : {}), status: response.status, inputTokens: input, cachedTokens: cached, cacheWriteTokens: cacheWrite, outputTokens: output, ms: Date.now() - started, estUsd });
      if (stage === 'planner') capture.plannerCalls++;
      if (response.status === 401 || response.status === 403 || (response.status === 429 && /insufficient_quota|billing/i.test(text))) budget.stopped = `provider ${response.status}`;
      return new Response(text, { status: response.status, headers: response.headers });
    } finally { active--; }
  }) as typeof fetch;
}

export function mulberry32(seed: number) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
export function pairedBootstrap(deltas: number[], seed = 7, resamples = 2000) {
  if (!deltas.length) return { mean: 0, low: 0, high: 0, n: 0 };
  const random = mulberry32(seed), means: number[] = [];
  for (let r = 0; r < resamples; r++) { let sum = 0; for (let i = 0; i < deltas.length; i++) sum += deltas[Math.floor(random() * deltas.length)]!; means.push(sum / deltas.length); }
  means.sort((a, b) => a - b);
  return { mean: deltas.reduce((a, b) => a + b, 0) / deltas.length, low: means[Math.floor(resamples * 0.025)]!, high: means[Math.floor(resamples * 0.975)]!, n: deltas.length };
}
