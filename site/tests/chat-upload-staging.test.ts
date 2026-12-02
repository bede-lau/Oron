/**
 * Staged chat attachments on the Vercel host. The real route handlers run behind a real HTTP server that
 * refuses any request body over the Vercel Functions cap before the application sees it, and the real
 * browser client (app/oron-turn-client.ts) drives them with fetch. `cloudflare:workers` is the real Vercel
 * composition with the in-memory fixture stores. The model is a local stub: this is fixture evidence, not
 * a hosted or live-model result. Every identity, secret and file here is synthetic.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';
import { SignJWT } from 'jose';

const requestHeaders = new AsyncLocalStorage<Headers>();
(globalThis as unknown as { __oronStagingHeaders: AsyncLocalStorage<Headers> }).__oronStagingHeaders = requestHeaders;
const composition = new URL('../lib/host/vercel/composition.ts', import.meta.url).href;
// The preview composition exposes no model credential. The test host adds a synthetic one so a turn can
// reach the stubbed model and be saved, and turns the cutover write fence on (ORON_CUTOVER_FENCE, the freeze
// workstream's own switch) so every write here runs under its durable admission; nothing else changes.
const testHost = `data:text/javascript,export * from ${JSON.stringify(composition)};import {env as base} from ${JSON.stringify(composition)};const extra={OPENAI_API_KEY:'synthetic-model-key',MODEL_FIRST_ROUTER:'false',ORON_CUTOVER_FENCE:'synthetic'};export const env=new Proxy(base,{get:(t,n)=>n in extra?extra[n]:t[n],has:(t,n)=>n in extra||n in t,set:()=>false});`;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: testHost, shortCircuit: true };
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronStagingHeaders.getStore()??new Headers();', shortCircuit: true };
  if (specifier === 'next/server') return { url: 'data:text/javascript,export const after=work=>{void work;};', shortCircuit: true };
  if (/^\.\/connector-(contract|errors)\.mjs$/.test(specifier)) return nextResolve(specifier.replace(/\.mjs$/, '.mts'), context);
  return nextResolve(specifier, context);
} });

const SECRET = 'synthetic-preview-identity-secret-0123456789';
const OWNER = 'vercel-preview-synthetic:owner';
Object.assign(process.env, { VERCEL_ENV: 'preview', ORON_VERCEL_STORAGE: 'synthetic-fixture', ORON_PREVIEW_IDENTITY_SECRET: SECRET });
async function cookie(name = 'owner') {
  const issuedAt = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ email: `${name}@oron-preview.invalid` }).setProtectedHeader({ alg: 'HS256' }).setSubject(`vercel-preview-synthetic:${name}`)
    .setIssuer('oron-vercel-preview').setAudience('oron-vercel-preview-session').setIssuedAt(issuedAt).setExpirationTime(issuedAt + 600).sign(new TextEncoder().encode(SECRET));
  return `__Host-oron-preview-session=${token}`;
}

const api = await import('../app/api/[...path]/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const uploads = await import('../app/api/chat-uploads/[[...path]]/route') as unknown as Record<string, (request: Request) => Promise<Response>>;
const staging = await import('../lib/oron/chat-upload-staging');
const limits = await import('../lib/host/request-limits');
const types = await import('../lib/oron/attachment-types');
const { submitNativeTurn } = await import('../app/oron-turn-client');
const workers = await import('cloudflare:workers') as unknown as { env: { DB: D1Database; BUCKET: R2Bucket } };

// --- A real HTTP server with the host's request body cap in front of the application -----------------------
const seen: Array<{ method: string; path: string; bytes: number; status: number }> = [];
const server = createServer(async (incoming, outgoing) => {
  const chunks: Buffer[] = []; let bytes = 0, refused = false;
  const refuse = () => { if (refused) return; refused = true; seen.push({ method: incoming.method!, path: incoming.url!, bytes, status: 413 }); outgoing.writeHead(413, { 'content-type': 'text/plain', connection: 'close' }).end('FUNCTION_PAYLOAD_TOO_LARGE'); incoming.resume(); };
  if (Number(incoming.headers['content-length']) > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES) refuse();
  for await (const chunk of incoming) { if (refused) continue; bytes += chunk.length; if (bytes > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES) refuse(); else chunks.push(chunk); }
  if (refused) return;
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === 'string') headers.set(name, value);
  const method = incoming.method!, body = method === 'GET' || method === 'HEAD' || !bytes ? undefined : Buffer.concat(chunks);
  const request = new Request(origin + incoming.url, { method, headers, body });
  const handlers = incoming.url!.startsWith('/api/chat-uploads') ? uploads : api;
  const response = await requestHeaders.run(headers, () => handlers[method](request));
  seen.push({ method, path: incoming.url!, bytes, status: response.status });
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

const realFetch = globalThis.fetch;
const model = { calls: 0, files: 0, fail: 0 };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== 'api.openai.com') return realFetch(input, init);
  const body = String(init?.body || '');
  if (body.includes('classify_action_turn')) return Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', arguments: JSON.stringify({ intent: 'none', kind: null }) }], usage: {} });
  model.calls += 1;
  if (model.fail) { model.fail -= 1; return new Response('synthetic failure', { status: 500 }); }
  model.files = (body.match(/"type":"input_(image|file)"/g) || []).length + (body.match(/Attached text evidence/g) || []).length;
  return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ summary: 'Got the files', sections: [], sources: [], followUp: null }) }] }], usage: {} });
}) as typeof fetch;
test.after(() => { globalThis.fetch = realFetch; });

const ownerCookie = await cookie();
/** What the browser's same-origin fetch sends: the session cookie and the page origin. */
const browserFetch = (session = ownerCookie) => ((input: RequestInfo | URL, init: RequestInit = {}) => {
  const headers = new Headers(init.headers); headers.set('cookie', session); if (init.method && init.method !== 'GET') headers.set('origin', origin);
  return realFetch(origin + String(input), { ...init, headers });
}) as typeof fetch;
const http = browserFetch();
const jsonPost = (path: string, body: unknown, fetchImpl = http) => fetchImpl(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const MiB = 1024 * 1024;
const SIGNATURES: Record<string, number[]> = { 'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d], 'text/plain': [0x73, 0x79, 0x6e] };
function synthetic(name: string, type: string, size: number, seed = 1) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) bytes[index] = (index * 31 + seed * 17) & 0x7f | 0x20;
  bytes.set(SIGNATURES[type]);
  return { name, file: new File([bytes], name, { type }), bytes };
}
const sixMiB = () => [
  synthetic('scan.png', 'image/png', 4 * MiB, 1), synthetic('paper.pdf', 'application/pdf', MiB, 2), synthetic('notes.txt', 'text/plain', MiB / 2, 3),
  synthetic('chart.png', 'image/png', MiB / 4, 4), synthetic('appendix.pdf', 'application/pdf', MiB / 4, 5),
];
const manifest = (files: ReturnType<typeof synthetic>[]) => files.map(({ name, file }) => ({ name, type: file.type, size: file.size }));
const conversation = async () => (await (await jsonPost('/api/conversations', {})).json() as { id: string }).id;
const stagedKeys = async () => (await workers.env.BUCKET.list({ prefix: 'chat-upload-staging/' })).objects.map(object => object.key);
const sessions = async () => ((await workers.env.DB.prepare('SELECT id,data FROM records WHERE kind=?').bind(staging.CHAT_UPLOAD_KIND).all<{ id: string; data: string }>()).results || []).map(row => ({ id: row.id, ...JSON.parse(row.data) as { ref: string; expiresAt: number; privacyRevision: number; parts: unknown[] } }));
const open = async (requestId: string, conversationId: string, files: ReturnType<typeof synthetic>[], fetchImpl = http) => jsonPost('/api/chat-uploads', { requestId, conversationId, files: manifest(files) }, fetchImpl);
const part = (reference: string, index: number | string, file: File, fetchImpl = http) => { const body = new FormData(); body.set('file', file, 'ignored-client-name.bin'); return fetchImpl(`/api/chat-uploads/${reference}/${index}`, { method: 'POST', body }); };
const reset = async () => { for (const row of await sessions()) await staging.closeChatUpload(OWNER, row.ref); await staging.sweepChatUploads(OWNER); seen.length = 0; };

