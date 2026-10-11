import assert from "node:assert/strict";
import { GoogleClient, NotionClient, ProviderApiError } from "../lib/oron/providers.ts";

type Call = { url: URL; init: RequestInit };

function mockFetcher(handler: (url: URL, init: RequestInit, calls: Call[]) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    calls.push({ url, init });
    return handler(url, init, calls);
  }) as typeof fetch;
  return { fetcher, calls };
}

function json(value: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...Object.fromEntries(new Headers(headers).entries()) },
  });
}

async function expectReject<T extends Error>(fn: () => Promise<unknown>, errorType: new (...args: never[]) => T): Promise<T> {
  try {
    await fn();
  } catch (error) {
    assert.ok(error instanceof errorType, `expected ${errorType.name}, got ${String(error)}`);
    return error;
  }
  assert.fail(`expected ${errorType.name}`);
}

async function testNotionSearchAndBoundedBlockRead(): Promise<void> {
  const pageId = "12345678-1234-5678-1234-567812345678";
  const { fetcher, calls } = mockFetcher((url, init) => {
    assert.equal(url.origin, "https://api.notion.com");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer notion-secret");
    assert.equal(new Headers(init.headers).get("notion-version"), "2026-03-11");
    if (url.pathname === "/v1/search") {
      assert.equal(init.method, "POST");
      const body = JSON.parse(String(init.body));
      assert.equal(body.filter.value, "page");
      assert.equal(body.page_size, 20);
      return json({
        results: [{
          object: "page",
          id: pageId,
          last_edited_time: "2026-05-01T10:00:00.000Z",
          properties: { Name: { type: "title", title: [{ plain_text: "Project Notes" }] } },
        }],
        has_more: true,
      });
    }
    if (url.pathname === `/v1/pages/${pageId}`) {
      return json({ id: pageId, last_edited_time: "2026-05-02T10:00:00.000Z", properties: { Name: { type: "title", title: [{ plain_text: "Project Notes" }] } } });
    }
    if (url.pathname === `/v1/blocks/${pageId}/children`) {
      assert.equal(url.searchParams.get("page_size"), "100");
      if (!url.searchParams.has("start_cursor")) {
        return json({ results: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "first block" }] } }], has_more: true, next_cursor: "cursor-1" });
      }
      assert.equal(url.searchParams.get("start_cursor"), "cursor-1");
      return json({ results: [{ type: "heading_2", heading_2: { rich_text: [{ plain_text: "second page" }] } }], has_more: true, next_cursor: "cursor-2" });
    }
    throw new Error(`Unexpected request ${url}`);
  });

  const notion = new NotionClient("notion-secret", { fetcher, maxPages: 2 });
  const results = await notion.search("Project Notes");
  assert.equal(results[0].title, "Project Notes");
  assert.equal(results[0].url, "https://www.notion.so/12345678123456781234567812345678");
  assert.equal(results[0].metadata.partial, true);
  assert.ok(!calls[0].url.toString().includes("notion-secret"));

  const page = await notion.readPage(pageId);
  assert.equal(page.title, "Project Notes");
  assert.equal(page.content, "first block\nsecond page");
  assert.equal(page.metadata.partial, true, "bounded child pagination must disclose omitted blocks");
  assert.equal(calls.length, 4);
}

async function testNotionRejectsInvalidPageIdBeforeNetwork(): Promise<void> {
  let calls = 0;
  const notion = new NotionClient("token", { fetcher: (async () => { calls++; return json({}); }) as typeof fetch });
  await expectReject(() => notion.readPage("https://evil.example/page"), TypeError);
  assert.equal(calls, 0);
}

async function testConnectionChecksUseMetadataEndpointsOnly(): Promise<void> {
  const notion = new NotionClient("notion-secret", {
    fetcher: (async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      assert.equal(url.pathname, "/v1/users/me");
      assert.equal(init?.method ?? "GET", "GET");
      return json({ object: "user", type: "bot" });
    }) as typeof fetch,
  });
  await notion.checkConnection();

  const { fetcher, calls } = mockFetcher((url) => {
    if (url.pathname === "/gmail/v1/users/me/profile") return json({ emailAddress: "private@example.com", messagesTotal: 22 });
    if (url.pathname === "/drive/v3/about") return json({ kind: "drive#about", user: { emailAddress: "private@example.com" } });
    throw new Error(`Unexpected request ${url}`);
  });
  const access = await new GoogleClient("google-secret", { fetcher }).checkConnection();
  assert.deepEqual(access, { gmail: true, drive: true });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.init.method === undefined || call.init.method === "GET"));

  const partial = await new GoogleClient("google-secret", {
    fetcher: (async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.hostname === "gmail.googleapis.com" ? json({}) : json({ error: "missing scope" }, 403);
    }) as typeof fetch,
  }).checkConnection();
  assert.deepEqual(partial, { gmail: true, drive: false });
}

