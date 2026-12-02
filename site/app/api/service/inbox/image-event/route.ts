/**
 * Inbox image event as one bounded multipart request, for hosts with a request body cap.
 *
 * `POST /api/service/inbox/events` carries a WhatsApp image as base64 inside JSON: up to 5.6 MB for one 4 MB
 * image, more than a Vercel Function accepts (4.5 MB). This route takes the same event with the image as raw
 * bytes (`event`: the JSON event without `image.data`; `image`: one file), which is at most 4 MiB plus 28 KB.
 * It then builds the original JSON event and runs the existing events handler, so the bridge generation check,
 * validation, deduplication, storage and scheduling stay one implementation. Caller authentication is the
 * host's: the Sites edge bearer plus `serviceOwner()` on Sites, the signed ingress on Vercel.
 * Nothing is stored here and the inline `events` form keeps working on every host.
 */
import { POST as apiRoute } from "@/app/api/[...path]/route";
import { HttpError } from "@/lib/oron/auth";
import { INBOX_IMAGE_LIMIT } from "@/lib/oron/inbox";
import { inboxIngressHost, signedInboxIngress } from "@/lib/host/vercel/inbox-ingress";
import { inboxServiceRequest } from "@/lib/oron/inbox-api";
import { serviceOwner } from "@/lib/oron/service";

export const dynamic = "force-dynamic";

/** The JSON event without its image is bounded like the inline form's allowance beyond the image. */
export const INBOX_IMAGE_EVENT_JSON_BYTES = 20_000;
export const INBOX_IMAGE_EVENT_REQUEST_BYTES = INBOX_IMAGE_LIMIT + INBOX_IMAGE_EVENT_JSON_BYTES + 8_192;

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const tooLarge = () => new HttpError(413, "The incoming message is too large.");

async function boundedForm(request: Request) {
  if (!/^multipart\/form-data\b/i.test(request.headers.get("content-type") ?? "")) throw new HttpError(415, "Send the event and its image as multipart form data.");
  const declared = Number(request.headers.get("content-length"));
  if ((Number.isFinite(declared) && declared > INBOX_IMAGE_EVENT_REQUEST_BYTES) || !request.body) throw tooLarge();
  const reader = request.body.getReader();
  let size = 0;
  const limited = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await reader.read();
      if (next.done) { controller.close(); return; }
      size += next.value.byteLength;
      if (size > INBOX_IMAGE_EVENT_REQUEST_BYTES) { await reader.cancel(); controller.error(new Error("Inbox image event too large.")); return; }
      controller.enqueue(next.value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  try { return await new Response(limited, { headers: { "content-type": request.headers.get("content-type")! } }).formData(); }
  catch { throw size > INBOX_IMAGE_EVENT_REQUEST_BYTES ? tooLarge() : new HttpError(400, "The incoming message could not be read."); }
}

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

/** Marks every answer of this route, so a client can tell it from an older server's catch-all answer. */
export const INBOX_IMAGE_EVENT_HEADER = "X-Oron-Inbox-Image-Event";
const marked = (response: Response) => { const headers = new Headers(response.headers); headers.set(INBOX_IMAGE_EVENT_HEADER, "1"); return new Response(response.body, { status: response.status, statusText: response.statusText, headers }); };

/** The original JSON event, rebuilt from the two parts. The events handler validates everything in it. */
async function eventJson(request: Request) {
  const form = await boundedForm(request);
  const fields = form.getAll("event"), files = form.getAll("image");
  if (fields.length !== 1 || typeof fields[0] !== "string" || files.length !== 1 || !(files[0] instanceof File) || [...form.keys()].some(name => name !== "event" && name !== "image")) throw new HttpError(400, "Send one event and one image.");
  if (new TextEncoder().encode(fields[0]).byteLength > INBOX_IMAGE_EVENT_JSON_BYTES) throw tooLarge();
  let event: unknown;
  try { event = JSON.parse(fields[0]); } catch { throw new HttpError(400, "The incoming message could not be read."); }
  if (!event || typeof event !== "object" || Array.isArray(event)) throw new HttpError(400, "Provide a valid inbox request.");
  const described = (event as { image?: unknown }).image;
  if (!described || typeof described !== "object" || Array.isArray(described) || "data" in described) throw new HttpError(400, "Describe the image in the event and send its bytes as the image part.");
  const file = files[0];
  if (file.size > INBOX_IMAGE_LIMIT) throw new HttpError(413, "Use an image under 4 MB.");
  if (!file.size) throw new HttpError(400, "Use a JPEG, PNG or WebP image under 4 MB.");
  // The event states the type; the part's own type and name are ignored. The events handler checks the bytes against it.
  return JSON.stringify({ ...event, image: { ...described, data: base64(new Uint8Array(await file.arrayBuffer())) } });
}
const eventsUrl = (request: Request) => new URL("/api/service/inbox/events", request.url);

export async function POST(request: Request) { return marked(inboxIngressHost() ? await signed(request) : await handle(request)); }

/** Vercel: the signed ingress verifies the multipart bytes, then the event runs for the configured owner. */
function signed(request: Request) {
  return signedInboxIngress(request, "image-event", async (owner, verified) => {
    const body = await eventJson(verified);
    return json(await inboxServiceRequest(owner, new Request(eventsUrl(request), { method: "POST", headers: { "content-type": "application/json" }, body }), "events"));
  }, { limit: INBOX_IMAGE_EVENT_REQUEST_BYTES });
}

/** Sites: the platform edge has checked the service bearer; the existing handler does the rest. */
async function handle(request: Request) {
  try {
    // Refused before any body is read, exactly as the events handler would refuse it.
    await serviceOwner();
    const body = await eventJson(request);
    const headers = new Headers(request.headers);
    headers.set("content-type", "application/json"); headers.delete("content-length");
    return await apiRoute(new Request(eventsUrl(request), { method: "POST", headers, body }));
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status >= 400 && error.status <= 599 ? error.status : 502);
    console.error("Oron inbox image event failed", error instanceof Error ? error.name : "unknown");
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}
