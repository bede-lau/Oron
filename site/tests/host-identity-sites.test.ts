/** The Sites composition is unchanged: the platform-injected request headers are the identity, and the host access route does not exist. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

const slots = globalThis as unknown as { __oronSitesIdentityHeaders?: Headers };
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'next/headers') return { url: 'data:text/javascript,export const headers=async()=>globalThis.__oronSitesIdentityHeaders??new Headers();', shortCircuit: true };
  return nextResolve(specifier, context);
} });
const { getChatGPTUser } = await import('../app/chatgpt-auth');
const access = await import('../app/host-access/[action]/route');

test('Sites reads the platform identity headers exactly as before', async () => {
  slots.__oronSitesIdentityHeaders = new Headers();
  assert.equal(await getChatGPTUser(), null);
  slots.__oronSitesIdentityHeaders = new Headers({ 'oai-authenticated-user-id': 'synthetic-sites-user', 'oai-authenticated-user-email': 'synthetic@sites.test', 'oai-authenticated-user-full-name': 'Synthetic%20Person', 'oai-authenticated-user-full-name-encoding': 'percent-encoded-utf-8' });
  assert.deepEqual(await getChatGPTUser(), { userId: 'synthetic-sites-user', displayName: 'Synthetic Person', email: 'synthetic@sites.test', fullName: 'Synthetic Person' });
});

test('the host access route is not found on Sites', async () => {
  for (const action of ['signin', 'signout']) {
    const request = new Request(`https://oron.example.test/host-access/${action}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'token=anything' });
    const response = await access.POST(request, { params: Promise.resolve({ action }) });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('set-cookie'), null);
  }
});
