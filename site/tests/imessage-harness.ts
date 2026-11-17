import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import type {Data} from '../lib/oron/store';

/**
 * Isolated Oron runtime for the iMessage matrix: the production route, ingress module, turn ledger, agent, actions and
 * conversation store run unmodified on an in-memory D1-shaped database. Only the network edge is replaced: model calls
 * are answered from scripted fixtures, Google is read-only, and any other host fails the test. The Photon provider is a
 * scripted transport driving the real bridge core. All owners, numbers and messages are synthetic.
 */
export const SECRET='synthetic-bridge-secret-0123456789abcdef',PROJECT='synthetic-project-1';
export const LINE='+15550100001',ALICE='+15550100002',BOB='+15550100003',STRANGER='+15550100009';
export const environment:Data={OPENAI_API_KEY:'imessage-matrix-key',TOKEN_ENCRYPTION_KEY:btoa('i'.repeat(32)),SITE_ORIGIN:'https://oron.example',IMESSAGE_BRIDGE_SECRET:SECRET,IMESSAGE_PROJECT_ID:PROJECT};
(globalThis as unknown as Data).__oronIMessageEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-imessage:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-imessage:identity',shortCircuit:true};
  if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};
  if(specifier.startsWith('./')&&!/\.[a-z0-9]+$/i.test(specifier)&&!context.parentURL?.includes('/node_modules/'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-imessage:env')return {format:'module',source:'export const env=globalThis.__oronIMessageEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};
  if(url==='oron-imessage:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 },
});
const route=await import('../app/api/[...path]/route.ts');
export const POST=route.POST as unknown as (request:Request,context:{params:Promise<{path:string[]}>})=>Promise<Response>;
export const imessage=await import('../lib/oron/imessage.ts');
export const {seal}=await import('../lib/oron/store.ts');
export const {ownerActions}=await import('../lib/oron/actions.ts');
export const {conversationStore}=await import('../lib/oron/conversations.ts');
export const {TURN_LIMITS}=await import('../lib/oron/turns.ts');
// The bridge is plain ESM; its inferred JS types are too narrow for the fixtures, so it is used untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const bridgeCore:any=await import('../../imessage-bridge/core.mjs');

type Statement={sql:string;values:SQLInputValue[];bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void};
export type ProviderSend={sender:string;text:string};
export const text=(summary:string)=>({summary,sections:[],sources:[],followUp:null});

