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
 hops.length=0;Object.assign(environment,{ORON_AGENT_RUNTIME_TRANSFER:'parts',ORON_AGENT_RUNTIME_HOST:'vercel',ORON_AGENT_RUNTIME_VERCEL_ORIGIN:'https://runtime.example.com'});
 t.after(()=>{for(const name of ['ORON_AGENT_RUNTIME_TRANSFER','ORON_AGENT_RUNTIME_HOST','ORON_AGENT_RUNTIME_VERCEL_ORIGIN'])delete environment[name];});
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

test('the runtime destination is approved before anything is signed: wrong origin, cutover and rollback',async t=>{
 const original=globalThis.fetch,saved={...environment};
 const sent:Array<{origin:string;path:string;signature:string|null;body:string}>=[];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input));
  sent.push({origin:url.origin,path:url.pathname,signature:new Headers(init?.headers).get('x-oron-signature'),body:String(init?.body)});
  return Response.json({id:'resp_fixture'});
 }) as typeof fetch;
 const set=(values:Record<string,string|undefined>)=>{for(const [name,value] of Object.entries(values)){if(value===undefined)delete environment[name];else environment[name]=value;}};
 t.after(()=>{globalThis.fetch=original;for(const name of Object.keys(environment))delete environment[name];Object.assign(environment,saved);});
 const privateText='owner private text '+crypto.randomUUID();
 const send=()=>fetchOpenAI('https://api.openai.com/v1/responses',{method:'POST',body:JSON.stringify({model:'fixture',input:privateText}),headers:{'Content-Type':'application/json'}});
 const railway='https://oron-agent-runtime.up.railway.app',vercel='https://oron-agent-runtime.vercel.app',custom='https://runtime.oron.example';
 const railwaySecret='railway-fixture-signing-secret-32-bytes',vercelSecret='vercel-fixture-signing-secret-32-bytes!';
 const refused=async(pattern:RegExp)=>{const before=sent.length;await assert.rejects(send(),pattern);assert.equal(sent.length,before,'nothing was signed or sent');};
 const delivered=async(origin:string)=>{const before=sent.length;assert.equal((await send()).status,200);assert.equal(sent.length,before+1);assert.equal(sent.at(-1)!.origin,origin);assert.match(sent.at(-1)!.signature??'',/^[a-f0-9]{64}$/);};

 // Direct Railway, as today: no new setting is needed.
 set({ORON_AGENT_RUNTIME_URL:railway,ORON_AGENT_RUNTIME_SECRET:railwaySecret,ORON_AGENT_RUNTIME_HOST:undefined,ORON_AGENT_RUNTIME_VERCEL_ORIGIN:undefined,ORON_AGENT_RUNTIME_TRANSFER:undefined});
 await delivered(railway);
 set({ORON_AGENT_RUNTIME_URL:'https://runtime.example.com'});await delivered('https://runtime.example.com'); // an existing custom host keeps working
 // Parts are a Vercel-only path.
 set({ORON_AGENT_RUNTIME_URL:railway,ORON_AGENT_RUNTIME_TRANSFER:'parts'});await refused(/Part transfer needs the Vercel agent runtime/);
 set({ORON_AGENT_RUNTIME_TRANSFER:undefined});

 // Half-applied cutover: the URL moved to Vercel but the mode was not set.
 set({ORON_AGENT_RUNTIME_URL:vercel});await refused(/Vercel mode is not set/);
 set({ORON_AGENT_RUNTIME_URL:custom,ORON_AGENT_RUNTIME_VERCEL_ORIGIN:custom});await refused(/Vercel mode is not set/);
 // Half-applied cutover: the mode was set but the URL still names Railway, or no origin was approved.
 set({ORON_AGENT_RUNTIME_URL:railway,ORON_AGENT_RUNTIME_HOST:'vercel',ORON_AGENT_RUNTIME_VERCEL_ORIGIN:vercel});await refused(/not the approved Vercel origin/);
 set({ORON_AGENT_RUNTIME_URL:vercel,ORON_AGENT_RUNTIME_VERCEL_ORIGIN:undefined});await refused(/not the approved Vercel origin/);
 // Wrong origins in Vercel mode: another deployment, a look-alike, a Railway host approved by mistake, a path or port.
 set({ORON_AGENT_RUNTIME_VERCEL_ORIGIN:vercel});
 for(const wrong of ['https://oron-agent-runtime-git-preview.vercel.app','https://oron-agent-runtime.vercel.app.evil.example','https://evil.example']){set({ORON_AGENT_RUNTIME_URL:wrong});await refused(/not the approved Vercel origin/);}
 set({ORON_AGENT_RUNTIME_URL:railway,ORON_AGENT_RUNTIME_VERCEL_ORIGIN:railway});await refused(/Invalid approved Vercel runtime origin/);
 for(const invalid of [vercel+'/',vercel+':8443',vercel+'/v1','http://oron-agent-runtime.vercel.app','vercel']){set({ORON_AGENT_RUNTIME_URL:vercel,ORON_AGENT_RUNTIME_VERCEL_ORIGIN:invalid});await refused(/Invalid approved Vercel runtime origin/);}
 set({ORON_AGENT_RUNTIME_VERCEL_ORIGIN:vercel,ORON_AGENT_RUNTIME_HOST:'railway'});await refused(/Unknown agent runtime host/);

 // Complete cutover, then complete rollback.
 set({ORON_AGENT_RUNTIME_URL:vercel,ORON_AGENT_RUNTIME_SECRET:vercelSecret,ORON_AGENT_RUNTIME_HOST:'vercel',ORON_AGENT_RUNTIME_VERCEL_ORIGIN:vercel,ORON_AGENT_RUNTIME_TRANSFER:'parts'});
 await delivered(vercel);
 // Half-applied rollback: the URL went back to Railway while Vercel mode stayed.
 set({ORON_AGENT_RUNTIME_URL:railway});await refused(/not the approved Vercel origin/);
 set({ORON_AGENT_RUNTIME_HOST:undefined});await refused(/Part transfer needs the Vercel agent runtime/);
 set({ORON_AGENT_RUNTIME_TRANSFER:undefined,ORON_AGENT_RUNTIME_SECRET:railwaySecret});
 await delivered(railway); // the approved Vercel origin may stay declared after a rollback

 // Only the two approved destinations ever received a signed request, and no refusal carried the text anywhere.
 assert.deepEqual([...new Set(sent.map(call=>call.origin))].sort(),['https://runtime.example.com',railway,vercel].sort());
 assert.equal(sent.filter(call=>call.body.includes(privateText)).length,sent.length);
 // The signatures differ per runtime: a request captured for one secret does not verify under the other.
 assert.notEqual(sent[0].signature,sent.at(-2)!.signature);
});
