export async function create_sandbox_vm(provider, options) {
  options.signal.throwIfAborted();
  return provider.create(options);
}

export async function run_computer_task(runner, lease, task, signal, verifyCompletion) {
  signal.throwIfAborted();
  return runner.run(lease, task, signal, verifyCompletion);
}

export async function destroy_sandbox_vm(provider, lease) {
  return provider.destroy(lease);
}

export async function executeCloudGoal({ provider, runner, task, signal }) {
  const lease = await create_sandbox_vm(provider, { signal });
  let result;
  let failed = false;
  let taskFailure;
  let cleanup;
  let evidence;
  let cleanupPromise;
  let terminalAt;
  let cleanupStartedAt;
  let cleanupConfirmedAt;
  const startCleanup = () => {
    terminalAt ??= performance.now();
    if (!cleanupPromise) {
      cleanupStartedAt = performance.now();
      cleanupPromise = destroy_sandbox_vm(provider, lease).then((receipt) => {
        cleanupConfirmedAt = performance.now();
        return receipt;
      });
      // Cancellation can start cleanup before the runner reaches finally.
      cleanupPromise.catch(() => {});
    }
    return cleanupPromise;
  };
  const verifyCompletion = async () => {
    signal.throwIfAborted();
    evidence = await lease.verify(task, signal);
    signal.throwIfAborted();
    if (evidence) startCleanup();
    return Boolean(evidence);
  };

  signal.addEventListener("abort", startCleanup, { once: true });
  if (signal.aborted) startCleanup();
  try {
    result = await run_computer_task(runner, lease, task, signal, verifyCompletion);
    signal.throwIfAborted();
    if (!evidence && !await verifyCompletion()) throw new Error("The task lacks independent confirmation");
    result = { ...result, evidence };
  } catch (error) {
    failed = true;
    taskFailure = error;
  } finally {
    signal.removeEventListener("abort", startCleanup);
    try {
      cleanup = await startCleanup();
      if (!cleanup) throw new Error("The provider did not acknowledge sandbox release");
    } catch (error) {
      if (failed) throw new AggregateError([taskFailure, error], "Task and VM cleanup failed");
      throw error;
    }
  }
  if (failed) throw taskFailure;
  return {
    ...result,
    cleanup,
    lifecycle: {
      teardownDispatchMs: cleanupStartedAt - terminalAt,
      teardownConfirmationMs: cleanupConfirmedAt - cleanupStartedAt,
    },
  };
}
