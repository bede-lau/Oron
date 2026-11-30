import assert from "node:assert/strict";
import { test } from "node:test";
import { ActionProviderError, MEET_READBACK_ATTEMPTS, executeProviderAction, meetConference, meetRequestId, reconcileProviderAction, setMeetReadbackDelayForTests } from "../lib/oron/action-providers.ts";
import { normalizeAction } from "../lib/oron/actions-store.ts";
import { taskAlternativeQuestion, taskUnsupportedFields } from "../lib/oron/action-preparation.ts";
import { emptyEventState, eventFieldsFromArgs, eventFieldsFromText, eventStateDraft, eventStateQuestion, meetRequestIn, mergeEventState, missingEventFields, readPendingEvent } from "../lib/oron/calendar-event-state.ts";
import type { ActionPayload } from "../lib/oron/action-types.ts";

type Call = { url: URL; init: RequestInit };
test("live event dialogue suggests an end time without setting it", () => {
  const state = { ...emptyEventState("Europe/London"), title: "Rehearsal", date: "2026-12-12", startTime: "15:00" };
  const question = eventStateQuestion(state, missingEventFields(state, Date.UTC(2026, 10, 30)));
  assert.match(question, /Rehearsal.*from 3pm.*one-hour event.*4pm/);
  assert.equal(state.endTime, null);
  assert.equal(eventStateDraft(state, "Rehearsal"), null);
  const repeated = { ...state, date: "2027-10-31", startTime: "01:30" };
  assert.match(eventStateQuestion(repeated, { missing: ["end"] }), /clock change/);
});
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
async function withFetch(handler: (url: URL, init: RequestInit, calls: Call[]) => Response, fn: (calls: Call[]) => Promise<void>) {
  const original = globalThis.fetch; const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => { const url = new URL(String(input)); calls.push({ url, init }); return handler(url, init, calls); }) as typeof fetch;
  setMeetReadbackDelayForTests(1);
  try { await fn(calls); } finally { globalThis.fetch = original; }
}
const action: ActionPayload = { kind: "calendar", calendarId: "primary", title: "Sync", start: "2026-12-01T10:00:00+00:00", end: "2026-12-01T10:30:00+00:00", timeZone: "Europe/London", description: "", location: "", meet: true };
const stored = (id: string, extra: Record<string, unknown> = {}) => ({ id, summary: "Sync", start: { dateTime: "2026-12-01T10:00:00Z", timeZone: "Europe/London" }, end: { dateTime: "2026-12-01T10:30:00Z", timeZone: "Europe/London" }, ...extra });
const ready = (requestId: string, uri = "https://meet.google.com/abc-defg-hij") => ({ conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" }, status: { statusCode: "success" } }, conferenceSolution: { key: { type: "hangoutsMeet" } }, entryPoints: [{ entryPointType: "video", uri }] }, hangoutLink: uri });
const pending = (requestId: string) => ({ conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" }, status: { statusCode: "pending" } } } });

test("Meet create sends conferenceDataVersion=1 and one stable requestId, then verifies a genuine Meet URL", async () => {
  const expected = await meetRequestId("exec-meet");
  await withFetch((url, init) => {
    if (init.method === "POST") {
      assert.equal(url.searchParams.get("conferenceDataVersion"), "1");
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.conferenceData, { createRequest: { requestId: expected, conferenceSolutionKey: { type: "hangoutsMeet" } } });
      return json({ id: body.id });
    }
    return json(stored(url.pathname.split("/").at(-1)!, ready(expected)));
  }, async calls => {
    const receipt = await executeProviderAction(action, { googleAccessToken: "token" }, "exec-meet");
    assert.match(receipt.detail, /Google Meet link verified: https:\/\/meet\.google\.com\/abc-defg-hij$/);
    assert.equal(calls.filter(c => c.init.method === "POST").length, 1);
  });
  assert.equal(await meetRequestId("exec-meet"), expected);
  assert.notEqual(await meetRequestId("exec-other"), expected);
});

test("an event without a Meet request sends no conference data and no conferenceDataVersion", async () => {
  const plain = { ...action, meet: undefined } as ActionPayload;
  await withFetch((url, init) => {
    if (init.method === "POST") { const body = JSON.parse(String(init.body)); assert.equal("conferenceData" in body, false); assert.equal(url.searchParams.has("conferenceDataVersion"), false); return json({ id: body.id }); }
    return json(stored(url.pathname.split("/").at(-1)!));
  }, async () => { const receipt = await executeProviderAction(plain, { googleAccessToken: "token" }, "exec-plain"); assert.doesNotMatch(receipt.detail, /Meet/); });
});

test("a pending Meet conference is re-read (never re-created) until it is ready", async () => {
  const expected = await meetRequestId("exec-pending"); let reads = 0;
  await withFetch((url, init) => {
    if (init.method === "POST") return json({ id: JSON.parse(String(init.body)).id });
    reads++; return json(stored(url.pathname.split("/").at(-1)!, reads < 3 ? pending(expected) : ready(expected)));
  }, async calls => {
    const receipt = await executeProviderAction(action, { googleAccessToken: "token" }, "exec-pending");
    assert.match(receipt.detail, /Google Meet link verified/);
    assert.equal(calls.filter(c => c.init.method === "POST").length, 1); assert.equal(reads, 3);
    assert.equal(calls.some(c => c.init.method === "PATCH" || c.init.method === "PUT"), false);
  });
});

test("a Meet link still pending after the bound is unknown, with exactly one insert; reconcile later verifies the same event", async () => {
  const expected = await meetRequestId("exec-slow"); let readyNow = false;
  await withFetch((url, init) => {
    if (init.method === "POST") return json({ id: JSON.parse(String(init.body)).id });
    return json(stored(url.pathname.split("/").at(-1)!, readyNow ? ready(expected) : pending(expected)));
  }, async calls => {
    await assert.rejects(executeProviderAction(action, { googleAccessToken: "token" }, "exec-slow"), (error: unknown) => error instanceof ActionProviderError && error.outcome === "unknown" && /still being created/.test(error.message) && /not added anything twice/.test(error.message));
    assert.equal(calls.filter(c => c.init.method === "POST").length, 1);
    assert.equal(calls.filter(c => c.init.method !== "POST").length, MEET_READBACK_ATTEMPTS);
    readyNow = true;
    const receipt = await reconcileProviderAction(action, { googleAccessToken: "token" }, "exec-slow");
    assert.match(receipt!.detail, /Google Meet link verified/);
    assert.equal(calls.filter(c => c.init.method === "POST").length, 1);
  });
});

test("a failed, missing, foreign or non-Meet conference is never reported as a verified link", async () => {
  const expected = await meetRequestId("exec-bad");
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ conferenceData: { createRequest: { requestId: expected, status: { statusCode: "failure" } } } }, /could not create its Meet link/],
    [{}, /has no Meet link/],
    [ready("someone-else"), /different request/],
    [ready(expected, "https://meet.google.com.evil.example/abc-defg-hij"), /still being created/],
    [{ conferenceData: { createRequest: { requestId: expected, status: { statusCode: "success" } }, conferenceSolution: { key: { type: "addOn" } }, entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/abc-defg-hij" }] } }, /still being created/],
  ];
  for (const [extra, message] of cases) await withFetch((url, init) => init.method === "POST" ? json({ id: JSON.parse(String(init.body)).id }) : json(stored(url.pathname.split("/").at(-1)!, extra)), async calls => {
    await assert.rejects(executeProviderAction(action, { googleAccessToken: "token" }, "exec-bad"), (error: unknown) => error instanceof ActionProviderError && error.outcome === "unknown" && message.test(error.message));
    assert.equal(calls.filter(c => c.init.method === "POST").length, 1);
  });
  assert.equal(meetConference({ hangoutLink: "https://meet.google.com/abc-defg-hij" }).status, "none");
});

test("a duplicate-id response reuses the existing event and its Meet link without a second conference", async () => {
  const expected = await meetRequestId("exec-dup");
  await withFetch((url, init) => init.method === "POST" ? json({ error: { message: "duplicate" } }, 409) : json(stored(url.pathname.split("/").at(-1)!, ready(expected))), async calls => {
    const receipt = await executeProviderAction(action, { googleAccessToken: "token" }, "exec-dup");
    assert.match(receipt.detail, /already present and verified; nothing new was created\. Google Meet link verified/);
    assert.equal(calls.filter(c => c.init.method === "POST").length, 1);
  });
});

test("a blank title is an explicit choice: accepted, sent without a summary, and read back as blank", async () => {
  const blank = normalizeAction({ kind: "calendar", calendarId: "primary", title: "", start: "2026-12-01T10:00:00+00:00", end: "2026-12-01T10:30:00+00:00", timeZone: "Europe/London", description: "", location: "" });
  assert.equal(blank.kind === "calendar" && blank.title, "");
  await withFetch((url, init) => {
    if (init.method === "POST") { const body = JSON.parse(String(init.body)); assert.equal("summary" in body, false); assert.equal("location" in body, false); assert.equal("description" in body, false); return json({ id: body.id }); }
    const rest: Record<string, unknown> = stored(url.pathname.split("/").at(-1)!); delete rest.summary; return json(rest);
  }, async () => { await executeProviderAction(blank, { googleAccessToken: "token" }, "exec-blank"); });
  await withFetch((url, init) => init.method === "POST" ? json({ id: JSON.parse(String(init.body)).id }) : json(stored(url.pathname.split("/").at(-1)!, { summary: "Injected" })), async () => {
    await assert.rejects(executeProviderAction(blank, { googleAccessToken: "token" }, "exec-blank-2"), ActionProviderError);
  });
});

test("normalizeAction keeps Meet only on timed events and rejects non-boolean values", () => {
  const base = { kind: "calendar", calendarId: "primary", title: "Sync", timeZone: "Europe/London", description: "", location: "" };
  const timed = normalizeAction({ ...base, start: "2026-12-01T10:00:00+00:00", end: "2026-12-01T10:30:00+00:00", meet: true });
  assert.equal(timed.kind === "calendar" && timed.meet, true);
  const off = normalizeAction({ ...base, start: "2026-12-01T10:00:00+00:00", end: "2026-12-01T10:30:00+00:00", meet: false });
  assert.equal("meet" in off, false);
  assert.throws(() => normalizeAction({ ...base, start: "2026-12-01", end: "2026-12-02", allDay: true, meet: true }), /timed event/);
  assert.throws(() => normalizeAction({ ...base, start: "2026-12-01T10:00:00+00:00", end: "2026-12-01T10:30:00+00:00", meet: "yes" }));
});

test("Meet wording is recognised in varied phrasing and declines are respected", () => {
  for (const text of ["add a Google Meet", "with a meet link please", "include a video call link", "stick a gmeet on it", "needs a conference link"]) assert.equal(meetRequestIn(text), true, text);
  for (const text of ["no meet link", "without a Google Meet", "don't add a meet link", "skip the video link"]) assert.equal(meetRequestIn(text), false, text);
  for (const text of ["meet Sam for lunch", "let's meet at 3pm", "team meeting tomorrow"]) assert.equal(meetRequestIn(text), null, text);
});

test("pending event keeps Meet and an explicit no-title across clarifications", () => {
  const now = Date.parse("2026-11-24T09:00:00Z");
  let state = mergeEventState(emptyEventState("Europe/London"), eventFieldsFromArgs({ date: "2026-12-01", startTime: "10:00", meet: true }));
  assert.equal(state.meet, true); assert.deepEqual(missingEventFields(state, now).missing, ["title", "end"]);
  assert.match(eventStateQuestion(state, missingEventFields(state, now)), /with a Google Meet link/);
  state = readPendingEvent(JSON.parse(JSON.stringify(state)))!; assert.equal(state.meet, true);
  state = mergeEventState(state, eventFieldsFromText("no title, ends 11am", state, now));
  assert.equal(state.noTitle, true); assert.deepEqual(missingEventFields(state, now).missing, []);
  const draft = eventStateDraft(state, "request")!;
  assert.equal(draft.payload.title, ""); assert.equal(draft.payload.meet, true); assert.equal(draft.payload.location, ""); assert.equal(draft.payload.description, "");
  const normal = normalizeAction(draft.payload); assert.equal(normal.kind === "calendar" && normal.meet, true);
  // A later real title replaces the no-title choice; a later decline removes Meet.
  state = mergeEventState(state, eventFieldsFromArgs({ title: "Planning", meet: false }));
  assert.equal(state.noTitle, undefined); assert.equal(state.meet, undefined); assert.equal(eventStateDraft(state, "r")!.payload.title, "Planning"); assert.equal("meet" in eventStateDraft(state, "r")!.payload, false);
  // A title that was simply never mentioned is still asked for.
  assert.deepEqual(missingEventFields(mergeEventState(emptyEventState("Europe/London"), eventFieldsFromArgs({ date: "2026-12-01", startTime: "10:00", endTime: "11:00" })), now).missing, ["title"]);
});

test("Tasks: Calendar-only fields are offered as alternatives, never squeezed into a task", () => {
  assert.deepEqual(taskUnsupportedFields("add a task to call Sam, location: Blue Cafe"), ["location"]);
  assert.deepEqual(taskUnsupportedFields("create a task for the review with a Google Meet link and make it red colour"), ["Meet link", "colour"]);
  assert.deepEqual(taskUnsupportedFields("task: prep slides from 2pm to 3pm"), ["start and end time"]);
  assert.deepEqual(taskUnsupportedFields("add a Google Tasks task “Buy milk” due Friday, notes: oat"), []);
  assert.deepEqual(taskUnsupportedFields("add a task to renew passport, no location"), []);
  assert.deepEqual(taskUnsupportedFields("add a task called “Pick a colour for the venue”"), []);
  const ask = taskAlternativeQuestion(["Meet link", "colour"]);
  assert.match(ask, /Calendar event instead/); assert.match(ask, /notes/); assert.doesNotMatch(ask, /—/);
});
