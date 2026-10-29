import { db } from './store';

/** Shared per-provider limit across owners; each reservation represents one bounded read. */
export async function reserveMonitorRead(provider: 'apple' | 'gov' | 'scot' | 'wales' | 'github', now = Date.now()): Promise<boolean> {
  const minute = Math.floor(now / 60_000);
  const key = `monitor-rate:${provider}`;
  // Apple documents approximately 20 requests/minute. Leave capacity for other callers.
  const limit = provider === 'apple' ? 15 : 10;
  const initial = JSON.stringify({ minute, count: 1 });
  const result = await db().prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=CASE WHEN json_extract(keys.value,'$.minute')<>? THEN excluded.value ELSE json_set(keys.value,'$.count',json_extract(keys.value,'$.count')+1) END,updated_at=excluded.updated_at WHERE json_extract(keys.value,'$.minute')<>? OR COALESCE(json_extract(keys.value,'$.count'),0)<?")
    .bind(key, initial, now, minute, minute, limit).run();
  return !!result.meta.changes;
}

/** A per-watch cross-process lease prevents overlapping ticks fetching twice. */
export async function claimMonitorFetch(watchId: string, now = Date.now()): Promise<string | null> {
  const nonce = crypto.randomUUID(); const key = `monitor-fetch:${watchId}`;
  const value = JSON.stringify({ nonce, until: now + 60_000 });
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
