// Large export responses under a host response cap (docs/vercel-runtime/ATTACHMENTS.md).
// Real HTTP against the application routes with the Vercel composition, fixture stores and synthetic sources.
// The server in front refuses a buffered response over the Vercel Functions cap, as that host does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';
import { SignJWT } from 'jose';

const requestHeaders = new AsyncLocalStorage<Headers>();
(globalThis as unknown as { __oronExportHeaders: AsyncLocalStorage<Headers> }).__oronExportHeaders = requestHeaders;
const composition = new URL('../lib/host/vercel/composition.ts', import.meta.url).href;
// The host kind is a live binding here so one process can check the Sites answer too.
const testHost = `data:text/javascript,export * from ${JSON.stringify(composition)};export let HOST_KIND='vercel';globalThis.__oronExportHost=kind=>{HOST_KIND=kind;};`;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: testHost, shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronExportHeaders.getStore()??new Headers();', shortCircuit: true };
  if (specifier === 'next/server') return { url: 'data:text/javascript,export const after=work=>{void work;};', shortCircuit: true };
  if (/^\.\/connector-(contract|errors)\.mjs$/.test(specifier)) return nextResolve(specifier.replace(/\.mjs$/, '.mts'), context);
  return nextResolve(specifier, context);
} });
const setHost = (kind: string) => (globalThis as unknown as { __oronExportHost: (kind: string) => void }).__oronExportHost(kind);

const SECRET = 'synthetic-preview-identity-secret-0123456789';
const OWNER = 'vercel-preview-synthetic:owner';
Object.assign(process.env, { VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_PREVIEW_IDENTITY_SECRET: SECRET });
const issuedAt = Math.floor(Date.now() / 1000);
const cookie = `__Host-oron-preview-session=${await new SignJWT({ email: 'owner@oron-preview.invalid' }).setProtectedHeader({ alg: 'HS256' }).setSubject(OWNER)
  .setIssuer('oron-vercel-preview').setAudience('oron-vercel-preview-session').setIssuedAt(issuedAt).setExpirationTime(issuedAt + 600).sign(new TextEncoder().encode(SECRET))}`;

const api = await import('../app/api/[...path]/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const routes: Record<string, Record<string, (request: Request) => Promise<Response>>> = {
  '/api/export': await import('../app/api/export/route') as never,
  '/api/wiki/export': await import('../app/api/wiki/export/route') as never,
};
const limits = await import('../lib/host/request-limits');
const { STREAM_CHUNK_BYTES, streamed } = await import('../lib/host/response-stream');
const store = await import('../lib/oron/store');

