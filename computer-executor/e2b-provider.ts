// E2B Desktop adapter (official SDK, @e2b/desktop). Registered at the service's composition root; no stable module knows it.
// The SDK is injected so the adapter can be exercised offline against a stand-in. A stand-in run is not a real VM run.
// Commands in this file are fixed strings run by this adapter to set the sandbox up and inspect its page.
// Nothing from a model, a web page or an owner is ever interpolated into a command except validated integers.
import { setTimeout as sleep } from 'node:timers/promises';
import { SandboxCreateError, type HitTarget, type ListedSandbox, type PageGuard, type SandboxDriver, type SandboxProvider, type SandboxSpec, type ScopedAction } from '../site/lib/oron/computer/contracts.ts';
import { CDP_SCRIPT, CHROME_LAUNCH_SCRIPT, GATE_WORKER, checkAssetHosts, gateManifest, gateRules } from './vm-files.ts';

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
};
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
};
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
      signal.throwIfAborted();
      let desktop: Desktop;
      try {
        desktop = await raceAbort(sdk.Sandbox.create({
          apiKey, requestTimeoutMs: 12_000, timeoutMs: spec.ttlMs, resolution: [spec.screen.width, spec.screen.height],
          metadata: { oron: tag, oron_lease: spec.leaseId },
          lifecycle: { onTimeout: 'kill', autoResume: false },
          // Network edge: only the task's host and its configured asset hosts are reachable from the VM.
          // No public ingress: the sandbox's ports (including the browser's debugging port) are never reachable from outside.
          network: { allowOut: [host, ...assets], denyOut: ['0.0.0.0/0'], allowPublicTraffic: false },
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
        await raceAbort(desktop.files.write(`${DIR}/gate/manifest.json`, gateManifest()), signal);
        await raceAbort(desktop.files.write(`${DIR}/gate/rules.json`, gateRules(start.origin, assets)), signal);
        await raceAbort(desktop.files.write(`${DIR}/gate/gate.js`, GATE_WORKER), signal);
        await raceAbort(desktop.files.write(`${DIR}/start-url.txt`, start.href), signal);
        // Kiosk mode: no address bar, tabs or menus, and the page fills the screen so screen and page coordinates agree.
        // The browser starts on a blank page: nothing external is requested until the gate has been verified.
        await run(`python3 ${DIR}/launch.py ${Math.round(spec.screen.width)} ${Math.round(spec.screen.height)}`, { background: true });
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
      return {
        externalId: desktop.sandboxId,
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
    async list(signal): Promise<ListedSandbox[]> {
      const found: ListedSandbox[] = [], pages = sdk.Sandbox.list({ apiKey, query: { metadata: { oron: tag } } });
      for (let page = 0; pages.hasNext && page < 10; page++) for (const item of await raceAbort(pages.nextItems(), signal)) {
        if (item.metadata?.oron === tag) found.push({ externalId: item.sandboxId, leaseId: item.metadata.oron_lease ?? null, startedAt: item.startedAt instanceof Date ? item.startedAt.getTime() : null });
      }
      return found;
    },
  };
}
