import assert from "node:assert/strict";
import { GoogleClient, GoogleIncompleteSearchError, NotionClient, ProviderApiError } from "../lib/oron/providers.ts";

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

async function testNotionFetchesRootPaginationBeforeChildrenAndRendersTreeOrder(): Promise<void> {
  const pageId = "12345678-1234-5678-1234-567812345678";
  const childId = "22345678-1234-5678-1234-567812345678";
  const { fetcher, calls } = mockFetcher((url) => {
    if (url.pathname === `/v1/pages/${pageId}`) return json({ id: pageId, title: "Tree" });
    if (url.pathname === `/v1/blocks/${pageId}/children`) {
      if (!url.searchParams.has("start_cursor")) return json({ results: [
        { id: childId, type: "paragraph", paragraph: { rich_text: [{ plain_text: "parent" }] }, has_children: true },
        { type: "paragraph", paragraph: { rich_text: [{ plain_text: "root after child" }] } },
      ], has_more: true, next_cursor: "root-next" });
      return json({ results: [{ type: "table_row", table_row: { cells: [[{ plain_text: "later root page" }]] } }], has_more: false });
    }
    if (url.pathname === `/v1/blocks/${childId}/children`) return json({ results: [
      { type: "paragraph", paragraph: { rich_text: [{ plain_text: "child text" }] } },
    ], has_more: false });
    throw new Error(`Unexpected request ${url}`);
  });
  const document = await new NotionClient("token", { fetcher, maxPages: 3 }).readPage(pageId);
  assert.equal(calls[1].url.searchParams.get("start_cursor"), null);
  assert.equal(calls[2].url.searchParams.get("start_cursor"), "root-next", "the later root page gets a request before child traversal");
  assert.equal(document.content, "parent\nchild text\nroot after child\nlater root page", "rendering keeps each child beside its parent and tables keep their row text");
  assert.equal(document.metadata.partial, false);
}

async function testNotionReadPageDepthCursorAndCharacterCaps(): Promise<void> {
  const pageId = "12345678-1234-5678-1234-567812345678";
  const childId = "22345678-1234-5678-1234-567812345678";
  const grandchildId = "32345678-1234-5678-1234-567812345678";
  const depthFixture = mockFetcher((url) => {
    if (url.pathname === `/v1/pages/${pageId}`) return json({ id: pageId, title: "Depth" });
    if (url.pathname === `/v1/blocks/${pageId}/children`) return json({ results: [{ id: childId, type: "paragraph", paragraph: { rich_text: [{ plain_text: "one" }] }, has_children: true }] });
    if (url.pathname === `/v1/blocks/${childId}/children`) return json({ results: [{ id: grandchildId, type: "paragraph", paragraph: { rich_text: [{ plain_text: "two" }] }, has_children: true }] });
    throw new Error(`Unexpected request ${url}`);
  });
  const depthLimited = await new NotionClient("token", { fetcher: depthFixture.fetcher, maxDepth: 1 }).readPage(pageId);
  assert.equal(depthLimited.content, "one\ntwo");
  assert.equal(depthLimited.metadata.partial, true, "children beyond maxDepth are disclosed");
  assert.equal(depthFixture.calls.length, 3, "the over-depth child is not requested");

  const cursorFixture = mockFetcher((url) => {
    if (url.pathname === `/v1/pages/${pageId}`) return json({ id: pageId, title: "Cursor" });
    if (url.pathname === `/v1/blocks/${pageId}/children`) return json({ results: [], has_more: true, next_cursor: "repeat" });
    throw new Error(`Unexpected request ${url}`);
  });
  const cursorLimited = await new NotionClient("token", { fetcher: cursorFixture.fetcher }).readPage(pageId);
  assert.equal(cursorLimited.metadata.partial, true, "a repeated pagination cursor is disclosed");
  assert.equal(cursorFixture.calls.length, 3, "the repeated cursor is never requested twice");

  const charFixture = mockFetcher((url) => {
    if (url.pathname === `/v1/pages/${pageId}`) return json({ id: pageId, title: "Chars" });
    if (url.pathname === `/v1/blocks/${pageId}/children`) return json({ results: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "long text" }] } }], has_more: true, next_cursor: "more" });
    throw new Error(`Unexpected request ${url}`);
  });
  const charLimited = await new NotionClient("token", { fetcher: charFixture.fetcher, maxContentChars: 4 }).readPage(pageId);
  assert.equal(charLimited.content, "long\n…[truncated]");
  assert.equal(charLimited.metadata.partial, true, "content truncation and skipped pagination are disclosed");
  assert.equal(charFixture.calls.length, 2, "the character cap stops additional pagination requests");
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