let direct = false;
const largest: Record<string, number> = {};
const server = createServer(async (incoming, outgoing) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === 'string') headers.set(name, value);
  const path = incoming.url!.split('?')[0];
  const handlers = !direct && routes[path] ? routes[path] : api;
  const response = await requestHeaders.run(headers, () => handlers[incoming.method!](new Request(origin + incoming.url, { method: incoming.method, headers })));
  if (handlers === api || !response.body) {
    // The existing handler answers with one complete body: the host refuses it whole when it is over the cap.
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES) { outgoing.writeHead(500, { 'content-type': 'text/plain' }).end('FUNCTION_RESPONSE_PAYLOAD_TOO_LARGE'); return; }
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(body); return;
  }
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  const reader = response.body.getReader(); largest[path] = 0;
  for (;;) { const next = await reader.read(); if (next.done) break; largest[path] = Math.max(largest[path], next.value.byteLength); outgoing.write(next.value); }
  outgoing.end();
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });
const get = (path: string, signedIn = true) => fetch(origin + path, { headers: signedIn ? { cookie } : {} });
assert.equal((await fetch(`${origin}/api/conversations`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}' })).status, 201);
for (let index = 0; index < 100; index += 1) {
  const line = `Synthetic source ${index} line with unicode é 漢 and "quotes".\n`;
  await store.put(OWNER, 'source', { title: `Synthetic source ${index}`, url: `https://example.invalid/${index}`, content: line.repeat(Math.floor(58_000 / line.length)), status: 'ready' });
}
for (let index = 0; index < 5; index += 1) await store.put(OWNER, 'memory', { title: `Synthetic memory ${index}`, content: 'Synthetic memory text.' });

for (const path of ['/api/export', '/api/wiki/export']) {
  test(`${path}: over the response cap it is refused buffered and arrives whole when streamed`, async () => {
    direct = true;
    const refused = await get(path);
    assert.equal(refused.status, 500, 'the original buffered answer does not pass the cap');
    assert.equal(await refused.text(), 'FUNCTION_RESPONSE_PAYLOAD_TOO_LARGE');
    // The reference bytes: the existing handler, called without the cap.
    const headers = new Headers({ cookie });
    const reference = await requestHeaders.run(headers, () => api.GET(new Request(origin + path, { headers })));
    const expected = Buffer.from(await reference.arrayBuffer());
    assert.ok(expected.length > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES);
    direct = false;
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-length'), null);
    for (const name of ['content-type', 'content-disposition', 'cache-control', 'x-content-type-options']) assert.equal(response.headers.get(name), reference.headers.get(name), name);
    const body = Buffer.from(await response.arrayBuffer());
    const strip = (bytes: Buffer) => path === '/api/export' ? bytes.toString().replace(/^Exported .*$/m, 'Exported') : bytes.toString();
    assert.equal(strip(body), strip(expected), 'the same content');
    assert.equal(body.length, expected.length);
    assert.ok(largest[path] > 0 && largest[path] <= STREAM_CHUNK_BYTES, 'sent in bounded chunks');
    if (path === '/api/wiki/export') assert.equal((JSON.parse(body.toString()) as { files: unknown[] }).files.length > 100, true);
  });
  test(`${path}: identity is still required and a refusal is not streamed`, async () => {
    direct = false;
    const response = await get(path, false);
    assert.equal(response.status, 401);
    assert.ok((await response.text()).length < 1000);
  });
  test(`${path}: on Sites the handler's response is returned unchanged`, async t => {
    setHost('sites'); t.after(() => setHost('vercel'));
    const headers = new Headers({ cookie });
    const response = await requestHeaders.run(headers, () => routes[path].GET(new Request(origin + path, { headers })));
    assert.equal(response.status, 200);
    const reader = response.body!.getReader(); let total = 0, biggest = 0;
    for (;;) { const next = await reader.read(); if (next.done) break; total += next.value.byteLength; biggest = Math.max(biggest, next.value.byteLength); }
    assert.ok(total > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES);
    assert.ok(biggest > STREAM_CHUNK_BYTES, 'the complete body, not re-chunked');
  });
}

test('streamed: bytes, status and headers are kept, a departed reader stops the stream, an empty body is unchanged', async () => {
  const bytes = new Uint8Array(STREAM_CHUNK_BYTES * 3 + 7).map((_, index) => index % 251);
  const response = await streamed(new Response(bytes, { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), 'x-test': 'kept' } }));
  assert.deepEqual([response.status, response.headers.get('x-test'), response.headers.get('content-length')], [200, 'kept', null]);
  const reader = response.body!.getReader(), sizes: number[] = [], parts: Uint8Array[] = [];
  for (;;) { const next = await reader.read(); if (next.done) break; sizes.push(next.value.byteLength); parts.push(next.value); }
  assert.deepEqual(sizes, [STREAM_CHUNK_BYTES, STREAM_CHUNK_BYTES, STREAM_CHUNK_BYTES, 7]);
  assert.ok(Buffer.concat(parts).equals(Buffer.from(bytes)));
  // A source that arrives in pieces is forwarded as it is pulled, never collected first, and a reader that
  // leaves cancels it.
  let pulled = 0, cancelled = false;
  const source = new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(STREAM_CHUNK_BYTES + 10)); if (pulled === 50) controller.close(); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  const left = streamed(new Response(source));
  const partial = left.body!.getReader();
  assert.equal((await partial.read()).value!.byteLength, STREAM_CHUNK_BYTES);
  assert.equal((await partial.read()).value!.byteLength, 10);
  assert.ok(pulled <= 2, `the source was read only as far as needed (${pulled} of 50)`);
  await partial.cancel();
  assert.equal(cancelled, true);
  const empty = new Response(null, { status: 204 });
  assert.equal(await streamed(empty), empty);
});
