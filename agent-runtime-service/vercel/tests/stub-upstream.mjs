// Test-only preload for the compiled server: the two fixed provider origins are answered by a local stub,
// and every other outbound request fails. The service code has no destination override.
const upstream = process.env.ORON_TEST_UPSTREAM;
const routes = new Map([["https://api.openai.com", "/openai"], ["https://api.github.com", "/github"]]);
const real = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const prefix = routes.get(url.origin);
  if (!upstream || !prefix) throw new Error(`Outbound request refused in tests: ${url.origin}`);
  const headers = new Headers(init.headers);
  headers.set("x-test-redirect", String(init.redirect));
  return real(upstream + prefix + url.pathname + url.search, { ...init, headers, redirect: "manual" });
};
