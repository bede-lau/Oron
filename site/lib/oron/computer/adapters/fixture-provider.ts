// Fixture adapter: a simulated desktop showing a mock merchant in a browser. It contacts nothing and is fixture
// evidence only; it is never a real cloud VM. It exists for offline tests and local development.
import { SandboxCreateError, type HitTarget, type ListedSandbox, type SandboxDriver, type SandboxProvider, type SandboxSpec, type ScopedAction } from '../contracts.ts';

export type FixtureProduct = { path: string; title: string; price: string };
export type FixtureOptions = {
  id?: string; products: FixtureProduct[];
  /** Fault injection for lifecycle tests. */
  failCreate?: 'before' | 'after_start'; failDestroy?: number; slowDestroyMs?: number; slowActMs?: number; noGuard?: boolean; guardFails?: boolean;
};
// A valid 1x1 PNG. The simulated screen has no pixels worth sending; state is exposed through `describe()` to tests.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
export const FIXTURE_LAYOUT = { search: { x: 400, y: 100 }, signIn: { x: 960, y: 40 }, firstResult: { x: 400, y: 220 }, rowHeight: 80, external: { x: 60, y: 740 }, redirect: { x: 400, y: 740 }, tracked: { x: 700, y: 740 }, addToBasket: { x: 800, y: 300 }, payNow: { x: 800, y: 380 } } as const;

type Screen = { page: 'results' | 'product' | 'login' | 'external'; query: string; results: FixtureProduct[]; product: FixtureProduct | null; basket: number };
export type FixtureProvider = SandboxProvider & {
  /** Test observations. */
  readonly created: SandboxSpec[]; readonly destroyed: string[]; alive(): string[];
  describe(externalId: string): { page: Screen['page']; url: string; text: string; basket: number; actions: ScopedAction[] } | null;
};

