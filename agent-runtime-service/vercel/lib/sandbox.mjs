/**
 * The only module that loads the Vercel Sandbox SDK. It authenticates with the function's own platform
 * identity; nothing from this process's environment is passed to a guest.
 */
export async function openSandboxProvider() {
  const { Sandbox } = await import("@vercel/sandbox");
  const lease = (sandbox) => ({
    id: sandbox.name,
    write: (files, signal) => sandbox.writeFiles(files, { signal }),
    async run({ cmd, args, timeoutMs, signal }) {
      const finished = await sandbox.runCommand({ cmd, args, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
      return { exitCode: finished.exitCode, stdout: await finished.stdout({ signal }) };
    },
    stop: async (signal) => (await sandbox.stop({ signal })).status,
  });
  return {
    async create({ snapshotId, timeoutMs, networkPolicy, tags, signal }) {
      return lease(await Sandbox.create({
        source: { type: "snapshot", snapshotId }, timeout: timeoutMs, networkPolicy, tags,
        persistent: false, resources: { vcpus: 2 }, signal,
      }));
    },
    async list(tags, signal) {
      const page = await Sandbox.list({ tags, signal });
      const found = [];
      for await (const item of page) {
        if (!["pending", "running"].includes(item.status)) continue;
        found.push({ id: item.name, createdAt: item.createdAt,
          stop: async (stopSignal) => (await (await Sandbox.get({ name: item.name, resume: false, signal: stopSignal })).stop({ signal: stopSignal })).status });
      }
      return found;
    },
  };
}
