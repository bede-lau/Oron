import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store.ts';

const environment:Data={OPENAI_API_KEY:'router-test-key',OPENAI_MODEL_FAST:'router-test-model'};
(globalThis as Data).__oronTurnRouterEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-turn-router:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-turn-router:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-turn-router:env')return {format:'module',source:'export const env=globalThis.__oronTurnRouterEnv;',shortCircuit:true};
  if(url==='oron-turn-router:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {routeUserTurn,calendarBookingRequest}=await import('../lib/oron/turn-router.ts');

test('model is required to choose a tool, and forbidden public search is absent from the offered tools',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 let request:Data|null=null;
 globalThis.fetch=async(_input,init)=>{
  request=JSON.parse(String(init?.body));
  return Response.json({output:[{type:'function_call',name:'search_personal_sources',arguments:JSON.stringify({query:'find the email',providers:['gmail'],artifactName:null})}],usage:{input_tokens:7,output_tokens:2}});
 };
 const result=await routeUserTurn({message:'Search my email',priorTurns:[],timeZone:'Europe/London',webAllowed:false,selectedSources:true,attachments:[]});
 assert.equal(result.tool,'search_personal_sources');assert.equal(result.model,'router-test-model');
 assert.equal((request as Data).tool_choice,'required');assert.equal((request as Data).parallel_tool_calls,false);
 assert.equal((request as Data).model,'router-test-model');
 assert.ok(!(request as Data).tools.some((tool:Data)=>tool.name==='search_public_web'));
 assert.equal((request as Data).store,false);
});

test('typed calendar fields are carried into the bounded calendar tool input',()=>{
 const request=calendarBookingRequest({request:'Schedule a dinner',date:'2026-10-23',startTime:'17:30',endTime:null,durationMinutes:90,title:'Bede <> Kassandra',location:'Yakiniku London',description:null},'For Friday, at 5:30');
 assert.match(request,/2026-10-23/);assert.match(request,/17:30/);assert.match(request,/90 minutes/);
 assert.match(request,/Bede <> Kassandra/);assert.match(request,/Yakiniku London/);
 assert.ok(request.length<=400);
});
