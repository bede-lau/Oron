/**
 * Browser side of Oron's durable turn contract (no React). A request key is kept
 * across every retry: only a structured server answer can say a turn is
 * definitely uncommitted, and even then an explicit Retry re-uses the same key
 * so the server replays a saved answer instead of generating a second one.
 */
import { OronRunError } from "@/components/oron/run-error";
import type { ChatResult } from "@/components/oron/agent-runtime";
import type { TurnStatusResponse } from "./oron-outbox";

export type NativeTurnRequest = {
  requestId: string; text: string; web: boolean; sourceIds?: string[];
  files: Array<{ file: File; name: string }>; privacyRevision: number; retry?: boolean;
};

/** Error codes whose same-key resend is safe and expected. */
export const POLL_TURN_CODES = new Set(["attempt_queued", "attempt_pending"]);

type UploadTransport = "multipart" | "staged";
let knownUploadTransport: UploadTransport | null = null;

/**
 * Sites takes the files in one multipart request. A host with a smaller request body cap answers `staged`.
 * Only a definite answer is remembered; an unreadable one falls back to the multipart request for this send.
 */
async function uploadTransport(fetchImpl: typeof fetch): Promise<UploadTransport> {
  if (knownUploadTransport) return knownUploadTransport;
  try {
    const response = await fetchImpl("/api/chat-uploads");
    const transport = response.ok ? (await response.json() as { transport?: unknown }).transport : response.status === 404 ? "multipart" : null;
    if (transport === "staged" || transport === "multipart") knownUploadTransport = transport;
    return transport === "staged" ? "staged" : "multipart";
  } catch { return "multipart"; }
}

const interrupted = () => new OronRunError("Connection interrupted; Retry checks the saved result for this same message.", "connection_interrupted");
async function stagingStep(fetchImpl: typeof fetch, url: string, init: RequestInit) {
  let response: Response;
  try { response = await fetchImpl(url, init); } catch { throw interrupted(); }
  const data = await response.json().catch(() => ({})) as { reference?: string; uploaded?: boolean[]; error?: string; status?: string };
  if (!response.ok) {
    if (data.status === "staging_expired") return null;
    throw new OronRunError(data.error || "The attachments could not be uploaded.", "attempt_unclassified");
  }
  return data;
}

/**
 * One file per request, then the message with the opaque staging reference. The same request ID resumes its
 * session, so a retry uploads only missing files; an expired session is staged again once.
 */
