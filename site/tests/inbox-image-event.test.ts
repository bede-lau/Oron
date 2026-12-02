// Inbox bridge on the Vercel host: the signed ingress and the image event under a host request cap
// (docs/vercel-runtime/ATTACHMENTS.md).
// Real HTTP: a server with the Vercel Functions body cap in front of the application routes, the Vercel
// composition with fixture stores and the cutover write fence on, the bridge's own request functions as the
// client, and synthetic images only. The model step is stubbed; no provider is called.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';
import { SignJWT } from 'jose';
import { eventRequest, serviceRequest, signInboxReceipt, signInboxRequest } from '../scripts/personal-inbox-bridge/core.mjs';

// The bridge and the browser in this file are other machines. This process is also the host, whose outbound fence
// wraps the global `fetch` once it is on (lib/host/cutover/runtime.ts); a client request must not be taken for one
// of the host's own provider calls, so every client call here uses the dispatch as it was before any fence.
const fetch = globalThis.fetch.bind(globalThis);
const requestHeaders = new AsyncLocalStorage<Headers>();
(globalThis as unknown as { __oronInboxImageHeaders: AsyncLocalStorage<Headers> }).__oronInboxImageHeaders = requestHeaders;
const composition = new URL('../lib/host/vercel/composition.ts', import.meta.url).href;
// The private-Site flags are passed through on purpose: on the Vercel host they must not open the inbox.
// The host kind is a live binding so one process can check the Sites path too.
const testHost = `data:text/javascript,export * from ${JSON.stringify(composition)};import {env as base} from ${JSON.stringify(composition)};const extra={SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true',ORON_CUTOVER_FENCE:'synthetic'};export let HOST_KIND='vercel';globalThis.__oronInboxHost=kind=>{HOST_KIND=kind;};export const env=new Proxy(base,{get:(t,n)=>n in extra?extra[n]:t[n],has:(t,n)=>n in extra||n in t,set:()=>false});`;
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
const INGRESS_SECRET = 'synthetic-inbox-ingress-secret-0123456789abcdef', SITE = 'https://oron-preview.invalid';
const INGRESS_ENV = { ORON_INBOX_INGRESS: 'signed', ORON_INBOX_INGRESS_SECRET: INGRESS_SECRET, ORON_INBOX_INGRESS_OWNER: OWNER, SITE_ORIGIN: SITE };
Object.assign(process.env, { VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_PREVIEW_IDENTITY_SECRET: SECRET, ...INGRESS_ENV });
const setHost = (kind: string) => (globalThis as unknown as { __oronInboxHost: (kind: string) => void }).__oronInboxHost(kind);
const issuedAt = Math.floor(Date.now() / 1000);
const cookie = `__Host-oron-preview-session=${await new SignJWT({ email: 'owner@oron-preview.invalid' }).setProtectedHeader({ alg: 'HS256' }).setSubject(OWNER)
  .setIssuer('oron-vercel-preview').setAudience('oron-vercel-preview-session').setIssuedAt(issuedAt).setExpirationTime(issuedAt + 600).sign(new TextEncoder().encode(SECRET))}`;

