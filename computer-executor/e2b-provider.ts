// E2B Desktop adapter (official SDK, @e2b/desktop). Registered at the service's composition root; no stable module knows it.
// The SDK is injected so the adapter can be exercised offline against a stand-in. A stand-in run is not a real VM run.
// Commands in this file are fixed strings run by this adapter to set the sandbox up and inspect its page.
// Nothing from a model, a web page or an owner is ever interpolated into a command except validated integers.
import { setTimeout as sleep } from 'node:timers/promises';
import { SandboxCreateError, type HandoffWindow, type HitTarget, type HumanHandoff, type ListedSandbox, type PageGuard, type SandboxDriver, type SandboxProvider, type SandboxSpec, type ScopedAction } from '../site/lib/oron/computer/contracts.ts';
import { CDP_SCRIPT, CHROME_LAUNCH_SCRIPT, GATE_CONTROL, GATE_WORKER, checkAssetHosts, gateManifest, gateRules, windowRules } from './vm-files.ts';

type CommandResult = { exitCode: number; stdout: string; stderr: string };
export type Desktop = {
  sandboxId: string;
  screenshot(): Promise<Uint8Array>;
  leftClick(x?: number, y?: number): Promise<void>;
  moveMouse(x: number, y: number): Promise<void>;
  scroll(direction?: 'up' | 'down', amount?: number): Promise<void>;
  files: { write(path: string, data: string): Promise<unknown> };
  commands: { run(command: string, options?: { background?: boolean; timeoutMs?: number; envs?: Record<string, string> }): Promise<unknown> };
  display?: string;
  /** Only used by the owner hand-off. */
  stream?: { start(options: { requireAuth: boolean }): Promise<void>; stop(): Promise<void>; getUrl(options: { authKey?: string }): string; getAuthKey(): string };
  updateNetwork?(network: { allowOut: string[]; denyOut: string[] }): Promise<void>;
  trafficAccessToken?: string;
};
/** Carries the owner's browser to the sandbox's private stream. Implemented by the service; the adapter never serves anything itself. */
export interface StreamRelay { issue(target: { upstream: string; headers: Record<string, string>; secret: string; ttlMs: number }): { url: string; revoke(): void } }
/** Where a store keeps the fields of its product page: CSS selectors only. */
export type PageProfile = { slots: Record<string, string[]> };
/** Extra hosts reachable only while the owner has a window, per start host. Without an entry for a host, that host gets no hand-off. */
export type E2bHandoff = { relay: StreamRelay; signInHosts: Record<string, string[]>; checkoutHosts?: Record<string, string[]>; /** Per start host. A host without one is read from single-offer structured data only. */ profiles?: Record<string, PageProfile> };
export type DesktopSdk = {
  SandboxNotFoundError: new (...args: never[]) => Error;
  Sandbox: {
    create(options: Record<string, unknown>): Promise<Desktop>;
    kill(sandboxId: string, options: { apiKey: string; requestTimeoutMs: number }): Promise<boolean>;
    getInfo(sandboxId: string, options: { apiKey: string; requestTimeoutMs: number }): Promise<unknown>;
    list(options: Record<string, unknown>): { hasNext: boolean; nextItems(): Promise<{ sandboxId: string; metadata: Record<string, string>; startedAt: Date }[]> };
  };
};
export type E2bOptions = {
  sdk: DesktopSdk; apiKey: string;
  /** Extra hosts the VM may fetch passive assets from (images, styles, scripts), per start host. Everything else is denied at the VM's network edge. */
  assetHosts?: Record<string, string[]>;
  /** Metadata tag separating this deployment's sandboxes from anything else on the account. */
  tag?: string;
  /** Owner sign-in hand-off. Absent means this adapter offers none. */
  handoff?: E2bHandoff;
  /** Told about every hand-off stage, for finding a provider hang. Fixed words, numbers and ids only. */
  onStage?: (stage: HandoffStage) => void;
};
/** One provider stage of a hand-off step. `error` is a class of failure and `word` the sandbox script's own short error word:
 *  never a message, an address, a token or a password. */