test('one staged file request always fits under the host cap, and this host stages', async () => {
  assert.ok(staging.MAX_CHAT_UPLOAD_PART_REQUEST_BYTES < limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES);
  assert.ok(types.MAX_CHAT_ATTACHMENT_TOTAL_BYTES > limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES, 'the combined limit is why staging exists');
  assert.equal(limits.chatUploadTransport(), 'staged');
  const answer = await (await http('/api/chat-uploads')).json();
  assert.deepEqual(answer, { transport: 'staged', maxFiles: 5, maxFileBytes: 4 * MiB, maxTotalBytes: 6 * MiB });
});

test('five files, 6 MiB combined: refused whole by the host cap, sent and acknowledged through staging, then replayed', async () => {
  await reset();
  const files = sixMiB(), conversationId = await conversation(), requestId = crypto.randomUUID();
  assert.equal(files.reduce((sum, item) => sum + item.file.size, 0), types.MAX_CHAT_ATTACHMENT_TOTAL_BYTES);
  // The request Sites accepts never reaches the application behind this host.
  const whole = new FormData(); whole.set('message', 'whole'); whole.set('conversationId', conversationId); whole.set('requestId', crypto.randomUUID());
  for (const item of files) whole.append('files', item.file, item.name);
  const refused = await http('/api/chat', { method: 'POST', body: whole }).catch(() => null);
  assert.ok(!refused || refused.status === 413);
  assert.deepEqual(seen.filter(entry => entry.path === '/api/chat').map(entry => entry.status), [413]);
  seen.length = 0; model.calls = 0; model.files = 0;

  const result = await submitNativeTurn({ requestId, text: 'Summarise these', web: false, files: files.map(({ file, name }) => ({ file, name })), privacyRevision: 0 }, conversationId, http) as unknown as { status: string; requestId: string; reply: string; attachments: Array<{ id: string; name: string; mimeType: string; size: number; url: string }> };
  assert.equal(result.status, 'succeeded');
  assert.equal(result.requestId, requestId);
  assert.match(JSON.stringify(result), /Got the files/);
  assert.deepEqual(result.attachments.map(({ name, mimeType, size }) => ({ name, mimeType, size })), files.map(({ name, file }) => ({ name, mimeType: file.type, size: file.size })));
  assert.equal(model.calls, 1);
  assert.equal(model.files, 5, 'all five files reached the model request');
  assert.ok(Math.max(...seen.map(entry => entry.bytes)) < limits.VERCEL_FUNCTION_BODY_LIMIT_BYTES);
  assert.deepEqual(seen.map(entry => `${entry.method} ${entry.path.replace(/[0-9a-f]{32}/, 'REF')} ${entry.status}`), ['GET /api/chat-uploads 200', 'POST /api/chat-uploads 201', 'POST /api/chat-uploads/REF/0 200', 'POST /api/chat-uploads/REF/1 200', 'POST /api/chat-uploads/REF/2 200', 'POST /api/chat-uploads/REF/3 200', 'POST /api/chat-uploads/REF/4 200', 'POST /api/chat-uploads/REF/send 200']);
  // The saved attachments are the uploaded bytes, in order, served by the existing private download route.
  for (const [index, attachment] of result.attachments.entries()) {
    assert.match(attachment.url, /^\/api\/attachments\/[0-9a-f-]{36}$/);
    const download = await http(attachment.url);
    assert.equal(download.status, 200);
    assert.deepEqual(new Uint8Array(await download.arrayBuffer()), files[index].bytes);
  }
  assert.deepEqual(await stagedKeys(), [], 'a saved answer removes the staged objects');
  assert.deepEqual(await sessions(), []);
  const thread = await (await http(`/api/conversations/${conversationId}`)).json() as { messages: Array<{ role: string; attachments?: unknown[] }> };
  assert.equal(thread.messages.filter(message => message.role === 'user').length, 1);

  // The same request ID sent again (a reconnect) replays the saved answer: no second model call or message.
  const again = await submitNativeTurn({ requestId, text: 'Summarise these', web: false, files: files.map(({ file, name }) => ({ file, name })), privacyRevision: 0 }, conversationId, http) as unknown as { replayed?: boolean; attachments: Array<{ id: string }> };
  assert.equal(again.replayed, true);
  assert.deepEqual(again.attachments.map(item => item.id), result.attachments.map(item => item.id));
  assert.equal(model.calls, 1);
  assert.deepEqual(await stagedKeys(), []);
  // The same key with different bytes is a different request, as on the multipart path.
  const changed = files.map(({ file, name }, index) => ({ name, file: index === 4 ? synthetic(name, file.type, file.size, 99).file : file }));
  await assert.rejects(submitNativeTurn({ requestId, text: 'Summarise these', web: false, files: changed, privacyRevision: 0 }, conversationId, http));
  assert.equal(model.calls, 1);
});

test('a failed turn keeps its staged files: Retry with the same request ID uploads nothing again', async () => {
  await reset();
  const files = [synthetic('a.png', 'image/png', 3 * MiB), synthetic('b.pdf', 'application/pdf', 2 * MiB)], conversationId = await conversation(), requestId = crypto.randomUUID();
  const request = { requestId, text: 'Read these', web: false, files: files.map(({ file, name }) => ({ file, name })), privacyRevision: 0 };
  model.fail = 5; model.calls = 0;
  await assert.rejects(submitNativeTurn(request, conversationId, http));
  model.fail = 0;
  assert.equal((await sessions()).length, 1, 'the session survives a turn that did not save');
  assert.equal((await stagedKeys()).length, 2);
  seen.length = 0;
  const result = await submitNativeTurn({ ...request, retry: true }, conversationId, http) as unknown as { status: string; attachments: unknown[] };
  assert.equal(result.status, 'succeeded');
  assert.equal(result.attachments.length, 2);
  assert.deepEqual(seen.map(entry => entry.path.replace(/[0-9a-f]{32}/, 'REF')), ['/api/chat-uploads', '/api/chat-uploads/REF/send'], 'resumed: no file was uploaded twice');
  assert.deepEqual(await stagedKeys(), []);
  // No attachment object of the failed attempt is left behind either.
  const stored = (await workers.env.BUCKET.list({ prefix: 'chat-attachments/' })).objects.filter(object => object.key.includes(encodeURIComponent(conversationId)));
  assert.equal(stored.length, 2);
});

test('selected sources, web flag and validation reach the unchanged chat handler', async () => {
  await reset();
  const files = [synthetic('a.txt', 'text/plain', 2048)], conversationId = await conversation(), requestId = crypto.randomUUID();
  const { reference } = await (await open(requestId, conversationId, files)).json() as { reference: string };
  assert.equal((await part(reference, 0, files[0].file)).status, 200);
  const invalid = await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: 'x', sourceIds: [7] });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json() as { error: string }).error, /valid source IDs/);
  const stale = await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: 'x', privacyRevision: 999 });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json() as { status: string }).status, 'privacy_changed');
  assert.equal((await sessions()).length, 1);
  const sent = await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId: crypto.randomUUID(), conversationId, message: 'x' });
  assert.equal(sent.status, 409, 'a reference is bound to its request ID');
});