const api = await import('../app/api/[...path]/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const imageEvent = await import('../app/api/service/inbox/image-event/route') as unknown as Record<string, (request: Request) => Promise<Response>> & { INBOX_IMAGE_EVENT_REQUEST_BYTES: number };
const inboxRoute = await import('../app/api/service/inbox/[...operation]/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const limits = await import('../lib/host/request-limits');
const { ownerInbox, INBOX_IMAGE_LIMIT } = await import('../lib/oron/inbox');
const cutover = await import('../lib/host/cutover/admission');
const workers = await import('cloudflare:workers') as unknown as { env: { DB: D1Database; BUCKET: R2Bucket } };

const seen: Array<{ method: string; path: string; bytes: number; status: number }> = [];
let routeMissing = false;
let edgeHost = new URL(SITE).host;
const server = createServer(async (incoming, outgoing) => {
  const chunks: Buffer[] = []; let bytes = 0, refused = false;
  const refuse = () => { if (refused) return; refused = true; seen.push({ method: incoming.method!, path: incoming.url!, bytes, status: 413 }); outgoing.writeHead(413, { 'content-type': 'text/plain', connection: 'close' }).end('FUNCTION_PAYLOAD_TOO_LARGE'); incoming.resume(); };
  if (Number(incoming.headers['content-length']) > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES) refuse();
  for await (const chunk of incoming) { if (refused) continue; bytes += chunk.length; if (bytes > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES) refuse(); else chunks.push(chunk); }
  if (refused) return;
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === 'string') headers.set(name, value);
  const method = incoming.method!, body = method === 'GET' || !bytes ? undefined : Buffer.concat(chunks);
  // The platform edge: the function sees the Host the request was routed by. Forwarding headers a caller
  // adds pass through untouched, as they would for a caller that reaches the function.
  headers.set('host', edgeHost);
  const request = new Request(origin + incoming.url, { method, headers, body });
  // An older server has no image-event route: the catch-all answers it.
  const handlers = incoming.url === '/api/service/inbox/image-event' && !routeMissing ? imageEvent : incoming.url!.startsWith('/api/service/inbox/') ? inboxRoute : api;
  const response = await requestHeaders.run(headers, () => handlers[method](request));
  seen.push({ method, path: incoming.url!, bytes, status: response.status });
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

// The bridge refuses a non-HTTPS origin. Its requests are rewritten to the local server; nothing else changes.
const bridgeFetch = ((input: RequestInfo | URL, init?: RequestInit) => fetch(String(input).replace(SITE, origin), { ...init, redirect: 'manual' })) as typeof fetch;
const bridge = { origin: SITE, ingress: { secret: INGRESS_SECRET }, fetchImpl: bridgeFetch };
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
type Proof = { secret?: string; audience?: string; path?: string; operation?: string; timestamp?: string; nonce?: string };
/** One signed request, built here so each field of the proof can be altered. Returns the request for resending. */
function signedRequest(operation: string, contentType: string, body: Buffer, proof: Proof = {}) {
  const timestamp = proof.timestamp ?? String(Math.floor(Date.now() / 1000)), nonce = proof.nonce ?? crypto.randomUUID().replaceAll('-', '');
  const path = `/api/service/inbox/${operation}`;
  const signature = signInboxRequest({ secret: proof.secret ?? INGRESS_SECRET, audience: proof.audience ?? SITE, path: proof.path ?? path, operation: proof.operation ?? operation, timestamp, nonce, contentType, body });
  const headers = { 'content-type': contentType, authorization: `Oron-Inbox-HMAC-v1 ${signature}`, 'x-oron-timestamp': timestamp, 'x-oron-nonce': nonce };
  return { path, nonce, operation, headers, body, send: (changes: { path?: string; headers?: Record<string, string>; body?: Buffer } = {}) => fetch(origin + (changes.path ?? path), { method: 'POST', headers: changes.headers ?? headers, body: (changes.body ?? body) as unknown as BodyInit }) };
}
const signedJson = (operation: string, value: unknown, proof?: Proof) => signedRequest(operation, 'application/json', Buffer.from(JSON.stringify(value)), proof);
async function receiptValid(response: Response, sent: { operation: string; nonce: string }, body: Buffer) {
  return response.headers.get('x-oron-inbox-receipt') === signInboxReceipt({ secret: INGRESS_SECRET, operation: sent.operation, nonce: sent.nonce, status: response.status, body });
}
const imageEventRequest = async (fields: Array<[string, string | Blob]>) => { const form = new FormData(); for (const [name, value] of fields) form.append(name, value); const encoded = new Response(form); return signedRequest('image-event', encoded.headers.get('content-type')!, Buffer.from(await encoded.arrayBuffer())); };
const rawImageEvent = async (fields: Array<[string, string | Blob]>) => (await imageEventRequest(fields)).send();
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
  assert.deepEqual(seen.map(entry => [entry.path, entry.status]), [['/api/service/inbox/image-event', 404], ['/api/service/inbox/events', 200]]);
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
  assert.equal((await signedRequest('image-event', 'application/json', Buffer.from(JSON.stringify(item))).send()).status, 415);
  assert.equal(await count(), before, 'nothing was stored by a refused request');
  // A refusal by the route itself is final: the bridge does not send the same event again as JSON.
  seen.length = 0;
  assert.equal(await status(eventRequest({ ...bridge, body: event('image-negative', bytes, { generation: 'stale' }) })), 403);
  assert.equal(await status(eventRequest({ ...bridge, body: { ...item, image: { mimeType: 'image/gif', name: 'x', data: bytes.toString('base64') } } })), 400);
  assert.deepEqual(seen.map(entry => entry.path), ['/api/service/inbox/image-event', '/api/service/inbox/image-event']);
});

test('a frozen source refuses before the nonce or the event is consumed: the same proof is accepted after the thaw', async () => {
  const db = workers.env.DB, bytes = png(16 * 1024, 6), item = event('image-frozen', bytes);
  const count = async () => (await workers.env.BUCKET.list({ prefix: 'inbox-images/' })).objects.length, before = await count();
  const nonces = async () => (await db.prepare("SELECT COUNT(*) AS n FROM keys WHERE key>=? AND key<?").bind('inbox-ingress:nonce:', 'inbox-ingress:nonce:\uffff').first<{ n: number }>())!.n;
  const sent = await imageEventRequest([['event', described(item)], ['image', new Blob([bytes])]]);
  const noncesBefore = await nonces();
  const freeze = await cutover.beginFreeze(db, { now: Date.now(), drainMs: 60_000 });
  try {
    const response = await sent.send();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '30');
    assert.ok(await receiptValid(response, sent, Buffer.from(await response.arrayBuffer())), 'the refusal is receipted');
    assert.equal(await count(), before);
    assert.equal(await nonces(), noncesBefore, 'the nonce was not consumed');
    // The bridge keeps the event and reports the refusal.
    assert.equal(await status(eventRequest({ ...bridge, body: item })), 503);
  } finally { await cutover.thaw(db, freeze); }
  const accepted = await sent.send();
  assert.equal(accepted.status, 200, 'the proof refused by the freeze is still unused');
  assert.equal(await count(), before + 1);
  assert.equal((await sent.send()).status, 401, 'and is used once');
});

