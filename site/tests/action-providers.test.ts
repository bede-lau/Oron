import assert from "node:assert/strict";
import { test } from "node:test";
import { ActionProviderError, executeProviderAction, inspectNotionActionTarget, reconcileProviderAction } from "../lib/oron/action-providers.ts";
import type { ActionPayload } from "../lib/oron/action-types.ts";

type Call = { url: URL; init: RequestInit };
function json(value: unknown, status = 200): Response { return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); }
function encode(text: string): string { let binary = ""; for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte); return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""); }
function decode(value: string): string { const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/")); return new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0))); }
async function withFetch(handler: (url: URL, init: RequestInit, calls: Call[]) => Response | Promise<Response>, fn: (calls: Call[]) => Promise<void>) {
  const original = globalThis.fetch; const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input)); calls.push({ url, init }); return handler(url, init, calls);
  }) as typeof fetch;
  try { await fn(calls); } finally { globalThis.fetch = original; }
}

test("Gmail send uses RFC message, fixed host, one mutation, and verifies readback", async () => {
  const action: ActionPayload = { kind: "email", to: "person@example.com", subject: "Hello 🌟", body: "héllo\nworld" };
  await withFetch((url, init, calls) => {
    assert.equal(url.hostname, "gmail.googleapis.com"); assert.equal(init.redirect, "manual");
    if (url.pathname.endsWith("/profile")) return json({ emailAddress: "owner@example.com" });
    if (url.pathname.endsWith("/send")) {
      assert.equal(init.method, "POST");
      const raw = JSON.parse(String(init.body)).raw;
      const decoded = decode(String(raw));
      assert.match(decoded, /Message-ID: <oron\.[a-f0-9]+@oron\.local>/);
      assert.match(decoded, /From: owner@example\.com/);
      assert.match(decoded, /Subject: =\?UTF-8\?B\?/);
      assert.match(decoded, /Content-Type: text\/plain; charset=UTF-8/);
      return json({ id: "sent-1" });
    }
    assert.equal(url.pathname.endsWith("/sent-1"), true);
    const headers = [
      { name: "Message-ID", value: `<oron.${"0".repeat(64)}@oron.local>` },
      { name: "To", value: "person@example.com" }, { name: "From", value: "owner@example.com" }, { name: "Subject", value: action.subject },
    ];
    const raw = JSON.parse(String(calls[1].init.body)).raw;
    const decoded = decode(String(raw));
    headers[0].value = "<CAH4K3LfjgH1B8OgmcXYvS6bQ=hXLbNUR12LCqzfQ65T9+vYQ5Q@mail.gmail.com>";
    const body = decoded.split("\r\n\r\n").at(-1)!;
    return json({ id: "sent-1", labelIds: ["SENT"], payload: { headers, mimeType: "multipart/alternative", parts: [{ mimeType: "text/html", body: { data: encode("<p>ignored</p>") } }, { mimeType: "text/plain", body: { data: encode(body) } }] } });
  }, async calls => {
    const result = await executeProviderAction(action, { googleAccessToken: "secret" }, "exec-email-1");
    assert.equal(result.provider, "gmail"); assert.equal(result.externalId, "sent-1"); assert.equal(result.verified, true);
    assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
    assert.equal(calls.length, 3);
    assert.equal(JSON.stringify(calls).includes("secret"), false);
  });
});

