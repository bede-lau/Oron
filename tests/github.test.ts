import assert from "node:assert/strict";
import { GitHubApiError, GitHubAuthRequiredError, GitHubClient, validateRepo } from "../lib/oron/github.ts";

type Call = { url: URL; init: RequestInit };

function mockFetcher(
  handler: (url: URL, init: RequestInit, calls: Call[]) => Response | Promise<Response>,
): { fetcher: typeof fetch; calls: Call[] } {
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

async function testPublicRepositoryUsesPinnedReadAndNoCredential(): Promise<void> {
  const commitSha = "0123456789abcdef0123456789abcdef01234567";
  const { fetcher, calls } = mockFetcher((url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(new Headers(init.headers).has("authorization"), false);
    if (url.pathname === "/repos/example/project") {
      return json({ default_branch: "main", description: "A public repo", private: false, updated_at: "2026-01-01T00:00:00Z" });
    }
    if (url.pathname === `/repos/example/project/commits/main`) return json({ sha: commitSha });
    if (url.pathname === "/repos/example/project/contents/README.md") {
      assert.equal(url.searchParams.get("ref"), commitSha);
      assert.match(new Headers(init.headers).get("accept") ?? "", /github\.raw/);
      return new Response("# Hello\n\nPublic text", { headers: { "content-type": "text/plain; charset=utf-8", etag: '"readme-v1"' } });
    }
    throw new Error(`Unexpected request ${url}`);
  });

  const document = await new GitHubClient({ fetcher }).readRepository("example/project");
  assert.equal(document.title, "example/project");
  assert.match(document.content, /A public repo[\s\S]*# Hello/);
  assert.equal(document.metadata.commit, commitSha);
  assert.equal(document.metadata.defaultBranch, "main");
  assert.equal(document.url, "https://github.com/example/project");
  assert.equal(calls.length, 3);
}

async function testFileCitationPinsCommitAndValidatesPath(): Promise<void> {
  const commitSha = "abcdef0123456789abcdef0123456789abcdef01";
  const { fetcher, calls } = mockFetcher((url) => {
    if (url.pathname === "/repos/example/project") return json({ default_branch: "main" });
    if (url.pathname === "/repos/example/project/commits/main") return json({ sha: commitSha });
    if (url.pathname === "/repos/example/project/contents/src/hello%20world.ts") {
      assert.equal(url.searchParams.get("ref"), commitSha);
      return new Response("export const hello = 'world';", { headers: { "content-type": "text/plain" } });
    }
    throw new Error(`Unexpected request ${url}`);
  });
  const client = new GitHubClient({ fetcher });
  const doc = await client.readFile("example/project", "src/hello world.ts");
  assert.equal(doc.metadata.commit, commitSha);
  assert.equal(doc.url, `https://github.com/example/project/blob/${commitSha}/src/hello%20world.ts`);
  assert.equal(doc.content, "export const hello = 'world';");
  assert.equal(calls.length, 3);
  await expectReject(() => client.readFile("example/project", "../secret"), TypeError);
  assert.equal(calls.length, 3, "invalid paths must be rejected before network access");
}

async function testRepoValidationAndFixedHost(): Promise<void> {
  assert.deepEqual(validateRepo("octo-cat/my_repo"), {
    owner: "octo-cat",
    name: "my_repo",
    fullName: "octo-cat/my_repo",
  });
  for (const bad of ["https://github.com/a/b", "a/b/c", "../b", "a/..", "a/b.git", "a/%2e%2e"]) {
    assert.throws(() => validateRepo(bad), TypeError, `reject ${bad}`);
  }
  let calls = 0;
  const client = new GitHubClient({ fetcher: (async () => { calls++; return json({}); }) as typeof fetch });
  const forged = new URL("https://evil.example/path");
  const internal = (client as unknown as {getText:(url:URL,accept:string)=>Promise<unknown>}).getText.bind(client) as (url: URL, accept: string) => Promise<unknown>;
  await expectReject(() => internal(forged, "application/json"), TypeError);
  assert.equal(calls, 0);
}

async function testConnectionCheckDoesNotReadUserProfile(): Promise<void> {
  let calls = 0;
  const client = new GitHubClient({ token: "token-for-tests-only", fetcher: (async (input, init) => {
    calls++;
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(url.pathname, "/user");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer token-for-tests-only");
    return json({ login: "example" });
  }) as typeof fetch });
  await client.checkConnection();
  assert.equal(calls, 1);
}

async function testIssuesExcludePullRequestsAndBoundPageSize(): Promise<void> {
  const { fetcher, calls } = mockFetcher((url) => {
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(url.searchParams.get("per_page"), "20");
    return json([
      { number: 7, title: "Bug", body: "Fix it", state: "open", updated_at: "2026-01-01T00:00:00Z" },
      { number: 8, title: "PR masquerading as issue", pull_request: { url: "hidden" } },
    ]);
  });
  const docs = await new GitHubClient({ fetcher }).listIssues("example/project");
  assert.equal(calls.length, 1);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].id, "github:example/project:issue:7");
  assert.equal(docs[0].url, "https://github.com/example/project/issues/7");
}

