import {isNotionBlockId, notionBlockUrl} from './notion-action-link';
import {decodeMailHeader, gmailAuthenticatesFrom} from './mail-header';
import type { ActionPayload, ActionProviderReceipt, EmailAction, CalendarAction, CalendarUpdateAction, TaskAction, NotionAction } from "./action-types";
import {assertOperation, operationForAction} from './integration-operations';
import {deleteReviewedCalendarEvent,readCalendarCancellationSnapshot,verifyCalendarCancellation} from './calendar-cancellation-provider';

import {createReviewedContact,verifyContactCreation,inspectContactsAccount} from './contact-create';
const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1_048_576;
const NOTION_VERSION = "2026-03-11";

export class ActionProviderError extends Error {
  readonly status: number;
  readonly outcome: "failed" | "unknown";
  constructor(status: number, outcome: "failed" | "unknown", message: string) {
    super(message);
    this.name = "ActionProviderError";
    this.status = status;
    this.outcome = outcome;
  }
}

type Provider = "contacts" | "gmail" | "calendar" | "tasks" | "notion";
type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

function safeUrl(url: URL, provider: Provider): void {
  const hosts = provider === "contacts" ? ["people.googleapis.com"] : provider === "notion" ? ["api.notion.com"] : provider === "gmail" ? ["gmail.googleapis.com"] : provider === "tasks" ? ["tasks.googleapis.com"] : ["www.googleapis.com"];
  if (url.protocol !== "https:" || !hosts.includes(url.hostname) || url.port || url.username || url.password) throw new ActionProviderError(0, "failed", "Provider request target is invalid.");
}

async function request(provider: Provider, url: URL, token: string, init: RequestInit = {}, mutation = false): Promise<Json> {
  safeUrl(url, provider);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", "application/json");
  if (provider === "notion") headers.set("Notion-Version", NOTION_VERSION);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ActionProviderError(0, mutation ? "unknown" : "failed", mutation ? "The provider may have completed the action, but its response could not be confirmed." : "The provider could not be reached to verify the action.");
  }
  if (response.status >= 300 && response.status < 400) throw new ActionProviderError(response.status, mutation ? "unknown" : "failed", "The provider redirected the request; no redirected request was sent.");
  if (response.status === 204 && init.method === "DELETE") return {};
  if (!response.ok) {
    const outcome = mutation && response.status >= 500 ? "unknown" : "failed";
    const message = response.status === 401 ? "The provider token expired or was revoked. Reconnect the account."
      : response.status === 403 ? "The provider denied access. Check connection permissions and sharing settings."
        : response.status === 404 ? "The provider could not find this target or the connection cannot access it."
          : response.status === 429 ? "The provider rate limit was reached. Try again later."
            : outcome === "unknown" ? "The provider may have completed the action, but returned an uncertain response."
              : "The provider rejected the action or verification request.";
    throw new ActionProviderError(response.status, outcome, message);
  }
  let text: string;
  try {
    if (!response.body) text = "";
    else {
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      while (true) {
        const chunk = await reader.read(); if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new ActionProviderError(response.status, mutation ? "unknown" : "failed", "The provider response was too large to verify safely."); }
        chunks.push(chunk.value);
      }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      text = new TextDecoder().decode(bytes);
    }
  } catch (error) {
    if (error instanceof ActionProviderError) throw error;
    throw new ActionProviderError(response.status, mutation ? "unknown" : "failed", "The provider response could not be read safely.");
  }
  try { return object(JSON.parse(text)); } catch { throw new ActionProviderError(response.status, mutation ? "unknown" : "failed", "The provider returned a response that could not be verified."); }
}

function base64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decodeBase64url(value: unknown): string {
  if (typeof value !== "string") return "";
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  try { return new TextDecoder().decode(Uint8Array.from(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)), c => c.charCodeAt(0))); } catch { return ""; }
}
function gmailPlainText(partInput: unknown): string | undefined {
  const part = object(partInput);
  if (part.mimeType === "text/plain") return decodeBase64url(object(part.body).data);
  for (const child of Array.isArray(part.parts) ? part.parts : []) {
    const text = gmailPlainText(child);
    if (text !== undefined) return text;
  }
  return undefined;
}
function normalizeNewlines(value: string): string { return value.replace(/\r\n?/g, "\n"); }
function decodeHeaderSubject(value: unknown): string {
  if (typeof value !== "string") return "";
  return decodeMailHeader(value).replace(/\s+/g, " ").trim();
}
function normalizedAddress(value: unknown): string {
  if (typeof value !== "string") return "";
  const angle = value.match(/<([^<>]+)>/);
  return (angle?.[1] ?? value).trim().toLowerCase();
}
function encodeSubject(value: string): string {
  const clean = value.replace(/[\r\n]/g, " ");
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  const chars = Array.from(clean); const words: string[] = [];
  for (let i = 0; i < chars.length;) {
    let chunk = "";
    while (i < chars.length) {
      const next = chunk + chars[i];
      const encoded = btoa(Array.from(new TextEncoder().encode(next), byte => String.fromCharCode(byte)).join(""));
      if (chunk && encoded.length > 48) break;
      chunk = next; i++;
    }
    const binary = Array.from(new TextEncoder().encode(chunk), byte => String.fromCharCode(byte)).join("");
    words.push(`=?UTF-8?B?${btoa(binary)}?=`);
  }
  return words.join(" ");
}
function uncertainReadback<T>(promise: Promise<T>, message: string): Promise<T> {
  return promise.catch(error => {
    if (error instanceof ActionProviderError) throw new ActionProviderError(error.status, "unknown", message);
    throw new ActionProviderError(0, "unknown", message);
  });
}
function safeReceiptUrl(value: unknown, allowedHost: string, fallback: string): string {
  if (typeof value !== "string") return fallback;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === allowedHost || allowedHost === "calendar.google.com" && url.hostname === "www.google.com" && url.pathname === "/calendar/event") && !url.port && !url.username && !url.password ? url.href : fallback;
  } catch { return fallback; }
}
async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
function marker(executionId: string): string { return `oron-action-${executionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100)}`; }
function receipt(provider: Provider, externalId: string, url: string, detail: string, verified = true): ActionProviderReceipt {
  return { provider, externalId, url, verified, detail } as ActionProviderReceipt;
}

