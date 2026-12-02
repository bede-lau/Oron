// Test preload (node --import): no request leaves the machine. Every outbound fetch is sent to the local
// fixture server, which is told the host and scheme the code asked for. The code under test still sees
// the provider's own URLs, statuses and Location headers, so its destination and redirect rules are the
// ones being exercised.
const fixture = process.env.SOCIAL_FIXTURE_ORIGIN;
const real = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const request = input instanceof Request ? input : null;
  const url = new URL(request ? request.url : String(input));
  if (!fixture) throw Error('no fixture origin: outbound fetch refused');
  const headers = new Headers(request ? request.headers : init.headers);
  headers.set('x-fixture-host', url.host);
  headers.set('x-fixture-scheme', url.protocol);
  if (!request) return real(fixture + url.pathname + url.search, { ...init, headers });
  const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
  return real(fixture + url.pathname + url.search, { method: request.method, headers, body, redirect: request.redirect, signal: request.signal });
};
