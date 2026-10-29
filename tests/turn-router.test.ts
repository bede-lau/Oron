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

test('social routing receives texting guidance while the selected reply remains intact',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const requests:Data[]=[];
 globalThis.fetch=async(_input,init)=>{
  requests.push(JSON.parse(String(init?.body)));
  return Response.json({output:[{type:'function_call',name:'reply_directly',arguments:JSON.stringify({reply:'haha that is funny'})}]});
 };
 const result=await routeUserTurn({message:'lol that was funny',priorTurns:[],timeZone:'Europe/London',webAllowed:false,selectedSources:false,attachments:[]});
 assert.equal(result.tool,'reply_directly');
 assert.equal(result.arguments.reply,'haha that is funny');
 assert.match(String(requests[0]!.instructions),/lowercase when natural/i);
 assert.match(String(requests[0]!.instructions),/only for something actually funny/i);
 assert.match(String(requests[0]!.instructions),/avoid emojis unless the user explicitly asks/i);
 assert.match(String(requests[0]!.instructions),/does not authorize or claim an external write/i);
 assert.equal(requests[0]!.store,false);
});

test('model is required to choose a tool, and forbidden public search is absent from the offered tools',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const requests:Data[]=[];
 globalThis.fetch=async(_input,init)=>{
  requests.push(JSON.parse(String(init?.body)));
  return Response.json({output:[{type:'function_call',name:'search_personal_sources',arguments:JSON.stringify({query:'find the email',providers:['gmail'],artifactName:null})}],usage:{input_tokens:7,output_tokens:2}});
 };
 const result=await routeUserTurn({message:'Search my email',priorTurns:[],timeZone:'Europe/London',webAllowed:false,selectedSources:true,attachments:[]});
 assert.equal(result.tool,'search_personal_sources');assert.equal(result.model,'router-test-model');
 assert.equal(requests.length,1,'routing makes one model request');
 const request=requests[0]!;
 assert.equal(request.tool_choice,'required');assert.equal(request.parallel_tool_calls,false);
 assert.equal(request.model,'router-test-model');
 assert.ok(!request.tools.some((tool:Data)=>tool.name==='search_public_web'));
 assert.equal(request.store,false);
});

test('calendar routing distinguishes a new event from a continuation and never asks to replace an old event by default',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const requests:Data[]=[];
 globalThis.fetch=async(_input,init)=>{
  requests.push(JSON.parse(String(init?.body)));
  return Response.json({output:[{type:'function_call',name:'prepare_calendar_booking',arguments:JSON.stringify({request:'Schedule event "Oron Router Smoke Test — cancel me" for 11pm Friday 23 Oct',contextMode:'new_event',title:'Oron Router Smoke Test — cancel me',date:'2026-10-23',startTime:'23:00',endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null})}]});
 };
 const old='Change my dinner time with Kassandra to 5:30pm and keep the Yakiniku location';
 const result=await routeUserTurn({message:'Schedule event "Oron Router Smoke Test — cancel me" for 11pm Friday 23 Oct',priorTurns:[
  {role:'user',content:old},
  {role:'assistant',content:{summary:'Draft ready for review.'},completion:{status:'approval_required'},actionIntent:{request:old,status:'drafted',actionId:'old-draft'}},
 ],timeZone:'Europe/London',webAllowed:true,selectedSources:false,attachments:[]});
 assert.equal(result.tool,'prepare_calendar_booking');
 assert.equal(result.arguments.contextMode,'new_event');
 assert.equal(requests.length,1,'routing makes one model request');
 const request=requests[0]!;
 assert.equal(request.tool_choice,'required','the model still selects the tool for this turn');
 const bookingTool=request.tools.find((tool:Data)=>tool.name==='prepare_calendar_booking');
 assert.deepEqual(bookingTool.parameters.properties.contextMode.enum,['new_event','continue_event']);
 assert.match(String(request.instructions),/every event field must come only from the current message/i);
 assert.match(String(request.instructions),/never infer that a new event should replace an earlier one/i);
 assert.doesNotMatch(String(request.instructions),/from the whole chain/i);
});

test('typed calendar fields are carried into the bounded calendar tool input',()=>{
 const request=calendarBookingRequest({request:'Schedule a dinner',date:'2026-10-23',startTime:'17:30',endTime:null,durationMinutes:90,title:'Bede <> Kassandra',location:'Yakiniku London',description:null},'For Friday, at 5:30');
 assert.match(request,/2026-10-23/);assert.match(request,/17:30/);assert.match(request,/90 minutes/);
 assert.match(request,/Bede <> Kassandra/);assert.match(request,/Yakiniku London/);
 assert.ok(request.length<=400);
});

test('router offers typed memory scope and calculation flags, and separates chat drafting from connector actions',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const requests:Data[]=[];
 globalThis.fetch=async(_input,init)=>{requests.push(JSON.parse(String(init?.body)));return Response.json({output:[{type:'function_call',name:'answer_with_context',arguments:JSON.stringify({request:'Draft a note. Do not send it.',needsCalculation:false})}],usage:{input_tokens:7,output_tokens:2}});};
 const result=await routeUserTurn({message:'Draft a note to the venue. Do not send it.',priorTurns:[],timeZone:'Europe/London',webAllowed:false,selectedSources:false,attachments:[]});
 assert.equal(result.tool,'answer_with_context');assert.equal(result.arguments.needsCalculation,false);
 const tools=new Map((requests[0]!.tools as Data[]).map(tool=>[tool.name,tool]));
 assert.deepEqual(tools.get('search_personal_sources')!.parameters.properties.providerScope.enum,['relevant','only_named']);
 for(const name of ['answer_with_context','search_personal_sources'])assert.equal(tools.get(name)!.parameters.properties.needsCalculation.type,'boolean');
 assert.match(String(tools.get('prepare_external_action')!.description),/Not for text the owner only wants written in chat/);
 assert.match(String(requests[0]!.instructions),/A request not to send it is never an external action/);
 assert.match(String(requests[0]!.instructions),/providerScope=only_named only when the owner explicitly limits/);
});
