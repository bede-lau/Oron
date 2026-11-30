// Fixture adapter: a simulated desktop showing a mock merchant in a browser. It contacts nothing and is fixture
// evidence only; it is never a real cloud VM. It exists for offline tests and local development.
import { SandboxCreateError, type HitTarget, type ListedSandbox, type SandboxDriver, type SandboxProvider, type SandboxSpec, type ScopedAction } from '../contracts.ts';

export type FixtureProduct = { path: string; title: string; price: string };
export type FixtureOptions = {
  id?: string; products: FixtureProduct[];
  /** Fault injection for lifecycle tests. */
  failCreate?: 'before' | 'after_start'; failDestroy?: number; slowDestroyMs?: number; slowActMs?: number; noGuard?: boolean; guardFails?: boolean;
  /** Offers the owner hand-off capability. `signedIn` is what the simulated store shows once a person has signed in; no account exists. */
  handoff?: { signedIn: Record<string, unknown>; failOpen?: boolean; failClose?: boolean; failProject?: boolean; exposureBase?: string; /** A slow provider: the open takes this long. */ openDelayMs?: number };
  /** Start every sandbox on the simulated sign-in page, as a store that hides prices from guests does. */
  startAtSignIn?: boolean;
  /** Makes the provider keep listing a destroyed sandbox, for the deletion-evidence test. */
  ghostAfterDestroy?: boolean; noDestroyEvidence?: boolean;
};
// A valid 1x1 PNG. The simulated screen has no pixels worth sending; state is exposed through `describe()` to tests.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
export const FIXTURE_LAYOUT = { search: { x: 400, y: 100 }, signIn: { x: 960, y: 40 }, firstResult: { x: 400, y: 220 }, rowHeight: 80, external: { x: 60, y: 740 }, redirect: { x: 400, y: 740 }, tracked: { x: 700, y: 740 }, addToBasket: { x: 800, y: 300 }, payNow: { x: 800, y: 380 } } as const;

/** Everything that happened to a sandbox, in order. `network` records which rule set was in force. */
export type FixtureEvent = 'screenshot' | 'act' | 'open:sign_in' | 'open:checkout' | 'close' | 'project' | 'human:sign_in' | 'human:checkout';
type Screen = { page: 'results' | 'product' | 'login' | 'external'; query: string; results: FixtureProduct[]; product: FixtureProduct | null; basket: number };
export type FixtureProvider = SandboxProvider & {
  /** Test observations. */
  readonly created: SandboxSpec[]; readonly destroyed: string[]; alive(): string[];
  /** Hand-off observations: the ordered event log, the network rule set in force, and a stand-in for the person at the private window. */
  events(externalId: string): FixtureEvent[]; network(externalId: string): 'read_only' | 'sign_in' | 'checkout' | null;
  human(externalId: string, step: 'sign_in' | 'checkout'): void;
  describe(externalId: string): { page: Screen['page']; url: string; text: string; basket: number; actions: ScopedAction[] } | null;
};

