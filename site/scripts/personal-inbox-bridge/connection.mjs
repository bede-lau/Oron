const DEFAULT_RETRY_MS = 3_000;
const MAX_RETRY_MS = 30_000;
const STABLE_CONNECTION_MS = 60_000;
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
  stableConnectionMs = STABLE_CONNECTION_MS,
  pollMs = POLL_MS,
}) {
  let started = false;
  let stopped = false;
  let attemptInFlight = false;
  let pollInFlight = false;
  let retryTimer = null;
  let pollTimer = null;
  let controller = null;
  let stableTimer = null;
  let retryCount = 0;
  let pollRetryCount = 0;

  function stopPolling() {
    if (pollTimer !== null) timers.clearTimeout(pollTimer);
    pollTimer = null;
  }

  function scheduleRetry() {
    if (stopped || retryTimer !== null) return null;
    const delay = Math.min(retryBaseMs * (2 ** retryCount), retryMaxMs);
    retryCount++;
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      void attempt();
    }, delay);
    return delay;
  }

  function clearStableTimer() {
    if (stableTimer !== null) timers.clearTimeout(stableTimer);
    stableTimer = null;
  }

  function markConnected() {
    if (stopped || retryTimer !== null) return false;
    clearStableTimer();
    stableTimer = timers.setTimeout(() => {
      stableTimer = null;
      if (!stopped) retryCount = 0;
    }, stableConnectionMs);
    return true;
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
    clearStableTimer();
    return scheduleRetry();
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
    clearStableTimer();
    stopPolling();
    controller?.abort();
  }

  return { start, reconnect, markConnected, startPolling, stopPolling, stop };
}

const DISCONNECT_LABELS = new Map([
  [401, 'logged_out'],
  [408, 'connection_lost_or_timed_out'],
  [411, 'multidevice_mismatch'],
  [428, 'connection_closed'],
  [440, 'connection_replaced'],
  [500, 'bad_session'],
  [503, 'service_unavailable'],
  [515, 'restart_required'],
]);

export function formatDisconnectDiagnostic(status, openDurationMs, retryDelayMs) {
  const code = Number.isSafeInteger(status) && status >= 100 && status <= 999 ? status : null;
  const label = code === null ? 'unknown' : (DISCONNECT_LABELS.get(code) || 'other');
  const seconds = value => Number.isFinite(value) && value >= 0
    ? `${Math.round(value / 1_000)}s`
    : 'unknown';
  const retry = Number.isFinite(retryDelayMs) && retryDelayMs >= 0
    ? `retrying in ${seconds(retryDelayMs)}`
    : 'not retrying';
  return `WhatsApp connection closed (${code ?? 'unknown'}: ${label}; open ${seconds(openDurationMs)}); ${retry}.`;
}
