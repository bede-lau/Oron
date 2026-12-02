/**
 * Staged chat attachments for a host whose request body cap is below the combined attachment limit
 * (lib/host/request-limits.ts). Sites keeps the single multipart request to /api/chat; there these routes
 * only report `multipart` and refuse to stage.
 *
 *   GET    /api/chat-uploads                      transport for this host (no write)
 *   POST   /api/chat-uploads                      open or resume the session for one request ID (JSON)
 *   POST   /api/chat-uploads/{reference}/{index}  store one declared file (multipart, one `file` field)
 *   POST   /api/chat-uploads/{reference}/send     send the message with the staged files (JSON)
 *   DELETE /api/chat-uploads/{reference}          discard the session
 *   DELETE /api/chat-uploads/request/{requestId}  discard whatever is staged for a discarded message
 *
 * The send step rebuilds the multipart request the browser would have sent on Sites and passes it, in
 * process, to the existing chat handler, so turn admission, retries, selected sources, replies and
 * attachment storage are exactly the existing code path.
 */
import { POST as chatRoute } from "@/app/api/[...path]/route";
import { HttpError, jsonBody, ownerUser } from "@/lib/oron/auth";
import { chatUploadTransport } from "@/lib/host/request-limits";
import { isFreezeRefusal } from "@/lib/host/cutover/admission";
import { fencedApi } from "@/lib/host/cutover/runtime";
import { MAX_CHAT_ATTACHMENTS, MAX_CHAT_ATTACHMENT_BYTES, MAX_CHAT_ATTACHMENT_TOTAL_BYTES } from "@/lib/oron/attachment-types";
import { ChatUploadGoneError, MAX_CHAT_UPLOAD_PART_REQUEST_BYTES, closeChatUpload, closeChatUploadsFor, openChatUpload, readChatUpload, storeChatUploadPart, sweepChatUploads } from "@/lib/oron/chat-upload-staging";
import { TurnPrivacyChangedError } from "@/lib/oron/turns";

export const dynamic = "force-dynamic";

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

/** One multipart file, read through a byte bound so an oversized body is never buffered. */
async function partFile(request: Request) {
  const tooLarge = () => new HttpError(413, `Each file must be ${MAX_CHAT_ATTACHMENT_BYTES / 1024 / 1024} MB or smaller.`);
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_CHAT_UPLOAD_PART_REQUEST_BYTES) throw tooLarge();
  if (!request.body) throw new HttpError(400, "The attachment upload could not be read.");
  const reader = request.body.getReader();
  let size = 0;
  const limited = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await reader.read();
      if (next.done) { controller.close(); return; }
      size += next.value.byteLength;
      if (size > MAX_CHAT_UPLOAD_PART_REQUEST_BYTES) { await reader.cancel(); controller.error(new Error("Attachment payload too large.")); return; }
      controller.enqueue(next.value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  let form: FormData;
  try { form = await new Response(limited, { headers: request.headers }).formData(); }
  catch { throw size > MAX_CHAT_UPLOAD_PART_REQUEST_BYTES ? tooLarge() : new HttpError(400, "The attachment upload could not be read."); }
  const files = form.getAll("file");
  if (files.length !== 1 || !(files[0] instanceof File)) throw new HttpError(400, "Upload one file at a time.");
  return files[0];
}

