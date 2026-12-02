// Test preload (node --import): no request leaves the machine. Every outbound fetch is sent to the local
// fixture server, which is told the host and scheme the code asked for. The code under test still sees
// the provider's own URLs, statuses and Location headers, so its destination and redirect rules are the
// ones being exercised.
const fixture = process.env.SOCIAL_FIXTURE_ORIGIN;
const real = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!fixture) throw Error('no fixture origin: outbound fetch refused');
  const headers = new Headers(init.headers);
  headers.set('x-fixture-host', url.host);
  headers.set('x-fixture-scheme', url.protocol);
  return real(fixture + url.pathname + url.search, { ...init, headers });
};