test("Calendar uses deterministic safe ID and verifies event fields", async () => {
  const action: ActionPayload = { kind: "calendar", calendarId: "primary", title: "Review", start: "2026-10-20T10:00:00+01:00", end: "2026-10-20T10:30:00+01:00", timeZone: "Europe/London", description: "Notes", location: "Room 1" };
  await withFetch((url, init, calls) => {
    assert.equal(url.hostname, "www.googleapis.com");
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body)); assert.match(body.id, /^a[0-9a-v]+$/); assert.deepEqual(body.start, { dateTime: action.start, timeZone: action.timeZone }); return json({ id: body.id });
    }
    return json({ id: url.pathname.split("/").at(-1), summary: action.title, start: { dateTime: "2026-10-20T09:00:00Z", timeZone: action.timeZone }, end: { dateTime: "2026-10-20T09:30:00Z", timeZone: action.timeZone }, description: action.description, location: action.location, htmlLink: "https://evil.example/event" });
  }, async calls => {
    const first = await executeProviderAction(action, { googleAccessToken: "token" }, "exec-calendar");
    const again = await reconcileProviderAction(action, { googleAccessToken: "token" }, "exec-calendar");
    assert.equal(first.externalId, again?.externalId); assert.equal(calls.filter(c => c.init.method === "POST").length, 1);
    assert.equal(first.url, `https://calendar.google.com/calendar/u/0/r/eventedit/${first.externalId}`);
  });
});

test("Google Tasks recovery treats a list match as a lead and requires the exact current task", async () => {
  const action: ActionPayload = { kind: "task", taskListId: "reviewed-list", title: "Review slides", notes: "Check figures.", due: "2026-12-08" };
  const task = {
    id: "review-task", title: action.title, notes: action.notes + "\noron-action-task-proof", due: "2026-12-08T00:00:00Z",
    webViewLink: "https://tasks.google.com/task/review-task",
  };
  let scenario = "verified";
  await withFetch((url, init) => {
    assert.equal(url.hostname, "tasks.googleapis.com");
    assert.equal(init.method ?? "GET", "GET");
    if (url.pathname === "/tasks/v1/lists/reviewed-list/tasks") {
      if (url.searchParams.has("pageToken")) return json({ items: [{ ...task, id: "another-task" }] });
      return json({
        items: [{ ...task, ...(scenario === "deleted in list" ? { deleted: true } : {}) }],
        ...(scenario === "duplicate" ? { nextPageToken: "page-two" } : {}),
      });
    }
    assert.equal(url.pathname, "/tasks/v1/lists/reviewed-list/tasks/review-task");
    if (scenario === "missing") return json({}, 404);
    if (scenario === "temporary outage") return json({}, 503);
    return json({
      ...task,
      ...(scenario === "deleted on read" ? { deleted: true } : {}),
      ...(scenario === "changed notes" ? { notes: "Different notes" } : {}),
      ...(scenario === "wrong ID" ? { id: "another-task" } : {}),
    });
  }, async calls => {
    const recover = () => reconcileProviderAction(action, { googleAccessToken: "fixture-token" }, "task-proof");
    const match = await recover();
    assert.equal(match?.externalId, task.id);
    assert.equal(match?.url, task.webViewLink);
    assert.equal(match?.verified, true);
    assert.equal(calls.length, 2);
    for (const [name, count] of [["deleted in list", 1], ["duplicate", 2], ["missing", 2],
      ["deleted on read", 2], ["changed notes", 2], ["wrong ID", 2]] as const) {
      scenario = name;
      const previous: number = calls.length;
      assert.equal(await recover(), null, name);
      assert.equal(calls.length - previous, count, name);
    }
    scenario = "temporary outage";
    await assert.rejects(recover(), /rejected the action or verification request/);
  });
});

test("Google Tasks create stays uncertain if the independent read sees a deleted task", async () => {
  const action: ActionPayload = { kind: "task", taskListId: "reviewed-list", title: "Review slides", notes: "", due: null };
  await withFetch((url, init) => {
    if (init.method === "POST") return json({ id: "review-task" });
    assert.equal(url.pathname, "/tasks/v1/lists/reviewed-list/tasks/review-task");
    return json({ id: "review-task", title: action.title, notes: "oron-action-task-proof", deleted: true });
  }, async calls => {
    await assert.rejects(executeProviderAction(action, { googleAccessToken: "fixture-token" }, "task-proof"),
      error => error instanceof ActionProviderError && error.outcome === "unknown");
    assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
  });
});

