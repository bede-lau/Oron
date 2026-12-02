// Inbox image event under a host request cap (docs/vercel-runtime/ATTACHMENTS.md).
// Real HTTP: a server with the Vercel Functions body cap in front of the application routes, the Vercel
// composition with fixture stores and the cutover write fence on, the bridge's own request functions as the
// client, and synthetic images only. The model step is stubbed; no provider is called.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';
import { SignJWT } from 'jose';
import { eventRequest, serviceRequest } from '../scripts/personal-inbox-bridge/core.mjs';

const requestHeaders = new AsyncLocalStorage<Headers>();
(globalThis as unknown as { __oronInboxImageHeaders: AsyncLocalStorage<Headers> }).__oronInboxImageHeaders = requestHeaders;
const composition = new URL('../lib/host/vercel/composition.ts', import.meta.url).href;
// The preview composition has no private service access. The test host turns it on, as the private Site has it.
const testHost = `data:text/javascript,export * from ${JSON.stringify(composition)};import {env as base} from ${JSON.stringify(composition)};const extra={SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true',ORON_CUTOVER_FENCE:'synthetic'};export const env=new Proxy(base,{get:(t,n)=>n in extra?extra[n]:t[n],has:(t,n)=>n in extra||n in t,set:()=>false});`;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: testHost, shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronInboxImageHeaders.getStore()??new Headers();', shortCircuit: true };
  if (specifier === 'next/server') return { url: 'data:text/javascript,export const after=work=>{void work;};', shortCircuit: true };
  if (specifier === './inbox-generation' && context.parentURL?.endsWith('/lib/oron/inbox.ts')) return { url: 'data:text/javascript,export async function generateInboxDraft(){return {text:"Synthetic reply",needsInput:null,citations:[],evidence:[],connectionGuards:[],expiresAt:Date.now()+60000};}export async function verifyInboxCalendar(){return true;}', shortCircuit: true };
  if (/^\.\/connector-(contract|errors)\.mjs$/.test(specifier)) return nextResolve(specifier.replace(/\.mjs$/, '.mts'), context);
  return nextResolve(specifier, context);
} });

const SECRET = 'synthetic-preview-identity-secret-0123456789';
const OWNER = 'vercel-preview-synthetic:owner';
Object.assign(process.env, { VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_PREVIEW_IDENTITY_SECRET: SECRET });
const issuedAt = Math.floor(Date.now() / 1000);
const cookie = `__Host-oron-preview-session=${await new SignJWT({ email: 'owner@oron-preview.invalid' }).setProtectedHeader({ alg: 'HS256' }).setSubject(OWNER)
  .setIssuer('oron-vercel-preview').setAudience('oron-vercel-preview-session').setIssuedAt(issuedAt).setExpirationTime(issuedAt + 600).sign(new TextEncoder().encode(SECRET))}`;