test('identity, origin and transport framing are enforced on every staging request', async () => {
  await reset();
  const files = [synthetic('a.png', 'image/png', 4096)], conversationId = await conversation(), requestId = crypto.randomUUID();
  const { reference } = await (await open(requestId, conversationId, files)).json() as { reference: string };
  const anonymous = ((input: RequestInfo | URL, init: RequestInit = {}) => realFetch(origin + String(input), { ...init, headers: { ...(init.headers as Record<string, string>), 'oai-authenticated-user-id': OWNER, 'oai-authenticated-user-email': 'owner@oron-preview.invalid' } })) as typeof fetch;
  const other = browserFetch(await cookie('student-1'));
  for (const [name, client, expected] of [['no session, spoofed identity headers', anonymous, 401], ['another signed-in identity', other, 403]] as const) {
    assert.equal((await client('/api/chat-uploads')).status, expected, name);
    assert.equal((await open(crypto.randomUUID(), conversationId, files, client)).status, expected, name);
    assert.equal((await part(reference, 0, files[0].file, client)).status, expected, name);
    assert.equal((await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: 'x' }, client)).status, expected, name);
    assert.equal((await client(`/api/chat-uploads/${reference}`, { method: 'DELETE' })).status, expected, name);
  }
  // The record lookup is itself owner scoped: another owner's valid-looking call finds nothing.
  await assert.rejects(staging.storeChatUploadPart('another-owner', reference, '0', files[0].file), staging.ChatUploadGoneError);
  await assert.rejects(staging.readChatUpload('another-owner', reference, { requestId, conversationId }), staging.ChatUploadGoneError);
  assert.equal(await staging.closeChatUpload('another-owner', reference), false);
  const crossSite = await realFetch(`${origin}/api/chat-uploads`, { method: 'POST', headers: { cookie: ownerCookie, origin: 'https://attacker.example.test', 'content-type': 'application/json' }, body: JSON.stringify({ requestId, conversationId, files: manifest(files) }) });
  assert.equal(crossSite.status, 403);
  assert.equal((await http('/api/chat-uploads', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await http(`/api/chat-uploads/${reference}/0`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 415);
  assert.equal((await http(`/api/chat-uploads/${reference}/send`, { method: 'POST', body: new FormData() })).status, 415);
  assert.deepEqual((await sessions()).map(row => row.parts), [[null]], 'nothing was stored by a refused request');
  assert.deepEqual(await stagedKeys(), []);
});

test('the original limits are enforced when a session is opened', async () => {
  await reset();
  const conversationId = await conversation();
  const small = (count: number) => Array.from({ length: count }, (_, index) => synthetic(`f${index}.txt`, 'text/plain', 64, index));
  const cases: Array<[string, unknown, number, RegExp]> = [
    ['six files', { requestId: crypto.randomUUID(), conversationId, files: manifest(small(6)) }, 400, /up to 5 files/],
    ['one file over 4 MiB', { requestId: crypto.randomUUID(), conversationId, files: [{ name: 'big.png', type: 'image/png', size: 4 * MiB + 1 }] }, 400, /4 MB or smaller/],
    ['over 6 MiB combined', { requestId: crypto.randomUUID(), conversationId, files: [{ name: 'a.png', type: 'image/png', size: 4 * MiB }, { name: 'b.png', type: 'image/png', size: 2 * MiB + 1 }] }, 400, /together must be 6 MB/],
    ['unsupported type', { requestId: crypto.randomUUID(), conversationId, files: [{ name: 'run.exe', type: 'application/x-msdownload', size: 10 }] }, 400, /Use an image, PDF/],
    ['extension and type disagree', { requestId: crypto.randomUUID(), conversationId, files: [{ name: 'a.pdf', type: 'image/png', size: 10 }] }, 400, /Use an image, PDF/],
    ['empty file', { requestId: crypto.randomUUID(), conversationId, files: [{ name: 'a.txt', type: 'text/plain', size: 0 }] }, 400, /Empty files/],
    ['no files', { requestId: crypto.randomUUID(), conversationId, files: [] }, 400, /Choose the files/],
    ['client object path instead of a file', { requestId: crypto.randomUUID(), conversationId, files: [{ key: 'chat-attachments/x/y/z', url: 'https://blob.example.test/x' }] }, 400, /valid files/],
    ['bad request ID', { requestId: 'not-a-uuid', conversationId, files: manifest(small(1)) }, 400, /Invalid request ID/],
    ['no conversation', { requestId: crypto.randomUUID(), files: manifest(small(1)) }, 400, /Choose a conversation/],
  ];
  for (const [name, body, statusCode, message] of cases) {
    const response = await jsonPost('/api/chat-uploads', body);
    assert.equal(response.status, statusCode, name);
    assert.match((await response.json() as { error: string }).error, message, name);
  }
  assert.deepEqual(await sessions(), []);
});

test('a staged file must be the declared size and format; references and indexes are server issued', async () => {
  await reset();
  const files = [synthetic('a.png', 'image/png', 8192), synthetic('b.pdf', 'application/pdf', 4096)], conversationId = await conversation(), requestId = crypto.randomUUID();
  const opened = await (await open(requestId, conversationId, files)).json() as { reference: string; uploaded: boolean[] };
  assert.match(opened.reference, /^[0-9a-f]{32}$/);
  assert.deepEqual(opened.uploaded, [false, false]);
  const { reference } = opened;
  assert.equal((await part(reference, 0, synthetic('a.png', 'image/png', 8191).file)).status, 400, 'shorter than declared');
  assert.equal((await part(reference, 0, synthetic('a.png', 'image/png', 8193).file)).status, 400, 'longer than declared');
  assert.equal((await part(reference, 0, synthetic('a.pdf', 'application/pdf', 8192).file)).status, 400, 'bytes of another format');
  for (const index of ['2', '5', '-1', '00', '0x0', 'send%2F..']) assert.ok([400, 404, 410].includes((await part(reference, index, files[0].file)).status), `index ${index}`);
  for (const forged of ['0'.repeat(32), reference.toUpperCase(), `${reference}x`, '..%2F..%2Fchat-attachments', encodeURIComponent(`chat-upload-staging/${encodeURIComponent(OWNER)}/${reference}`)]) {
    const response = await part(forged, 0, files[0].file);
    assert.equal(response.status, 410, forged);
    assert.equal((await response.json() as { status: string }).status, 'staging_expired');
  }
  const oversized = new FormData(); oversized.set('file', new File([new Uint8Array(4 * MiB + 128 * 1024)], 'a.png', { type: 'image/png' }));
  assert.equal((await http(`/api/chat-uploads/${reference}/0`, { method: 'POST', body: oversized })).status, 413, 'the application bound, below the host cap');
  const two = new FormData(); two.append('file', files[0].file); two.append('file', files[0].file);
  assert.equal((await http(`/api/chat-uploads/${reference}/0`, { method: 'POST', body: two })).status, 400);
  assert.deepEqual(await stagedKeys(), [], 'no refused upload left an object');

  const incomplete = await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: 'x' });
  assert.equal(incomplete.status, 409);
  assert.equal((await part(reference, 0, files[0].file)).status, 200);
  assert.deepEqual((await (await part(reference, 0, files[0].file)).json() as { uploaded: boolean[] }).uploaded, [true, false], 'the same bytes again are accepted once');
  assert.equal((await part(reference, 0, synthetic('a.png', 'image/png', 8192, 9).file)).status, 409, 'different bytes cannot replace a stored file');
  assert.equal((await stagedKeys()).length, 1);
  // The same request ID resumes; a different file list or conversation under it is refused.
  assert.deepEqual(await (await open(requestId, conversationId, files)).json(), { ...opened, uploaded: [true, false] });
  assert.equal((await open(requestId, conversationId, [files[1], files[0]])).status, 409);
  assert.equal((await open(requestId, await conversation(), files)).status, 409);
  assert.equal((await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId: 'another-conversation', message: 'x' })).status, 409);

  // Stored bytes that no longer match their recorded digest are never sent.
  assert.equal((await part(reference, 1, files[1].file)).status, 200);
  const key = (await stagedKeys()).find(item => item.includes('/1-'))!;
  await workers.env.BUCKET.put(key, synthetic('b.pdf', 'application/pdf', 4096, 77).bytes);
  model.calls = 0;
  const tampered = await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: 'x' });
  assert.equal(tampered.status, 410);
  assert.equal(model.calls, 0);
});

