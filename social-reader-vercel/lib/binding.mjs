// Composition for the candidate. The routes exist only under approved configuration:
//   ORON_SOCIAL_READER=vercel
//   ORON_SOCIAL_SERVICE_TOKEN        the caller's bearer, 32+ characters (same name as on Railway)
//   ORON_SOCIAL_FFMPEG_PATH, ORON_SOCIAL_FFPROBE_PATH   absolute paths of the pinned binaries
// Anything missing: every path answers 404, as if the routes were not deployed.
// The lease store is bound separately. No production store is bound in this candidate (that is an
// integration step); without one the reader answers 503. The SQLite binding below is a test fixture and
// refuses to load in a production deployment.
import { isAbsolute } from 'node:path';
import { createReader } from './core.mjs';
import { createHandler } from './handler.mjs';
import { sqlLeases } from './leases.mjs';

export function readerConfig(env = process.env) {
  if (env.ORON_SOCIAL_READER !== 'vercel') return null;
  const secret = env.ORON_SOCIAL_SERVICE_TOKEN || '', ffmpeg = env.ORON_SOCIAL_FFMPEG_PATH || '', ffprobe = env.ORON_SOCIAL_FFPROBE_PATH || '';
  if (secret.length < 32 || !isAbsolute(ffmpeg) || !isAbsolute(ffprobe)) return null;
  return { secret, ffmpeg, ffprobe };
}

async function fixtureStore(env) {
  if (env.ORON_SOCIAL_READER_STORE !== 'sqlite-fixture' || !env.ORON_SOCIAL_READER_FIXTURE_DB || env.VERCEL_ENV === 'production') return null;
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(env.ORON_SOCIAL_READER_FIXTURE_DB, { timeout: 5000 });
  sqlite.exec('CREATE TABLE IF NOT EXISTS keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  return { prepare: sql => ({ bind: (...values) => ({ run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) }) }) };
}

const missing = () => new Response(JSON.stringify({ error: 'route' }), { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
let bound;
export function route() {
  return async request => {
    const config = readerConfig();
    if (!config) return missing();
    bound ??= (async () => {
      const store = await fixtureStore(process.env);
      return createHandler({ secret: config.secret, reader: createReader({ fetch: (...args) => globalThis.fetch(...args), ffmpeg: config.ffmpeg, ffprobe: config.ffprobe }), leases: store ? sqlLeases(store) : null });
    })();
    return (await bound)(request);
  };
}