async function testGmailHistoryProfileAndMessageAddedPagination():Promise<void>{
 const {fetcher,calls}=mockFetcher((url,init)=>{
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer history-token');
  if(url.pathname==='/gmail/v1/users/me/profile')return json({emailAddress:'owner@example.test',historyId:'123456'});
  if(url.pathname==='/gmail/v1/users/me/history'){
   assert.equal(url.searchParams.get('startHistoryId'),'123456');assert.equal(url.searchParams.get('historyTypes'),'messageAdded');assert.equal(url.searchParams.get('maxResults'),'20');
   if(url.searchParams.has('pageToken')){assert.equal(url.searchParams.get('pageToken'),'page-two');return json({historyId:'123458',history:[{messagesAdded:[{message:{id:'msg_2'}}]}]});}
   return json({historyId:'123457',nextPageToken:'page-two',history:[{messagesAdded:[{message:{id:'msg_1'}},{message:{id:'msg_1'}}]}]});
  }
  throw new Error(`Unexpected request ${url}`);
 });
 const client=new GoogleClient('history-token',{fetcher});
 assert.deepEqual(await client.getGmailProfile(),{emailAddress:'owner@example.test',historyId:'123456'});
 assert.deepEqual(await client.listGmailHistory('123456'),{historyId:'123457',nextPageToken:'page-two',messageIds:['msg_1']});
 assert.deepEqual(await client.listGmailHistory('123456',{pageToken:'page-two'}),{historyId:'123458',nextPageToken:null,messageIds:['msg_2']});
 assert.equal(calls.length,3);
 let networkCalls=0;const invalid=new GoogleClient('token',{fetcher:(async()=>{networkCalls++;return json({});}) as typeof fetch});
 await assert.rejects(invalid.listGmailHistory('not-a-cursor'),TypeError);assert.equal(networkCalls,0);
 const malformed=new GoogleClient('token',{fetcher:(async()=>json({historyId:'123459',history:[{messagesAdded:[{message:{id:'bad id'}}]}]})) as typeof fetch});
 await assert.rejects(malformed.listGmailHistory('123456'),ProviderApiError);
}

async function testGmailCalendarSearchExposesIncompleteEmptyPages():Promise<void>{
 const {fetcher}=mockFetcher(url=>{
  assert.equal(url.pathname,'/gmail/v1/users/me/messages');
  return json({messages:[],nextPageToken:'page-two'});
 });
 const client=new GoogleClient('token',{fetcher,maxPages:1});
 await assert.rejects(client.listGmailWithCalendarParts('subject:invitation',1),GoogleIncompleteSearchError);
}

