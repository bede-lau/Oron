/**
 * Sites keeps the single multipart chat request. Under the default test host (no Vercel composition) the
 * transport is `multipart`, and the browser client sends exactly the request it sent before staging existed.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chatUploadTransport } from '../lib/host/request-limits';
import { submitNativeTurn } from '../app/oron-turn-client';

const file = () => ({ name: 'notes.txt', file: new File(['synthetic'], 'ignored.txt', { type: 'text/plain' }) });
const request = (files = [file()]) => ({ requestId: '00000000-0000-4000-8000-000000000001', text: 'hello', web: true, sourceIds: ['source-1'], files, privacyRevision: 4, retry: true });
type Call = { url: string; init?: RequestInit };
function client(discovery: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (String(input) === '/api/chat-uploads') return discovery();
    return Response.json({ status: 'succeeded', reply: 'ok' });
  }) as typeof fetch;
  return { calls, impl };
}
function assertMultipart(call: Call) {
  assert.equal(call.url, '/api/chat');
  assert.equal(call.init?.method, 'POST');
  assert.equal(call.init?.headers, undefined, 'the browser sets the multipart boundary itself');
  const form = call.init?.body as FormData;
  assert.ok(form instanceof FormData);
  assert.deepEqual([...form.keys()], ['message', 'conversationId', 'web', 'requestId', 'privacyRevision', 'retry', 'sourceIds', 'files']);
  assert.deepEqual(['message', 'conversationId', 'web', 'requestId', 'privacyRevision', 'retry', 'sourceIds'].map(name => form.get(name)), ['hello', 'chat', 'true', '00000000-0000-4000-8000-000000000001', '4', 'true', '["source-1"]']);
  assert.equal((form.get('files') as File).name, 'notes.txt');
}

test('the Sites host reports the multipart transport', () => {
  assert.equal(chatUploadTransport(), 'multipart');
});

test('the client keeps the multipart request on Sites, and when the transport cannot be read', async () => {
  // Unreadable answers are not remembered: each send asks again and falls back to the multipart request.
  for (const discovery of [() => { throw new TypeError('offline'); }, () => new Response('bad gateway', { status: 502 }), () => Response.json({ transport: 'direct' })]) {
    const { calls, impl } = client(discovery);
    await submitNativeTurn(request(), 'chat', impl);
    assert.deepEqual(calls.map(call => call.url), ['/api/chat-uploads', '/api/chat']);
    assertMultipart(calls[1]);
  }
  const first = client(() => Response.json({ transport: 'multipart' }));
  await submitNativeTurn(request(), 'chat', first.impl);
  assert.deepEqual(first.calls.map(call => call.url), ['/api/chat-uploads', '/api/chat']);
  assertMultipart(first.calls[1]);
  // A definite answer is remembered for the page: later sends are one request, as before.
  const second = client(() => { throw new Error('not asked again'); });
  await submitNativeTurn(request(), 'chat', second.impl);
  assert.deepEqual(second.calls.map(call => call.url), ['/api/chat']);
  assertMultipart(second.calls[0]);
});

test('a message without files never asks for the transport', async () => {
  const { calls, impl } = client(() => { throw new Error('not asked'); });
  await submitNativeTurn(request([]), 'chat', impl);
  assert.deepEqual(calls.map(call => call.url), ['/api/chat']);
  assert.equal(typeof calls[0].init?.body, 'string');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { message: 'hello', web: true, sourceIds: ['source-1'], conversationId: 'chat', requestId: '00000000-0000-4000-8000-000000000001', privacyRevision: 4, retry: true });
});
