import assert from 'node:assert/strict';
import test from 'node:test';
import {createHmac} from 'node:crypto';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store.ts';

// A wrong fast/default model is configured on purpose: no interpretation path may pick it up.
const environment:Data={OPENAI_API_KEY:'terra-policy-key',OPENAI_MODEL_FAST:'wrong-fast-model',OPENAI_MODEL_DEFAULT:'wrong-default-model',OPENAI_MODEL_REASONING:'wrong-reasoning-model'};
(globalThis as Data).__oronTerraPolicyEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-terra-policy:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-terra-policy:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-terra-policy:env')return {format:'module',source:'export const env=globalThis.__oronTerraPolicyEnv;',shortCircuit:true};
  if(url==='oron-terra-policy:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const policy=await import('../lib/oron/interpretation-model.ts');
const {routeUserTurn}=await import('../lib/oron/turn-router.ts');
const {classifyActionTurn,prepareActionProposal}=await import('../lib/oron/action-preparation.ts');
const {openAiPlanner}=await import('../lib/oron/workflow-planner.ts');
const {openAiSemanticClassifier}=await import('../lib/oron/behavior-semantic.ts');

type Sent={url:string;body:Data};
function capture(t:test.TestContext,reply:(sent:Sent,index:number)=>Response|Promise<Response>){
 const original=globalThis.fetch,sent:Sent[]=[];t.after(()=>{globalThis.fetch=original;delete environment.OPENAI_MODEL_INTERPRETATION;policy.clearInterpretationTraces();});
 policy.clearInterpretationTraces();
 globalThis.fetch=(async(url:string|URL|Request,init?:RequestInit)=>{const item={url:String(url),body:JSON.parse(String(init?.body)) as Data};sent.push(item);return reply(item,sent.length-1);}) as typeof fetch;
 return sent;
}
const routerInput={message:'pls put dinner w Sam on my calender fri 7pm',priorTurns:[],timeZone:'Europe/London',webAllowed:false,selectedSources:false,attachments:[]};
const toolCall=(name:string,args:Data)=>Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}],usage:{input_tokens:5,output_tokens:2}});
const SECRET_TEXT='zebra-private-phrase-91';

test('a configured Railway runtime receives the exact signed Terra tool request without the Site API key',async(t)=>{
 const original=globalThis.fetch;
 const secret='runtime-fixture-signing-secret-32-bytes';
 environment.ORON_AGENT_RUNTIME_URL='https://runtime.example.com';
 environment.ORON_AGENT_RUNTIME_SECRET=secret;
 t.after(()=>{globalThis.fetch=original;delete environment.ORON_AGENT_RUNTIME_URL;delete environment.ORON_AGENT_RUNTIME_SECRET;policy.clearInterpretationTraces();});
 const path='/v1/interpretation';
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal(String(input),'https://runtime.example.com'+path);
  const headers=new Headers(init?.headers),body=String(init?.body);
  assert.equal(headers.get('authorization'),null);
  assert.equal(init?.redirect,'manual');
  const message=`${headers.get('x-oron-timestamp')}.${headers.get('x-oron-nonce')}.POST.${path}.${body}`;
  assert.equal(headers.get('x-oron-signature'),createHmac('sha256',secret).update(message).digest('hex'));
  assert.deepEqual(JSON.parse(body),{role:'action_preparation',response:{
   input:'fixture',tools:[{type:'function',name:'read_fixture'}],model:'gpt-6.1-terra',store:false,
  }});
  return toolCall('read_fixture',{});
 }) as typeof fetch;
 const outcome=await policy.callInterpretation({role:'action_preparation',timeoutMs:1000,body:{
  input:'fixture',tools:[{type:'function',name:'read_fixture'}],model:'ignored',store:true,
 }});
 assert.deepEqual(outcome.data.output,[{type:'function_call',name:'read_fixture',arguments:'{}'}]);
});

test('a partially configured Railway runtime fails closed without sending to either provider',async(t)=>{
 environment.ORON_AGENT_RUNTIME_URL='https://runtime.example.com';
 t.after(()=>delete environment.ORON_AGENT_RUNTIME_URL);
 const sent=capture(t,()=>assert.fail('partial runtime configuration may not send'));
 await assert.rejects(policy.callInterpretation({role:'action_preparation',timeoutMs:1000,body:{}}),
  (error:unknown)=>error instanceof policy.InterpretationModelError&&error.state==='unconfigured');
 assert.equal(sent.length,0);
});

