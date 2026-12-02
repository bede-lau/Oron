// The executor's own database on the hosted platform: libSQL (Turso) over HTTP, the driver Oron's Vercel
// persistence uses, but a database that holds only job, lease and replay rows. The executor has no
// credential for Oron's data.
//   ORON_COMPUTER_STORE_URL     https:// or libsql:// URL of the executor's own database
//   ORON_COMPUTER_STORE_TOKEN   that database's token, 32+ characters
// Missing or malformed, or equal to Oron's persistence URL or token: no store, and every signed route answers 503.
import { createClient } from '@libsql/client/web';
import { SCHEMA, type SqlPort } from './durable-store.ts';

export const STORE_TIMEOUT_MS = 5_000;
type Env = Record<string, string | undefined>;

export function storeConfig(env: Env = process.env): { url: string; token: string } | null {
  const raw = env.ORON_COMPUTER_STORE_URL || '', token = env.ORON_COMPUTER_STORE_TOKEN || '';
  if (token.length < 32) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (!['https:', 'libsql:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !url.hostname.includes('.')) return null;
  const same = (a?: string, b?: string) => Boolean(a) && Boolean(b) && String(a).replace(/^libsql:/, 'https:').replace(/\/+$/, '') === String(b).replace(/^libsql:/, 'https:').replace(/\/+$/, '');
  if (same(raw, env.ORON_PERSISTENCE_DATABASE_URL) || token === env.ORON_PERSISTENCE_DATABASE_TOKEN) return null;
  return { url: raw, token };
}

/** A D1-shaped port over the libSQL HTTP client. Every call is bounded in time; the schema is created at first use. */
export async function hostedStore(config: { url: string; token: string }, fetcher: typeof fetch = (...args) => globalThis.fetch(...args)): Promise<SqlPort> {
  const bounded = ((input: RequestInfo | URL, init: RequestInit = {}) => {
    const limit = AbortSignal.timeout(STORE_TIMEOUT_MS);
    if (input instanceof Request) return fetcher(new Request(input, { signal: limit }));
    return fetcher(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit });
  }) as typeof fetch;
  const client = createClient({ url: config.url, authToken: config.token, intMode: 'number', fetch: bounded });
  for (const statement of SCHEMA) await client.execute(statement);
  const rows = (result: { columns: string[]; rows: ArrayLike<ArrayLike<unknown>> }) => Array.from(result.rows, row => Object.fromEntries(result.columns.map((column, index) => [column, row[index]])));
  return {
    prepare: sql => ({ bind: (...args) => {
      const execute = () => client.execute({ sql, args: args as never });
      return {
        run: async () => ({ meta: { changes: (await execute()).rowsAffected } }),
        first: async <T>() => (rows(await execute())[0] ?? null) as T | null,
        all: async <T>() => ({ results: rows(await execute()) as T[] }),
      };
    } }),
  };
}