async function testGmailDetailReadsAreBoundedOrderedAndStopAfterFailure(): Promise<void> {
  const detailIds: string[] = [];
  const releases = new Map<string, (response: Response) => void>();
  let releaseFirstWave!: () => void;
  let releaseFourth!: () => void;
  let releaseFifth!: () => void;
  const firstWave = new Promise<void>(resolve => { releaseFirstWave = resolve; });
  const fourth = new Promise<void>(resolve => { releaseFourth = resolve; });
  const fifth = new Promise<void>(resolve => { releaseFifth = resolve; });
  const message = (id: string) => json({ id, snippet: `preview ${id}`, payload: { headers: [{ name: "Subject", value: `Subject ${id}` }] } });
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === "/gmail/v1/users/me/messages") return json({ messages: ["m1", "m2", "m3", "m4", "m5"].map(id => ({ id })) });
    const id = url.pathname.split("/").at(-1)!;
    detailIds.push(id);
    if (detailIds.length === 3) releaseFirstWave();
    if (detailIds.length === 4) releaseFourth();
    if (detailIds.length === 5) releaseFifth();
    return new Promise<Response>(resolve => { releases.set(id, resolve); });
  }) as typeof fetch;
  const pending = new GoogleClient("token", { fetcher }).listGmail("all mail", 5);
  await firstWave;
  assert.deepEqual(detailIds, ["m1", "m2", "m3"], "only three message details begin at once");
  releases.get("m3")!(message("m3"));
  await fourth;
  assert.deepEqual(detailIds, ["m1", "m2", "m3", "m4"]);
  releases.get("m1")!(message("m1"));
  await fifth;
  assert.deepEqual(detailIds, ["m1", "m2", "m3", "m4", "m5"]);
  releases.get("m4")!(message("m4"));
  releases.get("m5")!(message("m5"));
  releases.get("m2")!(message("m2"));
  const documents = await pending;
  assert.deepEqual(documents.map(document => document.id), ["gmail:m1", "gmail:m2", "gmail:m3", "gmail:m4", "gmail:m5"], "documents retain Gmail's list order");

  const failedIds: string[] = [];
  const failedReleases = new Map<string, (response: Response) => void>();
  const failed = new GoogleClient("token", { fetcher: (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === "/gmail/v1/users/me/messages") return json({ messages: ["bad", "slow1", "slow2", "queued"].map(id => ({ id })) });
    const id = url.pathname.split("/").at(-1)!;
    failedIds.push(id);
    if (id === "bad") return json({}, 403);
    return new Promise<Response>(resolve => { failedReleases.set(id, resolve); });
  }) as typeof fetch }).listGmail("all mail", 4);
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  assert.deepEqual(failedIds, ["bad", "slow1", "slow2"], "a failed detail read does not start queued messages");
  failedReleases.get("slow1")!(message("slow1"));
  failedReleases.get("slow2")!(message("slow2"));
  await assert.rejects(failed, ProviderApiError);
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

