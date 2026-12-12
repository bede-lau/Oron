// From site: node --experimental-loader ./tests/node-loader.mjs --test tests/social-watch-transport-differential.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const root=new URL('../',import.meta.url);
const files=['lib/oron/bluesky-watch.ts','lib/oron/mastodon-watch.ts'];
const archived='3f58043fb3d5a821112e5c93c6858e8cce0b3bbe';
const archiveHashes=process.env.ORON_SOCIAL_WATCH_BASE==='1';
const loaded=new Set();

if(archiveHashes){
 const sources=new Map(files.map(path=>[
  fileURLToPath(new URL(path,root)),execFileSync('git',['show',archived+':site/'+path],{cwd:root,encoding:'utf8'}),
 ]));
 registerHooks({load(url,context,next){
  const path=url.startsWith('file:')?fileURLToPath(url):'';
  const source=sources.get(path);
  if(source===undefined)return next(url,context);
  loaded.add(path);
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
  return {format:'module',shortCircuit:true,source:outputText};
 }});
}

if(process.argv.includes('--probe')){
 const {readBlueskyAccount,BlueskyWatchError}=await import('../lib/oron/bluesky-watch.ts');
 const {readMastodonAccount,MastodonWatchError}=await import('../lib/oron/mastodon-watch.ts');
 const did='did:plc:fgxcknpm4lhmzizgyqq73bo6',handle='qa-example.bsky.social';
 const profile={did,handle},mastodon={id:'17',acct:'qa',url:'https://mastodon.social/@qa',locked:false,indexable:true};
 const published='2026-10-29T23:43:19.370Z';
 const feed={feed:[{post:{uri:`at://${did}/app.bsky.feed.post/abc`,author:{did},record:{text:'Fixture text 🟩',createdAt:published}}}]};
 const statuses=[{id:'1',visibility:'public',content:'<p>Fixture &amp; text 🟩</p>',created_at:published}];
 const providers={
  bluesky:{read:fetcher=>readBlueskyAccount(handle,undefined,fetcher,()=>1234),ErrorType:BlueskyWatchError,results:[profile,feed]},
  mastodon:{read:fetcher=>readMastodonAccount('QA',fetcher,()=>1234),ErrorType:MastodonWatchError,results:[{accounts:[mastodon]},mastodon,statuses]},
 };
 const scenarios=[
  'allowed','absent','gone','robots unavailable','robots media','robots denied','crawl delay','invalid delay','too long','deadline',
  'redirect','rate limit','not found','provider failure','wrong media','mixed-case media','large JSON','invalid JSON','double BOM','late refusal',
 ];
 const results={};
 const actualTimeout=AbortSignal.timeout,actualNow=Date.now,actualSetTimeout=globalThis.setTimeout;
 for(const [provider,driver] of Object.entries(providers))for(const scenario of scenarios){
  const calls=[],delays=[],timeouts=[],cancellations=[];
  let now=1_000_000,requests=0,api=0;
  Date.now=()=>now;
  AbortSignal.timeout=duration=>{timeouts.push(duration);return actualTimeout(duration);};
  globalThis.setTimeout=(fn,delay)=>{delays.push(delay);now+=delay;queueMicrotask(fn);};
  const response=(id,body,status=200,media='application/json')=>{
   const bytes=new TextEncoder().encode(body);
   return new Response(new ReadableStream({start(controller){controller.enqueue(bytes);controller.close();},cancel(){cancellations.push(id);}}),{status,headers:{'content-type':media}});
  };
  const fetcher=async(input,init)=>{
   const url=new URL(String(input)),robots=url.pathname==='/robots.txt',id=++requests;
   calls.push({url:url.href,method:init.method,redirect:init.redirect,headers:[...new Headers(init.headers).entries()],hasSignal:init.signal instanceof AbortSignal});
   if(robots){
    let status=200,media='text/plain',text='User-agent: *\nAllow: /';
    if(scenario==='absent')status=404;
    if(scenario==='gone')status=410;
    if(scenario==='robots unavailable')status=503;
    if(scenario==='robots media')media='application/json';
    if(scenario==='robots denied'||scenario==='late refusal'&&api===1)text='User-agent: *\nDisallow: /';
    if(scenario==='crawl delay')text+='\nCrawl-delay: 0.1';
    if(scenario==='invalid delay')text+='\nCrawl-delay: wait';
    if(scenario==='too long')text+='\nCrawl-delay: 11';
    if(scenario==='deadline')now+=30_000;
    return response(id,text,status,media);
   }
   let status=200,media='application/json',text=JSON.stringify(driver.results[api++]);
   if(!text)throw new Error('Unexpected fixture provider request.');
   if(scenario==='redirect')status=302;
   if(scenario==='rate limit')status=429;
   if(scenario==='not found')status=404;
   if(scenario==='provider failure')status=500;
   if(scenario==='wrong media')media='text/html';
   if(scenario==='mixed-case media')media='APPLICATION/JSON; charset=UTF-8';
   if(scenario==='large JSON')text=' '.repeat(750_001);
   if(scenario==='invalid JSON')text='{';
   if(scenario==='double BOM')text='\ufeff\ufeff'+text;
   return response(id,text,status,media);
  };
  try{results[provider+' '+scenario]={result:await driver.read(fetcher),calls,delays,timeouts,cancellations};}
  catch(error){results[provider+' '+scenario]={error:{message:error.message,status:error.status,code:error.code,providerType:error instanceof driver.ErrorType},calls,delays,timeouts,cancellations};}
  finally{Date.now=actualNow;AbortSignal.timeout=actualTimeout;globalThis.setTimeout=actualSetTimeout;}
 }
 if(archiveHashes)assert.deepEqual([...loaded].sort(),files.map(path=>fileURLToPath(new URL(path,root))).sort());
 process.stdout.write(JSON.stringify(results));
}else{
 test('public social watch adapters match pinned results, policy and outbound requests',()=>{
  const run=base=>{
   const env={...process.env,ORON_SOCIAL_WATCH_BASE:String(base)};delete env.OPENAI_API_KEY;
   return JSON.parse(execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','--experimental-loader','./tests/node-loader.mjs',fileURLToPath(import.meta.url),'--probe'],{cwd:root,env,encoding:'utf8'}));
  };
  const pinned=run(1),current=run(0);
  assert.equal(Object.keys(pinned).length,40);
  assert.deepEqual(current,pinned);
  assert.equal(current['bluesky allowed'].calls.length,4);
  assert.equal(current['mastodon allowed'].calls.length,6);
  assert.deepEqual(current['mastodon crawl delay'].delays,[100,100,100]);
  assert.equal(current['bluesky not found'].error.status,404);
  assert.equal(current['mastodon not found'].error.status,503);
  assert.equal(current['bluesky deadline'].calls.length,1);
  assert.equal(current['mastodon deadline'].calls.length,1);
  console.log('40 exact public watch transport, result and failure comparisons');
 });
}