const NOTION_READ_PAGES = 10;
const NOTION_PAGE_SIZE = 100;
function notionPageUrl(pageId: string): string { return `https://www.notion.so/${pageId}`; }
function notionContent(block: Json): string {
  const rich = Array.isArray(object(block.paragraph).rich_text) ? object(block.paragraph).rich_text as Json[] : [];
  return rich.map(part => String(object(part.text).content ?? "")).join("");
}
function notionPageTitle(page: Json): string {
  const properties = object(page.properties);
  for (const [name, raw] of Object.entries(properties)) {
    const property = object(raw);
    if (property.type !== "title" && name.toLowerCase() !== "title") continue;
    const values = Array.isArray(property.title) ? property.title as Json[] : [];
    const title = values.map(value => {
      const part = object(value);
      return typeof part.plain_text === "string" ? part.plain_text : String(object(part.text).content ?? "");
    }).join("").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    if (title) return Array.from(title).slice(0, 160).join("");
  }
  return "Untitled Notion page";
}
async function notionPage(pageId: string, token: string): Promise<{id:string;title:string;url:string;type:"page"}> {
  const page = await request("notion", new URL(`https://api.notion.com/v1/pages/${pageId}`), token);
  if (page.object !== "page" || String(page.id).replace(/-/g, "").toLowerCase() !== pageId.toLowerCase() || page.in_trash !== false || page.archived === true) {
    throw new ActionProviderError(409, "failed", "The selected Notion page is unavailable, trashed, or could not be verified safely.");
  }
  const id = `${pageId.slice(0, 8)}-${pageId.slice(8, 12)}-${pageId.slice(12, 16)}-${pageId.slice(16, 20)}-${pageId.slice(20)}`.toLowerCase();
  return { id, title: notionPageTitle(page), url: `https://www.notion.so/${pageId}`, type: "page" };
}
function matchesNotionBlock(block: Json, pageId: string, expected: string): boolean {
  const parent = object(block.parent);
  return block.type === "paragraph" && block.in_trash === false && block.archived !== true
    && parent.type === "page_id" && String(parent.page_id ?? "").replace(/-/g, "").toLowerCase() === pageId.toLowerCase()
    && notionContent(block) === expected;
}

async function readNotionAppend(pageId: string, blockId: string, token: string, expected: string) {
  const url = new URL(`https://api.notion.com/v1/blocks/${blockId}`);
  const block = await uncertainReadback(request("notion", url, token), "Notion may have appended the note, but verification could not be completed.");
  if (block.id !== blockId || !matchesNotionBlock(block, pageId, expected)) return null;
  return receipt("notion", blockId, notionBlockUrl(pageId, blockId)!, "Note appended to the selected Notion page and verified.");
}

async function findNotionMarker(pageId: string, token: string, expected: string): Promise<{blockId?: string; complete: boolean}> {
  let cursor: string | undefined;
  let blockId: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < NOTION_READ_PAGES; page++) {
    const url = new URL(`https://api.notion.com/v1/blocks/${pageId}/children`);
    url.searchParams.set("page_size", String(NOTION_PAGE_SIZE));
    if (cursor) url.searchParams.set("start_cursor", cursor);
    const result = await request("notion", url, token);
    if (!Array.isArray(result.results) || typeof result.has_more !== "boolean") return { complete: false };
    for (const raw of result.results) {
      const row = object(raw);
      if (!matchesNotionBlock(row, pageId, expected) || !isNotionBlockId(row.id)) continue;
      if (blockId && blockId !== row.id) return { complete: true };
      blockId = row.id;
    }
    if (!result.has_more) return { blockId, complete: true };
    if (typeof result.next_cursor !== "string" || !result.next_cursor || seen.has(result.next_cursor)) return { complete: false };
    cursor = result.next_cursor;
    seen.add(cursor);
  }
  return { complete: false };
}
function notionRichText(content: string): Json[] {
  const chars = Array.from(content);
  const rich: Json[] = [];
  for (let i = 0; i < chars.length; i += 2000) {
    rich.push({ type: "text", text: { content: chars.slice(i, i + 2000).join("") } });
  }
  return rich;
}

const gmailExecutionMessageId = async (executionId: string) => `<oron.${await digest(executionId)}@oron.local>`;
const gmailId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);

function mailHeaders(payload: unknown) {
  const headers = object(payload).headers;
  const fields = new Map<string, string[]>();
  for (const item of Array.isArray(headers) ? headers : []) {
    const { name, value } = object(item);
    if (typeof name !== 'string' || typeof value !== 'string') continue;
    const key = name.toLowerCase();
    const values = fields.get(key) ?? [];
    values.push(value.trim());
    fields.set(key, values);
  }
  return fields;
}

function singleMailHeader(fields: Map<string, string[]>, name: string) {
  const values = fields.get(name);
  return values?.length === 1 ? values[0] : undefined;
}