test('proofs: absent, bearer only, wrong, moved, expired and replayed requests are refused and change nothing', async () => {
  const db = workers.env.DB;
  const drafts = async () => (await ownerInbox().list(OWNER)).length, before = await drafts();
  // Intercept what the bridge itself sends.
  let captured: { url: string; init: RequestInit } | null = null as { url: string; init: RequestInit } | null;
  const intercept = (async (input: RequestInfo | URL, init?: RequestInit) => { captured = { url: String(input), init: init! }; return bridgeFetch(input, init); }) as typeof fetch;
  const first = await serviceRequest({ ...bridge, fetchImpl: intercept, endpoint: 'events', body: event('proof-1') }) as { accepted: boolean };
  assert.equal(first.accepted, true);
  const sentHeaders = captured!.init.headers as Record<string, string>;
  assert.deepEqual(Object.keys(sentHeaders).sort(), ['authorization', 'content-type', 'x-oron-nonce', 'x-oron-timestamp'], 'no Sites bearer is sent in signed mode');
  assert.equal(captured!.url, `${SITE}/api/service/inbox/events`);
  const resend = (headers: Record<string, string>, body = captured!.init.body as Buffer, path = '/api/service/inbox/events') => fetch(origin + path, { method: 'POST', headers, body: body as unknown as BodyInit });
  const refused = async (response: Response, label: string) => { assert.equal(response.status, 401, label); assert.equal(response.headers.get('x-oron-inbox-receipt'), null, `${label}: no receipt`); };
  // Replay of the exact intercepted request. The signature is valid, so this refusal is receipted.
  const replay = await resend(sentHeaders);
  assert.equal(replay.status, 401);
  assert.ok(await receiptValid(replay, { operation: 'events', nonce: sentHeaders['x-oron-nonce'] }, Buffer.from(await replay.arrayBuffer())));

  const body = Buffer.from(JSON.stringify(event('proof-2')));
  const fresh = () => signedRequest('events', 'application/json', body);
  const { authorization: _authorization, ...withoutProof } = fresh().headers; void _authorization;
  await refused(await resend(withoutProof, body), 'absent proof');
  await refused(await resend({ 'content-type': 'application/json', 'OAI-Sites-Authorization': 'Bearer synthetic-service-token' }, body), 'the Sites bearer, with the private-Site flags on');
  await refused(await resend({ ...fresh().headers, authorization: `Bearer ${INGRESS_SECRET}` }, body), 'the secret as a bearer');
  await refused(await signedRequest('events', 'application/json', body, { secret: 'another-synthetic-secret-0123456789abcdef' }).send(), 'wrong secret');
  await refused(await fresh().send({ body: Buffer.from(JSON.stringify(event('proof-3'))) }), 'another body');
  await refused(await fresh().send({ path: '/api/service/inbox/ack' }), 'moved to another operation');
  await refused(await signedRequest('events', 'application/json', body, { audience: 'https://other-deployment.invalid' }).send(), 'signed for another deployment');
  await refused(await signedRequest('events', 'application/json', body, { operation: 'ack' }).send(), 'operation and path disagree');
  const seconds = Math.floor(Date.now() / 1000);
  await refused(await signedRequest('events', 'application/json', body, { timestamp: String(seconds - 301) }).send(), 'expired');
  await refused(await signedRequest('events', 'application/json', body, { timestamp: String(seconds + 301) }).send(), 'from the future');
  await refused(await signedRequest('events', 'application/json', body, { nonce: 'short' }).send(), 'malformed nonce');
  const other = fresh(); await refused(await other.send({ headers: { ...other.headers, 'content-type': 'text/plain' } }), 'another content type');
  assert.equal(await drafts(), before + 1, 'only the first request was consumed');

  // One fresh proof sent five times at once is used once.
  const racing = fresh(), statuses = (await Promise.all(Array.from({ length: 5 }, () => racing.send()))).map(response => response.status).sort();
  assert.deepEqual(statuses, [200, 401, 401, 401, 401]);
  assert.equal(await drafts(), before + 2);

  // Operations outside the bridge's set, longer paths and other methods do not exist here.
  for (const path of ['/api/service/inbox/status', '/api/service/inbox/setup', '/api/service/inbox/events/extra', '/api/service/inbox/unknown']) {
    const operation = path.slice('/api/service/inbox/'.length);
    assert.equal((await signedRequest(operation, 'application/json', Buffer.from('{}')).send()).status, 404, path);
  }
  assert.equal((await fetch(`${origin}/api/service/inbox/events`)).status, 404);
  assert.deepEqual(await cutover.listAdmissions(db), []);
});

