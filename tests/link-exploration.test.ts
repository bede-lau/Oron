import assert from "node:assert/strict";
import test from "node:test";
import { exploreSourceLinks } from "../lib/oron/link-exploration.ts";

function reply(body: string, init: ResponseInit = {}) {
  return new Response(body, { status: 200, headers: { "content-type": "text/html" }, ...init });
}

test("fetches independent candidates concurrently while retaining priority, provenance, and trace order", async () => {
  const seeds = ["one", "two", "three"].map((name, index) => ({ url: `https://tokensand.com/${name}`, sourceId: `mail-${index}`, documentId: `doc-${index}` }));
  const resolvers = new Map<string, (response: Response) => void>();
  let started = 0;
  let allStarted!: () => void;
  const allStartedPromise = new Promise<void>((resolve) => { allStarted = resolve; });
  const pending = exploreSourceLinks(seeds, {
    concurrency: 3,
    maxFetches: 12,
    fetcher: async (input) => new Promise<Response>((resolve) => {
      resolvers.set(String(input), resolve);
      if (++started === 3) allStarted();
    }),
  });
  await allStartedPromise;
  assert.equal(resolvers.size, 3, "all independent requests begin before any delayed response resolves");
  for (const name of ["three", "two", "one"]) resolvers.get(`https://tokensand.com/${name}`)!(reply(name));
  const result = await pending;
  assert.deepEqual(result.pages.map((page) => page.url), seeds.map((seed) => seed.url));
  assert.deepEqual(result.pages.map((page) => [page.sourceId, page.documentId]), seeds.map((seed) => [seed.sourceId, seed.documentId]));
  assert.deepEqual(result.trace.filter((entry) => entry.outcome === "fetched").map((entry) => entry.url), seeds.map((seed) => seed.url));
});