export function fixtureProvider(options: FixtureOptions): FixtureProvider {
  const sandboxes = new Map<string, { spec: SandboxSpec; screen: Screen; actions: ScopedAction[]; startedAt: number; events: FixtureEvent[]; network: 'read_only' | 'sign_in' | 'checkout'; signedIn: boolean; atCheckout: boolean }>();
  const logs = new Map<string, FixtureEvent[]>(), ghosts = new Set<string>();
  let windows = 0;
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
    events: externalId => [...(logs.get(externalId) ?? [])],
    network: externalId => sandboxes.get(externalId)?.network ?? null,
    human(externalId, step) {
      const box = sandboxes.get(externalId);
      // A person can only act through an open window of the matching kind.
      if (!box || box.network !== step) throw new Error('No private window of that kind is open.');
      box.events.push(`human:${step}`);
      if (step === 'sign_in') { box.signedIn = true; box.screen.page = 'product'; box.screen.product = { path: String(new URL(String(options.handoff?.signedIn.url ?? box.spec.startUrl)).pathname), title: String(options.handoff?.signedIn.title ?? ''), price: String(options.handoff?.signedIn.priceText ?? '') }; }
      else box.atCheckout = true;
    },
    describe(externalId) { const box = sandboxes.get(externalId); return box ? { page: box.screen.page, url: urlOf(box.spec, box.screen), text: textOf(box.screen), basket: box.screen.basket, actions: [...box.actions] } : null; },
    async create(spec, signal) {
      signal.throwIfAborted();
      if (options.failCreate === 'before') throw new SandboxCreateError('The fixture provider refused to start a sandbox.');
      const externalId = `fx_${++counter}`;
      const events: FixtureEvent[] = []; logs.set(externalId, events);
      sandboxes.set(externalId, { spec, screen: { ...start(spec), ...(options.startAtSignIn ? { page: 'login' as const } : {}) }, actions: [], startedAt: Date.now(), events, network: 'read_only', signedIn: false, atCheckout: false });
      created.push(spec);
      if (options.failCreate === 'after_start') throw new SandboxCreateError('The fixture sandbox started but did not become ready.', externalId);
      const box = () => { const found = sandboxes.get(externalId); if (!found) throw new Error('The sandbox is gone.'); return found; };
      const driver: SandboxDriver = {
        externalId,
        async screenshot(inner) { inner.throwIfAborted(); box().events.push('screenshot'); return PNG; },
        async act(action, inner) { inner.throwIfAborted(); if (options.slowActMs) await pause(options.slowActMs, inner); const current = box(); current.events.push('act'); current.actions.push(action); apply(current.screen, action); },
        ...(options.noGuard ? {} : { guard: {
          async location() { if (options.guardFails) throw new Error('The page could not be inspected.'); const current = box(); return urlOf(current.spec, current.screen); },
          async hitTest(point: { x: number; y: number }) { if (options.guardFails) throw new Error('The page could not be inspected.'); const current = box(); return hit(current.spec, current.screen, point.x, point.y); },
        } }),
        ...(options.handoff && spec.handoff ? { handoff: {
          async open(window: 'sign_in' | 'checkout', ttlMs: number) {
            const current = box();
            if (options.handoff?.failOpen) throw new Error('The fixture stream could not start.');
            if (options.handoff?.openDelayMs) await new Promise(resolve => setTimeout(resolve, options.handoff?.openDelayMs));
            current.network = window; current.events.push(`open:${window}`);
            // Not a reachable address unless a test supplies a base: there is no real stream behind the fixture.
            return { url: `${options.handoff?.exposureBase ?? 'fixture://private-window'}/${externalId}/${++windows}`, expiresAt: Date.now() + ttlMs };
          },
          async close() {
            const current = box();
            if (options.handoff?.failClose) throw new Error('The fixture could not restore its read-only rules.');
            current.network = 'read_only'; current.events.push('close');
          },
          async project() {
            const current = box(); current.events.push('project');
            if (options.handoff?.failProject) throw new Error('The fixture page could not be read.');
            // Reading with anything but the read-only rules in force would be a bug in the caller.
            if (current.network !== 'read_only') throw new Error('The page was read while a private window was open.');
            return current.signedIn ? { ...options.handoff?.signedIn } : { url: urlOf(current.spec, current.screen), title: 'Sign in to continue', priceText: '' };
          },
        } } : {}),
      };
      return driver;
    },
    async destroy(externalId, signal) {
      if (options.slowDestroyMs) await pause(options.slowDestroyMs, signal);
      if (destroyFailures > 0) { destroyFailures--; throw new Error('The fixture provider failed to destroy the sandbox.'); }
      if (sandboxes.delete(externalId)) { destroyed.push(externalId); if (options.ghostAfterDestroy) ghosts.add(externalId); }
    },
    ...(options.noDestroyEvidence ? {} : { async verifyDestroyed(externalId: string) { return !sandboxes.has(externalId) && !ghosts.has(externalId); } }),
    async list(): Promise<ListedSandbox[]> { return [...sandboxes.entries()].map(([externalId, box]) => ({ externalId, leaseId: box.spec.leaseId, startedAt: box.startedAt })); },
  };
}