function singleMailbox(fields: Map<string, string[]>, header: string) {
  const value = singleMailHeader(fields, header);
  const mailbox = value?.match(/^(?:[^<>]*<([^<>]+)>|([^<>,]+))$/);
  return (mailbox?.[1] ?? mailbox?.[2] ?? '').trim().toLowerCase();
}

function mailMetadata(url: URL, headers: string[], fields: string) {
  url.searchParams.set('format', 'metadata');
  url.searchParams.set('fields', fields);
  for (const header of headers) url.searchParams.append('metadataHeaders', header);
  return url;
}

const threadReplyFields = ['From', 'In-Reply-To', 'References', 'Auto-Submitted', 'Precedence', 'List-Id',
  'X-Autoreply', 'X-Autorespond', 'Return-Path', 'Authentication-Results'];
const mailFields = 'id,threadId,internalDate,labelIds,payload(headers)';

/** A read-only observation of a reply to this exact Oron send. No bodies or subject searches. */
export async function readReviewedGmailReply(input: {
  sentId: string; executionId: string; sender: string; recipient: string; token: string;
  stillApproved: () => Promise<boolean>;
}): Promise<string | null> {
  const { sentId, executionId, sender, recipient, token } = input;
  const toward = normalizedAddress(recipient);
  if (!gmailId(sentId) || !toward || toward === normalizedAddress(sender)) return null;
  const marker = await gmailExecutionMessageId(executionId);
  const base = 'https://gmail.googleapis.com/gmail/v1/users/me/';
  const sentUrl = mailMetadata(new URL('messages/' + encodeURIComponent(sentId), base), ['Message-ID', 'From', 'To'], mailFields);
  if (!await input.stillApproved()) return null;
  const sent = await request('gmail', sentUrl, token);
  const sentFields = mailHeaders(sent.payload);
  const sentAt = Number(sent.internalDate);
  if (sent.id !== sentId || !gmailId(sent.threadId) || !Number.isSafeInteger(sentAt) || sentAt <= 0
    || !Array.isArray(sent.labelIds) || !sent.labelIds.includes('SENT')
    || sent.labelIds.some(label => label === 'TRASH' || label === 'SPAM')
    || singleMailbox(sentFields, 'from') !== normalizedAddress(sender)
    || singleMailbox(sentFields, 'to') !== toward
    || singleMailHeader(sentFields, 'message-id') !== marker) return null;

  const threadUrl = mailMetadata(new URL('threads/' + encodeURIComponent(sent.threadId), base), threadReplyFields, 'id,messages(' + mailFields + ')');
  if (!await input.stillApproved()) return null;
  const thread = await request('gmail', threadUrl, token);
  if (thread.id !== sent.threadId || !Array.isArray(thread.messages)) return null;
  const messages = thread.messages.map(object);
  if (!messages.some(message => message.id === sentId && message.threadId === sent.threadId)) return null;
  let earliest: {id: string; receivedAt: number} | undefined;
  for (const message of messages) {
    const receivedAt = Number(message.internalDate);
    if (!gmailId(message.id) || message.id === sentId || message.threadId !== sent.threadId
      || !Number.isSafeInteger(receivedAt) || receivedAt <= sentAt
      || message.labelIds != null && !Array.isArray(message.labelIds)
      || (Array.isArray(message.labelIds) && message.labelIds.some(label => ['SENT', 'DRAFT', 'TRASH', 'SPAM'].includes(label)))) continue;
    const headers = mailHeaders(message.payload);
    const automated = headers.has('list-id') || headers.has('x-autoreply') || headers.has('x-autorespond')
      || headers.get('return-path')?.includes('<>')
      || headers.get('auto-submitted')?.some(value => !/^no(?:\s*;|$)/i.test(value))
      || headers.get('precedence')?.some(value => /^(?:bulk|list|junk|auto[_-]reply)\b/i.test(value));
    const references = [...(headers.get('in-reply-to') ?? []), ...(headers.get('references') ?? [])];
    if (automated || singleMailbox(headers, 'from') !== toward
      || !gmailAuthenticatesFrom(headers.get('authentication-results') ?? [], toward)
      || !references.some(value => value.match(/<[^<>\s]+>/g)?.includes(marker))) continue;
    if (!earliest || receivedAt < earliest.receivedAt || (receivedAt === earliest.receivedAt && message.id < earliest.id)) {
      earliest = { id: message.id, receivedAt };
    }
  }
  return earliest?.id ?? null;
}

