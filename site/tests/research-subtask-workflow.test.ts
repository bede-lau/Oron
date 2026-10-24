import type {Data} from '../lib/oron/store';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
const environment:Data={OPENAI_API_KEY:'fixture-key',SITE_ORIGIN:'https://oron.example.test',MODEL_FIRST_ROUTER:'false'};(globalThis as unknown as Data).__oronResearchWorkflowEnv=environment;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-research-wf:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-research-wf:identity',shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url==='oron-research-wf:env')return {format:'module',shortCircuit:true,source:'export const env=globalThis.__oronResearchWorkflowEnv;'};if(url==='oron-research-wf:identity')return {format:'module',shortCircuit:true,source:'export async function getChatGPTUser(){return null;}'};return next(url,context);}});
const {ask:rawAsk}=await import('../lib/oron/agent.ts');
const ask=async(...args:Parameters<typeof rawAsk>)=>await rawAsk(...args) as Awaited<ReturnType<typeof rawAsk>>&{workflow?:{requestId:string;runId:string|null;status:string;reused:string|null}};
const store=await import('../lib/oron/workflow-store.ts');
const chat=await import('../lib/oron/workflow-chat.ts');
const research=await import('../lib/oron/research-subtask.ts');
const {validateWorkflowPlan,WORKFLOW_MODULES}=await import('../lib/oron/workflow-contracts.ts');

