import assert from "node:assert/strict";
import { test } from "node:test";
import { executeProviderAction, reconcileProviderAction } from "../lib/oron/action-providers.ts";
import { actionHash, normalizeAction } from "../lib/oron/actions-store.ts";
import { parseBookingRequest } from "../lib/oron/calendar-booking.ts";
import { emptyEventState, eventFieldsFromArgs, eventFieldsFromText, eventStateDraft, mergeEventState, readPendingEvent } from "../lib/oron/calendar-event-state.ts";
import { draftLocation, isNoLocationWord, NO_LOCATION_PHRASE, ownerLocation } from "../lib/oron/calendar-location.ts";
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
  for (const place of ["Blank Street Coffee", "The Empty Glass", "Blue Heron Harbour Row", "Room 4", "None Such Bar"]) assert.equal(isNoLocationWord(place), false, place);
  assert.deepEqual(ownerLocation("blank", "QA tomorrow 3pm, location blank"), { location: null, none: true, literal: false });
  assert.deepEqual(ownerLocation("Blank", "QA tomorrow 3pm at the bar called Blank"), { location: "Blank", none: false, literal: true });
  assert.deepEqual(ownerLocation("Blank", "location is “Blank”"), { location: "Blank", none: false, literal: true });
  assert.deepEqual(ownerLocation("Blue Heron", "at Blue Heron"), { location: "Blue Heron", none: false, literal: false });
});

test("router arguments and owner text: none/blank/empty/remove give no location, a real venue is kept", () => {
  for (const [args, message] of [[{ location: "blank" }, "QA tomorrow, leave location blank"], [{ location: "None" }, "no location"], [{ location: "empty" }, "location empty"], [{ location: "N/A" }, "QA 3pm"], [{ location: "remove" }, "remove the location"]] as const) {
    const update = eventFieldsFromArgs(args, message);
    assert.equal(update.location, undefined, message); assert.equal(update.noLocation, true, message);
  }
  assert.deepEqual(eventFieldsFromArgs({ location: "Blue Heron Harbour Row" }, "at Blue Heron Harbour Row"), { location: "Blue Heron Harbour Row" });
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
  let state = mergeEventState(base(), { location: "Blue Heron Harbour Row" });
  state = mergeEventState(state, eventFieldsFromText("actually remove the location", state, NOW));
  assert.equal(draftOf(state).location, "");
  state = mergeEventState(state, eventFieldsFromArgs({ location: "Blue Heron Harbour Row" }, "put it at Blue Heron Harbour Row"));
  assert.equal(state.noLocation, undefined); assert.equal(draftOf(state).location, "Blue Heron Harbour Row");
  state = mergeEventState(base(), eventFieldsFromArgs({ location: "Blank" }, "it's at the bar called Blank"));
  const named = draftOf(state);
  assert.deepEqual([named.location, named.literalLocation], ["Blank", true]);
  assert.deepEqual([readPendingEvent(JSON.parse(JSON.stringify(state)))!.location, readPendingEvent(JSON.parse(JSON.stringify(state)))!.literalLocation], ["Blank", true]);
});

const event = (extra: Partial<CalendarAction> = {}): CalendarAction => ({ kind: "calendar", calendarId: "primary", title: "QA", start: "2026-12-01T16:00:00+00:00", end: "2026-12-01T16:30:00+00:00", timeZone: "Europe/London", description: "Regression notes", location: "", colorId: "9", ...extra });
test("stored payloads stay exact; placeholders are dropped only where a draft is built", async () => {
  // An older saved draft or applied action with a literal placeholder keeps its exact payload and hash.
  for (const word of ["blank", "None", "empty"]) {
    const old = event({ location: word });
    const stored = normalizeAction(old) as CalendarAction;
    assert.equal(stored.location, word); assert.equal("literalLocation" in stored, false);
    assert.equal(await actionHash(normalizeAction(stored)), await actionHash(stored), word);
  }
  // New drafts from model input never carry the placeholder.
  for (const word of ["blank", "None", "empty", "n/a", "remove"]) assert.equal((normalizeAction(draftLocation(event({ location: word }))) as CalendarAction).location, "", word);
  const literal = normalizeAction(draftLocation(event({ location: "Blank", literalLocation: true }))) as CalendarAction;
  assert.deepEqual([literal.location, literal.literalLocation], ["Blank", true]);
  const real = normalizeAction(draftLocation(event({ location: "Blue Heron Harbour Row", literalLocation: true }))) as CalendarAction;
  assert.deepEqual([real.location, real.literalLocation], ["Blue Heron Harbour Row", undefined]);
});

