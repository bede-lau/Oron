import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store.ts';

const environment:Data={OPENAI_API_KEY:'router-retry-key',OPENAI_MODEL_FAST:'router-retry-model'};
(globalThis as Data).__oronRouterRetryEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-router-retry:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-router-retry:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-router-retry:env')return {format:'module',source:'export const env=globalThis.__oronRouterRetryEnv;',shortCircuit:true};
  if(url==='oron-router-retry:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {routeUserTurn}=await import('../lib/oron/turn-router.ts');
const input={message:'Which floor is my office on?',priorTurns:[],timeZone:'Europe/London',webAllowed:false,selectedSources:false,attachments:[]};
const ok=()=>Response.json({output:[{type:'function_call',name:'answer_with_context',arguments:JSON.stringify({request:'Which floor is my office on?'})}],usage:{input_tokens:5,output_tokens:2}});
function script(t:test.TestContext,steps:Array<'timeout'|'network'|number|'ok'>){
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const bodies:string[]=[];
 globalThis.fetch=(async(_url:string|URL|Request,init?:RequestInit)=>{
  bodies.push(String(init?.body));const step=steps[bodies.length-1]??'ok';
  if(step==='timeout')throw new DOMException('The operation was aborted due to timeout','TimeoutError');
  if(step==='network')throw new TypeError('fetch failed');
  if(typeof step==='number')return new Response('{"error":{}}',{status:step});
  return ok();
 }) as typeof fetch;
 return bodies;
}

test('a transient router timeout, network failure or 5xx is retried once with the identical request',async t=>{
 for(const first of ['timeout','network',500,503,408] as const){
  const bodies=script(t,[first,'ok']);
  const result=await routeUserTurn(input);
  assert.equal(result.tool,'answer_with_context');assert.equal(result.attempts,2,String(first));
  assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1],'the retry repeats the same classification request');
 }
});

test('the router gives up after two attempts and never retries quota, client or malformed responses',async t=>{
 const twice=script(t,['timeout','timeout','ok']);
 await assert.rejects(routeUserTurn(input),(error:Data)=>error.status===504);assert.equal(twice.length,2,'at most two attempts');
 for(const status of [429,400,401]){
  const once=script(t,[status,'ok']);
  await assert.rejects(routeUserTurn(input));assert.equal(once.length,1,`no retry for ${status}`);
 }
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});let calls=0;
 globalThis.fetch=(async()=>{calls++;return Response.json({output:[{type:'message',content:'?'}]});}) as typeof fetch;
 await assert.rejects(routeUserTurn(input));assert.equal(calls,1,'a malformed decision is not retried');
 const first=script(t,['ok']);assert.equal((await routeUserTurn(input)).attempts,1);assert.equal(first.length,1);
});
