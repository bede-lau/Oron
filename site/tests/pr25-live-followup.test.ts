import assert from "node:assert/strict";
import { test } from "node:test";
import { executeProviderAction } from "../lib/oron/action-providers.ts";
import { normalizeAction } from "../lib/oron/actions-store.ts";
import { emptyEventState, eventFieldsFromArgs, eventFieldsFromText, eventStateDraft, mergeEventState, readPendingEvent } from "../lib/oron/calendar-event-state.ts";
import { isNoLocationWord, ownerLocation, providerLocation } from "../lib/oron/calendar-location.ts";
import { prepareCalendarUpdate } from "../lib/oron/calendar-update.ts";
import { availabilityFromEvidence, normalizeAvailabilityPage, readOnlyDiningBrowser, checkDining, diningReply, type AvailabilityEvidence } from "../lib/oron/dining.ts";
import { normalizeSnapshot, schemaHash } from "../browser-companion/protocol.mjs";
import { decideFormReview, planFormFields, type FormReview } from "../lib/oron/form-terra.ts";
import type { ActionPayload, CalendarAction } from "../lib/oron/action-types.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
type Call = { url: URL; method: string; body: Record<string, unknown> | null };
async function withFetch(handler: (call: Call) => Response, fn: (calls: Call[]) => Promise<void>) {
  const original = globalThis.fetch, calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => { const call = { url: new URL(String(input)), method: init.method || "GET", body: init.body ? JSON.parse(String(init.body)) : null }; calls.push(call); return handler(call); }) as typeof fetch;
  try { await fn(calls); } finally { globalThis.fetch = original; }
}
const base = () => mergeEventState(emptyEventState("Europe/London"), { title: "QA", date: "2026-12-01", startTime: "15:00", endTime: "15:30" });
const draftOf = (state: ReturnType<typeof base>) => eventStateDraft(state, "QA")!.payload;

/* ---------- Calendar: no location ---------- */

test("no-location words are not places; real venues are", () => {
  for (const word of ["none", "None", "blank", "Blank", "empty", "n/a", "N/A", "tbd", "remove", "no location", "nothing", "-", "", "  ", "“blank”"]) assert.equal(isNoLocationWord(word), true, word);
  for (const place of ["Blank Street Coffee", "The Empty Glass", "Dishoom King's Cross", "Room 4", "None Such Bar"]) assert.equal(isNoLocationWord(place), false, place);
  assert.deepEqual(ownerLocation("blank", "QA tomorrow 3pm, location blank"), { location: null, none: true, literal: false });
  assert.deepEqual(ownerLocation("Blank", "QA tomorrow 3pm at the bar called Blank"), { location: "Blank", none: false, literal: true });
  assert.deepEqual(ownerLocation("Blank", "location is “Blank”"), { location: "Blank", none: false, literal: true });
  assert.deepEqual(ownerLocation("Dishoom", "at Dishoom"), { location: "Dishoom", none: false, literal: false });
});

test("router arguments and owner text: none/blank/empty/remove give no location, a real venue is kept", () => {
  for (const [args, message] of [[{ location: "blank" }, "QA tomorrow, leave location blank"], [{ location: "None" }, "no location"], [{ location: "empty" }, "location empty"], [{ location: "N/A" }, "QA 3pm"], [{ location: "remove" }, "remove the location"]] as const) {
    const update = eventFieldsFromArgs(args, message);
    assert.equal(update.location, undefined, message); assert.equal(update.noLocation, true, message);
  }
  assert.deepEqual(eventFieldsFromArgs({ location: "Dishoom King's Cross" }, "at Dishoom King's Cross"), { location: "Dishoom King's Cross" });
  for (const text of ["QA tomorrow at 3pm, no location", "location blank", "leave the location blank", "location: none", "the location is empty", "remove the location", "without a location", "location n/a", "no location needed"]) {
    const update = eventFieldsFromText(text, emptyEventState("Europe/London"), NOW);
    assert.equal(update.location, undefined, text); assert.equal(update.noLocation, true, text);
  }
  assert.equal(eventFieldsFromText("location is Blank Street Coffee", emptyEventState("Europe/London"), NOW).location, "Blank Street Coffee");
  const literal = eventFieldsFromText("the venue is “Blank”", emptyEventState("Europe/London"), NOW);
  assert.deepEqual([literal.location, literal.literalLocation, literal.noLocation], ["Blank", true, undefined]);
});

