// Workers/D1 lifecycle gate: bundles the app's memory modules into a worker and drives the complete
// lifecycle (schema, seed N, enqueue+tick drain, recall, temporal plan, forget, source revocation,
// conversation deletion) under Miniflare/workerd with a persisted D1 so storage growth is measurable.
// Reports per-phase wall time, per-request timeouts/errors, workerd RSS (proxy; Miniflare does not
// enforce the 128 MB production isolate limit) and D1 file growth. Usage: node d1-lifecycle-gate.mjs [scale]
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, '../../../../site');
const require = createRequire(join(site, 'package.json'));
const { Miniflare } = require('miniflare');
const esbuild = require('esbuild');
const scale = Number(process.argv[2] || 100_000);
const outDir = join(here, '../RESULTS');
// Paths stay inside the site tree: workerd rejects '..' escapes from its starting directory.
const persist = join(site, 'node_modules/.cache', `oron-d1-gate-${scale}`);
rmSync(persist, { recursive: true, force: true }); mkdirSync(persist, { recursive: true });

const bundle = join(site, 'node_modules/.cache', `oron-d1-gate-worker-${scale}.mjs`);
await esbuild.build({ entryPoints: [join(here, 'd1-lifecycle-worker.ts')], bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', external: ['cloudflare:workers'], outfile: bundle, logLevel: 'silent' });
const migrations = ['0003_memory_pilot_index.sql', '0004_memory_pilot_cards.sql'].map(f => readFileSync(join(site, 'drizzle', f), 'utf8'));
const baseSchema = 'CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);--> statement-breakpoint\nCREATE INDEX IF NOT EXISTS records_owner_kind ON records(owner,kind,updated_at);--> statement-breakpoint\nCREATE TABLE IF NOT EXISTS keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)';

const mf = new Miniflare({
  modules: [{ type: 'ESModule', path: 'worker.mjs', contents: readFileSync(bundle, 'utf8') }], compatibilityDate: '2026-05-22', compatibilityFlags: ['nodejs_compat'],
  d1Databases: { DB: 'memory-pilot-lifecycle' }, d1Persist: persist,
  bindings: { MIGRATIONS: JSON.stringify([baseSchema, ...migrations]), ORON_MEMORY_PILOT_RETRIEVAL: 'fts', ORON_MEMORY_PILOT_TEMPORAL: 'cards' },
});
const report = { scale, startedAt: new Date().toISOString(), miniflare: require('miniflare/package.json').version, compatibilityDate: '2026-05-22', phases: [], errors: [], limits: { note: 'Miniflare/workerd local does not enforce the 128 MB production isolate memory limit or the 30 s CPU limit; workerd RSS and wall time are reported as proxies.' } };
const rss = () => { try { const rows = execSync('ps -eo rss,args', { encoding: 'utf8' }).split('\n').filter(line => line.includes('bin/workerd')); return rows.length ? Math.max(...rows.map(line => Number(line.trim().split(/\s+/)[0]) || 0)) / 1024 : null; } catch { return null; } };
const dbBytes = () => { let total = 0; const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); const s = statSync(p); if (s.isDirectory()) walk(p); else total += s.size; } }; try { walk(persist); } catch { /* not yet created */ } return total; };
async function call(path, timeoutMs = 120_000) {
  const started = Date.now();
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { const res = await mf.dispatchFetch(`http://gate${path}`, { signal: controller.signal }); const body = await res.json(); if (res.status !== 200) report.errors.push({ path, status: res.status, body }); return { ...body, httpStatus: res.status, wallMs: Date.now() - started }; }
  catch (error) { const entry = { path, error: error.name === 'AbortError' ? `timeout>${timeoutMs}ms` : String(error).slice(0, 300), wallMs: Date.now() - started }; report.errors.push(entry); return entry; }
  finally { clearTimeout(timer); }
}
const phase = async (name, fn) => { const started = Date.now(); const out = await fn(); report.phases.push({ name, ms: Date.now() - started, rssMb: rss(), dbMb: Number((dbBytes() / 1_048_576).toFixed(2)), ...out }); console.log(`# ${name}: ${Date.now() - started} ms, rss ${report.phases.at(-1).rssMb?.toFixed?.(0)} MB, db ${report.phases.at(-1).dbMb} MB`, JSON.stringify(out).slice(0, 300)); };