test("Calendar update preflights its exact version, PATCHes only requested fields, and never retries", async () => {
  const action: ActionPayload = { kind: "calendar-update", calendarId: "primary", eventId: "event-1", title: "Dinner", timeZone: "Europe/London", start: "2026-10-23T16:30:00.000Z", end: "2026-10-23T18:00:00.000Z", location: "Yakiniku", previous: { start: "2026-10-23T18:00:00.000Z", end: "2026-10-23T19:30:00.000Z", location: "", etag: '"v1"', updated: "2026-10-20T10:00:00Z" } };
  let patched = false;
  const event = (updated = false) => ({ id: action.eventId, summary: action.title, status: "confirmed", etag: updated ? '"v2"' : action.previous.etag, updated: updated ? "2026-10-20T10:01:00Z" : action.previous.updated, start: { dateTime: updated ? action.start : action.previous.start, timeZone: action.timeZone }, end: { dateTime: updated ? action.end : action.previous.end, timeZone: action.timeZone }, location: updated ? action.location : action.previous.location, htmlLink: "https://calendar.google.com/calendar/event" });
  await withFetch((_url, init) => {
    if (init.method === "PATCH") {
      patched = true; assert.equal(new Headers(init.headers).get("if-match"), action.previous.etag);
      assert.deepEqual(JSON.parse(String(init.body)), { start: { dateTime: action.start, timeZone: action.timeZone }, end: { dateTime: action.end, timeZone: action.timeZone }, location: action.location });
      return json(event(true));
    }
    return json(event(patched));
  }, async calls => {
    const result = await executeProviderAction(action, { googleAccessToken: "token" }, "update-1");
    assert.equal(result.verified, true); assert.equal(calls.filter(call => call.init.method === "PATCH").length, 1);
    const reconciled = await reconcileProviderAction(action, { googleAccessToken: "token" }, "update-1");
    assert.equal(reconciled?.verified, true); assert.equal(calls.filter(call => call.init.method === "PATCH").length, 1);
  });
});

test("Calendar update rejects a stale event before PATCH", async () => {
  const action: ActionPayload = { kind: "calendar-update", calendarId: "primary", eventId: "event-1", title: "Dinner", timeZone: "Europe/London", start: "2026-10-23T16:30:00.000Z", end: "2026-10-23T18:00:00.000Z", location: "Yakiniku", previous: { start: "2026-10-23T18:00:00.000Z", end: "2026-10-23T19:30:00.000Z", location: "", etag: '"v1"', updated: "2026-10-20T10:00:00Z" } };
  await withFetch(() => json({ id: action.eventId, summary: action.title, status: "confirmed", etag: '"other"', updated: action.previous.updated, start: { dateTime: action.previous.start }, end: { dateTime: action.previous.end } }), async calls => {
    await assert.rejects(executeProviderAction(action, { googleAccessToken: "token" }, "update-2"), (error: unknown) => error instanceof ActionProviderError && error.status === 409 && error.outcome === "failed");
    assert.equal(calls.filter(call => call.init.method === "PATCH").length, 0);
  });
});

test("Notion append preserves existing page and reconcile checks marker plus text", async () => {
  const action: ActionPayload = { kind: "notion", pageId: "12345678-1234-5678-1234-567812345678", text: "Append this note 🌱" };
  const blockId = "87654321-4321-8765-4321-876543218765";
  await withFetch((url, init, calls) => {
    assert.equal(url.hostname, "api.notion.com"); assert.equal(new Headers(init.headers).get("notion-version"), "2026-03-11");
    if (url.pathname.startsWith("/v1/pages/")) return json({ object: "page", id: action.pageId, in_trash: false, archived: false });
    if (init.method === "PATCH") { const body = JSON.parse(String(init.body)); assert.equal(body.children[0].type, "paragraph"); return json({ results: [{ id: blockId }] }); }
    if (url.pathname === `/v1/blocks/${blockId}`) {
      const appendBody = JSON.parse(String(calls[1].init.body));
      return json({ id: blockId, type: "paragraph", in_trash: false, parent: { type: "page_id", page_id: action.pageId }, paragraph: { rich_text: appendBody.children[0].paragraph.rich_text } });
    }
    const appendBody = JSON.parse(String(calls[1].init.body));
    return json({ results: [{ id: blockId, type: "paragraph", in_trash: false, parent: { type: "page_id", page_id: action.pageId }, paragraph: { rich_text: appendBody.children[0].paragraph.rich_text } }], has_more: false });
  }, async calls => {
    const result = await executeProviderAction(action, { notionToken: "secret" }, "notion-exec");
    const proofUrl = `https://www.notion.so/${action.pageId.replaceAll("-", "")}#${blockId.replaceAll("-", "")}`;
    assert.equal(result.externalId, blockId);
    assert.equal(result.url, proofUrl);
    assert.equal((await reconcileProviderAction(action, { notionToken: "secret" }, "notion-exec"))?.url, proofUrl);
    assert.equal(calls.filter(c => c.url.pathname === `/v1/blocks/${blockId}`).length, 2);
    assert.equal(calls.filter(c => c.init.method === "PATCH").length, 1);
  });
});

