// Files this adapter writes into a sandbox: the browser request gate (a declarativeNetRequest extension) and the
// page inspector (a DevTools-protocol client bound to loopback inside the VM). No key or owner data is in either.

/** The gate extension's public key and the id Chrome derives from it. Public values: they pin one exact extension, they unlock nothing. */
export const GATE_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqnd11xIjO+dGcLawxIwCOC/Hgqo8aUIawciiNG+KBHB59O0Pgywb0kXMj5tDr+HPJWqW+RmxnDGSnAS0+a9ISk8EP9na/NCVPsq5vshetSZ5onB5onjZEzzNaI0mauzQYa0ariw/gLfF8uKz2j1Cpnw6UfVubbzDSbvufdC+e7aKqUb8PjEeIWEkGeh9ysDB+noxQe+IpBGZEmMxIOK6ai5YySk4CMnQmcujwcG7isSCO5pAgi0ozUybyduZ5fz6qXXJk4Qf+kIN3U80GNJOwp/yQY5yDhiobg1ANjkwx5TzeAOe0za3+igzVpgikyLp0Wot+GQZxW6qLIl6mGnIOwIDAQAB';
export const GATE_ID = 'imdomboaegoedpfiooapcebfnafhbcob';
/** The extension's own private page: the same gate functions without depending on the service worker, which Chrome may stop at any time.
 *  It is not web accessible, so no page from a store can open, frame or fetch it. */
export const GATE_CONTROL = '<!doctype html><meta charset="utf-8"><title>Oron gate control</title><script src="gate.js"></script>';
/** `handoff` adds the two rule sets a private owner window uses. They are disabled until the adapter switches to them. */
export const gateManifest = (handoff = false) => JSON.stringify({
  manifest_version: 3, name: 'Oron request gate', version: '1.0', key: GATE_KEY,
  // The feedback permission lets the adapter ask which rule a hypothetical request would match, without sending one.
  permissions: ['declarativeNetRequest', 'declarativeNetRequestFeedback'], host_permissions: ['<all_urls>'],
  background: { service_worker: 'gate.js' },
  declarative_net_request: { rule_resources: [{ id: 'gate', enabled: true, path: 'rules.json' }, ...(handoff ? [{ id: 'sign_in', enabled: false, path: 'sign_in.json' }, { id: 'checkout', enabled: false, path: 'checkout.json' }] : [])] },
});
/** Answers the readiness probe from the loaded extension itself. No request is made. */
export const GATE_WORKER = `self.oronGate = async (origin) => {
  const sets = await chrome.declarativeNetRequest.getEnabledRulesets();
  const ask = async (url, method, type) => { const r = await chrome.declarativeNetRequest.testMatchOutcome({ url, method, type }); return r.matchedRules.map(rule => rule.ruleId); };
  return { sets, read: await ask(origin + '/', 'get', 'main_frame'), write: await ask(origin + '/x', 'post', 'xmlhttprequest'), form: await ask(origin + '/x', 'post', 'main_frame'), offsite: await ask('https://gate-probe.invalid/', 'get', 'main_frame'), offsiteData: await ask('https://gate-probe.invalid/x', 'get', 'xmlhttprequest'), asset: await ask('https://gate-probe.invalid/x.png', 'get', 'image') };
};
// Exactly one rule set is ever in force. These functions also load in the extension's control page, so a stopped worker loses nothing.
self.oronGateMode = async (mode) => {
  const all = ['gate', 'sign_in', 'checkout'];
  if (!all.includes(mode)) throw new Error('mode');
  await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: all.filter(id => id !== mode), enableRulesetIds: [mode] });
  return { sets: await chrome.declarativeNetRequest.getEnabledRulesets() };
};
setInterval(() => { chrome.runtime.getPlatformInfo(() => undefined); }, 20000);`;

const ALL = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'];
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Asset hosts are plain DNS names; anything else is a configuration error. */
export function checkAssetHosts(hosts: string[]): string[] {
  if (hosts.length > 20 || !hosts.every(host => typeof host === 'string' && HOST.test(host))) throw new Error('Asset hosts must be at most 20 plain host names.');
  return hosts;
}
/** Before any request leaves the browser: everything is blocked, then only reads are allowed back.
 *  Pages, frames and data requests only on the exact origin; passive assets only from the listed asset hosts; nothing that is not GET or HEAD. */
