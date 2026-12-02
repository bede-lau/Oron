/**
 * The account link over HTTP. One handler serves the steps of whichever role the host's runtime names:
 *
 *   new host   GET  begin    shows the verified provider account and a start button
 *              POST begin    opens a challenge, sets the flow cookie, returns the confirmation code
 *              GET  return   page whose script takes the proof from the fragment and clears the fragment
 *              POST confirm  redeems the proof for the flow that opened the challenge
 *   Sites      GET  approve  page whose script takes the challenge from the fragment
 *              POST prepare  derives the signed-in Sites account and issues a one-time form token
 *              POST approve  issues the proof inside an allow-listed return address
 *
 * Nothing is read from a query string, and a request that has one is refused. The account on each side comes
 * from that side's verified session. Every response is private, uncached and sends no referrer.
 */
import { failed, requestFacts, sameOriginPost, targetById, TOKEN, LINK_LIMITS, type Failed, type IdentityLinkConfig, type LinkFailure, type LinkStore, type VerifiedIdentity } from './contract';
import { approveLink, prepareApproval, type LegacyPorts } from './legacy-host';
import { beginLink, redeemLink, resolveLinkedAccount, type AccountDirectory } from './new-host';
import type { ProofSigner, ProofVerificationKey } from './proof';

export const LINK_PATHS = { begin: '/account-link/begin', approve: '/account-link/approve', prepare: '/account-link/prepare', return: '/account-link/return', confirm: '/account-link/confirm' } as const;
/** One cookie per open challenge, so two tabs do not overwrite each other. `__Host-` forces Secure, host-only, Path=/. */
export const FLOW_COOKIE_PREFIX = '__Host-oron-link-';
export const MAX_OPEN_FLOWS = 4;
const MAX_BODY_CHARS = 4096;

/** A provider session the host has verified for this request. `label` is display only. */
export type VerifiedSession = { identity: VerifiedIdentity; label?: string | null };
export type NewHostRuntime = {
  role: 'new-host';
  config: IdentityLinkConfig;
  store: LinkStore;
  /** This host's own entry in `config.targets`. */
  targetId: string;
  keys: ReadonlyArray<ProofVerificationKey>;
  directory: AccountDirectory;
  /** Verifies the provider session of this request server side, or returns null. */
  session(request: Request): Promise<VerifiedSession | null>;
  now?: () => number;
};
export type LegacyRuntime = {
  role: 'legacy';
  config: IdentityLinkConfig;
  store: LinkStore;
  signer: ProofSigner;
  ports: LegacyPorts;
  /** Display name of the signed-in Sites account. Display only. */
  label?: () => Promise<string | null>;
  now?: () => number;
};
export type IdentityLinkRuntime = NewHostRuntime | LegacyRuntime;

const PRIVATE = {
  'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
} as const;
const STATUS: Partial<Record<LinkFailure, number>> = { not_configured: 404, request_rejected: 403, not_signed_in: 401, invalid_request: 400 };
const statusOf = (reason: LinkFailure) => STATUS[reason] ?? 409;