async function sendStaged(request: NativeTurnRequest, conversationId: string, payload: string, fetchImpl: typeof fetch): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const opened = await stagingStep(fetchImpl, "/api/chat-uploads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: request.requestId, conversationId, files: request.files.map(({ file, name }) => ({ name, type: file.type, size: file.size })) }) });
    const reference = opened?.reference;
    if (!reference || !Array.isArray(opened.uploaded)) throw new OronRunError("The attachments could not be uploaded.", "attempt_unclassified");
    let expired = false;
    for (const [index, { file, name }] of request.files.entries()) {
      if (opened.uploaded[index]) continue;
      const body = new FormData();
      body.set("file", file, name);
      if (!await stagingStep(fetchImpl, `/api/chat-uploads/${reference}/${index}`, { method: "POST", body })) { expired = true; break; }
    }
    if (!expired) {
      let response: Response;
      try { response = await fetchImpl(`/api/chat-uploads/${reference}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: payload }); } catch { throw interrupted(); }
      if (response.status !== 410) return response;
      const gone = await response.clone().json().catch(() => ({})) as { status?: string };
      if (gone.status !== "staging_expired") return response;
    }
    if (attempt) throw new OronRunError("The attachments could not be uploaded. Send the message again.", "attempt_unclassified");
  }
}

export async function submitNativeTurn(request: NativeTurnRequest, conversationId: string, fetchImpl: typeof fetch = fetch): Promise<ChatResult> {
  const payload = JSON.stringify({ message: request.text, web: request.web, ...(request.sourceIds ? { sourceIds: request.sourceIds } : {}), conversationId, requestId: request.requestId, privacyRevision: request.privacyRevision, ...(request.retry ? { retry: true } : {}) });
  let body: FormData | string = payload;
  const staged = request.files.length > 0 && await uploadTransport(fetchImpl) === "staged";
  if (request.files.length && !staged) {
    body = new FormData();
    body.set("message", request.text);
    body.set("conversationId", conversationId);
    body.set("web", String(request.web));
    body.set("requestId", request.requestId);
    body.set("privacyRevision", String(request.privacyRevision));
    if (request.retry) body.set("retry", "true");
    if (request.sourceIds) body.set("sourceIds", JSON.stringify(request.sourceIds));
    for (const file of request.files) body.append("files", file.file, file.name);
  }
  let response: Response;
  if (staged) response = await sendStaged(request, conversationId, payload, fetchImpl);
  else try {
    response = await fetchImpl("/api/chat", { method: "POST", body, ...(request.files.length ? {} : { headers: { "Content-Type": "application/json" } }) });
  } catch {
    throw interrupted();
  }
  const data = await response.json().catch(() => ({})) as ChatResult & { status?: string; error?: string };
  if (response.status === 202) throw new OronRunError(data.status === "running" ? "This message is still running." : "An earlier message in this conversation is still running. This message is queued.", data.status === "running" ? "attempt_pending" : "attempt_queued");
  if (response.ok) return data;
  const code = data.status === "unknown" ? "attempt_unknown"
    : data.status === "failed" ? "attempt_failed"
      : data.status === "privacy_changed" ? "privacy_changed"
        : data.status === "unavailable" ? "attempt_unavailable"
          // An unstructured 5xx/proxy error can follow a commit: never treat it as proof of no work.
          : "attempt_unclassified";
  throw new OronRunError(data.error || "That request could not be completed.", code);
}

export async function fetchTurnStatus(requestId: string, conversationId: string, fetchImpl: typeof fetch = fetch): Promise<TurnStatusResponse | null> {
  try {
    const response = await fetchImpl(`/api/turns/${encodeURIComponent(requestId)}?conversationId=${encodeURIComponent(conversationId)}`);
    return response.ok ? await response.json() as TurnStatusResponse : null;
  } catch { return null; }
}

/** Server-side cancellation (reserves the key even if the request was never admitted).
 * `ok` only for an authoritative 2xx answer; `status` is the turn's resulting state. */
export async function cancelRemoteTurn(requestId: string, conversationId: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; status?: string }> {
  try {
    const response = await fetchImpl(`/api/turns/${encodeURIComponent(requestId)}?conversationId=${encodeURIComponent(conversationId)}`, { method: "DELETE" });
    // The cancelled turn already makes anything staged for it unusable on the server; this only removes the
    // bytes sooner. Its outcome never changes the result of the discard.
    if (response.ok && knownUploadTransport === "staged") void fetchImpl(`/api/chat-uploads/request/${encodeURIComponent(requestId)}`, { method: "DELETE" }).catch(() => undefined);
    if (!response.ok) return { ok: false };
    const status = (await response.json().catch(() => ({})) as { status?: unknown }).status;
    return typeof status === "string" ? { ok: true, status } : { ok: false };
  } catch { return { ok: false }; }
}

export async function fetchPrivacyRevision(fetchImpl: typeof fetch = fetch): Promise<number | null> {
  try {
    const response = await fetchImpl("/api/privacy-revision");
    if (!response.ok) return null;
    const value = (await response.json() as { privacyRevision?: unknown }).privacyRevision;
    return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
  } catch { return null; }
}

/** The minimal message state that decides whether an owner action may still proceed. */
export type TurnActionState = { status: string; discarded?: boolean; retryToken?: string };

/**
 * A Retry may continue only while its exact attempt still owns the message: it is
 * still `failed`, nobody discarded it, and no later Retry replaced its token.
 * Discard sets `discarded` synchronously, so it always wins — even if its
 * cancellation is still uncertain — and the message never becomes sendable again.
 */
export function retryStillEligible(item: TurnActionState | undefined, token: string) {
  return !!item && item.status === "failed" && !item.discarded && item.retryToken === token;
}

/** Only an undiscarded message outside a pending discard may be transmitted or resumed. */
export function isSendable(item: TurnActionState | undefined) {
  return !!item && item.status !== "cancelling" && !item.discarded;
}

/**
 * The next message the drain may transmit, or null. Only a sendable `waiting`
 * message qualifies; a failed message blocks later ones (ordering), unless it was
 * discarded. A discarded message is never selected, so a pending discard can
 * never make the drain spin on an entry it would immediately skip.
 */
export function nextDispatchable<T extends TurnActionState>(items: readonly T[]): T | null {
  if (items.some(item => item.status === "failed" && !item.discarded)) return null;
  return items.find(item => item.status === "waiting" && isSendable(item)) ?? null;
}

/**
 * Post-arrival authority for an ordinary success (native or gateway). A response
 * held in transit may predate a forget completed in another session, so it is shown
 * only if the canonical receipt — re-read after arrival — still names the same saved
 * answer AND no privacy change happened after the server built that receipt
 * (`revisionAfter` is read after the status response). Otherwise the reply is dropped
 * (definitely gone) or kept hidden for a later check (unverifiable now).
 */
export function deliveredResultDecision(resultId: string, confirmed: TurnStatusResponse | null, revisionAfter: number | null): "apply" | "drop" | "unverified" {
  if (confirmed && ["unavailable", "cancelled", "conversation_missing"].includes(confirmed.status)) return "drop";
  if (!confirmed || revisionAfter === null || confirmed.status !== "succeeded") return "unverified";
  return confirmed.id === resultId && confirmed.privacyRevision === revisionAfter ? "apply" : "unverified";
}

/** First post-arrival step: a success whose bound receipt revision still equals the
 * durable revision read after arrival is applied as is; anything else (a forget since,
 * or no bound revision) must reconcile the exact canonical pair before it is shown. */
export function arrivalDecision(boundRevision: number | undefined, revisionAfterArrival: number | null): "apply" | "reconcile" {
  return typeof boundRevision === "number" && revisionAfterArrival === boundRevision ? "apply" : "reconcile";
}
