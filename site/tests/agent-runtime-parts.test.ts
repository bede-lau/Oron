// The Site caller against the real runtime web handler: fixture only (disposable SQLite, stubbed OpenAI, synthetic bytes).
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerHooks} from 'node:module';

const secret='runtime-fixture-signing-secret-32-bytes';
const environment:Record<string,string>={ORON_AGENT_RUNTIME_URL:'https://runtime.example.com',ORON_AGENT_RUNTIME_SECRET:secret};
(globalThis as Record<string,unknown>).__oronRuntimePartsEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-runtime-parts:env',shortCircuit:true};
  if(specifier.startsWith('./')&&!/\.(ts|mjs)$/.test(specifier)&&context.parentURL?.includes('/lib/oron/'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-runtime-parts:env')return {format:'module',shortCircuit:true,source:'export const env=globalThis.__oronRuntimePartsEnv;'};
  return next(url,context);
 },
});
const {fetchOpenAI}=await import('../lib/oron/openai-runtime-fetch.ts');
const {createWebRuntime}=await import('../../agent-runtime-service/web-runtime.mjs');
const {durableStore,schema}=await import('../../agent-runtime-service/durable-store.mjs');
const {transferKey,transferSeal}=await import('../../agent-runtime-service/transfer-seal.mjs');
const {openFixtureSql}=await import('../../agent-runtime-service/vercel/lib/fixture-sql.mjs');

test('a relay request above one Vercel request reaches OpenAI unchanged through signed parts, only when the setting is on',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'oron-site-parts-'));
 const original=globalThis.fetch;
 t.after(()=>{globalThis.fetch=original;rmSync(directory,{recursive:true,force:true});});
 const sql=await openFixtureSql({path:join(directory,'store.sqlite')});
 for(const statement of schema)await sql.execute(statement,[]);
 const provider:Array<{url:string;body:string;key:string|null}>=[];
 const runtime=createWebRuntime({secret,openAIKey:'runtime-fixture-key',website:async()=>({}),store:durableStore(sql,Date.now,transferSeal(transferKey('k'.repeat(43)))),
  request:(async(url:RequestInfo|URL,init?:RequestInit)=>{provider.push({url:String(url),body:String(init?.body),key:new Headers(init?.headers).get('authorization')});return Response.json({id:'resp_fixture'});}) as typeof fetch});
 const hops:Array<{path:string;bytes:number}>=[];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input));
  assert.equal(url.origin,'https://runtime.example.com');
  assert.equal(new Headers(init?.headers).get('authorization'),null);
  const body=init?.body as string|Uint8Array;
  hops.push({path:url.pathname,bytes:typeof body==='string'?Buffer.byteLength(body):body.byteLength});
  return runtime(new Request(url,{method:'POST',headers:init?.headers,body:body as BodyInit}));
 }) as typeof fetch;
 const send=(body:string)=>fetchOpenAI('https://api.openai.com/v1/responses',{method:'POST',body,
  headers:{Authorization:'Bearer site-key-never-forwarded','Content-Type':'application/json'}});
 const small=JSON.stringify({model:'fixture',input:'short'});
 const large=JSON.stringify({model:'fixture',input:'A'.repeat(9*1024*1024)}); // about a full set of chat attachments as base64

 assert.equal((await send(large)).status,200);                    // default: one request, as on Railway
 assert.deepEqual(hops.map(hop=>hop.path),['/v1/openai']);
 hops.length=0;environment.ORON_AGENT_RUNTIME_TRANSFER='parts';
 t.after(()=>{delete environment.ORON_AGENT_RUNTIME_TRANSFER;});
 assert.equal((await send(small)).status,200);                    // small requests are unchanged
 assert.deepEqual(hops.map(hop=>hop.path),['/v1/openai']);
 hops.length=0;
 const response=await send(large);
 assert.deepEqual([response.status,await response.json()],[200,{id:'resp_fixture'}]);
 assert.equal(hops.length,5);
 assert.ok(hops.slice(0,4).every((hop,index)=>new RegExp(`^/v1/openai/parts/[a-f0-9-]{36}/${index}$`).test(hop.path)&&hop.bytes<=3*1024*1024));
 assert.match(hops[4].path,/^\/v1\/openai\/commit\/[a-f0-9-]{36}$/);
 assert.ok(hops.every(hop=>hop.bytes<4_500_000));
 assert.deepEqual(provider.map(call=>[call.url,call.key,call.body.length]),Array(3).fill(null).map((_,index)=>['https://api.openai.com/v1/responses','Bearer runtime-fixture-key',(index===1?small:large).length]));
 assert.equal(provider[2].body,large);
 await assert.rejects(send(JSON.stringify({input:'A'.repeat(16*1024*1024)})),/size limit/);
 assert.equal(provider.length,3);
});