function respond(status: number, type: string, body: string, extra: Record<string, string> = {}, cookies: string[] = []) {
  const headers = new Headers({ ...PRIVATE, 'Content-Type': type, ...extra });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(body, { status, headers });
}
const plain = (status: number, message: string, extra?: Record<string, string>) => respond(status, 'text/plain; charset=utf-8', message, { 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", ...extra });
const json = (status: number, value: unknown, cookies?: string[]) => respond(status, 'application/json; charset=utf-8', JSON.stringify(value), { 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" }, cookies);
const refused = (failure: Failed, cookies?: string[]) => json(statusOf(failure.reason), failure, cookies);

const esc = (value: unknown) => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const nonce = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
function page(status: number, title: string, body: string, script?: string, cookies?: string[]) {
  const n = nonce();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title>`
    + `<style nonce="${n}">body{font:16px system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem}dt{font-weight:600;margin-top:.6rem}dd{margin:0;word-break:break-all}.code{font:600 1.6rem ui-monospace,monospace;letter-spacing:.15em}button,input{font:inherit;padding:.5rem .8rem}</style></head>`
    + `<body><h1>${esc(title)}</h1>${body}${script ? `<script nonce="${n}">${script}</script>` : ''}</body></html>`;
  const policy = `default-src 'none'; script-src 'nonce-${n}'; style-src 'nonce-${n}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
  return respond(status, 'text/html; charset=utf-8', html, { 'Content-Security-Policy': policy }, cookies);
}

const flowCookie = (challengeId: string, value: string, maxAgeSeconds: number) => `${FLOW_COOKIE_PREFIX}${challengeId}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
/** The open flows of this browser on this host: challenge ID to its verifier and form token. A repeated name is void. */
function flows(request: Request) {
  const found = new Map<string, { verifier: string; csrfToken: string } | null>();
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('='), name = part.slice(0, at).trim(), value = part.slice(at + 1).trim();
    if (at < 0 || !name.startsWith(FLOW_COOKIE_PREFIX)) continue;
    const id = name.slice(FLOW_COOKIE_PREFIX.length), [verifier, csrfToken, ...rest] = value.split('.');
    const valid = TOKEN.test(id) && TOKEN.test(verifier ?? '') && TOKEN.test(csrfToken ?? '') && rest.length === 0;
    found.set(id, valid && !found.has(id) ? { verifier, csrfToken } : null);
  }
  return found;
}

async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

const identityList = (session: VerifiedSession) => `<dl id="provider-account"><dt>Sign-in provider</dt><dd>${esc(session.identity.issuer)}</dd><dt>Client</dt><dd>${esc(session.identity.audience)}</dd><dt>Account ID at the provider</dt><dd>${esc(session.identity.subject)}</dd>${session.label ? `<dt>Shown as</dt><dd>${esc(session.label)}</dd>` : ''}</dl>`;

/**
 * Browser step on the new host. The fragment is removed from the address before anything else happens, and
 * the proof then lives only in this closure until the person presses the button.
 */
export const RETURN_SCRIPT = `(function(){
var hash=location.hash;
history.replaceState(null,'',location.pathname);
var status=document.getElementById('status'),button=document.getElementById('confirm'),stated=document.getElementById('stated');
var match=/^#proof=([A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+)$/.exec(hash);
if(!match){status.textContent='No link proof arrived. Start again from this site.';return;}
var proof=match[1],claims;
try{claims=JSON.parse(atob(proof.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));}catch(e){claims=null;}
var open=JSON.parse(document.getElementById('flows').textContent);
if(!claims||typeof claims.challenge!=='string'||!Object.prototype.hasOwnProperty.call(open,claims.challenge)){status.textContent='This browser did not start that link, or it has expired. Start again from this site.';return;}
var token=open[claims.challenge];
stated.textContent=String(claims.sub)+' ('+String(claims.role)+')';
document.getElementById('review').hidden=false;
status.textContent='Check both accounts, then confirm.';
button.addEventListener('click',function(){
button.disabled=true;
var body=JSON.stringify({challenge:claims.challenge,csrfToken:token,proof:proof});
proof=null;token=null;
fetch('${LINK_PATHS.confirm}',{method:'POST',credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{'content-type':'application/json'},body:body})
.then(function(response){return response.json();})
.then(function(result){status.textContent=result&&result.ok?'Linked. This sign-in now opens Oron account '+result.account.userId+' ('+result.account.role+').':'Not linked ('+String(result&&result.reason||'unavailable, try again shortly')+'). Start again from this site.';})
.catch(function(){status.textContent='Not linked. Start again from this site.';});
});
})();`;

/**
 * Start button on the new host. It is a fetch and not a form: under `Referrer-Policy: no-referrer` a browser
 * sends `Origin: null` with a form post, even a same-origin one, and the begin step refuses that.
 */
export const BEGIN_SCRIPT = `(function(){
var status=document.getElementById('status'),button=document.getElementById('start');
button.addEventListener('click',function(){
button.disabled=true;
fetch('${LINK_PATHS.begin}',{method:'POST',credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{'content-type':'application/json'},body:'{}'})
.then(function(response){return response.json();})
.then(function(started){
if(!started||!started.ok){status.textContent='Link not started ('+String(started&&started.reason||'unavailable, try again shortly')+').';return;}
document.getElementById('code').textContent=started.code;
document.getElementById('approve-new-tab').href=started.approveUrl;
document.getElementById('approve-same-tab').href=started.approveUrl;
document.getElementById('intro').hidden=true;
document.getElementById('started').hidden=false;
status.textContent='';
})
.catch(function(){status.textContent='Link not started.';});
});
})();`;

/** Browser step on Sites. The challenge reference arrives in the fragment and is removed from the address at once. */
export const APPROVE_SCRIPT = `(function(){
var hash=location.hash;
history.replaceState(null,'',location.pathname);
var status=document.getElementById('status'),form=document.getElementById('approve'),code=document.getElementById('code');
var input=new URLSearchParams(hash.slice(1));
function post(path,body){return fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(function(response){return response.json();});}
if(!input.get('challenge')){status.textContent='Nothing to approve. Start from the new site.';return;}
post('${LINK_PATHS.prepare}',{challenge:input.get('challenge'),target:input.get('target'),binding:input.get('binding')}).then(function(prepared){
if(!prepared||!prepared.ok){status.textContent=prepared&&prepared.reason==='not_signed_in'?'Sign in to Oron here first, then start again from the new site.':'This link cannot be approved ('+String(prepared&&prepared.reason||'unavailable, try again shortly')+').';return;}
document.getElementById('account').textContent=prepared.account.userId+' ('+prepared.account.role+')'+(prepared.account.label?', shown as '+prepared.account.label:'');
document.getElementById('target').textContent=prepared.target.origin;
form.hidden=false;
status.textContent='Type the code shown on the new site. Only approve a link you started yourself.';
form.addEventListener('submit',function(event){
event.preventDefault();
document.getElementById('submit').disabled=true;
post('${LINK_PATHS.approve}',{csrfToken:prepared.csrfToken,code:code.value}).then(function(approved){
if(approved&&approved.ok){location.replace(approved.returnUrl);return;}
form.hidden=true;status.textContent='Not approved ('+String(approved&&approved.reason)+'). Start again from the new site.';
});
});
}).catch(function(){status.textContent='This link cannot be approved.';});
})();`;

async function newHost(request: Request, step: string, rt: NewHostRuntime): Promise<Response | null> {
  const target = targetById(rt.config, rt.targetId), now = rt.now?.() ?? Date.now();
  // The routes are fixed, so a target that returns somewhere else is not this host.
  if (!target || target.returnPath !== LINK_PATHS.return) return null;
  const get = request.method === 'GET', post = request.method === 'POST';
  const sameOrigin = () => sameOriginPost(requestFacts(request), target.origin);
  const signedOut = () => page(401, 'Link your Oron account', '<p>Sign in on this site first, then open this page again.</p>');

  if (step === 'begin' && get) {
    const session = await rt.session(request);
    if (!session) return signedOut();
    const linked = await resolveLinkedAccount(rt.store, rt.config, session.identity, now);
    if (linked) return page(200, 'Already linked', `<p>This sign-in already opens Oron account <strong id="linked">${esc(linked.userId)} (${esc(linked.role)})</strong>. A link is permanent.</p>${identityList(session)}`);
    const body = `<p>You are signed in here as:</p>${identityList(session)}`
      + `<div id="intro"><p>Continue only if this is the sign-in you want to use for your existing Oron account. The link is permanent.</p><button id="start">Start linking</button></div>`
      + `<div id="started" hidden><p>Your confirmation code:</p><p class="code" id="code"></p>`
      + `<p>Open Oron on its current site, <strong id="legacy-origin">${esc(rt.config.legacyOrigin)}</strong>, check the account shown there, and type this code. Do not share the code or type it for anyone else.</p>`
      + `<p><a id="approve-new-tab" target="_blank" rel="noopener noreferrer">Open Oron in a new tab</a> (keeps this code visible)</p>`
      + `<p><a id="approve-same-tab" rel="noreferrer">Continue in this tab</a> (note the code first)</p></div><p id="status"></p>`;
    return page(200, 'Link your Oron account', body, BEGIN_SCRIPT);
  }
  if (step === 'begin' && post) {
    if (!sameOrigin()) return refused(failed('request_rejected'));
    if (!await jsonBody(request)) return refused(failed('invalid_request'));
    const session = await rt.session(request);
    if (!session) return refused(failed('not_signed_in'));
    const started = await beginLink(rt.store, rt.config, { identity: session.identity, targetId: target.id, request: requestFacts(request) }, now);
    if (!started.ok) return refused(started);
    // Too many open flows in one browser: the older ones are dropped rather than left to accumulate.
    const open = [...flows(request).keys()];
    const cookies = (open.length >= MAX_OPEN_FLOWS ? open : []).map(id => flowCookie(id, '', 0));
    cookies.push(flowCookie(started.challengeId, `${started.verifier}.${started.csrfToken}`, Math.max(1, Math.ceil((started.expiresAt - now) / 1000))));
    // The verifier and the form token go only into the cookie. The page gets the code and the Sites address.
    return json(200, { ok: true, code: started.code, approveUrl: started.approveUrl, expiresAt: started.expiresAt }, cookies);
  }
  if (step === 'return' && get) {
    const session = await rt.session(request);
    if (!session) return signedOut();
    const open: Record<string, string> = {};
    for (const [id, flow] of flows(request)) if (flow) open[id] = flow.csrfToken;
    const body = `<p id="status">Checking\u2026</p><div id="review" hidden><p>This sign-in at <strong id="new-origin">${esc(target.origin)}</strong>:</p>${identityList(session)}<p>will permanently open this Oron account from <strong id="legacy-origin">${esc(rt.config.legacyOrigin)}</strong> (as stated by the proof, verified when you confirm):</p><p><strong id="stated"></strong></p><button id="confirm">Link these accounts</button></div>`
      + `<script type="application/json" id="flows">${JSON.stringify(open).replace(/</g, '\\u003c')}</script>`;
    return page(200, 'Finish linking', body, RETURN_SCRIPT);
  }
  if (step === 'confirm' && post) {
    if (!sameOrigin()) return refused(failed('request_rejected'));
    const body = await jsonBody(request);
    if (!body || typeof body.challenge !== 'string' || !TOKEN.test(body.challenge)) return refused(failed('invalid_request'));
    const flow = flows(request).get(body.challenge);
    if (!flow) return refused(failed('wrong_session'));
    // From here the flow is over whatever happens: its cookie is cleared on every outcome.
    const clear = [flowCookie(body.challenge, '', 0)];
    const session = await rt.session(request);
    if (!session) return refused(failed('not_signed_in'), clear);
    const result = await redeemLink(rt.store, rt.config, rt.keys, rt.directory, { identity: session.identity, targetId: target.id, verifier: flow.verifier, csrfToken: body.csrfToken, proof: body.proof, request: requestFacts(request) }, now);
    if (!result.ok) return refused(result, clear);
    return json(200, { ok: true, account: { userId: result.account.userId, role: result.account.role } }, clear);
  }
  return step === 'begin' ? plain(405, 'Method not allowed.', { Allow: 'GET, POST' }) : step === 'return' ? plain(405, 'Method not allowed.', { Allow: 'GET' }) : step === 'confirm' ? plain(405, 'Method not allowed.', { Allow: 'POST' }) : null;
}

async function legacy(request: Request, step: string, rt: LegacyRuntime): Promise<Response | null> {
  if (rt.config.legacyApprovePath !== LINK_PATHS.approve) return null;
  const now = rt.now?.() ?? Date.now(), get = request.method === 'GET', post = request.method === 'POST';
  const sameOrigin = () => sameOriginPost(requestFacts(request), rt.config.legacyOrigin);

  if (step === 'approve' && get) {
    // Static: the account and the target are filled in from the prepare step, never from the address.
    const body = `<p id="status">Checking\u2026</p><form id="approve" hidden><dl><dt>Your Oron account here, at <span id="legacy-origin">${esc(rt.config.legacyOrigin)}</span></dt><dd id="account"></dd><dt>Will be linked for sign-in at</dt><dd id="target"></dd></dl>`
      + `<p><label for="code">Confirmation code</label><br><input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16" required></p><button id="submit">Approve this link</button></form>`;
    return page(200, 'Link a new sign-in to Oron', body, APPROVE_SCRIPT);
  }
  if (step === 'prepare' && post) {
    if (!sameOrigin()) return refused(failed('request_rejected'));
    const body = await jsonBody(request);
    if (!body) return refused(failed('invalid_request'));
    const prepared = await prepareApproval(rt.store, rt.config, rt.ports, { challengeId: body.challenge, targetId: body.target, binding: body.binding }, now);
    if (!prepared.ok) return refused(prepared);
    const label = rt.label ? await rt.label() : null;
    return json(200, { ok: true, csrfToken: prepared.csrfToken, account: { userId: prepared.userId, role: prepared.role, label: label ? label.slice(0, LINK_LIMITS.maxIdChars) : null }, target: { origin: prepared.target.origin }, expiresAt: prepared.expiresAt });
  }
  if (step === 'approve' && post) {
    if (!sameOrigin()) return refused(failed('request_rejected'));
    const body = await jsonBody(request);
    if (!body) return refused(failed('invalid_request'));
    const approved = await approveLink(rt.store, rt.config, rt.signer, rt.ports, { csrfToken: body.csrfToken, code: body.code, request: requestFacts(request) }, now);
    if (!approved.ok) return refused(approved);
    // The proof travels only inside this address, in its fragment. The script navigates to it; nothing stores it.
    return json(200, { ok: true, returnUrl: approved.returnUrl });
  }
  return step === 'approve' ? plain(405, 'Method not allowed.', { Allow: 'GET, POST' }) : step === 'prepare' ? plain(405, 'Method not allowed.', { Allow: 'POST' }) : null;
}

/**
 * Serves one step. `resolveRuntime` is the host's answer to "is the link configured here, and as what";
 * null, a step of the other role, or an unknown step is 404.
 */
export async function accountLinkRoute(request: Request, step: string, resolveRuntime: () => Promise<IdentityLinkRuntime | null> | IdentityLinkRuntime | null): Promise<Response> {
  const notFound = () => plain(404, 'Not found.');
  try {
    const runtime = await resolveRuntime();
    if (!runtime) return notFound();
    if (new URL(request.url).search) return plain(400, 'This address takes no parameters.');
    return (runtime.role === 'new-host' ? await newHost(request, step, runtime) : await legacy(request, step, runtime)) ?? notFound();
  } catch {
    // No detail: a failure here must not describe a key, a store or an account.
    return plain(500, 'The link step failed.');
  }
}

/**
 * For the new host's composition: the trusted identity headers of a request, in the shape
 * `app/chatgpt-auth.ts` reads. The account ID is the canonical legacy ID from the mapping and nothing else.
 * `displayEmail` is shown to the person and is never an account key.
 */
export async function linkedIdentityHeaders(rt: Pick<NewHostRuntime, 'store' | 'config' | 'now'>, session: VerifiedSession | null, displayEmail: string): Promise<Headers> {
  const trusted = new Headers();
  if (!session) return trusted;
  const account = await resolveLinkedAccount(rt.store, rt.config, session.identity, rt.now?.() ?? Date.now());
  if (!account) return trusted;
  trusted.set('oai-authenticated-user-id', account.userId);
  trusted.set('oai-authenticated-user-email', displayEmail);
  return trusted;
}