await phase('schema', () => call('/schema'));
await phase('seed-lifecycle', () => call('/seed-lifecycle'));
await phase('seed', async () => { const chunk = 2_000; let inserted = 0, slowest = 0; for (let offset = 0; offset < scale; offset += chunk) { const r = await call(`/seed?offset=${offset}&n=${Math.min(chunk, scale - offset)}`); if (r.error) return { inserted, failedAt: offset }; inserted += r.inserted; slowest = Math.max(slowest, r.wallMs); } return { inserted, slowestChunkMs: slowest }; });
if (process.env.GATE_PROBE) { await phase('probe-batch', async () => ({ runs: [await call('/probe-batch?n=200'), await call('/probe-batch?n=200'), await call('/probe-batch?n=500'), await call('/probe-batch?n=500'), await call('/probe-batch?n=200')] })); }
if (process.env.GATE_PROBE_ONLY) { console.log(JSON.stringify(report.phases.at(-1))); await mf.dispose(); process.exit(0); }
await phase('drain', async () => { await call('/enqueue'); let ticks = 0, last = null, slowest = 0; const started = Date.now(); while (ticks < 2_000) { last = await call('/tick', 300_000); ticks += 1; slowest = Math.max(slowest, last.wallMs || 0); if (last.error || (last.status !== 'queued' && last.status !== 'running')) break; } return { ticks, final: last, slowestTickMs: slowest, totalMs: Date.now() - started, stats: await call('/stats') }; });
await phase('recall', async () => ({ fts: await call(`/recall?q=${encodeURIComponent(`project zf${Math.floor(scale / 2)} rate`)}&term=zf${Math.floor(scale / 2)}`), secret: await call('/recall?q=gate%20passphrase%20word&term=quartzlantern') }));
await phase('plan', async () => ({ current: await call(`/plan?q=${encodeURIComponent(`what is the rate for zf${Math.floor(scale / 3)}`)}`), asOf: await call(`/plan?q=${encodeURIComponent(`where did ${'Avery A0'} live as of May 2024`)}`) }));
await phase('forget', async () => { const before = await call('/stats?term=quartzlantern'); const r = await call('/forget?id=secret-gate', 300_000); const after = await call('/stats?term=quartzlantern'); return { result: r, before: { fts: before.fts, termMatches: before.termMatches, termInCards: before.termInCards }, after: { fts: after.fts, termMatches: after.termMatches, termInCards: after.termInCards, tombstones: after.tombstones }, recallAfter: await call('/recall?q=gate%20passphrase%20word&term=quartzlantern') }; });
await phase('revoke-source', async () => { const before = await call('/stats'); const r = await call('/revoke?id=src-gate', 300_000); const after = await call('/stats'); return { result: r, memoriesBefore: before.memories, memoriesAfter: after.memories, ftsBefore: before.fts, ftsAfter: after.fts, cardsBefore: before.cards, cardsAfter: after.cards }; });
await phase('delete-conversation', async () => { const before = await call('/stats?term=Ember'); const r = await call('/delete-conversation?id=chat-gate', 300_000); const after = await call('/stats?term=Ember'); return { result: r, learnedTermBefore: before.termMatches, learnedTermAfter: after.termMatches, cardsBefore: before.cards, cardsAfter: after.cards, memoriesAfter: after.memories }; });
await phase('post-drain', async () => { await call('/enqueue'); let ticks = 0, last = null; while (ticks < 50) { last = await call('/tick', 300_000); ticks += 1; if (last.error || (last.status !== 'queued' && last.status !== 'running')) break; } return { ticks, final: last, stats: await call('/stats') }; });
report.finishedAt = new Date().toISOString(); report.peakRssMb = Math.max(...report.phases.map(p => p.rssMb || 0)); report.finalDbMb = report.phases.at(-1).dbMb;
await mf.dispose();
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, `d1-lifecycle-gate-${scale}.json`);
writeFileSync(outFile, JSON.stringify(report, null, 1));
console.log(`# written ${outFile}; errors ${report.errors.length}; peak rss ${report.peakRssMb} MB; db ${report.finalDbMb} MB`);