export function gateRules(origin: string, assetHosts: string[] = []): string {
  const exact = new URL(origin);
  if (exact.origin !== origin || exact.protocol !== 'https:') throw new Error('The gate needs an exact https origin.');
  const assets = checkAssetHosts(assetHosts);
  return JSON.stringify([
    { id: 1, priority: 1, action: { type: 'block' }, condition: { urlFilter: '*', resourceTypes: ALL } },
    ...(assets.length ? [{ id: 2, priority: 2, action: { type: 'allow' }, condition: { urlFilter: '|https://', requestDomains: assets, requestMethods: ['get'], resourceTypes: ['stylesheet', 'script', 'image', 'font', 'media'] } }] : []),
    { id: 3, priority: 3, action: { type: 'allow' }, condition: { urlFilter: `|${origin}/`, requestMethods: ['get', 'head'], resourceTypes: ALL.filter(type => !['websocket', 'webtransport', 'ping', 'csp_report', 'object'].includes(type)) } },
  ]);
}

/** Rules while the owner has a private window: the store, its asset hosts and the listed extra hosts (sign-in or payment
 *  providers) over https, any method. Everything else stays blocked. Never in force while Oron reads or acts. */
export function windowRules(origin: string, assetHosts: string[], extraHosts: string[]): string {
  const exact = new URL(origin);
  if (exact.origin !== origin || exact.protocol !== 'https:') throw new Error('The gate needs an exact https origin.');
  return JSON.stringify([
    { id: 1, priority: 1, action: { type: 'block' }, condition: { urlFilter: '*', resourceTypes: ALL } },
    { id: 2, priority: 2, action: { type: 'allow' }, condition: { urlFilter: '|https://', requestDomains: [exact.hostname, ...checkAssetHosts(assetHosts), ...checkAssetHosts(extraHosts)], resourceTypes: ALL } },
  ]);
}