type Stmt={bind:(...v:SQLInputValue[])=>Stmt;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Stmt=>({bind:(...b)=>prepare(sql,b),first:async()=>(sqlite.prepare(sql).get(...values) as Data)||null,all:async()=>({results:sqlite.prepare(sql).all(...values) as Data[]}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Stmt[])=>{sqlite.exec('BEGIN');try{const r=[];for(const s of statements)r.push(await s.run());sqlite.exec('COMMIT');return r;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 environment.TOKEN_ENCRYPTION_KEY=btoa('0'.repeat(32));
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('current','owner','conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}),1,1);
 sqlite.prepare('INSERT INTO keys VALUES(?,?,1)').run('settings:owner',JSON.stringify({memoryLearning:{enabled:false}}));
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const rows=(kind:string)=>(sqlite.prepare('SELECT id,data FROM records WHERE kind=?').all(kind) as Array<{id:string;data:string}>).map(row=>({id:row.id,...JSON.parse(row.data)}));
 return {sqlite,rows};
}
const out=(value:unknown)=>Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}],usage:{input_tokens:10,output_tokens:10}});
const slotIn=(name:string,slot:string)=>({name,source:'slot',value:null,slot,fromStep:null,field:null});
const stepIn=(name:string,fromStep:string,field:string)=>({name,source:'step',value:null,slot:null,fromStep,field});
const MESSAGE='Search the web for when the Example Fair opens and then summarise it.';
const childPlan=(message:string,pq='when the Example Fair opens')=>({status:'plan',question:null,unsupported:[],family:'research-summary',objective:'MODEL OBJECTIVE: anything the model wrote',slots:[{name:'q',type:'request_text',value:message},{name:'pq',type:'public_query',value:pq}],steps:[
 {id:'research',module:'research.subtask',version:1,dependsOn:[],inputs:[slotIn('query','pq')],required:true},
 {id:'answer',module:'evidence.synthesize',version:1,dependsOn:['research'],inputs:[stepIn('evidence','research','evidence'),slotIn('question','q')],required:true}]});
type Calls={planner:number;modules:string;capabilities:string[];web:number;webQueries:string[];synth:number;synthInputs:string[];other:string[];onWeb?:()=>Promise<void>};
function workflowFetch(calls:Calls){
 return (async(url:string|URL|Request,init?:RequestInit)=>{
  const target=new URL(String(url));
  if(target.hostname!=='api.openai.com'){calls.other.push(target.href);throw new Error('unexpected network '+target.href);}
  const body=JSON.parse(String(init?.body));
  if(Array.isArray(body.tools)&&body.tools.some((tool:Data)=>tool.name==='classify_action_turn'))return Response.json({output:[{type:'function_call',name:'classify_action_turn',call_id:'c',arguments:JSON.stringify({intent:'none',kind:null})}]});
  if(body.text?.format?.name==='oron_workflow_plan'){calls.planner++;const input=JSON.parse(body.input);calls.modules=JSON.stringify(input.modules??[]);return out(childPlan(input.request));}
  if(Array.isArray(body.tools)&&body.tools.some((tool:Data)=>tool.type==='web_search')){calls.web++;calls.webQueries.push(String(body.input));assert.ok(!JSON.stringify(body).includes('PRIVATE'),'the child receives no private context');if(calls.onWeb)await calls.onWeb();const txt='The Example Fair opens on 14 March 2031. 【1†source】 Tickets go on sale in January.';const markerStart=txt.indexOf('【');return Response.json({output:[{type:'web_search_call',action:{sources:[{url:'https://example.org/fair'}]}},{type:'message',content:[{type:'output_text',text:txt,annotations:[{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:markerStart,end_index:markerStart+'【1†source】'.length},{type:'url_citation',url:'https://unknown.example/ignored',title:'unknown',start_index:0,end_index:3},{type:'file_citation',url:'https://example.org/fair',title:'wrong type',start_index:0,end_index:3}]}]}]});}
  if(body.text?.format?.name==='oron_workflow_synthesis'){calls.synth++;calls.synthInputs.push(JSON.stringify(body.input));return out({abstained:false,summary:'The Example Fair opens on 14 March 2031.',points:[{text:'Opens 14 March 2031.',evidenceIds:['research-1']}]});}
  if(body.text?.format?.name==='personal_memory_facts')return new Response('{}',{status:503});
  calls.other.push(body.text?.format?.name||'unknown-model-call');throw new Error('unexpected model call');
 }) as typeof fetch;
}
const newCalls=():Calls=>({planner:0,modules:'',capabilities:[],web:0,webQueries:[],synth:0,synthInputs:[],other:[]});

test('3a E2E: an owner request reaches the registered research.subtask child through ask -> admission -> planner -> advanceWorkflowRun; one public-web call, durable child + parent evidence, citations returned',async t=>{
 const f=fixture(t);const calls=newCalls();globalThis.fetch=workflowFetch(calls);
 const result=await ask('owner',MESSAGE,false,undefined,'current');
 assert.equal(result.workflow?.status,'succeeded');assert.equal(calls.planner,1);assert.equal(calls.web,1);assert.equal(calls.synth,1);assert.deepEqual(calls.other,[]);
 assert.ok(calls.modules.includes('research.subtask'),'the child module/capability is admitted to the planner');
 assert.deepEqual(calls.webQueries,['when the Example Fair opens'],'the child searched the explicit public clause of the original request only');
 assert.match(result.reply.summary,/14 March 2031/);assert.deepEqual(result.reply.sources.map(s=>s.url),['https://example.org/fair']);
 const run=f.rows('workflow-run')[0];
 assert.equal(run.requestText,MESSAGE,'the immutable original request is bound to the run');
 const children=f.rows('workflow-child');
 assert.equal(children.length,1);assert.equal(children[0].status,'done');assert.equal(children[0].parentRunId,run.id);assert.equal(children[0].stepId,'research');assert.equal(children[0].publicQuery,'when the Example Fair opens');
 assert.deepEqual(children[0].evidence.map((e:Data)=>e.url),['https://example.org/fair'],'duplicate and insecure citations dropped');
 assert.equal(children[0].evidence[0].binding,'model_claim_context');assert.match(children[0].evidence[0].snippet,/Model claim context \(not a fetched source quote\): The Example Fair opens on 14 March 2031/);
 assert.match(calls.synthInputs[0],/The Example Fair opens on 14 March 2031/,'the marker-only citation retains the factual claim through child evidence into synthesis');
 assert.equal(run.steps.research.status,'succeeded');assert.equal(run.steps.research.verified,true);
 assert.ok(!JSON.stringify(children).includes('MODEL OBJECTIVE'),'the model objective never reaches the child');
});
test('3a E2E: parent cancellation during the in-flight public-web call cancels the child, blocks the join and runs no later step',async t=>{
 const f=fixture(t);const calls=newCalls();globalThis.fetch=workflowFetch(calls);
 calls.onWeb=async()=>{const run=f.rows('workflow-run')[0];await chat.cancelWorkflowRun('owner',run.id);};
 const result=await ask('owner',MESSAGE,false,undefined,'current');
 assert.equal(result.workflow?.status,'cancelled');assert.equal(calls.web,1);assert.equal(calls.synth,0,'no synthesis after cancellation');
 const child=f.rows('workflow-child')[0];
 assert.equal(child.status,'cancelled');assert.deepEqual(child.evidence,[],'late evidence never lands on a cancelled child');
 assert.equal((await research.joinResearchChild('owner',child.id,async()=>null)).status,'unavailable');
});
test('3a E2E: a plan slot query outside the original request is refused at the adapter boundary — no child row, no provider call, no private context exposure',async t=>{
 const f=fixture(t);const calls=newCalls();globalThis.fetch=workflowFetch(calls);
 const {request}=await store.reserveWorkflowRequest('owner',{conversationId:'current',identity:'client',key:'seed-request-01',canonicalHash:'h',head:null});
 const planning=await store.claimPlanning('owner',request.id,0);
 const plan=childPlan(MESSAGE,'the Example Fair opens');
 const validated=validateWorkflowPlan({version:1,family:'research-summary',objective:plan.objective,scope:{selectedSourceIds:null},slots:plan.slots,capabilities:[],steps:plan.steps.map(step=>({...step,inputs:step.inputs.map(input=>Object.fromEntries(Object.entries(input).filter(([,value])=>value!==null)))})),gates:[],budgets:{},template:null} as never,{message:MESSAGE,selectedSourceIds:null,availableCapabilities:new Set(Object.values(WORKFLOW_MODULES).map(m=>m.capability)),notionTargets:[],requestedActions:[]});
 assert.ok(validated.ok,JSON.stringify(validated));
 // The persisted run carries a different (private) request text than the slot: the adapter trusts only requestText.
 const run=await store.createRun('owner',{requestId:request.id,conversationId:'current',plan:(validated as Data).plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:planning!.fence,requestText:'Summarise my PRIVATE Acme invoice email'});
 const advanced=await chat.advanceWorkflowRun('owner',run.id);
 assert.equal(advanced?.steps.research.status,'failed');assert.match(String(advanced?.steps.research.detail),/not authorised by your original request|unavailable/);
 assert.equal(f.rows('workflow-child').length,0,'no child row for a refused authority');assert.equal(calls.web,0,'no provider call');assert.equal(calls.synth,0);
});

// ---- Packet 3: blocked-fetch cancellation, in-flight privacy/fence changes, citation binding, conservative recovery, legacy fail-closed ----
function deferredWebFetch(calls:Calls,hooks:{onStart:(signal:AbortSignal|undefined)=>Promise<void>}){
 const base=workflowFetch(calls);
 return (async(url:string|URL|Request,init?:RequestInit)=>{
  const body=init?.body?JSON.parse(String(init.body)):{};
  if(Array.isArray(body.tools)&&body.tools.some((tool:Data)=>tool.type==='web_search')){
   calls.web++;const signal=init?.signal??undefined;
   await hooks.onStart(signal);
   // The real researchWeb forwards the child AbortSignal: a blocked provider call must end by abort, never by a late Response.
   await new Promise<void>((_,reject)=>{if(signal?.aborted)return reject(new DOMException('aborted','AbortError'));signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});});
  }
  return base(url,init);
 }) as typeof fetch;
}
test('P3-1 real cancellation aborts a BLOCKED web fetch: cancelWorkflowRun from another caller while fetch awaits init.signal → prompt abort, child cancelled, no evidence/synthesis/restart',async t=>{
 const f=fixture(t);const calls=newCalls();let abortedAt=0,cancelledAt=0;
 globalThis.fetch=deferredWebFetch(calls,{onStart:async signal=>{assert.ok(signal,'the child signal reaches fetch');signal!.addEventListener('abort',()=>{abortedAt=Date.now();},{once:true});setTimeout(async()=>{const run=f.rows('workflow-run')[0];cancelledAt=Date.now();await chat.cancelWorkflowRun('owner',run.id);},30);}});
 const result=await ask('owner',MESSAGE,false,undefined,'current');
 assert.equal(result.workflow?.status,'cancelled');assert.equal(calls.web,1);assert.equal(calls.synth,0);
 assert.ok(abortedAt>0&&abortedAt-cancelledAt<1_500,`abort observed promptly after cancel (${abortedAt-cancelledAt}ms)`);
 const child=f.rows('workflow-child')[0];assert.equal(child.status,'cancelled');assert.deepEqual(child.evidence,[]);
 const again=await research.runResearchChild('owner',child.id,async()=>{throw new Error('must not run');},async()=>null);
 assert.equal(again.status,'cancelled','no restart after cancellation');
 assert.equal(f.rows('workflow-run')[0].status,'cancelled');
});
test('P3-1 in-flight privacy-revision and fence changes (another worker) abort the blocked fetch through the durable watcher before the outer request timeout',async t=>{
 for(const change of ['privacy','fence'] as const){
  const f=fixture(t);const calls=newCalls();let abortedAt=0,changedAt=0;
  globalThis.fetch=deferredWebFetch(calls,{onStart:async signal=>{signal!.addEventListener('abort',()=>{abortedAt=Date.now();},{once:true});setTimeout(()=>{
   changedAt=Date.now();
   if(change==='privacy')f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('privacy','owner','privacy-revision',JSON.stringify({revision:9}),1,1);
   else f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.lease.fence',json_extract(data,'$.lease.fence')+1) WHERE kind='workflow-run'").run();
  },30);}});
  const result=await ask('owner',MESSAGE,false,undefined,'current').catch(error=>({workflow:{status:'error:'+String((error as Error).message).slice(0,40)}}));
  assert.ok(abortedAt>0&&changedAt>0&&abortedAt-changedAt<1_000,`${change}: blocked fetch aborts promptly after the live revision/fence change, before the outer timeout`);assert.equal(calls.synth,0,`${change}: no synthesis`);
  assert.notEqual(result.workflow?.status,'succeeded',change);
  const child=f.rows('workflow-child')[0];assert.equal(child.status,'cancelled',`${change}: child cancelled`);assert.deepEqual(child.evidence,[]);
 }
});
test('P3-2 integration: marker-only url_citation provenance supplies bounded model claim context; missing spans retain an honest limited summary',async t=>{
 const f=fixture(t);const calls=newCalls();const base=workflowFetch(calls);
 globalThis.fetch=(async(url,init)=>{const body=init?.body?JSON.parse(String(init.body)):{};if(Array.isArray(body.tools)&&body.tools.some((tool:Data)=>tool.type==='web_search')){calls.web++;const text='The Example Fair opens on 14 March 2031. 【1†source】';const markerStart=text.indexOf('【');return Response.json({output:[{type:'web_search_call',action:{sources:[{url:'https://example.org/fair'},{url:'https://example.org/parking'}]}},{type:'message',content:[{type:'output_text',text,annotations:[{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:markerStart,end_index:text.length}]},{type:'output_text',text:' Parking is limited.',annotations:[{type:'url_citation',url:'https://example.org/parking',title:'Parking',start_index:5,end_index:2}]}]}]});}return base(url,init);}) as typeof fetch;
 const result=await ask('owner',MESSAGE,false,undefined,'current');
 assert.equal(result.workflow?.status,'succeeded');
 const evidence=f.rows('workflow-child')[0].evidence as Data[];
 assert.deepEqual(evidence.map(e=>[e.url,e.binding,e.snippet]),[['https://example.org/fair','model_claim_context','Model claim context (not a fetched source quote): The Example Fair opens on 14 March 2031. 【1†source】'],['https://example.org/parking','limited_summary','Limited summary (not a fetched source quote; no usable citation span was supplied).']]);
 assert.match(calls.synthInputs[0],/The Example Fair opens on 14 March 2031/,'bounded same-part claim context reaches synthesis');
});
test('P3-3 seeded-run integration: conservative recovery claims a new fence and a fresh child; a crashed child is never re-dispatched and a legacy run without requestText is refused',async t=>{
 const f=fixture(t);const calls=newCalls();globalThis.fetch=workflowFetch(calls);
 const {request}=await store.reserveWorkflowRequest('owner',{conversationId:'current',identity:'client',key:'seed-request-02',canonicalHash:'h',head:null});
 const planning=await store.claimPlanning('owner',request.id,0);
 const plan=childPlan(MESSAGE);
 const validated=validateWorkflowPlan({version:1,family:'research-summary',objective:plan.objective,scope:{selectedSourceIds:null},slots:plan.slots,capabilities:[],steps:plan.steps.map(step=>({...step,inputs:step.inputs.map(input=>Object.fromEntries(Object.entries(input).filter(([,value])=>value!==null)))})),gates:[],budgets:{},template:null} as never,{message:MESSAGE,selectedSourceIds:null,availableCapabilities:new Set(Object.values(WORKFLOW_MODULES).map(m=>m.capability)),notionTargets:[],requestedActions:[]});
 assert.ok(validated.ok,JSON.stringify(validated));
 const run=await store.createRun('owner',{requestId:request.id,conversationId:'current',plan:(validated as Data).plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:planning!.fence,requestText:MESSAGE});
 // Simulate a crash after the claim: the child row is `running` with an elapsed deadline and no worker.
 const claimed=await store.claimRun('owner',run.id);
 const child=await research.createResearchChild('owner',{parentRunId:run.id,parentFence:claimed!.fence,parentPrivacyRevision:0,stepId:'research',publicQuery:'when the Example Fair opens',requestText:MESSAGE,budgetMs:1_000,now:Date.now()-5_000});
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','running','$.attempts',1) WHERE id=?").run(child.id);
 await store.saveRun('owner',claimed!.run,claimed!.fence,true);
 const advanced=await chat.advanceWorkflowRun('owner',run.id);
 // Recovery policy (documented, conservative): the resumed run claims a NEW fence, so the step gets a fresh child identity
 // (one provider call); the crashed worker's child is never re-dispatched — it is cancelled by the fence change / expires.
 assert.equal(calls.web,1,'exactly one fresh provider call under the new fence');
 const stale=await research.runResearchChild('owner',child.id,async()=>{throw new Error('must not run');},async()=>({fence:claimed!.fence,status:'running',leaseUntil:Date.now()+60_000,privacyRevision:0}),{now:Date.now()});
 assert.equal(stale.status,'expired','the interrupted child expires without re-dispatch');
 assert.equal(advanced?.steps.research.status,'succeeded');assert.equal(f.rows('workflow-child').length,2);
 // Legacy run (no requestText): the adapter has no authority and refuses before any row or call.
 const {request:legacyRequest}=await store.reserveWorkflowRequest('owner',{conversationId:'current',identity:'client',key:'seed-request-03',canonicalHash:'h2',head:null});
 const legacyPlanning=await store.claimPlanning('owner',legacyRequest.id,0);
 const legacy=await store.createRun('owner',{requestId:legacyRequest.id,conversationId:'current',plan:(validated as Data).plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:legacyPlanning!.fence});
 const legacyResult=await chat.advanceWorkflowRun('owner',legacy.id);
 assert.equal(legacyResult?.steps.research.status,'failed');assert.equal(f.rows('workflow-child').length,2,'no child row for the legacy run');assert.equal(calls.web,1);
});
test('P3-3 requestText follows the existing forget path: forgetting a memory recalled by the run purges the run (with its requestText) and its research children',async t=>{
 const f=fixture(t);const calls=newCalls();globalThis.fetch=workflowFetch(calls);
 const result=await ask('owner',MESSAGE,false,undefined,'current');
 assert.equal(result.workflow?.status,'succeeded');
 const run=f.rows('workflow-run')[0];assert.equal(run.requestText,MESSAGE);assert.equal(f.rows('workflow-child').length,1);
 const now=Date.now();
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('m1','owner','memory',JSON.stringify({text:'PRIVATE preference',status:'active'}),now,now);
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('recalled','owner','message',JSON.stringify({conversationId:'current',role:'assistant',content:{summary:'earlier answer',sections:[],sources:[],followUp:null},memoryIds:['m1']}),now,now);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.lineage.contextMessageRefs',json('[{\"id\":\"recalled\"}]')) WHERE kind='workflow-run'").run();
 const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
 const forgotten=await forgetPrivateRecord('owner','memory','m1');
 assert.ok(forgotten.ok);
 assert.equal(f.rows('workflow-run').length,0,'the run and its requestText are purged');
 assert.equal(f.rows('workflow-child').length,0,'research children are purged with their parent');
 // The owner's own chat message is theirs to keep; no derived record (run, child, capture) retains the request text.
 assert.ok(!JSON.stringify(f.sqlite.prepare("SELECT data FROM records WHERE kind NOT IN ('message')").all()).includes('requestText'),'no derived record retains requestText');
});
