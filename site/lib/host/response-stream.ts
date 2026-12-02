/**
 * Host seam for response body limits. A Vercel Function may not return a buffered response body over 4.5 MB;
 * a streamed response has no such cap. Sites returns the whole body. The host is read from the composition
 * root that replaces `cloudflare:workers`; no request value can select the transport.
 */
import * as host from "cloudflare:workers";

export type ResponseTransport = "buffered" | "streamed";

export function responseTransport(): ResponseTransport {
  return (host as unknown as { HOST_KIND?: unknown }).HOST_KIND === "vercel" ? "streamed" : "buffered";
}

export const STREAM_CHUNK_BYTES = 64 * 1024;

/**
 * The same status, headers and bytes as `response`, sent as a stream of bounded chunks with no declared
 * length. The handler's body is read as it is pulled and cut into pieces of at most `STREAM_CHUNK_BYTES`
 * (`subarray` views, no copy), so no second copy of the whole body is held here. A reader that leaves
 * cancels the source. A response without a body is returned as it is.
 */
export function streamed(response: Response): Response {
  if (!response.body) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const reader = response.body.getReader();
  let pending: Uint8Array | null = null, offset = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (!pending || offset >= pending.byteLength) {
        const next = await reader.read();
        if (next.done) { controller.close(); return; }
        pending = next.value; offset = 0;
      }
      controller.enqueue(pending.subarray(offset, offset += STREAM_CHUNK_BYTES));
    },
    cancel(reason) { return reader.cancel(reason); },
  }, { highWaterMark: 0 });
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

/** A read-only download built by an existing handler, sent in the shape this host can return. */
export async function download(handler: (request: Request) => Promise<Response>, request: Request): Promise<Response> {
  const response = await handler(request);
  return responseTransport() === "streamed" && response.ok ? streamed(response) : response;
}