/** Usage: cdp.py location | hit X Y W H | gatecheck ORIGIN | gatemode NAME | project [PROFILE.json] | navigate FILE. Prints one JSON line. Standard library only. */
export const CDP_SCRIPT = String.raw`import base64, json, os, socket, struct, sys, time, urllib.parse, urllib.request

def targets(kind='page'):
    with urllib.request.urlopen('http://127.0.0.1:9222/json', timeout=4) as r:
        return [t for t in json.load(r) if t.get('type') == kind]

class WS:
    def __init__(self, url):
        rest = url.split('://', 1)[1]
        hostport, path = rest.split('/', 1)
        host, port = hostport.split(':')
        self.s = socket.create_connection((host, int(port)), timeout=6)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall(('GET /%s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n' % (path, hostport, key)).encode())
        buf = b''
        while b'\r\n\r\n' not in buf:
            chunk = self.s.recv(4096)
            if not chunk: raise RuntimeError('handshake')
            buf += chunk
        if b' 101 ' not in buf.split(b'\r\n', 1)[0]: raise RuntimeError('handshake')
        self.buf = buf.split(b'\r\n\r\n', 1)[1]
    def need(self, n):
        while len(self.buf) < n:
            chunk = self.s.recv(65536)
            if not chunk: raise RuntimeError('closed')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out
    def send(self, text):
        data = text.encode(); mask = os.urandom(4); n = len(data)
        head = b'\x81' + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack('>H', n) if n < 65536 else bytes([0x80 | 127]) + struct.pack('>Q', n))
        self.s.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))
    def recv(self):
        message = b''
        while True:
            b0, b1 = self.need(2)
            n = b1 & 0x7f
            if n == 126: n = struct.unpack('>H', self.need(2))[0]
            elif n == 127: n = struct.unpack('>Q', self.need(8))[0]
            if n > 4000000: raise RuntimeError('large')
            payload = self.need(n)
            op = b0 & 0x0f
            if op == 8: raise RuntimeError('closed')
            if op in (0, 1): message += payload
            if op in (0, 1) and b0 & 0x80: return message.decode('utf-8', 'replace')

def call(target, method, params):
    ws = WS(target['webSocketDebuggerUrl'])
    ws.send(json.dumps({'id': 1, 'method': method, 'params': params}))
    while True:
        reply = json.loads(ws.recv())
        if reply.get('id') == 1:
            if 'error' in reply: raise RuntimeError('cdp')
            return reply.get('result', {})

def one_page():
    pages = targets()
    if len(pages) != 1: raise RuntimeError('pages')
    return pages[0]

def evaluate(expression, wait=False, target=None):
    ws = WS((target or one_page())['webSocketDebuggerUrl'])
    ws.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {'expression': expression, 'returnByValue': True, 'awaitPromise': wait}}))
    while True:
        reply = json.loads(ws.recv())
        if reply.get('id') == 1:
            result = reply.get('result', {})
            if 'exceptionDetails' in result: raise RuntimeError('exception')
            return result.get('result', {}).get('value')

HIT = '''(() => {
  // Screen pixels to page pixels. The page must fill the screen (kiosk); otherwise the point cannot be trusted.
  const sx = innerWidth / %d, sy = innerHeight / %d;
  if (!(sx > 0) || Math.abs(sx - sy) > 0.02 * sx) return {kind: 'control'};
  const e = document.elementFromPoint(%d * sx, %d * sy);
  if (!e) return {kind: 'other'};
  const control = e.closest('button,input,select,textarea,label,summary,details,iframe,embed,object,video,audio,[role=button],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=option],[role=combobox],[contenteditable],[onclick],[onmousedown],[onmouseup],[onpointerdown],[draggable=true]');
  const a = e.closest('a[href]');
  if (control) return {kind: 'control'};
  if (!a) return {kind: 'other'};
  if (a.hasAttribute('download') || a.hasAttribute('ping') || (a.target && a.target !== '_self') || a.querySelector('button,input,select,textarea') || !/^https?:$/.test(a.protocol)) return {kind: 'control'};
  return {kind: 'link', href: a.href};
})()'''
PROJECT = '''((profile) => {
  // Short text fields from a product page only. No cookie, storage, form value or page-wide text leaves this function.
  // The price is the store profile's own price slot, outside instalment, delivery and other-item sections, and only when exactly one amount remains.
  const t = s => (s || '').replace(/\\s+/g, ' ').trim();
  const whole = /^(?:£|\\$|€)\\s?\\d{1,6}(?:[.,]\\d{2})?$/;
  const visible = e => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return r.width > 0 && r.height > 0 && c.visibility !== 'hidden' && c.display !== 'none'; };
  const struck = e => { for (let n = e; n && n !== document.body; n = n.parentElement) { if (/line-through/.test(getComputedStyle(n).textDecorationLine) || /^(DEL|S|STRIKE)$/.test(n.tagName)) return true; } return false; };
  const all = sels => { const out = []; for (const s of sels || []) { try { out.push(...document.querySelectorAll(s)); } catch (e) {} } return out; };
  const slots = (profile && profile.slots) || {};
  const OTHER = ['[class*=recommend i]', '[class*=related i]', '[class*=similar i]', '[class*=upsell i]', '[class*=bundle i]', '[class*=coupon i]', '[class*=carousel i]', '[class*=installment i]', '[class*=instalment i]', '[class*=klarna i]', '[class*=finance i]', 'aside'];
  const apart = [...all(slots.instalment), ...all(slots.delivery), ...all(OTHER)];
  const own = e => visible(e) && !apart.some(x => x.contains(e));
  const amounts = (sels, wantStruck) => [...new Set(all(sels).filter(e => own(e) && struck(e) === wantStruck).map(e => t(e.innerText).replace(/\\s+/g, '')).filter(x => whole.test(x)))];
  let products = [];
  const walk = v => { if (!v || typeof v !== 'object') return; if (Array.isArray(v)) { v.forEach(walk); return; } const k = v['@type']; if (k === 'Product' || (Array.isArray(k) && k.includes('Product'))) products.push(v); if (v['@graph']) walk(v['@graph']); };
  for (const n of document.querySelectorAll('script[type="application/ld+json"]')) { try { walk(JSON.parse(n.textContent)); } catch (e) {} }
  const ld = products.length === 1 ? products[0] : null;
  const offers = ld ? (Array.isArray(ld.offers) ? ld.offers : ld.offers ? [ld.offers] : []) : [];
  const symbol = { GBP: '£', USD: '$', EUR: '€' };
  // Structured data counts only as one product with one offer; several offers are several options, and which is selected is not known from it.
  const declared = offers.length === 1 && offers[0].price && symbol[offers[0].priceCurrency] && isFinite(Number(offers[0].price)) ? symbol[offers[0].priceCurrency] + Number(offers[0].price).toFixed(2) : '';
  const shown = amounts(slots.price, false);
  const number = x => Number(x.replace(/[^\\d.,]/g, '').replace(',', '.'));
  let priceText = '', ambiguous = false;
  if (slots.price) { if (shown.length === 1 && (!declared || number(declared) === number(shown[0]))) priceText = shown[0]; else ambiguous = shown.length > 1 || (shown.length === 1 && !!declared); }
  else priceText = declared;
  const was = amounts(slots.listPrice, true).concat(amounts(slots.listPrice, false));
  const h1 = all(slots.title).find(own) || document.querySelector('h1');
  const title = t(h1 && h1.innerText) || t(ld && ld.name);
  const variant = [];
  for (const e of document.querySelectorAll('[aria-checked=true],[aria-selected=true][role=option],[aria-selected=true][role=radio]')) { if (variant.length < 6 && own(e)) { const group = e.closest('[role=radiogroup],[role=listbox],fieldset'); const name = t(group && (group.getAttribute('aria-label') || (group.querySelector('legend') || {}).innerText)) || 'Option'; const value = t(e.getAttribute('aria-label') || e.innerText); if (value) variant.push({ name: name.slice(0, 40), value: value.slice(0, 80) }); } }
  for (const e of document.querySelectorAll('select')) { if (variant.length < 6 && own(e) && e.selectedOptions[0] && e.selectedIndex > 0) variant.push({ name: t(e.getAttribute('aria-label') || e.name || 'Option').slice(0, 40), value: t(e.selectedOptions[0].text).slice(0, 80) }); }
  const text = sels => all(sels).filter(visible).map(e => t(e.innerText).slice(0, 400)).join(' | ').slice(0, 2000);
  const body = t((document.querySelector('main') || document.body).innerText).slice(0, 20000);
  const pick = (source, re, group) => { const m = source.match(re); return m ? t(m[group || 0]) : ''; };
  return {
    url: location.origin + location.pathname, title: title.slice(0, 300), variant, priceText, ambiguous, listPriceText: was.length === 1 ? was[0] : '',
    stockText: pick(slots.availability ? text(slots.availability) : body, /\\b(?:in stock|out of stock|sold out|only \\d+ left|\\d+ left in stock)\\b/i),
    deliveryText: pick(slots.delivery ? text(slots.delivery) : body, /\\b(?:free (?:delivery|shipping)|(?:standard )?(?:delivery|shipping):? ?(?:£|\\$|€)\\s?\\d+(?:\\.\\d{2})?)/i),
    basketTotalText: pick(body, /\\b(?:basket|cart|order) total:? ?((?:£|\\$|€)\\s?\\d+(?:\\.\\d{2})?)/i, 1).replace(/\\s+/g, ''),
    minimumText: pick(body, /\\bminimum (?:order|spend|purchase)[^£$€]{0,30}((?:£|\\$|€)\\s?\\d+(?:\\.\\d{2})?)/i, 1).replace(/\\s+/g, ''),
  };
})'''
GATE = 'chrome-extension://${GATE_ID}/'
def browser_call(method, params):
    with urllib.request.urlopen('http://127.0.0.1:9222/json/version', timeout=4) as r:
        return call({'webSocketDebuggerUrl': json.load(r)['webSocketDebuggerUrl']}, method, params)
def close_control():
    # No extension page may stay open: the browser holds exactly the one store page whenever Oron looks.
    deadline = time.time() + 5
    while True:
        left = [t for t in targets() if t.get('url', '').startswith('chrome-extension://')]
        if not left: return
        if time.time() > deadline: raise RuntimeError('control open')
        for t in left:
            try: browser_call('Target.closeTarget', {'targetId': t['id']})
            except (RuntimeError, OSError): pass
        time.sleep(0.1)
def gate_eval(expression):
    # The exact gate extension answers: its worker when Chrome has it running, otherwise its own control page,
    # opened in the background for this one call and closed again. Chrome stops an idle worker; the page does not depend on it.
    workers = [t for t in targets('service_worker') if t.get('url', '') == GATE + 'gate.js']
    if len(workers) == 1:
        try: return evaluate(expression, True, workers[0])
        except (RuntimeError, OSError): pass
    close_control()
    try:
        made = browser_call('Target.createTarget', {'url': GATE + 'control.html', 'background': True}).get('targetId')
        deadline = time.time() + 10
        while True:
            page = [t for t in targets() if t.get('id') == made and t.get('url', '') == GATE + 'control.html']
            try:
                if len(page) == 1 and evaluate('document.readyState === "complete" && location.href === %s && typeof self.oronGateMode === "function" && !!chrome.declarativeNetRequest' % json.dumps(GATE + 'control.html'), False, page[0]) is True:
                    return evaluate(expression, True, page[0])
            except OSError:
                pass
            if time.time() > deadline: raise RuntimeError('control missing')
            time.sleep(0.1)
    finally:
        close_control()
def main():
    mode = sys.argv[1]
    if mode == 'location':
        print(json.dumps({'pages': [t.get('url', '') for t in targets()]}))
    elif mode == 'hit':
        x, y, w, h = (int(v) for v in sys.argv[2:6])
        print(json.dumps(evaluate(HIT % (w, h, x, y))))
    elif mode == 'gatecheck':
        # Asks the loaded gate extension which rule each kind of request would hit. Nothing is sent anywhere.
        origin = sys.argv[2]
        if not origin.startswith('https://') or '"' in origin or "'" in origin or '\\' in origin: raise RuntimeError('origin')
        # At start the browser may still be installing the extension, so this is tried again for a short while.
        deadline = time.time() + 30
        while True:
            try:
                print(json.dumps(gate_eval('self.oronGate(%s)' % json.dumps(origin)))); return
            except Exception:
                if time.time() > deadline: raise
            time.sleep(1)
    elif mode == 'gatemode':
        # Switches which single rule set is in force. The name is one of three fixed words.
        name = sys.argv[2]
        if name not in ('gate', 'sign_in', 'checkout'): raise RuntimeError('mode')
        print(json.dumps(gate_eval('self.oronGateMode(%s)' % json.dumps(name))))
    elif mode == 'project':
        # The store profile (selectors only) comes from a file the adapter wrote; none means structured data only.
        profile = {}
        if len(sys.argv) > 2 and os.path.exists(sys.argv[2]):
            with open(sys.argv[2]) as f: profile = json.load(f)
        print(json.dumps(evaluate('(%s)(%s)' % (PROJECT, json.dumps(profile)))))
    elif mode == 'navigate':
        with open(sys.argv[2]) as f: url = f.read().strip()
        if not url.startswith('https://'): raise RuntimeError('url')
        expected = urllib.parse.urlsplit(url)
        result = call(one_page(), 'Page.navigate', {'url': url})
        if result.get('errorText'): raise RuntimeError('navigation')
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            try:
                current = evaluate('({url: location.href, ready: document.readyState})')
                actual = urllib.parse.urlsplit(current['url'])
                if (actual.scheme, actual.netloc) == (expected.scheme, expected.netloc) and current['ready'] in ('interactive', 'complete'):
                    print(json.dumps({'ok': True}))
                    return
            except (RuntimeError, OSError):
                pass
            time.sleep(0.1)
        raise RuntimeError('navigation readiness')
    else:
        raise RuntimeError('mode')

try:
    main()
except Exception as error:
    # Only the error class is reported: never page content or an address.
    sys.stderr.write(type(error).__name__ + ':' + str(error)[:40] + '\n')
    sys.exit(1)
`;

