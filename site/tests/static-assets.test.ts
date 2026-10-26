import assert from 'node:assert/strict';
import test from 'node:test';
import { staticAssetResponse } from '../build/static-assets.ts';

test('private dispatch forwards the original immutable asset request, including conditional headers', async () => {
  const request = new Request('https://oron.example/_next/static/chunks/widget.js?v=1', { headers: { 'If-None-Match': 'asset-etag', Range: 'bytes=0-19' } });
  let received: Request | undefined;
  const response = new Response(null, { status: 304, headers: { ETag: 'asset-etag' } });
  const result = await staticAssetResponse(request, { fetch: async (input: RequestInfo | URL) => { received = input as Request; return response; } } as Pick<Fetcher, 'fetch'>);
  assert.equal(result, response);
  assert.equal(received, request);
  assert.equal(received.headers.get('If-None-Match'), 'asset-etag');
  assert.equal(received.headers.get('Range'), 'bytes=0-19');
});

test('HEAD and missing static assets preserve the asset service response', async () => {
  const request = new Request('https://oron.example/_next/static/missing.js', { method: 'HEAD' });
  const result = await staticAssetResponse(request, { fetch: async () => new Response(null, { status: 404 }) } as Pick<Fetcher, 'fetch'>);
  assert.equal(result?.status, 404);
});

test('APIs, identity, webhook and source paths never enter the asset binding', () => {
  const assets = { fetch: async () => { throw new Error('asset binding must not run'); } } as Pick<Fetcher, 'fetch'>;
  for (const path of ['/api/chat', '/api/telegram/webhook', '/signin-with-chatgpt', '/source/private', '/_next/static/../../../api/chat', '/_next/staticity/chunk.js']) {
    assert.equal(staticAssetResponse(new Request('https://oron.example' + path), assets), null, path);
  }
});

test('writes and missing bindings fall through to existing application handling', () => {
  const assets = { fetch: async () => { throw new Error('asset binding must not run'); } } as Pick<Fetcher, 'fetch'>;
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(staticAssetResponse(new Request('https://oron.example/_next/static/chunk.js', { method }), assets), null);
  assert.equal(staticAssetResponse(new Request('https://oron.example/_next/static/chunk.js')), null);
});
