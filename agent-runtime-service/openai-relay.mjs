import { Transform } from "node:stream";

const origin = "https://api.openai.com";
const sessionPath = /^\/v1\/agents\/sessions\/[a-zA-Z0-9_-]+(?:\/(events|items))?$/;
export const relayRequestLimit = 16 * 1024 * 1024;
export const relayResponseLimit = 16 * 1024 * 1024;
export const relayResponseHeaders = ["content-type", "retry-after", "x-request-id"];

export function openAIRoute(path, method) {
  if (typeof path !== "string" || !path.startsWith("/v1/") || path.length > 2048) return null;
  const url = new URL(path, origin);
  if (url.origin !== origin || url.hash || url.pathname + url.search !== path) return null;
  const simple = ["/v1/responses", "/v1/decisions", "/v1/audio/transcriptions", "/v1/agents/sessions"];
  if (simple.includes(url.pathname)) return method === "POST" && !url.search ? url : null;
  const session = sessionPath.exec(url.pathname);
  if (!session) return null;
  if (session[1] === "items") {
    const keys = [...url.searchParams.keys()];
    return method === "GET" && new Set(keys).size === keys.length &&
      keys.every((key) => ["after", "limit", "order"].includes(key)) ? url : null;
  }
  const methods = session[1] === "events" ? ["GET", "POST"] : ["GET", "DELETE"];
  return methods.includes(method) && !url.search ? url : null;
}

export async function openAIRequest(input, request, apiKey, signal) {
  const { path, method, contentType, accept, idempotencyKey, body } = input;
  const url = openAIRoute(path, method);
  if (!url || (accept !== undefined && accept !== "text/event-stream") ||
      (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || !/^[!-~]{1,255}$/.test(idempotencyKey)))) return null;
  const headers = new Headers({ Authorization: `Bearer ${apiKey}` });
  let payload;
  if (method === "POST") {
    if (typeof body !== "string") return null;
    if (url.pathname === "/v1/audio/transcriptions") {
      if (typeof contentType !== "string" || !/^multipart\/form-data; boundary=[a-zA-Z0-9_-]{8,100}$/.test(contentType) ||
          !/^[a-zA-Z0-9+/]*={0,2}$/.test(body)) return null;
      payload = Buffer.from(body, "base64");
    } else {
      if (contentType !== "application/json") return null;
      payload = body;
    }
    headers.set("Content-Type", contentType);
  } else if (body !== undefined || contentType !== undefined) return null;
  if (url.pathname.startsWith("/v1/agents/")) headers.set("OpenAI-Beta", "agents=v1");
  if (accept) headers.set("Accept", accept);
  if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
  return request(url, { method, headers, body: payload, redirect: "manual", signal });
}

export async function relayResponse(res, upstream, signal) {
  const headers = { "Cache-Control": "no-store" };
  for (const name of relayResponseHeaders) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  res.writeHead(upstream.status, headers);
  if (!upstream.body) return res.end();
  const { pipeline } = await import("node:stream/promises");
  let bytes = 0;
  const bounded = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > relayResponseLimit) return callback(new Error("response_limit"));
      callback(null, chunk);
    },
  });
  await pipeline(upstream.body, bounded, res, { signal });
}