/** Start Chrome on a blank page and install the fixed network gate via the local DevTools pipe. */
export const CHROME_LAUNCH_SCRIPT = String.raw`import json, os, select, signal, sys, time

root = '/home/user/oron'
width, height = (int(value) for value in sys.argv[1:3])
command = [
    'dbus-run-session', '--', 'google-chrome', '--kiosk', '--no-first-run',
    '--no-default-browser-check', '--disable-sync', '--disable-background-networking',
    '--password-store=basic', '--user-data-dir=' + root + '/profile',
    '--remote-debugging-port=9222', '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--disable-features=Translate', '--window-position=0,0',
    '--window-size=%d,%d' % (width, height), 'about:blank',
]
browser_in, local_out = os.pipe()
local_in, browser_out = os.pipe()
pid = os.posix_spawnp(command[0], command, os.environ, file_actions=[
    (os.POSIX_SPAWN_DUP2, browser_in, 3),
    (os.POSIX_SPAWN_DUP2, browser_out, 4),
])
os.close(browser_in)
os.close(browser_out)
try:
    message = {'id': 1, 'method': 'Extensions.loadUnpacked', 'params': {'path': root + '/gate'}}
    os.write(local_out, json.dumps(message).encode() + b'\0')
    deadline = time.monotonic() + 20
    pending = b''
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([local_in], [], [], remaining)[0]:
            raise RuntimeError('extension installation timed out')
        chunk = os.read(local_in, 8192)
        if not chunk or len(pending) + len(chunk) > 65536:
            raise RuntimeError('extension installation pipe closed')
        pending += chunk
        while b'\0' in pending:
            frame, pending = pending.split(b'\0', 1)
            result = json.loads(frame)
            if result.get('id') != 1:
                continue
            if result.get('result', {}).get('id') != '${GATE_ID}':
                raise RuntimeError('extension installation rejected')
            # Keep the debugging pipe open for Chrome's lifetime. The VM owns this process.
            os.waitpid(pid, 0)
            sys.exit(0)
except Exception:
    os.kill(pid, signal.SIGTERM)
    os.waitpid(pid, 0)
    raise
finally:
    os.close(local_in)
    os.close(local_out)
`;
