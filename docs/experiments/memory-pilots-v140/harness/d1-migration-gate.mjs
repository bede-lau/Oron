// Pre-release gate (i)/(ii): apply migrations 0003/0004 inside workerd's real D1 (Miniflare), then probe FTS5 MATCH,
// secure-delete acceptance, triggers and a fenced-row placeholder; report pass/fail per statement. No app code needed.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const siteRequire = createRequire(new URL('../../../../site/package.json', import.meta.url));
const { Miniflare } = await import(pathToFileURL(siteRequire.resolve('miniflare')).href);
const statements = (file) => readFileSync(new URL(`../../../../site/drizzle/${file}`, import.meta.url), 'utf8').split('--> statement-breakpoint').map(s => s.trim().replace(/;\s*$/, '')).filter(Boolean);
const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok"); } }', d1Databases: { DB: 'memory-pilot-gate' }, compatibilityDate: '2026-05-22' });
const db = await mf.getD1Database('DB');
const report = { sqliteVersion: null, migrations: [], probes: [] };
const run = async (label, sql, list) => { try { await db.prepare(sql).run(); list.push({ label, ok: true }); } catch (e) { list.push({ label, ok: false, error: String(e?.message || e).slice(0, 200) }); } };
try { report.sqliteVersion = (await db.prepare('SELECT sqlite_version() AS v').first())?.v ?? null; } catch (e) { report.sqliteVersion = 'error: ' + String(e?.message || e).slice(0, 120); }
await run('records table', 'CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER)', report.migrations);
await run('keys table', 'CREATE TABLE IF NOT EXISTS keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)', report.migrations);
for (const file of ['0003_memory_pilot_index.sql', '0004_memory_pilot_cards.sql']) for (const [i, sql] of statements(file).entries()) await run(`${file}#${i + 1}`, sql, report.migrations);
await run('secure-delete config', "INSERT INTO memory_fts(memory_fts, rank) VALUES('secure-delete', 1)", report.probes);
await run('insert memory row', `INSERT INTO records VALUES('m1','o','memory','{"title":"Office","content":"The office is in Reading"}',1,1)`, report.probes);
await run('fts insert', `INSERT INTO memory_fts(owner,record_id,kind,revision,title,body) VALUES('o','m1','memory',1,'Office','The office is in Reading')`, report.probes);
try { const hit = await db.prepare(`SELECT record_id FROM memory_fts WHERE memory_fts MATCH '"reading"'`).all(); report.probes.push({ label: 'fts MATCH', ok: hit.results.length === 1 }); } catch (e) { report.probes.push({ label: 'fts MATCH', ok: false, error: String(e?.message || e).slice(0, 200) }); }
try { const w = await db.prepare(`SELECT bm25(memory_fts,0,0,0,0,3.0,1.0) AS s FROM memory_fts WHERE memory_fts MATCH '"office"'`).all(); report.probes.push({ label: 'bm25 positional weights', ok: w.results.length === 1 }); } catch (e) { report.probes.push({ label: 'bm25 positional weights', ok: false, error: String(e?.message || e).slice(0, 200) }); }
await run('raw update fires trigger', `UPDATE records SET data='{"title":"Office","content":"The office is in Slough"}' WHERE id='m1'`, report.probes);
try { const left = await db.prepare(`SELECT count(*) AS c FROM memory_fts WHERE record_id='m1'`).first(); const dirty = await db.prepare(`SELECT value FROM keys WHERE key='pilot:memory-dirty:o'`).first(); report.probes.push({ label: 'trigger dropped fts row + set dirty flag', ok: Number(left?.c) === 0 && dirty?.value === '1' }); } catch (e) { report.probes.push({ label: 'trigger effects', ok: false, error: String(e?.message || e).slice(0, 200) }); }
try { const vocab = await db.prepare(`SELECT count(*) AS c FROM memory_fts WHERE memory_fts MATCH '"reading"'`).first(); report.probes.push({ label: 'old term no longer matches after trigger delete', ok: Number(vocab?.c) === 0 }); } catch (e) { report.probes.push({ label: 'old term', ok: false, error: String(e?.message || e).slice(0, 200) }); }
await run('card insert', `INSERT INTO records VALUES('card:m1:0','o','evidence-card','{"memoryId":"m1","relation":"located_at","revision":1}',1,1)`, report.probes);
await run('delete memory fires card trigger', `DELETE FROM records WHERE id='m1'`, report.probes);
try { const cards = await db.prepare(`SELECT count(*) AS c FROM records WHERE kind='evidence-card'`).first(); report.probes.push({ label: 'card trigger removed cards', ok: Number(cards?.c) === 0 }); } catch (e) { report.probes.push({ label: 'card trigger', ok: false, error: String(e?.message || e).slice(0, 200) }); }
await mf.dispose();
const failed = [...report.migrations, ...report.probes].filter(x => !x.ok);
console.log(JSON.stringify({ sqliteVersion: report.sqliteVersion, migrationsOk: report.migrations.every(x => x.ok), probesOk: report.probes.every(x => x.ok), failed }, null, 1));