test("concurrency one retains serial dispatch", async () => {
  const started: string[] = [];
  const resolvers = new Map<string, (response: Response) => void>();
  const pending = exploreSourceLinks([
    { url: "https://tokensand.com/one", sourceId: "mail" },
    { url: "https://tokensand.com/two", sourceId: "mail" },
  ], {
    concurrency: 1,
    fetcher: async (input) => new Promise<Response>((resolve) => { started.push(String(input)); resolvers.set(String(input), resolve); }),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(started, ["https://tokensand.com/one"]);
  resolvers.get("https://tokensand.com/one")!(reply("123456"));
  while (started.length < 2) await new Promise((resolve) => setTimeout(resolve, 0));
  resolvers.get("https://tokensand.com/two")!(reply("abcdef"));
  const result = await pending;
  assert.equal(result.pages.length, 2);
  await assert.rejects(exploreSourceLinks([], { concurrency: 0 }), /positive integers/);
});

test("concurrent responses reserve the shared total byte budget", async () => {
  const result = await exploreSourceLinks([
    { url: "https://tokensand.com/one", sourceId: "mail" },
    { url: "https://tokensand.com/two", sourceId: "mail" },
  ], {
    concurrency: 2,
    maxPageBytes: 8,
    maxTotalBytes: 10,
    fetcher: async (input) => reply(String(input).endsWith("one") ? "123456" : "abcdef"),
  });
  assert.equal(result.pages.reduce((sum, page) => sum + page.bytes, 0), 10);
  assert.ok(result.pages.every((page) => page.bytes <= 8));
  assert.ok(result.pages.some((page) => page.truncated));
});

test("a small request budget reserves the earliest seed's redirect follow-up before later siblings", async () => {
  const calls: string[] = [];
  const result = await exploreSourceLinks([
    { url: "https://tokensand.com/first", sourceId: "mail", documentId: "first" },
    { url: "https://tokensand.com/later", sourceId: "mail", documentId: "later" },
  ], {
    concurrency: 2,
    maxFetches: 2,
    fetcher: async (input) => {
      const url = String(input); calls.push(url);
      if (url === "https://tokensand.com/first") return new Response(null, { status: 302, headers: { location: "/final" } });
      assert.equal(url, "https://tokensand.com/final");
      return reply("first seed evidence");
    },
  });
  assert.deepEqual(calls, ["https://tokensand.com/first", "https://tokensand.com/final"]);
  assert.equal(result.pages[0].url, "https://tokensand.com/final");
  assert.equal(result.pages[0].sourceId, "mail");
  assert.equal(result.pages[0].documentId, "first");
});

test("a small request budget reserves an earliest seed's complete redirect chain before later siblings", async () => {
  const calls: string[] = [];
  const result = await exploreSourceLinks([
    { url: "https://tokensand.com/first", sourceId: "mail" },
    { url: "https://tokensand.com/later", sourceId: "mail" },
  ], {
    concurrency: 2,
    maxFetches: 3,
    maxRedirects: 2,
    fetcher: async (input) => {
      const url = String(input); calls.push(url);
      if (url === "https://tokensand.com/first") return new Response(null, { status: 302, headers: { location: "/second" } });
      if (url === "https://tokensand.com/second") return new Response(null, { status: 302, headers: { location: "/final" } });
      assert.equal(url, "https://tokensand.com/final");
      return reply("complete earliest evidence");
    },
  });
  assert.deepEqual(calls, ["https://tokensand.com/first", "https://tokensand.com/second", "https://tokensand.com/final"]);
  assert.equal(result.pages[0].url, "https://tokensand.com/final");
});

test("a small request budget reserves GitHub API fallback evidence before later siblings", async () => {
  const repository = "https://github.com/example/challenge";
  const calls: string[] = [];
  const result = await exploreSourceLinks([
    { url: repository, sourceId: "mail", documentId: "repository" },
    { url: "https://tokensand.com/later", sourceId: "mail", documentId: "later" },
  ], {
    concurrency: 2,
    maxFetches: 2,
    fetcher: async (input) => {
      const url = String(input); calls.push(url);
      if (url.startsWith("https://api.github.com/")) return new Response("Rate limited", { status: 403 });
      assert.equal(url, repository);
      return reply("repository fallback evidence");
    },
  });
  assert.deepEqual(calls, ["https://api.github.com/repos/example/challenge/contents", repository]);
  assert.equal(result.pages[0].url, repository);
  assert.equal(result.pages[0].sourceId, "mail");
  assert.equal(result.pages[0].documentId, "repository");
});

test("follows only provenance-bound relevant public links and retains an evidence trace", async () => {
  const requests: string[] = [];
  const pages = new Map<string, Response>([
    ["https://tokensand.com/start?private-tracker=opaque", reply('<a href="/README.md">Readme</a><a href="https://evil.example/architecture">architecture</a><a href="/sale">sale</a>')],
    ["https://tokensand.com/README.md", reply("Event README: use the linked architecture reference.", { headers: { "content-type": "text/markdown" } })],
  ]);
  const result = await exploreSourceLinks([{ url: "https://tokensand.com/start?private-tracker=opaque", sourceId: "gmail", documentId: "mail-1" }], {
    fetcher: async (input) => { const url = String(input); requests.push(url); return pages.get(url) ?? new Response("missing", { status: 404 }); },
  });
  assert.deepEqual(requests, ["https://tokensand.com/start?private-tracker=opaque", "https://tokensand.com/README.md"]);
  assert.equal(result.pages.length, 2); assert.equal(result.pages[1].url, "https://tokensand.com/README.md");
  assert.equal(result.pages[0].sourceId, "gmail"); assert.equal(result.pages[0].documentId, "mail-1");
  assert.equal(result.trace.filter(item => item.outcome === "fetched").length, 2);
  assert.ok(result.trace.every(item => !item.url.includes("private-tracker") && !item.requestedUrl.includes("private-tracker")));
});

test("reads GitHub blob links through raw content while retaining a human citation URL", async () => {
  const calls: string[] = [];
  const result = await exploreSourceLinks([{url: "https://github.com/vast-data/vast-builders-challenge/blob/main/config.example", sourceId: "mail"}], {
    fetcher: async (input) => {
      calls.push(String(input));
      return new Response("COSMOS3_REASON_MODEL=nvidia/cosmos3-reason", {status: 200, headers: {"content-type": "text/plain"}});
    },
  });
  assert.deepEqual(calls, ["https://raw.githubusercontent.com/vast-data/vast-builders-challenge/main/config.example"]);
  assert.equal(result.pages[0].url, "https://github.com/vast-data/vast-builders-challenge/blob/main/config.example");
  assert.equal(result.pages[0].fetchUrl, "https://raw.githubusercontent.com/vast-data/vast-builders-challenge/main/config.example");
  assert.equal(result.pages[0].classification, "config");
});

test('an event-named repository reads its decisive configuration before general files within a small budget',async()=>{
 const repository='https://github.com/example/builders-challenge';
 const files=['ARCHITECTURE_REFERENCE.md','API_GUIDE.md','README.md','config.example','detector.py','video_pipeline.py'];
 const calls:string[]=[];
 const result=await exploreSourceLinks([{url:repository,sourceId:'mail',documentId:'event'}],{
  maxFetches:2,
  fetcher:async input=>{
   const url=String(input);calls.push(url);
   if(url==='https://api.github.com/repos/example/builders-challenge/contents')return Response.json(files.map(name=>({name,type:'file',html_url:repository+'/blob/main/'+name})));
   assert.equal(url,'https://raw.githubusercontent.com/example/builders-challenge/main/config.example');
   return new Response('COSMOS3_REASON_MODEL=nvidia/fixture-reasoner',{headers:{'content-type':'text/plain'}});
  },
 });
 assert.equal(calls.length,2);assert.equal(result.pages[1].url,repository+'/blob/main/config.example');
 assert.match(result.pages[1].content,/nvidia\/fixture-reasoner/);
 assert.equal(result.pages[1].classification,'config');
});

test('GitHub API denial falls back to bounded inert public listing metadata before reading the actual config',async()=>{
 const repo='https://github.com/example/builders-challenge', calls:string[]=[];
 const data={payload:{codeViewRepoRoute:{refInfo:{name:'main'},tree:{items:[{contentType:'file',path:'config.example'},{contentType:'file',path:'README.md'},{contentType:'file',path:'../config.secret'}]}},codeViewLayoutRoute:{repo:{name:'builders-challenge',ownerLogin:'example'}}}};
 const html='<script type="application/json" data-target="react-app.embeddedData">'+JSON.stringify(data)+'</script>'+'x'.repeat(3000);
 const result=await exploreSourceLinks([{url:repo+'?recipient=private-tracker',sourceId:'mail',documentId:'event'}],{maxFetches:3,maxPageBytes:1024,fetcher:async input=>{
  const url=String(input);calls.push(url);
  if(url.startsWith('https://api.github.com/'))return new Response('Rate limit',{status:403});
  if(url===repo)return new Response(html,{headers:{'content-type':'text/html','content-length':String(html.length)}});
  assert.equal(url,'https://raw.githubusercontent.com/example/builders-challenge/main/config.example');
  return new Response('COSMOS3_REASON_MODEL=vendor/event-reason',{headers:{'content-type':'text/plain'}});
 }});
 assert.equal(calls.length,3);assert.equal(result.pages[0].fetchUrl,repo);assert.equal(result.pages[0].truncated,true);
 assert.equal(result.pages[1].url,repo+'/blob/main/config.example');assert.match(result.pages[1].content,/vendor\/event-reason/);
 assert.ok(result.trace.some(entry=>entry.status===403&&entry.outcome==='failed'));
 assert.ok(!calls.some(url=>url.includes('config.secret')));
 assert.ok(!calls.some(url=>url.includes('private-tracker')||url.includes('?')),'public HTML fallback never forwards email tracking queries');
});

test('an exhausted request budget never records or dispatches the HTML fallback',async()=>{let calls=0;const result=await exploreSourceLinks([{url:'https://github.com/example/builders-challenge',sourceId:'mail'}],{maxFetches:1,fetcher:async()=>{calls++;return new Response('Rate limited',{status:403});}});assert.equal(calls,1);assert.equal(result.pages.length,0);assert.equal(result.trace.length,1);assert.match(result.trace[0].fetchUrl!,/^https:\/\/api\.github\.com\//);});
test('public tree listing metadata cannot change the requested branch',async()=>{const calls:string[]=[];const payload={payload:{codeViewRepoRoute:{refInfo:{name:'other'},tree:{items:[{contentType:'file',path:'config.example'}]}},codeViewLayoutRoute:{repo:{name:'challenge',ownerLogin:'example'}}}};await exploreSourceLinks([{url:'https://github.com/example/challenge/tree/main',sourceId:'mail'}],{maxFetches:3,fetcher:async input=>{const url=String(input);calls.push(url);return url.startsWith('https://api.github.com/')?new Response('Rate limited',{status:403}):new Response('<script data-target="react-app.embeddedData">'+JSON.stringify(payload)+'</script>',{headers:{'content-type':'text/html'}});}});assert.equal(calls.length,2);assert.ok(!calls.some(url=>url.startsWith('https://raw.githubusercontent.com/')));});

test("never follows unsafe URLs and represents unavailable public evidence as incomplete coverage", async () => {
  let calls = 0;
  const result = await exploreSourceLinks([
    { url: "http://127.0.0.1/internal", sourceId: "gmail" },
    { url: "https://luma.link/redirect", sourceId: "gmail" },
  ], {
    fetcher: async () => { calls++; return new Response("", { status: 302, headers: { location: "http://127.0.0.1/private" } }); },
  });
  assert.equal(calls, 1); assert.equal(result.pages.length, 0); assert.equal(result.complete, false);
  assert.match(result.coverage.join(" "), /not safe to follow/i);
  assert.equal(result.trace.find(item => item.outcome === "redirect")?.outcome, "redirect");
});

test("enforces page budgets and does not crawl generic links", async () => {
  const requests: string[] = [];
  const result = await exploreSourceLinks([{ url: "https://tokensand.com/config", sourceId: "gmail" }], {
    maxPageBytes: 1_024,
    fetcher: async (input) => { requests.push(String(input)); return reply(`${"x".repeat(2_000)} <a href="/other">ordinary link</a>`); },
  });
  assert.equal(requests.length, 1); assert.equal(result.pages[0].truncated, true); assert.ok(result.pages[0].bytes <= 1_024);
  assert.equal(result.complete, false); assert.match(result.coverage.join(" "), /truncated/i);
});