test("an event written earlier with a literal placeholder still reconciles to a verified receipt", async () => {
  const old = event({ location: "blank", meet: undefined });
  await withFetch(call => json({ id: call.url.pathname.split("/").at(-1), summary: old.title, description: old.description, location: "blank", colorId: old.colorId, start: { dateTime: old.start, timeZone: old.timeZone }, end: { dateTime: old.end, timeZone: old.timeZone } }), async calls => {
    const receipt = await reconcileProviderAction(old as ActionPayload, { googleAccessToken: "token" }, "exec-old");
    assert.match(receipt!.detail, /verified/i);
    assert.equal(calls.every(call => call.method === "GET"), true);
  });
});

const update = (location: string, previousLocation: string, extra: Record<string, unknown> = {}) => ({ kind: "calendar-update", calendarId: "primary", eventId: "evt1", title: "Dinner", timeZone: "Europe/London", start: "2026-12-01T20:00:00.000Z", end: "2026-12-01T21:00:00.000Z", location, ...extra, previous: { start: "2026-12-01T19:00:00.000Z", end: "2026-12-01T20:00:00.000Z", location: previousLocation, etag: "\"1\"", updated: "2026-11-20T10:00:00.000Z" } });
test("a time-only edit keeps an existing location exactly, even one that reads like a placeholder", async () => {
  for (const venue of ["Blank", "TBD", "None", "Blue Heron Harbour Row"]) {
    const action = normalizeAction(draftLocation(update(venue, venue)));
    assert.equal((action as { location: string }).location, venue);
    let patched: Record<string, unknown> | null = null;
    const stored = (start: string, end: string) => ({ id: "evt1", status: "confirmed", summary: "Dinner", etag: "\"1\"", updated: "2026-11-20T10:00:00.000Z", location: venue, htmlLink: "https://calendar.google.com/calendar/event?eid=x", start: { dateTime: start, timeZone: "Europe/London" }, end: { dateTime: end, timeZone: "Europe/London" } });
    await withFetch(call => { if (call.method === "PATCH") { patched = call.body; return json(stored("2026-12-01T20:00:00Z", "2026-12-01T21:00:00Z")); } return json(patched ? stored("2026-12-01T20:00:00Z", "2026-12-01T21:00:00Z") : stored("2026-12-01T19:00:00Z", "2026-12-01T20:00:00Z")); }, async () => {
      await executeProviderAction(action, { googleAccessToken: "token" }, `exec-update-${venue}`);
    });
    assert.deepEqual(Object.keys(patched!).sort(), ["end", "start"], venue);
  }
  // A legacy reviewed update that sets the venue to "Blank" (no flag) patches exactly that; a new draft's removal patches "".
  for (const [action, sentLocation] of [[normalizeAction(update("Blank", "Room 4")), "Blank"], [normalizeAction(draftLocation(update("none", "Room 4"))), ""]] as const) {
    const approved = await actionHash(action);
    let patched: Record<string, unknown> | null = null;
    const stored = (moved: boolean) => ({ id: "evt1", status: "confirmed", summary: "Dinner", etag: "\"1\"", updated: "2026-11-20T10:00:00.000Z", ...((moved ? sentLocation : "Room 4") ? { location: moved ? sentLocation : "Room 4" } : {}), htmlLink: "https://calendar.google.com/calendar/event?eid=x", start: { dateTime: moved ? "2026-12-01T20:00:00Z" : "2026-12-01T19:00:00Z", timeZone: "Europe/London" }, end: { dateTime: moved ? "2026-12-01T21:00:00Z" : "2026-12-01T20:00:00Z", timeZone: "Europe/London" } });
    await withFetch(call => { if (call.method === "PATCH") { patched = call.body; return json(stored(true)); } return json(stored(!!patched)); }, async () => {
      await executeProviderAction(action, { googleAccessToken: "token" }, `exec-update-legacy-${sentLocation}`);
    });
    assert.equal(patched!.location, sentLocation);
    assert.equal(await actionHash(normalizeAction(action)), approved);
  }
  // A requested removal still writes an empty location; a placeholder the model supplied as the new value is dropped.
  assert.equal((normalizeAction(draftLocation(update("none", "Blue Heron Harbour Row"))) as { location: string }).location, "");
});