test("Notion walks bounded child pages and reports pending when the marker is beyond the cap", async () => {
  const action: ActionPayload = { kind: "notion", pageId: "12345678-1234-5678-1234-567812345678", text: "A note" };
  await withFetch(url => {
    const cursor = url.searchParams.get("start_cursor");
    const n = cursor ? Number(cursor) : 0;
    return json({ results: [{ id: `old-${n}`, type: "paragraph", paragraph: { rich_text: [] } }], has_more: true, next_cursor: String(n + 1) });
  }, async calls => {
    const result = await reconcileProviderAction(action, { notionToken: "token" }, "long-page");
    assert.equal(result?.verified, false); assert.match(result?.detail ?? "", /pending/);
    assert.equal(calls.length, 10); assert.equal(calls[9].url.searchParams.get("start_cursor"), "9");
  });
});

test("Notion preflight blocks trashed targets before any append", async () => {
  const action: ActionPayload = { kind: "notion", pageId: "12345678-1234-5678-1234-567812345678", text: "Do not append" }; let mutations = 0;
  await withFetch(url => url.pathname.startsWith("/v1/pages/") ? json({ object: "page", id: action.pageId, in_trash: true, archived: true }) : (mutations++, json({})), async () => {
    await assert.rejects(executeProviderAction(action, { notionToken: "token" }, "trashed"), (error: unknown) => error instanceof ActionProviderError && error.status === 409 && error.outcome === "failed");
    assert.equal(mutations, 0);
  });
});

test("Notion approval target inspection returns a verified canonical page identity", async () => {
  const pageId = "12345678-1234-5678-1234-567812345678";
  await withFetch(url => json({ object: "page", id: pageId, in_trash: false, archived: false, properties: { Name: { type: "title", title: [{ plain_text: " Project 🌱  notes " }] } } }), async calls => {
    const target = await inspectNotionActionTarget(pageId, "token");
    assert.deepEqual(target, { id: pageId, title: "Project 🌱 notes", url: `https://www.notion.so/${pageId.replace(/-/g, "")}`, type: "page" });
    assert.equal(calls.length, 1); assert.equal(calls[0].url.hostname, "api.notion.com");
  });
});

test("Notion reports safe authentication, permission, and rate-limit errors", async () => {
  const action: ActionPayload = { kind: "notion", pageId: "12345678-1234-5678-1234-567812345678", text: "Note" };
  for (const [status, message] of [[401, /token expired/], [403, /denied access/], [429, /rate limit/]] as const) {
    await withFetch(() => json({ token: "must not appear" }, status), async () => {
      await assert.rejects(executeProviderAction(action, { notionToken: "private-token" }, `status-${status}`), (error: unknown) => {
        assert.ok(error instanceof ActionProviderError); assert.equal(error.status, status); assert.equal(error.outcome, "failed"); assert.match(error.message, message);
        assert.equal(error.message.includes("must not appear"), false); assert.equal(error.message.includes("private-token"), false); return true;
      });
    });
  }
});

