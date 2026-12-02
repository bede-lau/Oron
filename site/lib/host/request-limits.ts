/**
 * Host seam for request body limits. Sites accepts the chat multipart request whole. A Vercel Function
 * rejects any request body over 4.5 MB before the application runs, so that host stages each file in its
 * own request (lib/oron/chat-upload-staging.ts). The host is read from the composition root that replaces
 * `cloudflare:workers`; no request header, query or client value can select the transport.
 */
import * as host from "cloudflare:workers";

/** Vercel Functions request and response body cap, read conservatively as decimal megabytes. */
export const VERCEL_FUNCTION_BODY_LIMIT_BYTES = 4_500_000;

export type ChatUploadTransport = "multipart" | "staged";

export function chatUploadTransport(): ChatUploadTransport {
  return (host as unknown as { HOST_KIND?: unknown }).HOST_KIND === "vercel" ? "staged" : "multipart";
}