test('concurrent uploads and sends: one stored file per slot, one model call, one saved message', async () => {
  await reset();
  const files = [synthetic('a.png', 'image/png', MiB), synthetic('b.png', 'image/png', MiB)], conversationId = await conversation(), requestId = crypto.randomUUID();
  const [first, second] = await Promise.all([open(requestId, conversationId, files), open(requestId, conversationId, files)]);
  const reference = (await first.json() as { reference: string }).reference;
  assert.equal((await second.json() as { reference: string }).reference, reference, 'one session per request ID');
  assert.equal((await sessions()).length, 1);
  const rivals = await Promise.all([1, 2, 3, 4].map(seed => part(reference, 0, synthetic('a.png', 'image/png', MiB, seed).file)));
  assert.deepEqual(rivals.map(response => response.status).sort(), [200, 409, 409, 409]);
  const both = await Promise.all([part(reference, 1, files[1].file), part(reference, 1, files[1].file)]);
  assert.deepEqual(both.map(response => response.status), [200, 200]);
  assert.equal((await stagedKeys()).length, 2, 'losing uploads left no object');
  model.calls = 0;
  const body = { requestId, conversationId, message: 'Compare' };
  const responses = await Promise.all([jsonPost(`/api/chat-uploads/${reference}/send`, body), jsonPost(`/api/chat-uploads/${reference}/send`, body), jsonPost(`/api/chat-uploads/${reference}/send`, body)]);
  const statuses = responses.map(response => response.status).sort();
  assert.ok(statuses.includes(200), String(statuses));
  assert.ok(statuses.every(code => [200, 202, 410].includes(code)), String(statuses));
  assert.equal(model.calls, 1);
  const thread = await (await http(`/api/conversations/${conversationId}`)).json() as { messages: Array<{ role: string }> };
  assert.equal(thread.messages.filter(message => message.role === 'user').length, 1);
  assert.deepEqual(await stagedKeys(), []);
  assert.equal((await jsonPost(`/api/chat-uploads/${reference}/send`, body)).status, 410, 'a used reference is gone');
});

test('expiry, the abandoned-upload bound, discard and reconciliation', async () => {
  await reset();
  const conversationId = await conversation(), files = [synthetic('a.png', 'image/png', 2048)];
  const now = Date.now();
  // Bound: an owner holds at most MAX_CHAT_UPLOAD_SESSIONS unexpired sessions.
  const held: string[] = [];
  for (let index = 0; index < staging.MAX_CHAT_UPLOAD_SESSIONS; index += 1) held.push((await staging.openChatUpload(OWNER, { requestId: crypto.randomUUID(), conversationId, files: manifest(files) }, now - 100 + index)).reference);
  const over = await open(crypto.randomUUID(), conversationId, files);
  assert.equal(over.status, 429);
  assert.equal((await sessions()).length, staging.MAX_CHAT_UPLOAD_SESSIONS);
  // Discard frees a slot at once and removes its object.
  assert.equal((await part(held[0], 0, files[0].file)).status, 200);
  assert.deepEqual(await (await http(`/api/chat-uploads/${held[0]}`, { method: 'DELETE' })).json(), { ok: true });
  assert.deepEqual(await stagedKeys(), []);
  assert.equal((await part(held[0], 0, files[0].file)).status, 410);
  const requestId = crypto.randomUUID();
  const fresh = await (await open(requestId, conversationId, files)).json() as { reference: string; expiresAt: number };
  assert.ok(fresh.expiresAt - Date.now() <= staging.CHAT_UPLOAD_TTL_MS && fresh.expiresAt > Date.now());
  assert.equal((await part(fresh.reference, 0, files[0].file)).status, 200);

  // Expiry: nothing can be stored or read after it, and the next staging request removes rows and objects.
  const later = fresh.expiresAt + 1;
  await assert.rejects(staging.storeChatUploadPart(OWNER, fresh.reference, '0', files[0].file, later), staging.ChatUploadGoneError);
  await assert.rejects(staging.readChatUpload(OWNER, fresh.reference, { requestId, conversationId }, later), staging.ChatUploadGoneError);
  // A crash between an object write and its record: an object under this owner with no session.
  const orphan = `chat-upload-staging/${encodeURIComponent(OWNER)}/${'f'.repeat(32)}/0-${'a'.repeat(64)}`;
  await workers.env.BUCKET.put(orphan, new Uint8Array([1]));
  const foreign = `chat-upload-staging/${encodeURIComponent('another-owner')}/${'e'.repeat(32)}/0-${'a'.repeat(64)}`;
  await workers.env.BUCKET.put(foreign, new Uint8Array([1]));
  for (let pass = 0; pass < 3; pass += 1) await staging.sweepChatUploads(OWNER, later);
  assert.deepEqual(await sessions(), []);
  assert.deepEqual(await stagedKeys(), [foreign], 'only this owner’s objects are reconciled');
  await workers.env.BUCKET.delete(foreign);
  // The same request ID after expiry is staged again from nothing, under a new reference.
  const restaged = await (await open(requestId, conversationId, files)).json() as { reference: string; uploaded: boolean[] };
  assert.notEqual(restaged.reference, fresh.reference);
  assert.deepEqual(restaged.uploaded, [false]);
});

test('a failed object delete keeps the expired session as the record, and a later sweep finishes it', async () => {
  await reset();
  const conversationId = await conversation(), files = [synthetic('a.png', 'image/png', 2048)], requestId = crypto.randomUUID();
  const { reference } = await (await open(requestId, conversationId, files)).json() as { reference: string };
  assert.equal((await part(reference, 0, files[0].file)).status, 200);
  const bucket = workers.env.BUCKET as unknown as { delete: (keys: string | string[]) => Promise<void> }, remove = bucket.delete;
  bucket.delete = async () => { throw new Error('synthetic object store outage'); };
  try { assert.equal(await staging.closeChatUpload(OWNER, reference), true); } finally { bucket.delete = remove; }
  const [row] = await sessions();
  assert.equal(row.expiresAt, 0, 'unusable at once');
  assert.equal((await stagedKeys()).length, 1);
  assert.equal((await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: 'x' })).status, 410);
  // The client's automatic restage for the same request reuses the row only after its teardown completes.
  const again = await (await open(requestId, conversationId, files)).json() as { reference: string };
  assert.notEqual(again.reference, reference);
  assert.deepEqual(await stagedKeys(), []);
});

test('the client stages again once when its session ends mid-upload, and gives up after a second loss', async () => {
  await reset();
  const files = [synthetic('a.png', 'image/png', MiB), synthetic('b.pdf', 'application/pdf', MiB)], conversationId = await conversation();
  const request = () => ({ requestId: crypto.randomUUID(), text: 'Read these', web: false, files: files.map(({ file, name }) => ({ file, name })), privacyRevision: 0 });
  // The session is closed (as an expiry or a discard in another tab would) just before chosen requests arrive.
  const losing = (shouldLose: (path: string, count: number) => boolean) => { let count = 0; return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (/^\/api\/chat-uploads\/[0-9a-f]{32}\//.test(path) && shouldLose(path, count += 1)) await staging.closeChatUpload(OWNER, path.split('/')[3]);
    return http(input, init);
  }) as typeof fetch; };
  model.calls = 0; seen.length = 0;
  const result = await submitNativeTurn(request(), conversationId, losing((path, count) => count === 2)) as unknown as { status: string; attachments: unknown[] };
  assert.equal(result.status, 'succeeded');
  assert.equal(result.attachments.length, 2);
  assert.equal(model.calls, 1);
  assert.equal(seen.filter(entry => entry.status === 410).length, 1);
  assert.equal(seen.filter(entry => entry.path === '/api/chat-uploads' && entry.method === 'POST').length, 2, 'staged twice');
  assert.deepEqual(await stagedKeys(), []);
  await assert.rejects(submitNativeTurn(request(), conversationId, losing(path => path.endsWith('/send'))), (error: Error & { code?: string }) => error.code === 'attempt_unclassified');
  assert.equal(model.calls, 1, 'nothing was sent without its files');
  assert.deepEqual(await stagedKeys(), []);
  assert.deepEqual(await sessions(), []);
});

