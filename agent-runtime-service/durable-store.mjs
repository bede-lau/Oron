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
  "CREATE TABLE IF NOT EXISTS runtime_transfer_parts (transfer TEXT NOT NULL, idx INTEGER NOT NULL, bytes BLOB NOT NULL, " +
    "size INTEGER NOT NULL, sha256 TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (transfer, idx))",
  "CREATE TABLE IF NOT EXISTS runtime_transfer_commits (transfer TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) WITHOUT ROWID",
];

/** A nonce stays claimed until no instance clock within the margin could still accept its timestamp. */
export const nonceRetentionMs = 2 * skewMs + 60_000;
const sweepEveryMs = 30_000;
const sweepRows = 512;

export const transferLimits = {
  partBytes: 4_000_000,          // below the 4.5 MB Vercel request body limit
  parts: 8,
  totalBytes: 16 * 1024 * 1024,  // the existing relay request bound
  liveBytes: 64 * 1024 * 1024,   // across all uncommitted transfers
  ttlMs: 120_000,
};

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function durableStore(sql, now = Date.now) {
  let swept = 0;

  /** Bounded, best effort. A failed sweep never fails a request and never removes a live claim. */
  async function sweep(force = false) {
    const current = now();
    if (!force && current - swept < sweepEveryMs) return;
    swept = current;
    try {
      await sql.execute("DELETE FROM runtime_nonces WHERE nonce IN " +
        "(SELECT nonce FROM runtime_nonces WHERE expires_at < ? ORDER BY expires_at LIMIT ?)", [current, sweepRows]);
      await sql.execute("DELETE FROM runtime_transfer_parts WHERE expires_at < ?", [current]);
      await sql.execute("DELETE FROM runtime_transfer_commits WHERE expires_at < ?", [current]);
    } catch {
      console.warn(JSON.stringify({ event: "agent_runtime_sweep_failed" }));
    }
  }

  return {
    sweep,
    /** True exactly once per nonce across every instance. Throws when the store is unavailable. */
    async claimNonce({ nonce, timestamp }) {
      const done = await sql.execute("INSERT INTO runtime_nonces (nonce, expires_at) VALUES (?, ?) ON CONFLICT (nonce) DO NOTHING",
        [nonce, timestamp + nonceRetentionMs]);
      void sweep();
      return done.rowsAffected === 1;
    },

    /** Stores one part unless the transfer is committed. A retry with identical bytes is accepted. */
    async putPart(transfer, index, bytes) {
      const current = now(), digest = sha256(bytes);
      const live = await sql.execute("SELECT COALESCE(SUM(size), 0) AS total FROM runtime_transfer_parts WHERE expires_at >= ?", [current]);
      if (Number(live.rows[0]?.total ?? 0) + bytes.byteLength > transferLimits.liveBytes) return "capacity";
      const done = await sql.execute("INSERT INTO runtime_transfer_parts (transfer, idx, bytes, size, sha256, expires_at) " +
        "SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM runtime_transfer_commits WHERE transfer = ?) " +
        "ON CONFLICT (transfer, idx) DO NOTHING",
        [transfer, index, bytes, bytes.byteLength, digest, current + transferLimits.ttlMs, transfer]);
      if (done.rowsAffected === 1) return "stored";
      const existing = await sql.execute("SELECT sha256 FROM runtime_transfer_parts WHERE transfer = ? AND idx = ? AND " +
        "NOT EXISTS (SELECT 1 FROM runtime_transfer_commits WHERE transfer = ?)", [transfer, index, transfer]);
      return existing.rows[0]?.sha256 === digest ? "stored" : "conflict";
    },

    /**
     * One commit per transfer. The winner takes the parts and removes them whether or not they verify;
     * a transfer is never assembled twice and never outlives its commit.
     */
    async commit(transfer, expected) {
      const current = now();
      const claimed = await sql.execute("INSERT INTO runtime_transfer_commits (transfer, expires_at) VALUES (?, ?) " +
        "ON CONFLICT (transfer) DO NOTHING", [transfer, current + transferLimits.ttlMs + nonceRetentionMs]);
      if (claimed.rowsAffected !== 1) return { status: "committed" };
      try {
        const found = await sql.execute("SELECT idx, bytes, size, sha256 FROM runtime_transfer_parts " +
          "WHERE transfer = ? AND expires_at >= ? ORDER BY idx", [transfer, current]);
        const rows = found.rows;
        let total = 0;
        const chunks = [];
        for (const [position, row] of rows.entries()) {
          const bytes = Buffer.from(row.bytes);
          if (Number(row.idx) !== position || bytes.byteLength !== Number(row.size) || sha256(bytes) !== row.sha256) return { status: "invalid" };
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
