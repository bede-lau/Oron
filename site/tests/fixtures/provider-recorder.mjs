// TEST ONLY preload for a compiled host process. Every outbound request that is not to this machine is recorded
// (method, origin and path; no headers or body) and answered locally. Nothing leaves the machine.
import { appendFileSync } from 'node:fs';
const real = globalThis.fetch.bind(globalThis), log = process.env.ORON_FIXTURE_EFFECTS;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return real(input, init);
  const method = (init.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
  if (log) appendFileSync(log, `${method} ${url.origin}${url.pathname.replace(/\/bot[^/]+\//, '/bot<token>/')}\n`);
  // A registered webhook is reported, so a disconnect goes on to remove it.
  return Response.json({ ok: true, result: url.pathname.endsWith('/getWebhookInfo') ? { url: 'https://oron.production.test/api/telegram/webhook' } : true });
};
