import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const environment:Data={OPENAI_API_KEY:'primary-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',GENERATION_FALLBACK_API_KEY:'fallback-key',GENERATION_FALLBACK_BASE_URL:'https://fallback.fixture.test/v1',GENERATION_FALLBACK_MODEL:'fixture-model',GENERATION_FALLBACK_USD_PER_MILLION_OUTPUT:'10'};(globalThis as unknown as Data).__oronFailoverEnv=environment;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-failover:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-failover:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-failover:env')return {format:'module',source:'export const env=globalThis.__oronFailoverEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-failover:identity')return {format:'module',source:'export const getChatGPTUser=async()=>({userId:"owner"});',shortCircuit:true};return next(url,context);}});

const {generateWithFailover,classifyFailure,configuredProviders,failoverSettings,providerCooldown,recentReceipts,GenerationFailoverError,FAILOVER_LIMITS,probeFailover}=await import('../lib/oron/generation-failover.ts');
const {ask}=await import('../lib/oron/agent.ts');
const {saveSettings}=await import('../lib/oron/store.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const insert=(id:string,kind:string,data:unknown)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,'owner',kind,JSON.stringify(data));
 return {sqlite,insert};
}
const modelJson=(summary:string)=>({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary,sections:[],sources:[],followUp:null})}]}],usage:{input_tokens:10,output_tokens:5}});
type Call={url:string;auth:string|null;idem:string|null;model:string};
function stubFetch(plan:Record<string,()=>Response|Promise<Response>>,calls:Call[]){
 return (async(url,init)=>{const target=String(url);const headers=new Headers(init?.headers);const body=JSON.parse(String(init?.body));calls.push({url:target,auth:headers.get('authorization'),idem:headers.get('idempotency-key'),model:body.model});const handler=plan[target];if(!handler)throw new TypeError('fetch failed');return handler();}) as typeof fetch;
}
const body={model:'gpt-primary',input:[]};
const base={owner:'owner',body,deadlineMs:20_000,costBudgetUsd:null,maxOutputTokens:1000,idempotencyKey:'turn-1'};

test('failures are classified and only transient ones are retryable; providers come from private environment settings',()=>{
 assert.equal(classifyFailure({status:429}),'rate_limited');assert.equal(classifyFailure({status:503}),'server_error');assert.equal(classifyFailure({status:401}),'auth');assert.equal(classifyFailure({status:400}),'invalid_request');
 assert.equal(classifyFailure({error:Object.assign(new Error('x'),{name:'TimeoutError'})}),'timeout');assert.equal(classifyFailure({error:new TypeError('fetch failed')}),'network');
 assert.deepEqual(configuredProviders({enabled:false,fallbackDataRoutes:['public']}).map(p=>p.id),['openai'],'disabled: primary only');
 const enabled=configuredProviders({enabled:true,fallbackDataRoutes:['public']});
 assert.deepEqual(enabled.map(p=>p.id),['openai','fallback']);assert.deepEqual(enabled[1].dataRoutes,['public']);assert.equal(enabled[1].usdPerMillionOutputTokens,10);
 assert.deepEqual(configuredProviders({enabled:true,fallbackDataRoutes:['public']},{...environment,GENERATION_FALLBACK_BASE_URL:'http://plain.test'} as never).map(p=>p.id),['openai'],'non-https fallback is ignored');
});

