import { createHash } from "node:crypto";
import { skewMs } from "./auth.mjs";

/**
 * Durable replay and transfer state behind one SQL port:
 *   execute(sql, args) -> Promise<{ rowsAffected: number, rows: object[] }>
 * Every decision is a single conditional statement, so instances and cold starts share one fence.
 */
export const schema = [
  "CREATE TABLE IF NOT EXISTS runtime_nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) WITHOUT ROWID",
  "CREATE INDEX IF NOT EXISTS runtime_nonces_expiry ON runtime_nonces (expires_at)",
  // bytes is ciphertext (see transfer-seal.mjs); size is the plaintext length the bounds are counted in.
  "CREATE TABLE IF NOT EXISTS runtime_transfer_parts (transfer TEXT NOT NULL, idx INTEGER NOT NULL, bytes BLOB NOT NULL, " +
    "size INTEGER NOT NULL, mark TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (transfer, idx))",
  "CREATE INDEX IF NOT EXISTS runtime_transfer_parts_expiry ON runtime_transfer_parts (expires_at)",
  "CREATE TABLE IF NOT EXISTS runtime_transfer_commits (transfer TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) WITHOUT ROWID",
];

/**
 * Nonce retention. An instance accepts a timestamp T while its own clock reads within T +/- skewMs, and a
 * claim is removed only when a sweeping instance's clock passes T + nonceRetentionMs. A removed nonce is
 * therefore unacceptable everywhere provided instance clocks differ by less than
 * nonceRetentionMs - skewMs (120 s). Only instance clocks are used; the store's clock is not trusted.
 * The claim is scoped to this store: the signature binds the path, not the origin, so two runtime
 * origins must never share a signing secret (see vercel-composition.mjs).
 */
export const nonceRetentionMs = 2 * skewMs + 60_000;
const sweepEveryMs = 30_000;
export const cleanupLimits = { nonceRows: 512, partRows: 16, commitRows: 512, passes: 8 };

