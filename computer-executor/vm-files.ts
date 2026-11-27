// Files this adapter writes into a sandbox: the browser request gate (a declarativeNetRequest extension) and the
// page inspector (a DevTools-protocol client bound to loopback inside the VM). No key or owner data is in either.

export const gateManifest = () => JSON.stringify({
  manifest_version: 3, name: 'Oron request gate', version: '1.0',
  permissions: ['declarativeNetRequest'], host_permissions: ['<all_urls>'],
  declarative_net_request: { rule_resources: [{ id: 'gate', enabled: true, path: 'rules.json' }] },
});

const ALL = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'];
/** Before any request leaves the browser: everything is blocked, then only reads are allowed back.
 *  Pages, frames and data requests only on the exact origin; passive assets over https; nothing that is not GET or HEAD. */
export function gateRules(origin: string): string {
  const exact = new URL(origin);
  if (exact.origin !== origin || exact.protocol !== 'https:') throw new Error('The gate needs an exact https origin.');
  return JSON.stringify([
    { id: 1, priority: 1, action: { type: 'block' }, condition: { urlFilter: '*', resourceTypes: ALL } },
    { id: 2, priority: 2, action: { type: 'allow' }, condition: { urlFilter: '|https://', requestMethods: ['get'], resourceTypes: ['stylesheet', 'script', 'image', 'font', 'media'] } },
    { id: 3, priority: 3, action: { type: 'allow' }, condition: { urlFilter: `|${origin}/`, requestMethods: ['get', 'head'], resourceTypes: ALL.filter(type => !['websocket', 'webtransport', 'ping', 'csp_report', 'object'].includes(type)) } },
  ]);
}

/** Usage: cdp.py location | hit X Y | gatecheck. Prints one JSON line. Standard library only. */
export const CDP_SCRIPT = String.raw`import base64, json, os, socket, struct, sys, time, urllib.request

def targets():
    with urllib.request.urlopen('http://127.0.0.1:9222/json', timeout=4) as r:
        return [t for t in json.load(r) if t.get('type') == 'page']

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

def evaluate(expression, wait=False):
    pages = targets()
    if len(pages) != 1: raise RuntimeError('pages')
    ws = WS(pages[0]['webSocketDebuggerUrl'])
    ws.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {'expression': expression, 'returnByValue': True, 'awaitPromise': wait}}))
    while True:
        reply = json.loads(ws.recv())
        if reply.get('id') == 1:
            result = reply.get('result', {})
            if 'exceptionDetails' in result: raise RuntimeError('exception')
            return result.get('result', {}).get('value')

HIT = '''(() => {
  const e = document.elementFromPoint(%d, %d);
  if (!e) return {kind: 'other'};
  const control = e.closest('button,input,select,textarea,label,summary,details,iframe,embed,object,video,audio,[role=button],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=option],[role=combobox],[contenteditable],[onclick],[onmousedown],[onmouseup],[onpointerdown],[draggable=true]');
  const a = e.closest('a[href]');
  if (control) return {kind: 'control'};
  if (!a) return {kind: 'other'};
  if (a.hasAttribute('download') || a.hasAttribute('ping') || (a.target && a.target !== '_self') || a.querySelector('button,input,select,textarea') || !/^https?:$/.test(a.protocol)) return {kind: 'control'};
  return {kind: 'link', href: a.href};
})()'''
GATE = '''(async () => {
  const blocked = async (url, init) => { try { await fetch(url, init); return false; } catch (e) { return true; } };
  return {
    offOriginBlocked: await blocked('https://example.org/oron-gate-check', {mode: 'no-cors', cache: 'no-store'}),
    writeBlocked: await blocked(location.origin + '/oron-gate-check', {method: 'POST', body: 'x', cache: 'no-store'}),
  };
})()'''

def main():
    mode = sys.argv[1]
    if mode == 'location':
        print(json.dumps({'pages': [t.get('url', '') for t in targets()]}))
    elif mode == 'hit':
        print(json.dumps(evaluate(HIT % (int(sys.argv[2]), int(sys.argv[3])))))
    elif mode == 'gatecheck':
        deadline = time.time() + 30
        while True:
            try:
                pages = targets()
                if len(pages) == 1 and pages[0].get('url', '').startswith('https://'):
                    print(json.dumps(evaluate(GATE, True))); return
            except Exception:
                pass
            if time.time() > deadline: raise RuntimeError('timeout')
            time.sleep(1)
    else:
        raise RuntimeError('mode')

try:
    main()
except Exception:
    sys.exit(1)
`;
