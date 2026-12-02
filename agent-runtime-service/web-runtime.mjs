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

async function boundedBytes(stream, maximum) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream ?? []) {
    total += chunk.byteLength;
    if (total > maximum) throw new Error("stream_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Streams the upstream body as it arrives; a client cancel, the byte cap or the deadline ends the upstream call. */
function relay(upstream, pending) {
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
  let bytes = 0;
  const stop = (reason) => {
    pending.abort();
    return reader.cancel(reason).catch(() => {});
  };
  return new Response(new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) return controller.close();
        bytes += value.byteLength;
        if (bytes > relayResponseLimit) throw new Error("response_limit");
        controller.enqueue(value);
      } catch (error) {
        await stop(error);
        controller.error(error);
      }
    },
    cancel: stop,
  }), { status: upstream.status, headers });
}

export function createWebRuntime({ secret, openAIKey, website, store, request = fetch, now = Date.now }) {
  requireSecret(secret);
  if (!openAIKey) throw new Error("Missing OpenAI runtime key");
  if (!store) throw new Error("Missing durable runtime store");

  return async function handle(req) {
    const url = new URL(req.url);
    const path = url.pathname + url.search;
    if (req.method === "GET" && path === "/healthz") return json(200, '{"status":"ok"}');
    const part = partPath.exec(path), commit = commitPath.exec(path);
    const openAI = path === "/v1/openai" || Boolean(commit);
    if (req.method !== "POST" || !openAI && !part && !["/v1/interpretation", "/v1/website"].includes(path)) {
      return fail(404, "not_found");
    }
    const pending = new AbortController();
    const onAbort = () => pending.abort();
    if (req.signal.aborted) pending.abort(); else req.signal.addEventListener("abort", onAbort, { once: true });
    const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(openAI ? relayTimeoutMs : interpretationTimeoutMs)]);
    try {
      const limit = part ? transferLimits.partBytes : commit ? 1024 : path === "/v1/openai" ? relayRequestLimit : maxRequest;
      if (Number(req.headers.get("content-length")) > limit) return fail(413, "payload_too_large");
      let body = await boundedBytes(req.body, limit);
      const claim = signedClaim(secret, (name) => req.headers.get(name) ?? undefined, path, body, now());
      if (!claim) return fail(401, "unauthorized");
      let fresh;
      try { fresh = await store.claimNonce(claim); } catch { return fail(503, "runtime_unavailable"); }
      if (!fresh) return fail(401, "unauthorized");

      if (part) {
        if (!body.byteLength) return fail(400, "invalid_request");
        const stored = await store.putPart(part[1], Number(part[2]), body);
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
        const assembled = await store.commit(commit[1], { parts, bytes, sha256 });
        if (assembled.status === "committed") return fail(409, "transfer_committed");
        if (assembled.status !== "ready") return fail(400, "invalid_transfer");
        body = assembled.body;
        try { input = JSON.parse(body); } catch { return fail(400, "invalid_json"); }
        if (!object(input)) return fail(400, "invalid_request");
      }
      if (openAI) {
        const upstream = await openAIRequest(input, request, openAIKey, signal);
        if (!upstream) return fail(400, "unsupported_operation");
        return relay(upstream, pending);
      }
      if (path === "/v1/website") {
        try {
          return json(200, await website(input.url, signal));
        } catch {
          return fail(422, "website_unavailable");
        }
      }
      const interpretation = interpretationBody(input);
      if (!interpretation) return fail(400, "unsupported_interpretation");
      const upstream = await request(apiEndpoint, {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${openAIKey}`, "Content-Type": "application/json" },
        body: interpretation,
      });
      return json(upstream.status, await boundedBytes(upstream.body, maxResponse));
    } catch (error) {
      if (error?.message === "stream_too_large") return fail(413, "payload_too_large");
      return fail(signal.aborted ? 504 : 502, "runtime_unavailable");
    }
  };
}
