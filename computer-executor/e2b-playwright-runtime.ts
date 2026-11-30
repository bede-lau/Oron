import { Sandbox } from 'e2b';
import { SandboxCreateError, type SandboxProvider } from '../site/lib/oron/computer/contracts.ts';
import type { PlaywrightRuntime } from './playwright-provider.ts';

const PORT = 9223;
const DIR = '/tmp/oron-playwright';
const START = `
const { writeFileSync } = require('node:fs');
const { chromium } = require('/opt/oron-playwright/node_modules/playwright');
chromium.launchServer({ host: '0.0.0.0', port: ${PORT}, chromiumSandbox: true }).then(server => {
  writeFileSync('${DIR}/endpoint', server.wsEndpoint(), { mode: 0o600 });
}, () => process.exit(1));
`;

export function e2bPlaywrightRuntime({ apiKey, template, tag, lifecycle }: {
  apiKey: string; template: string; tag: string;
  lifecycle: Pick<SandboxProvider, 'destroy' | 'list'>;
}): PlaywrightRuntime {
  if (!/^[a-z0-9]{20}$/.test(template)) throw new Error('The Playwright VM requires an E2B template ID.');
  return {
    async create({ leaseId, origin, ttlMs }, signal) {
      const target = new URL(origin);
      if (target.protocol !== 'https:' || target.origin !== origin || target.port) {
        throw new SandboxCreateError('The Playwright VM requires a standard HTTPS origin.');
      }
      signal.throwIfAborted();
      let vm: Sandbox | undefined;
      try {
        // Capture the returned ID even if cancellation arrives during allocation.
        vm = await Sandbox.create(template, {
          apiKey, timeoutMs: ttlMs, requestTimeoutMs: 12_000,
          metadata: { oron: tag, oron_lease: leaseId },
          lifecycle: { onTimeout: 'kill', autoResume: false },
          network: { allowOut: [target.hostname], denyOut: ['0.0.0.0/0'], allowPublicTraffic: false },
        });
        signal.throwIfAborted();
        if (!vm.trafficAccessToken) throw new Error('Private sandbox ingress was not established.');
        const setup = { requestTimeoutMs: 4_000, signal };
        await vm.files.makeDir(DIR, setup);
        await vm.files.write(`${DIR}/start.cjs`, START, setup);
        signal.throwIfAborted();
        await vm.commands.run('ip -6 route show default | grep -q . && exit 1; ip -6 route show default', { ...setup, timeoutMs: 2_000 });
        await vm.commands.run(`node ${DIR}/start.cjs`, {
          ...setup, background: true, timeoutMs: 0, envs: { PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright' },
        });
        const ready = await vm.commands.run(
          `for i in 1 2 3 4 5 6 7 8 9 10; do if test -s ${DIR}/endpoint; then cat ${DIR}/endpoint; exit 0; fi; sleep 1; done; exit 1`,
          { timeoutMs: 12_000, requestTimeoutMs: 13_000, signal },
        );
        signal.throwIfAborted();
        const local = new URL(ready.stdout.trim());
        if (local.protocol !== 'ws:' || local.port !== String(PORT) || !/^\/[a-zA-Z0-9_-]+$/.test(local.pathname)) {
          throw new Error('The guest did not establish a browser endpoint.');
        }
        return {
          id: vm.sandboxId, endpoint: `wss://${vm.getHost(PORT)}${local.pathname}`,
          headers: { 'e2b-traffic-access-token': vm.trafficAccessToken },
        };
      } catch {
        throw new SandboxCreateError('The Playwright VM could not be prepared.', vm?.sandboxId ?? null);
      }
    },
    destroy: lifecycle.destroy,
    list: lifecycle.list,
  };
}
