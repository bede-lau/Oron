import { list, get, type RecordItem } from './store';
import { MEMORY_INDEX_INLINE_CATCHUP, backfillMemoryIndex, memoryDirtyKey, memoryFencedIds, memoryIndexEnabled, memoryIndexFreshness, memoryIndexReadiness, searchMemoryIndex } from './memory-index';
import { database } from './memory-index';
import { enqueueMemoryMaintenance } from './memory-maintenance';

export type MemoryRecallMode = 'v140' | 'fts' | 'fts-stale-fallback' | 'fts-unavailable-fallback' | 'fts-error-fallback' | 'fence-guard-failed';
export type MemoryRecall = { memories: RecordItem[]; mode: MemoryRecallMode; indexCandidates: number; hydrated: number; droppedRevision: number; droppedFenced: number; reason?: string };
type Options = { waitUntil?: (work: Promise<unknown>) => void; hydrate?: (owner: string, kind: string, id: string) => Promise<RecordItem | null>; recencyLimit?: number };
const HYDRATE_CONCURRENCY = 8;

/**
 * Memory candidate generation. v140: the 200 most recently updated memories. Pilot A (switch `fts`):
 * BM25 candidates from the derived index, rehydrated one by one from canonical rows at the indexed
 * revision, fused ahead of the v140 recency list. Every returned row is a canonical record, so the
 * caller's synthetic, scope, eligibility and ranking checks apply unchanged.
 */
export async function recallMemoryCandidates(owner: string, query: string, options: Options = {}): Promise<MemoryRecall> {
  const recency = () => list(owner, 'memory', options.recencyLimit ?? 200);
  const plain = async (mode: MemoryRecallMode, reason?: string): Promise<MemoryRecall> => ({ memories: await recency(), mode, indexCandidates: 0, hydrated: 0, droppedRevision: 0, droppedFenced: 0, ...(reason ? { reason } : {}) });
  // With the pilot active every returned candidate passes the real fence guard, on every path. If the guard
  // itself fails, no private memory text is returned at all; unguarded recency is never served by the pilot.
  const guarded = async (rows: RecordItem[]): Promise<{ rows: RecordItem[]; fenced: number } | null> => {
    try { const fenced = await memoryFencedIds(owner, rows.map(row => ({ kind: 'memory', id: row.id }))); return { rows: rows.filter(row => !fenced.has(row.id)), fenced: fenced.size }; } catch { return null; }
  };
  const fallback = async (mode: MemoryRecallMode, reason?: string): Promise<MemoryRecall> => {
    const result = await guarded(await recency());
    if (!result) return { memories: [], mode: 'fence-guard-failed', indexCandidates: 0, hydrated: 0, droppedRevision: 0, droppedFenced: 0, reason: reason ?? 'fence guard failed' };
    return { memories: result.rows, mode, indexCandidates: 0, hydrated: 0, droppedRevision: 0, droppedFenced: result.fenced, ...(reason ? { reason } : {}) };
  };
  if (!memoryIndexEnabled()) return plain('v140');
  try {
    const ready = await memoryIndexReadiness();
    if (!ready.ready) return fallback('fts-unavailable-fallback', ready.reason);
    let freshness = await memoryIndexFreshness(owner);
    if (!freshness.fresh) {
      // Small backlogs are indexed inline (one bounded batch); larger ones are queued for the
      // maintenance lane drained by serviceTick, and the v140 answer is served until the owner is complete.
      const step = await backfillMemoryIndex(owner, MEMORY_INDEX_INLINE_CATCHUP);
      freshness = step.complete ? await memoryIndexFreshness(owner) : freshness;
      if (!freshness.fresh) {
        const work = enqueueMemoryMaintenance(owner).catch(() => undefined);
        if (options.waitUntil) { try { options.waitUntil(work); } catch { await work; } } else await work;
        return fallback('fts-stale-fallback');
      }
    }
    // A raw write anywhere since the last maintenance run left the dirty flag: wake the lane (off the critical path);
    // rows at the cursor are already re-indexed above, rows below it are reconciled by the woken run.
    const dirty = await database().prepare('SELECT 1 AS d FROM keys WHERE key=?').bind(memoryDirtyKey(owner)).first<{ d: number }>();
    if (dirty) { const wake = enqueueMemoryMaintenance(owner).catch(() => undefined); if (options.waitUntil) { try { options.waitUntil(wake); } catch { await wake; } } else await wake; }
    const candidates = await searchMemoryIndex(owner, query, ['memory']);
    const hydrate = options.hydrate ?? get;
    const hydrated: RecordItem[] = [];
    let droppedRevision = 0;
    for (let start = 0; start < candidates.length; start += HYDRATE_CONCURRENCY) {
      const rows = await Promise.all(candidates.slice(start, start + HYDRATE_CONCURRENCY).map(candidate => hydrate(owner, candidate.kind, candidate.id).then(row => ({ candidate, row }))));
      for (const { candidate, row } of rows) {
        if (!row) continue;
        if (row.updatedAt !== candidate.revision) { droppedRevision++; continue; }
        hydrated.push(row);
      }
    }
    // Fence/ancestry check with the real guard before any pilot-recalled text reaches selection or synthesis.
    const recent = await recency();
    const seen = new Set(hydrated.map(row => row.id));
    const fused = [...hydrated, ...recent.filter(row => !seen.has(row.id))];
    const result = await guarded(fused);
    if (!result) return { memories: [], mode: 'fence-guard-failed', indexCandidates: candidates.length, hydrated: 0, droppedRevision, droppedFenced: 0, reason: 'fence guard failed' };
    const kept = new Set(result.rows.map(row => row.id));
    return { memories: result.rows, mode: 'fts', indexCandidates: candidates.length, hydrated: hydrated.filter(row => kept.has(row.id)).length, droppedRevision, droppedFenced: result.fenced };
  } catch {
    return fallback('fts-error-fallback');
  }
}