test('receipts: the bridge uses an answer only when its receipt verifies', async () => {
  const altered = (change: (response: Response, body: Buffer) => Response) => (async (input: RequestInfo | URL, init?: RequestInit) => { const response = await bridgeFetch(input, init); return change(response, Buffer.from(await response.arrayBuffer())); }) as typeof fetch;
  const outbox = { provider: 'whatsapp', accountId: ACCOUNT, generation };
  assert.ok(await serviceRequest({ ...bridge, endpoint: 'outbox', body: outbox }));
  const unreceipted = (promise: Promise<unknown>) => promise.then(() => 'accepted', error => (error as { unreceipted?: boolean }).unreceipted === true ? 'unreceipted' : 'other');
  assert.equal(await unreceipted(serviceRequest({ ...bridge, endpoint: 'outbox', body: outbox, fetchImpl: altered((response, body) => new Response(Buffer.from(body.toString().replace('{', '{ ')), { status: response.status, headers: response.headers })) })), 'unreceipted', 'altered body');
  assert.equal(await unreceipted(serviceRequest({ ...bridge, endpoint: 'outbox', body: outbox, fetchImpl: altered((response, body) => { const headers = new Headers(response.headers); headers.delete('x-oron-inbox-receipt'); return new Response(body as unknown as BodyInit, { status: response.status, headers }); }) })), 'unreceipted', 'no receipt');
  assert.equal(await unreceipted(serviceRequest({ ...bridge, endpoint: 'outbox', body: outbox, fetchImpl: altered((response, body) => new Response(body as unknown as BodyInit, { status: 200, headers: response.headers })) })), 'accepted');
  assert.equal(await unreceipted(serviceRequest({ ...bridge, endpoint: 'outbox', body: { ...outbox, generation: 'stale' }, fetchImpl: altered((response, body) => new Response(body as unknown as BodyInit, { status: 200, headers: response.headers })) })), 'unreceipted', 'a refusal presented as success');
  assert.equal(await unreceipted(serviceRequest({ ...bridge, endpoint: 'outbox', body: outbox, fetchImpl: (async () => Response.json({ items: [] })) as unknown as typeof fetch })), 'unreceipted', 'an answer from something that is not the ingress');
  // A receipt from one request does not verify for another.
  const a = signedJson('outbox', outbox), b = signedJson('outbox', outbox);
  const answer = await a.send(), bytes = Buffer.from(await answer.arrayBuffer());
  assert.ok(await receiptValid(answer, a, bytes));
  assert.equal(await receiptValid(answer, b, bytes), false);
});