test('a transient primary failure fails over once, leaves receipts, sets cooldown and never repeats on auth or invalid requests',async t=>{
 const {sqlite}=fixture(t);
 await saveSettings('owner',{generationFailover:{enabled:true,fallbackDataRoutes:['public']}});
 assert.deepEqual(await failoverSettings('owner'),{enabled:true,fallbackDataRoutes:['public']});
 let calls:Call[]=[];
 const primaryDown=stubFetch({'https://api.openai.com/v1/responses':()=>new Response('busy',{status:503}),'https://fallback.fixture.test/v1/responses':()=>Response.json(modelJson('from fallback'))},calls);
 const result=await generateWithFailover({...base,dataRoute:'public',fetchImpl:primaryDown});
 assert.equal(result.failedOver,true);assert.equal(result.provider.id,'fallback');assert.equal(result.model,'fixture-model');
 assert.deepEqual(calls.map(c=>[c.model,c.auth,c.idem]),[['gpt-primary','Bearer primary-key','turn-1:openai'],['fixture-model','Bearer fallback-key','turn-1:fallback']]);
 assert.deepEqual(result.receipts.map(r=>[r.provider,r.status,r.failure??null]),[['openai','failed','server_error'],['fallback','ok',null]]);
 assert.ok(await providerCooldown('owner','openai'),'primary is cooling down');
 const receipts=await recentReceipts('owner');
 assert.equal(receipts.length,2);assert.ok(receipts.every(r=>!JSON.stringify(r).includes('primary-key')&&!('body' in r)),'receipts carry no prompt or key');
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='event' AND json_extract(data,'$.type')='provider.failover'").get()!.n,1);
 // While the primary cools down, the fallback is used directly.
 calls=[];
 const during=await generateWithFailover({...base,idempotencyKey:'turn-2',dataRoute:'public',fetchImpl:stubFetch({'https://fallback.fixture.test/v1/responses':()=>Response.json(modelJson('ok'))},calls)});
 assert.equal(during.provider.id,'fallback');assert.equal(during.receipts[0].reason,'cooldown');assert.equal(calls.length,1);
 // F02: while the primary cools down it is still the only provider allowed for private data, so it is tried and answers.
 calls=[];
 const privateDuring=await generateWithFailover({...base,idempotencyKey:'turn-2b',dataRoute:'private',fetchImpl:stubFetch({'https://api.openai.com/v1/responses':()=>Response.json(modelJson('primary again'))},calls)});
 assert.equal(privateDuring.provider.id,'openai');assert.equal(calls.length,1,'cooldown never fences the only allowed provider');
 // Private data never travels to a public-only fallback: when the primary is down the failure is reported, not routed around.
 calls=[];
 await assert.rejects(generateWithFailover({...base,idempotencyKey:'turn-3',dataRoute:'private',fetchImpl:stubFetch({},calls)}),(error:unknown)=>error instanceof GenerationFailoverError&&error.receipts.some(r=>r.provider==='fallback'&&r.status==='skipped'&&r.reason==='data_route_not_allowed')&&error.receipts.some(r=>r.provider==='openai'&&r.status==='failed')&&calls.every(c=>c.url.startsWith('https://api.openai.com/')));
 sqlite.prepare("DELETE FROM keys WHERE key LIKE 'provider-cooldown:%'").run();
 // Auth failure on the primary is not transient: the real response is returned and no fallback is tried.
 calls=[];
 const auth=await generateWithFailover({...base,idempotencyKey:'turn-4',dataRoute:'public',fetchImpl:stubFetch({'https://api.openai.com/v1/responses':()=>new Response('{}',{status:401})},calls)});
 assert.equal(auth.response.status,401);assert.equal(auth.failedOver,false);assert.equal(calls.length,1);
 assert.equal(await providerCooldown('owner','openai'),null,'non-transient failures do not cool down');
 // Cost budget: the fallback estimate (1000 tokens at $10/M = $0.01) exceeds a $0.005 budget, so it is skipped.
 calls=[];
 await assert.rejects(generateWithFailover({...base,idempotencyKey:'turn-5',dataRoute:'public',costBudgetUsd:0.005,fetchImpl:stubFetch({'https://api.openai.com/v1/responses':()=>new Response('busy',{status:429})},calls)}),(error:unknown)=>error instanceof GenerationFailoverError&&error.receipts.some(r=>r.failure==='budget')&&calls.length===1);
 sqlite.prepare("DELETE FROM keys WHERE key LIKE 'provider-cooldown:%'").run();
 // Deadline: once the clock has run past the shared deadline the next provider is skipped with a 504.
 let now=0;const clock=()=>now;
 calls=[];
 await assert.rejects(generateWithFailover({...base,idempotencyKey:'turn-6',dataRoute:'public',deadlineMs:5_000,now:clock,fetchImpl:stubFetch({'https://api.openai.com/v1/responses':()=>{now+=4_000;throw Object.assign(new Error('t'),{name:'TimeoutError'});}},calls)}),(error:unknown)=>error instanceof GenerationFailoverError&&error.status===504&&error.receipts.at(-1)?.reason==='deadline');
 assert.equal(FAILOVER_LIMITS.cooldownMs>0,true);
});

test('with failover disabled the chat path is unchanged; enabled, a private turn stays on the primary unless the owner allowed the private route',async t=>{
 const {insert}=fixture(t);
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 insert('note','source',{provider:'note',title:'Budget',content:'Private budget 4800',status:'ready',revision:1});
 let calls:Call[]=[];
 globalThis.fetch=stubFetch({'https://api.openai.com/v1/responses':()=>Response.json(modelJson('hi'))},calls);
 await ask('owner','hello there',false,undefined,'current');
 assert.ok(calls.length>=1&&calls.every(c=>c.url==='https://api.openai.com/v1/responses'&&c.idem===null),'disabled: plain primary requests, no idempotency header');
 await saveSettings('owner',{generationFailover:{enabled:true,fallbackDataRoutes:['public']}});
 calls=[];
 globalThis.fetch=stubFetch({'https://api.openai.com/v1/responses':()=>new Response('busy',{status:503})},calls);
 await assert.rejects(ask('owner','What is my budget from my saved notes?',false,undefined,'current'),/could not answer|try again/i);
 assert.ok(calls.every(c=>c.url.startsWith('https://api.openai.com/')),'private context is never sent to a public-only fallback');
 await saveSettings('owner',{generationFailover:{enabled:true,fallbackDataRoutes:['public','private']}});
 calls=[];
 globalThis.fetch=stubFetch({'https://api.openai.com/v1/responses':()=>new Response('busy',{status:503}),'https://fallback.fixture.test/v1/responses':()=>Response.json(modelJson('fallback answer'))},calls);
 const result=await ask('owner','What is my budget from my saved notes?',false,undefined,'current');
 assert.equal(result.reply.summary,'fallback answer');
 assert.match(result.route.reason,/failover_fallback/);
 assert.ok(calls.some(c=>c.url.startsWith('https://fallback.fixture.test/')));
});