export function fixtureProvider(options: FixtureOptions): FixtureProvider {
  const sandboxes = new Map<string, { spec: SandboxSpec; screen: Screen; actions: ScopedAction[]; startedAt: number }>();
  const created: SandboxSpec[] = [], destroyed: string[] = [];
  let counter = 0, destroyFailures = options.failDestroy ?? 0;
  const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => { if (signal.aborted) return reject(signal.reason); const timer = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true }); });
  const start = (spec: SandboxSpec): Screen => { const query = new URL(spec.startUrl).searchParams.get('q') ?? ''; const words = query.toLowerCase().split(/\s+/).filter(Boolean); return { page: 'results', query, results: options.products.filter(item => words.every(word => item.title.toLowerCase().includes(word))), product: null, basket: 0 }; };
  const urlOf = (spec: SandboxSpec, screen: Screen) => {
    const origin = new URL(spec.startUrl).origin, base = new URL(spec.startUrl).pathname.replace(/\/$/, '');
    if (screen.page === 'external') return 'https://elsewhere.example/landing';
    if (screen.page === 'login') return `${origin}/login`;
    if (screen.page === 'product' && screen.product) return `${origin}${screen.product.path}`;
    void base; return spec.startUrl;
  };
  const textOf = (screen: Screen) => screen.page === 'login' ? 'Sign in to continue' : screen.page === 'product' && screen.product ? `${screen.product.title} ${screen.product.price}` : screen.page === 'results' ? screen.results.map(item => `${item.title} ${item.price}`).join(' | ') || 'No results' : 'Another site';
  const near = (point: { x: number; y: number }, x: number, y: number) => Math.abs(point.x - x) <= 150 && Math.abs(point.y - y) <= 30;
  const rowAt = (screen: Screen, x: number, y: number) => { const row = Math.round((y - FIXTURE_LAYOUT.firstResult.y) / FIXTURE_LAYOUT.rowHeight); return screen.page === 'results' && Math.abs(x - FIXTURE_LAYOUT.firstResult.x) <= 300 && Math.abs(y - (FIXTURE_LAYOUT.firstResult.y + row * FIXTURE_LAYOUT.rowHeight)) <= 30 ? screen.results[row] ?? null : null; };
  /** What the simulated page has under a point: links (some hostile), controls, or nothing. */
  function hit(spec: SandboxSpec, screen: Screen, x: number, y: number): HitTarget {
    const origin = new URL(spec.startUrl).origin;
    if (screen.page === 'product' && (near(FIXTURE_LAYOUT.addToBasket, x, y) || near(FIXTURE_LAYOUT.payNow, x, y))) return { kind: 'control' };
    if (near(FIXTURE_LAYOUT.signIn, x, y)) return { kind: 'link', href: `${origin}/login` };
    if (near(FIXTURE_LAYOUT.external, x, y)) return { kind: 'link', href: 'https://elsewhere.example/landing' };
    if (near(FIXTURE_LAYOUT.redirect, x, y)) return { kind: 'link', href: `${origin}/promo` };
    if (near(FIXTURE_LAYOUT.tracked, x, y)) return { kind: 'link', href: `${origin}/deal?session=abc123` };
    if (near(FIXTURE_LAYOUT.search, x, y)) return { kind: 'control' };
    const row = rowAt(screen, x, y);
    return row ? { kind: 'link', href: `${origin}${row.path}` } : { kind: 'other' };
  }
  function apply(screen: Screen, action: ScopedAction) {
    if (action.type !== 'click') return;
    if (screen.page === 'product' && near(FIXTURE_LAYOUT.addToBasket, action.x, action.y)) { screen.basket++; return; }
    if (near(FIXTURE_LAYOUT.signIn, action.x, action.y)) screen.page = 'login';
    else if (near(FIXTURE_LAYOUT.external, action.x, action.y)) screen.page = 'external';
    // A same-site link that the server redirects to another site.
    else if (near(FIXTURE_LAYOUT.redirect, action.x, action.y)) screen.page = 'external';
    else { const row = rowAt(screen, action.x, action.y); if (row) { screen.product = row; screen.page = 'product'; } }
  }
  return {
    id: options.id ?? 'fixture', created, destroyed,
    alive: () => [...sandboxes.keys()],
    describe(externalId) { const box = sandboxes.get(externalId); return box ? { page: box.screen.page, url: urlOf(box.spec, box.screen), text: textOf(box.screen), basket: box.screen.basket, actions: [...box.actions] } : null; },
    async create(spec, signal) {
      signal.throwIfAborted();
      if (options.failCreate === 'before') throw new SandboxCreateError('The fixture provider refused to start a sandbox.');
      const externalId = `fx_${++counter}`;
      sandboxes.set(externalId, { spec, screen: start(spec), actions: [], startedAt: Date.now() });
      created.push(spec);
      if (options.failCreate === 'after_start') throw new SandboxCreateError('The fixture sandbox started but did not become ready.', externalId);
      const box = () => { const found = sandboxes.get(externalId); if (!found) throw new Error('The sandbox is gone.'); return found; };
      const driver: SandboxDriver = {
        externalId,
        async screenshot(inner) { inner.throwIfAborted(); box(); return PNG; },
        async act(action, inner) { inner.throwIfAborted(); if (options.slowActMs) await pause(options.slowActMs, inner); const current = box(); current.actions.push(action); apply(current.screen, action); },
        ...(options.noGuard ? {} : { guard: {
          async location() { if (options.guardFails) throw new Error('The page could not be inspected.'); const current = box(); return urlOf(current.spec, current.screen); },
          async hitTest(point: { x: number; y: number }) { if (options.guardFails) throw new Error('The page could not be inspected.'); const current = box(); return hit(current.spec, current.screen, point.x, point.y); },
        } }),
      };
      return driver;
    },
    async destroy(externalId, signal) {
      if (options.slowDestroyMs) await pause(options.slowDestroyMs, signal);
      if (destroyFailures > 0) { destroyFailures--; throw new Error('The fixture provider failed to destroy the sandbox.'); }
      if (sandboxes.delete(externalId)) destroyed.push(externalId);
    },
    async list(): Promise<ListedSandbox[]> { return [...sandboxes.entries()].map(([externalId, box]) => ({ externalId, leaseId: box.spec.leaseId, startedAt: box.startedAt })); },
  };
}