export function runtimeFixture(context:Context){
 const sqlite=new DatabaseSync(':memory:');context.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);');
 const run=(sql:string,values:SQLInputValue[])=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}});
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({sql,values,bind:(...bound)=>prepare(sql,bound),first:async()=>(sqlite.prepare(sql).get(...values) as Data|undefined)??null,all:async()=>({results:sqlite.prepare(sql).all(...values) as Data[]}),run:async()=>run(sql,values)});
 environment.DB={prepare,batch:async(items:Statement[])=>{sqlite.exec('BEGIN');try{const results=items.map(item=>run(item.sql,item.values));sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 environment.IMESSAGE_BRIDGE_SECRET=SECRET;environment.IMESSAGE_PROJECT_ID=PROJECT;

 // --- model and network edge ---
 const original=globalThis.fetch;context.after(()=>{globalThis.fetch=original;});
 const models:string[]=[],external:{host:string;method:string}[]=[];
 const decisions:{name:string;arguments:Data}[]=[],webResults:Data[]=[],selections:Data[]=[];
 let synthesis:(raw:string)=>Data=()=>text('Checked');
 let modelGate:Promise<void>|null=null,modelFailures=0;
 const state={siteDown:0,siteLoseResponse:0,siteRequests:0,siteStatuses:[] as number[],tamper:null as null|((request:Request)=>Request|Promise<Request>)};
 const out=(value:Data|string)=>Response.json({output:[{type:'message',content:[{type:'output_text',text:typeof value==='string'?value:JSON.stringify(value)}]}],usage:{input_tokens:10,output_tokens:10}});
 const modelFetch=async(init?:RequestInit)=>{
  const raw=String(init?.body),body=JSON.parse(raw) as Data;models.push(raw);
  if(modelGate)await modelGate;
  if(modelFailures>0){modelFailures--;return new Response('{}',{status:503});}
  if(body.tools?.some((tool:Data)=>tool.type==='web_search')){
   const result=webResults.shift();assert.ok(result,'each public search needs a scripted result');
   return Response.json(result);
  }
  if(body.text?.format?.name==='calendar_venue_resolution'){
   const sources=JSON.parse(body.input).sources as {context:string;name?:string;address?:string}[];
   const addressClaims=sources.flatMap((source,sourceIndex)=>{const match=source.context.match(/^(.+?): (.+?)\. Official visit page\./);return source.name&&source.address?[{sourceIndex,name:source.name,address:source.address}]:match?[{sourceIndex,name:match[1],address:match[2]}]:[];});
   const selection=selections.shift();assert.ok(selection,'each venue resolution needs a scripted selection');
   return out({addressClaims,...selection});
  }
  if(body.text?.format?.name==='personal_memory_facts')return out('{"facts":[]}');
  if(body.tool_choice?.name==='classify_action_turn')return Response.json({output:[{type:'function_call',name:'classify_action_turn',call_id:'c',arguments:JSON.stringify({intent:'none',kind:null})}]});
  if(Array.isArray(body.tools)&&body.tools.some((tool:Data)=>tool.name==='reply_directly')){
   const decision=decisions.shift();assert.ok(decision,'each router call needs a scripted decision');
   return Response.json({output:[{type:'function_call',name:decision.name,call_id:'r',arguments:JSON.stringify(decision.arguments)}],usage:{input_tokens:10,output_tokens:10}});
  }
  return out(synthesis(raw));
 };
 const baseUrl='https://oron.example';
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(input instanceof Request?input.url:String(input)),method=init?.method||'GET';
  if(url.origin===baseUrl&&url.pathname.startsWith('/api/imessage/')){
   // The bridge's signed request reaches the production route handler byte for byte.
   state.siteRequests++;
   if(state.siteDown>0){state.siteDown--;state.siteStatuses.push(503);return new Response('{}',{status:503});}
   let request=new Request(url,{method,headers:init?.headers,body:init?.body as BodyInit});
   if(state.tamper)request=await state.tamper(request);
   const response=await POST(request,{params:Promise.resolve({path:url.pathname.split('/').slice(2)})});
   state.siteStatuses.push(response.status);
   if(state.siteLoseResponse>0){state.siteLoseResponse--;throw new TypeError('fetch failed');}
   return response;
  }
  if(url.hostname==='api.openai.com')return modelFetch(init);
  external.push({host:url.hostname,method});
  if(url.hostname==='www.googleapis.com'){assert.equal(method,'GET','provider writes are blocked');return Response.json({items:[],timeZone:'Europe/London',accessRole:'owner'});}
  throw new assert.AssertionError({message:`unexpected network call to ${url.hostname}`});
 }) as typeof fetch;

 // --- scripted Photon provider and the real bridge core ---
 const sends:ProviderSend[]=[];
 const provider={mode:'ok' as 'ok'|'lose_response'|'rate_limit'|'rate_limit_once'|'unauthenticated'|'hang',attempts:0};
 const space=(sender:string,overrides:Data={})=>({type:'dm',phone:LINE,id:`any;-;${sender}`,async send(part:string){
  provider.attempts++;
  if(provider.mode==='rate_limit'||provider.mode==='rate_limit_once'){if(provider.mode==='rate_limit_once')provider.mode='ok';throw Object.assign(new Error('RESOURCE_EXHAUSTED'),{code:8});}
  if(provider.mode==='unauthenticated')throw Object.assign(new Error('UNAUTHENTICATED'),{code:16});
  if(provider.mode==='hang')return new Promise(()=>undefined);
  sends.push({sender,text:part});
  if(provider.mode==='lose_response')throw Object.assign(new Error('DEADLINE_EXCEEDED'),{code:4});
  return {id:`out-${sends.length}`};
 },...overrides});
 let seq=0;
 const message=(sender:string,body:string|null,overrides:Data={})=>({id:`msg-${++seq}`,platform:'imessage',direction:'inbound',sender:{id:sender,__platform:'imessage'},timestamp:new Date(),content:body===null?{type:'attachment',name:'photo.jpg'}:{type:'text',text:body},...overrides});
 const logs:Data[]=[];
 const config={secret:SECRET,projectId:PROJECT,projectSecret:'synthetic-project-secret',line:LINE,senders:[ALICE,BOB],baseUrl};
 const sleeps:number[]=[];
 const newBridge=(overrides:Data={})=>{
  const bridge=bridgeCore.createBridge({config:{...config,...(overrides.config||{})},transport:overrides.transport||{start:async()=>session},log:(entry:Data)=>logs.push(entry),sleep:async(ms:number)=>{sleeps.push(ms);await new Promise(resolve=>setImmediate(resolve));},limits:{...bridgeCore.LIMITS,sendTimeoutMs:200,siteTimeoutMs:10_000,...(overrides.limits||{})}});
  bridge.attach(session);return bridge;
 };
 const session={messages:(async function*(){})(),stop:async()=>undefined,dmSpace:async(sender:string)=>space(sender)};
 const bridge=newBridge();

 const key=(kind:'line'|'sender',value:string)=>bridgeCore.identityKey(SECRET,kind,value) as string;
 const identity=(sender:string)=>({projectId:PROJECT,lineKey:key('line',LINE),senderKey:key('sender',sender)});
 const bind=(owner:string,sender:string)=>imessage.bindIMessageSender(owner,identity(sender));
 /** One inbound provider event through the real bridge and the production route, awaited to completion. */
 const deliver=async(sender:string,body:string|null,overrides:{message?:Data;space?:Data;bridge?:ReturnType<typeof newBridge>}={})=>{
  const event=message(sender,body,overrides.message);const target=overrides.bridge||bridge;
  await target.handle(space(sender,overrides.space),event);await target.idle();return event;
 };
 const enqueue=(name:string,args:Data)=>decisions.push({name,arguments:args});
 const states=(owner:string)=>(sqlite.prepare("SELECT value FROM keys WHERE key LIKE ? ORDER BY updated_at,key").all(`imessage:msg:${owner}:%`) as {value:string}[]).map(row=>JSON.parse(row.value) as Data);
 const records=(owner:string,kind:string)=>(sqlite.prepare('SELECT id,data FROM records WHERE owner=? AND kind=? ORDER BY created_at,id').all(owner,kind) as {id:string;data:string}[]).map(row=>({id:row.id,...JSON.parse(row.data)}) as Data);
 const setSettings=(owner:string,value:Data)=>sqlite.prepare('INSERT OR REPLACE INTO keys VALUES(?,?,1)').run(`settings:${owner}`,JSON.stringify(value));
 const connectCalendar=async(owner:string)=>setSettings(owner,{timeZone:'Europe/London',googleAccessToken:await seal('synthetic-calendar-token',owner),googleExpires:Date.now()+3600000,googleScopes:['https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events'],googleConnectionId:'imessage-fixture-connection'});
 return {sqlite,models,external,decisions,webResults,selections,state,provider,sends,logs,sleeps,bridge,newBridge,session,space,message,identity,bind,deliver,enqueue,states,records,setSettings,connectCalendar,key,
  setSynthesis:(fn:(raw:string)=>Data)=>{synthesis=fn;},gateModel:()=>{let release!:()=>void;modelGate=new Promise<void>(resolve=>{release=resolve;});return ()=>{modelGate=null;release();};},failModel:(count:number)=>{modelFailures=count;}};
}
