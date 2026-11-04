const DEFAULT_RETRY_MS = 3_000;
const MAX_RETRY_MS = 30_000;
const POLL_MS = 2_500;
const POLL_RETRY_BASE_MS = 5_000;
const POLL_RETRY_MAX_MS = 60_000;

export function validatedWebVersion(result) {
  if (!result?.isLatest || !Array.isArray(result.version) || result.version.length !== 3 ||
      !result.version.every(value => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error('Current WhatsApp web revision is unavailable');
  }
  return [...result.version];
}

/** Owns all reconnect and outbox-poll timers for one bridge socket lifecycle. */
export function createConnectionLifecycle({
  fetchVersion,
  connect,
  poll,
  timers = globalThis,
  onUnavailable = () => {},
  onPollUnauthorized = () => {},
  onPollUnavailable = () => {},
  retryBaseMs = DEFAULT_RETRY_MS,
  retryMaxMs = MAX_RETRY_MS,
  pollMs = POLL_MS,
}) {
  let started = false;
  let stopped = false;
  let attemptInFlight = false;
  let pollInFlight = false;
  let retryTimer = null;
  let pollTimer = null;
  let controller = null;
  let retryCount = 0;
  let pollRetryCount = 0;

  function stopPolling() {
    if (pollTimer !== null) timers.clearTimeout(pollTimer);
    pollTimer = null;
  }

  function scheduleRetry() {
    if (stopped || retryTimer !== null) return;
    const delay = Math.min(retryBaseMs * (2 ** retryCount), retryMaxMs);
    retryCount++;
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      void attempt();
    }, delay);
  }

  async function attempt() {
    if (stopped || attemptInFlight) return;
    attemptInFlight = true;
    controller = new AbortController();
    try {
      const result = await fetchVersion({ signal: controller.signal });
      if (stopped) return;
      const version = validatedWebVersion(result);
      await connect(version);
      retryCount = 0;
    } catch {
      if (!stopped) {
        // Provider errors can include credential-bearing URLs. Keep diagnostics fixed.
        try { onUnavailable(); } catch { /* Diagnostics cannot break retry scheduling. */ }
        scheduleRetry();
      }
    } finally {
      controller = null;
      attemptInFlight = false;
    }
  }

  function start() {
    if (started || stopped) return Promise.resolve();
    started = true;
    return attempt();
  }

  function reconnect() {
    if (stopped || !started) return;
    stopPolling();
    scheduleRetry();
  }

  function schedulePoll(delay = pollMs) {
    if (stopped || retryTimer !== null || !poll || pollTimer !== null) return;
    pollTimer = timers.setTimeout(async () => {
      pollTimer = null;
      if (stopped || pollInFlight) return;
      pollInFlight = true;
      try {
        await poll();
        pollRetryCount = 0;
        schedulePoll();
      } catch (error) {
        if (stopped) return;
        if (error?.status === 401 || error?.status === 403) {
          try { onPollUnauthorized(error.status); } catch { /* Diagnostics cannot break lifecycle handling. */ }
          return;
        }
        const delay = Math.min(POLL_RETRY_BASE_MS * (2 ** pollRetryCount), POLL_RETRY_MAX_MS);
        pollRetryCount++;
        try { onPollUnavailable(Number.isInteger(error?.status) ? error.status : null, delay); } catch { /* Diagnostics cannot break retry scheduling. */ }
        schedulePoll(delay);
      } finally {
        pollInFlight = false;
      }
    }, delay);
  }

  function startPolling() {
    if (stopped || retryTimer !== null || !poll || pollTimer !== null || pollInFlight) return;
    schedulePoll();
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    if (retryTimer !== null) timers.clearTimeout(retryTimer);
    retryTimer = null;
    stopPolling();
    controller?.abort();
  }

  return { start, reconnect, startPolling, stopPolling, stop };
}