async function send(request: Request, owner: string, reference: string) {
  const body = await jsonBody(request) as Record<string, unknown>;
  const { files, privacyRevision } = await readChatUpload(owner, reference, { requestId: body.requestId, conversationId: body.conversationId });
  // The files were staged under one privacy revision. A client that names another one is refused here, and
  // the turn is admitted under the generation's revision, never one the client substituted: if a forget
  // lands after the check above, the chat handler's own admission fence refuses the turn.
  const claimed = typeof body.privacyRevision === "string" && body.privacyRevision !== "" ? Number(body.privacyRevision) : body.privacyRevision;
  if (claimed !== undefined && claimed !== privacyRevision) return json({ error: new TurnPrivacyChangedError().message, status: "privacy_changed", requestId: body.requestId }, 409);
  const form = new FormData();
  form.set("message", typeof body.message === "string" ? body.message : "");
  form.set("conversationId", String(body.conversationId));
  form.set("web", String(body.web === true));
  form.set("requestId", String(body.requestId));
  form.set("privacyRevision", String(privacyRevision));
  if (body.retry === true) form.set("retry", "true");
  if (body.sourceIds !== undefined) form.set("sourceIds", JSON.stringify(body.sourceIds));
  for (const file of files) form.append("files", file, file.name);
  // Same caller, same origin checks, same session: only the body framing differs from the browser's request.
  const headers = new Headers(request.headers);
  for (const name of ["content-type", "content-length", "content-encoding", "transfer-encoding"]) headers.delete(name);
  const response = await chatRoute(new Request(new URL("/api/chat", request.url), { method: "POST", headers, body: form, signal: request.signal }));
  // Only a saved answer ends the session. Queued, running, failed and uncertain turns may be sent again
  // with the same request ID, so their files stay until the session expires.
  if (response.ok) {
    const saved = await response.clone().json().catch(() => null) as { status?: unknown } | null;
    if (saved?.status === "succeeded") await closeChatUpload(owner, reference).catch(error => { if (isFreezeRefusal(error)) throw error; console.error("Chat upload staging cleanup failed"); });
  }
  return response;
}

async function handle(request: Request) {
  try {
    const path = new URL(request.url).pathname.replace(/^\/api\/chat-uploads\/?/, "").split("/").filter(Boolean);
    const method = request.method;
    const part = method === "POST" && path.length === 2 && path[1] !== "send";
    const owner = (await ownerUser(request, part)).userId;
    const transport = chatUploadTransport();
    if (method === "GET" && !path.length) return json({ transport, maxFiles: MAX_CHAT_ATTACHMENTS, maxFileBytes: MAX_CHAT_ATTACHMENT_BYTES, maxTotalBytes: MAX_CHAT_ATTACHMENT_TOTAL_BYTES });
    if (transport !== "staged") throw new HttpError(404, "That page was not found.");
    // A part upload is the only multipart request here; everything else is JSON, checked by ownerUser above.
    if (part && !(request.headers.get("content-type") ?? "").includes("multipart/form-data")) throw new HttpError(415, "Upload the file as form data.");
    if (method === "POST" && !path.length) return json(await openChatUpload(owner, await jsonBody(request)), 201);
    if (part) return json(await storeChatUploadPart(owner, path[0], path[1], await partFile(request)));
    if (method === "POST" && path.length === 2) { await sweepChatUploads(owner); return await send(request, owner, path[0]); }
    if (method === "DELETE" && path.length === 1) return json({ ok: await closeChatUpload(owner, path[0]) });
    if (method === "DELETE" && path.length === 2 && path[0] === "request") { const closed = await closeChatUploadsFor(owner, { requestId: path[1] }); await sweepChatUploads(owner); return json({ ok: true, closed }); }
    throw new HttpError(404, "That page was not found.");
  } catch (error) {
    if (error instanceof ChatUploadGoneError) return json({ error: error.message, status: error.code }, 410);
    // A write refused by the cutover freeze: the fence wrapper below turns the request into its 503.
    if (isFreezeRefusal(error)) throw error;
    if (error instanceof HttpError) return json({ error: error.message }, error.status >= 400 && error.status <= 599 ? error.status : 502);
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: error.message }, 400);
    console.error("Oron chat upload request failed", error instanceof Error ? error.name : "unknown");
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}
// One durable admission per request, taken before its first write reaches a store and held until the response
// is complete (lib/host/cutover). With the cutover write fence off (the default) this is `handle` itself.
const fenced = fencedApi(handle);
export const GET = fenced; export const POST = fenced; export const DELETE = fenced;