test('a slow primary reserves a timeout window for the backup and revocation stops a queued backup',async t=>{
 const {sqlite}=fixture(t);await saveSettings('owner',{generationFailover:{enabled:true,fallbackDataRoutes:['public']}});
 let now=Date.now(),attempts=0;
 const windows:number[]=[];
 const timeout=t.mock.method(AbortSignal,'timeout',(ms:number)=>{
  windows.push(ms);
  const controller=new AbortController();
  if(windows.length===1)queueMicrotask(()=>{
   now+=ms;
   controller.abort(new DOMException('Primary timed out','TimeoutError'));
  });
  return controller.signal;
 });
 const result=await generateWithFailover({...base,deadlineMs:6500,now:()=>now,dataRoute:'public',fetchImpl:async(_url,init)=>{
  attempts++;
  if(attempts===1)return await new Promise<Response>((_,reject)=>init?.signal?.addEventListener('abort',()=>reject(init.signal?.reason),{once:true}));
  return Response.json(modelJson('backup'));
 }});
 timeout.mock.restore();
 assert.equal(result.failedOver,true);assert.equal(result.receipts[0].failure,'timeout');assert.equal(attempts,2);
 assert.deepEqual(windows,[3250,3250],'the backup receives the remainder of the shared deadline');
 sqlite.prepare("DELETE FROM keys WHERE key LIKE 'provider-cooldown:%'").run();attempts=0;
 await assert.rejects(generateWithFailover({...base,dataRoute:'public',fetchImpl:(async()=>{attempts++;await saveSettings('owner',{generationFailover:{enabled:false,fallbackDataRoutes:['public']}});return new Response('busy',{status:503});}) as typeof fetch}));
 assert.equal(attempts,1,'permission is rechecked before dispatching a backup');
});

test('response buffers are bounded and error responses remain readable',async t=>{
 fixture(t);await saveSettings('owner',{generationFailover:{enabled:false,fallbackDataRoutes:['public']}});
 const result=await generateWithFailover({...base,dataRoute:'public',fetchImpl:(async()=>Response.json({error:{code:'auth'}},{status:401})) as typeof fetch});
 assert.equal(((await result.response.json()) as Data).error.code,'auth');
 await assert.rejects(generateWithFailover({...base,dataRoute:'public',fetchImpl:(async()=>new Response('x'.repeat(2_000_001))) as typeof fetch}),GenerationFailoverError);
});


test('primary key reuse is confined to the exact OpenAI endpoint',()=>{
 const baseEnv={...environment,GENERATION_FALLBACK_API_KEY:'',GENERATION_FALLBACK_USE_PRIMARY_KEY:'true',GENERATION_FALLBACK_BASE_URL:'https://api.openai.com/v1'};
 const prefs={enabled:true,fallbackDataRoutes:['public'] as const};
 assert.equal(configuredProviders({...prefs,fallbackDataRoutes:['public']},baseEnv as never)[1]?.apiKey,'primary-key');
 for(const url of ['https://other.example/v1','https://api.openai.com/v1/other','https://user@api.openai.com/v1','https://api.openai.com/v1?copy=1'])assert.equal(configuredProviders({...prefs,fallbackDataRoutes:['public']},{...baseEnv,GENERATION_FALLBACK_BASE_URL:url} as never).length,1);
});

test('fixed synthetic probes exercise fallback without changing normal cooldowns',async t=>{
 const {sqlite}=fixture(t);await saveSettings('owner',{generationFailover:{enabled:true,fallbackDataRoutes:['public']}});
 globalThis.fetch=(async(url,init)=>{assert.equal(String(url),'https://fallback.fixture.test/v1/responses');const payload=JSON.parse(String(init?.body));assert.equal(payload.store,false);assert.equal(payload.max_output_tokens,128);return Response.json({output:[{type:'message',content:[{type:'output_text',text:'ORON_FAILOVER_CHECK'}]}]});}) as typeof fetch;
 const result=await probeFailover('owner','server_error');assert.equal(result.ok,true);assert.equal(result.failedOver,true);assert.equal(result.receipts[0].httpStatus,503);assert.equal(await providerCooldown('owner','openai'),null);
 await assert.rejects(probeFailover('owner','server_error'),/Wait a few seconds/);
 sqlite.prepare("DELETE FROM keys WHERE key='failover-probe:owner'").run();
 const auth=await probeFailover('owner','auth');assert.equal(auth.ok,true);assert.equal(auth.failedOver,false);assert.equal(auth.status,401);
 await assert.rejects(probeFailover('owner','arbitrary'),/Choose a supported failover check/);
});