test("Notion redirect, timeout, and post-append readback failure remain bounded and explicit", async () => {
  const action: ActionPayload = { kind: "notion", pageId: "12345678-1234-5678-1234-567812345678", text: "Note" };
  await withFetch(url => url.pathname.startsWith("/v1/pages/") ? json({ object: "page", id: action.pageId, in_trash: false }) : new Response(null, { status: 302, headers: { location: "https://evil.example/" } }), async calls => {
    await assert.rejects(executeProviderAction(action, { notionToken: "token" }, "redirect"), (error: unknown) => error instanceof ActionProviderError && error.status === 302 && error.outcome === "unknown");
    assert.equal(calls.length, 2); assert.equal(calls[1].init.redirect, "manual");
  });
  let timeoutCalls = 0;
  await withFetch(async () => { timeoutCalls++; throw new Error("raw secret"); }, async () => {
    await assert.rejects(executeProviderAction(action, { notionToken: "token" }, "timeout"), (error: unknown) => error instanceof ActionProviderError && error.status === 0 && error.outcome === "failed" && !error.message.includes("raw secret"));
    assert.equal(timeoutCalls, 1);
  });
  let calls = 0;
  await withFetch(url => {
    calls++;
    if (url.pathname.startsWith("/v1/pages/")) return json({ object: "page", id: action.pageId, in_trash: false });
    if (calls === 2) return json({ results: [{ id: "87654321-4321-8765-4321-876543218765" }] });
    throw new Error("readback failed");
  }, async () => {
    await assert.rejects(executeProviderAction(action, { notionToken: "token" }, "readback"), (error: unknown) => error instanceof ActionProviderError && error.outcome === "unknown" && error.message.includes("verification"));
    assert.equal(calls, 3);
  });
});

test("Gmail mutation timeout is unknown and does not retry", async () => {
  const action: ActionPayload = { kind: "email", to: "a@example.com", subject: "s", body: "b" }; let calls = 0;
  await withFetch(async url => { calls++; if (url.pathname.endsWith("/profile")) return json({ emailAddress: "owner@example.com" }); throw new Error("secret transport failure"); }, async () => {
    await assert.rejects(executeProviderAction(action, { googleAccessToken: "secret" }, "timeout-exec"), (error: unknown) => {
      assert.ok(error instanceof ActionProviderError); assert.equal(error.outcome, "unknown"); assert.equal(error.status, 0); assert.equal(error.message.includes("secret"), false); return true;
    });
    assert.equal(calls, 2);
  });
});

test("Gmail preserves the send ID when readback is uncertain and later reconciles by that ID", async () => {
  const action: ActionPayload = { kind: "email", to: "person@example.com", subject: "Sent", body: "hello" };
  let failReadback = true;
  await withFetch((url, init) => {
    if (url.pathname.endsWith("/profile")) return json({ emailAddress: "owner@example.com" });
    if (url.pathname.endsWith("/send")) return json({ id: "known-sent-id" });
    if (failReadback) throw new Error("temporary readback failure");
    return json({ id: "known-sent-id", labelIds: ["SENT", "INBOX"], internalDate: "1760000000000", payload: { mimeType: "text/plain", headers: [
      { name: "To", value: action.to }, { name: "From", value: "owner@example.com" }, { name: "Subject", value: action.subject },
      { name: "Message-ID", value: "<rewritten-by-google@mail.gmail.com>" },
    ], body: { data: encode(action.body) } } });
  }, async calls => {
    const partial = await executeProviderAction(action, { googleAccessToken: "token" }, "partial-send");
    assert.equal(partial.externalId, "known-sent-id"); assert.equal(partial.verified, false);
    failReadback = false;
    const completed = await reconcileProviderAction(action, { googleAccessToken: "token" }, "partial-send", { receipt: partial });
    assert.equal(completed?.externalId, "known-sent-id"); assert.equal(completed?.verified, true);
    assert.equal(calls.filter(c => c.init.method === "POST").length, 1);
  });
});

