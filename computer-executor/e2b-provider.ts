// E2B Desktop adapter (official SDK, @e2b/desktop). Registered at the service's composition root; no stable module knows it.
// The SDK is injected so the adapter can be exercised offline against a stand-in. A stand-in run is not a real VM run.
// Commands in this file are fixed strings run by this adapter to set the sandbox up and inspect its page.
// Nothing from a model, a web page or an owner is ever interpolated into a command except validated integers.
import { SandboxCreateError, type HitTarget, type ListedSandbox, type PageGuard, type SandboxDriver, type SandboxProvider, type SandboxSpec, type ScopedAction } from '../site/lib/oron/computer/contracts.ts';
import { CDP_SCRIPT, gateManifest, gateRules } from './vm-files.ts';

type CommandResult = { exitCode: number; stdout: string; stderr: string };
export type Desktop = {
  sandboxId: string;
  screenshot(): Promise<Uint8Array>;
  leftClick(x?: number, y?: number): Promise<void>;
  moveMouse(x: number, y: number): Promise<void>;
  scroll(direction?: 'up' | 'down', amount?: number): Promise<void>;
  kill(): Promise<unknown>;
  files: { write(path: string, data: string): Promise<unknown> };
  commands: { run(command: string, options?: { background?: boolean; timeoutMs?: number; envs?: Record<string, string> }): Promise<unknown> };
  display?: string;
};
export type DesktopSdk = {
  Sandbox: {
    create(options: Record<string, unknown>): Promise<Desktop>;
    kill(sandboxId: string, options: { apiKey: string }): Promise<boolean>;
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

export function e2bProvider(options: E2bOptions): SandboxProvider {
  const { sdk, apiKey } = options, tag = options.tag ?? 'oron-computer';
  if (!apiKey) throw new Error('E2B_API_KEY is not set.');
  const kill = async (externalId: string) => { await sdk.Sandbox.kill(externalId, { apiKey }); };

  function guardFor(desktop: Desktop): PageGuard {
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
        const hit = await cdp(`hit ${x} ${y}`, signal);
        if (hit.kind === 'link' && typeof hit.href === 'string') return { kind: 'link', href: hit.href.slice(0, 2_000) } satisfies HitTarget;
        return { kind: hit.kind === 'other' ? 'other' : 'control' };
      },
    };
  }

  return {
    id: 'e2b',
    async create(spec: SandboxSpec, signal: AbortSignal): Promise<SandboxDriver> {
      const start = new URL(spec.startUrl), host = start.hostname;
      let desktop: Desktop;
      try {
        desktop = await raceAbort(sdk.Sandbox.create({
          apiKey, timeoutMs: spec.ttlMs, resolution: [spec.screen.width, spec.screen.height],
          metadata: { oron: tag, oron_lease: spec.leaseId },
          // Network edge: only the task's host and its configured asset hosts are reachable from the VM.
          network: { allowOut: [host, ...(options.assetHosts?.[host] ?? [])], denyOut: ['0.0.0.0/0'] },
        }), signal, late => { void late.kill().catch(() => undefined); });
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw new SandboxCreateError('The E2B sandbox could not be created.', null, { cause: error });
      }
      try {
        const run = (command: string, extra: { background?: boolean; timeoutMs?: number } = {}) => raceAbort(desktop.commands.run(command, { timeoutMs: 15_000, ...extra, envs: { DISPLAY: desktop.display ?? ':0' } }), signal);
        await raceAbort(desktop.files.write(`${DIR}/cdp.py`, CDP_SCRIPT), signal);
        await raceAbort(desktop.files.write(`${DIR}/gate/manifest.json`, gateManifest()), signal);
        await raceAbort(desktop.files.write(`${DIR}/gate/rules.json`, gateRules(start.origin)), signal);
        await raceAbort(desktop.files.write(`${DIR}/start-url.txt`, start.href), signal);
        // Kiosk mode: no address bar, tabs or menus, and the page fills the screen so screen and page coordinates agree.
        await run(`google-chrome --kiosk --no-first-run --no-default-browser-check --disable-sync --disable-background-networking --password-store=basic --user-data-dir=${DIR}/profile --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --disable-features=DisableLoadExtensionCommandLineSwitch,Translate --load-extension=${DIR}/gate --window-position=0,0 --window-size=${Math.round(spec.screen.width)},${Math.round(spec.screen.height)} "$(cat ${DIR}/start-url.txt)"`, { background: true });
        // Fail closed: the request gate and page inspection must both be proven before the sandbox is handed out.
        const check = await run(`python3 ${DIR}/cdp.py gatecheck`, { timeoutMs: 40_000 }) as CommandResult;
        const verdict = check.exitCode === 0 ? JSON.parse(check.stdout.slice(0, 2_000)) as { offOriginBlocked?: boolean; writeBlocked?: boolean } : {};
        if (verdict.offOriginBlocked !== true || verdict.writeBlocked !== true) throw new Error('The browser request gate could not be verified.');
      } catch (error) {
        if (signal.aborted) { void desktop.kill().catch(() => undefined); throw signal.reason; }
        // The sandbox exists: hand its id back so the orchestrator destroys it.
        throw new SandboxCreateError('The E2B sandbox started but its browser guard could not be verified.', desktop.sandboxId, { cause: error });
      }
      return {
        externalId: desktop.sandboxId,
        guard: guardFor(desktop),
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
    async destroy(externalId, signal) { await raceAbort(kill(externalId), signal); },
    async list(signal): Promise<ListedSandbox[]> {
      const found: ListedSandbox[] = [], pages = sdk.Sandbox.list({ apiKey, query: { metadata: { oron: tag } } });
      for (let page = 0; pages.hasNext && page < 10; page++) for (const item of await raceAbort(pages.nextItems(), signal)) {
        if (item.metadata?.oron === tag) found.push({ externalId: item.sandboxId, leaseId: item.metadata.oron_lease ?? null, startedAt: item.startedAt instanceof Date ? item.startedAt.getTime() : null });
      }
      return found;
    },
  };
}