test('default off: each missing or malformed setting refuses, and an http origin is not a setting', async t => {
  const body = Buffer.from(JSON.stringify(event('config-1')));
  t.after(() => { Object.assign(process.env, INGRESS_ENV); });
  for (const [name, value] of [['ORON_INBOX_INGRESS', undefined], ['ORON_INBOX_INGRESS', 'true'], ['ORON_INBOX_INGRESS_SECRET', undefined], ['ORON_INBOX_INGRESS_SECRET', 'short'], ['ORON_INBOX_INGRESS_OWNER', undefined], ['SITE_ORIGIN', undefined], ['SITE_ORIGIN', 'not a url']] as const) {
    Object.assign(process.env, INGRESS_ENV);
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
    const response = await signedRequest('events', 'application/json', body).send();
    assert.equal(response.status, 403, `${name}=${value}`);
    assert.equal(response.headers.get('x-oron-inbox-receipt'), null);
    const image = await rawImageEvent([['event', '{}'], ['image', new Blob([png(1024, 7)])]]);
    assert.equal(image.status, 403, `image-event with ${name}=${value}`);
  }
  Object.assign(process.env, INGRESS_ENV);
  // HTTPS is required of the configured origin.
  process.env.SITE_ORIGIN = SITE.replace('https:', 'http:');
  assert.equal((await signedRequest('events', 'application/json', body, { audience: process.env.SITE_ORIGIN }).send()).status, 403);
  Object.assign(process.env, INGRESS_ENV);
});

test('origin: a proof for the configured origin is refused on any other host before the body or nonce is used', async t => {
  const db = workers.env.DB, configured = new URL(SITE).host;
  t.after(() => { edgeHost = configured; });
  const nonces = async () => (await db.prepare("SELECT COUNT(*) AS n FROM keys WHERE key>=? AND key<?").bind('inbox-ingress:nonce:', 'inbox-ingress:nonce:\uffff').first<{ n: number }>())!.n;
  const before = (await ownerInbox().list(OWNER)).length, noncesBefore = await nonces();
  const sent = signedJson('events', event('origin-1'));
  for (const host of ['oron-alias.invalid', 'oron-preview-git-branch.invalid', `${configured}:8443`, `${configured}.evil.invalid`, `x.${configured}`, 'oron-preview.invalid@evil.invalid', '']) {
    edgeHost = host;
    // The caller claims the configured origin in every header it controls.
    const response = await sent.send({ headers: { ...sent.headers, 'x-forwarded-host': configured, 'x-forwarded-proto': 'https', forwarded: `host=${configured};proto=https`, origin: SITE } });
    assert.equal(response.status, 421, `host ${JSON.stringify(host)}`);
    assert.equal(response.headers.get('x-oron-inbox-receipt'), null);
    // Refused before the body is looked at: the same answer with no proof and an oversized-looking body.
    assert.equal((await fetch(`${origin}/api/service/inbox/events`, { method: 'POST', body: 'x'.repeat(100_000) })).status, 421);
    // A proof signed for the name actually reached is refused too: only the configured origin is served.
    assert.equal((await signedJson('events', event('origin-2'), { audience: `https://${host}` }).send()).status, 421);
    assert.equal((await rawImageEvent([['event', '{}'], ['image', new Blob([png(1024, 9)])]])).status, 421, 'image-event');
  }
  assert.equal(await nonces(), noncesBefore);
  assert.equal((await ownerInbox().list(OWNER)).length, before);
  // On the configured host, forwarding headers naming another origin change nothing, and the unused proof is accepted.
  edgeHost = configured.toUpperCase();
  const accepted = await sent.send({ headers: { ...sent.headers, 'x-forwarded-host': 'evil.invalid', 'x-forwarded-proto': 'http', forwarded: 'host=evil.invalid' } });
  assert.equal(accepted.status, 200);
  assert.equal((await ownerInbox().list(OWNER)).length, before + 1);
});

