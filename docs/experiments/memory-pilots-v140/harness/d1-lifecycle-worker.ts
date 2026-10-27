/**
 * Lifecycle gate worker (bundled by d1-lifecycle-gate.mjs, run under Miniflare/workerd with a real D1 binding).
 * Exercises the app's own paths: enqueue/tick maintenance (FTS index + evidence cards), recall, temporal plan,
 * forgetPrivateRecord, invalidateSource and conversationStore.remove. No production code is modified.
 */
import { env } from 'cloudflare:workers';
import * as index from '../../../../site/lib/oron/memory-index.ts';
import * as cards from '../../../../site/lib/oron/evidence-cards.ts';
import * as maint from '../../../../site/lib/oron/memory-maintenance.ts';
import * as recall from '../../../../site/lib/oron/memory-recall.ts';
import * as planner from '../../../../site/lib/oron/temporal-planner.ts';
import { forgetPrivateRecord } from '../../../../site/lib/oron/forget.ts';
import { invalidateSource } from '../../../../site/lib/oron/sources.ts';
import { conversationStore } from '../../../../site/lib/oron/conversations.ts';

type Env = { DB: D1Database; MIGRATIONS: string };
const E = env as unknown as Env;
const OWNER = 'owner';
const NAMES = ['Avery', 'Blake', 'Casey', 'Devon', 'Emery', 'Finley', 'Harper', 'Jules', 'Kiran', 'Lennox'];
const PLACES = ['Oslo', 'Porto', 'Riga', 'Tallinn', 'Vaduz', 'Zadar', 'Bergen', 'Ghent', 'Leuven', 'Turku'];
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