export const transferLimits = {
  partBytes: 4_000_000,          // below the 4.5 MB Vercel request body limit
  parts: 8,
  totalBytes: 16 * 1024 * 1024,  // the existing relay request bound
  liveBytes: 64 * 1024 * 1024,   // across all uncommitted transfers
  ttlMs: 120_000,               // from the first part; later parts do not extend it
};

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {any} sql @param {() => number} [now] @param {any} [seal] */
export function durableStore(sql, now = Date.now, seal = null) {
  let swept = 0;

  /** One bounded pass over expired rows. Returns the rows removed; throws when the store fails. */
  async function pass(current) {
    const nonces = await sql.execute("DELETE FROM runtime_nonces WHERE nonce IN " +
      "(SELECT nonce FROM runtime_nonces WHERE expires_at < ? ORDER BY expires_at LIMIT ?)", [current, cleanupLimits.nonceRows]);
    const parts = await sql.execute("DELETE FROM runtime_transfer_parts WHERE rowid IN " +
      "(SELECT rowid FROM runtime_transfer_parts WHERE expires_at < ? ORDER BY expires_at LIMIT ?)", [current, cleanupLimits.partRows]);
    const commits = await sql.execute("DELETE FROM runtime_transfer_commits WHERE transfer IN " +
      "(SELECT transfer FROM runtime_transfer_commits WHERE expires_at < ? ORDER BY expires_at LIMIT ?)", [current, cleanupLimits.commitRows]);
    return { nonces: nonces.rowsAffected, parts: parts.rowsAffected, commits: commits.rowsAffected };
  }

  /** Opportunistic and best effort on request traffic. A failed sweep never fails a request. */
  async function sweep(force = false) {
    const current = now();
    if (!force && current - swept < sweepEveryMs) return;
    swept = current;
    try {
      await pass(current);
    } catch {
      console.warn(JSON.stringify({ event: "agent_runtime_sweep_failed" }));
    }
  }

  return {
    sweep,
    transfers: Boolean(seal),
    /**
     * The traffic-independent path, for a scheduled caller. Removes expired rows only, in a bounded number
     * of bounded passes, and reports whether more remain. A store failure is thrown, not swallowed.
     */
    async cleanup() {
      const current = now(), removed = { nonces: 0, parts: 0, commits: 0 };
      let more = true;
      for (let round = 0; round < cleanupLimits.passes && more; round += 1) {
        const done = await pass(current);
        for (const name of Object.keys(removed)) removed[name] += done[name];
        more = done.nonces === cleanupLimits.nonceRows || done.parts === cleanupLimits.partRows || done.commits === cleanupLimits.commitRows;
      }
      return { removed, more };
    },
    /** True exactly once per nonce across every instance. Throws when the store is unavailable. */
    async claimNonce({ nonce, timestamp }) {
      const done = await sql.execute("INSERT INTO runtime_nonces (nonce, expires_at) VALUES (?, ?) ON CONFLICT (nonce) DO NOTHING",
        [nonce, timestamp + nonceRetentionMs]);
      void sweep();
      return done.rowsAffected === 1;
    },

    /**
     * Admits one part in a single statement: not committed, the transfer within its byte bound and every
     * live transfer together within the capacity bound, all counted by the store at insert time. Two
     * instances inserting different parts at the bound cannot both pass. A retry with identical bytes is accepted.
     */
    async putPart(transfer, index, bytes) {
      if (!seal) throw new Error("Transfers are not enabled");
      const current = now(), size = bytes.byteLength, mark = seal.mark(transfer, bytes);
      await sql.execute("DELETE FROM runtime_transfer_parts WHERE transfer = ? AND expires_at < ?", [transfer, current]);
      const done = await sql.execute("INSERT INTO runtime_transfer_parts (transfer, idx, bytes, size, mark, expires_at) " +
        "SELECT ?, ?, ?, ?, ?, COALESCE((SELECT MIN(expires_at) FROM runtime_transfer_parts WHERE transfer = ? AND expires_at >= ?), ?) " +
        "WHERE NOT EXISTS (SELECT 1 FROM runtime_transfer_commits WHERE transfer = ?) " +
        "AND (SELECT COALESCE(SUM(size), 0) FROM runtime_transfer_parts WHERE transfer = ? AND expires_at >= ?) + ? <= ? " +
        "AND (SELECT COALESCE(SUM(size), 0) FROM runtime_transfer_parts WHERE expires_at >= ?) + ? <= ? " +
        "ON CONFLICT (transfer, idx) DO NOTHING",
        [transfer, index, seal.seal(transfer, index, bytes), size, mark, transfer, current, current + transferLimits.ttlMs,
          transfer, transfer, current, size, transferLimits.totalBytes, current, size, transferLimits.liveBytes]);
      if (done.rowsAffected === 1) return "stored";
      // Nothing was written. The reads below only choose the refusal reported to the caller.
      const state = await sql.execute("SELECT (SELECT mark FROM runtime_transfer_parts WHERE transfer = ? AND idx = ? AND expires_at >= ?) AS mark, " +
        "EXISTS (SELECT 1 FROM runtime_transfer_commits WHERE transfer = ?) AS committed, " +
        "(SELECT COALESCE(SUM(size), 0) FROM runtime_transfer_parts WHERE transfer = ? AND expires_at >= ?) AS used",
        [transfer, index, current, transfer, transfer, current]);
      const row = state.rows[0] ?? {};
      if (Number(row.committed)) return "conflict";
      if (row.mark) return row.mark === mark ? "stored" : "conflict";
      return Number(row.used ?? 0) + size > transferLimits.totalBytes ? "too_large" : "capacity";
    },

    /**
     * One commit per transfer. The winner takes the parts and removes them whether or not they verify;
     * a transfer is never assembled twice and never outlives its commit.
     */
    async commit(transfer, expected) {
      if (!seal) throw new Error("Transfers are not enabled");
      const current = now();
      const claimed = await sql.execute("INSERT INTO runtime_transfer_commits (transfer, expires_at) VALUES (?, ?) " +
        "ON CONFLICT (transfer) DO NOTHING", [transfer, current + transferLimits.ttlMs + nonceRetentionMs]);
      if (claimed.rowsAffected !== 1) return { status: "committed" };
      try {
        const found = await sql.execute("SELECT idx, bytes, size FROM runtime_transfer_parts " +
          "WHERE transfer = ? AND expires_at >= ? ORDER BY idx", [transfer, current]);
        const rows = found.rows;
        let total = 0;
        const chunks = [];
        for (const [position, row] of rows.entries()) {
          if (Number(row.idx) !== position) return { status: "invalid" };
          let bytes;
          try { bytes = seal.open(transfer, position, Number(row.size), row.bytes); } catch { return { status: "invalid" }; }
          if (bytes.byteLength !== Number(row.size)) return { status: "invalid" };
          total += bytes.byteLength;
          chunks.push(bytes);
        }
        if (!rows.length || rows.length !== expected.parts || total !== expected.bytes || total > transferLimits.totalBytes) return { status: "invalid" };
        const body = Buffer.concat(chunks);
        return sha256(body) === expected.sha256 ? { status: "ready", body } : { status: "invalid" };
      } finally {
        await sql.execute("DELETE FROM runtime_transfer_parts WHERE transfer = ?", [transfer]);
      }
    },
  };
}