test('owner: the configured owner must be the owner of the attached store, checked before the nonce and dispatch', async t => {
  const db = workers.env.DB;
  const stored = await db.prepare("SELECT value,updated_at FROM keys WHERE key='owner'").first<{ value: string; updated_at: number }>();
  t.after(async () => { Object.assign(process.env, INGRESS_ENV); await db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(stored!.value, stored!.updated_at).run(); });
  const nonces = async () => (await db.prepare("SELECT COUNT(*) AS n FROM keys WHERE key>=? AND key<?").bind('inbox-ingress:nonce:', 'inbox-ingress:nonce:\uffff').first<{ n: number }>())!.n;
  const before = (await ownerInbox().list(OWNER)).length, noncesBefore = await nonces(), OTHER = 'vercel-preview-synthetic:other';
  const refused = async (label: string) => {
    for (const sent of [signedJson('events', event(`owner-${label}`)), await imageEventRequest([['event', described(event(`owner-image-${label}`, png(2048, 10)))], ['image', new Blob([png(2048, 10)])]])]) {
      const response = await sent.send();
      assert.equal(response.status, 409, label);
      assert.ok(await receiptValid(response, sent, Buffer.from(await response.arrayBuffer())), 'the bridge can tell this refusal is the server\'s');
    }
    assert.equal(await status(eventRequest({ ...bridge, body: event(`owner-bridge-${label}`) })), 409);
    assert.equal(await nonces(), noncesBefore, `${label}: no nonce claimed`);
    assert.equal((await ownerInbox().list(OWNER)).length, before, `${label}: nothing for the stored owner`);
    assert.equal((await ownerInbox().list(OTHER)).length, 0, `${label}: nothing for the other scope`);
  };
  // The store belongs to another account (a restored database of another owner, or a first visitor's link).
  await db.prepare("UPDATE keys SET value=? WHERE key='owner'").bind(OTHER).run();
  await refused('store owned by another account');
  // The enrollment names another account than the store's owner.
  await db.prepare("UPDATE keys SET value=? WHERE key='owner'").bind(stored!.value).run();
  process.env.ORON_INBOX_INGRESS_OWNER = OTHER;
  await refused('enrollment names another account');
  process.env.ORON_INBOX_INGRESS_OWNER = `${OWNER} `.trimEnd() + 'x';
  await refused('near miss');
  // A store with no owner at all (never restored) is refused, never linked.
  Object.assign(process.env, INGRESS_ENV);
  await db.prepare("DELETE FROM keys WHERE key='owner'").run();
  await refused('store without an owner');
  assert.equal(await db.prepare("SELECT value FROM keys WHERE key='owner'").first(), null, 'the ingress did not link an owner');
  // Matching again: accepted.
  await db.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner',?,?)").bind(stored!.value, stored!.updated_at).run();
  assert.equal(((await eventRequest({ ...bridge, body: event('owner-match') })) as { accepted: boolean }).accepted, true);
});

test('Sites keeps the edge bearer path: the same routes hand the request to the existing handler', async t => {
  setHost('sites'); t.after(() => setHost('vercel'));
  // On Sites the edge has already checked the bearer; the Worker sees an ordinary request and the private-Site flags.
  const headers = { 'content-type': 'application/json', 'OAI-Sites-Authorization': 'Bearer synthetic-service-token' };
  const inline = await fetch(`${origin}/api/service/inbox/events`, { method: 'POST', headers, body: JSON.stringify(event('sites-1')) });
  assert.equal(inline.status, 200);
  assert.equal(inline.headers.get('x-oron-inbox-receipt'), null);
  const bytes = png(8 * 1024, 8), form = new FormData();
  form.set('event', described(event('sites-2', bytes))); form.set('image', new Blob([bytes]), 'image');
  const image = await fetch(`${origin}/api/service/inbox/image-event`, { method: 'POST', headers: { 'OAI-Sites-Authorization': headers['OAI-Sites-Authorization'] }, body: form });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('x-oron-inbox-image-event'), '1');
  assert.equal(((await image.json()) as { accepted: boolean }).accepted, true);
  // A signed request is also just a request there: the proof is ignored, not required.
  assert.equal((await signedJson('events', event('sites-3')).send()).status, 200);
});