export type HandoffStage = { leaseId: string; sandboxId: string; step: 'open' | 'close' | 'project'; stage: string; ok: boolean; ms: number; error?: string; exitCode?: number; word?: string };
const DIR = '/home/user/oron';
const raceAbort = <T>(work: Promise<T>, signal: AbortSignal, onLate?: (value: T) => void): Promise<T> => new Promise((resolve, reject) => {
  if (signal.aborted) { work.then(value => onLate?.(value), () => undefined); return reject(signal.reason); }
  const abort = () => { work.then(value => onLate?.(value), () => undefined); reject(signal.reason); };
  signal.addEventListener('abort', abort, { once: true });
  work.then(value => { signal.removeEventListener('abort', abort); if (!signal.aborted) resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
});

/** The gate is proven only when the extension's own rule engine gives exactly these answers. */
export function gateVerified(report: unknown): boolean {
  const r = report as Record<string, unknown> | null, is = (value: unknown, ids: unknown[]) => Array.isArray(value) && value.length === ids.length && ids.every((id, index) => value[index] === id);
  // Rule 3 allows reads on the exact origin; rule 1 is the block rule. A probe host is never an asset host.
  return !!r && is(r.sets, ['gate']) && is(r.read, [3]) && is(r.write, [1]) && is(r.form, [1]) && is(r.offsite, [1]) && is(r.offsiteData, [1]) && is(r.asset, [1]);
}

export function e2bProvider(options: E2bOptions): SandboxProvider {
  const { sdk, apiKey } = options, tag = options.tag ?? 'oron-computer';
  if (!apiKey) throw new Error('E2B_API_KEY is not set.');
  const connection = { apiKey, requestTimeoutMs: 4_000 };
  async function destroy(externalId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    await raceAbort(sdk.Sandbox.kill(externalId, connection), signal);
    for (const delay of [0, 75, 150]) {
      if (delay) await sleep(delay, undefined, { signal });
      try {
        await raceAbort(sdk.Sandbox.getInfo(externalId, connection), signal);
      } catch (error) {
        if (error instanceof sdk.SandboxNotFoundError) return;
        throw error;
      }
    }
    throw new Error('E2B still reports the sandbox after termination.');
  }
  const destroyLate = (desktop: Desktop) => {
    void destroy(desktop.sandboxId, AbortSignal.timeout(8_000)).catch(() => {
      // The provider TTL and the tagged orphan sweep remain active if a late kill cannot be confirmed.
    });
  };

  function guardFor(desktop: Desktop, screen: SandboxSpec['screen']): PageGuard {
    const cdp = async (args: string, signal: AbortSignal) => {
      const result = await raceAbort(desktop.commands.run(`python3 ${DIR}/cdp.py ${args}`, { timeoutMs: 8_000 }), signal) as CommandResult;
      if (result.exitCode !== 0) throw new Error('Page inspection failed.');
      return JSON.parse(result.stdout.slice(0, 20_000)) as Record<string, unknown>;
    };
    return {
      async location(signal) {
        const pages = (await cdp('location', signal)).pages;
        // Exactly one page may be open: a pop-up or a second tab is out of scope and reported as such.
        if (!Array.isArray(pages) || pages.length !== 1 || typeof pages[0] !== 'string') return 'about:blank#unexpected-pages';
        return pages[0];
      },
      async hitTest(point, signal) {
        const x = Math.round(point.x), y = Math.round(point.y);
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 10_000 || y > 10_000) throw new Error('Bad point.');
        const hit = await cdp(`hit ${x} ${y} ${Math.round(screen.width)} ${Math.round(screen.height)}`, signal);
        if (hit.kind === 'link' && typeof hit.href === 'string') return { kind: 'link', href: hit.href.slice(0, 2_000) } satisfies HitTarget;
        return { kind: hit.kind === 'other' ? 'other' : 'control' };
      },
    };
  }

  return {
    id: 'e2b',
    async create(spec: SandboxSpec, signal: AbortSignal): Promise<SandboxDriver> {
      const start = new URL(spec.startUrl), host = start.hostname;
      if (start.protocol !== 'https:') throw new SandboxCreateError('The E2B adapter only opens https sites.');
      const assets = checkAssetHosts(options.assetHosts?.[host] ?? []);
      // A hand-off is prepared only for a job that asked, on a host with configured sign-in hosts.
      const extra = spec.handoff && options.handoff?.signInHosts[host] ? { sign_in: checkAssetHosts(options.handoff.signInHosts[host]), checkout: checkAssetHosts([...options.handoff.signInHosts[host], ...(options.handoff.checkoutHosts?.[host] ?? [])]) } : null;
      const readOnly = { allowOut: [host, ...assets], denyOut: ['0.0.0.0/0'] };
      signal.throwIfAborted();
      let desktop: Desktop;
      try {
        desktop = await raceAbort(sdk.Sandbox.create({
          apiKey, requestTimeoutMs: 12_000, timeoutMs: spec.ttlMs, resolution: [spec.screen.width, spec.screen.height],
          metadata: { oron: tag, oron_lease: spec.leaseId },
          lifecycle: { onTimeout: 'kill', autoResume: false },
          // Network edge: only the task's host and its configured asset hosts are reachable from the VM.
          // No public ingress: the sandbox's ports (including the browser's debugging port) are never reachable from outside.
          network: { ...readOnly, allowPublicTraffic: false },
        }), AbortSignal.timeout(15_000), destroyLate);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw new SandboxCreateError('The E2B sandbox could not be created.', null, { cause: error });
      }
      try {
        // If the job was cancelled during allocation, the returned id must still be
        // recorded and destroyed before the orchestrator reports terminal status.
        signal.throwIfAborted();
        const run = (command: string, extra: { background?: boolean; timeoutMs?: number } = {}) => raceAbort(desktop.commands.run(command, { timeoutMs: 15_000, ...extra, envs: { DISPLAY: desktop.display ?? ':0' } }), signal);
        await raceAbort(desktop.files.write(`${DIR}/cdp.py`, CDP_SCRIPT), signal);
        await raceAbort(desktop.files.write(`${DIR}/launch.py`, CHROME_LAUNCH_SCRIPT), signal);
        await raceAbort(desktop.files.write(`${DIR}/gate/manifest.json`, gateManifest(!!extra)), signal);
        if (extra) await raceAbort(desktop.files.write(`${DIR}/profile.json`, JSON.stringify(options.handoff?.profiles?.[host] ?? {})), signal);
        if (extra) for (const name of ['sign_in', 'checkout'] as const) await raceAbort(desktop.files.write(`${DIR}/gate/${name}.json`, windowRules(start.origin, assets, extra[name])), signal);
        await raceAbort(desktop.files.write(`${DIR}/gate/rules.json`, gateRules(start.origin, assets)), signal);
        await raceAbort(desktop.files.write(`${DIR}/gate/gate.js`, GATE_WORKER), signal);
        await raceAbort(desktop.files.write(`${DIR}/gate/control.html`, GATE_CONTROL), signal);
        await raceAbort(desktop.files.write(`${DIR}/start-url.txt`, start.href), signal);
        // Kiosk mode: no address bar, tabs or menus, and the page fills the screen so screen and page coordinates agree.
        // The browser starts on a blank page: nothing external is requested until the gate has been verified.
        // The launcher lives as long as the browser (it holds Chrome's install pipe), so it has no command deadline: the default 15 s
        // would end it and Chrome with it. The sandbox's own lifetime and Oron's teardown still bound it.
        await run(`python3 ${DIR}/launch.py ${Math.round(spec.screen.width)} ${Math.round(spec.screen.height)}`, { background: true, timeoutMs: 0 });
        // Fail closed: the loaded extension must report that reads on the exact origin are allowed and that writes and
        // other sites hit the block rule. The probe asks the rule engine; it sends no request to any site.
        const check = await run(`python3 ${DIR}/cdp.py gatecheck ${start.origin}`, { timeoutMs: 40_000 }) as CommandResult;
        if (check.exitCode !== 0 || !gateVerified(JSON.parse(check.stdout.slice(0, 2_000)))) throw new Error('The browser request gate could not be verified.');
        const opened = await run(`python3 ${DIR}/cdp.py navigate ${DIR}/start-url.txt`) as CommandResult;
        if (opened.exitCode !== 0) throw new Error('The start page could not be opened.');
      } catch (error) {
        // The sandbox exists: hand its id back so teardown is awaited on an independent clock.
        const reason = signal.aborted ? 'The task ended during E2B setup.' : 'The E2B sandbox started but its browser guard could not be verified.';
        throw new SandboxCreateError(reason, desktop.sandboxId, { cause: error });
      }
      const relay = options.handoff?.relay;
      let revoke: (() => void) | null = null;
      const step = async (command: string, inner: AbortSignal, timeoutMs = 15_000) => { const result = await raceAbort(desktop.commands.run(command, { timeoutMs, envs: { DISPLAY: desktop.display ?? ':0' } }), inner) as CommandResult; if (result.exitCode !== 0) throw Object.assign(new Error('A hand-off step failed in the sandbox.'), { exitCode: result.exitCode, stderr: (result as { stderr?: unknown }).stderr }); return result.stdout.slice(0, 20_000); };
      const sets = (text: string) => { const value = (JSON.parse(text) as { sets?: unknown }).sets; return Array.isArray(value) ? value.join(',') : ''; };
      /** Times one stage and reports how it ended. The report never carries an error's text. */
      const staged = async <T>(name: HandoffStage['step'], stage: string, inner: AbortSignal, work: () => Promise<T> | T): Promise<T> => {
        const started = Date.now(), tell = (rest: Partial<HandoffStage> & { ok: boolean }) => { try { options.onStage?.({ leaseId: spec.leaseId, sandboxId: desktop.sandboxId, step: name, stage, ms: Date.now() - started, ...rest }); } catch { /* observers never affect a hand-off */ } };
        try { const value = await work(); tell({ ok: true }); return value; }
        catch (error) {
          const detail = error as { name?: unknown; exitCode?: unknown; stderr?: unknown } | null;
          // The sandbox script writes "ErrorClass:short words". Kept only when it is exactly that shape, so no address, number or token can pass.
          const word = typeof detail?.stderr === 'string' ? /^[A-Za-z]{1,40}:[a-z]{1,20}(?: [a-z]{1,20}){0,3}$/.exec(detail.stderr.trim())?.[0] ?? '' : '';
          tell({ ok: false, error: inner.aborted ? 'aborted' : typeof detail?.exitCode === 'number' ? 'exit' : String(detail?.name && detail.name !== 'Error' ? detail.name : (error as { constructor?: { name?: unknown } } | null)?.constructor?.name ?? 'Error').replace(/[^A-Za-z]/g, '').slice(0, 40) || 'Error', ...(typeof detail?.exitCode === 'number' ? { exitCode: detail.exitCode } : {}), ...(word ? { word } : {}) });
          throw error;
        }
      };
      // Offered only when everything it needs is present; otherwise the job stops at sign-in as before.
      const handoff: HumanHandoff | undefined = extra && relay && desktop.stream && desktop.updateNetwork && desktop.trafficAccessToken ? {
        async open(window: HandoffWindow, ttlMs: number, inner: AbortSignal) {
          const stream = desktop.stream as NonNullable<Desktop['stream']>;
          // Browser rules first, then the VM's network edge, then the stream: the person never sees a wider network than the window's.
          const switched = await staged('open', 'gate_mode', inner, () => step(`python3 ${DIR}/cdp.py gatemode ${window}`, inner, 40_000));
          await staged('open', 'gate_mode_check', inner, () => { if (sets(switched) !== window) throw new Error('The window rules could not be switched on.'); });
          await staged('open', 'network', inner, () => raceAbort((desktop.updateNetwork as NonNullable<Desktop['updateNetwork']>)({ allowOut: [host, ...assets, ...extra[window]], denyOut: ['0.0.0.0/0'] }), inner));
          await staged('open', 'stream_start', inner, () => raceAbort(stream.start({ requireAuth: true }), inner));
          // `updateNetwork` replaces outbound rules only (SDK 2.5.0 has no ingress field there), so the private ingress set at creation is untouched.
          // Public ingress stays off: the stream answers only with the sandbox's traffic token, which the relay adds and the owner's browser never sees.
          revoke?.();
          const target = await staged('open', 'stream_address', inner, () => ({ upstream: new URL(stream.getUrl({})).origin, secret: stream.getAuthKey() }));
          const issued = await staged('open', 'grant', inner, () => relay.issue({ ...target, headers: { 'e2b-traffic-access-token': desktop.trafficAccessToken as string }, ttlMs }));
          revoke = issued.revoke;
          return { url: issued.url, expiresAt: Date.now() + ttlMs };
        },
        async close(inner: AbortSignal) {
          revoke?.(); revoke = null;
          await staged('close', 'stream_stop', inner, () => raceAbort((desktop.stream as NonNullable<Desktop['stream']>).stop(), inner));
          await staged('close', 'network', inner, () => raceAbort((desktop.updateNetwork as NonNullable<Desktop['updateNetwork']>)(readOnly), inner));
          await staged('close', 'gate_mode', inner, () => step(`python3 ${DIR}/cdp.py gatemode gate`, inner, 40_000));
          // The same proof as at start: the loaded extension must answer exactly as the read-only gate does.
          await staged('close', 'gate_check', inner, async () => { if (!gateVerified(JSON.parse(await step(`python3 ${DIR}/cdp.py gatecheck ${start.origin}`, inner, 40_000)))) throw new Error('The read-only gate could not be verified after the hand-off.'); });
        },
        async project(inner: AbortSignal) {
          const pages = await staged('project', 'location', inner, async () => JSON.parse(await step(`python3 ${DIR}/cdp.py location`, inner)).pages);
          // One page, on the store's own origin; anything else is not read.
          if (!Array.isArray(pages) || pages.length !== 1 || typeof pages[0] !== 'string' || new URL(pages[0]).origin !== start.origin) return null;
          return staged('project', 'read', inner, async () => JSON.parse(await step(`python3 ${DIR}/cdp.py project ${DIR}/profile.json`, inner)));
        },
      } : undefined;
      return {
        externalId: desktop.sandboxId,
        ...(handoff ? { handoff } : {}),
        guard: guardFor(desktop, spec.screen),
        screenshot: inner => raceAbort(desktop.screenshot(), inner),
        async act(action: ScopedAction, inner: AbortSignal) {
          if (action.type === 'click') await raceAbort(desktop.leftClick(Math.round(action.x), Math.round(action.y)), inner);
          else if (action.type === 'move') await raceAbort(desktop.moveMouse(Math.round(action.x), Math.round(action.y)), inner);
          else if (action.type === 'scroll') {
            await raceAbort(desktop.moveMouse(Math.round(action.x), Math.round(action.y)), inner);
            if (action.dy) await raceAbort(desktop.scroll(action.dy > 0 ? 'down' : 'up', Math.max(1, Math.min(10, Math.round(Math.abs(action.dy) / 100)))), inner);
          } else await raceAbort(new Promise<void>(resolve => setTimeout(resolve, Math.min(2_000, Math.max(0, action.ms)))), inner);
        },
      };
    },
    destroy,
    /** Provider evidence, independent of the kill call: the sandbox is absent from this deployment's tagged list and a direct lookup says not found. */
    async verifyDestroyed(externalId, signal) {
      if ((await this.list(signal)).some(item => item.externalId === externalId)) return false;
      try { await raceAbort(sdk.Sandbox.getInfo(externalId, connection), signal); return false; }
      catch (error) { if (signal.aborted) throw signal.reason; if (error instanceof sdk.SandboxNotFoundError) return true; throw error; }
    },
    async list(signal): Promise<ListedSandbox[]> {
      const found: ListedSandbox[] = [], pages = sdk.Sandbox.list({ apiKey, query: { metadata: { oron: tag } } });
      for (let page = 0; pages.hasNext && page < 10; page++) for (const item of await raceAbort(pages.nextItems(), signal)) {
        if (item.metadata?.oron === tag) found.push({ externalId: item.sandboxId, leaseId: item.metadata.oron_lease ?? null, startedAt: item.startedAt instanceof Date ? item.startedAt.getTime() : null });
      }
      return found;
    },
  };
}
