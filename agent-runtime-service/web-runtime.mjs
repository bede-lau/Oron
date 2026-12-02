import { requireSecret, signedClaim } from "./auth.mjs";
import { transferLimits } from "./durable-store.mjs";
import { openAIRequest, relayRequestLimit, relayResponseHeaders, relayResponseLimit } from "./openai-relay.mjs";
import { apiEndpoint, interpretationBody, interpretationTimeoutMs, maxRequest, maxResponse, object, relayTimeoutMs } from "./policy.mjs";

/**
 * The signed runtime as a web-standard handler: (Request) -> Promise<Response>.
 * Same routes, policy and upstream calls as the Node server in index.mjs; replay protection is a durable
 * claim, and a relay request larger than one platform request arrives as signed parts plus a commit.
 */
const json = (status, body) => new Response(typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body),
  { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const fail = (status, code) => json(status, { error: { code } });
const transferId = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const partPath = new RegExp(`^/v1/openai/parts/(${transferId})/([0-7])$`);
const commitPath = new RegExp(`^/v1/openai/commit/(${transferId})$`);
const nullBody = new Set([101, 204, 205, 304]);

/** Settles with the promise, or rejects as soon as the signal aborts, so no step outlives the deadline. */
function within(signal, promise) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Reads at most `maximum` bytes. The abort signal ends the read and releases the stream. */
async function boundedBytes(stream, maximum, signal) {
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader(), chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await within(signal, reader.read());
      if (done) return Buffer.concat(chunks);
      total += value.byteLength;
      if (total > maximum) throw new Error("stream_too_large");
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel(error).catch(() => {});
    throw error;
  }
}

/**
 * Streams the upstream body as it arrives. A client cancel, the byte cap or the deadline ends the stream
 * and the upstream call at once, whether or not the upstream reader is waiting.
 */
function relay(upstream, pending, signal) {
  const headers = { "Cache-Control": "no-store" };
  for (const name of relayResponseHeaders) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  if (!upstream.body || nullBody.has(upstream.status)) {
    void upstream.body?.cancel().catch(() => {});
    return new Response(null, { status: upstream.status, headers });
  }
  const reader = upstream.body.getReader();
  let bytes = 0, expire;
  const stop = (reason) => {
    signal.removeEventListener("abort", expire);
    pending.abort();
    return reader.cancel(reason).catch(() => {});
  };
  return new Response(new ReadableStream({
    start(controller) {
      expire = () => { void stop(signal.reason); try { controller.error(signal.reason); } catch { /* already closed */ } };
      if (signal.aborted) expire(); else signal.addEventListener("abort", expire, { once: true });
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (signal.aborted) return;
        if (done) { signal.removeEventListener("abort", expire); return controller.close(); }
        bytes += value.byteLength;
        if (bytes > relayResponseLimit) throw new Error("response_limit");
        controller.enqueue(value);
      } catch (error) {
        await stop(error);
        try { controller.error(error); } catch { /* already errored by the deadline */ }
      }
    },
    cancel: stop,
  }), { status: upstream.status, headers });
}

export function createWebRuntime({ secret, openAIKey, website, store, request = fetch, now = Date.now, timeouts = {} }) {
  requireSecret(secret);
  if (!openAIKey) throw new Error("Missing OpenAI runtime key");
  if (!store) throw new Error("Missing durable runtime store");

  return async function handle(req) {
    const url = new URL(req.url);
    const path = url.pathname + url.search;
    if (req.method === "GET" && path === "/healthz") return json(200, '{"status":"ok"}');
    const part = partPath.exec(path), commit = commitPath.exec(path);
    const openAI = path === "/v1/openai" || Boolean(commit);
    if (req.method !== "POST" || !openAI && !part && !["/v1/interpretation", "/v1/website"].includes(path) ||
        (part || commit) && !store.transfers) {
      return fail(404, "not_found");
    }
    const pending = new AbortController();
    const onAbort = () => pending.abort();
    if (req.signal.aborted) pending.abort(); else req.signal.addEventListener("abort", onAbort, { once: true });
    const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(openAI ? timeouts.relay ?? relayTimeoutMs : timeouts.interpretation ?? interpretationTimeoutMs)]);
    try {
      const limit = part ? transferLimits.partBytes : commit ? 1024 : path === "/v1/openai" ? relayRequestLimit : maxRequest;
      if (Number(req.headers.get("content-length")) > limit) return fail(413, "payload_too_large");
      let body = await boundedBytes(req.body, limit, signal);
      const claim = signedClaim(secret, (name) => req.headers.get(name) ?? undefined, path, body, now());
      if (!claim) return fail(401, "unauthorized");
      let fresh;
      try { fresh = await within(signal, store.claimNonce(claim)); } catch { return fail(signal.aborted ? 504 : 503, "runtime_unavailable"); }
      if (!fresh) return fail(401, "unauthorized");

      if (part) {
        if (!body.byteLength) return fail(400, "invalid_request");
        const stored = await within(signal, store.putPart(part[1], Number(part[2]), body));
        if (stored === "too_large") return fail(413, "payload_too_large");
        if (stored === "capacity") return fail(503, "transfer_capacity");
        if (stored === "conflict") return fail(409, "transfer_conflict");
        return json(200, { received: Number(part[2]) });
      }
      let input;
      try { input = JSON.parse(body); } catch { return fail(400, "invalid_json"); }
      if (!object(input)) return fail(400, "invalid_request");
      if (commit) {
        const { parts, bytes, sha256 } = input;
        if (!Number.isInteger(parts) || parts < 1 || parts > transferLimits.parts || !Number.isInteger(bytes) || bytes < 1 ||
            bytes > transferLimits.totalBytes || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) return fail(400, "invalid_request");
        const assembled = await within(signal, store.commit(commit[1], { parts, bytes, sha256 }));
        if (assembled.status === "committed") return fail(409, "transfer_committed");
        if (assembled.status !== "ready") return fail(400, "invalid_transfer");
        body = assembled.body;
        try { input = JSON.parse(body); } catch { return fail(400, "invalid_json"); }
        if (!object(input)) return fail(400, "invalid_request");
      }
      signal.throwIfAborted(); // nothing is dispatched after the deadline
      if (openAI) {
        const dispatched = openAIRequest(input, request, openAIKey, signal);
        void Promise.resolve(dispatched).then((late) => { if (signal.aborted) void late?.body?.cancel().catch(() => {}); }, () => {});
        const upstream = await within(signal, dispatched);
        if (!upstream) return fail(400, "unsupported_operation");
        return relay(upstream, pending, signal);
      }
      if (path === "/v1/website") {
        try {
          return json(200, await within(signal, website(input.url, signal)));
        } catch {
          if (signal.aborted) return fail(504, "runtime_unavailable");
          return fail(422, "website_unavailable");
        }
      }
      const interpretation = interpretationBody(input);
      if (!interpretation) return fail(400, "unsupported_interpretation");
      const upstream = await within(signal, request(apiEndpoint, {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${openAIKey}`, "Content-Type": "application/json" },
        body: interpretation,
      }));
      return json(upstream.status, await boundedBytes(upstream.body, maxResponse, signal));
    } catch (error) {
      if (error?.message === "stream_too_large") return fail(413, "payload_too_large");
      return fail(signal.aborted ? 504 : 502, "runtime_unavailable");
    } finally {
      req.signal.removeEventListener("abort", onAbort);
    }
  };
}