const api = await import('../app/api/[...path]/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const imageEvent = await import('../app/api/service/inbox/image-event/route') as unknown as Record<string, (request: Request) => Promise<Response>> & { INBOX_IMAGE_EVENT_REQUEST_BYTES: number };
const limits = await import('../lib/host/request-limits');
const { ownerInbox, INBOX_IMAGE_LIMIT } = await import('../lib/oron/inbox');
const cutover = await import('../lib/host/cutover/admission');
const workers = await import('cloudflare:workers') as unknown as { env: { DB: D1Database; BUCKET: R2Bucket } };

const seen: Array<{ method: string; path: string; bytes: number; status: number }> = [];
let routeMissing = false;
const server = createServer(async (incoming, outgoing) => {
  const chunks: Buffer[] = []; let bytes = 0, refused = false;
  const refuse = () => { if (refused) return; refused = true; seen.push({ method: incoming.method!, path: incoming.url!, bytes, status: 413 }); outgoing.writeHead(413, { 'content-type': 'text/plain', connection: 'close' }).end('FUNCTION_PAYLOAD_TOO_LARGE'); incoming.resume(); };
  if (Number(incoming.headers['content-length']) > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES) refuse();
  for await (const chunk of incoming) { if (refused) continue; bytes += chunk.length; if (bytes > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES) refuse(); else chunks.push(chunk); }
  if (refused) return;
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === 'string') headers.set(name, value);
  const method = incoming.method!, body = method === 'GET' || !bytes ? undefined : Buffer.concat(chunks);
  const request = new Request(origin + incoming.url, { method, headers, body });
  // An older server has no image-event route: the catch-all answers it.
  const handlers = incoming.url === '/api/service/inbox/image-event' && !routeMissing ? imageEvent : api;
  const response = await requestHeaders.run(headers, () => handlers[method](request));
  seen.push({ method, path: incoming.url!, bytes, status: response.status });
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

// The bridge refuses a non-HTTPS origin. Its requests are rewritten to the local server; nothing else changes.
const SITE = 'https://oron.chatgpt.site';
const bridgeFetch = ((input: RequestInfo | URL, init?: RequestInit) => fetch(String(input).replace(SITE, origin), { ...init, redirect: 'manual' })) as typeof fetch;
const bridge = { origin: SITE, token: 'synthetic-service-token', fetchImpl: bridgeFetch };
const ownerFetch = (path: string, init: RequestInit = {}) => fetch(origin + path, { ...init, headers: { ...init.headers as Record<string, string>, cookie, ...(init.method && init.method !== 'GET' ? { origin } : {}) } });

const ACCOUNT = '447700900001@s.whatsapp.net', CONTACT = '447700900002@s.whatsapp.net';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function png(size: number, seed = 1) { const bytes = Buffer.alloc(size); for (let index = 0; index < size; index += 1) bytes[index] = (index * 31 + seed * 17) & 0xff; Buffer.from(PNG).copy(bytes); return bytes; }
// Link the owner (first owner request), then connect the bridge and turn drafts on.
assert.equal((await ownerFetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 201);
const connected = await serviceRequest({ ...bridge, endpoint: 'connect', body: { provider: 'whatsapp', accountId: ACCOUNT, sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } }) as { account: { generation: string } };
const generation = connected.account.generation;
await ownerInbox().configure(OWNER, true);
const event = (messageId: string, image?: Buffer, overrides: Record<string, unknown> = {}) => ({ provider: 'whatsapp', accountId: ACCOUNT, generation, chatId: CONTACT, senderId: CONTACT, messageId, receivedAt: Date.now(), chatType: 'private', incoming: true, isBot: false, text: 'Synthetic caption', ...(image ? { image: { mimeType: 'image/png', data: image.toString('base64'), name: `whatsapp-${messageId}` } } : {}), ...overrides });
const status = (promise: Promise<unknown>) => promise.then(() => 200, error => (error as { status?: number }).status);
const rawImageEvent = (fields: Array<[string, string | Blob]>, headers: Record<string, string> = {}) => { const form = new FormData(); for (const [name, value] of fields) form.append(name, value); return fetch(`${origin}/api/service/inbox/image-event`, { method: 'POST', headers, body: form }); };
const described = (item: ReturnType<typeof event>) => { const { data: _data, ...image } = (item as { image: { data: string } }).image; void _data; return JSON.stringify({ ...item, image }); };

test('a 4 MiB image: the JSON event is refused by the host cap, the image-event request fits and is accepted once', async () => {
  const bytes = png(INBOX_IMAGE_LIMIT), item = event('image-max', bytes);
  assert.ok(Buffer.byteLength(JSON.stringify(item)) > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES);
  assert.ok(imageEvent.INBOX_IMAGE_EVENT_REQUEST_BYTES < limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES);
  seen.length = 0;
  assert.equal(await status(serviceRequest({ ...bridge, endpoint: 'events', body: item })), 413, 'the original request shape does not pass the cap');
  const accepted = await eventRequest({ ...bridge, body: item }) as { accepted: boolean; id: string; status: string };
  assert.deepEqual([accepted.accepted, accepted.status], [true, 'queued']);
  const sent = seen.find(entry => entry.path === '/api/service/inbox/image-event')!;
  assert.equal(sent.status, 200);
  assert.ok(sent.bytes > INBOX_IMAGE_LIMIT && sent.bytes < limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES);
  // Read and download are unchanged: the owner sees the draft and gets the same bytes back.
  const list = await (await ownerFetch('/api/inbox')).json() as { drafts: Array<{ id: string; imageKey?: string; event: { image?: { mimeType: string; data: string; name: string } } }> };
  const draft = list.drafts.find(entry => entry.id === accepted.id)!;
  assert.deepEqual(draft.event.image, { mimeType: 'image/png', data: '', name: 'whatsapp-image-max' });
  const download = await ownerFetch(`/api/inbox/${accepted.id}/image`);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await download.arrayBuffer()).equals(bytes));
  // The same event again, in either shape, is the same draft.
  const again = await eventRequest({ ...bridge, body: item }) as { id: string };
  assert.equal(again.id, accepted.id);
  assert.equal((await workers.env.BUCKET.list({ prefix: 'inbox-images/' })).objects.length, 1);
  assert.deepEqual(await cutover.listAdmissions(workers.env.DB), [], 'every request released its admission');
});

test('both shapes are one event: a small image sent inline and as image-event has one identity and one stored image', async () => {
  const bytes = png(64 * 1024, 2), item = event('image-small', bytes);
  const inline = await serviceRequest({ ...bridge, endpoint: 'events', body: item }) as { id: string };
  const staged = await eventRequest({ ...bridge, body: item }) as { id: string };
  assert.equal(staged.id, inline.id);
  assert.ok(Buffer.from(await (await ownerFetch(`/api/inbox/${inline.id}/image`)).arrayBuffer()).equals(bytes));
  // An event without an image keeps the JSON request.
  seen.length = 0;
  await eventRequest({ ...bridge, body: event('text-only') });
  assert.deepEqual(seen.map(entry => entry.path), ['/api/service/inbox/events']);
});

test('a server without the route gets the original JSON request', async t => {
  routeMissing = true; t.after(() => { routeMissing = false; });
  seen.length = 0;
  const bytes = png(32 * 1024, 3);
  const accepted = await eventRequest({ ...bridge, body: event('image-fallback', bytes) }) as { accepted: boolean; id: string };
  assert.equal(accepted.accepted, true);
  assert.deepEqual(seen.map(entry => [entry.path, entry.status]), [['/api/service/inbox/image-event', 400], ['/api/service/inbox/events', 200]]);
  assert.ok(Buffer.from(await (await ownerFetch(`/api/inbox/${accepted.id}/image`)).arrayBuffer()).equals(bytes));
});

test('the image-event request is validated by the same rules as the JSON event', async () => {
  const bytes = png(8 * 1024, 4), item = event('image-negative', bytes), file = new Blob([bytes]);
  const count = async () => (await workers.env.BUCKET.list({ prefix: 'inbox-images/' })).objects.length, before = await count();
  const post = async (fields: Array<[string, string | Blob]>) => (await rawImageEvent(fields)).status;
  assert.equal(await post([['event', described(item)]]), 400, 'no image part');
  assert.equal(await post([['image', file]]), 400, 'no event');
  assert.equal(await post([['event', described(item)], ['image', file], ['image', file]]), 400, 'two images');
  assert.equal(await post([['event', described(item)], ['image', file], ['path', 'inbox-images/other']]), 400, 'an unknown field');
  assert.equal(await post([['event', JSON.stringify(item)], ['image', file]]), 400, 'inline data and an image part together');
  assert.equal(await post([['event', JSON.stringify(event('image-negative'))], ['image', file]]), 400, 'the event does not describe an image');
  assert.equal(await post([['event', 'not json'], ['image', file]]), 400);
  assert.equal(await post([['event', described(item)], ['image', new Blob([])]]), 400, 'an empty image');
  assert.equal(await post([['event', described(item)], ['image', new Blob([Buffer.from('not an image at all')])]]), 400, 'bytes that are not the stated format');
  assert.equal(await post([['event', described(event('image-negative', bytes, { image: { mimeType: 'image/gif', name: 'x' } }))], ['image', file]]), 400, 'an unsupported type');
  assert.equal(await post([['event', described(event('image-negative', bytes, { generation: 'stale' }))], ['image', file]]), 403, 'a bridge that is no longer connected');
  assert.equal(await post([['event', described(event('image-negative', bytes, { provider: 'telegram' }))], ['image', file]]), 400, 'only the WhatsApp bridge');
  assert.equal(await post([['event', described(item)], ['image', new Blob([png(INBOX_IMAGE_LIMIT + 1, 5)])]]), 413, 'an image over 4 MiB');
  assert.equal(await post([['event', JSON.stringify({ ...JSON.parse(described(item)), text: 'x'.repeat(20_001) })], ['image', file]]), 413, 'an event over its bound');
  assert.equal((await fetch(`${origin}/api/service/inbox/image-event`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(item) })).status, 415);
  assert.equal(await count(), before, 'nothing was stored by a refused request');
  // A refusal by the route itself is final: the bridge does not send the same event again as JSON.
  seen.length = 0;
  assert.equal(await status(eventRequest({ ...bridge, body: event('image-negative', bytes, { generation: 'stale' }) })), 403);
  assert.equal(await status(eventRequest({ ...bridge, body: { ...item, image: { mimeType: 'image/gif', name: 'x', data: bytes.toString('base64') } } })), 400);
  assert.deepEqual(seen.map(entry => entry.path), ['/api/service/inbox/image-event', '/api/service/inbox/image-event']);
});

test('a frozen source refuses the event before anything is stored, and accepts it after the thaw', async () => {
  const db = workers.env.DB, bytes = png(16 * 1024, 6), item = event('image-frozen', bytes);
  const count = async () => (await workers.env.BUCKET.list({ prefix: 'inbox-images/' })).objects.length, before = await count();
  const freeze = await cutover.beginFreeze(db, { now: Date.now(), drainMs: 60_000 });
  try {
    const response = await rawImageEvent([['event', described(item)], ['image', new Blob([bytes])]]);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '30');
    assert.equal(await count(), before);
  } finally { await cutover.thaw(db, freeze); }
  const accepted = await eventRequest({ ...bridge, body: item }) as { accepted: boolean };
  assert.equal(accepted.accepted, true);
  assert.equal(await count(), before + 1);
});
