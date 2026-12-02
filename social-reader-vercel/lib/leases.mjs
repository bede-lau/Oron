// The Railway service allows two reads at once with a process-local counter. Function instances do not
// share memory, so here the limit is two lease slots in a shared store. A slot is taken by one conditional
// statement (insert, or replace only an expired holder), so two instances cannot both take the same slot,
// and a holder that crashed frees its slot when the lease expires. Nothing else is written.
//
// Time is the store's, never the caller's: the statement stamps and compares with the database clock, so
// instances with different clocks cannot disagree about expiry. A holder only measures its own duration
// (the 38 second deadline, and the function's maximum duration) with its own monotonic timer, and both are
// shorter than the expiry, so a slot is never re-issued while its holder can still be working.
//
// The store is a D1-shaped port: prepare(sql).bind(...).run() answering { meta: { changes } }.
import { randomUUID } from 'node:crypto';

export const LEASE_SLOTS = 2;
/** Above the function's maximum duration (45 s), which is above the read deadline (38 s). */
export const LEASE_TTL_MS = 60_000;
export const LEASE_TABLE = 'social_reader_leases';
export const LEASE_SCHEMA = `CREATE TABLE IF NOT EXISTS ${LEASE_TABLE} (slot INTEGER PRIMARY KEY, holder TEXT NOT NULL, taken_at INTEGER NOT NULL)`;
/** Milliseconds on the store's clock. */
export const STORE_NOW = "CAST(unixepoch('subsec')*1000 AS INTEGER)";

export function sqlLeases(db, { slots = LEASE_SLOTS, ttlMs = LEASE_TTL_MS, storeNow = STORE_NOW } = {}) {
  const take = `INSERT INTO ${LEASE_TABLE} (slot,holder,taken_at) VALUES (?,?,${storeNow}) ON CONFLICT(slot) DO UPDATE SET holder=excluded.holder,taken_at=excluded.taken_at WHERE ${LEASE_TABLE}.taken_at<=excluded.taken_at-?`;
  return {
    /** A release function, or null when every slot is held by a live lease. */
    async acquire() {
      const holder = randomUUID();
      for (let slot = 0; slot < slots; slot += 1) {
        const taken = await db.prepare(take).bind(slot, holder, ttlMs).run();
        if (taken.meta?.changes === 1) {
          // Only the holder's own token removes the row, so a late release cannot free a successor's lease.
          return async () => { await db.prepare(`DELETE FROM ${LEASE_TABLE} WHERE slot=? AND holder=?`).bind(slot, holder).run(); };
        }
      }
      return null;
    },
  };
}
