// The signed API of the existing service, unchanged on the wire, with one addition a single process never
// had: a signed POST is accepted once. The Railway service checks the signature and a five minute window
// only, so a captured request can be sent again inside that window. Here the signature itself is claimed in
// the store before the request reaches the service. GETs change nothing and are not claimed.
import { ComputerError } from '../../site/lib/oron/computer/contracts.ts';
import { MAX_SKEW_MS, verify } from '../../site/lib/oron/computer/wire.ts';

/** The Node server in front of the Railway service refuses a request over this many bytes. */
export const REQUEST_BYTES = 16_000;
const json = (status: number, data: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

async function bounded(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) return null;
      parts.push(value);
    }
  } finally { reader.cancel().catch(() => undefined); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return bytes;
}

export const REPLAY_WINDOW_MS = 2 * MAX_SKEW_MS;
export function onceOnly(options: { secret: string; service: (request: Request) => Promise<Response>; claimSignature: (signature: string) => Promise<boolean>; now?: () => number }) {
  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') return options.service(request);
    if (request.method !== 'POST') return options.service(request);
    const bytes = await bounded(request, REQUEST_BYTES);
    if (!bytes) return new Response(null, { status: 413 });
    const body = new TextDecoder().decode(bytes), signature = request.headers.get('x-oron-signature');
    try {
      // The same check the service makes. An unsigned or wrong request is answered by the service and claims nothing.
      await verify(options.secret, { timestamp: request.headers.get('x-oron-timestamp'), signature, method: request.method, path: url.pathname + url.search, body }, options.now?.());
      if (!await options.claimSignature(String(signature))) return json(401, { error: 'Unauthorized.', code: 'unauthenticated' });
    } catch (error) {
      if (!(error instanceof ComputerError)) return json(503, { error: 'The executor is unavailable.', code: 'unavailable' }, { 'retry-after': '5' });
    }
    return options.service(new Request(request.url, { method: 'POST', headers: request.headers, body }));
  };
}