async function gmail(action: EmailAction, token: string, executionId: string): Promise<ActionProviderReceipt> {
  const profile = await request("gmail", new URL("https://gmail.googleapis.com/gmail/v1/users/me/profile"), token);
  if (typeof profile.emailAddress !== "string" || !/^[^\s<>@]+@[^\s<>@]+$/.test(profile.emailAddress)) throw new ActionProviderError(502, "failed", "Gmail could not confirm the connected sender address.");
  const messageId = await gmailExecutionMessageId(executionId);
  const raw = [
    `To: ${action.to.replace(/[\r\n]/g, "")}`,
    `From: ${profile.emailAddress}`,
    `Subject: ${encodeSubject(action.subject)}`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 8bit",
    `Message-ID: ${messageId}`, "", normalizeNewlines(action.body).replace(/\n/g, "\r\n"),
  ].join("\r\n");
  const send = await request("gmail", new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages/send"), token, { method: "POST", body: JSON.stringify({ raw: base64url(raw) }) }, true);
  const id = typeof send.id === "string" ? send.id : "";
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new ActionProviderError(502, "unknown", "Gmail accepted the request without returning a verifiable message identifier.");
  const url = `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}`;
  const pending = "Gmail sent the message, but its contents could not be confirmed yet.";
  try {
    const verified = await request("gmail", new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`), token);
    const matches = gmailSentMatches(action, profile.emailAddress, verified, id);
    return receipt("gmail", id, url, matches ? "Email sent and verified in Gmail." : pending, matches);
  } catch {
    return receipt("gmail", id, url, pending, false);
  }
}

function gmailSentMatches(action: EmailAction, sender: string, message: Json, id: string, rfcId?: string): boolean {
  const headers = Array.isArray(object(message.payload).headers) ? object(message.payload).headers as Json[] : [];
  const header = (name: string) => headers.find(h => String(h.name).toLowerCase() === name.toLowerCase())?.value;
  return message.id === id && Array.isArray(message.labelIds) && message.labelIds.includes("SENT")
    && (!rfcId || String(header("Message-ID") ?? "").trim() === rfcId)
    && normalizedAddress(header("To")) === normalizedAddress(action.to)
    && normalizedAddress(header("From")) === normalizedAddress(sender)
    && decodeHeaderSubject(header("Subject")) === decodeHeaderSubject(action.subject)
    && gmailPlainText(message.payload) !== undefined
    && normalizeNewlines(gmailPlainText(message.payload) ?? "") === normalizeNewlines(action.body);
}

/** Explicit calendar options must match the provider readback. */
function calendarOptionsMatch(event: Json, action: CalendarAction): boolean {
  return (!action.colorId || event.colorId === action.colorId) && (!action.visibility || event.visibility === action.visibility);
}

const MEET_URL = /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
export const MEET_READBACK_ATTEMPTS = 4;
/** The Meet conference Google reports for an event: its create-request id, status and a genuine Meet URL when ready. */
export function meetConference(event: Json): { requestId: string; status: "success" | "pending" | "failure" | "none"; url: string | null } {
  const conference = object(event.conferenceData), create = object(conference.createRequest), status = String(object(create.status).statusCode ?? "");
  const entry = (Array.isArray(conference.entryPoints) ? conference.entryPoints as Json[] : []).find(point => point.entryPointType === "video" && typeof point.uri === "string" && MEET_URL.test(point.uri));
  const hangout = typeof event.hangoutLink === "string" && MEET_URL.test(event.hangoutLink) ? event.hangoutLink : null;
  const solution = String(object(object(conference.conferenceSolution).key).type ?? object(create.conferenceSolutionKey).type ?? "");
  const url = solution === "hangoutsMeet" ? (entry?.uri as string | undefined) ?? hangout : null;
  return { requestId: typeof create.requestId === "string" ? create.requestId : "", status: !Object.keys(conference).length ? "none" : status === "failure" ? "failure" : url && (status === "success" || status === "") ? "success" : "pending", url };
}
/** Stable per execution: a retried or reconciled insert can never ask Google for a second conference. */
export async function meetRequestId(executionId: string): Promise<string> { return `m${(await digest(`meet:${executionId}`)).slice(0, 40)}`; }
/**
 * Bounded read-back of a requested Meet link. It only reads: it never re-inserts and never patches a second
 * create request. A link that is still pending after the bound is reported as unknown, not as created.
 */
async function verifiedMeetUrl(first: Json, get: URL, token: string, requestId: string): Promise<string> {
  let event = first;
  for (let attempt = 1; ; attempt++) {
    const meet = meetConference(event);
    if (meet.status === "failure") throw new ActionProviderError(502, "unknown", "The event is in Calendar, but Google could not create its Meet link. Add one in Google Calendar, or ask me to check again.");
    if (meet.status === "none") throw new ActionProviderError(502, "unknown", "The event is in Calendar, but it has no Meet link. This calendar may not allow Google Meet.");
    if (meet.requestId && meet.requestId !== requestId) throw new ActionProviderError(502, "unknown", "The event is in Calendar, but its Meet link belongs to a different request and could not be verified.");
    if (meet.status === "success" && meet.url) return meet.url;
    if (attempt >= MEET_READBACK_ATTEMPTS) throw new ActionProviderError(502, "unknown", "The event is in Calendar, but its Meet link is still being created. I have not added anything twice; ask me to check again shortly.");
    await new Promise(resolve => setTimeout(resolve, meetReadbackDelayMs * attempt));
    event = await uncertainReadback(request("calendar", get, token), "The event is in Calendar, but its Meet link could not be confirmed.");
  }
}
let meetReadbackDelayMs = 700;
/** Test hook: shortens the bounded Meet read-back wait. */
export function setMeetReadbackDelayForTests(ms: number) { meetReadbackDelayMs = ms; }

async function calendar(action: CalendarAction, token: string, executionId: string): Promise<ActionProviderReceipt> {
  const id = `a${(await digest(executionId)).slice(0, 40)}`;
  const meetId = action.meet ? await meetRequestId(executionId) : null;
  const calendarId = encodeURIComponent(action.calendarId);
  const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`);
  if (meetId) url.searchParams.set("conferenceDataVersion", "1");
  const allDay=action.allDay===true;
  let inserted: Json, alreadyPresent = false;
  try {
    inserted = await request("calendar", url, token, { method: "POST", body: JSON.stringify({ id, reminders:{useDefault:false}, summary: action.title || undefined, ...(meetId ? { conferenceData: { createRequest: { requestId: meetId, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}), description: action.description || undefined, location: action.location || undefined, colorId: action.colorId || undefined, visibility: action.visibility, start: allDay?{date:action.start}:{ dateTime: action.start, timeZone: action.timeZone }, end: allDay?{date:action.end}:{ dateTime: action.end, timeZone: action.timeZone } }) }, true);
  } catch (error) {
    // Google does not guarantee duplicate-id detection at creation; when it does report one, verify the
    // existing event exactly instead of claiming a creation. The owner-scoped reservation remains the race guard.
    if (!(error instanceof ActionProviderError) || error.status !== 409) throw error;
    inserted = { id }; alreadyPresent = true;
  }
  const eventId = typeof inserted.id === "string" ? inserted.id : id;
  if (eventId !== id || !/^[a-v0-9]{5,1024}$/.test(eventId)) throw new ActionProviderError(502, "unknown", "Calendar returned an event identifier that could not be verified.");
  const get = new URL(`https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events/${encodeURIComponent(eventId)}`);
  const event = await uncertainReadback(request("calendar", get, token), "Calendar may have created the event, but its details could not be confirmed.");
  const eventStart=object(event.start),eventEnd=object(event.end);
  const timeMatches=allDay?eventStart.date===action.start&&eventEnd.date===action.end:Date.parse(String(eventStart.dateTime))===Date.parse(action.start)&&eventStart.timeZone===action.timeZone&&Date.parse(String(eventEnd.dateTime))===Date.parse(action.end)&&eventEnd.timeZone===action.timeZone;
  if (event.status === "cancelled" || event.id !== id || String(event.summary ?? "") !== action.title || !timeMatches || String(event.description ?? "") !== action.description || String(event.location ?? "") !== action.location || !calendarOptionsMatch(event, action)) throw new ActionProviderError(alreadyPresent ? 409 : 502, alreadyPresent ? "failed" : "unknown", alreadyPresent ? "An event with this identity already exists with different details. Nothing was added." : "Calendar created an event, but its details could not be verified.");
  const meetUrl = meetId ? await verifiedMeetUrl(event, get, token, meetId) : null;
  return receipt("calendar", id, safeReceiptUrl(event.htmlLink, "calendar.google.com", `https://calendar.google.com/calendar/u/0/r/eventedit/${encodeURIComponent(id)}`), (alreadyPresent ? "Calendar event already present and verified; nothing new was created." : "Calendar event created and verified.") + (meetUrl ? ` Google Meet link verified: ${meetUrl}` : ""));
}

function calendarEventSnapshot(event: Json): { start: string; end: string; location: string; etag: string; updated: string } | null {
  const start=object(event.start),end=object(event.end);
  const values=[start.dateTime,end.dateTime,event.etag,event.updated];
  if(values.some(value=>typeof value!=="string")||!Number.isFinite(Date.parse(String(start.dateTime)))||!Number.isFinite(Date.parse(String(end.dateTime))))return null;
  return {start:new Date(String(start.dateTime)).toISOString(),end:new Date(String(end.dateTime)).toISOString(),location:typeof event.location==="string"?event.location:"",etag:String(event.etag),updated:String(event.updated)};
}
function calendarUpdateMatches(event: Json, action: CalendarUpdateAction): boolean {
  const snapshot=calendarEventSnapshot(event);
  return event.id===action.eventId&&event.status!=="cancelled"&&event.summary===action.title&&snapshot!==null&&snapshot.start===action.start&&snapshot.end===action.end&&snapshot.location===action.location;
}
/** Performs one conditional, minimally scoped PATCH after exact event preflight. */
async function calendarUpdate(action: CalendarUpdateAction, token: string): Promise<ActionProviderReceipt> {
  const base=`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(action.calendarId)}/events/${encodeURIComponent(action.eventId)}`;
  const current=await request("calendar",new URL(base),token);
  const snapshot=calendarEventSnapshot(current);
  if(!snapshot||current.id!==action.eventId||current.status==="cancelled"||snapshot.etag!==action.previous.etag||snapshot.updated!==action.previous.updated||snapshot.start!==action.previous.start||snapshot.end!==action.previous.end||snapshot.location!==action.previous.location)throw new ActionProviderError(409,"failed","This calendar event changed after the draft was prepared. Review a fresh update before trying again.");
  const patch:Json={};
  if(action.start!==action.previous.start)patch.start={dateTime:action.start,timeZone:action.timeZone};
  if(action.end!==action.previous.end)patch.end={dateTime:action.end,timeZone:action.timeZone};
  if(action.location!==action.previous.location)patch.location=action.location;
  if(!Object.keys(patch).length)throw new ActionProviderError(409,"failed","This calendar update no longer has any changes to apply.");
  await request("calendar",new URL(base),token,{method:"PATCH",headers:{"If-Match":action.previous.etag},body:JSON.stringify(patch)},true);
  const verified=await uncertainReadback(request("calendar",new URL(base),token),"Calendar may have updated the event, but its details could not be confirmed.");
  if(!calendarUpdateMatches(verified,action))throw new ActionProviderError(502,"unknown","Calendar may have updated the event, but the requested fields could not be verified.");
  return receipt("calendar",action.eventId,safeReceiptUrl(verified.htmlLink,"calendar.google.com",`https://calendar.google.com/calendar/u/0/r/eventedit/${encodeURIComponent(action.eventId)}`),"Calendar event updated and verified.");
}

function taskDueMatches(value:unknown,due:string|null):boolean {
  if(due===null)return value===undefined||value===null||value==="";
  if(typeof value!=="string")return false;
  const timestamp=Date.parse(value);
  return Number.isFinite(timestamp)&&new Date(timestamp).toISOString().slice(0,10)===due;
}
function taskMatches(task:Json,action:TaskAction,notes:string):boolean {
  return task.deleted!==true&&task.title===action.title&&String(task.notes??"")===notes&&taskDueMatches(task.due,action.due);
}
const taskIdPattern = /^[A-Za-z0-9_-]{1,1024}$/;
const tasksUrl = (listId: string) => `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(listId)}/tasks`;
async function readTaskReceipt(action: TaskAction, token: string, id: string, notes: string, detail: string) {
  const current = await request("tasks", new URL(`${tasksUrl(action.taskListId)}/${encodeURIComponent(id)}`), token);
  if (current.id !== id || !taskMatches(current, action, notes)) return null;
  const link = safeReceiptUrl(current.webViewLink, "tasks.google.com", "https://tasks.google.com/");
  return receipt("tasks", id, link, detail);
}
export async function readReviewedTaskCompletion(input: {
  action: TaskAction; listId: string; id: string; executionId: string; since: number; token: string;
}): Promise<{ id: string; url?: string } | null> {
  if (!taskIdPattern.test(input.id) || !input.listId || input.listId === "@default") return null;
  const target = new URL(`${tasksUrl(input.listId)}/${encodeURIComponent(input.id)}`);
  target.searchParams.set("fields", "id,title,notes,due,status,completed,deleted,webViewLink");
  const task = await request("tasks", target, input.token);
  const markerText = marker(input.executionId);
  const notes = input.action.notes ? input.action.notes + "\n" + markerText : markerText;
  const completed = typeof task.completed === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(task.completed)
    ? Date.parse(task.completed) : NaN;
  if (task.id !== input.id || task.status !== "completed" || !taskMatches(task, input.action, notes)
    || !Number.isFinite(completed) || completed < Math.floor(input.since / 1000) * 1000 || completed > Date.now() + 60_000) return null;
  const link = safeReceiptUrl(task.webViewLink, "tasks.google.com", "");
  return { id: input.id, ...(link && link !== "https://tasks.google.com/" ? { url: link } : {}) };
}
async function tasks(action:TaskAction,token:string,executionId:string):Promise<ActionProviderReceipt>{
  const markerText=marker(executionId),notes=action.notes?`${action.notes}\n${markerText}`:markerText;
  const inserted=await request("tasks",new URL(tasksUrl(action.taskListId)),token,{method:"POST",body:JSON.stringify({title:action.title,notes,...(action.due?{due:`${action.due}T00:00:00.000Z`}:{})})},true);
  if(typeof inserted.id!=="string"||!taskIdPattern.test(inserted.id))throw new ActionProviderError(502,"unknown","Google Tasks may have created the task, but returned no verifiable task ID.");
  const verified=await uncertainReadback(readTaskReceipt(action,token,inserted.id,notes,"Task created and verified in Google Tasks."),"Google Tasks may have created the task, but read-back verification could not be completed.");
  if(!verified)throw new ActionProviderError(502,"unknown","Google Tasks created a task, but its exact details could not be verified.");
  return verified;
}

export async function inspectGoogleTaskListTarget(listId:string,token:string):Promise<{id:string;title:string;url:string;type:"account"}>{
  if(!listId||listId.length>1024||/[\r\n]/.test(listId))throw new ActionProviderError(400,"failed","The selected Google Tasks list ID is invalid.");
  const list=await request("tasks",new URL(`https://tasks.googleapis.com/tasks/v1/users/@me/lists/${encodeURIComponent(listId)}`),token);
  if(typeof list.id!=="string"||!list.id||list.id.length>1024||/[\r\n]/.test(list.id)||(list.id!==listId&&listId!=="@default")||typeof list.title!=="string"||!list.title.trim())throw new ActionProviderError(409,"failed","The selected Google Tasks list could not be verified.");
  return {id:list.id,title:list.title,url:"https://tasks.google.com/",type:"account"};
}

async function notion(action: NotionAction, token: string, executionId: string): Promise<ActionProviderReceipt> {
  const pageId = action.pageId.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(pageId)) throw new ActionProviderError(400, "failed", "The selected Notion page ID is invalid.");
  await notionPage(pageId, token);
  const id = marker(executionId);
  const content = `${id}\n${action.text}`;
  if (Array.from(content).length > 200_000) throw new ActionProviderError(400, "failed", "The Notion note is too long to append safely.");
  const appendUrl = new URL(`https://api.notion.com/v1/blocks/${pageId}/children`);
  const appended = await request("notion", appendUrl, token, { method: "PATCH", body: JSON.stringify({ children: [{ object: "block", type: "paragraph", paragraph: { rich_text: notionRichText(content) } }] }) }, true);
  const results = Array.isArray(appended.results) ? appended.results as Json[] : [];
  const blockId = object(results[0]).id;
  if (results.length !== 1 || !isNotionBlockId(blockId)) throw new ActionProviderError(502, "unknown", "Notion may have appended the note, but did not return a verifiable block identifier.");
  const proof = await readNotionAppend(pageId, blockId, token, content);
  if (!proof) throw new ActionProviderError(502, "unknown", "Notion appended the note, but its contents could not be verified.");
  return proof;
}

/** Reads the exact selected page for approval-time target identity and display. */
export async function inspectNotionActionTarget(pageIdInput: string, token: string): Promise<{id:string;title:string;url:string;type:"page"}> {
  const pageId = pageIdInput.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(pageId)) throw new ActionProviderError(400, "failed", "The selected Notion page ID is invalid.");
  if (!token) throw new ActionProviderError(401, "failed", "Connect Notion before reviewing this action target.");
  return notionPage(pageId, token);
}

const gmailLabelsUrl="https://gmail.googleapis.com/gmail/v1/users/me/labels";
async function verifyGmailLabel(id:string,name:string,token:string):Promise<ActionProviderReceipt|null>{
 if(!/^[A-Za-z0-9_-]{1,200}$/.test(id))return null;
 const label=await request("gmail",new URL(gmailLabelsUrl+"/"+encodeURIComponent(id)),token);
 if(label.id!==id||label.type!=="user"||label.name!==name)return null;
 return receipt("gmail",id,"https://mail.google.com/mail/u/0/#label/"+encodeURIComponent(name),"Label created and verified in Gmail.");
}

async function createGmailLabel(name:string,token:string):Promise<ActionProviderReceipt>{
 const created=await request("gmail",new URL(gmailLabelsUrl),token,{method:"POST",body:JSON.stringify({name})},true);
 if(typeof created.id!=="string"||!/^[A-Za-z0-9_-]{1,200}$/.test(created.id))throw new ActionProviderError(502,"unknown","Gmail returned no verifiable label ID. Check the mailbox before retrying.");
 const unverified=receipt("gmail",created.id,"https://mail.google.com/mail/u/0/#settings/labels","The new Gmail label could not be verified yet.",false);
 try{return await verifyGmailLabel(created.id,name,token)??unverified;}catch{return unverified;}
}

export const inspectContactTarget=(token:string)=>inspectContactsAccount(url=>request('contacts',url,token));
const calendarCancellationRequest=(token:string)=>(url:URL,init?:RequestInit,mutation?:boolean)=>request('calendar',url,token,init,mutation);
export const inspectCalendarCancellation=(eventId:string,token:string)=>readCalendarCancellationSnapshot(calendarCancellationRequest(token),eventId);

function tokenFor(action: ActionPayload, credentials: { googleAccessToken?: string; notionToken?: string }): { provider: Provider; token: string } {
  const provider: Provider = operationForAction(action.kind).provider as Provider;
  const token = provider === "notion" ? credentials.notionToken : credentials.googleAccessToken;
  if (!token) throw new ActionProviderError(401, "failed", `Connect ${provider === "notion" ? "Notion" : "Google"} before running this action.`);
  return { provider, token };
}

export async function executeProviderAction(action: ActionPayload, credentials: { googleAccessToken?: string; notionToken?: string; beforeContactCreate?:()=>Promise<void>; beforeCalendarCancellation?:()=>Promise<void> }, executionId: string): Promise<ActionProviderReceipt> {
  // Every provider write runs under its registered owner-review operation; an unregistered kind cannot execute.
  assertOperation(operationForAction(action.kind).id, { kind: 'write', approval: 'owner_review', executor: 'action.provider' });
  const { token } = tokenFor(action, credentials);
  if (!executionId || executionId.length > 200) throw new ActionProviderError(400, "failed", "The action execution ID is invalid.");
  if (action.kind === "contact") return createReviewedContact(action,executionId,async(url,init,mutation)=>{if(mutation)await credentials.beforeContactCreate?.();return request("contacts",url,token,init,mutation);});
  if (action.kind === "gmail-label") return createGmailLabel(action.name,token);
  if (action.kind === "email") return gmail(action, token, executionId);
  if (action.kind === "calendar") return calendar(action, token, executionId);
  if (action.kind === "calendar-update") return calendarUpdate(action, token);
  if (action.kind === "calendar-cancel") {
    const calendarRequest=calendarCancellationRequest(token);
    const cancelRequest:typeof calendarRequest=async(url,init,mutation)=>{
      if(mutation)await credentials.beforeCalendarCancellation?.();
      return calendarRequest(url,init,mutation);
    };
    if(!await deleteReviewedCalendarEvent(cancelRequest,action))throw new ActionProviderError(409,'failed','This event changed. Check the current event for a fresh cancellation review.');
    const verified=await uncertainReadback(verifyCalendarCancellation(calendarRequest,action),'Google Calendar has yet to confirm the cancellation.');
    if(!verified)throw new ActionProviderError(502,'unknown','Google Calendar has yet to confirm the cancellation.');
    return verified;
  }
  if (action.kind === "task") return tasks(action, token, executionId);
  return notion(action, token, executionId);
}

export type ReconcileProviderOptions = { receipt?: ActionProviderReceipt; notBefore?: number; manual?: boolean };
export async function reconcileProviderAction(action: ActionPayload, credentials: { googleAccessToken?: string; notionToken?: string }, executionId: string, options: ReconcileProviderOptions = {}): Promise<ActionProviderReceipt | null> {
  const { token } = tokenFor(action, credentials);
  if (!executionId || executionId.length > 200) throw new ActionProviderError(400, "failed", "The action execution ID is invalid.");
  if(action.kind==="contact"){
    if(options.manual || (options.receipt && options.receipt.provider!=="contacts"))return null;
    return verifyContactCreation(action,executionId,url=>request("contacts",url,token),options.receipt?.externalId);
  }
  if(action.kind==="gmail-label"){
    if(options.manual||options.receipt?.provider!=="gmail")return null;
    return verifyGmailLabel(options.receipt.externalId,action.name,token);
  }
  if (action.kind === "email") {
    const profile = await request("gmail", new URL("https://gmail.googleapis.com/gmail/v1/users/me/profile"), token);
    if (typeof profile.emailAddress !== "string") return null;
    const readById = async (id: string, manual = false, rfcId?: string): Promise<ActionProviderReceipt | null> => {
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) return null;
      let message: Json;
      try { message = await request("gmail", new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`), token); }
      catch (error) { if (error instanceof ActionProviderError && error.status === 404) return null; throw error; }
      if (!gmailSentMatches(action, profile.emailAddress as string, message, id, rfcId)) return null;
      if (manual) {
        const notBefore = options.notBefore;
        const timestamp = Number(message.internalDate);
        if (!Number.isFinite(notBefore) || !Number.isFinite(timestamp) || timestamp < notBefore! || timestamp > notBefore! + 5 * 60_000) return null;
      }
      return receipt("gmail", id, `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}`, "Email found and verified in Gmail.");
    };
    if (options.receipt) {
      if (options.receipt.provider !== "gmail") throw new ActionProviderError(400, "failed", "The stored receipt does not belong to Gmail.");
      if (options.manual && !Number.isFinite(options.notBefore)) throw new ActionProviderError(400, "failed", "Manual Gmail reconciliation requires an execution time window.");
      return readById(options.receipt.externalId, options.manual === true);
    }
    if (options.manual) throw new ActionProviderError(400, "failed", "Manual Gmail reconciliation requires a selected message ID.");
    const rfcId = await gmailExecutionMessageId(executionId);
    const list = await request("gmail", new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(`rfc822msgid:${rfcId}`)}&maxResults=2`), token);
    if (list.nextPageToken) return null;
    let verified: ActionProviderReceipt | null = null;
    for (const message of Array.isArray(list.messages) ? list.messages as Json[] : []) {
      if (typeof message.id !== "string") continue;
      const match = await readById(message.id, false, rfcId);
      if (!match) continue;
      if (verified) return null;
      verified = match;
    }
    return verified;
  }
  if (action.kind === "calendar") {
    const id = `a${(await digest(executionId)).slice(0, 40)}`;
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(action.calendarId)}/events/${encodeURIComponent(id)}`);
    try {
      const event = await request("calendar", url, token);
      const start=object(event.start),end=object(event.end),timeMatches=action.allDay===true?start.date===action.start&&end.date===action.end:Date.parse(String(start.dateTime))===Date.parse(action.start)&&start.timeZone===action.timeZone&&Date.parse(String(end.dateTime))===Date.parse(action.end)&&end.timeZone===action.timeZone;
      const meetId = action.meet ? await meetRequestId(executionId) : null;
      const matches = event.status !== "cancelled" && event.id === id && String(event.summary ?? "") === action.title && timeMatches && String(event.description ?? "") === action.description && String(event.location ?? "") === action.location && calendarOptionsMatch(event, action);
      // The event exists exactly once under its deterministic id; only the Meet link is read again, never re-requested.
      const meetUrl = matches && meetId ? await verifiedMeetUrl(event, url, token, meetId) : null;
      return matches ? receipt("calendar", id, safeReceiptUrl(event.htmlLink, "calendar.google.com", `https://calendar.google.com/calendar/u/0/r/eventedit/${encodeURIComponent(id)}`), "Calendar event found and verified." + (meetUrl ? ` Google Meet link verified: ${meetUrl}` : "")) : null;
    } catch (error) { if (error instanceof ActionProviderError && error.status === 404) return null; throw error; }
  }
  if (action.kind === "calendar-update") {
    if(options.manual)throw new ActionProviderError(400,"failed","Manual calendar reconciliation is not supported.");
    const url=new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(action.calendarId)}/events/${encodeURIComponent(action.eventId)}`);
    try {const event=await request("calendar",url,token);return calendarUpdateMatches(event,action)?receipt("calendar",action.eventId,safeReceiptUrl(event.htmlLink,"calendar.google.com",`https://calendar.google.com/calendar/u/0/r/eventedit/${encodeURIComponent(action.eventId)}`),"Calendar event update found and verified."):null;}catch(error){if(error instanceof ActionProviderError&&error.status===404)return null;throw error;}
  }
  if(action.kind==='calendar-cancel'){
    if(options.manual)return null;
    try{return await verifyCalendarCancellation(calendarCancellationRequest(token),action);}
    catch(error){if(error instanceof ActionProviderError&&[404,410].includes(error.status))return null;throw error;}
  }
  if(action.kind==="task"){
    if(options.manual)throw new ActionProviderError(400,"failed","Manual task reconciliation is not supported; use the stored task execution marker.");
    const base=tasksUrl(action.taskListId),markerText=marker(executionId),notes=action.notes?`${action.notes}\n${markerText}`:markerText,matches:Json[]=[];
    let pageToken:string|undefined;
    for(let page=0;page<5;page++){
      const url=new URL(base);url.searchParams.set("maxResults","100");url.searchParams.set("showCompleted","true");url.searchParams.set("showHidden","true");if(pageToken)url.searchParams.set("pageToken",pageToken);
      const result=await request("tasks",url,token);
      for(const task of Array.isArray(result.items)?result.items as Json[]:[])if(taskMatches(task,action,notes))matches.push(task);
      if(!result.nextPageToken){pageToken=undefined;break;}
      if(typeof result.nextPageToken!=="string"||!result.nextPageToken)throw new ActionProviderError(502,"unknown","Google Tasks returned an invalid continuation while checking the execution marker.");
      pageToken=result.nextPageToken;
    }
    if(pageToken)throw new ActionProviderError(502,"unknown","Google Tasks reconciliation exceeded its safe read limit; the action will not be resent.");
    const id=matches[0]?.id;
    if(matches.length!==1||typeof id!=="string"||!taskIdPattern.test(id))return null;
    try { return await readTaskReceipt(action,token,id,notes,"Task found by execution marker and verified in Google Tasks."); }
    catch(error) { if(error instanceof ActionProviderError&&[404,410].includes(error.status))return null;throw error; }
  }
  const pageId = action.pageId.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(pageId)) throw new ActionProviderError(400, "failed", "The selected Notion page ID is invalid.");
  const id = marker(executionId);
  const expected = `${id}\n${action.text}`;
  const found = await findNotionMarker(pageId, token, expected);
  if (found.blockId) return readNotionAppend(pageId, found.blockId, token, expected);
  if (!found.complete) return receipt("notion", id, notionPageUrl(pageId), "Verification is pending because the page exceeds the safe read limit.", false);
  return null;
}