test("busy first slot then a natural-language reschedule keeps no location, title, colour, description and Meet", () => {
  // Turn 1: the owner asked for an event with no location; the router put the word in the location argument.
  let state = mergeEventState(emptyEventState("Europe/London"), eventFieldsFromArgs({ title: "QA", date: "2026-12-01", startTime: "15:00", endTime: "15:30", location: "blank", description: "Regression notes", colour: "blue", meet: true }, "Add QA on 1 Dec 3pm to 3:30pm, blue, with a Meet link, description Regression notes, location blank, no guests"));
  state = mergeEventState(state, eventFieldsFromText("Add QA on 1 Dec 3pm to 3:30pm, blue, with a Meet link, location blank, no guests", state, NOW));
  assert.equal(state.location, null); assert.equal(state.noLocation, true);
  // The saved state survives a round trip (the slot was busy, the chain is resumed from storage).
  state = readPendingEvent(JSON.parse(JSON.stringify(state)))!;
  // Turn 2: "move it to 4pm instead"; the router repeats the placeholder.
  state = mergeEventState(mergeEventState(state, eventFieldsFromArgs({ startTime: "16:00", endTime: "16:30", location: "Blank" }, "move it to 4pm to 4:30pm instead")), eventFieldsFromText("move it to 4pm to 4:30pm instead", state, NOW));
  const payload = draftOf(state);
  assert.equal(payload.location, ""); assert.equal(payload.literalLocation, undefined);
  assert.deepEqual([payload.title, payload.description, payload.meet, typeof payload.colorId, payload.start.slice(11, 16)], ["QA", "Regression notes", true, "string", "16:00"]);
  assert.equal("attendees" in payload, false);
});

test("an older saved state holding a literal placeholder is read as no location", () => {
  const saved = readPendingEvent({ ...base(), location: "blank" })!;
  assert.equal(saved.location, null); assert.equal(saved.noLocation, true); assert.equal(draftOf(saved).location, "");
});

test("remove clears an earlier venue, a later venue replaces no location, and a venue called Blank is kept", () => {
  let state = mergeEventState(base(), { location: "Dishoom King's Cross" });
  state = mergeEventState(state, eventFieldsFromText("actually remove the location", state, NOW));
  assert.equal(draftOf(state).location, "");
  state = mergeEventState(state, eventFieldsFromArgs({ location: "Dishoom King's Cross" }, "put it at Dishoom King's Cross"));
  assert.equal(state.noLocation, undefined); assert.equal(draftOf(state).location, "Dishoom King's Cross");
  state = mergeEventState(base(), eventFieldsFromArgs({ location: "Blank" }, "it's at the bar called Blank"));
  const named = draftOf(state);
  assert.deepEqual([named.location, named.literalLocation], ["Blank", true]);
  assert.deepEqual([readPendingEvent(JSON.parse(JSON.stringify(state)))!.location, readPendingEvent(JSON.parse(JSON.stringify(state)))!.literalLocation], ["Blank", true]);
});

const event = (extra: Partial<CalendarAction> = {}): CalendarAction => ({ kind: "calendar", calendarId: "primary", title: "QA", start: "2026-12-01T16:00:00+00:00", end: "2026-12-01T16:30:00+00:00", timeZone: "Europe/London", description: "Regression notes", location: "", colorId: "9", ...extra });
test("the action validator stores no placeholder location unless it is marked as a venue name", () => {
  for (const word of ["blank", "None", "empty", "n/a", "remove"]) assert.equal((normalizeAction(event({ location: word })) as CalendarAction).location, "", word);
  const literal = normalizeAction(event({ location: "Blank", literalLocation: true })) as CalendarAction;
  assert.deepEqual([literal.location, literal.literalLocation], ["Blank", true]);
  const real = normalizeAction(event({ location: "Dishoom King's Cross", literalLocation: true })) as CalendarAction;
  assert.deepEqual([real.location, real.literalLocation], ["Dishoom King's Cross", undefined]);
  assert.equal(providerLocation({ location: "blank" }), ""); assert.equal(providerLocation({ location: "Blank", literalLocation: true }), "Blank");
});

test("Google create: exact body for no location, a placeholder that slipped through, a real venue and a venue called Blank", async () => {
  const cases: [Partial<CalendarAction>, string | undefined][] = [[{ location: "" }, undefined], [{ location: "blank" }, undefined], [{ location: "None" }, undefined], [{ location: "Dishoom King's Cross" }, "Dishoom King's Cross"], [{ location: "Blank", literalLocation: true }, "Blank"]];
  for (const [extra, expected] of cases) {
    let sent: Record<string, unknown> = {};
    await withFetch(call => {
      if (call.method === "POST") { sent = call.body!; return json({ id: sent.id }); }
      return json({ id: call.url.pathname.split("/").at(-1), summary: sent.summary, description: sent.description, ...(sent.location ? { location: sent.location } : {}), colorId: sent.colorId, start: sent.start, end: sent.end });
    }, async calls => {
      const receipt = await executeProviderAction(event({ ...extra, meet: undefined }) as ActionPayload, { googleAccessToken: "token" }, `exec-${JSON.stringify(extra)}`);
      assert.match(receipt.detail, /created and verified/);
      assert.equal(calls.filter(call => call.method === "POST").length, 1);
    });
    assert.equal(sent.location, expected, JSON.stringify(extra));
    assert.equal("location" in sent && sent.location !== undefined, expected !== undefined);
    assert.deepEqual([sent.summary, sent.description, sent.colorId, sent.attendees], ["QA", "Regression notes", "9", undefined]);
    assert.deepEqual(sent.start, { dateTime: "2026-12-01T16:00:00+00:00", timeZone: "Europe/London" });
  }
});