async function testGmailInboxMetadataAndBase64UrlBody(): Promise<void> {
  const encoded = btoa("hello inbox").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const { fetcher, calls } = mockFetcher((url, init) => {
    assert.equal(url.origin, "https://gmail.googleapis.com");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer google-access-token");
    if (url.pathname === "/gmail/v1/users/me/messages") {
      assert.equal(url.searchParams.get("q"), "in:inbox newer_than:30d");
      assert.equal(url.searchParams.get("labelIds"), "INBOX");
      assert.equal(url.searchParams.get("maxResults"), "20");
      return json({ messages: [{ id: "msg_1" }] });
    }
    if (url.pathname === "/gmail/v1/users/me/messages/msg_1") {
      assert.equal(url.searchParams.get("format"), "full");
      return json({
        id: "msg_1",
        threadId: "thread_1",
        snippet: "short preview",
        internalDate: "1780300800000",
        labelIds: ["INBOX", "UNREAD"],
        payload: {
          mimeType: "multipart/alternative",
          headers: [
            { name: "Subject", value: "Quarterly update" },
            { name: "From", value: "person@example.com" },
            { name: "To", value: "me@example.com" },
            { name: "Date", value: "Tue, 2 Jun 2026 10:00:00 +0000" },
          ],
          parts: [{ mimeType: "text/plain", body: { data: encoded } }, { mimeType: "text/html", body: { data: "aHRtbA" } }],
        },
      });
    }
    throw new Error(`Unexpected request ${url}`);
  });
  const docs = await new GoogleClient("google-access-token", { fetcher }).listGmail();
  assert.equal(docs.length, 1);
  assert.equal(docs[0].title, "Quarterly update");
  assert.equal(docs[0].metadata.from, "person@example.com");
  assert.match(docs[0].content, /short preview[\s\S]*hello inbox/);
  assert.ok(!docs[0].content.includes("aHRtbA"));
  assert.equal(docs[0].url, "https://mail.google.com/mail/u/0/#inbox/msg_1");
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.init.method === undefined || call.init.method === "GET"));
}

async function testDriveListAndPlaintextExport(): Promise<void> {
  const fileId = "file_id-123";
  const { fetcher, calls } = mockFetcher((url, init) => {
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer drive-token");
    if (url.pathname === "/drive/v3/files") {
      assert.equal(url.searchParams.get("q"), "trashed = false");
      assert.match(url.searchParams.get("fields") ?? "", /files\(id,name,mimeType/);
      return json({ files: [{ id: fileId, name: "Plan", mimeType: "application/vnd.google-apps.document", webViewLink: "https://drive.google.com/file/d/file_id-123/view", modifiedTime: "2026-05-01T00:00:00Z" }], nextPageToken: "next" });
    }
    if (url.pathname === `/drive/v3/files/${fileId}`) {
      assert.match(url.searchParams.get("fields") ?? "", /mimeType/);
      return json({ id: fileId, name: "Plan", mimeType: "application/vnd.google-apps.document", webViewLink: "https://drive.google.com/document/d/file_id-123/edit", modifiedTime: "2026-05-01T00:00:00Z" });
    }
    if (url.pathname === `/drive/v3/files/${fileId}/export`) {
      assert.equal(url.searchParams.get("mimeType"), "text/plain");
      return new Response("Project plan\nDetails", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    throw new Error(`Unexpected request ${url}`);
  });
  const google = new GoogleClient("drive-token", { fetcher, maxPages: 1 });
  const list = await google.listDrive();
  assert.equal(list.length, 1);
  assert.equal(list[0].metadata.partial, true);
  assert.equal(list[0].content, "");
  const doc = await google.readDrive(fileId);
  assert.equal(doc.title, "Plan");
  assert.equal(doc.content, "Project plan\nDetails");
  assert.equal(doc.url, "https://drive.google.com/document/d/file_id-123/edit");
  assert.equal(calls.length, 3);
}

async function testGoogleDocsOnlyAndFixedDriveLink(): Promise<void> {
  const fileId = "file_id-123";
  let calls = 0;
  const google = new GoogleClient("token", {
    fetcher: (async () => {
      calls++;
      return json({ id: fileId, name: "PDF", mimeType: "application/pdf", webViewLink: "https://evil.example/file" });
    }) as typeof fetch,
  });
  const error = await expectReject(() => google.readDrive(fileId), ProviderApiError);
  assert.equal(error.status, 415);
  assert.equal(calls, 1, "non-Docs files must not trigger an export request");
  await expectReject(() => google.readDrive("https://evil.example/file"), TypeError);
  await expectReject(() => google.readDrive(fileId, "application/pdf"), TypeError);
  assert.equal(calls, 1);
}

async function testFriendlyTokenErrorRedirectAndByteLimit(): Promise<void> {
  const unauthorized = new GoogleClient("token", {
    fetcher: (async () => new Response(JSON.stringify({ error: { message: "DO NOT EXPOSE THIS RAW BODY" } }), { status: 401 })) as typeof fetch,
  });
  const authError = await expectReject(() => unauthorized.listDrive(), ProviderApiError);
  assert.match(authError.message, /Reconnect the account/);
  assert.ok(!authError.message.includes("DO NOT EXPOSE"));

  const redirect = new NotionClient("token", {
    fetcher: (async () => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } })) as typeof fetch,
  });
  await expectReject(() => redirect.search("notes"), ProviderApiError);

  const tooLarge = new GoogleClient("token", {
    fetcher: (async () => new Response("x".repeat(2048), { headers: { "content-type": "application/json" } })) as typeof fetch,
    maxResponseBytes: 1024,
  });
  const sizeError = await expectReject(() => tooLarge.listDrive(), ProviderApiError);
  assert.match(sizeError.message, /size limit/);
}

await testNotionSearchAndBoundedBlockRead();
await testNotionRejectsInvalidPageIdBeforeNetwork();
await testConnectionChecksUseMetadataEndpointsOnly();
await testGmailInboxMetadataAndBase64UrlBody();
await testDriveListAndPlaintextExport();
await testGoogleDocsOnlyAndFixedDriveLink();
await testFriendlyTokenErrorRedirectAndByteLimit();
console.log("Oron Notion and Google source provider tests passed.");