async function count(sql: string, ...bind: unknown[]) { return Number((await E.DB.prepare(sql).bind(...bind).first<{ n: number }>())?.n ?? 0); }

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const t0 = Date.now();
    try {
      switch (url.pathname) {
        case '/schema': {
          const statements = (JSON.parse(E.MIGRATIONS) as string[]).flatMap(file => file.split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean));
          for (const sql of statements) await E.DB.prepare(sql).run();
          index.resetMemoryIndexReadiness(); cards.resetEvidenceCardReadiness();
          return json({ ok: true, statements: statements.length, indexReady: await index.memoryIndexReadiness(E.DB), cardsReady: await cards.evidenceCardReadiness(E.DB), ms: Date.now() - t0 });
        }
        case '/seed': {
          const offset = Number(url.searchParams.get('offset') || 0), n = Number(url.searchParams.get('n') || 1000);
          const stmt = E.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)');
          const rows: D1PreparedStatement[] = [];
          for (let i = offset; i < offset + n; i += 1) {
            const ts = 1_000_000 + i, who = `${NAMES[i % NAMES.length]} ${String.fromCharCode(65 + (i % 26))}${i}`, where = PLACES[(i * 7) % PLACES.length];
            rows.push(stmt.bind(`filler-${i}`, OWNER, 'memory', JSON.stringify({ title: `Note ${i}`, content: `${who} lives in ${where}. Filler fact ${i} about project zf${i}. Rate for zf${i} is GBP ${100 + (i % 900)} since March 2024.`, origin: 'user', version: 1, reviewed: true, sourceIds: i % 50 === 0 ? ['src-gate'] : [], sourceRevisions: i % 50 === 0 ? [{ id: 'src-gate', revision: 1 }] : [], memoryIds: [], wikiIds: [], outcomeIds: [] }), ts, ts));
          }
          for (let i = 0; i < rows.length; i += 100) await E.DB.batch(rows.slice(i, i + 100));
          return json({ ok: true, inserted: n, ms: Date.now() - t0 });
        }
        case '/seed-lifecycle': {
          const now = Date.now();
          await E.DB.batch([
            E.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('src-gate', OWNER, 'source', JSON.stringify({ provider: 'manual', title: 'Gate doc', content: 'Gate document body', status: 'ready', accessStatus: 'granted', revision: 1 }), now, now),
            E.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('secret-gate', OWNER, 'memory', JSON.stringify({ title: 'Gate secret', content: 'The gate passphrase word is quartzlantern.', origin: 'manual', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [] }), now, now),
            E.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('chat-gate', OWNER, 'conversation', JSON.stringify({ title: 'Gate chat', createdAt: now }), now, now),
            E.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('learned-gate', OWNER, 'memory', JSON.stringify({ title: 'Gate learned', content: 'Learned from chat: the gate venue is Hall Ember.', origin: 'learned', version: 1, reviewed: true, conversationId: 'chat-gate', sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [], learned: { evidence: [{ conversationId: 'chat-gate', messageId: 'm-gate' }] } }), now, now),
          ]);
          return json({ ok: true, ms: Date.now() - t0 });
        }
        case '/probe-batch': {
          const n = Number(url.searchParams.get('n') || 200);
          const a = Date.now(); const bf = await index.backfillMemoryIndex(OWNER, n, E.DB); const b = Date.now();
          const fc = await cards.formEvidenceCards(OWNER, n, E.DB); const c = Date.now();
          const pendingIndex = await index.memoryIndexReconcilePending(OWNER, E.DB); const d = Date.now();
          const pendingCards = await cards.evidenceCardReconcilePending(OWNER, E.DB); const e = Date.now();
          return json({ backfill: { ...bf, ms: b - a }, cards: { ...fc, ms: c - b }, pendingIndexMs: d - c, pendingCardsMs: e - d, ms: Date.now() - t0 });
        }
        case '/enqueue': return json({ state: await maint.enqueueMemoryMaintenance(OWNER, E.DB), ms: Date.now() - t0 });
        case '/tick': { const run = await maint.memoryMaintenanceTick(OWNER, E.DB); return json({ status: run.state.status, reason: run.state.reason ?? null, progress: run.state.progress, batches: (run as { batches?: number }).batches ?? null, ms: Date.now() - t0 }); }
        case '/state': return json({ state: await maint.memoryMaintenanceState(OWNER, E.DB), ms: Date.now() - t0 });
        case '/recall': { const q = url.searchParams.get('q') || ''; const r = await recall.recallMemoryCandidates(OWNER, q); return json({ mode: r.mode, n: r.memories.length, ids: r.memories.slice(0, 5).map(m => m.id), hit: r.memories.some(m => JSON.stringify(m).includes(url.searchParams.get('term') || '\u0000')), ms: Date.now() - t0 }); }
        case '/plan': { const q = url.searchParams.get('q') || ''; const p = await planner.planTemporalEvidence(OWNER, q, { db: E.DB }); return json({ mode: p.mode, evidence: p.evidence.length, sqlCalls: p.sqlCalls, canonicalRecordsRead: p.canonicalRecordsRead, sample: p.evidence.slice(0, 2).map(e => ({ relation: e.relation, subject: e.subject, object: e.object, status: e.status })), ms: Date.now() - t0 }); }
        case '/forget': { const id = url.searchParams.get('id') || ''; const r = await forgetPrivateRecord(OWNER, 'memory', id); return json({ result: r, ms: Date.now() - t0 }); }
        case '/revoke': { await invalidateSource(OWNER, url.searchParams.get('id') || 'src-gate'); return json({ ok: true, ms: Date.now() - t0 }); }
        case '/delete-conversation': { const ok = await conversationStore(E.DB).remove(OWNER, url.searchParams.get('id') || 'chat-gate'); return json({ ok, ms: Date.now() - t0 }); }
        case '/stats': {
          const term = url.searchParams.get('term');
          return json({
            records: await count('SELECT count(*) n FROM records WHERE owner=?', OWNER),
            memories: await count("SELECT count(*) n FROM records WHERE owner=? AND kind='memory'", OWNER),
            fts: await count('SELECT count(*) n FROM memory_fts WHERE owner=?', OWNER),
            cards: await count("SELECT count(*) n FROM records WHERE owner=? AND kind='evidence-card'", OWNER),
            tombstones: await count("SELECT count(*) n FROM records WHERE owner=? AND kind='forget-tombstone'", OWNER),
            termMatches: term ? await count('SELECT count(*) n FROM memory_fts WHERE memory_fts MATCH ? AND owner=?', `"${term}"`, OWNER) : null,
            termInCards: term ? await count("SELECT count(*) n FROM records WHERE owner=? AND kind='evidence-card' AND data LIKE ?", OWNER, `%${term}%`) : null,
            ms: Date.now() - t0,
          });
        }
        default: return json({ error: 'unknown route' }, 404);
      }
    } catch (error) {
      return json({ error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 500) : String(error), ms: Date.now() - t0 }, 500);
    }
  },
};