// --- Review fixes: atomic admission, generation binding ------------------------------------------------------
type Statement = { bind: (...values: unknown[]) => Statement; run: () => Promise<unknown>; first: () => Promise<unknown>; all: () => Promise<unknown> };
/** Runs `action` once, just before or just after the first statement matching `sql` executes: a controlled interleaving. */
function interleave(t: { after: (fn: () => void) => void }, sql: RegExp, when: 'before' | 'after', action: () => Promise<unknown>) {
  const database = workers.env.DB as unknown as { prepare: (text: string) => Statement }, original = database.prepare;
  let armed = true;
  const wrap = (statement: Statement): Statement => new Proxy(statement, { get(target, name) {
    if (name === 'bind') return (...values: unknown[]) => wrap(target.bind(...values));
    if (name === 'run' || name === 'first' || name === 'all') return async () => {
      const mine = armed; armed = false;
      if (mine && when === 'before') await action();
      const result = await target[name]();
      if (mine && when === 'after') await action();
      return result;
    };
    return Reflect.get(target, name);
  } });
  database.prepare = (text: string) => { const statement = original.call(database, text); return armed && sql.test(text) ? wrap(statement) : statement; };
  const restore = () => { database.prepare = original; };
  t.after(restore);
  return restore;
}
const ADMISSION = /INSERT OR IGNORE INTO records[\s\S]*SELECT COUNT\(\*\)/;
const revision = async () => (await (await http('/api/privacy-revision')).json() as { privacyRevision: number }).privacyRevision;
const openDirect = (requestId: string, conversationId: string, files: ReturnType<typeof synthetic>[], now: number) => staging.openChatUpload(OWNER, { requestId, conversationId, files: manifest(files) }, now).then(value => value.reference, error => (error as { status?: number }).status ?? 500);

test('the session cap is part of the admission insert: no interleaving admits a seventh, and no admitted session is evicted', async t => {
  await reset();
  const conversationId = await conversation(), files = [synthetic('a.png', 'image/png', 1024)], now = Date.now();
  // Six rivals run to completion, at the same timestamp, between one request's insert and its read-back.
  let rivals: Array<string | number> = [];
  const restore = interleave(t, ADMISSION, 'after', async () => { rivals = await Promise.all(Array.from({ length: 6 }, () => openDirect(crypto.randomUUID(), conversationId, files, now))); });
  const first = await openDirect(crypto.randomUUID(), conversationId, files, now);
  restore();
  assert.equal(typeof first, 'string', 'the request that inserted first keeps its session');
  assert.equal(rivals.filter(value => typeof value === 'string').length, 5);
  assert.deepEqual(rivals.filter(value => typeof value !== 'string'), [429]);
  assert.equal((await sessions()).length, staging.MAX_CHAT_UPLOAD_SESSIONS);
  // Every caller that was told it has a session can still use it.
  for (const reference of [first, ...rivals].filter((value): value is string => typeof value === 'string')) assert.equal((await part(reference, 0, files[0].file)).status, 200);

  // The other order: the cap fills between a request's first read and its insert. It is refused; nothing is evicted.
  await reset();
  let before: Array<string | number> = [];
  const again = interleave(t, ADMISSION, 'before', async () => { before = await Promise.all(Array.from({ length: 6 }, () => openDirect(crypto.randomUUID(), conversationId, files, now))); });
  assert.equal(await openDirect(crypto.randomUUID(), conversationId, files, now), 429);
  again();
  assert.equal(before.every(value => typeof value === 'string'), true);
  assert.equal((await sessions()).length, staging.MAX_CHAT_UPLOAD_SESSIONS);

  // Twenty concurrent opens over HTTP: exactly six sessions.
  await reset();
  const burst = await Promise.all(Array.from({ length: 20 }, () => open(crypto.randomUUID(), conversationId, files)));
  assert.equal(burst.filter(response => response.status === 201).length, staging.MAX_CHAT_UPLOAD_SESSIONS);
  assert.equal(burst.filter(response => response.status === 429).length, 14);
  assert.equal((await sessions()).length, staging.MAX_CHAT_UPLOAD_SESSIONS);
});

test('concurrent retries of one request share one session, also at the cap and across an interleaved insert', async t => {
  await reset();
  const conversationId = await conversation(), files = [synthetic('a.png', 'image/png', 1024)], now = Date.now(), requestId = crypto.randomUUID();
  for (let index = 0; index < staging.MAX_CHAT_UPLOAD_SESSIONS - 1; index += 1) assert.equal(typeof await openDirect(crypto.randomUUID(), conversationId, files, now), 'string');
  const retries = await Promise.all(Array.from({ length: 8 }, () => open(requestId, conversationId, files)));
  assert.deepEqual(retries.map(response => response.status), Array(8).fill(201));
  const references = new Set(await Promise.all(retries.map(async response => (await response.json() as { reference: string }).reference)));
  assert.equal(references.size, 1);
  assert.equal((await sessions()).length, staging.MAX_CHAT_UPLOAD_SESSIONS);
  assert.equal((await open(crypto.randomUUID(), conversationId, files)).status, 429, 'the cap is full for a new request');
  assert.equal((await open(requestId, conversationId, files)).status, 201, 'but the request that holds a session resumes it');

  // A retry that completes between the first attempt's insert and its read-back gets the same session.
  await reset();
  let inner: string | number = 0;
  const other = crypto.randomUUID();
  const restore = interleave(t, ADMISSION, 'after', async () => { inner = await openDirect(other, conversationId, files, now); });
  const outer = await openDirect(other, conversationId, files, now);
  restore();
  assert.equal(typeof outer, 'string');
  assert.equal(inner, outer);
  assert.equal((await sessions()).length, 1);
});

test('a staging generation is bound to the privacy revision: after a forget its bytes are refused, cleaned and must be uploaded again', async () => {
  await reset();
  const files = [synthetic('a.png', 'image/png', MiB), synthetic('b.pdf', 'application/pdf', MiB)], conversationId = await conversation(), requestId = crypto.randomUUID();
  const before = await revision();
  const { reference } = await (await open(requestId, conversationId, files)).json() as { reference: string };
  assert.equal((await sessions())[0].privacyRevision, before, 'read from the authoritative record at admission');
  assert.equal((await part(reference, 0, files[0].file)).status, 200);
  // A forget elsewhere (deleting another chat) bumps the owner's privacy revision.
  assert.equal((await http(`/api/conversations/${await conversation()}`, { method: 'DELETE' })).status, 200);
  const after = await revision();
  assert.ok(after > before);
  model.calls = 0;
  const late = await part(reference, 1, files[1].file);
  assert.equal(late.status, 410, 'no new bytes join an old generation');
  assert.equal((await stagedKeys()).length, 1, 'the refused upload left no object');
  // The client cannot carry the old bytes forward by naming the new revision, the old one, or none.
  for (const claimed of [after, before, undefined]) {
    const response = await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: 'x', ...(claimed === undefined ? {} : { privacyRevision: claimed }) });
    assert.equal(response.status, 410, String(claimed));
  }
  assert.equal(model.calls, 0);
  assert.deepEqual(await stagedKeys(), [], 'the send attempt swept the ended generation');
  assert.deepEqual(await sessions(), []);
  // Retry under the current revision: a new generation, every file uploaded again, then saved.
  seen.length = 0;
  const result = await submitNativeTurn({ requestId, text: 'Read these', web: false, files: files.map(({ file, name }) => ({ file, name })), privacyRevision: after }, conversationId, http) as unknown as { status: string; attachments: unknown[] };
  assert.equal(result.status, 'succeeded');
  assert.equal(result.attachments.length, 2);
  assert.equal(seen.filter(entry => /\/[0-9a-f]{32}\/[01]$/.test(entry.path) && entry.status === 200).length, 2);
  assert.equal(seen.some(entry => entry.path.includes(reference)), false, 'under a new reference');
});

