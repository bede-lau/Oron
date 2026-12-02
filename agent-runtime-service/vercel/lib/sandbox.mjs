/**
 * The only module that loads the Vercel Sandbox SDK. It authenticates with the function's own platform
 * identity; nothing from this process's environment is passed to a guest. `client` exists so a test can
 * hand the SDK an intercepted `fetch` and synthetic credentials; the composition passes nothing.
 */
const pollMs = 500;

export async function openSandboxProvider(client = {}) {
  const { Sandbox } = await import("@vercel/sandbox");
  /** `stop` answers after one request and may report "stopping"; wait until the provider reports the end state. */
  const stopped = async (sandbox, signal) => {
    let status = (await sandbox.stop({ signal })).status;
    while (status === "stopping") {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, pollMs);
        signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
      });
      status = (await Sandbox.get({ ...client, name: sandbox.name, resume: false, signal })).status;
    }
    return status;
  };
  const lease = (sandbox) => ({
    id: sandbox.name,
    write: (files, signal) => sandbox.writeFiles(files, { signal }),
    async run({ cmd, args, timeoutMs, signal }) {
      const finished = await sandbox.runCommand({ cmd, args, timeoutMs, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
      return { exitCode: finished.exitCode, stdout: await finished.stdout({ signal }) };
    },
    stop: (signal) => stopped(sandbox, signal),
  });
  return {
    async create({ snapshotId, timeoutMs, networkPolicy, tags, signal }) {
      return lease(await Sandbox.create({
        ...client, source: { type: "snapshot", snapshotId }, timeout: timeoutMs, networkPolicy, tags,
        persistent: false, resources: { vcpus: 2 }, signal,
      }));
    },
    async list(tags, signal) {
      const page = await Sandbox.list({ ...client, tags, signal });
      const found = [];
      for await (const item of page) {
        if (!["pending", "running", "stopping"].includes(item.status)) continue;
        found.push({ id: item.name, createdAt: item.createdAt,
          stop: async (stopSignal) => stopped(await Sandbox.get({ ...client, name: item.name, resume: false, signal: stopSignal }), stopSignal) });
      }
      return found;
    },
  };
}