test("calendar update: 'location to none' prepares an empty location and a real venue is unchanged", async () => {
  const stored = { id: "evt1", status: "confirmed", summary: "Dinner with Maya", etag: "\"1\"", updated: "2026-11-20T10:00:00.000Z", location: "Dishoom", start: { dateTime: "2026-12-01T19:00:00Z", timeZone: "Europe/London" }, end: { dateTime: "2026-12-01T20:00:00Z", timeZone: "Europe/London" } };
  const fetcher = (async (input: RequestInfo | URL) => String(input).includes("/events/evt1") ? json(stored) : json({ items: [stored], timeZone: "Europe/London" })) as typeof fetch;
  const options = { fetcher, token: async () => "token", now: () => NOW, timeZone: "Europe/London" };
  const removed = await prepareCalendarUpdate("owner", "change the dinner with Maya location to none", options);
  assert.equal(removed.payload?.location, ""); assert.equal(removed.payload?.previous.location, "Dishoom");
  const moved = await prepareCalendarUpdate("owner", "change the dinner with Maya location to Hoppers Soho", options);
  assert.equal(moved.payload?.location, "Hoppers Soho");
});

/* ---------- Dining: SevenRooms provider page ---------- */

const page = (extra: Record<string, unknown> = {}) => ({ url: "https://www.sevenrooms.com/explore/dishoomkingscross/reservations/create/search/?date=2026-11-26", provider: "sevenrooms", venue: "Dishoom King's Cross", branch: "Dishoom King's Cross", date: "2026-11-26", partySize: "2", slots: ["16:45", "21:30", "21:30"], blocker: null, soldOut: false, ...extra });
const reading = (extra: Record<string, unknown> = {}): AvailabilityEvidence => ({ ...normalizeAvailabilityPage(page(extra))!, id: "r1", deviceId: "d1", readAt: NOW });
const want = { url: "https://www.dishoom.com/kings-cross/", date: "2026-11-26", time: "16:45", partySize: 2, area: "King's Cross", venue: "Dishoom" };

test("a SevenRooms venue page reading is normalized with provider, exact date, party and branch", () => {
  const read = reading();
  assert.deepEqual([read.provider, read.origin, read.url, read.date, read.partySize, read.branch, read.slots], ["sevenrooms", "https://www.sevenrooms.com", "https://www.sevenrooms.com/explore/dishoomkingscross/reservations/create/search/", "2026-11-26", 2, "Dishoom King's Cross", ["16:45", "21:30"]]);
  // The provider mark is only kept for SevenRooms' own venue reservation page.
  assert.equal(normalizeAvailabilityPage(page({ url: "https://example.com/explore/x/reservations/a" }))!.provider, undefined);
  assert.equal(normalizeAvailabilityPage(page({ url: "https://www.sevenrooms.com/landing/x" }))!.provider, undefined);
});

test("provider reading answers only the exact branch, day and party", () => {
  assert.equal(availabilityFromEvidence(reading(), want, NOW).state, "available");
  assert.deepEqual(availabilityFromEvidence(reading(), { ...want, time: "17:00" }, NOW), { state: "changed_slot", slots: ["16:45", "21:30"], terms: { deposit: "unknown", cancellation: "" } });
  assert.equal(availabilityFromEvidence(reading({ date: "2026-11-27" }), want, NOW).state, "needs_reading");
  assert.equal(availabilityFromEvidence(reading({ date: "2027-11-26" }), want, NOW).state, "needs_reading");
  assert.equal(availabilityFromEvidence(reading({ partySize: "4" }), want, NOW).state, "needs_reading");
  assert.equal(availabilityFromEvidence(reading({ date: "" }), want, NOW).state, "handoff");
  // Another branch or another venue on the same provider never counts, nor does an unmarked page on that origin.
  for (const other of [{ venue: "Dishoom Shoreditch", branch: "Dishoom Shoreditch" }, { venue: "Hoppers King's Cross", branch: "Hoppers King's Cross" }, { provider: undefined }]) assert.deepEqual(availabilityFromEvidence(reading(other), want, NOW), { state: "needs_reading" });
  assert.deepEqual(availabilityFromEvidence(reading(), { ...want, venue: undefined }, NOW), { state: "needs_reading" });
  assert.deepEqual(availabilityFromEvidence({ ...reading(), readAt: NOW - 11 * 60_000 }, want, NOW), { state: "needs_reading" });
  assert.deepEqual(availabilityFromEvidence(reading({ blocker: "captcha" }), want, NOW), { state: "handoff", reason: "captcha" });
});