test('the turn is admitted under the generation revision: a client revision that differs, or a forget during the send, saves nothing', async t => {
  await reset();
  const files = [synthetic('a.png', 'image/png', 4096)], conversationId = await conversation();
  const current = await revision();
  const staged = async () => { const requestId = crypto.randomUUID(); const { reference } = await (await open(requestId, conversationId, files)).json() as { reference: string }; assert.equal((await part(reference, 0, files[0].file)).status, 200); return { requestId, reference }; };
  model.calls = 0;
  const first = await staged();
  for (const claimed of [current + 1, current - 1, String(current + 1)]) {
    const response = await jsonPost(`/api/chat-uploads/${first.reference}/send`, { requestId: first.requestId, conversationId, message: 'x', privacyRevision: claimed });
    assert.equal(response.status, 409, String(claimed));
    assert.equal((await response.json() as { status: string }).status, 'privacy_changed');
  }
  // The revision changes after the staged files were read and checked, before the turn is admitted.
  const other = await conversation();
  interleave(t, /'agent-run'[\s\S]*'queued'/, 'before', async () => { await workers.env.DB.prepare("UPDATE records SET data=json_set(data,'$.revision',json_extract(data,'$.revision')+1) WHERE owner=? AND kind='privacy-revision'").bind(OWNER).run(); });
  void other;
  const raced = await jsonPost(`/api/chat-uploads/${first.reference}/send`, { requestId: first.requestId, conversationId, message: 'x' });
  assert.equal(raced.status, 409);
  assert.equal((await raced.json() as { status: string }).status, 'privacy_changed');
  assert.equal(await revision(), current + 1, 'the interleaved change happened');
  assert.equal(model.calls, 0);
  const thread = await (await http(`/api/conversations/${conversationId}`)).json() as { messages: unknown[] };
  assert.equal(thread.messages.length, 0);
  assert.equal((await jsonPost(`/api/chat-uploads/${first.reference}/send`, { requestId: first.requestId, conversationId, message: 'x' })).status, 410, 'and the generation is over');
});

test('a discarded message and a deleted conversation end their staged files at once; cleanup is retried until it succeeds', async () => {
  await reset();
  const files = [synthetic('a.png', 'image/png', 4096), synthetic('b.png', 'image/png', 4096)], conversationId = await conversation();
  const { cancelRemoteTurn } = await import('../app/oron-turn-client');
  // Discard: the cancelled turn key is the authority; the client then asks for the bytes to go.
  const requestId = crypto.randomUUID();
  const { reference } = await (await open(requestId, conversationId, files)).json() as { reference: string };
  assert.equal((await part(reference, 0, files[0].file)).status, 200);
  assert.equal((await http(`/api/turns/${requestId}?conversationId=${encodeURIComponent(conversationId)}`, { method: 'DELETE' })).status, 200);
  assert.equal((await part(reference, 1, files[1].file)).status, 410);
  assert.equal((await jsonPost(`/api/chat-uploads/${reference}/send`, { requestId, conversationId, message: 'x' })).status, 410);
  assert.equal((await open(requestId, conversationId, files)).status, 410, 'a discarded message cannot stage again');
  assert.deepEqual(await stagedKeys(), []);
  assert.deepEqual(await sessions(), []);
  // The browser's discard removes staged bytes without waiting for a sweep.
  const second = crypto.randomUUID();
  const opened = await (await open(second, conversationId, files)).json() as { reference: string };
  assert.equal((await part(opened.reference, 0, files[0].file)).status, 200);
  assert.deepEqual(await cancelRemoteTurn(second, conversationId, http), { ok: true, status: 'cancelled' });
  for (let wait = 0; wait < 100 && (await stagedKeys()).length; wait += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await stagedKeys(), []);
  assert.deepEqual(await sessions(), []);
  const explicit = await (await http(`/api/chat-uploads/request/${second}`, { method: 'DELETE' })).json();
  assert.deepEqual(explicit, { ok: true, closed: 0 }, 'idempotent');

  // Conversation deletion while the object store is failing: unusable at once, removed by a later bounded sweep.
  const doomed = await conversation(), third = crypto.randomUUID();
  const kept = await (await open(third, doomed, files)).json() as { reference: string };
  assert.equal((await part(kept.reference, 0, files[0].file)).status, 200);
  assert.equal((await http(`/api/conversations/${doomed}`, { method: 'DELETE' })).status, 200);
  const bucket = workers.env.BUCKET as unknown as { delete: (keys: string | string[]) => Promise<void> }, remove = bucket.delete;
  bucket.delete = async () => { throw new Error('synthetic object store outage'); };
  try {
    assert.equal((await jsonPost(`/api/chat-uploads/${kept.reference}/send`, { requestId: third, conversationId: doomed, message: 'x' })).status, 410);
    assert.deepEqual(await staging.sweepChatUploads(OWNER), { removed: 0, failed: 1 });
    assert.equal((await sessions()).length, 1, 'the ended row is the record of the failed cleanup');
    assert.equal((await stagedKeys()).length, 1);
  } finally { bucket.delete = remove; }
  assert.equal((await part(kept.reference, 1, files[1].file)).status, 410);
  assert.deepEqual(await staging.sweepChatUploads(OWNER), { removed: 1, failed: 0 });
  assert.deepEqual(await stagedKeys(), []);
  assert.deepEqual(await sessions(), []);
  assert.equal((await open(crypto.randomUUID(), doomed, files)).status, 410, 'nothing is staged for a deleted conversation');
});

