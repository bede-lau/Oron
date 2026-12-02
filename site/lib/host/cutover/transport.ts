/**
 * The host's own transport for its trusted storage clients.
 *
 * A storage client that speaks HTTP sends every statement, reads included, as a POST. Behind the outbound fence
 * that would look like a provider mutation, so a frozen source could not even be read or have its freeze
 * inspected. The storage clients therefore get this transport explicitly, at construction, and never resolve the
 * global `fetch`. What may be written is still decided by the storage fence in front of those clients.
 *
 * Only the host composition that opens a store may import this module (a test asserts it). Application and
 * provider code has no path to it and stays behind the outbound fence.
 */
let unfenced: typeof fetch | null = null;

/** Called once by the fence, with the dispatch it is about to wrap. */
export function keepHostTransport(dispatch: typeof fetch) {
  unfenced ??= dispatch;
}

/** Resolved on each call: the dispatch the fence wrapped, or the global `fetch` while no fence has been installed. */
export function hostPrivateTransport(): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => (unfenced ?? globalThis.fetch)(input, init)) as typeof fetch;
}
