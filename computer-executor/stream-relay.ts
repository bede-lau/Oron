// Owner-only relay to a sandbox's private stream. It exists because the stream sits behind the provider's traffic token,
// which a browser tab cannot send; the relay adds it server-side so public ingress to the sandbox stays off.
// A ticket is single use and short lived; it becomes a cookie bound to this relay. Nothing here is logged.
// The stream password never appears in an address, a redirect or history: it is sent once in the body of the relay's own page.
// Only the stream client's script files and its one socket are relayed; an upstream redirect is refused.
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { randomBytes } from 'node:crypto';
import { connect as tlsConnect } from 'node:tls';
import { connect as netConnect } from 'node:net';
import type { StreamRelay } from './e2b-provider.ts';

type Grant = { upstream: URL; secret: string; headers: Record<string, string>; expiresAt: number; ticket: string | null; session: string | null };
const COOKIE = 'oron_window';
// noVNC's client modules and its socket. Nothing else on the sandbox's web port is reachable through the relay.
const SCRIPT = /^\/(?:core|vendor)\/[A-Za-z0-9_\-/.]{1,120}\.js$/, SOCKET = '/websockify';
const page = (secret: string, nonce: string) => `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Private window</title>
<style>html,body,#screen{margin:0;height:100%;background:#111;color:#eee;font:14px system-ui}#note{position:fixed;top:0;left:0;right:0;padding:4px 8px;background:#222;z-index:1}</style>
<div id="note">Private window. Only you see this. Close this tab when you are done.</div><div id="screen"></div>
<script type="module" nonce="${nonce}">
import RFB from '/core/rfb.js';
const note = document.getElementById('note');
const rfb = new RFB(document.getElementById('screen'), (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '${SOCKET}', { credentials: { password: ${JSON.stringify(secret).replace(/</g, '\\u003c')} } });
rfb.scaleViewport = true;
rfb.addEventListener('disconnect', () => { note.textContent = 'This private window is closed.'; });
</script>`;
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'cookie', 'authorization', 'referer', 'origin']);

/** `publicUrl` is where the owner's browser reaches this relay: loopback, or a private https address the owner controls. */
export function createStreamRelay(options: { publicUrl: string; now?: () => number }): StreamRelay & { server: Server; active(): number } {
  const base = new URL(options.publicUrl), now = options.now ?? Date.now;
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !loopback) throw new Error('The hand-off address must be https, or loopback for local use.');
  const grants = new Set<Grant>();
  const sweep = () => { for (const grant of grants) if (grant.expiresAt <= now()) grants.delete(grant); };
  const bySession = (req: IncomingMessage) => { sweep(); const value = (req.headers.cookie ?? '').split(';').map(part => part.trim().split('=')).find(([name]) => name === COOKIE)?.[1]; if (!value) return null; for (const grant of grants) if (grant.session === value) return grant; return null; };
  const forwardHeaders = (req: IncomingMessage, grant: Grant) => { const out: Record<string, string> = {}; for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string' && !HOP.has(name.toLowerCase())) out[name] = value; return { ...out, ...grant.headers, host: grant.upstream.host }; };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', base);
    const deny = () => { res.writeHead(404, { 'cache-control': 'no-store' }).end('This private window is closed.'); };
    const entry = url.pathname.match(/^\/w\/([A-Za-z0-9_-]{43})$/);
    if (entry) {
      sweep();
      const grant = [...grants].find(item => item.ticket === entry[1]);
      if (!grant || req.method !== 'GET') return deny();
      // Single use: the ticket dies here and only this browser holds the session that replaces it.
      grant.ticket = null; grant.session = randomBytes(32).toString('base64url');
      res.writeHead(303, { location: '/', 'set-cookie': `${COOKIE}=${grant.session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.max(1, Math.ceil((grant.expiresAt - now()) / 1000))}${base.protocol === 'https:' ? '; Secure' : ''}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end();
      return;
    }
    const grant = bySession(req);
    if (!grant || req.method !== 'GET') return deny();
    if (url.pathname === '/' && !url.search) {
      const nonce = randomBytes(16).toString('base64');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'content-security-policy': `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self' ${base.protocol === 'https:' ? 'wss:' : 'ws:'}//${base.host}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` }).end(page(grant.secret, nonce));
      return;
    }
    if (!SCRIPT.test(url.pathname) || url.pathname.includes('..') || url.search) return deny();
    const send = grant.upstream.protocol === 'https:' ? httpsRequest : httpRequest;
    const upstream = send({ protocol: grant.upstream.protocol, hostname: grant.upstream.hostname, port: grant.upstream.port || undefined, path: url.pathname, method: req.method, headers: forwardHeaders(req, grant), timeout: 15_000 }, answer => {
      // An upstream redirect could lead the owner's browser off the relay, so it is not followed or passed on.
      if ((answer.statusCode ?? 502) >= 300) { answer.resume(); res.writeHead(502, { 'cache-control': 'no-store' }).end(); return; }
      const headers: Record<string, string | string[]> = {}; for (const [name, value] of Object.entries(answer.headers)) if (value !== undefined && !['set-cookie', 'location', 'connection', 'keep-alive', 'transfer-encoding'].includes(name)) headers[name] = value;
      res.writeHead(answer.statusCode ?? 502, { ...headers, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); answer.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy()); upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    upstream.end();
  });
  // The stream itself is a WebSocket: the upgrade is tunnelled byte for byte and cut the moment the grant ends.
  server.on('upgrade', (req, socket, head) => {
    const grant = bySession(req);
    // The owner's cookie, the relay's own page as the caller, and the one socket path. A page on another site cannot open it.
    if (!grant || req.headers.origin !== base.origin || req.url !== SOCKET) { socket.destroy(); return; }
    const secure = grant.upstream.protocol === 'https:', port = Number(grant.upstream.port || (secure ? 443 : 80));
    const peer = secure ? tlsConnect({ host: grant.upstream.hostname, port, servername: grant.upstream.hostname }) : netConnect({ host: grant.upstream.hostname, port });
    const headers = { ...forwardHeaders(req, grant), connection: 'Upgrade', upgrade: 'websocket' };
    const close = () => { peer.destroy(); socket.destroy(); clearInterval(watch); };
    const watch = setInterval(() => { if (!grants.has(grant) || grant.expiresAt <= now()) close(); }, 500);
    peer.on(secure ? 'secureConnect' : 'connect', () => {
      peer.write(`GET ${SOCKET} HTTP/1.1\r\n${Object.entries(headers).map(([name, value]) => `${name}: ${String(value).replace(/[\r\n]/g, '')}`).join('\r\n')}\r\n\r\n`);
      if (head.length) peer.write(head);
      peer.pipe(socket); socket.pipe(peer);
    });
    peer.on('error', close); socket.on('error', close); peer.on('close', close); socket.on('close', close);
  });
  return {
    server, active: () => { sweep(); return grants.size; },
    issue(target) {
      const upstream = new URL(target.upstream);
      if (upstream.pathname !== '/' || upstream.search || upstream.username || upstream.password) throw new Error('The stream address must be an origin only.');
      if (upstream.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(upstream.hostname)) throw new Error('The stream address must be https.');
      const grant: Grant = { upstream, secret: target.secret, headers: { ...target.headers }, expiresAt: now() + target.ttlMs, ticket: randomBytes(32).toString('base64url'), session: null };
      grants.add(grant);
      return { url: `${base.origin}/w/${grant.ticket}`, revoke: () => { grants.delete(grant); } };
    },
  };
}