// --- The durable cutover freeze (lib/host/cutover, merged from codex/oron-vercel-write-freeze) ----------------
// `workers.env.DB` and `.BUCKET` are the raw bindings, as an operator holds them; the application sees the fenced ones.
test('staging joins durable admission: an in-flight upload holds the drain, a frozen source refuses every staging write, and the purge is bound to one drained epoch', async t => {
  await reset();
  const cutover = await import('../lib/host/cutover/admission');
  const transient = await import('../lib/host/persistence/transient');
  const { exportSnapshot, createMemoryArchive, MigrationError } = await import('../lib/host/persistence/rehearsal');
  assert.deepEqual([...transient.TRANSIENT_RECORD_KINDS], [staging.CHAT_UPLOAD_KIND]);
  assert.deepEqual([...transient.TRANSIENT_OBJECT_PREFIXES], [staging.CHAT_UPLOAD_OBJECT_PREFIX]);
  const stores = { db: workers.env.DB, bucket: workers.env.BUCKET }, db = stores.db;
  let held = null as { epoch: number; token: string } | null;
  t.after(async () => { if (held) await cutover.thaw(db, held).catch(() => undefined); });
  const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;
  const purge = (freeze: { epoch: number; token: string }, enabled = true, stopped = false) => transient.purgeTransientState({ ...stores, enabled, epoch: freeze.epoch, token: freeze.token, now: () => 1234, ...(stopped ? { takeover: { processConfirmedStopped: true } } : {}) });
  const files = [synthetic('a.png', 'image/png', MiB), synthetic('b.pdf', 'application/pdf', MiB)], conversationId = await conversation(), requestId = crypto.randomUUID();
  const { reference } = await (await open(requestId, conversationId, files)).json() as { reference: string };
  assert.equal((await part(reference, 0, files[0].file)).status, 200);
  const empty = await (await open(crypto.randomUUID(), conversationId, files)).json() as { reference: string }; // a row with no object
  // A complete session, ready to send.
  const ready = [synthetic('c.png', 'image/png', 2048)], readyId = crypto.randomUUID();
  const complete = await (await open(readyId, conversationId, ready)).json() as { reference: string };
  assert.equal((await part(complete.reference, 0, ready[0].file)).status, 200);
  assert.deepEqual(await cutover.listAdmissions(db), [], 'every finished request released its admission');
  assert.deepEqual(await transient.transientState(stores), { rows: 3, objects: 2 });
  await assert.rejects(exportSnapshot({ ...stores, archive: createMemoryArchive(), now: Date.now }), (error: unknown) => error instanceof MigrationError && error.code === 'transient_state');
  await assert.rejects(purge({ epoch: 1, token: 'none' }, false), code('disabled'));
  await assert.rejects(purge({ epoch: 1, token: 'none' }), code('not_frozen'));

  // An upload is in flight (its object is being written) when the freeze begins.
  let release = () => {}; const paused = new Promise<void>(resolve => { release = resolve; });
  let reached = () => {}; const atPut = new Promise<void>(resolve => { reached = resolve; });
  const bucket = workers.env.BUCKET as unknown as { put: (...args: unknown[]) => Promise<unknown>; delete: (keys: string | string[]) => Promise<void> }, put = bucket.put, remove = bucket.delete;
  bucket.put = async (...args: unknown[]) => { bucket.put = put; reached(); await paused; return put.apply(bucket, args); };
  const inFlight = part(reference, 1, files[1].file);
  await atPut;
  const admitted = await cutover.listAdmissions(db);
  assert.equal(admitted.length, 1, 'the upload took its durable admission before its object write');
  assert.equal(admitted[0].kind, 'http');
  const freeze = held = await cutover.beginFreeze(db, { now: Date.now(), drainMs: 60_000 });
  // Frozen: nothing new is admitted, by the fence, before any staging I/O.
  model.calls = 0;
  const before = { rows: await sessions(), keys: await stagedKeys() };
  for (const response of [
    await open(crypto.randomUUID(), conversationId, files), await part(empty.reference, 0, files[0].file),
    await jsonPost(`/api/chat-uploads/${complete.reference}/send`, { requestId: readyId, conversationId, message: 'x' }),
    await http(`/api/chat-uploads/${reference}`, { method: 'DELETE' }), await http(`/api/chat-uploads/request/${requestId}`, { method: 'DELETE' }),
  ]) { assert.equal(response.status, 503); assert.equal(response.headers.get('retry-after'), '30'); }
  assert.equal((await http('/api/chat-uploads')).status, 200, 'the read stays available');
  assert.equal((await part(reference, 0, synthetic('a.png', 'image/png', MiB, 5).file)).status, 409, 'a request that writes nothing is answered as usual');
  await assert.rejects(staging.sweepChatUploads(OWNER, Date.now() + staging.CHAT_UPLOAD_TTL_MS + 1), cutover.isFreezeRefusal, 'housekeeping outside a request is refused too, not counted as a cleanup failure');
  assert.deepEqual({ rows: await sessions(), keys: await stagedKeys() }, before);
  assert.equal(model.calls, 0);
  // The drain sees the upload and waits. Until the freeze is recorded as drained the purge is refused.
  await assert.rejects(purge(freeze), code('not_drained'), 'draining, and a writer is admitted');
  let polls = 0;
  const drain = cutover.awaitDrain(stores, { token: freeze.token, now: Date.now, sleep: async () => { polls += 1; if (polls === 2) release(); await new Promise(resolve => setTimeout(resolve, 5)); } });
  assert.equal((await inFlight).status, 200, 'the admitted upload finishes under its admission');
  const drained = await drain;
  assert.ok(polls >= 2, 'the drain waited for the upload');
  assert.deepEqual(await cutover.listAdmissions(db), []);
  assert.deepEqual(await transient.transientState(stores), { rows: 3, objects: 3 });
  // Drained, but the staged state is still there: an export refuses it and no claim or proof exists.
  await assert.rejects(exportSnapshot({ ...stores, archive: createMemoryArchive(), now: Date.now }), (error: unknown) => error instanceof MigrationError && error.code === 'transient_state');
  await assert.rejects(purge({ epoch: freeze.epoch, token: 'wrong' }), code('epoch_changed'));
  await assert.rejects(purge({ epoch: freeze.epoch + 1, token: freeze.token }), code('epoch_changed'));
  const claimRow = () => db.prepare('SELECT value FROM keys WHERE key=?').bind(transient.TRANSIENT_PURGE_CLAIM_KEY).first<string>('value');
  assert.equal(await claimRow(), null, 'a refused purge leaves no claim');

  // A crash during the object deletes: the claim stays, the source stays frozen and cannot be thawed.
  bucket.delete = async () => { bucket.delete = remove; throw new Error('synthetic crash'); };
  await assert.rejects(purge(freeze), /synthetic crash/);
  const crashed = JSON.parse((await claimRow())!) as { epoch: number; claim: string; purgeToken: string; operator: string };
  assert.equal(crashed.epoch, freeze.epoch);
  assert.ok(!JSON.stringify(crashed).includes(freeze.token), 'the claim holds a hash of the operator token, not the token');
  await assert.rejects(cutover.thaw(db, freeze), code('stale_freeze'), 'the operator token cannot thaw a claimed source');
  assert.equal((await open(crypto.randomUUID(), conversationId, files)).status, 503, 'still frozen');
  assert.equal(await transient.transientPurgeProof(db), null);
  await assert.rejects(purge({ epoch: freeze.epoch, token: 'wrong' }), code('claimed'), 'another token cannot resume the claim');
  await assert.rejects(purge(freeze), code('claimed'), 'nor can the same token, without the attestation that the executor stopped');
  await assert.rejects(transient.releaseTransientPurge({ db, enabled: true, epoch: freeze.epoch, token: 'wrong', processConfirmedStopped: true }), code('claimed'));
  await assert.rejects(transient.releaseTransientPurge({ db, enabled: false, epoch: freeze.epoch, token: freeze.token, processConfirmedStopped: true }), code('disabled'));
  await assert.rejects(transient.releaseTransientPurge({ db, enabled: true, epoch: freeze.epoch, token: freeze.token, processConfirmedStopped: false }), code('not_attested'));
  await assert.rejects(cutover.thaw(db, freeze), code('stale_freeze'));
  // Release without a proof: the operator token works again, nothing was proven.
  assert.deepEqual(await transient.releaseTransientPurge({ db, enabled: true, epoch: freeze.epoch, token: freeze.token, processConfirmedStopped: true }), { released: true });
  assert.equal(await claimRow(), null);
  assert.equal(await transient.transientPurgeProof(db), null);
  assert.equal((await transient.transientState(stores)).rows, 3, 'rows are deleted only after every object delete succeeded');

  // Crash again, then take over the same claim (attested). A thaw is attempted while an object delete is paused.
  bucket.delete = async () => { bucket.delete = remove; throw new Error('synthetic crash'); };
  await assert.rejects(purge(freeze), /synthetic crash/);
  const resumedClaim = (JSON.parse((await claimRow())!) as { claim: string }).claim;
  let pausedDelete = () => {}; const deleteGate = new Promise<void>(resolve => { pausedDelete = resolve; });
  let deleting = () => {}; const atDelete = new Promise<void>(resolve => { deleting = resolve; });
  bucket.delete = async keys => { bucket.delete = remove; deleting(); await deleteGate; return remove.call(bucket, keys); };
  const running = purge(freeze, true, true);
  await atDelete;
  await assert.rejects(purge(freeze), code('claimed'), 'a second executor with the same token is refused while the first is active');
  await assert.rejects(transient.releaseTransientPurge({ db, enabled: true, epoch: freeze.epoch, token: freeze.token, processConfirmedStopped: false }), code('not_attested'));
  await assert.rejects(cutover.thaw(db, freeze), code('stale_freeze'), 'a thaw during the object delete is refused');
  await assert.rejects(cutover.beginFreeze(db, { now: Date.now(), drainMs: 1 }), code('already_frozen'));
  assert.equal((await part(empty.reference, 0, files[0].file)).status, 503, 'and no writer is admitted meanwhile');
  assert.deepEqual(await cutover.listAdmissions(db), []);
  pausedDelete();
  const proof = await running;
  assert.equal(proof.claim, resumedClaim, 'the crashed claim was taken over, not replaced');
  assert.deepEqual(proof, { epoch: freeze.epoch, claim: resumedClaim, purgedRows: 3, purgedObjects: 3, remaining: { rows: 0, objects: 0 }, checks: 2, checkedAt: 1234 });
  assert.deepEqual(await transient.transientPurgeProof(db), proof);
  assert.equal(await claimRow(), null, 'the claim ends with the proof');
  // The purge changed nothing the drain digested: the same epoch is still quiescent and now exports.
  assert.deepEqual(await cutover.confirmQuiescent(stores, { epoch: freeze.epoch, now: Date.now() }), drained);
  await exportSnapshot({ ...stores, archive: createMemoryArchive(), now: Date.now });
  // The operator's token works again, and the proof does not outlive its epoch.
  await cutover.thaw(db, freeze); held = null;
  assert.equal(await transient.transientPurgeProof(db), null);

  // Draining and failed freezes are refused, with no claim and no change.
  await workers.env.BUCKET.put(`${staging.CHAT_UPLOAD_OBJECT_PREFIX}${encodeURIComponent(OWNER)}/${'c'.repeat(32)}/0-${'a'.repeat(64)}`, new Uint8Array([1]));
  const stuck = `${cutover.ADMISSION_PREFIX}synthetic-stuck`;
  await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(stuck, JSON.stringify({ instance: 'synthetic', kind: 'operation', admittedAt: 1, background: false }), 1).run();
  const second = held = await cutover.beginFreeze(db, { now: 1_000, drainMs: 10 });
  assert.equal(second.epoch, freeze.epoch + 1);
  await assert.rejects(purge(freeze), code('epoch_changed'), 'the spent epoch is refused');
  await assert.rejects(purge(second), code('not_drained'), 'draining');
  await assert.rejects(cutover.awaitDrain(stores, { token: second.token, now: () => 2_000, sleep: async () => undefined }), code('drain_timeout'));
  await assert.rejects(purge(second), code('not_drained'), 'failed');
  await cutover.removeAdmission(db, { id: 'synthetic-stuck', processConfirmedStopped: true });
  await assert.rejects(purge(second), code('not_drained'), 'failed stays refused with no writer left');
  assert.equal(await claimRow(), null);
  assert.deepEqual(await transient.transientState(stores), { rows: 0, objects: 1 });
  await cutover.extendDrain(db, { token: second.token, now: 3_000, drainMs: 60_000 });
  await cutover.awaitDrain(stores, { token: second.token, now: () => 3_001, sleep: async () => undefined });

  // One executor per claim. The first executor is paused while it lists objects; an attested takeover replaces it.
  const list = bucket as unknown as { list: (options?: unknown) => Promise<unknown> }, listObjects = list.list;
  const pauseList = () => {
    let go = () => {}; const gate = new Promise<void>(resolve => { go = resolve; });
    let at = () => {}; const reached = new Promise<void>(resolve => { at = resolve; });
    list.list = async options => { list.list = listObjects; at(); await gate; return listObjects.call(bucket, options); };
    return { go, reached };
  };
  let deletes = 0;
  bucket.delete = async keys => { deletes += 1; return remove.call(bucket, keys); };
  t.after(() => { bucket.delete = remove; list.list = listObjects; });
  let pause = pauseList();
  const firstExecutor = purge(second).then(() => 'finished', error => (error as { code?: string }).code);
  await pause.reached;
  await assert.rejects(purge(second), code('claimed'), 'same token, concurrent resume');
  await assert.rejects(transient.releaseTransientPurge({ db, enabled: true, epoch: second.epoch, token: second.token, processConfirmedStopped: false }), code('not_attested'));
  await assert.rejects(cutover.thaw(db, second), code('stale_freeze'));
  assert.deepEqual(await purge(second, true, true).then(result => [result.epoch, result.purgedRows, result.purgedObjects]), [second.epoch, 0, 1]);
  assert.equal(deletes, 1);
  pause.go();
  assert.equal(await firstExecutor, 'epoch_changed', 'the replaced executor stops at its next check');
  assert.equal(deletes, 1, 'and issues no delete');
  assert.equal((await transient.transientPurgeProof(db))?.epoch, second.epoch, 'one proof, from the executor that held the claim');
  await cutover.thaw(db, second); held = null;

  // A paused executor, an attested release, a thaw, new live uploads: when the executor resumes it does no I/O.
  const third = held = await cutover.beginFreeze(db, { now: Date.now(), drainMs: 60_000 });
  await cutover.awaitDrain(stores, { token: third.token, now: Date.now, sleep: async () => undefined });
  deletes = 0; pause = pauseList();
  const pausedExecutor = purge(third).then(() => 'finished', error => (error as { code?: string }).code);
  await pause.reached;
  await assert.rejects(cutover.thaw(db, third), code('stale_freeze'));
  assert.deepEqual(await transient.releaseTransientPurge({ db, enabled: true, epoch: third.epoch, token: third.token, processConfirmedStopped: true }), { released: true });
  await cutover.thaw(db, third); held = null;
  const live = [synthetic('live.png', 'image/png', 4096)], liveRequest = crypto.randomUUID();
  const liveSession = await (await open(liveRequest, conversationId, live)).json() as { reference: string };
  assert.equal((await part(liveSession.reference, 0, live[0].file)).status, 200);
  const afterThaw = { rows: await sessions(), keys: await stagedKeys(), keysTable: (await db.prepare("SELECT key,value FROM keys WHERE key LIKE 'migration:%' ORDER BY key").all()).results };
  pause.go();
  assert.equal(await pausedExecutor, 'not_frozen', 'the released executor stops at its next check');
  assert.equal(deletes, 0, 'no object delete after the thaw token was returned');
  assert.deepEqual({ rows: await sessions(), keys: await stagedKeys(), keysTable: (await db.prepare("SELECT key,value FROM keys WHERE key LIKE 'migration:%' ORDER BY key").all()).results }, afterThaw, 'and no row, object, claim or proof change');
  bucket.delete = remove;
  assert.equal((await http(`/api/chat-uploads/${liveSession.reference}`, { method: 'DELETE' })).status, 200);

  // After the thaw the interrupted message is staged again from the browser's own files and saved.
  seen.length = 0; model.calls = 0;
  const result = await submitNativeTurn({ requestId, text: 'Read these', web: false, files: files.map(({ file, name }) => ({ file, name })), privacyRevision: await revision() }, conversationId, http) as unknown as { status: string; attachments: unknown[] };
  assert.equal(result.status, 'succeeded');
  assert.equal(result.attachments.length, 2);
  assert.equal(seen.filter(entry => /\/[0-9a-f]{32}\/[01]$/.test(entry.path) && entry.status === 200).length, 2, 'both files uploaded again');
  assert.deepEqual(await cutover.listAdmissions(db), []);
});
