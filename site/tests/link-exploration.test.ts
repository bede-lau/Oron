import assert from "node:assert/strict";
import test from "node:test";
import { exploreSourceLinks } from "../lib/oron/link-exploration.ts";

function reply(body: string, init: ResponseInit = {}) {
  return new Response(body, { status: 200, headers: { "content-type": "text/html" }, ...init });
}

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
