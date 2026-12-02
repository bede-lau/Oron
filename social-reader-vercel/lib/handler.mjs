// The Railway service's HTTP contract as a web-standard handler: same routes, statuses, bodies, bounds and
// order (route, bearer, busy, request size, link, read). The reader itself is lib/core.mjs.
import { timingSafeEqual } from 'node:crypto';

export const REQUEST_BYTES = 2048;
export const DEADLINE_MS = 38_000;

const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

async function boundedText(request, max) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let size = 0, text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * @param {{ secret: string, reader: { parseTarget(raw: unknown): unknown, evidence(target: unknown, signal: AbortSignal): Promise<unknown> } | null,
 *   leases: { acquire(): Promise<null | (() => Promise<void>)> } | null, deadlineMs?: number }} options
 */
export function createHandler({ secret, reader, leases, deadlineMs = DEADLINE_MS }) {
  const ready = secret.length >= 32 && Boolean(reader) && Boolean(leases);
  const authorized = supplied => {
    const a = Buffer.from(typeof supplied === 'string' ? supplied : '');
    const b = Buffer.from('Bearer ' + secret);
    return secret.length >= 32 && a.length === b.length && timingSafeEqual(a, b);
  };
  return async function handle(request) {
    const url = new URL(request.url), path = url.pathname + url.search;
    if (request.method === 'GET' && path === '/healthz') return respond(ready ? 200 : 503, { service: 'oron-social-media', ready });
    if (request.method !== 'POST' || path !== '/v1/read') return respond(404, { error: 'route' });
    if (!authorized(request.headers.get('authorization'))) return respond(401, { error: 'auth' });
    if (!ready) return respond(503, { error: 'unavailable' });
    let release;
    try { release = await leases.acquire(); } catch { return respond(503, { error: 'unavailable' }); }
    if (!release) return respond(429, { error: 'busy' });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(deadlineMs)]);
    try {
      const data = await boundedText(request, REQUEST_BYTES);
      if (data === null) return respond(413, { error: 'size' });
      let target;
      try { target = reader.parseTarget(JSON.parse(data).url); } catch { /* Invalid input. */ }
      if (!target) return respond(400, { error: 'link' });
      const output = await reader.evidence(target, signal);
      return respond(200, output);
    } catch { return respond(502, { error: 'source-unavailable' }); }
    finally { await release().catch(() => {}); }
  };
}
