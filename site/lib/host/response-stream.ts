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
 * length. One chunk is handed over per pull, so a slow or departed reader holds no more than the body that
 * the handler had already built. A response without a body is returned as it is.
 */
export async function streamed(response: Response): Promise<Response> {
  if (!response.body) return response;
  const bytes = new Uint8Array(await response.arrayBuffer());
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) { controller.close(); return; }
      controller.enqueue(bytes.subarray(offset, offset += STREAM_CHUNK_BYTES));
    },
  }, { highWaterMark: 0 });
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

/** A read-only download built by an existing handler, sent in the shape this host can return. */
export async function download(handler: (request: Request) => Promise<Response>, request: Request): Promise<Response> {
  const response = await handler(request);
  return responseTransport() === "streamed" && response.ok ? streamed(response) : response;
}