async function testExplicitGmailSpamTrashScope():Promise<void>{
  const queries=["in:anywhere old receipt","in:trash old receipt","-in:spam old receipt","old receipt"];
  const {fetcher,calls}=mockFetcher(()=>json({messages:[]}));
  const client=new GoogleClient("fixture-token",{fetcher});
  for(const query of queries)await client.listGmail(query,8,{});
  assert.deepEqual(calls.map(call=>call.url.searchParams.get("includeSpamTrash")),["true","true",null,null]);
  assert.ok(calls.every(call=>!call.url.searchParams.has("labelIds")));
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

async function testGoogleQuota403IsTransientWithoutExposingProviderBody(): Promise<void> {
  for (const reason of ["dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"]) {
    const quota = new GoogleClient("token", {
      fetcher: (async () => json({ error: { errors: [{ reason, message: "RAW PRIVATE PROVIDER DETAIL" }] } }, 403)) as typeof fetch,
    });
    const error = await expectReject(() => quota.listDrive(), ProviderApiError);
    assert.equal(error.status, 403);
    assert.match(error.message, /rate limit/i);
    assert.ok(!error.message.includes("RAW PRIVATE PROVIDER DETAIL"));
  }
  const denied = new GoogleClient("token", {
    fetcher: (async () => json({ error: { errors: [{ reason: "insufficientPermissions", message: "RAW PRIVATE PROVIDER DETAIL" }] } }, 403)) as typeof fetch,
  });
  const error = await expectReject(() => denied.listDrive(), ProviderApiError);
  assert.match(error.message, /denied access/i);
  assert.ok(!error.message.includes("RAW PRIVATE PROVIDER DETAIL"));
}

async function testNotionDatabaseFallbackReadsAllDataSourcesWithinBound(): Promise<void> {
  const databaseId = "ca14773d-b66b-4bb8-9137-bd744222d701";
  const firstDataSource = "11111111-1111-4111-8111-111111111111";
  const secondDataSource = "22222222-2222-4222-8222-222222222222";
  const { fetcher, calls } = mockFetcher((url, init) => {
    assert.equal(url.origin, "https://api.notion.com");
    assert.equal(new Headers(init.headers).get("notion-version"), "2026-03-11");
    if (url.pathname === `/v1/pages/${databaseId}`) return json({ object: "error" }, 400);
    if (url.pathname === `/v1/databases/${databaseId}`) return json({
      object: "database", id: databaseId, last_edited_time: "2026-10-15T12:00:00.000Z",
      title: [{ plain_text: "Daily Spending" }],
      data_sources: [{ id: firstDataSource, name: "Current" }, { id: secondDataSource, name: "Archive" }],
    });
    if (url.pathname === `/v1/data_sources/${firstDataSource}/query`) {
      assert.equal(init.method, "POST");
      const body = JSON.parse(String(init.body));
      assert.equal(body.page_size, 25);
      if (!body.start_cursor) return json({ results: [databaseRow("row-1", "Coffee", "5.50")], has_more: true, next_cursor: "first-next" });
      assert.equal(body.start_cursor, "first-next");
      return json({ results: [databaseRow("row-2", "Lunch", "12")], has_more: false, next_cursor: null });
    }
    if (url.pathname === `/v1/data_sources/${secondDataSource}/query`) return json({ results: [databaseRow("row-3", "Travel", "30")], has_more: false, next_cursor: null });
    throw new Error(`Unexpected request ${url}`);
  });
  const document = await new NotionClient("notion-secret", { fetcher, maxPages: 4 }).readPage(databaseId);
  assert.equal(document.title, "Daily Spending");
  assert.match(document.content, /Coffee[\s\S]*Amount: 5.5/);
  assert.match(document.content, /Travel[\s\S]*Amount: 30/);
  assert.equal(document.metadata.partial, false);
  assert.deepEqual(document.metadata.dataSourceIds, [firstDataSource, secondDataSource]);
  assert.deepEqual(document.metadata.queriedDataSourceIds, [firstDataSource, secondDataSource]);
  assert.equal(document.metadata.rowCount, 3);
  assert.match(String(document.metadata.coverage), /row properties only/);
  assert.equal(calls.filter(call => call.url.pathname.startsWith("/v1/blocks/")).length, 0, "database fallback must not fetch row page bodies");
}

async function testNotionDatabaseFallbackDisclosesUnqueriedDataSourcesAndKeepsPermissionErrors(): Promise<void> {
  const databaseId = "ca14773d-b66b-4bb8-9137-bd744222d701";
  const firstDataSource = "11111111-1111-4111-8111-111111111111";
  const secondDataSource = "22222222-2222-4222-8222-222222222222";
  const { fetcher, calls } = mockFetcher((url) => {
    if (url.pathname === `/v1/pages/${databaseId}`) return json({}, 400);
    if (url.pathname === `/v1/databases/${databaseId}`) return json({ title: [{ plain_text: "Daily Spending" }], data_sources: [{ id: firstDataSource }, { id: secondDataSource }] });
    if (url.pathname === `/v1/data_sources/${firstDataSource}/query`) return json({ results: [databaseRow("row-1", "Coffee", "5.50")], has_more: true, next_cursor: "next" });
    throw new Error(`Unexpected request ${url}`);
  });
  const limited = await new NotionClient("notion-secret", { fetcher, maxPages: 2 }).readPage(databaseId);
  assert.equal(limited.metadata.partial, true);
  assert.deepEqual(limited.metadata.queriedDataSourceIds, [firstDataSource]);
  assert.equal(calls.some(call => call.url.pathname.includes(secondDataSource)), false);

  let deniedCalls = 0;
  const denied = new NotionClient("notion-secret", { fetcher: (async () => { deniedCalls++; return json({}, 403); }) as typeof fetch });
  const error = await expectReject(() => denied.readPage(databaseId), ProviderApiError);
  assert.equal(error.status, 403);
  assert.equal(deniedCalls, 1, "403 page access must not trigger a database fallback");
}

async function testNotionDatabaseRowsDiscloseOmittedPropertiesAndTruncation(): Promise<void> {
  const databaseId = "ca14773d-b66b-4bb8-9137-bd744222d701";
  const dataSourceId = "11111111-1111-4111-8111-111111111111";
  const rowId = "33333333-3333-4333-8333-333333333333";
  const { fetcher } = mockFetcher((url) => {
    if (url.pathname === `/v1/pages/${databaseId}`) return json({}, 400);
    if (url.pathname === `/v1/databases/${databaseId}`) return json({ title: [{ plain_text: "Daily Spending" }], data_sources: [{ id: dataSourceId }] });
    if (url.pathname === `/v1/data_sources/${dataSourceId}/query`) return json({ results: [{
      object: "page", id: rowId, last_edited_time: "2026-10-15T12:00:00.000Z", properties: {
        Name: { type: "title", title: [{ plain_text: "Bounded row" }] },
        Detail: { type: "rich_text", rich_text: [{ plain_text: "x".repeat(1001) }] },
        Related: { type: "relation", relation: [{ id: "44444444-4444-4444-8444-444444444444" }] },
      },
    }], has_more: false, next_cursor: null });
    throw new Error(`Unexpected request ${url}`);
  });
  const document = await new NotionClient("notion-secret", { fetcher, maxPages: 2 }).readPage(databaseId);
  assert.equal(document.metadata.partial, true);
  assert.match(document.content, new RegExp(`Row ID: ${rowId}`));
  assert.match(document.content, /Last edited: 2026-10-15T12:00:00.000Z/);
  assert.match(document.content, /…\[truncated\]/);
  assert.doesNotMatch(document.content, /Related:/, "unsupported relation values are omitted and disclosed through partial state");
}

function databaseRow(id: string, name: string, amount: string) {
  return { object: "page", id, last_edited_time: "2026-10-15T12:00:00.000Z", properties: {
    Name: { type: "title", title: [{ plain_text: name }] },
    Amount: { type: "number", number: Number(amount) },
    Status: { type: "select", select: { name: "Recorded" } },
  } };
}

async function testOversizedGmailCalendarThreadsStopBeforeMessageReads() {
  for (const size of [9, 24]) {
    const { fetcher, calls } = mockFetcher(url => {
      assert.ok(url.pathname.endsWith('/threads/thread-1'));
      const messages = Array.from({ length: size }, (_, index) => ({ id: `message-${index}`, threadId: 'thread-1' }));
      return json({ id: 'thread-1', messages });
    });
    const client = new GoogleClient('token', { fetcher });
    await assert.rejects(client.getGmailThreadWithCalendarParts('thread-1'), /incomplete or oversized thread/i);
    assert.equal(calls.length, 1);
  }
}

async function testDeepGmailCalendarAttachmentsDiscloseIncompleteInspection() {
  const invitation = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:fixture\r\nEND:VEVENT\r\nEND:VCALENDAR';
  for (const levels of [34, 45]) {
    let payload: Record<string, unknown> = { mimeType: 'text/calendar', body: { data: Buffer.from(invitation).toString('base64url') } };
    for (let depth = 0; depth < levels; depth++) payload = { mimeType: 'multipart/mixed', parts: [payload] };
    const { fetcher } = mockFetcher(url => url.pathname.endsWith('/messages')
      ? json({ messages: [{ id: 'deep-message' }] })
      : json({ id: 'deep-message', payload }));
    const [document] = await new GoogleClient('token', { fetcher }).listGmailWithCalendarParts('subject:fixture', 1);
    assert.equal(document.metadata.calendarPartsIncomplete, true);
    assert.deepEqual(document.metadata.calendarParts, []);
  }
}

await testNotionSearchAndBoundedBlockRead();
await testNotionRejectsInvalidPageIdBeforeNetwork();
await testNotionFetchesRootPaginationBeforeChildrenAndRendersTreeOrder();
await testNotionReadPageDepthCursorAndCharacterCaps();
await testConnectionChecksUseMetadataEndpointsOnly();
await testGmailInboxMetadataAndBase64UrlBody();
await testGmailHistoryProfileAndMessageAddedPagination();
await testGmailCalendarSearchExposesIncompleteEmptyPages();
await testOversizedGmailCalendarThreadsStopBeforeMessageReads();
await testDeepGmailCalendarAttachmentsDiscloseIncompleteInspection();
await testGmailDetailReadsAreBoundedOrderedAndStopAfterFailure();
await testExplicitGmailSpamTrashScope();
await testDriveListAndPlaintextExport();
await testGoogleDocsOnlyAndFixedDriveLink();
await testFriendlyTokenErrorRedirectAndByteLimit();
await testGoogleQuota403IsTransientWithoutExposingProviderBody();
await testNotionDatabaseFallbackReadsAllDataSourcesWithinBound();
await testNotionDatabaseFallbackDisclosesUnqueriedDataSourcesAndKeepsPermissionErrors();
await testNotionDatabaseRowsDiscloseOmittedPropertiesAndTruncation();
console.log("Oron Notion and Google source provider tests passed.");
