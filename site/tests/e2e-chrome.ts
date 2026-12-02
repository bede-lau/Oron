/**
 * A minimal DevTools-protocol driver for a private headless Chrome, shared by the OIDC browser test. It is the
 * driver from tests/identity-link-browser.e2e.ts with the host names passed in. The names resolve only inside
 * this Chrome, to 127.0.0.1; every other name resolves nowhere.
 */
import type { TestContext } from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function chromePath() {
  const named = process.env.ORON_E2E_CHROME;
  if (named) return existsSync(named) ? named : null;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) for (const dir of (process.env.PATH ?? '').split(':')) if (dir && existsSync(join(dir, name))) return join(dir, name);
  return null;
}
export const CHROME = chromePath();
const SHOTS = process.env.ORON_E2E_SCREENSHOT_DIR;

/** A minimal DevTools-protocol client over Node's WebSocket: one private Chrome, one browser context per person. */
export async function chrome(t: TestContext, port: number, hosts: string[]) {
  const profile = mkdtempSync(join(tmpdir(), 'oron-e2e-chrome-'));
  const child = spawn(CHROME!, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    // The certificate is this test's own, and the three names exist only here. Everything else resolves nowhere.
    '--ignore-certificate-errors', `--host-resolver-rules=${hosts.map(name => name.includes(':') ? `MAP ${name} 127.0.0.1:${name.split(':')[1]}` : `MAP ${name}:443 127.0.0.1:${port}`).join(', ')}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
    ...(process.env.ORON_E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore' });
  t.after(async () => { child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) return resolve(null); child.once('exit', resolve); setTimeout(() => child.kill('SIGKILL'), 3000).unref(); }); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); });
  const portFile = join(profile, 'DevToolsActivePort'), deadline = Date.now() + 20_000;
  while (!existsSync(portFile) || readFileSync(portFile, 'utf8').split('\n').length < 2) { if (Date.now() > deadline || child.exitCode !== null) throw new Error('Chrome did not start.'); await new Promise(resolve => setTimeout(resolve, 50)); }
  const [debugPort, path] = readFileSync(portFile, 'utf8').split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${debugPort}${path}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  t.after(() => socket.close());
  let next = 0;
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>(), events: Array<{ sessionId?: string; method: string; params: Record<string, unknown> }> = [];
  socket.onmessage = message => {
    const data = JSON.parse(String(message.data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
    if (data.id !== undefined) { const entry = waiting.get(data.id); waiting.delete(data.id); if (data.error) entry?.reject(new Error(data.error.message)); else entry?.resolve(data.result); }
    else if (data.method) events.push({ sessionId: data.sessionId, method: data.method, params: data.params ?? {} });
  };
  const call = <T = Record<string, unknown>>(method: string, params: object = {}, sessionId?: string) => new Promise<T>((resolve, reject) => { const id = next += 1; waiting.set(id, { resolve: resolve as (value: unknown) => void, reject }); socket.send(JSON.stringify({ id, method, params, sessionId })); });

  /** One person's browser: its own cookies and storage. */
  return async function person(name: string) {
    const { browserContextId } = await call<{ browserContextId: string }>('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await call<{ targetId: string }>('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    await call('Page.enable', {}, sessionId);
    await call('Runtime.enable', {}, sessionId);
    let shots = 0;
    const page = {
      async evaluate<T>(expression: string) {
        const result = await call<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
      },
      async until(expression: string, what = expression) {
        const end = Date.now() + 15_000;
        for (;;) {
          try { if (await page.evaluate<boolean>(`!!(${expression})`)) return; } catch { /* the page is between documents */ }
          if (Date.now() > end) throw new Error(`${name}: timed out waiting for ${what}; at ${await page.evaluate<string>('location.href').catch(() => '?')}: ${await page.evaluate<string>('document.body.innerText').catch(() => '?')}`);
          await new Promise(resolve => setTimeout(resolve, 40));
        }
      },
      async goto(url: string) {
        const mark = events.length;
        await call('Page.navigate', { url }, sessionId);
        const end = Date.now() + 15_000;
        while (!events.slice(mark).some(event => event.sessionId === sessionId && event.method === 'Page.loadEventFired')) { if (Date.now() > end) throw new Error(`${name}: ${url.split('#')[0]} did not load`); await new Promise(resolve => setTimeout(resolve, 20)); }
      },
      href: () => page.evaluate<string>('location.href'),
      text: (id: string) => page.evaluate<string>(`document.getElementById(${JSON.stringify(id)})?.innerText ?? null`),
      /** Rendered and not hidden, as the person would see it. */
      visible: (id: string) => page.evaluate<boolean>(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return !!e && e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().height > 0; })()`),
      /** A real mouse click in the middle of the element. */
      async click(id: string) {
        const box = await page.evaluate<{ x: number; y: number }>(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 }, sessionId);
      },
      async type(id: string, value: string) { await page.click(id); await call('Input.insertText', { text: value }, sessionId); },
      setCookie: (origin: string, cookieName: string, value: string) => call('Storage.setCookies', { browserContextId, cookies: [{ name: cookieName, value, url: origin, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }] }),
      cookies: async (origin: string) => (await call<{ cookies: Array<{ name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite?: string }> }>('Storage.getCookies', { browserContextId })).cookies.filter(cookie => cookie.domain === new URL(origin).hostname),
      async shot(label: string) {
        if (!SHOTS) return;
        mkdirSync(SHOTS, { recursive: true });
        const { data } = await call<{ data: string }>('Page.captureScreenshot', { format: 'png' }, sessionId);
        writeFileSync(join(SHOTS, `${name}-${String(shots += 1).padStart(2, '0')}-${label}.png`), Buffer.from(data, 'base64'));
      },
    };
    return page;
  };
}
export type Person = Awaited<ReturnType<Awaited<ReturnType<typeof chrome>>>>;
