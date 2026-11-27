// Fixture adapter: a simulated desktop showing a mock merchant in a browser. It contacts nothing and is fixture
// evidence only; it is never a real cloud VM. It exists for offline tests and local development.
import { SandboxCreateError, type ListedSandbox, type SandboxDriver, type SandboxProvider, type SandboxSpec, type ScopedAction } from '../contracts.ts';

export type FixtureProduct = { path: string; title: string; price: string };
export type FixtureOptions = {
  id?: string; products: FixtureProduct[];
  /** Fault injection for lifecycle tests. */
  failCreate?: 'before' | 'after_start'; failDestroy?: number; slowDestroyMs?: number; slowActMs?: number;
};
// A valid 1x1 PNG. The simulated screen has no pixels worth sending; state is exposed through `describe()` to tests.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
export const FIXTURE_LAYOUT = { search: { x: 400, y: 100 }, signIn: { x: 960, y: 40 }, firstResult: { x: 400, y: 220 }, rowHeight: 80, external: { x: 60, y: 740 } } as const;

type Screen = { page: 'home' | 'results' | 'product' | 'login' | 'external'; query: string; focused: boolean; results: FixtureProduct[]; product: FixtureProduct | null };
export type FixtureProvider = SandboxProvider & {
  /** Test observations. */
  readonly created: SandboxSpec[]; readonly destroyed: string[]; alive(): string[];
  describe(externalId: string): { page: Screen['page']; url: string; text: string; actions: ScopedAction[] } | null;
};

export function fixtureProvider(options: FixtureOptions): FixtureProvider {
  const sandboxes = new Map<string, { spec: SandboxSpec; screen: Screen; actions: ScopedAction[]; startedAt: number }>();
  const created: SandboxSpec[] = [], destroyed: string[] = [];
  let counter = 0, destroyFailures = options.failDestroy ?? 0;
  const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => { if (signal.aborted) return reject(signal.reason); const timer = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true }); });
  const urlOf = (spec: SandboxSpec, screen: Screen) => {
    const origin = new URL(spec.startUrl).origin, base = new URL(spec.startUrl).pathname.replace(/\/$/, '');
    if (screen.page === 'external') return 'https://elsewhere.example/landing';
    if (screen.page === 'login') return `${origin}/login`;
    if (screen.page === 'product' && screen.product) return `${origin}${screen.product.path}`;
    if (screen.page === 'results') return `${origin}${base}/?q=${encodeURIComponent(screen.query)}`;
    return spec.startUrl;
  };
  const textOf = (screen: Screen) => screen.page === 'login' ? 'Sign in to continue' : screen.page === 'product' && screen.product ? `${screen.product.title} ${screen.product.price}` : screen.page === 'results' ? screen.results.map(item => `${item.title} ${item.price}`).join(' | ') || 'No results' : screen.page === 'external' ? 'Another site' : 'Search the shop';
  function apply(screen: Screen, action: ScopedAction) {
    const near = (point: { x: number; y: number }, x: number, y: number) => Math.abs(point.x - x) <= 150 && Math.abs(point.y - y) <= 30;
    if (action.type === 'click') {
      screen.focused = false;
      if (near(FIXTURE_LAYOUT.signIn, action.x, action.y)) screen.page = 'login';
      else if (near(FIXTURE_LAYOUT.external, action.x, action.y)) screen.page = 'external';
      else if (screen.page !== 'login' && near(FIXTURE_LAYOUT.search, action.x, action.y)) { screen.focused = true; screen.query = ''; }
      else if (screen.page === 'results') {
        const row = Math.round((action.y - FIXTURE_LAYOUT.firstResult.y) / FIXTURE_LAYOUT.rowHeight);
        if (Math.abs(action.x - FIXTURE_LAYOUT.firstResult.x) <= 300 && screen.results[row]) { screen.product = screen.results[row]; screen.page = 'product'; }
      }
    } else if (action.type === 'type' && screen.focused) screen.query += action.text;
    else if (action.type === 'keypress' && screen.focused && ['ENTER', 'RETURN'].includes(action.keys[0])) {
      const words = screen.query.toLowerCase().split(/\s+/).filter(Boolean);
      screen.results = options.products.filter(item => words.every(word => item.title.toLowerCase().includes(word)));
      screen.page = 'results'; screen.focused = false;
    } else if (action.type === 'keypress' && action.keys.join('+') === 'ALT+LEFT') { screen.page = screen.page === 'product' ? 'results' : 'home'; }
  }
  return {
    id: options.id ?? 'fixture', created, destroyed,
    alive: () => [...sandboxes.keys()],
    describe(externalId) { const box = sandboxes.get(externalId); return box ? { page: box.screen.page, url: urlOf(box.spec, box.screen), text: textOf(box.screen), actions: [...box.actions] } : null; },
    async create(spec, signal) {
      signal.throwIfAborted();
      if (options.failCreate === 'before') throw new SandboxCreateError('The fixture provider refused to start a sandbox.');
      const externalId = `fx_${++counter}`;
      sandboxes.set(externalId, { spec, screen: { page: 'home', query: '', focused: false, results: [], product: null }, actions: [], startedAt: Date.now() });
      created.push(spec);
      if (options.failCreate === 'after_start') throw new SandboxCreateError('The fixture sandbox started but did not become ready.', externalId);
      const box = () => { const found = sandboxes.get(externalId); if (!found) throw new Error('The sandbox is gone.'); return found; };
      const driver: SandboxDriver = {
        externalId,
        async screenshot(inner) { inner.throwIfAborted(); box(); return PNG; },
        async act(action, inner) { inner.throwIfAborted(); if (options.slowActMs) await pause(options.slowActMs, inner); const current = box(); current.actions.push(action); apply(current.screen, action); },
        async currentUrl() { const current = box(); return urlOf(current.spec, current.screen); },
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
