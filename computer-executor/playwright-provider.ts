import type { Browser, Page } from 'playwright';
import { ComputerError, SandboxCreateError, type HitTarget, type ListedSandbox, type Point, type SandboxDriver, type SandboxProvider, type SandboxSpec } from '../site/lib/oron/computer/contracts.ts';
import { linkProblem, locationProblem } from '../site/lib/oron/computer/policy.ts';

/** The trusted runtime owns isolation, provider-side expiry and durable lease discovery. */
export type PlaywrightLease = { id: string; endpoint: string; headers?: Record<string, string> };

export interface PlaywrightRuntime {
  create(spec: { leaseId: string; ttlMs: number; origin: string }, signal: AbortSignal): Promise<PlaywrightLease>;
  destroy(id: string, signal: AbortSignal): Promise<void>;
  list(signal: AbortSignal): Promise<ListedSandbox[]>;
}

export function playwrightProvider({ runtime, connect }: {
  runtime: PlaywrightRuntime;
  connect(endpoint: string, signal: AbortSignal, headers?: Record<string, string>): Promise<Browser>;
}): SandboxProvider {
  const connections = new Map<string, Browser>();

  async function create(spec: SandboxSpec, signal: AbortSignal): Promise<SandboxDriver> {
    signal.throwIfAborted();
    const origin = new URL(spec.startUrl).origin;
    const scope = { startUrl: spec.startUrl, instruction: '', kind: 'general' as const, allowedHosts: [] };
    if (linkProblem(spec.startUrl, scope)) throw new SandboxCreateError('The start page is outside the read-only scope.');
    const lease = await runtime.create({ leaseId: spec.leaseId, ttlMs: spec.ttlMs, origin }, signal);
    let browser: Browser | undefined;
    try {
      signal.throwIfAborted();
      browser = await connect(lease.endpoint, signal, lease.headers);
      connections.set(lease.id, browser);
      signal.throwIfAborted();
      const context = await browser.newContext({ viewport: spec.screen, deviceScaleFactor: 1, acceptDownloads: false, serviceWorkers: 'block' });
      let page: Page | undefined;
      await context.routeWebSocket('**/*', socket => socket.close());
      // The runtime enforces network scope independently. This also fences new requests before they reach it.
      await context.route('**/*', async route => {
        const request = route.request();
        const bad = linkProblem(request.url(), scope) || !['GET', 'HEAD'].includes(request.method());
        const unexpectedFrame = request.isNavigationRequest() && request.frame() !== page?.mainFrame();
        if (signal.aborted || bad || unexpectedFrame) { await route.abort(); return; }
        // Playwright invokes a route only for the first URL in a redirect chain.
        // Resolve at most one hop and refuse all redirects before the browser can follow one.
        try {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 10_000 });
          try {
            if ((response.status() >= 300 && response.status() < 400) ||
              /attachment/i.test(response.headers()['content-disposition'] ?? '') || signal.aborted) await route.abort();
            else await route.fulfill({ response });
          } finally { await response.dispose(); }
        } catch { await route.abort().catch(() => undefined); }
      });
      page = await context.newPage();
      const controlledPage = page;
      context.on('page', other => { if (other !== controlledPage) void other.close().catch(() => undefined); });
      const navigate = async (href: string, actionSignal: AbortSignal) => {
        actionSignal.throwIfAborted();
        if (linkProblem(href, scope)) throw new ComputerError(409, 'The link is outside the read-only scope.', 'out_of_scope');
        const response = await controlledPage.goto(href, { waitUntil: 'domcontentloaded', timeout: 12_000 });
        actionSignal.throwIfAborted();
        if (!response?.ok() || controlledPage.url() !== href || locationProblem(controlledPage.url(), scope)) {
          throw new ComputerError(409, 'The browser could not confirm the requested page.', 'out_of_scope');
        }
      };
      await navigate(spec.startUrl, signal);

      let navigation = 0;
      controlledPage.on('framenavigated', frame => { if (frame === controlledPage.mainFrame()) navigation++; });
      let observed: { url: string; navigation: number; fingerprint: string } | null = null;
      let candidate: { point: Point; href: string } | null = null;
      const inspect = (point?: Point): Promise<{ fingerprint: string | null; hit: HitTarget }> => controlledPage.evaluate(point => {
        const links = document.querySelectorAll<HTMLAnchorElement>('a[href]');
        if (links.length > 3_000) return { fingerprint: null, hit: { kind: 'other' } };
        const visible: Array<Array<string | number>> = [];
        for (const link of links) {
          const rect = link.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) continue;
          visible.push([link.href, (link.textContent ?? '').trim().slice(0, 100), rect.left, rect.top, rect.width, rect.height]);
          if (visible.length > 200) return { fingerprint: null, hit: { kind: 'other' } };
        }
        const fingerprint = JSON.stringify(visible);
        const element = point ? document.elementFromPoint(point.x, point.y) : null;
        const anchor = element?.closest('a[href]');
        if (anchor instanceof HTMLAnchorElement && !anchor.hasAttribute('download')) return { fingerprint, hit: { kind: 'link', href: anchor.href } };
        return { fingerprint, hit: { kind: element ? 'control' : 'other' } };
      }, point);
      const matchesObservation = (fingerprint: string | null) =>
        fingerprint !== null && observed?.fingerprint === fingerprint && observed.url === controlledPage.url() && observed.navigation === navigation;

      return {
        externalId: lease.id,
        guard: {
          async location(actionSignal) { actionSignal.throwIfAborted(); return controlledPage.url(); },
          async hitTest(point, actionSignal) {
            actionSignal.throwIfAborted();
            candidate = null;
            if (!observed) return { kind: 'other' };
            const { hit, fingerprint } = await inspect(point);
            actionSignal.throwIfAborted();
            if (!matchesObservation(fingerprint)) return { kind: 'other' };
            if (hit.kind === 'link') candidate = { point, href: hit.href };
            return hit;
          },
        },
        async screenshot(actionSignal) {
          actionSignal.throwIfAborted();
          candidate = null;
          observed = null;
          const start = { url: controlledPage.url(), navigation };
          if (locationProblem(start.url, scope)) throw new ComputerError(409, 'The page is outside the read-only scope.', 'out_of_scope');
          const before = await inspect();
          const image = await controlledPage.screenshot({ timeout: 8_000, animations: 'disabled' });
          const after = await inspect();
          actionSignal.throwIfAborted();
          if (start.navigation !== navigation || start.url !== controlledPage.url() || before.fingerprint !== after.fingerprint) {
            throw new ComputerError(409, 'The page changed while it was being read.', 'stale_observation');
          }
          if (after.fingerprint !== null) observed = { ...start, fingerprint: after.fingerprint };
          return image;
        },
        async act(action, actionSignal) {
          actionSignal.throwIfAborted();
          if (action.type === 'click') {
            const target = candidate;
            candidate = null;
            if (!target || target.point.x !== action.x || target.point.y !== action.y) {
              throw new ComputerError(409, 'The link needs a fresh observation.', 'stale_observation');
            }
            const { hit, fingerprint } = await inspect(target.point);
            if (hit.kind !== 'link' || hit.href !== target.href || !matchesObservation(fingerprint)) {
              throw new ComputerError(409, 'The link changed before it could be opened.', 'stale_observation');
            }
            observed = null;
            await navigate(target.href, actionSignal);
          } else if (action.type === 'scroll') {
            observed = null;
            await controlledPage.mouse.move(action.x, action.y);
            actionSignal.throwIfAborted();
            await controlledPage.mouse.wheel(action.dx, action.dy);
          } else if (action.type === 'move') {
            observed = null;
            await controlledPage.mouse.move(action.x, action.y);
          } else {
            observed = null;
            await controlledPage.waitForTimeout(Math.min(action.ms, 1_000));
          }
          actionSignal.throwIfAborted();
        },
      };
    } catch (error) {
      if (browser) void browser.close().catch(() => undefined);
      throw new SandboxCreateError('The isolated browser did not become ready.', lease.id, { cause: error });
    }
  }

  return {
    id: 'playwright', create,
    async destroy(id, signal) {
      // Revoke the provider lease first. A local disconnect alone does not confirm cleanup.
      await runtime.destroy(id, signal);
      const browser = connections.get(id);
      connections.delete(id);
      if (browser) void browser.close().catch(() => undefined);
    },
    list: signal => runtime.list(signal),
  };
}
