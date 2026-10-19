import { refreshAutoMemory } from './auto-memory';
import { syncSource } from './sources';
import { db, keyGet, keySet, listSourceMetadata, settings } from './store';
import { isSourceEligible } from './knowledge';

const HOUR = 60 * 60 * 1000;
const BATCH_SIZE = 4;
type Source = { id: string; provider: string; status?: string; accessStatus?: string; connectionMode?: string; expiresAt?: string | number | null };
type RefreshState = { afterId: string; lastRunAt: number };
export type MemoryUpdateDependencies = {
  enabled(owner: string): Promise<boolean>;
  claim(owner: string, now: number): Promise<string | null>;
  renew(owner: string, claim: string): Promise<boolean>;
  release(owner: string, claim: string): Promise<void>;
  sources(owner: string): Promise<Source[]>;
  readState(owner: string): Promise<RefreshState | null>;
  writeState(owner: string, state: RefreshState): Promise<void>;
  sync(owner: string, id: string): Promise<unknown>;
  learn(owner: string): Promise<unknown>;
};

/** Refresh only existing selections; this updater never delivers messages or executes actions. */
export async function runPersonalMemoryUpdate(owner: string, deps: MemoryUpdateDependencies, now = Date.now()) {
  if (!await deps.enabled(owner)) return { status: 'disabled', attempted: 0, synced: 0, failed: 0 };
  const claim = await deps.claim(owner, now);
  if (!claim) return { status: 'running', attempted: 0, synced: 0, failed: 0 };
  try {
    let attempted = 0, synced = 0, failed = 0;
    const previous = await deps.readState(owner);
    if (!previous || now - previous.lastRunAt >= HOUR) {
      const sources = (await deps.sources(owner)).filter(source =>
        ['gmail', 'notion', 'drive'].includes(source.provider) && source.connectionMode !== 'sites' && isSourceEligible(source, now),
      ).sort((a, b) => a.id.localeCompare(b.id));
      const position = previous ? sources.findIndex(source => source.id === previous.afterId) : -1;
      const start = position >= 0 && position < sources.length - 1 ? position + 1 : 0;
      const batch = sources.slice(start, start + BATCH_SIZE);
      for (const source of batch) {
        // Disabling learning stops subsequent provider reads as well as memory writes.
        if (!await deps.enabled(owner)) return { status: 'disabled', attempted, synced, failed };
        if (!await deps.renew(owner, claim)) return { status: 'superseded', attempted, synced, failed };
        attempted++;
        try { await deps.sync(owner, source.id); synced++; } catch { failed++; }
        // A stalled provider may outlive its lease. Stop before any further work
        // if a newer updater has taken ownership; syncSource fences its own writes.
        if (!await deps.renew(owner, claim)) return { status: 'superseded', attempted, synced, failed };
      }
      await deps.writeState(owner, { afterId: batch.at(-1)?.id || '', lastRunAt: now });
    }
    if (!await deps.enabled(owner)) return { status: 'disabled', attempted, synced, failed };
    if (!await deps.renew(owner, claim)) return { status: 'superseded', attempted, synced, failed };
    return { status: failed ? 'needs_attention' : 'completed', attempted, synced, failed, learning: await deps.learn(owner) };
  } finally {
    await deps.release(owner, claim);
  }
}

export async function refreshPersonalMemory(owner: string) {
  return runPersonalMemoryUpdate(owner, {
    enabled: async id => (await settings(id)).memoryLearning?.enabled === true,
    claim: async (id, now) => {
      const value = crypto.randomUUID();
      await db().prepare(`INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
        WHERE keys.updated_at<?`).bind('personal-memory-refresh-lock:' + id, value, now, now - 10 * 60_000).run();
      return await keyGet('personal-memory-refresh-lock:' + id) === value ? value : null;
    },
    release: async (id, value) => { await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind('personal-memory-refresh-lock:' + id, value).run(); },
    renew: async (id, value) => {
      const result = await db().prepare('UPDATE keys SET updated_at=? WHERE key=? AND value=?').bind(Date.now(), 'personal-memory-refresh-lock:' + id, value).run();
      return Number(result.meta?.changes) === 1;
    },
    sources: async id => (await listSourceMetadata(id, 200)).filter((source): source is typeof source & Source => typeof source.provider === 'string'),
    readState: async id => {
      try {
        const value = JSON.parse(await keyGet('personal-memory-refresh-state:' + id) || 'null');
        return value && typeof value.afterId === 'string' && Number.isFinite(value.lastRunAt) ? value : null;
      } catch { return null; }
    },
    writeState: async (id, state) => { await keySet('personal-memory-refresh-state:' + id, JSON.stringify(state)); },
    sync: syncSource,
    learn: id => refreshAutoMemory(id, { limit: 8, budgetMs: 15_000 }),
  });
}