async function testPrivateAccessBearerAndCodeSearchAuthGate(): Promise<void> {
  const token = "ghp-dummy-token";
  const { fetcher, calls } = mockFetcher((url, init) => {
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${token}`);
    if (url.pathname === "/search/code") {
      assert.match(url.searchParams.get("q") ?? "", /repo:example\/private/);
      return json({ items: [{ name: "secret.ts", path: "src/secret.ts", sha: "blob-sha", html_url: "https://github.com/example/private/blob/main/src/secret.ts", text_matches: [{ fragment: "private code" }] }] });
    }
    throw new Error(`Unexpected request ${url}`);
  });
  const anonymous = new GitHubClient({ fetcher });
  await expectReject(() => anonymous.searchInRepository("example/private", "token"), GitHubAuthRequiredError);
  assert.equal(calls.length, 0);

  const client = new GitHubClient({ token, fetcher });
  await expectReject(() => client.searchInRepository("example/private", "token OR repo:other/private"), TypeError);
  assert.equal(calls.length, 0);
  const docs = await client.searchInRepository("example/private", "token");
  assert.equal(docs.length, 1);
  assert.equal(docs[0].content, "private code");
  assert.equal(docs[0].metadata.defaultBranchOnly, true);
}

async function testETagConditionalCacheAnd304(): Promise<void> {
  const entries = new Map<string, { etag: string; body: string }>();
  const cache = {
    async get(key: string) { return entries.get(key) ?? null; },
    async set(key: string, etag: string, body: string) { entries.set(key, { etag, body }); },
  };
  let calls = 0;
  const { fetcher } = mockFetcher((_url, init) => {
    calls++;
    if (calls === 1) return json({ full_name: "example/project" }, 200, { etag: '"repo-v1"' });
    assert.equal(new Headers(init.headers).get("if-none-match"), '"repo-v1"');
    return new Response(null, { status: 304 });
  });
  const client = new GitHubClient({ fetcher, cache });
  assert.deepEqual(await (client as unknown as {getJson:(url:URL)=>Promise<unknown>}).getJson(new URL("https://api.github.com/repos/example/project")), { full_name: "example/project" });
  assert.deepEqual(await (client as unknown as {getJson:(url:URL)=>Promise<unknown>}).getJson(new URL("https://api.github.com/repos/example/project")), { full_name: "example/project" });
  assert.equal(calls, 2);
}

async function testRateLimitAndRedirectAreExplicitFailures(): Promise<void> {
  const limited = new GitHubClient({
    fetcher: (async () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 37) } })) as typeof fetch,
  });
  const error = await expectReject(() => limited.listIssues("example/project"), GitHubApiError);
  assert.equal(error.status, 403);
  assert.equal(error.retryAfterSeconds, 37);

  const redirect = new GitHubClient({
    fetcher: (async () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } })) as typeof fetch,
  });
  await expectReject(() => redirect.listIssues("example/project"), GitHubApiError);
}

async function testResponseAndFileContentBounds(): Promise<void> {
  const oversized = new GitHubClient({
    fetcher: (async () => new Response("x".repeat(2048), { headers: { "content-type": "text/plain" } })) as typeof fetch,
    maxResponseBytes: 1024,
  });
  const error = await expectReject(() => oversized.readFile("example/project", "README.md", "0123456789abcdef0123456789abcdef01234567"), GitHubApiError);
  assert.equal(error.message, "GitHub response exceeded the configured size limit.");

  const commitSha = "0123456789abcdef0123456789abcdef01234567";
  const bounded = new GitHubClient({
    fetcher: (async () => new Response("0123456789", { headers: { "content-type": "text/plain" } })) as typeof fetch,
    maxFileChars: 5,
  });
  const doc = await bounded.readFile("example/project", "README.md", commitSha);
  assert.equal(doc.content, "01234\n…[truncated]");
  assert.equal(doc.metadata.truncated, true);
}

await testPublicRepositoryUsesPinnedReadAndNoCredential();
await testFileCitationPinsCommitAndValidatesPath();
await testRepoValidationAndFixedHost();
await testConnectionCheckDoesNotReadUserProfile();
await testIssuesExcludePullRequestsAndBoundPageSize();
await testPrivateAccessBearerAndCodeSearchAuthGate();
await testETagConditionalCacheAnd304();
await testRateLimitAndRedirectAreExplicitFailures();
await testResponseAndFileContentBounds();
console.log("Oron GitHub connector tests passed.");
