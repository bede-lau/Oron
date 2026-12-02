/**
 * Sign-in over HTTP on the new host:
 *
 *   GET  /host-auth/signin    opens an attempt and sends the browser to the configured authorization endpoint
 *   GET  /host-auth/callback  the provider's redirect: finishes the attempt and starts the server-side session
 *   GET  /host-auth/signout   a page with a button (a link cannot sign anyone out)
 *   POST /host-auth/signout   ends the session on the server and clears the cookie
 *
 * With no runtime every step is 404. `code` and `state` arrive in the callback's query because the protocol
 * puts them there; both are single use, and the response is a redirect to a fixed local path, so they do not
 * stay in the address bar. No response carries a token, and failures say only that sign-in did not finish.
 */
import { requestFacts, sameOriginPost, type LinkStore } from '../identity-link/contract';
import { OIDC_PATHS, type OidcSettings } from './config';
import { beginSignIn, completeSignIn, flowCookie, FLOW_COOKIE_PREFIX, safeReturnPath, type OidcDeps } from './flow';
import { cookieValue, createSession, endSession, sessionCookie, SESSION_COOKIE, verifySession } from './session';

export type HostAuthRuntime = { settings: OidcSettings; store: LinkStore; deps: OidcDeps; now?: () => number };
export const MAX_OPEN_ATTEMPTS = 4;

const PRIVATE = {
  'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
} as const;
const CLOSED = "default-src 'none'; frame-ancestors 'none'";
function respond(status: number, type: string | null, body: string | null, extra: Record<string, string> = {}, cookies: string[] = []) {
  const headers = new Headers({ ...PRIVATE, 'Content-Security-Policy': CLOSED, ...(type ? { 'Content-Type': type } : {}), ...extra });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(body, { status, headers });
}
const plain = (status: number, message: string, cookies?: string[], extra?: Record<string, string>) => respond(status, 'text/plain; charset=utf-8', message, extra, cookies);
const json = (status: number, value: unknown, cookies?: string[]) => respond(status, 'application/json; charset=utf-8', JSON.stringify(value), {}, cookies);
const redirect = (location: string, cookies: string[]) => respond(303, null, null, { Location: location }, cookies);
const nonce = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));

const SIGNOUT_SCRIPT = `(function(){
var status=document.getElementById('status'),button=document.getElementById('signout');
button.addEventListener('click',function(){
button.disabled=true;
fetch('${OIDC_PATHS.signout}',{method:'POST',credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{'content-type':'application/json'},body:'{}'})
.then(function(response){return response.json();})
.then(function(result){if(result&&result.ok){location.replace(document.getElementById('next').textContent);}else{status.textContent='Not signed out. Try again.';button.disabled=false;}})
.catch(function(){status.textContent='Not signed out. Try again.';button.disabled=false;});
});
})();`;
const esc = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function openAttempts(request: Request) {
  return (request.headers.get('cookie') ?? '').split(';').map(part => part.trim().split('=')[0]).filter(name => name.startsWith(FLOW_COOKIE_PREFIX)).map(name => name.slice(FLOW_COOKIE_PREFIX.length)).filter(id => /^[A-Za-z0-9_-]{43}$/.test(id));
}

/** Serves one sign-in step. `resolveRuntime` returning null means the host has no sign-in configured: 404. */
export async function hostAuthRoute(request: Request, action: string, resolveRuntime: () => Promise<HostAuthRuntime | null> | HostAuthRuntime | null): Promise<Response> {
  try {
    const rt = await resolveRuntime();
    if (!rt) return plain(404, 'Not found.');
    const { settings, store } = rt, now = rt.now?.() ?? Date.now(), url = new URL(request.url), get = request.method === 'GET', post = request.method === 'POST';
    const only = (...names: string[]) => [...url.searchParams.keys()].every(name => names.includes(name)) && new Set(url.searchParams.keys()).size === [...url.searchParams.keys()].length;

    if (action === 'signin') {
      if (!get) return plain(405, 'Method not allowed.', [], { Allow: 'GET' });
      if (!only('return_to')) return plain(400, 'This address takes no other parameters.');
      const started = await beginSignIn(store, settings, { returnTo: url.searchParams.get('return_to') }, now);
      if (!started) return plain(429, 'Too many sign-ins are in progress. Try again in a few minutes.', [], { 'Retry-After': String(Math.ceil((settings.config.flowTtlMs ?? 600_000) / 1000)) });
      const open = openAttempts(request);
      return redirect(started.authorizationUrl, [...(open.length >= MAX_OPEN_ATTEMPTS ? open : []).map(id => flowCookie(id, '', 0)), started.cookie]);
    }
    if (action === 'callback') {
      if (!get) return plain(405, 'Method not allowed.', [], { Allow: 'GET' });
      const one = (name: string) => { const values = url.searchParams.getAll(name); return values.length === 1 ? values[0] : values.length ? undefined : null; };
      const state = one('state'), code = one('code'), error = one('error');
      // A repeated parameter is ambiguous and refused outright.
      if (state === undefined || code === undefined || error === undefined) return plain(400, 'Sign-in did not finish. Start again.');
      const result = await completeSignIn(store, settings, rt.deps, { state, code, error, cookieOf: name => cookieValue(request.headers.get('cookie'), name) }, now);
      const clear = result.attemptId ? [flowCookie(result.attemptId, '', 0)] : [];
      if (!result.ok) return plain(result.reason === 'invalid_request' ? 400 : 403, 'Sign-in did not finish. Start again.', clear);
      const session = await createSession(store, settings.config, result.identity, result.tokenExpiresAt, now);
      if (!session) return plain(500, 'Sign-in did not finish. Start again.', clear);
      return redirect(result.returnTo, [...clear, sessionCookie(session.secret, Math.max(1, Math.ceil((session.expiresAt - now) / 1000)))]);
    }
    if (action === 'signout') {
      if (get) {
        if (!only('return_to')) return plain(400, 'This address takes no other parameters.');
        const n = nonce(), signedIn = !!await verifySession(store, settings.config, request.headers.get('cookie'), now);
        const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Sign out of Oron</title><style nonce="${n}">body{font:16px system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem .8rem}</style></head>`
          + `<body><h1>Sign out of Oron</h1><p id="status">${signedIn ? 'You are signed in on this site.' : 'You are not signed in on this site.'}</p><button id="signout">Sign out</button><span id="next" hidden>${esc(safeReturnPath(url.searchParams.get('return_to')))}</span><script nonce="${n}">${SIGNOUT_SCRIPT}</script></body></html>`;
        return respond(200, 'text/html; charset=utf-8', body, { 'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${n}'; style-src 'nonce-${n}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'` });
      }
      if (!post) return plain(405, 'Method not allowed.', [], { Allow: 'GET, POST' });
      if (url.search) return plain(400, 'This address takes no parameters.');
      if (!sameOriginPost(requestFacts(request), settings.config.origin) || !/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return json(403, { ok: false });
      await endSession(store, request.headers.get('cookie'));
      // The cookie is cleared whether or not a session was found: the browser ends up signed out either way.
      return json(200, { ok: true }, [`${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`]);
    }
    return plain(404, 'Not found.');
  } catch {
    // No detail: a failure here must not describe a key, a token, a store or an account.
    return plain(500, 'The sign-in step failed.');
  }
}

/** The verified identity of a request, for the composition and for the account link's `session` port. */
export async function requestIdentity(rt: Pick<HostAuthRuntime, 'settings' | 'store' | 'now'>, cookieHeader: string | null) {
  return verifySession(rt.store, rt.settings.config, cookieHeader, rt.now?.() ?? Date.now());
}