test("manual Gmail reconciliation requires matching payload, SENT label, and a bounded time window", async () => {
  const action: ActionPayload = { kind: "email", to: "person@example.com", subject: "Manual", body: "note" };
  const manualReceipt = { provider: "gmail", externalId: "manual-id-1", verified: false, url: "https://mail.google.com/mail/u/0/#all/manual-id-1", detail: "Owner supplied message ID for reconciliation." } as const;
  const notBefore = 1_760_000_000_000;
  let variant: "good" | "wrong-body" | "not-sent" | "late" = "good";
  await withFetch(url => {
    if (url.pathname.endsWith("/profile")) return json({ emailAddress: "owner@example.com" });
    const body = variant === "wrong-body" ? "foreign content" : action.body;
    const timestamp = variant === "late" ? notBefore + 5 * 60_001 : notBefore + 1000;
    const labels = variant === "not-sent" ? ["INBOX"] : ["SENT"];
    return json({ id: manualReceipt.externalId, labelIds: labels, internalDate: String(timestamp), payload: { mimeType: "text/plain", headers: [
      { name: "To", value: action.to }, { name: "From", value: "owner@example.com" }, { name: "Subject", value: action.subject },
    ], body: { data: encode(body) } } });
  }, async () => {
    const options = { receipt: manualReceipt, manual: true, notBefore };
    assert.equal((await reconcileProviderAction(action, { googleAccessToken: "token" }, "legacy", options))?.verified, true);
    variant = "wrong-body"; assert.equal(await reconcileProviderAction(action, { googleAccessToken: "token" }, "legacy", options), null);
    variant = "not-sent"; assert.equal(await reconcileProviderAction(action, { googleAccessToken: "token" }, "legacy", options), null);
    variant = "late"; assert.equal(await reconcileProviderAction(action, { googleAccessToken: "token" }, "legacy", options), null);
  });
});

test("post-mutation verification failures remain unknown", async () => {
  const action: ActionPayload = { kind: "notion", pageId: "12345678-1234-5678-1234-567812345678", text: "Note" }; let calls = 0;
  await withFetch(url => {
    calls++;
    if (url.pathname.startsWith("/v1/pages/")) return json({ object: "page", id: action.pageId, in_trash: false });
    if (calls === 2) return json({ results: [{ id: "87654321-4321-8765-4321-876543218765" }] });
    return json({ error: "private provider text" }, 403);
  }, async () => {
    await assert.rejects(executeProviderAction(action, { notionToken: "secret" }, "readback-auth"), (error: unknown) => {
      assert.ok(error instanceof ActionProviderError); assert.equal(error.status, 403); assert.equal(error.outcome, "unknown"); assert.doesNotMatch(error.message, /private provider text|secret/); return true;
    });
    assert.equal(calls, 3);
  });
});

test("Gmail label writes verify the returned exact ID and name and reconcile uncertainty without another write",async()=>{
 const action={kind:"gmail-label",name:"Course notices"} as const;
 let readable=false;
 await withFetch((url,init)=>{
  assert.equal(url.hostname,"gmail.googleapis.com");
  if(init.method==="POST"){
   assert.equal(url.pathname,"/gmail/v1/users/me/labels");
   assert.deepEqual(JSON.parse(String(init.body)),{name:action.name});
   return json({id:"Label_114",name:action.name,type:"user"});
  }
  assert.equal(url.pathname,"/gmail/v1/users/me/labels/Label_114");
  return json({id:"Label_114",name:readable?action.name:"A different label",type:"user"});
 },async calls=>{
  const cred={googleAccessToken:"fixture"};
  const candidate=await executeProviderAction(action,cred,"e1");
  assert.equal(candidate.verified,false);
  assert.equal(await reconcileProviderAction(action,cred,"e1"),null);
  readable=true;
  const reconciled=await reconcileProviderAction(action,cred,"e1",{receipt:candidate});
  assert.equal(reconciled?.verified,true);
  assert.equal(calls.filter(call=>call.init.method==="POST").length,1);
 });
});
