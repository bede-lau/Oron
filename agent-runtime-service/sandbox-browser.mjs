import { deniedSubnets, publicIPv4 } from "./public-address.mjs";
import { guestSource, playwrightVersion } from "./sandbox-guest.mjs";

/**
 * Browser fallback in a provider microVM instead of a local Chromium process.
 *
 * Provider port (the SDK adapter lives with the host that installs it):
 *   create({ snapshotId, timeoutMs, networkPolicy, tags, signal }) -> { id, write(files, signal), run({cmd,args,timeoutMs,signal}) -> {exitCode, stdout}, stop(signal) -> status }
 *   list(tags, signal) -> [{ id, createdAt, stop(signal) -> status }]
 *
 * The guest receives the URL only. Egress is enforced by the provider, not by the guest.
 */
export const sandboxLimits = {
  ttlMs: 60_000,        // provider-side lifetime if this process dies
  runMs: 18_000,        // inside the 22 s website deadline
  cleanupMs: 10_000,
  stdoutChars: 96_000,
};
export const sandboxTags = { oron: "agent-runtime-browser" };
const guestPath = "/tmp/oron-reader.mjs";

/** Only the registered host, read-only methods, and never a private range even if DNS changes. */
export function egressPolicy(hostname) {
  return {
    allow: { [hostname]: [
      { match: { method: ["GET", "HEAD"] }, transform: [{}] },
      { response: { statusCode: 403 } },
    ] },
    subnets: { deny: deniedSubnets.map(([address, mask]) => `${address}/${mask}`) },
  };
}

const log = (event, fields = {}) => console.info(JSON.stringify({ event, ...fields }));

async function stopExactly(lease) {
  const started = performance.now();
  let status;
  try {
    status = await lease.stop(AbortSignal.timeout(sandboxLimits.cleanupMs));
  } catch {
    status = "unknown";
  }
  if (status !== "stopped") {
    log("sandbox_cleanup_failed", { id: lease.id, status });
    throw new Error("The browser sandbox is still running");
  }
  log("sandbox_terminated", { id: lease.id, elapsedMs: Math.ceil(performance.now() - started) });
}

/** Stops tagged sandboxes that outlived their lease (a create whose response was lost, or a crashed instance). */
export async function reconcileSandboxes(provider, now = Date.now) {
  let stopped = 0, failed = 0;
  const signal = AbortSignal.timeout(sandboxLimits.cleanupMs);
  for (const stale of await provider.list(sandboxTags, signal)) {
    if (now() - stale.createdAt <= sandboxLimits.ttlMs) continue;
    try {
      if (await stale.stop(signal) === "stopped") stopped += 1; else failed += 1;
    } catch {
      failed += 1;
    }
  }
  if (stopped || failed) log("sandbox_reconciled", { stopped, failed });
  return { stopped, failed };
}

export function sandboxBrowserRead({ provider, snapshotId, resolve }) {
  if (typeof snapshotId !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(snapshotId)) throw new Error("Missing browser sandbox snapshot");
  return async (address, signal) => {
    await publicIPv4(address.hostname, resolve);
    signal.throwIfAborted();
    const lease = await provider.create({
      snapshotId, timeoutMs: sandboxLimits.ttlMs, networkPolicy: egressPolicy(address.hostname), tags: sandboxTags, signal,
    });
    let result, failure;
    try {
      signal.throwIfAborted();
      await lease.write([{ path: guestPath, content: guestSource }], signal);
      const run = await lease.run({ cmd: "node", args: [guestPath, address.href], timeoutMs: sandboxLimits.runMs, signal });
      if (run.exitCode !== 0 || typeof run.stdout !== "string" || run.stdout.length > sandboxLimits.stdoutChars) {
        throw new Error("The browser sandbox did not return evidence");
      }
      const { ok, playwright, evidence } = JSON.parse(run.stdout);
      if (ok !== true || playwright !== playwrightVersion || !evidence || typeof evidence.url !== "string" ||
          new URL(evidence.url).origin !== address.origin || typeof evidence.title !== "string" || evidence.title.length > 512 ||
          typeof evidence.text !== "string" || evidence.text.length > 16_000) throw new Error("The browser sandbox returned unverifiable evidence");
      result = { url: evidence.url, title: evidence.title, text: evidence.text };
    } catch (error) {
      failure = error;
    }
    await stopExactly(lease);
    if (failure) throw failure;
    return result;
  };
}
