// The Railway service allows two reads at once with a process-local counter. Function instances do not
// share memory, so here the limit is two lease slots in a shared store. A slot is taken by one conditional
// statement (insert, or replace only an expired holder), so two instances cannot both take the same slot,
// and a holder that crashed frees its slot when the lease expires. Nothing else is written.
//
// The store is a D1-shaped port: prepare(sql).bind(...).run() answering { meta: { changes } }, over a table
// keys(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL), the shape Oron already has.
import { randomUUID } from 'node:crypto';

export const LEASE_SLOTS = 2;
// Longer than the 38 second read deadline plus teardown, shorter than anything a person would wait out.
export const LEASE_TTL_MS = 60_000;
export const LEASE_PREFIX = 'social-reader:lease:';

export function sqlLeases(db, { slots = LEASE_SLOTS, ttlMs = LEASE_TTL_MS, now = Date.now } = {}) {
  return {
    /** A release function, or null when every slot is held by a live lease. */
    async acquire() {
      const token = randomUUID();
      for (let slot = 0; slot < slots; slot += 1) {
        const at = now();
        const taken = await db.prepare(
          'INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE keys.updated_at<=?'
        ).bind(LEASE_PREFIX + slot, token, at, at - ttlMs).run();
        if (taken.meta?.changes === 1) {
          // Only the holder's own token removes the row, so a late release cannot free a successor's lease.
          return async () => { await db.prepare('DELETE FROM keys WHERE key=? AND value=?').bind(LEASE_PREFIX + slot, token).run(); };
        }
      }
      return null;
    },
  };
}