test('the policy names exactly gpt-6.1-terra on the Responses API and ignores the fast and default model settings',()=>{
 assert.equal(policy.TERRA_MODEL_ID,'gpt-6.1-terra');
 assert.equal(policy.INTERPRETATION_ENDPOINT,'https://api.openai.com/v1/responses');
 assert.deepEqual(policy.interpretationPolicy(environment),{model:'gpt-6.1-terra',source:'default',setting:'OPENAI_MODEL_INTERPRETATION',api:'responses'});
 assert.equal(policy.interpretationPolicy({OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra-2026-10-01'}).model,'gpt-6.1-terra-2026-10-01');
});

test('an invalid override fails visibly and never dispatches another model',async t=>{
 const sent=capture(t,()=>toolCall('answer_with_context',{request:'x'}));
 for(const bad of ['gpt-6-luna','gpt-6-sol','gpt-6.1-terra ','GPT-6.1-TERRA','gpt-6.1-terra-mini',' ',42]){
  environment.OPENAI_MODEL_INTERPRETATION=bad;
  await assert.rejects(routeUserTurn(routerInput),(error:unknown)=>error instanceof policy.InterpretationModelError&&error.state==='unsupported'&&error.status===503&&error.code==='interpretation_unsupported');
  assert.throws(()=>policy.interpretationModel(),(error:unknown)=>error instanceof policy.InterpretationModelError&&error.model==='invalid');
 }
 assert.equal(sent.length,0);
 assert.ok(policy.recentInterpretationTraces().every(trace=>trace.state==='unsupported'&&trace.attempts===0));
});

test('web and Telegram turn routing sends model gpt-6.1-terra to the Responses API',async t=>{
 const sent=capture(t,()=>toolCall('prepare_calendar_booking',{contextMode:'new_event',title:'Dinner with Sam'}));
 const result=await routeUserTurn(routerInput);
 assert.equal(sent.length,1);assert.equal(sent[0].url,'https://api.openai.com/v1/responses');
 assert.equal(sent[0].body.model,'gpt-6.1-terra');assert.equal(sent[0].body.store,false);assert.equal(result.model,'gpt-6.1-terra');
 assert.deepEqual(policy.recentInterpretationTraces().map(({role,model,state,httpStatus,attempts})=>({role,model,state,httpStatus,attempts})),[{role:'turn_router',model:'gpt-6.1-terra',state:'completed',httpStatus:200,attempts:1}]);
});

test('action classification and preparation send gpt-6.1-terra',async t=>{
 const sent=capture(t,sentItem=>JSON.stringify(sentItem.body.tools).includes('classify_action_turn')?toolCall('classify_action_turn',{intent:'none',kind:null}):Response.json({output:[{type:'message',content:[{type:'output_text',text:'no'}]}]}));
 await classifyActionTurn('what do you think about that idea, roughly',[]);
 await prepareActionProposal('Email sam@example.com about the plan',{},[],{explicitRequest:true}).catch(()=>null);
 assert.ok(sent.length>=2);
 for(const item of sent){assert.equal(item.url,'https://api.openai.com/v1/responses');assert.equal(item.body.model,'gpt-6.1-terra');}
 const roles=new Set(policy.recentInterpretationTraces().map(trace=>trace.role));
 assert.ok(roles.has('action_classifier'));assert.ok(roles.has('action_preparation'));
});

test('workflow planner and behaviour classifier have no fallback model and send the model they are given',async t=>{
 assert.equal(openAiPlanner({apiKey:'k'}),null);
 assert.equal(openAiSemanticClassifier({apiKey:'k'}),null);
 const bodies:Data[]=[];
 const fetcher=(async(_url:string|URL|Request,init?:RequestInit)=>{bodies.push(JSON.parse(String(init?.body)));return Response.json({error:{code:'model_not_found'}},{status:404});}) as typeof fetch;
 capture(t,()=>{throw new Error('global fetch must not be used');});
 const planner=openAiPlanner({apiKey:'k',model:policy.interpretationModel(),fetcher})!;
 assert.equal((await planner({message:SECRET_TEXT,family:'research',recentMessages:[],capabilities:[]} as never)).status,'invalid');
 const classifier=openAiSemanticClassifier({apiKey:'k',model:policy.interpretationModel(),fetcher})!;
 assert.equal((await classifier({candidates:[]} as never)).status,'invalid');
 assert.deepEqual(bodies.map(body=>body.model),['gpt-6.1-terra','gpt-6.1-terra']);
 assert.deepEqual(policy.recentInterpretationTraces().map(trace=>[trace.role,trace.state,trace.httpStatus]),[['workflow_planner','unsupported',404],['behavior_classifier','unsupported',404]]);
});

test('an account without the model is traced as unsupported, with no second model tried',async t=>{
 const sent=capture(t,()=>Response.json({error:{message:'The model `gpt-6.1-terra` does not exist or you do not have access to it.',type:'invalid_request_error',param:null,code:'model_not_found'}},{status:404}));
 await assert.rejects(routeUserTurn(routerInput),(error:unknown)=>error instanceof policy.InterpretationModelError&&error.state==='unsupported'&&error.status===503);
 assert.equal(sent.length,1);assert.equal(sent[0].body.model,'gpt-6.1-terra');
 assert.deepEqual(policy.recentInterpretationTraces().map(trace=>[trace.role,trace.state,trace.httpStatus]),[['turn_router','unsupported',404]]);
});

test('a timeout is traced as timeout after the bounded retry, and every attempt names Terra',async t=>{
 const sent=capture(t,()=>{throw new DOMException('The operation was aborted due to timeout','TimeoutError');});
 await assert.rejects(routeUserTurn(routerInput),(error:unknown)=>error instanceof policy.InterpretationModelError&&error.state==='timeout'&&error.status===504&&/took too long to route/.test(error.message));
 assert.equal(sent.length,2);assert.ok(sent.every(item=>item.body.model==='gpt-6.1-terra'));
 assert.deepEqual(policy.recentInterpretationTraces().map(trace=>[trace.state,trace.attempts]),[['timeout',2]]);
});

test('rate limit and provider failure are named states',async t=>{
 const statuses=[429,400];
 capture(t,(_sent,index)=>Response.json({error:{message:'nope'}},{status:statuses[index]}));
 await assert.rejects(routeUserTurn(routerInput),(error:unknown)=>error instanceof policy.InterpretationModelError&&error.state==='rate_limited'&&error.status===429);
 await assert.rejects(routeUserTurn(routerInput),(error:unknown)=>error instanceof policy.InterpretationModelError&&error.state==='failed'&&error.status===502);
});

test('a caller cannot override the model in the body, and traces hold no prompt, input or output text',async t=>{
 const logged:string[]=[];const info=console.info;console.info=(...args:unknown[])=>{logged.push(args.map(String).join(' '));};t.after(()=>{console.info=info;});
 const sent=capture(t,()=>Response.json({output:[{type:'message',content:[{type:'output_text',text:SECRET_TEXT+' output'}]}]}));
 const {trace}=await policy.callInterpretation({role:'form_private_evidence',revision:7,timeoutMs:1000,body:{model:'gpt-6-luna',instructions:SECRET_TEXT+' instructions',input:SECRET_TEXT+' field value'}});
 assert.equal(sent[0].body.model,'gpt-6.1-terra');
 assert.deepEqual(Object.keys(trace).sort(),['attempts','httpStatus','model','ms','revision','role','startedAt','state']);
 assert.equal(trace.revision,7);
 const telemetry=JSON.stringify(policy.recentInterpretationTraces())+logged.join('\n');
 assert.ok(!telemetry.includes(SECRET_TEXT));assert.match(logged.join('\n'),/oron\.interpretation/);
});

test('an invalid override is logged only as the literal invalid, never its raw value',async t=>{
 const sent=capture(t,()=>toolCall('answer_with_context',{request:'x'}));
 const pasted='sk-live-mistakenly-pasted-key-0000';
 environment.OPENAI_MODEL_INTERPRETATION=pasted;
 const errors:unknown[]=[];
 await routeUserTurn(routerInput).catch(error=>errors.push(error));
 await policy.callInterpretation({role:'form_revision',timeoutMs:1000,body:{}}).catch(error=>errors.push(error));
 policy.traceInterpretation('workflow_planner',pasted,'unsupported',null,Date.now());
 assert.equal(sent.length,0);assert.equal(errors.length,2);
 const logged=JSON.stringify([policy.recentInterpretationTraces(),errors.map(error=>({...(error as object),message:(error as Error).message}))]);
 assert.equal(logged.includes(pasted),false);assert.equal(logged.includes('sk-live'),false);
 assert.ok(policy.recentInterpretationTraces().length===3&&policy.recentInterpretationTraces().every(trace=>trace.model==='invalid'));
 assert.equal(policy.safeModelName('gpt-6.1-terra-2026-10-01'),'gpt-6.1-terra-2026-10-01');assert.equal(policy.safeModelName('gpt-6-luna'),'invalid');
});

test('a network failure is not a timeout: named network_failed, retried within the bound',async t=>{
 const sent=capture(t,()=>{throw new TypeError('fetch failed');});
 await assert.rejects(policy.callInterpretation({role:'dining_request',timeoutMs:1000,maxAttempts:2,body:{}}),(error:unknown)=>error instanceof policy.InterpretationModelError&&error.state==='network_failed'&&error.status===502&&error.code==='interpretation_network_failed');
 assert.equal(sent.length,2);assert.ok(sent.every(item=>item.body.model==='gpt-6.1-terra'));
 assert.deepEqual(policy.recentInterpretationTraces().map(trace=>[trace.state,trace.attempts]),[['network_failed',2]]);
});

test('a caller cancellation is not a timeout: named cancelled and never retried',async t=>{
 const controller=new AbortController();
 const sent=capture(t,()=>{controller.abort();throw new DOMException('This operation was aborted','AbortError');});
 await assert.rejects(policy.callInterpretation({role:'form_public_drafter',timeoutMs:1000,maxAttempts:3,signal:controller.signal,body:{}}),(error:unknown)=>error instanceof policy.InterpretationModelError&&error.state==='cancelled'&&error.status===499);
 assert.equal(sent.length,1);
 assert.deepEqual(policy.recentInterpretationTraces().map(trace=>[trace.state,trace.attempts]),[['cancelled',1]]);
 assert.equal(policy.interpretationAbortState(new DOMException('t','TimeoutError')),'timeout');
 assert.equal(policy.interpretationAbortState(new DOMException('t','TimeoutError'),controller.signal),'cancelled');
 assert.equal(policy.agentFailureState(new TypeError('fetch failed')),'network_failed');
 assert.equal(policy.agentFailureState(Object.assign(new Error('x'),{status:504})),'timeout');
 assert.equal(policy.agentFailureState(new Error('x'),controller.signal),'cancelled');
});

test('the Forms roles send model gpt-6.1-terra with store:false, started together',async t=>{
 const {draftFormWithTwoRoles,interpretFormReply,createFormReview}=await import('../lib/oron/form-terra.ts');
 const sent=capture(t,()=>Response.json({output:[{type:'message',content:[{type:'output_text',text:'{"answers":[],"drafts":[],"questions":[],"intent":"unclear","edits":[]}'}]}]}));
 const draft=await draftFormWithTwoRoles({url:'https://forms.example/x',controls:[{id:'f-name',label:'Full name',type:'text'}],evidence:[{id:'m1',kind:'memory',revision:1,text:SECRET_TEXT}],revision:4});
 await interpretFormReply('change the name please',createFormReview({id:'r',inspectionId:'i',schemaHash:'h',url:'https://forms.example/x',conversationId:'c',draft,submission:'manual_final_click',now:0}));
 assert.equal(sent.length,3);
 assert.ok(sent.every(item=>item.url===policy.INTERPRETATION_ENDPOINT&&item.body.model==='gpt-6.1-terra'&&item.body.store===false));
 assert.deepEqual(policy.recentInterpretationTraces().map(trace=>trace.role).sort(),['form_private_evidence','form_public_drafter','form_revision']);
 assert.equal(JSON.stringify(policy.recentInterpretationTraces()).includes(SECRET_TEXT),false);
 assert.deepEqual(policy.recentInterpretationTraces().filter(trace=>trace.role!=='form_revision').map(trace=>trace.revision),[4,4]);
});

test('shared provider transport signs API requests without exposing the Site key', async (t) => {
 const {fetchOpenAI}=await import('../lib/oron/openai-runtime-fetch.ts');
 const original=globalThis.fetch,secret='runtime-fixture-signing-secret-32-bytes';
 environment.ORON_AGENT_RUNTIME_URL='https://runtime.example.com';
 environment.ORON_AGENT_RUNTIME_SECRET=secret;
 t.after(()=>{ globalThis.fetch=original; delete environment.ORON_AGENT_RUNTIME_URL; delete environment.ORON_AGENT_RUNTIME_SECRET; });
 const sent:captureRecord[]=[];
 type captureRecord={path:string;method:string;body?:string;contentType?:string;idempotencyKey?:string;accept?:string};
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const path='/v1/openai',headers=new Headers(init?.headers),body=String(init?.body);
  assert.equal(String(input),'https://runtime.example.com'+path);
  assert.equal(headers.get('authorization'),null);
  assert.equal(body.includes('terra-policy-key'),false);
  const canonical=`${headers.get('x-oron-timestamp')}.${headers.get('x-oron-nonce')}.POST.${path}.${body}`;
  assert.equal(headers.get('x-oron-signature'),createHmac('sha256',secret).update(canonical).digest('hex'));
  sent.push(JSON.parse(body));
  return Response.json({ok:true});
 }) as typeof fetch;
 const source='https://api.openai.com';
 await fetchOpenAI(source+'/v1/responses',{method:'POST',headers:{Authorization:'Bearer terra-policy-key','Content-Type':'application/json','Idempotency-Key':'receipt'},body:'{"store":false}'});
 await fetchOpenAI(source+'/v1/agents/sessions/sess_1/events',{headers:{Accept:'text/event-stream'}});
 const form=new FormData();
 form.append('file',new Blob(['voice fixture'],{type:'audio/wav'}),'fixture.wav');
 await fetchOpenAI(source+'/v1/audio/transcriptions',{method:'POST',body:form});
 assert.deepEqual(sent[0],{path:'/v1/responses',method:'POST',body:'{"store":false}',contentType:'application/json',idempotencyKey:'receipt'});
 assert.deepEqual(sent[1],{path:'/v1/agents/sessions/sess_1/events',method:'GET',accept:'text/event-stream'});
 assert.match(sent[2].contentType??'',/^multipart\/form-data; boundary=/);
 assert.match(atob(sent[2].body??''),/voice fixture/);
 await assert.rejects(fetchOpenAI('https://untrusted.example/v1/responses'),/canonical OpenAI endpoint/);
 assert.equal(sent.length,3);
});

test('signed runtime calls reject redirects without forwarding the payload', async (t) => {
 const {sendAgentRuntime}=await import('../lib/oron/agent-runtime-client.ts');
 const original=globalThis.fetch;
 t.after(()=>{globalThis.fetch=original;});
 let calls=0;
 globalThis.fetch=(async (_input:RequestInfo|URL, init?:RequestInit)=>{
  calls++;
  assert.equal(init?.redirect,'manual');
  return new Response('redirect body',{status:307,headers:{Location:'https://unrelated.example/'}});
 }) as typeof fetch;
 await assert.rejects(sendAgentRuntime({endpoint:new URL('https://runtime.example.com'),secret:'runtime-fixture-signing-secret-32-bytes'},'/v1/openai','{}',AbortSignal.timeout(1000)),/unexpected redirect/);
 assert.equal(calls,1);
});

for(const status of [302,307,308])test('historical signed bridge handles upstream status '+status,async t=>{
 const {sendAgentRuntime}=await import('../lib/oron/agent-runtime-client.ts');
 const calls:{url:string;redirect?:RequestRedirect}[]=[];
 let cancelled=0;
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  calls.push({url:String(input),redirect:init?.redirect});
  const body=new ReadableStream<Uint8Array>({cancel(){cancelled++;}});
  return new Response(body,{status,headers:{location:'https://unrelated.example.invalid/'}});
 });
 const config={endpoint:new URL('https://runtime.example.test'),secret:'runtime-fixture-signing-secret-32-bytes'};
 await assert.rejects(sendAgentRuntime(config,'/v1/openai','{}',AbortSignal.timeout(1000)),/unexpected redirect/);
 assert.deepEqual(calls,[{url:'https://runtime.example.test/v1/openai',redirect:'manual'}]);
 assert.equal(cancelled,1);
});
