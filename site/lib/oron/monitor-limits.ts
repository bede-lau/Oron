import { db } from './store';

/** Shared per-provider limit across owners; each reservation represents one bounded read. */
export async function reserveMonitorRead(provider: 'apple' | 'gov' | 'scot' | 'wales' | 'github' | 'search' | 'publisher' | 'grocer' | 'mastodon' | 'bluesky' | 'tfl' | 'football' | 'dining', now = Date.now(), owner?: string): Promise<boolean> {
  const minute = Math.floor(now / 60_000);
  const ownerDigest = owner ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(owner)))).slice(0, 12).map(byte => byte.toString(16).padStart(2, '0')).join('') : null;
  const ownerKey = ownerDigest ? `monitor-rate-owner:${provider}:${ownerDigest}` : null;
  const globalKey = `monitor-rate:${provider}`;
  // Apple documents approximately 20 requests/minute. Leave capacity for other callers.
  const limit = provider === 'football' || provider === 'dining' ? 20 : provider === 'apple' ? 15 : provider === 'search' ? 6 : 10;
  if (ownerKey) {
    const ownerLimit = provider === 'football' ? 8 : provider === 'dining' ? 6 : provider === 'search' ? 2 : provider === 'tfl' || provider === 'publisher' || provider === 'mastodon' || provider === 'bluesky' ? 4 : limit;
    const ownerInitial = JSON.stringify({ minute, count: 1 });
    const ownerResult = await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=CASE WHEN json_extract(keys.value,'$.minute')<>? THEN excluded.value ELSE json_set(keys.value,'$.count',json_extract(keys.value,'$.count')+1) END,updated_at=excluded.updated_at WHERE json_extract(keys.value,'$.minute')<>? OR COALESCE(json_extract(keys.value,'$.count'),0)<?")
      .bind(ownerKey, ownerInitial, now, minute, minute, ownerLimit).run();
    if (!ownerResult.meta.changes) return false;
  }
  const initial = JSON.stringify({ minute, count: 1 });
  const result = await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=CASE WHEN json_extract(keys.value,'$.minute')<>? THEN excluded.value ELSE json_set(keys.value,'$.count',json_extract(keys.value,'$.count')+1) END,updated_at=excluded.updated_at WHERE json_extract(keys.value,'$.minute')<>? OR COALESCE(json_extract(keys.value,'$.count'),0)<?")
    .bind(globalKey, initial, now, minute, minute, limit).run();
  return !!result.meta.changes;
}

/** A per-watch cross-process lease prevents overlapping ticks fetching twice. */
export async function claimMonitorFetch(watchId: string, now = Date.now(), leaseMs = 60_000): Promise<string | null> {
  if (!Number.isFinite(leaseMs) || leaseMs < 1_000 || leaseMs > 240_000) throw new TypeError('Choose a monitor fetch lease up to four minutes.');
  const nonce = crypto.randomUUID(); const key = `monitor-fetch:${watchId}`;
  const value = JSON.stringify({ nonce, until: now + leaseMs });
  const result = await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE COALESCE(json_extract(keys.value,'$.until'),0)<=?")
    .bind(key, value, now, now).run();
  return result.meta.changes ? nonce : null;
}

export async function releaseMonitorFetch(watchId: string, nonce: string, cooldownMs = 0): Promise<void> {
  if (cooldownMs > 0) {
    const now = Date.now();
    await db().prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND json_extract(value,'$.nonce')=?").bind(JSON.stringify({ nonce, until: now + cooldownMs }), now, `monitor-fetch:${watchId}`, nonce).run();
  } else await db().prepare("DELETE FROM keys WHERE key=? AND json_extract(value,'$.nonce')=?").bind(`monitor-fetch:${watchId}`, nonce).run();
}
