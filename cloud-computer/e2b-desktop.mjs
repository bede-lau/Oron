import { SandboxNotFoundError } from "@e2b/desktop";
import { setTimeout } from "node:timers/promises";

const FIXTURE_URL = "http://127.0.0.1:8765";
const FIXTURE_FILE = "/tmp/oron-reservation-fixture.py";
const REQUEST_TIMEOUT = 10_000;
const waitForWindow = (title) => `for attempt in $(seq 1 100); do xdotool getactivewindow getwindowname 2>/dev/null | grep -Fq '${title}' && exit 0; sleep 0.2; done; exit 1`;

export function e2bDesktopProvider(sandboxClass) {
  return {
    async create({ signal }) {
      signal.throwIfAborted();
      const sandbox = await sandboxClass.create({
        timeoutMs: 120_000,
        requestTimeoutMs: REQUEST_TIMEOUT,
        resolution: [1024, 768],
        allowInternetAccess: false,
        network: { allowPublicTraffic: false },
        lifecycle: { onTimeout: "kill", autoResume: false },
      });
      return {
        async prepare(task, signal) {
          signal.throwIfAborted();
          await sandbox.files.write(FIXTURE_FILE, task.serverSource);
          signal.throwIfAborted();
          await sandbox.commands.run(`python3 ${FIXTURE_FILE}`, { background: true, timeoutMs: 120_000 });
          signal.throwIfAborted();
          await sandbox.commands.run(`curl -fsS --retry 3 --retry-connrefused --max-time 5 ${FIXTURE_URL}/state`, { timeoutMs: REQUEST_TIMEOUT });
          signal.throwIfAborted();
          await sandbox.launch("google-chrome");
          const ready = { timeoutMs: 23_000, requestTimeoutMs: 25_000 };
          await sandbox.commands.run(waitForWindow("Google Chrome"), ready);
          signal.throwIfAborted();
          // The E2B image's desktop launcher ignores URI arguments.
          await sandbox.commands.run(`xdotool key ctrl+l && xdotool type --clearmodifiers '${FIXTURE_URL}/' && xdotool key Return`, { timeoutMs: REQUEST_TIMEOUT });
          signal.throwIfAborted();
          await sandbox.commands.run(waitForWindow("Oron reservation test"), ready);
        },
        bounds: () => sandbox.getScreenSize(),
        screenshot: () => sandbox.screenshot(),
        async perform(action) {
          if (action.type !== "click" || action.button !== "left") throw new Error("Unsupported desktop action");
          await sandbox.moveMouse(action.x, action.y);
          await sandbox.leftClick();
        },
        async verify(task, signal) {
          signal.throwIfAborted();
          const { stdout } = await sandbox.commands.run(`curl -fsS --max-time 5 ${FIXTURE_URL}/state`, { timeoutMs: REQUEST_TIMEOUT });
          return task.evidence(stdout);
        },
        async close() {
          const killed = await sandbox.kill({ requestTimeoutMs: REQUEST_TIMEOUT });
          // The control plane returns false for an already absent sandbox.
          if (typeof killed !== "boolean") throw new Error("Provider did not confirm VM cleanup");
          for (const delay of [0, 75, 150]) {
            if (delay) await setTimeout(delay);
            try {
              await sandbox.getInfo({ requestTimeoutMs: REQUEST_TIMEOUT });
            } catch (error) {
              if (!(error instanceof SandboxNotFoundError)) throw error;
              return {
                kind: "microvm",
                status: killed ? "terminated" : "already_absent",
                sandboxId: sandbox.sandboxId,
                controlPlane: "not_found",
              };
            }
          }
          throw new Error("E2B still reports the sandbox after termination");
        },
      };
    },
    async destroy(lease) {
      return lease.close();
    },
  };
}