test("leaving or keeping the location is not a removal; quoted titles are not venues", async () => {
  for (const text of ["move it to 4pm and leave the location unchanged", "leave the location as it is", "keep the location", "don't remove the location", "do not clear the venue"]) assert.equal(eventFieldsFromText(text, emptyEventState("Europe/London"), NOW).noLocation, undefined, text);
  // The reschedule rule reads the same phrase: a negated or contrasted "leave ... unset" keeps the venue.
  for (const text of ["move it to 4pm and keep the venue rather than leave the venue unset", "don't leave the location blank", "move it to 4pm, do not leave the venue empty"]) assert.equal(NO_LOCATION_PHRASE.test(text), false, text);
  assert.equal(NO_LOCATION_PHRASE.test("move it to 4pm and leave the venue unset"), true);
  for (const text of ["leave the location blank", "leave location empty", "leave the venue out", "move it to 4pm and leave the location unset"]) assert.equal(eventFieldsFromText(text, emptyEventState("Europe/London"), NOW).noLocation, true, text);
  // An event titled "Blank" with location blank has no location.
  assert.deepEqual(ownerLocation("blank", "add an event called “Blank” tomorrow 3pm, location: blank"), { location: null, none: true, literal: false });
  assert.deepEqual(ownerLocation("blank", "add “Blank” tomorrow 3pm, location blank"), { location: null, none: true, literal: false });
  assert.deepEqual(ownerLocation("Blank", "QA tomorrow 3pm at “Blank”"), { location: "Blank", none: false, literal: true });
  // A title that contains "location: ..." does not supply the venue; the clause outside the quotes does.
  const options = { now: NOW, timeZone: "Europe/London", calendarId: "primary" };
  const plan = parseBookingRequest("book “Review location: London plan” on 1 Dec 2026 3pm to 4pm, location: Room 4", options as never);
  const none = parseBookingRequest("book “Review location: London plan” on 1 Dec 2026 3pm to 4pm", options as never);
  assert.equal(JSON.stringify(plan).includes("London plan\",\"location"), false);
  if (plan) assert.match(JSON.stringify(plan), /Room 4/);
  // A quoted venue keeps its apostrophe.
  for (const quoted of ['"Jamie\'s office"', "“Jamie’s office”", "'Jamie's office'"]) assert.match(JSON.stringify(parseBookingRequest(`book “QA” on 1 Dec 2026 3pm to 4pm, location: ${quoted}`, options as never)), /"location":"Jamie['’]s office"/, quoted);
  if (none) assert.doesNotMatch(JSON.stringify(none), /"location":"London/);
});

test("Google create: the stored, approved location is written exactly; a new draft with no location omits it", async () => {
  // Stored as reviewed (legacy, no flag): written exactly. New drafts: a placeholder is dropped before storage, so nothing is sent.
  const draft = (extra: Partial<CalendarAction>) => normalizeAction(draftLocation(event(extra))) as CalendarAction;
  const cases: [CalendarAction, string | undefined][] = [[normalizeAction(event({ location: "" })) as CalendarAction, undefined], [normalizeAction(event({ location: "Blank" })) as CalendarAction, "Blank"], [normalizeAction(event({ location: "TBD" })) as CalendarAction, "TBD"], [draft({ location: "" }), undefined], [draft({ location: "blank" }), undefined], [draft({ location: "None" }), undefined], [draft({ location: "Blue Heron Harbour Row" }), "Blue Heron Harbour Row"], [draft({ location: "Blank", literalLocation: true }), "Blank"]];
  for (const [extra, expected] of cases) {
    const approved = await actionHash(extra);
    let sent: Record<string, unknown> = {};
    await withFetch(call => {
      if (call.method === "POST") { sent = call.body!; return json({ id: sent.id }); }
      return json({ id: call.url.pathname.split("/").at(-1), summary: sent.summary, description: sent.description, ...(sent.location ? { location: sent.location } : {}), colorId: sent.colorId, start: sent.start, end: sent.end });
    }, async calls => {
      const receipt = await executeProviderAction(extra as ActionPayload, { googleAccessToken: "token" }, `exec-create-${cases.findIndex(item => item[0] === extra)}`);
      assert.match(receipt.detail, /created and verified/);
      assert.equal(calls.filter(call => call.method === "POST").length, 1);
    });
    assert.equal(await actionHash(normalizeAction(extra)), approved);
    assert.equal(sent.location, expected, JSON.stringify(extra));
    assert.equal("location" in sent && sent.location !== undefined, expected !== undefined);
    assert.deepEqual([sent.summary, sent.description, sent.colorId, sent.attendees], ["QA", "Regression notes", "9", undefined]);
    assert.deepEqual(sent.start, { dateTime: extra.start, timeZone: "Europe/London" });
    assert.equal(Date.parse(extra.start), Date.parse("2026-12-01T16:00:00Z"));
  }
});

test("calendar update: 'location to none' prepares an empty location and a real venue is unchanged", async () => {
  const stored = { id: "evt1", status: "confirmed", summary: "Dinner with Maya", etag: "\"1\"", updated: "2026-11-20T10:00:00.000Z", location: "Blue Heron", start: { dateTime: "2026-12-01T19:00:00Z", timeZone: "Europe/London" }, end: { dateTime: "2026-12-01T20:00:00Z", timeZone: "Europe/London" } };
  const fetcher = (async (input: RequestInfo | URL) => String(input).includes("/events/evt1") ? json(stored) : json({ items: [stored], timeZone: "Europe/London" })) as typeof fetch;
  const options = { fetcher, token: async () => "token", now: () => NOW, timeZone: "Europe/London" };
  const removed = await prepareCalendarUpdate("owner", "change the dinner with Maya location to none", options);
  assert.equal(removed.payload?.location, ""); assert.equal(removed.payload?.previous.location, "Blue Heron");
  const moved = await prepareCalendarUpdate("owner", "change the dinner with Maya location to Grey Wren Mill Lane", options);
  assert.equal(moved.payload?.location, "Grey Wren Mill Lane");
});

/* ---------- Dining: SevenRooms provider page ---------- */

const page = (extra: Record<string, unknown> = {}) => ({ url: "https://www.sevenrooms.com/explore/blueheronharbourrow/reservations/create/search/?date=2026-11-26", provider: "sevenrooms", venue: "Blue Heron Harbour Row", branch: "Blue Heron Harbour Row", date: "2026-11-26", partySize: "2", slots: ["16:45", "21:30", "21:30"], blocker: null, soldOut: false, ...extra });
const reading = (extra: Record<string, unknown> = {}): AvailabilityEvidence => ({ ...normalizeAvailabilityPage(page(extra))!, id: "r1", deviceId: "d1", readAt: NOW });
const want = { url: "https://www.blueheron.example/harbour-row/", date: "2026-11-26", time: "16:45", partySize: 2, area: "Harbour Row", venue: "Blue Heron" };

test("a SevenRooms venue page reading is normalized with provider, exact date, party and branch", () => {
  const read = reading();
  assert.deepEqual([read.provider, read.origin, read.url, read.date, read.partySize, read.branch, read.slots], ["sevenrooms", "https://www.sevenrooms.com", "https://www.sevenrooms.com/explore/blueheronharbourrow/reservations/create/search/", "2026-11-26", 2, "Blue Heron Harbour Row", ["16:45", "21:30"]]);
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
  for (const other of [{ venue: "Blue Heron Mill Lane", branch: "Blue Heron Mill Lane" }, { venue: "Grey Wren Harbour Row", branch: "Grey Wren Harbour Row" }, { provider: undefined }]) assert.deepEqual(availabilityFromEvidence(reading(other), want, NOW), { state: "needs_reading" });
  assert.deepEqual(availabilityFromEvidence(reading(), { ...want, venue: undefined }, NOW), { state: "needs_reading" });
  // The venue may already be given with its branch.
  assert.equal(availabilityFromEvidence(reading(), { ...want, venue: "Blue Heron Harbour Row" }, NOW).state, "available");
  assert.deepEqual(availabilityFromEvidence(reading({ venue: "Blue Blue Heron Harbour Row", branch: "Blue Blue Heron Harbour Row" }), want, NOW), { state: "needs_reading" });
  // A venue whose own name contains the area still matches a heading that appends the branch.
  assert.equal(availabilityFromEvidence(reading({ venue: "Harbour Row Kitchen Harbour Row", branch: "Harbour Row Kitchen Harbour Row" }), { ...want, venue: "Harbour Row Kitchen" }, NOW).state, "available");
  assert.equal(availabilityFromEvidence(reading({ venue: "Harbour Row Kitchen", branch: "Harbour Row Kitchen" }), { ...want, venue: "Harbour Row Kitchen" }, NOW).state, "available");
  // A similarly named restaurant in the same area is another venue.
  for (const name of ["Blue Heron Café Harbour Row", "Little Blue Heron Harbour Row", "Blue Heron"]) assert.deepEqual(availabilityFromEvidence(reading({ venue: name, branch: name }), want, NOW), { state: "needs_reading" }, name);
  assert.deepEqual(availabilityFromEvidence({ ...reading(), readAt: NOW - 11 * 60_000 }, want, NOW), { state: "needs_reading" });
  assert.deepEqual(availabilityFromEvidence(reading({ blocker: "captcha" }), want, NOW), { state: "handoff", reason: "captcha" });
});

test("the read-only browser falls back to the provider page and the result is never approvable", async () => {
  const origins: string[] = [];
  const browser = readOnlyDiningBrowser(async origin => { origins.push(origin); return origin === "https://www.sevenrooms.com" ? reading() : null; }, "Harbour Row", () => NOW, "Blue Heron");
  const request = { intent: "reservation" as const, venue: "Blue Heron", area: "Harbour Row", partySize: 2, date: "2026-11-26", time: "16:45", timeZone: "Europe/London", notes: "" };
  const booking = await checkDining({ id: "b1", conversationId: "tg:1", request, venueName: "Blue Heron", route: { kind: "venue_browser", url: want.url }, guestName: "", browser, now: NOW });
  assert.deepEqual(origins, ["https://www.blueheron.example", "https://www.sevenrooms.com"]);
  assert.deepEqual([booking.status, booking.handoffReason, booking.proposal?.slot, booking.evidence?.branch, booking.evidence?.date], ["handoff", "read_only", "16:45", "Blue Heron Harbour Row", "2026-11-26"]);
  assert.match(diningReply(booking), /shows 16:45 for 2 people .* It isn’t booked/);
  assert.deepEqual(await browser.book({ url: want.url, date: want.date, slot: "16:45", partySize: 2, timeZone: "Europe/London", guestName: "", idempotencyKey: "k" }), { state: "handoff", reason: "unsupported" });
  // A newer reading of another restaurant on the provider does not hide this venue's still-current reading.
  const both = [reading({ venue: "Grey Wren Harbour Row", branch: "Grey Wren Harbour Row" }), reading()];
  const shared = readOnlyDiningBrowser(async (origin, accept) => origin === "https://www.sevenrooms.com" ? both.find(item => !accept || accept(item)) ?? null : null, "Harbour Row", () => NOW, "Blue Heron");
  assert.equal((await shared.availability({ ...want, timeZone: "Europe/London" })).state, "available");
  // A provider reading with no verified date keeps the "read it again" prompt instead of ending the check.
  const undated = readOnlyDiningBrowser(async origin => origin === "https://www.sevenrooms.com" ? reading({ date: "" }) : null, "Harbour Row", () => NOW, "Blue Heron");
  assert.deepEqual(await undated.availability({ ...want, timeZone: "Europe/London" }), { state: "needs_reading" });
  // Without the venue name, or with another venue's provider page, the provider reading is not used.
  const other = readOnlyDiningBrowser(async origin => origin === "https://www.sevenrooms.com" ? reading({ venue: "Blue Heron Mill Lane", branch: "Blue Heron Mill Lane" }) : null, "Harbour Row", () => NOW, "Blue Heron");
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