test("the read-only browser falls back to the provider page and the result is never approvable", async () => {
  const origins: string[] = [];
  const browser = readOnlyDiningBrowser(async origin => { origins.push(origin); return origin === "https://www.sevenrooms.com" ? reading() : null; }, "King's Cross", () => NOW, "Dishoom");
  const request = { intent: "reservation" as const, venue: "Dishoom", area: "King's Cross", partySize: 2, date: "2026-11-26", time: "16:45", timeZone: "Europe/London", notes: "" };
  const booking = await checkDining({ id: "b1", conversationId: "tg:1", request, venueName: "Dishoom", route: { kind: "venue_browser", url: want.url }, guestName: "", browser, now: NOW });
  assert.deepEqual(origins, ["https://www.dishoom.com", "https://www.sevenrooms.com"]);
  assert.deepEqual([booking.status, booking.handoffReason, booking.proposal?.slot, booking.evidence?.branch, booking.evidence?.date], ["handoff", "read_only", "16:45", "Dishoom King's Cross", "2026-11-26"]);
  assert.match(diningReply(booking), /shows 16:45 for 2 people .* It isn’t booked/);
  assert.deepEqual(await browser.book({ url: want.url, date: want.date, slot: "16:45", partySize: 2, timeZone: "Europe/London", guestName: "", idempotencyKey: "k" }), { state: "handoff", reason: "unsupported" });
  // Without the venue name, or with another venue's provider page, the provider reading is not used.
  const other = readOnlyDiningBrowser(async origin => origin === "https://www.sevenrooms.com" ? reading({ venue: "Dishoom Shoreditch", branch: "Dishoom Shoreditch" }) : null, "King's Cross", () => NOW, "Dishoom");
  assert.equal((await other.availability({ ...want, timeZone: "Europe/London" })).state, "needs_reading");
});

/* ---------- Forms: owner-made menu choice ---------- */

test("a manual menu choice is hashed and reviewed but only valid as a select with options", async () => {
  const field = (extra: Record<string, unknown>) => ({ id: "f1", name: "", label: "Share a demo? *", type: "select", autocomplete: "", disabled: false, readOnly: false, visible: true, required: true, options: [{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }], ...extra });
  const raw = (fields: unknown[]) => ({ url: "https://luma.com/x", tabId: 1, navigationId: "n", form: { id: "form", action: "https://luma.com/x#", method: "get" }, fields });
  const manual = normalizeSnapshot(raw([field({ manual: true })])), plain = normalizeSnapshot(raw([field({})]));
  assert.equal(manual.fields[0].manual, true); assert.equal(plain.fields[0].manual, undefined);
  assert.notEqual(await schemaHash(manual), await schemaHash(plain));
  assert.throws(() => normalizeSnapshot(raw([field({ manual: true, type: "text", options: undefined })])), /Invalid form descriptor/);
  assert.throws(() => normalizeSnapshot(raw([field({ manual: true, options: [] })])), /Invalid form descriptor/);
  const plan = planFormFields(manual.fields);
  assert.deepEqual([plan[0].class, plan[0].manual, plan[0].required], ["choice", true, true]);
  // On approval a manual choice is never in the fill, with or without a drafted value, and an unknown one does not block the native fields.
  const drafted = (id: string, extra: Record<string, unknown>) => ({ id, label: id, required: true, class: "text", value: "", status: "unknown", provenance: "none", ...extra });
  const review = { id: "r", inspectionId: "i", schemaHash: "h", url: "https://luma.com/x", conversationId: "tg:1", revision: 1, status: "pending", submission: "manual_final_click", grantId: null, expiresAt: NOW + 60_000, blockers: [], fields: [drafted("name", { value: "Ada", status: "drafted", provenance: "owner" }), drafted("demo", { class: "choice", manual: true }), drafted("industry", { class: "choice", manual: true, value: "Yes", status: "drafted", provenance: "owner" })] } as unknown as FormReview;
  const decided = decideFormReview(review, { conversationId: "tg:1", revision: 1, answer: "yes", schemaHash: "h", exactView: true, now: NOW });
  assert.deepEqual(decided.fill, [{ id: "name", value: "Ada" }]);
});
