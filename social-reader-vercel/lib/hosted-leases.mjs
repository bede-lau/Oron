// The lease store on the hosted platform: a libSQL (Turso) database over HTTP, the same durable driver
// Oron's Vercel persistence uses, but a database of the reader's own. The reader holds no credential for
// Oron's data and writes nothing but its two lease rows.
//
//   ORON_SOCIAL_READER_LEASE_URL     https:// or libsql:// URL of the reader's own database
//   ORON_SOCIAL_READER_LEASE_TOKEN   that database's token, 32+ characters
// Missing or malformed: no store, and the reader answers 503. The URL and token must not be the ones of
// Oron's persistence (`ORON_PERSISTENCE_DATABASE_URL`, `ORON_PERSISTENCE_DATABASE_TOKEN`) if those happen
// to be present in the same environment.
import { createClient } from '@libsql/client/web';
import { LEASE_SCHEMA } from './leases.mjs';

export const STORE_TIMEOUT_MS = 5_000;

export function hostedLeaseConfig(env = process.env) {
  const raw = env.ORON_SOCIAL_READER_LEASE_URL || '', token = env.ORON_SOCIAL_READER_LEASE_TOKEN || '';
  if (token.length < 32) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (!['https:', 'libsql:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !url.hostname.includes('.')) return null;
  const same = (a, b) => Boolean(a) && Boolean(b) && a.replace(/^libsql:/, 'https:').replace(/\/+$/, '') === b.replace(/^libsql:/, 'https:').replace(/\/+$/, '');
  if (same(raw, env.ORON_PERSISTENCE_DATABASE_URL) || token === env.ORON_PERSISTENCE_DATABASE_TOKEN) return null;
  return { url: raw, token };
}

/** A D1-shaped port (prepare, bind, run) over the libSQL HTTP client. Every call is bounded in time. */
export async function hostedLeaseStore(config, fetcher = (...args) => globalThis.fetch(...args)) {
  const bounded = (input, init = {}) => {
    const limit = AbortSignal.timeout(STORE_TIMEOUT_MS);
    if (input instanceof Request) return fetcher(new Request(input, { signal: limit }));
    return fetcher(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit });
  };
  const client = createClient({ url: config.url, authToken: config.token, intMode: 'number', fetch: bounded });
  await client.execute(LEASE_SCHEMA);
  return { prepare: sql => ({ bind: (...args) => ({ run: async () => ({ meta: { changes: (await client.execute({ sql, args })).rowsAffected } }) }) }) };
}
