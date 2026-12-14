import type {Data} from '../lib/oron/store';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const environment:Data={OPENAI_API_KEY:'fixture-key',SITE_ORIGIN:'https://oron.example.test',MODEL_FIRST_ROUTER:'false'};(globalThis as unknown as Data).__oronWorkflowTestEnv=environment;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-workflow-test:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-workflow-test:identity',shortCircuit:true};if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-workflow-test:env')return {format:'module',source:'export const env=globalThis.__oronWorkflowTestEnv;export const waitUntil=(work)=>globalThis.__oronWorkflowTestEnv.webBackground?.push(work);',shortCircuit:true};if(url==='oron-workflow-test:identity')return {format:'module',source:'export async function getChatGPTUser(){return globalThis.__oronWorkflowTestEnv.webUser??null;}',shortCircuit:true};return next(url,context);}});
const {ask:rawAsk}=await import('../lib/oron/agent.ts');
const ask=async(...args:Parameters<typeof rawAsk>)=>await rawAsk(...args) as Awaited<ReturnType<typeof rawAsk>>&{workflow?:{requestId:string;runId:string|null;status:string;reused:string|null}};
const {seal}=await import('../lib/oron/store.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {advanceWorkflowRun}=await import('../lib/oron/workflow-chat.ts');
const {evaluateTemplate}=await import('../lib/oron/workflow-learning.ts');
const {disableTemplate,listTemplates,getRun}=await import('../lib/oron/workflow-store.ts');
const {validateWorkflowPlan,parameterizePlan,requestedActionKinds,reviewedOrderFromTurn,WORKFLOW_MODULES,WORKFLOW_LIMITS}=await import('../lib/oron/workflow-contracts.ts');
const {allowLinkedPageStep,routeWorkflow,openAiPlanner,planWithModel,workflowEligible}=await import('../lib/oron/workflow-planner.ts');

test('model-selected workflow writes require separate, current owner instructions and preserve explicit order',()=>{
 const calendar={kind:'calendar',instruction:'Add it to my calendar'};
 const email={kind:'email',instruction:'email the summary to friend@example.test'};
 const implicit={kind:'email',instruction:'let friend@example.test know'};
 const ordered='Add it to my calendar and then email the summary to friend@example.test.';
 assert.deepEqual(reviewedOrderFromTurn(ordered,{actions:[calendar,email]}),['calendar','email']);
 assert.deepEqual(reviewedOrderFromTurn('Add it to my calendar and let friend@example.test know.',{actions:[calendar,implicit]}),['calendar','email']);
 assert.deepEqual(reviewedOrderFromTurn('Check my Gmail and Drive for the dates.',{actions:[]}),[]);
 assert.equal(reviewedOrderFromTurn(ordered,{actions:[email,calendar]}),null);
 assert.equal(reviewedOrderFromTurn(ordered,{actions:[calendar]}),null);
 assert.equal(reviewedOrderFromTurn(ordered,{actions:[calendar,email,email]}),null);
 assert.equal(reviewedOrderFromTurn('Do not email the summary to friend@example.test.',{actions:[email]}),null);
 assert.equal(reviewedOrderFromTurn('Maya said to email the summary to friend@example.test.',{actions:[email]}),null);
 assert.equal(reviewedOrderFromTurn('Summarize this: “email the summary to friend@example.test.”',{actions:[email]}),null);
 assert.equal(reviewedOrderFromTurn('Show the steps in this chat to email the summary to friend@example.test.',{actions:[email]}),null);
});

test('workflow planner withholds credentials from the current turn before model submission',async()=>{
 const fixturePassword='SampleOnly1111';
 const planner=openAiPlanner({apiKey:'fixture',model:'fixture',fetcher:async(_url,init)=>{
  const input=JSON.parse(JSON.parse(String(init?.body)).input);
  assert.match(input.request,/Compare my notes and Drive research/);
  assert.match(input.request,/\[credential withheld\]/);
  assert.ok(!input.request.includes(fixturePassword));
  return out({status:'needs_input',question:'Which document?'});
 }});
 assert.ok(planner);
 const result=await planner({
  message:`Compare my notes and Drive research. My password is "${fixturePassword}".`,family:'cross-source-brief',
  recentMessages:[],capabilities:[],notionTargets:[],candidate:null,previousError:null,
 });
 assert.equal(result.status,'ok');
});

test('linked-page capability follows the requested research depth',()=>{
 assert.equal(allowLinkedPageStep('Search the web for what IANA reserves example.org for, and then summarise its purpose in one sentence.'),false);
 assert.equal(allowLinkedPageStep('Search the web for the Moon landing and then summarise. Do not open linked pages.'),false);
 assert.equal(allowLinkedPageStep('Search the web for the Apollo landing and read the original page, then summarise the findings.'),true);
 assert.equal(allowLinkedPageStep('Search Gmail and follow the link in the invitation.'),true);
});

type Stmt={bind:(...v:SQLInputValue[])=>Stmt;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
test('a planner demanding unnecessary linked pages can still complete an explicit search summary',async()=>{
 const message='Search the web for what IANA reserves example.org for, and then summarise its purpose in one sentence.';
 const capabilities=['web.search','reasoning.synthesize'];
 const input={message,family:'research-summary' as const,recentMessages:[],capabilities,notionTargets:[],candidate:null};
 const ctx={message,availableCapabilities:new Set(capabilities),selectedSourceIds:null,requestedActions:[],notionTargets:[]};
 const planner=async()=>({status:'ok' as const,output:{status:'unsupported',unsupported:['links.read']}});
 const outcome=await planWithModel(planner,input,ctx);
 assert.equal(outcome.kind,'plan');
 if(outcome.kind==='plan'){
  assert.deepEqual(outcome.plan.steps.map(step=>step.module),['web.research','evidence.synthesize']);
  assert.equal(outcome.plan.slots.find(slot=>slot.type==='public_query')?.value,'what IANA reserves example.org for');
 }
 const scoped=await planWithModel(planner,input,{...ctx,selectedSourceIds:['private-note']});
 assert.equal(scoped.kind,'unsupported');
});
function fixture(t:{after:(fn:()=>void)=>void},learning=true,filename=':memory:'){
 let sqlite=new DatabaseSync(filename);t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Stmt=>({bind:(...b)=>prepare(sql,b),first:async()=>(sqlite.prepare(sql).get(...values) as Data)||null,all:async()=>({results:sqlite.prepare(sql).all(...values) as Data[]}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Stmt[])=>{sqlite.exec('BEGIN');try{const r=[];for(const s of statements)r.push(await s.run());sqlite.exec('COMMIT');return r;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 environment.TOKEN_ENCRYPTION_KEY=btoa('0'.repeat(32));
 const insert=(id:string,kind:string,data:unknown,time=1)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),time,time);
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 const setSettings=(value:Data)=>sqlite.prepare('INSERT INTO keys VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('settings:owner',JSON.stringify(value));
 setSettings({memoryLearning:{enabled:learning}});
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const count=(kind:string)=>Number((sqlite.prepare('SELECT COUNT(*) AS n FROM records WHERE kind=?').get(kind) as Data).n);
 const rows=(kind:string)=>(sqlite.prepare('SELECT id,data FROM records WHERE kind=?').all(kind) as Array<{id:string;data:string}>).map(row=>({id:row.id,...JSON.parse(row.data)}));
 return {sqlite,insert,setSettings,count,rows,reopen:()=>{sqlite.close();sqlite=new DatabaseSync(filename);}};
}
const out=(value:unknown)=>Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}],usage:{input_tokens:10,output_tokens:10}});
const classifierNone=()=>Response.json({output:[{type:'function_call',name:'classify_action_turn',call_id:'c',arguments:JSON.stringify({intent:'none',kind:null})}]});
const slotIn=(name:string,slot:string)=>({name,source:'slot',value:null,slot,fromStep:null,field:null});
const stepIn=(name:string,fromStep:string,field:string)=>({name,source:'step',value:null,slot:null,fromStep,field});
const litIn=(name:string,value:string)=>({name,source:'literal',value,slot:null,fromStep:null,field:null});
const publicQueryOf=(message:string)=>message.replace(/^(?:search the web for|look it up online:|research the web for)\s*/i,'').split(/\s+(?:and\s+)?then\b|[.?]/i)[0]!.trim();
const researchPlan=(message:string)=>({status:'plan',question:null,unsupported:[],family:'research-summary',objective:'Summarise public research',slots:[{name:'q',type:'request_text',value:message},{name:'pq',type:'public_query',value:publicQueryOf(message)}],steps:[
 {id:'research',module:'web.research',version:2,dependsOn:[],inputs:[slotIn('query','pq')],required:true},
 {id:'answer',module:'evidence.synthesize',version:1,dependsOn:['research'],inputs:[stepIn('evidence','research','evidence'),slotIn('question','q')],required:true}]});

type Calls={planner:number;plannerInputs:Data[];web:number;synth:number;other:string[]};
function researchFetch(calls:Calls,options:{planner?:(message:string)=>unknown}={}){
 return (async(url:string|URL|Request,init?:RequestInit)=>{
  const target=new URL(String(url));
  if(target.hostname!=='api.openai.com'){calls.other.push(target.href);throw new Error('unexpected network '+target.href);}
  const body=JSON.parse(String(init?.body));
  if(Array.isArray(body.tools)&&body.tools.some((tool:Data)=>tool.name==='classify_action_turn'))return classifierNone();
  if(body.text?.format?.name==='oron_workflow_plan'){calls.planner++;const input=JSON.parse(body.input);calls.plannerInputs.push(input);return out(options.planner?options.planner(input.request):researchPlan(input.request));}
  if(Array.isArray(body.tools)&&body.tools.some((tool:Data)=>tool.type==='web_search')){calls.web++;assert.ok(!JSON.stringify(body).includes('PRIVATE'),'public research receives no private context');const text='The Example Fair opens on 14 March 2031. 【1†source】';return Response.json({output:[{type:'web_search_call',action:{sources:[{url:'https://example.org/fair'}]}},{type:'message',content:[{type:'output_text',text,annotations:[{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:40,end_index:text.length}]}]}]});}
  if(body.text?.format?.name==='oron_workflow_synthesis'){calls.synth++;assert.match(body.instructions,/do not use the em dash character/);assert.match(body.instructions,/Preserve punctuation exactly in source titles/);return out({abstained:false,summary:'The Example Fair opens on 14 March 2031.',points:[{text:'Opens 14 March 2031.',evidenceIds:['web-1']}]});}
  if(body.text?.format?.name==='personal_memory_facts')return new Response('{}',{status:503});
  calls.other.push(body.text?.format?.name||'unknown-model-call');throw new Error('unexpected model call');
 }) as typeof fetch;
}
const newCalls=():Calls=>({planner:0,plannerInputs:[],web:0,synth:0,other:[]});

test('unit: validator rejects cyclic, unknown, invalid-reference, unrequested-write, private-to-web and over-budget plans',()=>{
 const ctx={message:'Search the web for the fair and then summarise it.',selectedSourceIds:null,availableCapabilities:new Set(Object.values(WORKFLOW_MODULES).map(m=>m.capability)),notionTargets:[],requestedActions:[] as never[]};
 const base=(steps:unknown[],extra:Data={})=>({version:1,family:'research-summary',objective:'x',scope:{selectedSourceIds:null},slots:[{name:'q',type:'request_text',value:'fair'},{name:'pq',type:'public_query',value:'the fair'}],capabilities:[],steps,gates:[],budgets:{},template:null,...extra});
 const web={id:'research',module:'web.research',version:2,dependsOn:[],inputs:[{name:'query',source:'slot',slot:'pq'}],required:true};
 const synth={id:'answer',module:'evidence.synthesize',version:1,dependsOn:['research'],inputs:[{name:'evidence',source:'step',fromStep:'research',field:'evidence'},{name:'question',source:'slot',slot:'q'}],required:true};
 assert.equal(validateWorkflowPlan(base([web,synth]),ctx).ok,true);
 assert.match((validateWorkflowPlan(base([{...web,dependsOn:['answer']},synth]),ctx) as Data).reason,/cyclic/);
 assert.match((validateWorkflowPlan(base([{...web,module:'shell.run'}]),ctx) as Data).reason,/unknown module/);
 assert.match((validateWorkflowPlan(base([web,{...synth,inputs:[{name:'evidence',source:'step',fromStep:'research',field:'summary'},{name:'question',source:'slot',slot:'q'}]}]),ctx) as Data).reason,/output reference/);
 assert.match((validateWorkflowPlan(base([web,{...synth,dependsOn:[]}]),ctx) as Data).reason,/declared dependency/);
 assert.match((validateWorkflowPlan(base([web,synth,{id:'send',module:'action.email',version:1,dependsOn:['answer'],inputs:[{name:'to',source:'slot',slot:'q'},{name:'subject',source:'literal',value:'Hi'},{name:'body',source:'step',fromStep:'answer',field:'summary'}],required:true}],{family:'research-and-capture'}),ctx) as Data).reason,/slot type|unrequested/);
 assert.match((validateWorkflowPlan(base([web,synth,{id:'leak',module:'web.research',version:2,dependsOn:['answer'],inputs:[{name:'query',source:'step',fromStep:'answer',field:'summary'}],required:true}]),ctx) as Data).reason,/cannot come from step/);
 assert.match((validateWorkflowPlan(base(Array.from({length:13},(_,i)=>({...web,id:`s${i}`}))),ctx) as Data).reason,/budget/);
 assert.match((validateWorkflowPlan({...base([web,synth]),extra:1},ctx) as Data).reason,/unknown or missing/);
 assert.deepEqual((validateWorkflowPlan(base([web,synth]),{...ctx,availableCapabilities:new Set(['reasoning.synthesize'])}) as Data).unsupported,['Research the public web']);
 // A destination must appear in the request; an invented address is refused.
 const emailCtx={...ctx,message:'Search the web for the fair and email it to a@example.test',requestedActions:requestedActionKinds('Search the web for the fair and email it to a@example.test')};
 assert.deepEqual(emailCtx.requestedActions,['email']);
 const send=(to:string)=>base([web,synth,{id:'send',module:'action.email',version:1,dependsOn:['answer'],inputs:[{name:'to',source:'slot',slot:'to'},{name:'subject',source:'literal',value:'Fair'},{name:'body',source:'step',fromStep:'answer',field:'summary'}],required:true}],{family:'research-and-capture',slots:[{name:'q',type:'request_text',value:'fair'},{name:'pq',type:'public_query',value:'the fair'},{name:'to',type:'email_address',value:to}]});
 assert.equal(validateWorkflowPlan(send('a@example.test'),emailCtx).ok,true);
 assert.match((validateWorkflowPlan(send('b@example.test'),emailCtx) as Data).reason,/must appear/);
 assert.equal(workflowEligible('Hello there, how are you today?',{hasAttachments:false,continuation:false,controlIntent:false,generatedPrompt:false,linkedResearch:false}),false);
});

test('unit: parameterized templates hold no instance values; modules can be substituted only as new versions',async()=>{
 const plan=validateWorkflowPlan({version:1,family:'research-and-capture',objective:'x',scope:{selectedSourceIds:null},slots:[{name:'q',type:'request_text',value:'Find PRIVATE_QUERY and email to friend@example.test'},{name:'to',type:'email_address',value:'friend@example.test'}],capabilities:[],steps:[
  {id:'mail',module:'gmail.search',version:1,dependsOn:[],inputs:[{name:'query',source:'slot',slot:'q'}],required:true},
  {id:'answer',module:'evidence.synthesize',version:1,dependsOn:['mail'],inputs:[{name:'evidence',source:'step',fromStep:'mail',field:'evidence'},{name:'question',source:'slot',slot:'q'}],required:true},
  {id:'send',module:'action.email',version:1,dependsOn:['answer'],inputs:[{name:'to',source:'slot',slot:'to'},{name:'subject',source:'literal',value:'PRIVATE_SUBJECT'},{name:'body',source:'step',fromStep:'answer',field:'summary'}],required:true}],gates:[],budgets:{},template:null},
  {message:'Find PRIVATE_QUERY and email to friend@example.test',selectedSourceIds:null,availableCapabilities:new Set(Object.values(WORKFLOW_MODULES).map(m=>m.capability)),notionTargets:[],requestedActions:['email']});
 assert.ok(plan.ok);
 const artifact=await parameterizePlan((plan as Data).plan);
 assert.ok(artifact);const text=JSON.stringify(artifact);
 for(const secret of ['PRIVATE_QUERY','PRIVATE_SUBJECT','friend@example.test'])assert.ok(!text.includes(secret),secret);
 const swapped=structuredClone((plan as Data).plan);swapped.steps[0].module='sources.search';
 assert.notEqual((await parameterizePlan(swapped))!.artifactHash,artifact!.artifactHash,'a substituted read module is a different version');
});

test('unit: planner timeout and malformed output have bounded honest fallback',async()=>{
 const ctx={message:'Search the web for the fair and then summarise it.',selectedSourceIds:null,availableCapabilities:new Set(['web.search','reasoning.synthesize']),notionTargets:[],requestedActions:[] as never[]};
 let calls=0;
 const malformed=await planWithModel(async()=>{calls++;return {status:'ok',output:{status:'plan',steps:[{id:'x'}]}};},{message:ctx.message,family:'research-summary',recentMessages:[],capabilities:[],notionTargets:[],candidate:null},ctx);
 assert.equal(malformed.kind,'failed');assert.equal(calls,3,'one plan plus at most two replans');
 const timeout=await planWithModel(async()=>({status:'timeout'}),{message:ctx.message,family:'research-summary',recentMessages:[],capabilities:[],notionTargets:[],candidate:null},ctx);
 assert.equal(timeout.kind,'failed');assert.equal(timeout.planningCalls,1);
});

test('ask(): unseen request -> validated model plan -> real adapter execution -> verified result -> candidate; repeats reuse, evaluation promotes, direct reuse skips planning',async t=>{
 const {count,rows,sqlite}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const first=await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
 assert.equal(first.workflow?.status,'succeeded');assert.equal(calls.planner,1);assert.equal(calls.web,1);assert.equal(calls.synth,1);assert.deepEqual(calls.other,[]);
 assert.equal(calls.plannerInputs[0].candidateWorkflow,null,'novel request plans without a candidate');
 assert.match(first.reply.summary,/14 March 2031/);assert.deepEqual(first.reply.sources.map(s=>s.url),['https://example.org/fair']);
 const saved=rows('message').find(m=>m.role==='assistant');assert.equal(saved?.workflowRunId,first.workflow?.runId);
 assert.equal(count('workflow-template-lifecycle'),1,'a verified real run becomes a candidate');
 const template=(await listTemplates('owner'))[0]!;assert.equal(template.lifecycle.state,'candidate');assert.ok(!JSON.stringify(template.version).includes('Example Fair'),'template stores no instance data');
 // Paraphrased repeats are planned with the candidate graph and fresh bindings.
 const second=await ask('owner','Look it up online: when does the Example Fair open? Then summarise.',false,undefined,'current');
 assert.equal(second.workflow?.reused,'candidate');assert.ok(calls.plannerInputs[1].candidateWorkflow,'candidate assists the planner');
 assert.ok(!JSON.stringify(calls.plannerInputs[1].candidateWorkflow).includes('Example Fair opens'),'no prior instance text is passed');
 await ask('owner','Research the web for the Example Fair opening and then summarise it for me.',false,undefined,'current');
 let lifecycle=(await listTemplates('owner'))[0]!.lifecycle;assert.equal(new Set(lifecycle.successRequestIds).size,3);assert.equal(lifecycle.state,'candidate','three successes alone never promote');
 const evaluation=await evaluateTemplate('owner',template.version.id);
 assert.equal(evaluation.status,'evaluated');assert.equal((evaluation as Data).evaluation.passed,true);
 lifecycle=(await listTemplates('owner'))[0]!.lifecycle;assert.equal(lifecycle.state,'verified');
 assert.equal(new Set(lifecycle.successRequestIds).size,3,'fixture evaluation runs never count as real successes');
 const plannerBefore=calls.planner;
 const direct=await ask('owner','Search the web for when the Example Garden Show opens and then summarise it.',false,undefined,'current');
 assert.equal(calls.planner,plannerBefore,'a qualified verified version reuses without the planning call');assert.equal(direct.route.reason,'verified_workflow_reuse');assert.equal(direct.workflow?.status,'succeeded');
 // A misleading similar request with a different target (an external write) refuses the cached route.
 calls.plannerInputs.length=0;
 globalThis.fetch=researchFetch(calls,{planner:()=>({status:'needs_input',question:'Which calendar time?',unsupported:[],family:'research-and-capture',objective:'x',slots:[],steps:[]})});
 await ask('owner','Search the web for when the Example Fair opens and then add it to my calendar.',false,undefined,'current');
 assert.equal(calls.plannerInputs[0]?.candidateWorkflow,null,'different effect never reuses the template');
 // Disabling removes it from routing immediately.
 await disableTemplate('owner',template.version.id);
 globalThis.fetch=researchFetch(calls);calls.plannerInputs.length=0;
 await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
 assert.equal(calls.plannerInputs[0]?.candidateWorkflow,null);
 void sqlite;
});

test('ask(): learning off still plans on request but never creates or reuses templates; owner isolation holds',async t=>{
 const {count,sqlite}=fixture(t,false);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const result=await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
 assert.equal(result.workflow?.status,'succeeded');assert.equal(count('workflow-template-lifecycle'),0);
 sqlite.prepare("UPDATE records SET owner='other' WHERE kind LIKE 'workflow-%'").run();
 assert.equal(await getRun('owner',result.workflow!.runId!),null,'foreign runs are invisible');
});

test('ask(): unavailable capability in selected-source scope yields an honest unsupported reply and no run',async t=>{
 const {count,insert}=fixture(t);
 insert('notes','source',{provider:'note',title:'Notes',content:'Saved',status:'ready',revision:1});
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const result=await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,['notes'],'current');
 assert.equal(count('workflow-run'),0);assert.match(result.reply.summary,/could not plan/i);assert.match(result.reply.summary,/public web/i);
 assert.equal(calls.web,0);
});

test('ask(): planner sees up to ten eligible messages, loaded independently of retrieval gating and filtered by selected sources',async t=>{
 const {insert}=fixture(t);
 insert('notes','source',{provider:'note',title:'Notes',content:'Saved',status:'ready',revision:1});
 for(let i=0;i<14;i++)insert(`m${i}`,'message',{conversationId:'current',role:i%2?'assistant':'user',content:i===12?'PRIVATE_UNSELECTED':`turn ${i}`,sourceIds:i===12?['other-source']:['notes'],sourceRevisions:i===12?[{id:'other-source',revision:1}]:[{id:'notes',revision:1}]},10+i);
 const calls=newCalls();
 globalThis.fetch=researchFetch(calls,{planner:()=>({status:'needs_input',question:'Which notes?',unsupported:[],family:'cross-source-brief',objective:'x',slots:[],steps:[]})});
 await ask('owner','Check my saved notes and my Gmail, then summarise the deadline.',false,['notes'],'current');
 const recent=calls.plannerInputs[0].recentMessages as Array<{content:string}>;
 assert.equal(recent.length,10);assert.ok(!JSON.stringify(recent).includes('PRIVATE_UNSELECTED'),'selected-source isolation');
 assert.equal(recent.at(-1)?.content,'turn 13');
 calls.plannerInputs.length=0;
 await ask('owner','Check my saved notes and my Gmail, then summarise the deadline again.',false,undefined,'current');
 assert.equal((calls.plannerInputs[0].recentMessages as unknown[]).length,10,'unscoped entry also supplies ten eligible messages');
});

async function captureFixture(t:{after:(fn:()=>void)=>void}){
 const f=fixture(t);
 f.setSettings({memoryLearning:{enabled:true},googleAccessToken:await seal('fixture-google','owner'),googleRefreshToken:await seal('fixture-refresh','owner'),googleExpires:Date.now()+3_600_000,googleScopes:['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/gmail.send']});
 f.insert('mail','source',{provider:'gmail',title:'Inbox',content:'',status:'ready',revision:1,selection:{query:'in:inbox',limit:100}});
 return f;
}
const outWorkflowSelection=(actions:Array<{kind:string;instruction:string}>)=>Response.json({output:[{type:'function_call',name:'plan_reviewed_workflow',arguments:JSON.stringify({actions})}]});
const capturePlan={status:'plan',question:null,unsupported:[],family:'research-and-capture',objective:'Capture the expo',slots:[{name:'q',type:'request_text',value:'Example Expo'},{name:'to',type:'email_address',value:'friend@example.test'}],steps:[
 {id:'mail',module:'gmail.search',version:1,dependsOn:[],inputs:[slotIn('query','q')],required:true},
 {id:'event',module:'evidence.extract_event',version:1,dependsOn:['mail'],inputs:[stepIn('evidence','mail','evidence')],required:true},
 {id:'cal',module:'action.calendar',version:1,dependsOn:['event'],inputs:[stepIn('title','event','title'),stepIn('start','event','start'),stepIn('end','event','end'),stepIn('timeZone','event','timeZone')],required:true},
 {id:'send',module:'action.email',version:1,dependsOn:['cal'],inputs:[slotIn('to','to'),litIn('subject','Example Expo added'),stepIn('body','cal','receiptUrl')],required:true}]};
function captureFetch(state:{planner:number;writes:number;gmail:number},expo="Example Expo"){
 return (async(url:string|URL|Request,init?:RequestInit)=>{
  const target=new URL(String(url));
  if(target.hostname==='api.openai.com'){
   const body=JSON.parse(String(init?.body));
   if(Array.isArray(body.tools)&&body.tools.some((tool:Data)=>tool.name==='classify_action_turn'))return classifierNone();
   if(body.text?.format?.name==='oron_workflow_plan'){state.planner++;return out({...capturePlan,slots:[{...capturePlan.slots[0],value:expo},capturePlan.slots[1]]});}
   if(body.text?.format?.name==='gmail_queries')return out({queries:[expo]});
   if(body.text?.format?.name==='oron_workflow_event')return out({found:true,title:expo,start:'2031-05-03T10:00:00+01:00',end:'2031-05-03T16:00:00+01:00',timeZone:'Europe/London',location:null,evidenceId:'gmail:expo1',quote:'3 May 2031 from 10:00 to 16:00'});
   if(body.text?.format?.name==='personal_memory_facts')return new Response('{}',{status:503});
   throw new Error('unexpected model call '+body.text?.format?.name);
  }
  if(init?.method&&init.method!=='GET'){state.writes++;throw new Error('no provider writes in this test');}
  if(target.hostname==='gmail.googleapis.com'){
   if(target.pathname.endsWith('/profile'))return Response.json({emailAddress:'owner@example.test'});
   state.gmail++;
   if(target.pathname.endsWith('/messages'))return Response.json({messages:[{id:'expo1'}]});
   return Response.json({id:'expo1',threadId:'t',internalDate:'1900000000000',payload:{mimeType:'text/plain',headers:[{name:'Subject',value:expo},{name:'From',value:'events@example.test'},{name:'Date',value:'1 April 2031'}],body:{data:Buffer.from(expo+' runs 3 May 2031 from 10:00 to 16:00 London time.').toString('base64url')}}});
  }
  if(target.hostname==='www.googleapis.com'||target.hostname==='tasks.googleapis.com')return Response.json({items:[]});
  throw new Error('unexpected network '+target.href);
 }) as typeof fetch;
}

test('a reviewed plan with verified connectors retries a model request for a redundant Calendar verifier',async()=>{
 const message='Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const reviewedOrder=['calendar','email'] as const;
 const capabilities=['gmail.read','reasoning.extract','action.calendar','action.email'];
 const input={message,family:'research-and-capture' as const,recentMessages:[],capabilities,notionTargets:[],candidate:null,reviewedOrder};
 const result=await planWithModel(async({previousError})=>{
  if(!previousError)return {status:'ok',output:{status:'unsupported',unsupported:['Calendar event verification']}};
  assert.match(previousError,/built-in approval and verified readback/);
  return {status:'ok',output:capturePlan};
 },input,{message,availableCapabilities:new Set(capabilities),selectedSourceIds:null,requestedActions:reviewedOrder,notionTargets:[],reviewedOrder});
 assert.equal(result.kind,'plan');
 assert.equal(result.planningCalls,2);
});

test('a reviewed plan reports the unavailable Tasks permission before making either draft',async t=>{
 const {rows}=await captureFixture(t);
 environment.MODEL_FIRST_ROUTER='true';
 t.after(()=>{environment.MODEL_FIRST_ROUTER='false';});
 const counts={planner:0,writes:0,gmail:0};
 const delegated=captureFetch(counts);
 globalThis.fetch=(async(input,init)=>{
  if(new URL(String(input)).hostname==='api.openai.com'&&JSON.parse(String(init?.body)).tools?.some((tool:Data)=>tool.name==='plan_reviewed_workflow')){
   return outWorkflowSelection([
    {kind:'calendar',instruction:'Create a Google Calendar event called'},
    {kind:'task',instruction:'draft a Google Task called'},
   ]);
  }
  return delegated(input,init);
 }) as typeof fetch;
 const message='Create a Google Calendar event called “Calendar test” on 17 December 2031, 3–3:15 pm. After that event is verified, draft a Google Task called “Task test” in my default list.';
 const result=await ask('owner',message,false,undefined,'current');
 assert.equal(result.reply.summary,'Turn on Google Tasks access in Drafts, then send this again');
 assert.deepEqual(result.actionIds,[]);
 assert.equal(rows('workflow-run').length,0);
 assert.deepEqual(counts,{planner:0,writes:0,gmail:0});
});

test('reviewed draft acknowledgement recovers by the same key without publishing an unverified result', async t => {
 const { ActionError } = await import('../lib/oron/actions-store.ts');
 const { HttpError } = await import('../lib/oron/auth.ts');
 const scenarios = [
  { name: 'normal insert', faults: [], initial: 'awaiting_approval', final: 'awaiting_approval', inserts: 1, drafts: 1 },
  { name: 'lost acknowledgement after commit', faults: ['after'], initial: 'running', final: 'awaiting_approval', inserts: 1, drafts: 1 },
  { name: 'lost acknowledgement on the final permitted invocation', faults: ['after'], initial: 'running', final: 'awaiting_approval', inserts: 1, drafts: 1, callCap: true },
  { name: 'lost acknowledgement and unavailable recovery lookup', faults: ['after'], initial: 'running', final: 'awaiting_approval', inserts: 1, drafts: 1, lookupFailure: true },
  { name: 'lost acknowledgement before commit', faults: ['before'], initial: 'running', final: 'awaiting_approval', inserts: 2, drafts: 1 },
  { name: 'two interruptions before commit', faults: ['before', 'before'], initial: 'running', final: 'partial', inserts: 2, drafts: 0 },
  { name: 'cancel after commit without acknowledgement', faults: ['after'], initial: 'running', final: 'cancelled', inserts: 1, drafts: 0 },
  { name: 'Google account changes between lineage recheck and draft creation', faults: ['before'], initial: 'running', final: 'partial', inserts: 1, drafts: 0, switchAccount: true },
  { name: 'definitive repository rejection', faults: ['reject'], initial: 'partial', final: 'partial', inserts: 1, drafts: 0 },
 ] as const;
 for (const scenario of scenarios) await t.test(scenario.name, async t => {
  const { rows, sqlite } = await captureFixture(t);
  const calls = { planner: 0, writes: 0, gmail: 0 };
  globalThis.fetch = captureFetch(calls);
  const database = environment.DB as { prepare: (sql: string) => Stmt };
  const prepare = database.prepare;
  const attemptedIds: SQLInputValue[] = [];
  let failLookup = false;
  database.prepare = sql => {
   const statement = prepare(sql);
   if ('callCap' in scenario && sql.startsWith("INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'workflow-run'")) {
    return { ...statement, bind: (...values) => {
     const run = JSON.parse(String(values[2]));
     run.budget.invocations = WORKFLOW_LIMITS.maxInvocations - 3;
     values[2] = JSON.stringify(run);
     return statement.bind(...values);
    } };
   }
   if (sql === "SELECT * FROM records WHERE owner=? AND kind='action' AND id=?") {
    return { ...statement, bind: (...values) => {
     const bound = statement.bind(...values);
     return { ...bound, first: async () => {
      if (failLookup) throw new Error('fixture: keyed action lookup unavailable');
      return bound.first();
     } };
    } };
   }
   if (!sql.startsWith("INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'action'")) return statement;
   return { ...statement, bind: (...values) => {
    const bound = statement.bind(...values);
    return { ...bound, run: async () => {
     const fault = scenario.faults[attemptedIds.length];
     attemptedIds.push(values[0]!);
     if (fault === 'reject') throw new ActionError(409, 'This exact draft cannot be prepared.');
     if (fault === 'before') throw Object.assign(new Error('fixture: storage interrupted before commit'), { status: 409 });
     const result = await bound.run();
     if (fault === 'after') {
      assert.equal(result.meta.changes, 1);
      throw new Error('fixture: storage committed and lost its acknowledgement');
     }
     return result;
    } };
   } };
  };
  t.after(() => { database.prepare = prepare; });

  const message = 'Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
  const first = await ask('owner', message, false, undefined, 'current');
  assert.ok(first.workflow?.runId);
  assert.equal(first.workflow.status, scenario.initial);
  assert.equal(first.completion.status, scenario.initial === 'awaiting_approval' ? 'approval_required' : 'incomplete');
  if ('callCap' in scenario) assert.equal((await getRun('owner', first.workflow.runId))?.budget.invocations, WORKFLOW_LIMITS.maxInvocations);
  if ('lookupFailure' in scenario) {
   failLookup = true;
   await assert.rejects(advanceWorkflowRun('owner', first.workflow.runId), /keyed action lookup unavailable/);
   failLookup = false;
   assert.equal((await getRun('owner', first.workflow.runId))?.status, 'running');
   assert.equal(attemptedIds.length, 1, 'an unavailable lookup permits no new insert');
   // Move past the interrupted worker's lease without sleeping.
   sqlite.prepare("UPDATE records SET data=json_set(data,'$.lease.until',1) WHERE id=?").run(first.workflow.runId);
  }
  if ('switchAccount' in scenario) {
   const interrupted = await getRun('owner', first.workflow.runId);
   assert.ok(interrupted);
   assert.ok(interrupted.lineage.connections?.some(connection => connection.provider === 'google'));
   const adapters = chatModule.defaultWorkflowAdapters('owner', {
    conversationId: 'current', selectedSourceIds: null, fence: interrupted.lease.fence + 1,
   });
   const createAction = adapters.createAction;
   let rejection: unknown;
   adapters.createAction = async (...args) => {
    const replacement = await seal('fixture-reconnected-google', 'owner');
    sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleRefreshToken',?) WHERE key='settings:owner'").run(replacement);
    try {
     return await createAction(...args);
    } catch (error) {
     rejection = error;
     throw error;
    }
   };
   const rejected = await advanceWorkflowRun('owner', first.workflow.runId, { adapters });
   assert.ok(rejection instanceof HttpError);
   assert.equal(rejection.status, 409);
   assert.equal(rejected?.status, 'partial', 'a typed connection rejection settles on this attempt');
   assert.equal(rejected?.steps.cal?.status, 'failed');
  }
  if (scenario.final === 'cancelled') await store.cancelRun('owner', first.workflow.runId);
  for (let tick = 0; tick < 3; tick++) {
   await Promise.all([advanceWorkflowRun('owner', first.workflow.runId), advanceWorkflowRun('owner', first.workflow.runId)]);
  }
  const final = await getRun('owner', first.workflow.runId);
  const drafts = rows('action').filter(row => row.status === 'draft');
  assert.equal(final?.status, scenario.final);
  assert.equal(attemptedIds.length, scenario.inserts);
  assert.equal(new Set(attemptedIds).size, 1, 'all insert attempts use the original deterministic row id');
  assert.equal(drafts.length, scenario.drafts);
  if (scenario.drafts) {
   assert.deepEqual(final?.actionIds, [drafts[0]!.id]);
   const { readWorkflowProgress } = await import('../lib/oron/workflow-progress.ts');
   const review = await readWorkflowProgress('owner', 'current', 'Show the latest plan for review', { target: 'latest', operation: 'review' });
   assert.equal(review.completion, 'approval_required');
   assert.deepEqual(review.actionIds, [drafts[0]!.id]);
   assert.deepEqual(review.reply.sources, [], 'a review draft supplies no provider receipt');
  }
  if (scenario.final === 'cancelled') assert.equal(rows('action')[0]?.status, 'cancelled');
  assert.equal(final?.steps.cal?.verified, undefined);
  assert.equal(calls.writes, 0);
 });
});

test('ask(): multi-action request makes separate exact drafts; the dependent action receives only the first verified receipt; no approval means no writes',async t=>{
 const {rows,sqlite}=await captureFixture(t);
 const state={planner:0,writes:0,gmail:0};globalThis.fetch=captureFetch(state);
 const message='Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const result=await ask('owner',message,false,undefined,'current');
 if(result.workflow?.status!=='awaiting_approval')console.log('DEBUG',JSON.stringify((await getRun('owner',result.workflow!.runId!))?.steps));
 assert.equal(result.workflow?.status,'awaiting_approval');assert.equal(result.actionIds.length,1,'only the first action is drafted');
 assert.equal(result.completion.status,'approval_required');assert.equal(state.writes,0,'no approval => no writes');
 const runId=result.workflow!.runId!;
 const [calendar]=rows('action');assert.equal(calendar.payload.kind,'calendar');assert.equal(calendar.status,'draft');assert.equal(calendar.payload.start,'2031-05-03T09:00:00.000Z');
 // Restart/concurrent resumes while still awaiting approval do not duplicate drafts.
 await Promise.all([advanceWorkflowRun('owner',runId),advanceWorkflowRun('owner',runId)]);
 assert.equal(rows('action').length,1);
 // The existing action controller executes and verifies (simulated receipt here).
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','succeeded','$.receipt',json(?)) WHERE kind='action'").run(JSON.stringify({provider:'calendar',externalId:'evt1',url:'https://calendar.google.com/event?eid=evt1',verified:true,detail:'read back'}));
 const resumed=await advanceWorkflowRun('owner',runId);
 assert.equal(resumed?.status,'awaiting_approval');
 const actions=rows('action');assert.equal(actions.length,2);
 const email=actions.find(a=>a.payload.kind==='email')!;assert.equal(email.payload.to,'friend@example.test');assert.equal(email.payload.body,'https://calendar.google.com/event?eid=evt1','dependent step receives only the verified receipt');
 assert.notEqual(email.id,calendar.id);
 // Provider unknown => reconciliation only, never resend or replan.
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','unknown') WHERE kind='action' AND json_extract(data,'$.payload.kind')='email'").run();
 const unknown=await advanceWorkflowRun('owner',runId);
 assert.equal(unknown?.status,'paused_unknown');assert.equal(rows('action').length,2);assert.equal(state.writes,0);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','succeeded','$.receipt',json(?)) WHERE kind='action' AND json_extract(data,'$.payload.kind')='email'").run(JSON.stringify({provider:'gmail',externalId:'m1',url:'https://mail.google.com/mail/u/0/#sent/m1',verified:true,detail:'read back'}));
 const done=await advanceWorkflowRun('owner',runId);
 assert.equal(done?.status,'succeeded');assert.equal(rows('action').length,2);
});

test('ask(): a direct replay without a turn fence after worker death resumes the same run and draft; a later deliberate repeat is a new request',async t=>{
 const {rows,sqlite}=await captureFixture(t);
 const state={planner:0,writes:0,gmail:0};globalThis.fetch=captureFetch(state);
 const message='Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const first=await ask('owner',message,false,undefined,'current');
 // Simulate a worker dying after drafting but before its answer committed.
 sqlite.prepare("DELETE FROM records WHERE kind='message'").run();
 const replay=await ask('owner',message,false,undefined,'current');
 assert.equal(replay.workflow?.runId,first.workflow?.runId);assert.equal(state.planner,1,'no second planning call');assert.equal(rows('action').length,1,'no duplicate draft');
 const repeat=await ask('owner',message,false,undefined,'current');
 assert.notEqual(repeat.workflow?.runId,first.workflow?.runId,'a later intentional repeat after a new committed head is a new request');
 assert.equal(rows('workflow-request').length,2);
 // A client-supplied request ID resumes deterministically.
 const a=await ask('owner',message,false,undefined,'current',{workflowRequestId:'client-request-0001'});
 const b=await ask('owner',message,false,undefined,'current',{workflowRequestId:'client-request-0001'});
 assert.equal(a.workflow?.runId,b.workflow?.runId);
});

test('ask(): a privacy change or deleted conversation stops future steps without drafting',async t=>{
 const {rows,insert}=await captureFixture(t);
 const state={planner:0,writes:0,gmail:0};globalThis.fetch=captureFetch(state);
 const result=await ask('owner','Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.',false,undefined,'current');
 insert('other','conversation',{title:'Other',preview:'',messageCount:0});
 await conversationStore(environment.DB as D1Database).remove('owner','other');
 const after=await advanceWorkflowRun('owner',result.workflow!.runId!);
 assert.equal(after?.status,'stale');assert.equal(rows('action').length,1);
 await conversationStore(environment.DB as D1Database).remove('owner','current');
 assert.equal(rows('workflow-run').length,0,'conversation deletion removes its runs and requests');assert.equal(rows('workflow-request').length,0);
});

test('unit: routing honours opt-out, disabled state, module version, scope and effect contracts',()=>{
 const version={id:'v',family:'research-summary',label:'x',artifactHash:'h',schemaHash:'s',slots:[{name:'q',type:'request_text'}],steps:[],capabilities:['web.search','reasoning.synthesize'],actionKinds:[],modules:{'web.research':2,'evidence.synthesize':1},verifiers:{'web.research':WORKFLOW_MODULES['web.research']!.verifier,'evidence.synthesize':WORKFLOW_MODULES['evidence.synthesize']!.verifier},scopeSafe:false,createdAt:1} as Data;
 const lifecycle={id:'l',versionId:'v',artifactHash:'h',state:'verified',revision:3,successRequestIds:['a','b','c'],successRunIds:[],failureCount:0,lastFailureAt:null,lastSuccessAt:1,lastResult:'succeeded',evaluationId:'e',updatedAt:1} as Data;
 const input={message:'Search the web for X and then summarise.',family:'research-summary' as const,requestedActions:[] as never[],availableCapabilities:new Set(['web.search','reasoning.synthesize']),selectedSourceIds:null,notionTargets:[],learningEnabled:true,candidates:[{version,lifecycle,evaluationValid:true,evidenceIntact:true}] as never};
 assert.equal(routeWorkflow(input).decision.kind,'direct');
 assert.equal(routeWorkflow({...input,learningEnabled:false}).decision.kind,'novel');
 assert.equal(routeWorkflow({...input,candidates:[{version,lifecycle:{...lifecycle,state:'disabled'},evaluationValid:true,evidenceIntact:true}] as never}).decision.kind,'novel');
 assert.equal(routeWorkflow({...input,candidates:[{version:{...version,modules:{'web.research':1,'evidence.synthesize':1}},lifecycle,evaluationValid:true,evidenceIntact:true}] as never}).decision.kind,'novel');
 assert.equal(routeWorkflow({...input,selectedSourceIds:['s']}).decision.kind,'novel');
 assert.equal(routeWorkflow({...input,requestedActions:['calendar']}).decision.kind,'novel');
 assert.equal(routeWorkflow({...input,availableCapabilities:new Set(['reasoning.synthesize'])}).decision.kind,'novel');
 assert.equal(routeWorkflow({...input,candidates:[{version,lifecycle,evaluationValid:false,evidenceIntact:true}] as never}).decision.kind,'candidate','no evaluation => planner-validated candidate');
 assert.equal(routeWorkflow({...input,candidates:[{version,lifecycle,evaluationValid:true,evidenceIntact:false}] as never}).decision.kind,'candidate','lost evidence => candidate');
});

// ---- Review findings 9-12, 18-25, 28-31: offline regressions ----
const contracts=await import('../lib/oron/workflow-contracts.ts');
const store=await import('../lib/oron/workflow-store.ts');
const runner=await import('../lib/oron/workflow-runner.ts');
const chatModule=await import('../lib/oron/workflow-chat.ts');
const learning=await import('../lib/oron/workflow-learning.ts');

test('review 9/11: only positive owner directives request writes or authorise private public queries',()=>{
 for(const text of ["Please 'add an event to my calendar'.",'Don\u2019t add an event to my calendar.',"Don't add an event to my calendar.",'Maybe add an event to my calendar later.','Someone told me to add an event to my calendar.','The email says to create a reminder.','If you can, add an event to my calendar.'])
  assert.deepEqual(requestedActionKinds(text),[],text);
 assert.deepEqual(requestedActionKinds("I'd like you to add an event to my calendar."),['calendar']);
 assert.deepEqual(requestedActionKinds('Could you please find the expo in my Gmail, add it to my calendar and email the summary to a@example.test?'),['calendar','email']);
 const address='my address 10 Oak Street London';
 for(const text of [`Don't search the web for ${address}.`,`Maybe search the web for ${address}.`,`Search the web for ${address} if I confirm later.`,`Search the web for ${address}, but do not actually search yet.`,`Please search the web for '${address}'.`,`Someone told me to search the web for ${address}.`,`The email says to search the web for ${address}.`]){
  assert.equal(contracts.explicitPublicQuery(text),null,text);
  assert.ok(contracts.publicQueryProblem(address,text),text);
 }
 assert.equal(contracts.explicitPublicQuery(`Search the web for ${address}.`),address);
 assert.equal(contracts.publicQueryProblem(address,`Search the web for ${address}.`),null,'deliberate exact personal search');
 assert.equal(contracts.publicQueryProblem(address,`Please search the web for ${address}.`),null);
 assert.match(String(contracts.publicQueryProblem('my Gmail invoices','Search the web for my Gmail invoices.')),/private app/);
 assert.match(String(contracts.publicQueryProblem('cancer clinic results','Check my Gmail for the clinic letter, then research it online.')),/words from your request|private/);
});

test('review 10/12: impossible dates and malformed template references are structured validation failures',()=>{
 for(const value of ['2026-99-99','2027-02-29','2026-13-01','2026-00-10'])assert.equal(contracts.validateSlotValue({name:'d',type:'iso_date',value},{message:'',notionTargets:[]}),'invalid date',value);
 assert.equal(contracts.validateSlotValue({name:'d',type:'iso_date',value:'2028-02-29'},{message:'',notionTargets:[]}),null);
 const ctx={message:'Search the web for the fair and then summarise it.',selectedSourceIds:null,availableCapabilities:new Set(Object.values(WORKFLOW_MODULES).map(m=>m.capability)),notionTargets:[],requestedActions:[] as never[]};
 const plan=(template:unknown)=>({version:1,family:'research-summary',objective:'x',scope:{selectedSourceIds:null},slots:[{name:'q',type:'request_text',value:'fair'},{name:'pq',type:'public_query',value:'the fair'}],capabilities:[],steps:[{id:'research',module:'web.research',version:2,dependsOn:[],inputs:[{name:'query',source:'slot',slot:'pq'}],required:true},{id:'answer',module:'evidence.synthesize',version:1,dependsOn:['research'],inputs:[{name:'evidence',source:'step',fromStep:'research',field:'evidence'},{name:'question',source:'slot',slot:'q'}],required:true}],gates:[],budgets:{},template});
 const good={versionId:'wftv-'+'a'.repeat(64),artifactHash:'b'.repeat(64),lifecycleRevision:2,state:'verified'};
 assert.equal(validateWorkflowPlan(plan(good),ctx).ok,true);
 for(const bad of [{...good,versionId:''},{...good,lifecycleRevision:-1},{...good,lifecycleRevision:1.5},{...good,state:'disabled'},{...good,artifactHash:'xyz'},{...good,extra:1}])
  assert.match((validateWorkflowPlan(plan(bad),ctx) as Data).reason,/invalid template reference/,JSON.stringify(bad));
});

async function seedRun(t:{after:(fn:()=>void)=>void},template:Data|null=null){
 const f=fixture(t);
 const {request}=await store.reserveWorkflowRequest('owner',{conversationId:'current',identity:'client',key:'seed-request-01',canonicalHash:'h',head:null});
 const planning=await store.claimPlanning('owner',request.id,0);
 const validated=validateWorkflowPlan({version:1,family:'research-summary',objective:'x',scope:{selectedSourceIds:null},slots:[{name:'q',type:'request_text',value:'Search the web for the fair'},{name:'pq',type:'public_query',value:'the fair'}],capabilities:[],steps:[{id:'research',module:'web.research',version:2,dependsOn:[],inputs:[{name:'query',source:'slot',slot:'pq'}],required:true},{id:'answer',module:'evidence.synthesize',version:1,dependsOn:['research'],inputs:[{name:'evidence',source:'step',fromStep:'research',field:'evidence'},{name:'question',source:'slot',slot:'q'}],required:true}],gates:[],budgets:{},template},{message:'Search the web for the fair and then summarise it.',selectedSourceIds:null,availableCapabilities:new Set(Object.values(WORKFLOW_MODULES).map(m=>m.capability)),notionTargets:[],requestedActions:[]});
 assert.ok(validated.ok);
 return {f,request,planning:planning!,plan:(validated as Data).plan};
}

test('review 29: claimRun owns exactly its token; expiry/reclaim and progress-release interleavings',async t=>{
 const {f,request,planning,plan}=await seedRun(t);
 const run=await store.createRun('owner',{requestId:request.id,conversationId:'current',plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:planning.fence});
 const a=await store.claimRun('owner',run.id);assert.equal(a?.fence,1);
 // A pauses; its lease expires and B reclaims.
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.lease.until',1) WHERE kind='workflow-run'").run();
 const b=await store.claimRun('owner',run.id);assert.equal(b?.fence,2);
 await assert.rejects(store.saveRun('owner',{...a!.run,status:'running'},a!.fence),/lease/,'A never adopts or overwrites B');
 // Interleave: A (holding a fresh claim) saves progress and releases between B2's read and CAS.
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.lease.until',1) WHERE kind='workflow-run'").run();
 const c=await store.claimRun('owner',run.id);assert.equal(c?.fence,3);
 const wrapped=environment.DB as {prepare:(sql:string)=>unknown};const original=wrapped.prepare;let interleaved=false;
 wrapped.prepare=(sql:string)=>{if(!interleaved&&sql.startsWith("UPDATE records SET data=json_set(data,'$.lease.fence',?")){interleaved=true;wrapped.prepare=original;f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.steps.research.status','succeeded','$.lease.until',0) WHERE kind='workflow-run'").run();}return original(sql);};
 t.after(()=>{wrapped.prepare=original;});
 const d=await store.claimRun('owner',run.id);
 assert.ok(interleaved);assert.equal(d?.fence,4);assert.equal(d?.run.steps.research?.status,'succeeded','the claimant sees the released progress, not a pre-CAS snapshot');
 // A claimant that pauses after its CAS while a newer worker reclaims returns null rather than adopting the newer token.
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.lease.until',1) WHERE kind='workflow-run'").run();
 let casDone=false,reclaimed=false;
 wrapped.prepare=(sql:string)=>{
  if(sql.startsWith("UPDATE records SET data=json_set(data,'$.lease.fence',?"))casDone=true;
  else if(casDone&&!reclaimed&&sql.startsWith('SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind=? AND id=?')){reclaimed=true;f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.lease.fence',99) WHERE kind='workflow-run'").run();}
  return original(sql);
 };
 assert.equal(await store.claimRun('owner',run.id),null,'never adopts another worker\u2019s fence');
 assert.ok(reclaimed);wrapped.prepare=original;
});

test('review 29: claimPlanning returns only its own token; an expired claimant cannot bind a run',async t=>{
 const {f,request,planning,plan}=await seedRun(t);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.planning.leaseUntil',1) WHERE kind='workflow-request'").run();
 const second=await store.claimPlanning('owner',request.id,0);
 assert.equal(planning.fence,1);assert.equal(second?.fence,2);
 await assert.rejects(store.createRun('owner',{requestId:request.id,conversationId:'current',plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:planning.fence}),/context changed/);
 assert.ok(await store.createRun('owner',{requestId:request.id,conversationId:'current',plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:second!.fence}));
});

test('review 12: run admission atomically re-checks the routed artifact and lifecycle revision/state',async t=>{
 const versionId='wftv-'+'c'.repeat(64),artifactHash='d'.repeat(64);
 const ref={versionId,artifactHash,lifecycleRevision:3,state:'verified'};
 const {f,request,planning,plan}=await seedRun(t,ref);
 f.insert(versionId,'workflow-template-version',{family:'research-summary',artifactHash});
 f.insert('wftl-'+versionId,'workflow-template-lifecycle',{versionId,artifactHash,state:'disabled',revision:4});
 const input={requestId:request.id,conversationId:'current',plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:planning.fence,learning:{enabled:true,generation:0}};
 await assert.rejects(store.createRun('owner',input),/context changed/,'disabled between route and insert');
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.state','verified','$.revision',3) WHERE id=?").run('wftl-'+versionId);
 assert.ok(await store.createRun('owner',input),'unchanged verified revision is admitted');
});

function memoryPersistence(){const saves:Data[]=[];return {saves,save:async(run:Data)=>{saves.push(structuredClone(run));return run;}};}
function baseAdapters(overrides:Partial<Record<string,unknown>>={}){
 return {gmailSearch:async()=>({status:'ok',documents:[{id:'g1',sourceId:'mail',title:'Mail',url:'https://mail.google.com/x',content:'The fair opens 1 May.',provider:'gmail'}]}),driveLookup:async()=>({status:'unavailable',reason:'n/a'}),sourcesSearch:async()=>({status:'unavailable',reason:'n/a'}),
  webResearch:async()=>({status:'ok',documents:[{id:'web-1',sourceId:null,title:'Fair',url:'https://example.org/fair',content:'The fair opens 1 May.',provider:'web'}]}),linksRead:async()=>({status:'unavailable',reason:'n/a'}),
  model:async()=>({abstained:false,summary:'Opens 1 May.',points:[{text:'Opens 1 May.',evidenceIds:['web-1']}]}),createAction:async()=>{throw new Error('no drafts');},getAction:async()=>null,findActionByKey:async()=>null,lineageCurrent:async()=>true,...overrides} as never;
}
async function plannedRun(t:{after:(fn:()=>void)=>void}){
 const {plan}=await seedRun(t);const now=Date.now();
 return {id:'r1',owner:'owner',conversationId:'current',requestId:'q1',planRevision:1,planHash:'p',plan,privacyRevision:0,status:'planned',steps:{research:{status:'pending',attempts:0},answer:{status:'pending',attempts:0}},actionIds:[],lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},budget:{invocations:0,planningCalls:0,replans:0},lease:{fence:1,until:now+60000},realWorld:true,limitations:[],createdAt:now,updatedAt:now} as Data;
}

test('review 22: every invocation, retry and reread is durably reserved before dispatch; reads honour the tick deadline',async t=>{
 const run=await plannedRun(t);const persistence=memoryPersistence();let webCalls=0;
 const result=await runner.executeRun(run as never,baseAdapters({webResearch:async()=>{webCalls++;assert.equal(persistence.saves.at(-1)!.budget.invocations,webCalls,'reserved before dispatch');if(webCalls===1)throw new Error('transient');return {status:'ok',documents:[{id:'web-1',sourceId:null,title:'Fair',url:'https://example.org/fair',content:'x',provider:'web'}]};}}),persistence as never);
 assert.equal(webCalls,2);assert.equal(result.status,'succeeded');assert.equal(result.budget.invocations,3);
 const slow=await plannedRun(t);const slowPersistence=memoryPersistence();let aborted=false;
 const started=Date.now();
 const pending=await runner.executeRun(slow as never,baseAdapters({webResearch:(_q:string,signal?:AbortSignal)=>new Promise(resolve=>{signal?.addEventListener('abort',()=>{aborted=true;});setTimeout(()=>resolve({status:'ok',documents:[]}),90_000).unref?.();})}),slowPersistence as never,{budgetMs:60});
 assert.ok(Date.now()-started<5_000,'a 90s read cannot exceed the tick');assert.ok(aborted,'the read adapter is aborted at the deadline');
 assert.equal(pending.steps.research.status,'pending');assert.equal(pending.budget.invocations,1,'the consumed invocation stays recorded');
});

test('interrupted Gmail plans only draft from the original verified evidence',async t=>{
 const run=await plannedRun(t);
 const source={id:'mail',revision:12};
 const connection={provider:'google',field:'googleRefreshToken',fingerprint:'mailbox-a'};
 const doc={id:'invite-a',sourceId:source.id,title:'Invitation',url:'https://mail.google.com/mail/u/0/#all/invite-a',content:'The fair opens 1 May.',provider:'gmail'};
 run.plan={...run.plan,steps:[
  {...run.plan.steps[0],module:'gmail.search'},
  run.plan.steps[1],
  {id:'send',module:'action.email',version:1,dependsOn:['answer'],inputs:[{name:'to',source:'literal',value:'a@example.test'},{name:'subject',source:'literal',value:'Fair'},{name:'body',source:'step',fromStep:'answer',field:'summary'}],required:true},
 ]};
 run.steps.send={status:'pending',attempts:0};
 const reads=(message=doc,identity=connection)=>async()=>({status:'ok',documents:[message],sources:[source],connection:identity});
 let clock=run.createdAt;
 const initial=await runner.executeRun(run as never,baseAdapters({gmailSearch:reads(),now:()=>clock}),{save:async saved=>{
  if(saved.steps.research?.status==='succeeded')clock=run.createdAt+101;
  return structuredClone(saved);
 }},{budgetMs:100});
 assert.equal(initial.status,'running');
 assert.equal(initial.steps.answer?.status,'pending');
 assert.match(initial.steps.research?.evidenceWitness??'',/^[a-f0-9]{64}$/);
 assert.ok(!JSON.stringify(initial).includes(doc.content),'the digest does not store the email body');

 let reasoning=0,drafted=0;
 const resume=(saved:typeof initial,gmailSearch=reads())=>runner.executeRun(saved,baseAdapters({gmailSearch,
  model:async()=>{reasoning++;return {abstained:false,summary:'Opens 1 May.',points:[{text:'Opens 1 May.',evidenceIds:[doc.id]}]};},
  createAction:async(payload:Data)=>{drafted++;assert.equal(payload.to,'a@example.test');assert.match(payload.body,/Opens 1 May/);return {id:'exact-draft',status:'draft',payload};},
 }),memoryPersistence() as never);
 for(const changed of [reads({...doc,content:'The fair opens 2 May.'}),reads({...doc,id:'invite-b'}),reads(doc,{...connection,fingerprint:'mailbox-b'})]){
  const result=await resume(initial,changed);
  assert.equal(result.status,'stale');
  assert.equal(result.steps.answer?.status,'blocked');
  assert.match(result.limitations.at(-1)??'',/evidence changed/i);
 }
 const legacy=structuredClone(initial);
 delete legacy.steps.research?.evidenceWitness;
 assert.equal((await resume(legacy)).status,'stale');
 assert.equal(reasoning,0);
 assert.equal(drafted,0);

 const resumed=await resume(initial);
 assert.equal(resumed.status,'awaiting_approval');
 assert.deepEqual(resumed.actionIds,['exact-draft']);
 assert.equal(reasoning,1);
 assert.equal(drafted,1);
});

test('review 23: an interrupted running read step is re-executed; an interrupted action step recovers its draft by stable key',async t=>{
 const run=await plannedRun(t);run.steps.research={status:'running',attempts:1};
 let webCalls=0;const recovered=await runner.executeRun(run as never,baseAdapters({webResearch:async()=>{webCalls++;return {status:'ok',documents:[{id:'web-1',sourceId:null,title:'Fair',url:'https://example.org/fair',content:'x',provider:'web'}]};}}),memoryPersistence() as never);
 assert.equal(webCalls,1);assert.equal(recovered.status,'succeeded');
 const exhausted=await plannedRun(t);exhausted.steps.research={status:'running',attempts:2};
 assert.equal((await runner.executeRun(exhausted as never,baseAdapters(),memoryPersistence() as never)).steps.research.status,'failed','bounded durable attempts');
 const actionRun=await plannedRun(t);
 actionRun.plan={...actionRun.plan,family:'research-and-capture',slots:[...actionRun.plan.slots,{name:'to',type:'email_address',value:'a@example.test'}],steps:[...actionRun.plan.steps,{id:'send',module:'action.email',version:1,dependsOn:['answer'],inputs:[{name:'to',source:'slot',slot:'to'},{name:'subject',source:'literal',value:'Fair'},{name:'body',source:'step',fromStep:'answer',field:'summary'}],required:true}]};
 actionRun.steps={research:{status:'succeeded',attempts:1,verified:true,output:{}},answer:{status:'succeeded',attempts:1,verified:true,output:{summary:'Opens 1 May.'}},send:{status:'running',attempts:1}};
 let created=0,lookedUp='';
 const result=await runner.executeRun(actionRun as never,baseAdapters({createAction:async()=>{created++;throw new Error('must not redraft');},findActionByKey:async(key:string)=>{lookedUp=key;return {id:'action-x',status:'draft',payload:{kind:'email'}};},getAction:async()=>({id:'action-x',status:'draft',payload:{kind:'email'}})}),memoryPersistence() as never);
 assert.equal(created,0);assert.match(lookedUp,/^wf-step:/);assert.equal(result.status,'awaiting_approval');assert.deepEqual(result.actionIds,['action-x']);
});

test('review 25: cancellation revokes an active worker before it can save or draft',async t=>{
 const {request,planning,plan}=await seedRun(t);
 const run=await store.createRun('owner',{requestId:request.id,conversationId:'current',plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:planning.fence});
 let modelCalls=0;
 const result=await chatModule.advanceWorkflowRun('owner',run.id,{adapters:baseAdapters({webResearch:async()=>{await store.cancelRun('owner',run.id);return {status:'ok',documents:[{id:'web-1',sourceId:null,title:'Fair',url:'https://example.org/fair',content:'x',provider:'web'}]};},model:async()=>{modelCalls++;return {};}})});
 assert.equal(result?.status,'cancelled');assert.equal(modelCalls,0,'no later step ran after cancellation');
 const guard=store.runLiveGuard('owner',run.id,1);
 assert.equal((environment.DB as {prepare:(s:string)=>{bind:(...v:unknown[])=>{first:()=>Promise<unknown>}}}).prepare(`SELECT 1 AS ok WHERE 1=1${guard.sql}`).bind(...guard.bindings).first() instanceof Promise,true);
 assert.equal(await (environment.DB as {prepare:(s:string)=>{bind:(...v:unknown[])=>{first:()=>Promise<unknown>}}}).prepare(`SELECT 1 AS ok WHERE 1=1${guard.sql}`).bind(...guard.bindings).first(),null,'the draft guard refuses a cancelled run');
});

test('review 24: a Gmail+saved-sources template is never reused for a Gmail+web request',()=>{
 const version={id:'v',family:'cross-source-brief',label:'x',artifactHash:'h',schemaHash:'s',slots:[{name:'q',type:'request_text'}],steps:[],capabilities:['gmail.read','reasoning.synthesize','sources.read'],actionKinds:[],modules:{'gmail.search':1,'sources.search':1,'evidence.synthesize':1},verifiers:{'gmail.search':WORKFLOW_MODULES['gmail.search']!.verifier,'sources.search':WORKFLOW_MODULES['sources.search']!.verifier,'evidence.synthesize':WORKFLOW_MODULES['evidence.synthesize']!.verifier},scopeSafe:false,createdAt:1} as Data;
 const lifecycle={id:'l',versionId:'v',artifactHash:'h',state:'verified',revision:3,successRequestIds:['a','b','c'],successRunIds:[],failureCount:0,lastFailureAt:null,lastSuccessAt:1,lastResult:'succeeded',evaluationId:'e',updatedAt:1} as Data;
 const all=new Set(['gmail.read','web.search','sources.read','reasoning.synthesize']);
 const input={family:'cross-source-brief' as const,requestedActions:[] as never[],availableCapabilities:all,selectedSourceIds:null,notionTargets:[],learningEnabled:true,candidates:[{version,lifecycle,evaluationValid:true,evidenceIntact:true}] as never};
 assert.equal(routeWorkflow({...input,message:'Check my Gmail and search the web for the deadline, then summarise.'}).decision.kind,'novel');
 assert.equal(routeWorkflow({...input,message:'Check my Gmail and my saved notes for the deadline, then summarise.'}).decision.kind,'direct','exact read contract control');
});

test('review 20: historical wiki-derived turns are sent to the planner only with their original revision intact',async t=>{
 const {insert,sqlite}=fixture(t);
 insert('wiki-a','wiki-page',{title:'Plan',content:'x',reviewed:true},5);
 insert('h1','message',{conversationId:'current',role:'assistant',content:'WIKI_VALID',wikiIds:['wiki-a'],wikiRevisions:[{id:'wiki-a',updatedAt:5}],sourceIds:[],sourceRevisions:[]},10);
 insert('h2','message',{conversationId:'current',role:'assistant',content:'WIKI_NO_SNAPSHOT',wikiIds:['wiki-a'],sourceIds:[],sourceRevisions:[]},11);
 insert('h3','message',{conversationId:'current',role:'user',content:'PLAIN_TURN',sourceIds:[],sourceRevisions:[]},12);
 const load=()=>chatModule.loadEligiblePlannerMessages('owner','current',null,[]).then(r=>JSON.stringify(r.messages));
 let sent=await load();assert.match(sent,/WIKI_VALID/);assert.doesNotMatch(sent,/WIKI_NO_SNAPSHOT/);assert.match(sent,/PLAIN_TURN/);
 sqlite.prepare("UPDATE records SET updated_at=6 WHERE id='wiki-a'").run();
 sent=await load();assert.doesNotMatch(sent,/WIKI_VALID/,'edited wiki => stale text withheld');assert.match(sent,/PLAIN_TURN/);
 sqlite.prepare("DELETE FROM records WHERE id='wiki-a'").run();
 sent=await load();assert.doesNotMatch(sent,/WIKI_/);assert.match(sent,/PLAIN_TURN/,'fresh unrelated context still plans');
});

test('review 21: a Google reconnect during or after a Gmail read never relabels evidence, drafts or answers',async t=>{
 const {rows,sqlite}=await captureFixture(t);
 const state={planner:0,writes:0,gmail:0};const base=captureFetch(state);
 let reconnectDuringRead=true;
 globalThis.fetch=(async(url:string|URL|Request,init?:RequestInit)=>{
  const target=new URL(String(url));
  if(reconnectDuringRead&&target.hostname==='gmail.googleapis.com'&&!target.pathname.endsWith('/profile')){reconnectDuringRead=false;sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleRefreshToken',?) WHERE key='settings:owner'").run(await seal('new-account-refresh','owner'));}
  return base(url,init);
 }) as typeof fetch;
 const during=await ask('owner','Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.',false,undefined,'current');
 const runDuring=await getRun('owner',during.workflow!.runId!);
 assert.equal(runDuring?.steps.mail?.status,'failed','reconnect during the read => no evidence attributed');assert.equal(rows('action').length,0);
 // After a clean read, a reconnect before the dependent draft stops the plan.
 const after=await captureFixture(t);
 let reconnectBeforeDraft=true;const base2=captureFetch(state);
 globalThis.fetch=(async(url:string|URL|Request,init?:RequestInit)=>{
  const target=new URL(String(url));
  if(target.hostname==='api.openai.com'&&reconnectBeforeDraft&&String(init?.body).includes('oron_workflow_event')){reconnectBeforeDraft=false;after.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleRefreshToken',?) WHERE key='settings:owner'").run(await seal('other-account-refresh','owner'));}
  return base2(url,init);
 }) as typeof fetch;
 await assert.rejects(ask('owner','Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.',false,undefined,'current'),/Google account changed|changed/);
 assert.equal(after.rows('action').length,0,'no draft under a different account');
 const run=after.rows('workflow-run')[0];assert.equal(run?.status,'stale');
 assert.ok(!JSON.stringify(run).includes('refresh'),'only a content-free fingerprint is persisted');assert.equal(run.lineage.connections?.length,1);
});

test('review 28: a crash after the terminal save is finalized later; cancelled/stale/privacy-invalid runs never are',async t=>{
 const {sqlite,count}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const result=await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
 assert.equal(count('workflow-template-lifecycle'),1);
 // Simulate a crash after terminal progress but before learning bookkeeping.
 sqlite.prepare("DELETE FROM records WHERE kind IN ('workflow-template-lifecycle','workflow-template-version')").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.learningRecorded',json('false')) WHERE kind='workflow-run'").run();
 await chatModule.tickWorkflows('owner');
 assert.equal(count('workflow-template-lifecycle'),1,'finalization recreated the candidate');
 const lifecycle=JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='workflow-template-lifecycle'").get() as Data).data));
 assert.deepEqual(lifecycle.successRequestIds,[result.workflow!.requestId]);
 await chatModule.tickWorkflows('owner');
 assert.equal(JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='workflow-template-lifecycle'").get() as Data).data)).successRequestIds.length,1,'idempotent');
 for(const [status,bump] of [['cancelled',false],['stale',false],['succeeded',true]] as const){
  sqlite.prepare("DELETE FROM records WHERE kind IN ('workflow-template-lifecycle','workflow-template-version')").run();
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.learningRecorded',json('false'),'$.status',?) WHERE kind='workflow-run'").run(status);
  if(bump)sqlite.prepare("INSERT INTO records VALUES('privacy-revision:owner','owner','privacy-revision','{\"revision\":9}',1,1) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run();
  await chatModule.tickWorkflows('owner');
  assert.equal(count('workflow-template-lifecycle'),0,`${status}${bump?' + privacy change':''} is never learned`);
 }
});

test('review 31: forgotten or expired source evidence disqualifies verified reuse and purges dependent runs',async t=>{
 const {insert,sqlite,count}=fixture(t);
 insert('notes','source',{provider:'note',title:'Notes',content:'Saved',status:'ready',revision:1});
 const runIds=['r-a','r-b','r-c'];
 for(const id of runIds)insert(id,'workflow-run',{owner:'owner',conversationId:'current',requestId:'q-'+id,status:'succeeded',realWorld:true,privacyRevision:0,plan:{steps:[]},steps:{},lineage:{sourceRevisions:[{id:'notes',revision:1}],contextMessageRefs:[],selectedSourceIds:null},budget:{},lease:{fence:1,until:0},actionIds:[],limitations:[]});
 const lifecycle={id:'l',versionId:'v',artifactHash:'h',state:'verified',revision:1,successRequestIds:['a','b','c'],successRunIds:runIds,failureCount:0,lastFailureAt:null,lastSuccessAt:1,lastResult:'succeeded',evaluationId:null,updatedAt:1} as never;
 assert.equal(await learning.successEvidenceIntact('owner',lifecycle),true);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',1) WHERE id='notes'").run();
 assert.equal(await learning.successEvidenceIntact('owner',lifecycle),false,'expired evidence never qualifies');
 sqlite.prepare("UPDATE records SET data=json_remove(data,'$.expiresAt') WHERE id='notes'").run();
 const {forgetSource}=await import('../lib/oron/sources.ts');
 await forgetSource('owner','notes');
 assert.equal(count('workflow-run'),0,'dependent run data is purged');
 assert.equal(await learning.successEvidenceIntact('owner',lifecycle),false);
});

test('review 18/19: request IDs are bound to body/scope/privacy; concurrent direct asks plan once',async t=>{
 const {insert,sqlite}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current',{workflowRequestId:'client-request-0002'});
 await assert.rejects(ask('owner','Search the web for when the Example Show opens and then summarise it.',false,undefined,'current',{workflowRequestId:'client-request-0002'}),/different message/);
 await assert.rejects(ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current',{workflowRequestId:'bad id!'}),/Invalid workflow request ID/);
 insert('second','conversation',{title:'New chat',preview:'',messageCount:0});
 await assert.rejects(ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'second',{workflowRequestId:'client-request-0002'}),/different conversation|different message/);
 sqlite.prepare("INSERT INTO records VALUES('privacy-revision:owner','owner','privacy-revision','{\"revision\":3}',1,1)").run();
 await assert.rejects(ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current',{workflowRequestId:'client-request-0002'}),/private context changed/);
 const before=calls.planner;
 const message='Search the web for when the Example Gala opens and then summarise it.';
 const [a,b]=await Promise.all([ask('owner',message,false,undefined,'current',{workflowRequestId:'client-request-0003'}),ask('owner',message,false,undefined,'current',{workflowRequestId:'client-request-0003'})]);
 assert.equal(calls.planner-before,1,'only the live planning claimant calls the planner');assert.equal(a.workflow?.runId,b.workflow?.runId);
});

test('review 22: a never-settling draft is bounded by the tick; a late draft is reconciled by its stable key, never redrafted',async t=>{
 const base=await plannedRun(t);
 const run={...base,plan:{...base.plan,family:'research-and-capture',slots:[...base.plan.slots,{name:'to',type:'email_address',value:'a@example.test'}],steps:[...base.plan.steps,{id:'send',module:'action.email',version:1,dependsOn:['answer'],inputs:[{name:'to',source:'slot',slot:'to'},{name:'subject',source:'literal',value:'Fair'},{name:'body',source:'step',fromStep:'answer',field:'summary'}],required:true}]},steps:{research:{status:'succeeded',attempts:1,verified:true,output:{}},answer:{status:'succeeded',attempts:1,verified:true,output:{summary:'Opens 1 May.'}},send:{status:'pending',attempts:0}}};
 let created=0;const started=Date.now();
 const first=await runner.executeRun(run as never,baseAdapters({createAction:()=>{created++;return new Promise(()=>{});}}),memoryPersistence() as never,{budgetMs:60});
 assert.ok(Date.now()-started<5_000,'draft preparation cannot hold the tick');
 assert.equal(first.steps.send.status,'running','left for reconciliation by stable key');assert.equal(first.budget.invocations,1,'the invocation stays reserved');
 // The draft eventually committed under its stable key; recovery finds it instead of drafting again.
 let lookups=0;
 const second=await runner.executeRun(first as never,baseAdapters({createAction:async()=>{created++;throw new Error('must not redraft');},findActionByKey:async(key:string)=>{lookups++;assert.match(key,/^wf-step:/);return {id:'action-late',status:'draft',payload:{kind:'email'}};},getAction:async()=>({id:'action-late',status:'draft',payload:{kind:'email'}})}),memoryPersistence() as never);
 assert.equal(created,1);assert.equal(lookups,1);assert.equal(second.status,'awaiting_approval');assert.deepEqual(second.actionIds,['action-late']);
 // If no draft ever committed, the same stable key is retried once (idempotent keyed create).
 let keys:string[]=[];
 const third=await runner.executeRun(first as never,baseAdapters({findActionByKey:async()=>null,createAction:async(_p:unknown,key:string)=>{keys.push(key);return {id:'action-new',status:'draft',payload:{kind:'email'}};}}),memoryPersistence() as never);
 assert.equal(third.status,'awaiting_approval');assert.equal(keys.length,1);keys=[];
});

test('review 28: candidate creation is atomically bound to the still-existing run; a delete between precheck and insert never recreates it',async t=>{
 for(const interfere of ['delete-conversation','purge-run',null] as const){
  const f=fixture(t);
  const calls=newCalls();globalThis.fetch=researchFetch(calls);
  await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
  f.sqlite.prepare("DELETE FROM records WHERE kind IN ('workflow-template-lifecycle','workflow-template-version')").run();
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.learningRecorded',json('false')) WHERE kind='workflow-run'").run();
  const runId=String((f.sqlite.prepare("SELECT id FROM records WHERE kind='workflow-run'").get() as Data).id);
  const wrapped=environment.DB as {prepare:(sql:string)=>unknown};const original=wrapped.prepare;let fired=false;
  wrapped.prepare=(sql:string)=>{
   if(interfere&&!fired&&sql.includes("'workflow-template-version',?,?,?")){fired=true;
    if(interfere==='purge-run')f.sqlite.prepare("DELETE FROM records WHERE kind='workflow-run'").run();
    else{f.sqlite.prepare("DELETE FROM records WHERE kind IN ('conversation','message','workflow-run') ").run();f.sqlite.prepare("INSERT INTO records VALUES('privacy-revision:owner','owner','privacy-revision','{\"revision\":5}',1,1) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run();}}
   return original(sql);
  };
  t.after(()=>{wrapped.prepare=original;});
  const finalized=await chatModule.finalizeTerminalLearning('owner',runId);
  wrapped.prepare=original;
  if(interfere){assert.ok(fired,interfere);assert.equal(finalized,false,interfere);assert.equal(f.count('workflow-template-version'),0,interfere);assert.equal(f.count('workflow-template-lifecycle'),0,interfere);}
  else{assert.equal(finalized,true);assert.equal(f.count('workflow-template-lifecycle'),1,'live control creates the candidate');}
 }
});

test('review 21: Drive identity is captured before the read and a reconnect mid-read attributes nothing',async t=>{
 for(const reconnect of [true,false]){
  const f=fixture(t);
  f.setSettings({memoryLearning:{enabled:true},googleAccessToken:await seal('drive-access','owner'),googleRefreshToken:await seal('drive-refresh','owner'),googleExpires:Date.now()+3_600_000,googleScopes:['https://www.googleapis.com/auth/drive.readonly']});
  f.insert('drive','source',{provider:'drive',title:'Drive documents',content:'Latest saved import',status:'ready',revision:2,docSyncToken:'drive-sync',indexTruncated:false,selection:{limit:100,mimeTypes:['application/vnd.google-apps.document']}});
  globalThis.fetch=(async(url:string|URL|Request)=>{
   const target=new URL(String(url));
   if(target.hostname!=='www.googleapis.com')throw new Error('unexpected network '+target.href);
   if(target.pathname==='/drive/v3/files')return Response.json({files:[{id:'doc-1',name:'Polaris Plan',mimeType:'application/vnd.google-apps.document',modifiedTime:'2031-01-01T00:00:00Z',webViewLink:'https://docs.google.com/document/d/doc-1/edit'}]});
   if(target.pathname.endsWith('/export')){if(reconnect)f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleRefreshToken',?) WHERE key='settings:owner'").run(await seal('other-drive-refresh','owner'));return new Response('Polaris launches in May.');}
   return Response.json({id:'doc-1',name:'Polaris Plan',mimeType:'application/vnd.google-apps.document',modifiedTime:'2031-01-01T00:00:00Z',webViewLink:'https://docs.google.com/document/d/doc-1/edit'});
  }) as typeof fetch;
  const adapters=chatModule.defaultWorkflowAdapters('owner',{conversationId:'current',selectedSourceIds:null});
  const result=await adapters.driveLookup('Polaris Plan').catch((error:Error)=>({status:'error',reason:error.message}));
  if(reconnect)assert.notEqual(result.status,'ok','a reconnect mid-read never yields attributed evidence');
  else{assert.equal(result.status,'ok');assert.equal((result as Data).connection.provider,'google');assert.match((result as Data).connection.fingerprint,/^[0-9a-f]{64}$/);assert.ok(!JSON.stringify(result).includes('drive-refresh'));}
 }
});

test('review 33: a learning off→on toggle during a delayed plan/run revokes its learning claim; ad-hoc execution still completes',async t=>{
 const {count,sqlite}=fixture(t);
 const {setMemoryLearning}=await import('../lib/oron/auto-memory.ts');
 const calls=newCalls();const base=researchFetch(calls);let toggle=true;
 globalThis.fetch=(async(url:string|URL|Request,init?:RequestInit)=>{
  if(toggle&&String(init?.body).includes('oron_workflow_plan')){toggle=false;await setMemoryLearning('owner',false);await setMemoryLearning('owner',true);}
  return base(url,init);
 }) as typeof fetch;
 const first=await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
 assert.equal(first.workflow?.status,'succeeded','requested execution still completes');
 assert.equal(count('workflow-template-version'),0,'no stale artifact');assert.equal(count('workflow-template-lifecycle'),0,'no stale candidate/counter');
 const run=await getRun('owner',first.workflow!.runId!);
 assert.deepEqual(run?.learning,{enabled:true,generation:0},'the admission-time identity is stored, never upgraded');
 assert.equal(run?.learningRecorded,true,'the revoked claim is finalized without learning');
 // Restart: finalization retried later still never learns from the revoked claim.
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.learningRecorded',json('false')) WHERE kind='workflow-run'").run();
 await chatModule.tickWorkflows('owner');
 assert.equal(count('workflow-template-lifecycle'),0);assert.equal(count('workflow-template-version'),0);
 // Control: a new request admitted after re-enabling learns normally.
 globalThis.fetch=base;
 await ask('owner','Search the web for when the Example Show opens and then summarise it.',false,undefined,'current');
 assert.equal(count('workflow-template-lifecycle'),1,'a fresh admission at the current generation creates the candidate');
});

test('review 33: a restarted request keeps its original learning identity across an off→on toggle',async t=>{
 const {count,sqlite}=fixture(t);
 const {setMemoryLearning}=await import('../lib/oron/auto-memory.ts');
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const message='Search the web for when the Example Fair opens and then summarise it.';
 // Crash after planning, before run admission.
 const wrapped=environment.DB as {prepare:(sql:string)=>unknown};const original=wrapped.prepare;let crashed=false;
 wrapped.prepare=(sql:string)=>{if(!crashed&&sql.includes("'workflow-run',?,?,?")){crashed=true;throw new Error('simulated worker crash');}return original(sql);};
 t.after(()=>{wrapped.prepare=original;});
 await assert.rejects(ask('owner',message,false,undefined,'current',{workflowRequestId:'restart-request-01'}),/simulated worker crash/);
 wrapped.prepare=original;
 assert.equal(count('workflow-run'),0);
 await setMemoryLearning('owner',false);await setMemoryLearning('owner',true);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.planning.leaseUntil',1) WHERE kind='workflow-request'").run();
 const retried=await ask('owner',message,false,undefined,'current',{workflowRequestId:'restart-request-01'});
 assert.equal(retried.workflow?.status,'succeeded');
 const request=JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='workflow-request'").get() as Data).data));
 assert.deepEqual(request.learning,{enabled:true,generation:0},'replay never upgrades the reservation identity');
 assert.equal((await getRun('owner',retried.workflow!.runId!))?.learning?.generation,0);
 assert.equal(count('workflow-template-lifecycle'),0,'no candidate from the pre-toggle admission');assert.equal(count('workflow-template-version'),0);
});

test('review 33: a request admitted while learning was off never learns after learning is enabled',async t=>{
 const {count}=fixture(t,false);
 const {setMemoryLearning}=await import('../lib/oron/auto-memory.ts');
 const calls=newCalls();const base=researchFetch(calls);let toggle=true;
 globalThis.fetch=(async(url:string|URL|Request,init?:RequestInit)=>{
  if(toggle&&String(init?.body).includes('oron_workflow_plan')){toggle=false;await setMemoryLearning('owner',true);}
  return base(url,init);
 }) as typeof fetch;
 const first=await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
 assert.equal(first.workflow?.status,'succeeded');assert.equal(count('workflow-template-lifecycle'),0);assert.equal(count('workflow-template-version'),0);
 await chatModule.tickWorkflows('owner');assert.equal(count('workflow-template-lifecycle'),0);
 globalThis.fetch=base;
 await ask('owner','Search the web for when the Example Show opens and then summarise it.',false,undefined,'current');
 assert.equal(count('workflow-template-lifecycle'),1,'control: admitted while enabled');
});

test('review 33: an off→on toggle between the finalization precheck and the insert never recreates a candidate',async t=>{
 const f=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
 f.sqlite.prepare("DELETE FROM records WHERE kind IN ('workflow-template-lifecycle','workflow-template-version')").run();
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.learningRecorded',json('false')) WHERE kind='workflow-run'").run();
 const runId=String((f.sqlite.prepare("SELECT id FROM records WHERE kind='workflow-run'").get() as Data).id);
 const wrapped=environment.DB as {prepare:(sql:string)=>unknown};const original=wrapped.prepare;let fired=false;
 wrapped.prepare=(sql:string)=>{if(!fired&&sql.includes("'workflow-template-version',?,?,?")){fired=true;f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.memoryLearning.generation',COALESCE(json_extract(value,'$.memoryLearning.generation'),0)+2) WHERE key='settings:owner'").run();}return original(sql);};
 t.after(()=>{wrapped.prepare=original;});
 assert.equal(await chatModule.finalizeTerminalLearning('owner',runId),false);wrapped.prepare=original;
 assert.ok(fired);assert.equal(f.count('workflow-template-version'),0);assert.equal(f.count('workflow-template-lifecycle'),0);
 await chatModule.tickWorkflows('owner');
 assert.equal(f.count('workflow-template-lifecycle'),0,'a later retry stays revoked');
});

test('review 33: stale direct-template admission is refused after a learning toggle; the current generation is admitted',async t=>{
 const versionId='wftv-'+'e'.repeat(64),artifactHash='f'.repeat(64);
 const {f,request,planning,plan}=await seedRun(t,{versionId,artifactHash,lifecycleRevision:1,state:'verified'});
 assert.deepEqual(request.learning,{enabled:true,generation:0});
 f.insert(versionId,'workflow-template-version',{family:'research-summary',artifactHash});
 f.insert('wftl-'+versionId,'workflow-template-lifecycle',{versionId,artifactHash,state:'verified',revision:1});
 const input={requestId:request.id,conversationId:'current',plan,planHash:'p',lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null},privacyRevision:0,planningCalls:0,replans:0,realWorld:true,planningFence:planning.fence};
 f.setSettings({memoryLearning:{enabled:true,generation:2}});
 await assert.rejects(store.createRun('owner',{...input,learning:request.learning}),/context changed/,'off→on since admission');
 await assert.rejects(store.createRun('owner',{...input,learning:{enabled:false,generation:2}}),/context changed/,'admitted while off');
 await assert.rejects(store.createRun('owner',input),/context changed/,'no identity is learning-ineligible');
 f.setSettings({memoryLearning:{enabled:false,generation:3}});
 await assert.rejects(store.createRun('owner',{...input,learning:{enabled:true,generation:3}}),/context changed/,'disabled now');
 f.setSettings({memoryLearning:{enabled:true,generation:2}});
 assert.equal((await store.createRun('owner',{...input,learning:{enabled:true,generation:2}})).learning?.generation,2,'unchanged generation is admitted');
});

function lineageRun(id:string,lineage:Data,extra:Data={}){
 return {owner:'owner',conversationId:'current',requestId:'q-'+id,status:'succeeded',realWorld:true,privacyRevision:0,planRevision:1,planHash:'p',
  plan:{steps:[{id:'answer',module:'evidence.synthesize',version:1,dependsOn:[],inputs:[],required:true}],capabilities:[]},
  steps:{answer:{status:'succeeded',attempts:1,verified:true,output:{summary:'PRIVATE_DERIVED '+id,abstained:false,citations:[]}}},
  lineage:{sourceRevisions:[],contextMessageRefs:[],selectedSourceIds:null,...lineage},budget:{invocations:1,planningCalls:1,replans:0},lease:{fence:1,until:0},actionIds:[],limitations:[],...extra};
}
for(const kind of ['memory','wiki-page'] as const){
 test(`review 34: forgetting a ${kind} purges nested workflow-run lineage and runs that recalled its dependent messages`,async t=>{
  const {insert,sqlite,count}=fixture(t);
  const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
  insert('rec-a',kind,{title:'Private',content:'PRIVATE_SOURCE_TEXT',reviewed:true},1);
  insert('rec-b',kind,{title:'Unrelated',content:'kept',reviewed:true},1);
  const field=kind==='memory'?'memoryRevisions':'wikiRevisions',ids=kind==='memory'?'memoryIds':'wikiIds',other=kind==='memory'?'wikiIds':'memoryIds';
  insert('run-direct','workflow-run',lineageRun('run-direct',{[field]:[{id:'rec-a',updatedAt:1}]}));
  // A message derived from the record, recalled as context by a later run whose answer was committed.
  insert('msg-derived','message',{conversationId:'current',role:'assistant',content:'derived',[ids]:['rec-a'],[other]:[],sourceIds:[]},10);
  insert('run-recall','workflow-run',lineageRun('run-recall',{contextMessageRefs:[{id:'msg-derived',conversationId:'current'}]}));
  insert('msg-answer','message',{conversationId:'current',role:'assistant',content:{summary:'PRIVATE_DERIVED run-recall'},workflowRunId:'run-recall',memoryIds:[],wikiIds:[],sourceIds:[]},12);
  // Controls: an unrelated run (other record), an unrelated message, and another owner's run naming the same ID.
  insert('run-unrelated','workflow-run',lineageRun('run-unrelated',{[field]:[{id:'rec-b',updatedAt:1}]}));
  insert('msg-unrelated','message',{conversationId:'current',role:'user',content:'kept',memoryIds:[],wikiIds:[],sourceIds:[]},11);
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('run-foreign','other','workflow-run',JSON.stringify({...lineageRun('run-foreign',{[field]:[{id:'rec-a',updatedAt:1}]}),owner:'other'}),1,1);
  assert.match(JSON.stringify(await chatModule.publicRun('owner','run-direct')),/PRIVATE_DERIVED/,'served before forgetting');
  const result=await forgetPrivateRecord('owner',kind,'rec-a');
  assert.equal(await getRun('owner','run-direct'),null,'nested-lineage run purged');
  assert.equal(await chatModule.publicRun('owner','run-direct'),null);assert.equal(await chatModule.publicRun('owner','run-recall'),null,'recalled-message run purged');
  const remaining=JSON.stringify(sqlite.prepare("SELECT data FROM records WHERE owner='owner'").all());
  assert.doesNotMatch(remaining,/PRIVATE_DERIVED run-(direct|recall)/,'derived content is purged, not just made ineligible');
  assert.doesNotMatch(remaining,/PRIVATE_SOURCE_TEXT/);
  assert.ok(result.forgotten.messageIds.includes('msg-answer')&&result.forgotten.messageIds.includes('msg-derived'));
  assert.ok(await getRun('owner','run-unrelated'),'unrelated run kept');
  assert.ok(sqlite.prepare("SELECT 1 FROM records WHERE id='msg-unrelated'").get(),'unrelated message kept');
  assert.ok(sqlite.prepare("SELECT 1 FROM records WHERE id='run-foreign' AND owner='other'").get(),'other owner untouched');
  assert.equal(count('workflow-run'),2);
  // A retry of the same forget is idempotent.
  await forgetPrivateRecord('owner',kind,'rec-a');assert.equal(count('workflow-run'),2);
 });
}

test('review 32: a client-ID request is bound to its original head; an unrelated newer turn refuses it before planning or append',async t=>{
 const {count,insert}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const message='Search the web for when the Example Fair opens and then summarise it.';
 // Reserved at head H (empty chat), then the worker dies before planning.
 const canonicalHash=await contracts.sha256Hex(JSON.stringify({conversationId:'current',message,sourceIds:null,attachments:[]}));
 await store.reserveWorkflowRequest('owner',{conversationId:'current',identity:'client',key:'head-bound-0001',canonicalHash,head:null});
 // An unrelated direct turn advances the head to H2.
 await ask('owner','Search the web for when the Example Show opens and then summarise it.',false,undefined,'current');
 const planner=calls.planner,messages=count('message'),runs=count('workflow-run');
 await assert.rejects(ask('owner',message,false,undefined,'current',{workflowRequestId:'head-bound-0001'}),/conversation changed/);
 assert.equal(calls.planner,planner,'no planning under the wrong head');assert.equal(count('message'),messages,'no append');assert.equal(count('workflow-run'),runs);
 // A head change while planning is refused atomically at run admission.
 const base=researchFetch(calls);let interject=true;
 globalThis.fetch=(async(url:string|URL|Request,init?:RequestInit)=>{
  if(interject&&String(init?.body).includes('oron_workflow_plan')){interject=false;insert('interjected','message',{conversationId:'current',role:'user',content:'unrelated',memoryIds:[],wikiIds:[],sourceIds:[]},Date.now()+60_000);}
  return base(url,init);
 }) as typeof fetch;
 const before=count('workflow-run');
 await assert.rejects(ask('owner','Search the web for when the Example Gala opens and then summarise it.',false,undefined,'current',{workflowRequestId:'head-bound-0002'}),/conversation changed/);
 assert.equal(count('workflow-run'),before,'no run admitted under a different head');assert.equal(count('message'),messages+1,'only the interjected message');
});

test('review 32: a client-ID retry after its own committed answer is an immutable replay; linked resumption still advances',async t=>{
 const {count}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const message='Search the web for when the Example Fair opens and then summarise it.';
 const first=await ask('owner',message,false,undefined,'current',{workflowRequestId:'own-replay-0001'});
 const planner=calls.planner,messages=count('message');
 const again=await ask('owner',message,false,undefined,'current',{workflowRequestId:'own-replay-0001'}) as Data;
 assert.equal(again.replayed,true);assert.equal(again.id,first.id);assert.equal(again.workflow.runId,first.workflow?.runId);
 assert.deepEqual(again.reply,first.reply,'the stored answer is returned unchanged');
 assert.equal(calls.planner,planner,'no re-planning');assert.equal(count('message'),messages,'no duplicate append');
});

test('review 32: replaying an approval-linked client request resumes the run without a duplicate append or draft',async t=>{
 const {rows,sqlite,count}=await captureFixture(t);
 const state={planner:0,writes:0,gmail:0};globalThis.fetch=captureFetch(state);
 const message='Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const first=await ask('owner',message,false,undefined,'current',{workflowRequestId:'linked-replay-01'});
 assert.equal(first.workflow?.status,'awaiting_approval');const messages=count('message');
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','succeeded','$.receipt',json(?)) WHERE kind='action'").run(JSON.stringify({provider:'calendar',externalId:'evt1',url:'https://calendar.google.com/event?eid=evt1',verified:true,detail:'read back'}));
 const replay=await ask('owner',message,false,undefined,'current',{workflowRequestId:'linked-replay-01'}) as Data;
 assert.equal(replay.replayed,true);assert.equal(replay.workflow.runId,first.workflow?.runId);
 assert.equal(rows('action').length,2,'the linked run resumed to the dependent draft');assert.equal(state.planner,1);assert.equal(state.writes,0);
 assert.equal(count('message'),messages,'no duplicate append');
 await ask('owner',message,false,undefined,'current',{workflowRequestId:'linked-replay-01'});
 assert.equal(rows('action').length,2,'repeat replay never redrafts');
});

test('review 32: after an unrelated newer turn, replaying an approval-linked client request returns the saved answer without advancing or drafting',async t=>{
 const {rows,sqlite,count,insert}=await captureFixture(t);
 const state={planner:0,writes:0,gmail:0};globalThis.fetch=captureFetch(state);
 const message='Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const first=await ask('owner',message,false,undefined,'current',{workflowRequestId:'linked-stale-01'});
 assert.equal(first.workflow?.status,'awaiting_approval');assert.equal(rows('action').length,1);
 insert('newer-turn','message',{conversationId:'current',role:'user',content:'unrelated newer turn',memoryIds:[],wikiIds:[],sourceIds:[]},Date.now()+60_000);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','succeeded','$.receipt',json(?)) WHERE kind='action'").run(JSON.stringify({provider:'calendar',externalId:'evt1',url:'https://calendar.google.com/event?eid=evt1',verified:true,detail:'read back'}));
 const messages=count('message'),gmail=state.gmail,before=JSON.stringify(await getRun('owner',first.workflow!.runId!));
 const replay=await ask('owner',message,false,undefined,'current',{workflowRequestId:'linked-stale-01'}) as Data;
 assert.equal(replay.replayed,true);assert.deepEqual(replay.reply,first.reply,'the saved answer is returned unchanged');
 assert.equal(replay.workflow.status,'awaiting_approval');
 assert.equal(rows('action').length,1,'no next draft after an unrelated newer turn');
 assert.equal(state.planner,1);assert.equal(state.gmail,gmail,'no fresh read');assert.equal(state.writes,0);
 assert.equal(count('message'),messages,'no append');
 assert.equal(JSON.stringify(await getRun('owner',first.workflow!.runId!)),before,'the run is not advanced');
});

const HEAD_RACE_HOOKS={
 claim:(sql:string)=>sql.startsWith("UPDATE records SET data=json_set(data,'$.lease.fence',?"),
 save:(sql:string)=>sql.startsWith("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='workflow-run'"),
 draft:(sql:string)=>sql.includes("SELECT ?,?,'action',?,?,?"),
} as const;
function interleaveHeadChange(t:{after:(fn:()=>void)=>void},insert:(id:string,kind:string,data:unknown,time?:number)=>unknown,match:(sql:string)=>boolean){
 const wrapped=environment.DB as {prepare:(sql:string)=>unknown};const original=wrapped.prepare;const state={fired:false};
 wrapped.prepare=(sql:string)=>{if(!state.fired&&match(sql)){state.fired=true;insert('u2-'+Date.now(),'message',{conversationId:'current',role:'user',content:'unrelated newer turn',memoryIds:[],wikiIds:[],sourceIds:[]},Date.now()+60_000);}return original(sql);};
 const restore=()=>{wrapped.prepare=original;};t.after(restore);return {state,restore};
}
for(const point of Object.keys(HEAD_RACE_HOOKS) as Array<keyof typeof HEAD_RACE_HOOKS>){
 test(`review 32: an unrelated turn after the replay head read (at ${point}) blocks linked progress and drafts atomically`,async t=>{
  const {rows,sqlite,count,insert}=await captureFixture(t);
  const state={planner:0,writes:0,gmail:0};globalThis.fetch=captureFetch(state);
  const message='Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
  const first=await ask('owner',message,false,undefined,'current',{workflowRequestId:'atomic-replay-01'});
  assert.equal(first.workflow?.status,'awaiting_approval');
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','succeeded','$.receipt',json(?)) WHERE kind='action'").run(JSON.stringify({provider:'calendar',externalId:'evt1',url:'https://calendar.google.com/event?eid=evt1',verified:true,detail:'read back'}));
  const messages=count('message');
  const hook=interleaveHeadChange(t,insert,HEAD_RACE_HOOKS[point]);
  const replay=await ask('owner',message,false,undefined,'current',{workflowRequestId:'atomic-replay-01'}) as Data;
  hook.restore();
  assert.ok(hook.state.fired,point);
  assert.equal(replay.replayed,true);assert.deepEqual(replay.reply,first.reply);
  assert.equal(rows('action').length,1,'no dependent draft after the head changed');
  const run=await getRun('owner',first.workflow!.runId!);
  assert.deepEqual(run?.actionIds,first.actionIds,'no stale progress links a new action');
  assert.equal(state.planner,1);assert.equal(state.writes,0);
  assert.equal(count('message'),messages+(hook.state.fired?1:0),'no append beyond the interjected turn');
 });
 test(`review 32: an unrelated turn after initial client-ID admission (at ${point}) blocks reads/drafts and retires the run`,async t=>{
  const {rows,count,insert}=await captureFixture(t);
  const state={planner:0,writes:0,gmail:0};globalThis.fetch=captureFetch(state);
  const hook=interleaveHeadChange(t,insert,HEAD_RACE_HOOKS[point]);
  await assert.rejects(ask('owner','Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.',false,undefined,'current',{workflowRequestId:'atomic-initial-01'}),/conversation changed/);
  hook.restore();assert.ok(hook.state.fired,point);
  if(point!=='draft')assert.equal(state.gmail,0,'no read after the head changed');
  assert.equal(rows('action').length,0,'no stale draft');assert.equal(count('message'),1,'only the interjected turn');
  const run=rows('workflow-run')[0];assert.equal(run?.status,'stale');
  await chatModule.tickWorkflows('owner');assert.equal(rows('action').length,0,'background ticks cannot resume it');
 });
}

test('review 36: a same-ID caller reclaims a dead claimant\'s expired planning lease under the remaining budget',async t=>{
 const {sqlite}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const message='Search the web for when the Example Fair opens and then summarise it.';
 const canonicalHash=await contracts.sha256Hex(JSON.stringify({conversationId:'current',message,sourceIds:null,attachments:[]}));
 const {request}=await store.reserveWorkflowRequest('owner',{conversationId:'current',identity:'client',key:'dead-claimant-01',canonicalHash,head:null});
 assert.equal((await store.claimPlanning('owner',request.id,0))?.fence,1);
 // The claimant reserved planning call #1 of 3, then died; its lease is still live briefly.
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.planning.attempts',1,'$.planning.leaseUntil',?) WHERE id=?").run(Date.now()+700,request.id);
 const result=await ask('owner',message,false,undefined,'current',{workflowRequestId:'dead-claimant-01'});
 assert.equal(result.workflow?.status,'succeeded','recovered instead of stranded');assert.equal(calls.planner,1);
 const saved=JSON.parse(String((sqlite.prepare('SELECT data FROM records WHERE id=?').get(request.id) as Data).data));
 assert.equal(saved.planning.fence,2);assert.equal(saved.planning.attempts,2,'only the remaining persisted budget is used');
});

test('review 36: an exhausted planning budget makes no extra call after the lease expires',async t=>{
 const {sqlite}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const message='Search the web for when the Example Fair opens and then summarise it.';
 const canonicalHash=await contracts.sha256Hex(JSON.stringify({conversationId:'current',message,sourceIds:null,attachments:[]}));
 const {request}=await store.reserveWorkflowRequest('owner',{conversationId:'current',identity:'client',key:'exhausted-req-01',canonicalHash,head:null});
 await store.claimPlanning('owner',request.id,0);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.planning.attempts',3,'$.planning.leaseUntil',?) WHERE id=?").run(Date.now()+300,request.id);
 const result=await ask('owner',message,false,undefined,'current',{workflowRequestId:'exhausted-req-01'});
 assert.equal(calls.planner,0,'zero extra planning calls');assert.equal(result.workflow?.runId,null);assert.match(result.reply.summary,/could not plan/i);
});

function interleaveCommit(t:{after:(fn:()=>void)=>void},beforeClaim:()=>Promise<unknown>|unknown){
 const db=environment.DB as {prepare:(sql:string)=>unknown;batch:(s:unknown[])=>Promise<unknown>};
 const prepare=db.prepare,batch=db.batch;const state={pending:false,fired:false};
 db.prepare=(sql:string)=>{if(sql.includes("SELECT ?,?,'message',?,updated_at-?"))state.pending=true;return prepare(sql);};
 db.batch=async(statements:unknown[])=>{if(state.pending&&!state.fired){state.fired=true;state.pending=false;await beforeClaim();}state.pending=false;return batch(statements);};
 const restore=()=>{db.prepare=prepare;db.batch=batch;};t.after(restore);return {state,restore};
}

test('review 37: simultaneous same-ID callers past the head precheck commit exactly one pair and return the same saved IDs',async t=>{
 const {count,rows}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const message='Search the web for when the Example Fair opens and then summarise it.';
 let second:Data|null=null;
 const hook=interleaveCommit(t,async()=>{second=await ask('owner',message,false,undefined,'current',{workflowRequestId:'commit-race-0001'}) as Data;});
 const first=await ask('owner',message,false,undefined,'current',{workflowRequestId:'commit-race-0001'}) as Data;
 hook.restore();assert.ok(hook.state.fired);
 assert.equal(count('message'),2,'exactly one user+assistant pair');assert.equal(count('workflow-commit'),0,'no stuck claim');
 assert.equal(first.replayed,true,'the losing caller replays');assert.equal(second!.replayed,undefined);
 assert.equal(first.id,second!.id);assert.equal(first.userId,second!.userId);assert.deepEqual(first.reply,second!.reply);
 assert.equal(rows('conversation')[0].messageCount,2,'no count drift');assert.equal(calls.planner,1);
});

test('overlapping no-ID chat calls save one fingerprinted run and one conversation pair',async t=>{
 const {count,rows}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const message='Search the web for when the Example Fair opens and then summarise it.';
 let other:Data|undefined;
 const hook=interleaveCommit(t,async()=>{other=await ask('owner',message,false,undefined,'current');});
 const result=await ask('owner',message,false,undefined,'current');
 assert.ok(hook.state.fired);
 assert.equal(count('workflow-run'),1);assert.equal(count('message'),2);
 assert.equal(rows('workflow-request')[0].identity,'fingerprint');
 assert.equal(result.workflow?.runId,other?.workflow.runId);assert.equal(result.id,other?.id);
 assert.equal(calls.planner,1);assert.equal(calls.web,1);assert.equal(calls.synth,1);
});

test('model-first chat recovers a saved multi-step run after reopening the database without a client ID',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'oron-workflow-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const {count,rows,reopen}=fixture(t,false,join(directory,'chat.sqlite'));
 delete environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER='false';});
 const calls=newCalls(),backend=researchFetch(calls);
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(String(init?.body));
  if(body.tools?.some((tool:Data)=>tool.name==='plan_reviewed_workflow'))return outWorkflowSelection([]);
  return backend(url,init);
 };
 const message='Search the web for when the Example Fair opens and then summarise it.';
 // Stop after all steps commit but before the acknowledgement appears in the chat.
 const database=environment.DB as {prepare:(sql:string)=>Stmt};
 const prepare=database.prepare;
 database.prepare=sql=>{if(sql.includes("SELECT ?,?,'message',?,updated_at-?"))throw new Error('interrupted chat commit');return prepare(sql);};
 await assert.rejects(ask('owner',message,false,undefined,'current'),/interrupted chat commit/);
 database.prepare=prepare;
 const [saved]=rows('workflow-run');assert.equal(saved.status,'succeeded');
 assert.equal(count('message'),0);assert.equal(count('workflow-template-version'),0);
 reopen();
 const answer=await ask('owner',message,false,undefined,'current');
 assert.equal(answer.workflow?.runId,saved.id);assert.equal(answer.workflow?.status,'succeeded');
 assert.match(answer.reply.summary,/14 March 2031/);
 assert.deepEqual(rows('message').filter(row=>row.role==='assistant').map(row=>row.workflowRunId),[saved.id]);
 assert.equal(count('workflow-request'),1);assert.equal(count('workflow-run'),1);
 assert.equal(calls.planner,1);assert.equal(calls.web,1);assert.equal(calls.synth,1);assert.deepEqual(calls.other,[]);
});

test('review 37: an unrelated turn after the precheck and before the commit claim writes no stale pair',async t=>{
 const {count,insert,rows}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const hook=interleaveCommit(t,()=>insert('u2-late','message',{conversationId:'current',role:'user',content:'unrelated newer turn',memoryIds:[],wikiIds:[],sourceIds:[]},Date.now()+60_000));
 await assert.rejects(ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current',{workflowRequestId:'commit-stale-0001'}),/conversation changed/);
 hook.restore();assert.ok(hook.state.fired);
 assert.equal(count('message'),1,'only the interjected turn; no stale or partial pair');assert.equal(count('workflow-commit'),0);
 assert.equal(rows('conversation')[0].preview,'','no preview drift');
});

test('review 37: the append commit claim keeps every provenance guard and never leaves a claim behind',async t=>{
 const {count,insert,sqlite}=fixture(t);
 const chats=conversationStore(environment.DB as D1Database);
 insert('notes','source',{provider:'note',title:'Notes',content:'Saved',status:'ready',revision:1});
 const details=(requestId:string)=>({sourceIds:['notes'],sourceRevisions:[{id:'notes',revision:1}],workflowRequestId:requestId});
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='notes'").run();
 assert.equal(await chats.append('owner','current','q','a',details('wfreq-a'),[],undefined,null,{requestId:'wfreq-a',expectedHead:null}),null,'revoked source blocks the commit');
 assert.equal(count('message'),0);assert.equal(count('workflow-commit'),0);
 sqlite.prepare("UPDATE records SET data=json_remove(data,'$.accessStatus') WHERE id='notes'").run();
 const saved=await chats.append('owner','current','q','a',details('wfreq-a'),[],undefined,null,{requestId:'wfreq-a',expectedHead:null});
 assert.ok(saved);assert.equal(count('message'),2);assert.equal(count('workflow-commit'),0);
 assert.equal(await chats.append('owner','current','q','a',details('wfreq-a'),[],undefined,null,{requestId:'wfreq-a',expectedHead:saved!.id}),null,'an answer already exists for this request');
 assert.equal(await chats.append('owner','current','q','b',details('wfreq-b'),[],undefined,null,{requestId:'wfreq-b',expectedHead:null}),null,'stale pre-pair head');
 assert.equal(count('message'),2);
 insert('forgotten-fence','forget-tombstone',{operationId:'op',targetKind:'source',targetId:'notes'});
 assert.equal(await chats.append('owner','current','q','c',details('wfreq-c'),[],undefined,null,{requestId:'wfreq-c',expectedHead:saved!.id}),null,'forgotten context blocks the commit');
 assert.equal(count('message'),2);assert.equal(count('workflow-commit'),0);
 sqlite.prepare("DELETE FROM records WHERE id='forgotten-fence'").run();
 assert.ok(await chats.append('owner','current','q','d',details('wfreq-d'),[],undefined,null,{requestId:'wfreq-d',expectedHead:saved!.id}),'current head commits');
 assert.ok(await chats.append('owner','current','q','e',{sourceIds:[]}),'unfenced legacy append unchanged');
 assert.equal(count('message'),6);
});


test('release integration: a bare Gmail search starts a fresh workflow after a calendar clarification',async t=>{
 const {insert,rows}=await captureFixture(t);
 const state={planner:0,writes:0,gmail:0};globalThis.fetch=captureFetch(state);
 const old='Schedule dinner with Example Friend tomorrow.';
 insert('old-pending-user','message',{conversationId:'current',role:'user',content:old,sourceIds:[]});
 insert('old-pending-answer','message',{conversationId:'current',role:'assistant',content:{summary:'What time?'},completion:{status:'needs_input'},actionIntent:{request:old,status:'needs_input'},sourceIds:[]});
 const result=await ask('owner','Search Gmail for the Example Expo, add it to my calendar and email the summary to friend@example.test.',false,undefined,'current');
 assert.equal(result.workflow?.status,'awaiting_approval');assert.equal(state.planner,1);assert.ok(state.gmail>=1,'the new task reads fresh Gmail evidence');assert.equal(state.writes,0);
 assert.equal(rows('action').length,1,'only the new workflow has a reviewable draft');
 assert.equal(rows('action')[0].payload.title,'Example Expo');
});

test('ask(): a successful adaptive workflow answer records exactly one durable outcome correction anchor',async t=>{
 const {sqlite}=fixture(t,false);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const result=await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,undefined,'current');
 assert.equal(result.workflow?.status,'succeeded');
 const outcomes=sqlite.prepare("SELECT data FROM records WHERE owner='owner' AND kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").all(result.id);
 assert.equal(outcomes.length,1,'workflow answers previously recorded with a null capture, which can never succeed');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='outcome-outbox'").get()?.n,0);
});

test('feedback: unsupported workflow answers also get an anchor; replay is idempotent and a forgotten chat cannot resurrect it',async t=>{
 const {sqlite,insert}=fixture(t);
 insert('notes','source',{provider:'note',title:'Notes',content:'Saved',status:'ready',revision:1});
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const result=await ask('owner','Search the web for when the Example Fair opens and then summarise it.',false,['notes'],'current');
 assert.match(result.reply.summary,/could not plan/i);
 const outcomes=()=>sqlite.prepare("SELECT id FROM records WHERE kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").all(result.id);
 assert.equal(outcomes().length,1);
 const saved=sqlite.prepare("SELECT data FROM records WHERE id=?").get(result.id) as {data:string};
 const captureId=JSON.parse(saved.data).taskCaptureId;assert.equal(typeof captureId,'string','the committed answer carries its own capture');
 const {learningStore}=await import('../lib/oron/learning.ts');const ledger=learningStore(environment.DB as D1Database);
 const pair={messageId:result.id,userMessageId:result.userId,conversationId:'current'};
 assert.equal((await ledger.recordAnswerOutcome('owner',{objective:'x',taskCaptureId:captureId,result:'answered'},pair)).status,'recorded');
 assert.equal(outcomes().length,1,'a replayed observation never duplicates');
 sqlite.prepare("DELETE FROM records WHERE kind='task-outcome'").run();
 await conversationStore(environment.DB as D1Database).remove('owner','current');
 const after=await ledger.recordAnswerOutcome('owner',{objective:'x',taskCaptureId:captureId,result:'answered'},pair);
 assert.deepEqual(after,{status:'failed',reason:'answer_forgotten'});
 assert.equal(outcomes().length,0);assert.equal(Number((sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='outcome-outbox'").get() as Data).n),0);
});

test('feedback: a machine-flagged synthetic memory never enters planner lineage; an unflagged QA work note still does',async t=>{
 const {insert}=fixture(t);
 insert('synthetic-memory','memory',{title:'QA marker',content:'synthetic',origin:'user',reviewed:true,syntheticQa:true},5);
 insert('qa-note','memory',{title:'QA checklist for release',content:'real work note',origin:'user',reviewed:true},5);
 insert('m1','message',{conversationId:'current',role:'assistant',content:'USED_SYNTHETIC',memoryIds:['synthetic-memory'],memoryRevisions:[{id:'synthetic-memory',updatedAt:5}],sourceIds:[],sourceRevisions:[]},10);
 insert('m2','message',{conversationId:'current',role:'assistant',content:'USED_QA_NOTE',memoryIds:['qa-note'],memoryRevisions:[{id:'qa-note',updatedAt:5}],sourceIds:[],sourceRevisions:[]},11);
 const sent=JSON.stringify((await chatModule.loadEligiblePlannerMessages('owner','current',null,[])).messages);
 assert.doesNotMatch(sent,/USED_SYNTHETIC/);assert.match(sent,/USED_QA_NOTE/);
});

test('feedback R12: a committed workflow answer missing its outcome is reconciled exactly once on same-ID replay; forgotten context is not resurrected',async t=>{
 const {sqlite}=fixture(t);
 const calls=newCalls();globalThis.fetch=researchFetch(calls);
 const message='Search the web for when the Example Fair opens and then summarise it.';
 const first=await ask('owner',message,false,undefined,'current',{workflowRequestId:'client-request-r12'});
 const outcomes=()=>sqlite.prepare("SELECT id FROM records WHERE kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").all(first.id);
 assert.equal(outcomes().length,1);
 // Simulate a stop between the committed pair and its recording: no outcome, no outbox.
 sqlite.prepare("DELETE FROM records WHERE kind IN ('task-outcome','outcome-outbox')").run();
 const before={planner:calls.planner,web:calls.web,synth:calls.synth};
 const replay=await ask('owner',message,false,undefined,'current',{workflowRequestId:'client-request-r12'});
 assert.equal(replay.id,first.id);assert.deepEqual(replay.reply,first.reply,'the replayed reply is unchanged');
 assert.deepEqual({planner:calls.planner,web:calls.web,synth:calls.synth},before,'no model or provider replay');
 assert.equal(outcomes().length,1,'reconciled');
 await ask('owner',message,false,undefined,'current',{workflowRequestId:'client-request-r12'});
 assert.equal(outcomes().length,1,'exactly once');
 // Forgotten/expired capture: replay still returns the saved reply but records nothing.
 sqlite.prepare("DELETE FROM records WHERE kind='task-outcome'").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',1) WHERE kind='task-capture'").run();
 const stale=await ask('owner',message,false,undefined,'current',{workflowRequestId:'client-request-r12'});
 assert.equal(stale.id,first.id);assert.equal(outcomes().length,0);
});

test('feedback R12 observer: replay re-runs the idempotent observer for an existing outcome whose observation was lost; duplicates and opt-out are blocked',async t=>{
 const {sqlite,insert}=fixture(t);
 const now=Date.now();
 // A prior correction in another conversation, already observed.
 insert('chat-old','conversation',{title:'old'},now-100);
 insert('old-user','message',{role:'user',conversationId:'chat-old',content:'I prefer concise replies.',sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[]},now-50);
 insert('old-assistant','message',{role:'assistant',conversationId:'chat-old',content:{summary:'ok'},sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[]},now-49);
 insert('old-outcome','task-outcome',{result:'answered',conversationId:'chat-old',observableResult:{messageId:'old-assistant'},sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[]},now-48);
 // A committed pair in the current chat whose outcome exists but whose observation never ran (crash).
 insert('cap-new','task-capture',{conversationId:'current',sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[],contextMessageRefs:[],unscopedContext:false,expiresAt:now+60_000,selectedSourceIds:null},now);
 insert('new-user','message',{role:'user',conversationId:'current',content:'I prefer concise replies.',sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[]},now-1);
 insert('new-assistant','message',{role:'assistant',conversationId:'current',content:{summary:'ok'},taskCaptureId:'cap-new',sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[]},now);
 const pair={messageId:'new-assistant',userMessageId:'new-user',conversationId:'current'};
 const {learningStore}=await import('../lib/oron/learning.ts');
 assert.equal((await learningStore(environment.DB as D1Database).reconcileAnswerOutcome('owner',pair)).status,'recorded');
 const proposals=()=>Number((sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='memory-proposal'").get() as Data).n);
 assert.equal(proposals(),0,'the crash happened after the outcome, before observation');
 const seen:string[]=[];
 const spy=async(owner:string,input:{messageId:string;outcomeId:string})=>{seen.push(input.messageId);const {observeAndProposeBehavior}=await import('../lib/oron/behavior-learning-store.ts');return observeAndProposeBehavior(owner,input);};
 const first=await chatModule.reconcileReplayFeedback('owner',pair,spy);
 assert.equal(first?.status,'recorded');assert.equal((first as {created?:boolean}).created,false,'existing outcome, not a new one');
 assert.deepEqual(seen,['new-user'],'the observer runs for an existing outcome');
 assert.equal(proposals(),1,'the lost habit observation is repaired');
 await chatModule.reconcileReplayFeedback('owner',pair,spy);
 assert.equal(proposals(),1,'repeated replay never duplicates proposals');
 // Opt-out blocks the observer's effect even though replay invokes it.
 sqlite.prepare("DELETE FROM records WHERE kind='memory-proposal'").run();
 sqlite.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").run(JSON.stringify({memoryLearning:{enabled:false}}));
 await chatModule.reconcileReplayFeedback('owner',pair,spy);
 assert.equal(proposals(),0,'learning opt-out blocks observation');
 // Forgetting the answer blocks reconciliation and observation entirely.
 sqlite.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").run(JSON.stringify({memoryLearning:{enabled:true}}));
 sqlite.prepare("DELETE FROM records WHERE kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')='new-assistant'").run();
 sqlite.prepare("DELETE FROM records WHERE id='new-assistant'").run();
 seen.length=0;
 const forgotten=await chatModule.reconcileReplayFeedback('owner',pair,spy);
 assert.equal(forgotten?.status,'failed');assert.deepEqual(seen,[]);assert.equal(proposals(),0);
});

test('feedback R1 transport observer: an executor replay repairs a lost habit observation for an existing outcome idempotently; opt-out and forget block it',async t=>{
 const {sqlite,insert,setSettings}=fixture(t);
 const now=Date.now();
 insert('chat-old','conversation',{title:'old'},now-100);
 insert('old-user','message',{role:'user',conversationId:'chat-old',content:'I prefer concise replies.',sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[]},now-50);
 insert('old-assistant','message',{role:'assistant',conversationId:'chat-old',content:{summary:'ok'},sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[]},now-49);
 insert('old-outcome','task-outcome',{result:'answered',conversationId:'chat-old',observableResult:{messageId:'old-assistant'},sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[]},now-48);
 const {admitTurn,continueTurn,putUnderTurn}=await import('../lib/oron/turns.ts');
 const {learningStore}=await import('../lib/oron/learning.ts');
 const input={owner:'owner',conversationId:'current',key:'r1-observer',requestHash:'hash-r1-observer',channel:'agent' as const};
 // A genuine committed pair with its own capture, written under the turn fence.
 const run=await continueTurn(await admitTurn(input),async fence=>{
  const capture=await putUnderTurn('owner','task-capture',{conversationId:'current',sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[],contextMessageRefs:[],unscopedContext:false,expiresAt:Date.now()+60_000,selectedSourceIds:null},fence);
  return (await conversationStore(environment.DB as D1Database).append('owner','current','I prefer concise replies.',{summary:'Noted.',sections:[],sources:[],followUp:null},{sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[],taskCaptureId:capture.id},[],undefined,fence))!;
 });
 assert.equal(run.kind,'completed');
 const saved=(run as {result:{id:string;userId:string}}).result;
 // The crash happened after the outcome was recorded but before its observation.
 assert.equal((await learningStore(environment.DB as D1Database).reconcileAnswerOutcome('owner',{messageId:saved.id,userMessageId:saved.userId,conversationId:'current'})).status,'recorded');
 const proposals=()=>Number((sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='memory-proposal'").get() as Data).n);
 const outcomes=()=>Number((sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").get(saved.id) as Data).n);
 assert.equal(proposals(),0);
 let reran=0;const rerun=async():Promise<never>=>{reran++;throw new Error('must not rerun');};
 assert.equal((await continueTurn(await admitTurn(input),rerun)).kind,'replayed');
 assert.equal(reran,0);assert.equal(outcomes(),1,'the existing outcome is reused');
 assert.equal(proposals(),1,'the transport replay repairs the lost observation');
 await continueTurn(await admitTurn(input),rerun);
 assert.equal(proposals(),1,'repeated replay never duplicates proposals');assert.equal(outcomes(),1);
 sqlite.prepare("DELETE FROM records WHERE kind='memory-proposal'").run();
 setSettings({memoryLearning:{enabled:false}});
 await continueTurn(await admitTurn(input),rerun);
 assert.equal(proposals(),0,'learning opt-out blocks the observer');
 // A forgotten prompt invalidates the receipt: nothing is disclosed, reconciled or observed.
 setSettings({memoryLearning:{enabled:true}});
 sqlite.prepare("DELETE FROM records WHERE kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").run(saved.id);
 sqlite.prepare('DELETE FROM records WHERE id=?').run(saved.userId);
 assert.deepEqual(await continueTurn(await admitTurn(input),rerun),{kind:'unavailable'});
 assert.equal(outcomes(),0);assert.equal(proposals(),0);assert.equal(reran,0);
});

test('evidence path: links.read fetches a web citation URL only under the unchanged allowlist',async t=>{
 fixture(t);
 const chat=await import('../lib/oron/workflow-chat.ts');
 const fetched:string[]=[];
 globalThis.fetch=(async(url:string|URL|Request)=>{const target=new URL(String(url));fetched.push(target.href);if(target.hostname!=='raw.githubusercontent.com')throw new Error('unexpected network '+target.href);return new Response('# Fixture\n\nThe Example Comet Walk starts on 3 May 2032.\n',{headers:{'content-type':'text/plain; charset=utf-8'}});}) as typeof fetch;
 const adapters=chat.defaultWorkflowAdapters('owner',{conversationId:'current',selectedSourceIds:null});
 const claim='Model claim context (not a fetched source quote): starts in May.';
 const ok=await adapters.linksRead([{id:'web-1',sourceId:null,title:'Comet Walk',url:'https://raw.githubusercontent.com/oron-fixtures/events/main/comet.md',content:claim,provider:'web'}] as never);
 assert.equal(ok.status,'ok');
 const page=(ok as Data).documents[0];
 assert.equal(page.provider,'link','fetched pages are link evidence, the claim stays a claim');
 assert.match(page.content,/3 May 2032/);
 fetched.length=0;
 const unsupported=await adapters.linksRead([{id:'web-1',sourceId:null,title:'Comet Walk',url:'https://example.org/comet',content:claim,provider:'web'}] as never);
 assert.notEqual(unsupported.status==='ok'&&(unsupported as Data).documents.length>0,true,'an unsupported host yields no page');
 assert.ok(fetched.every(url=>!url.includes('example.org')),'the unsupported host is never fetched');
 const mail=await adapters.linksRead([{id:'g-1',sourceId:'gmail',title:'Newsletter',url:'https://raw.githubusercontent.com/oron-fixtures/events/main/comet.md',content:'No links here.',provider:'gmail'}] as never);
 assert.equal(mail.status,'unavailable','non-web documents still seed only from links in their content');
});

test('evidence path: web.research v2 invalidates old research templates; other families keep their versions',()=>{
 assert.equal(WORKFLOW_MODULES['web.research']!.version,2);
 for(const id of ['gmail.search','drive.lookup','sources.search','links.read','evidence.synthesize','action.email','action.calendar','action.task','action.notion'])assert.equal(WORKFLOW_MODULES[id]!.version,1,`${id} is unchanged`);
});

test('empty public research suggests a better public query and leaves dependent work blocked',async t=>{
 const run=await plannedRun(t);
 const result=await runner.executeRun(run as never,baseAdapters({webResearch:async()=>({status:'ok',documents:[]})}),memoryPersistence() as never);
 const {reply,completion}=chatModule.presentRun(result);
 assert.match(reply.sections.flatMap(section=>section.items).join(' '),/official name.*year or location/);
 assert.equal(reply.followUp,null);
 assert.equal(completion.status,'incomplete');
 assert.equal(result.steps.answer.status,'blocked');
 assert.deepEqual(result.actionIds,[]);
});

for (const mode of ['normal', 'action receipt storage unavailable', 'resume named web plan', 'reopen active workflow check', 'reopen active workflow check after source change', 'stop named web plan before approval', 'stop named web plan after attempt', 'post rate limited', 'post response lost', 'posting interrupted', 'button rate limited', 'button response lost', 'relinked while waiting', 'web approval', 'web approval then cancel', 'web approval then relink', 'Telegram then cancel', 'Telegram stop before approval', 'Telegram stop during relink', 'Telegram approval during quiet hours', 'web approval during quiet hours', 'web approval on an older plan', 'web approval verified immediately', 'web approval verified immediately in quiet hours', 'web approval verified immediately then relinked', 'web approval verified immediately with prearmed watch', 'unrelated inbox refresh', 'invitation changed on refresh', 'invitation removed on refresh', 'implicit cross-app request', 'model chooses not to launch', 'model invents a write'] as const) {
test(`Telegram resumes a Gmail-to-Calendar-to-Gmail plan after independent readback (${mode})`, async t => {
 const viaWeb=mode.startsWith('web approval');
 const immediate=mode.startsWith('web approval verified immediately');
 const prearmed=mode.endsWith('prearmed watch');
 const activeCheck=mode.startsWith('reopen active workflow check');
 const refreshAfterCheck=mode.endsWith('after source change');
 const refreshCase=mode.endsWith('refresh')||refreshAfterCheck;
 const namedStop=mode.startsWith('stop named web plan');
 const resumeWebPlan=mode==='resume named web plan'||namedStop||activeCheck;
 let refresh=false;
 const start=Date.UTC(2031,3,1,12);
 t.mock.timers.enable({apis:['Date'],now:start});
 const f=await captureFixture(t);
 const prior={token:environment.TELEGRAM_BOT_TOKEN,secret:environment.TELEGRAM_WEBHOOK_SECRET,router:environment.MODEL_FIRST_ROUTER};
 environment.MODEL_FIRST_ROUTER='true';
 environment.TELEGRAM_BOT_TOKEN='12345:synthetic_workflow_bot_token_12345';
 environment.TELEGRAM_WEBHOOK_SECRET='synthetic-workflow-hook';
 t.after(()=>{environment.TELEGRAM_BOT_TOKEN=prior.token;environment.TELEGRAM_WEBHOOK_SECRET=prior.secret;environment.MODEL_FIRST_ROUTER=prior.router;});
 f.sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const {keySet,saveSettings,settings}=await import('../lib/oron/store.ts');
 await keySet('owner','owner');
 await saveSettings('owner',{...await settings('owner'),telegramChatId:'123',telegramUserId:'456',googleExpires:start+12*3_600_000});
 const {webhookRequest}=await import('../lib/oron/telegram.ts');
 const {tickScheduled}=await import('../lib/oron/scheduling.ts');
 const delegated=captureFetch({planner:0,writes:0,gmail:0});
 const telegram:{method:string;body:Data}[]=[];
 const emailMessages:number[]=[], emailEdits:Data[]=[];
 let emailPosts=0;
 const calendar:Data[]=[];
 const mail:Data[]=[];
 const request=mode==='implicit cross-app request'
  ?'The Example Expo details are in my Gmail. Add it to my calendar and let friend@example.test know when it’s in.'
  :resumeWebPlan?'Find “Example Expo” in my Gmail, add it to my calendar and email the summary to friend@example.test.'
   :'Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const resumeNamedPlan='Show the next approval for my plan “Example Expo”';
 const reopenActiveCheck='Reopen the status check for my plan “Example Expo”';
 const reopenEarlierCheck='Show me the earlier action from my stopped plan “Example Expo”';
 const readNamedPlan='What’s the status of my plan “Example Expo”? Include exact sources.';
 const readCurrentPlan='What’s the status of this plan?';
 const stopNamedPlan='Stop the plan “Example Expo”';
 let calendarVisible=immediate,calGets=0,routerCalls=0,recoveries=0;
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(String(input)),method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  const inputMessage=body?.tools&&JSON.parse(String(body.input)).message;
  if(resumeWebPlan&&[resumeNamedPlan,reopenEarlierCheck,reopenActiveCheck,readNamedPlan,readCurrentPlan].includes(inputMessage)){
   assert.ok(body!.tools.some((tool:Data)=>tool.name==='read_workflow_progress'));
   recoveries++;
   return Response.json({output:[{type:'function_call',name:'read_workflow_progress',arguments:JSON.stringify({
    operation:[resumeNamedPlan,reopenEarlierCheck,reopenActiveCheck].includes(inputMessage)?'review':'status', target:inputMessage===readCurrentPlan?'latest':'named',
    title:inputMessage===readCurrentPlan?null:'Example Expo',
   })}]});
  }
  if(url.hostname==='api.openai.com'&&body?.tools?.some((tool:Data)=>tool.name==='reopen_action_review')){
   return Response.json({output:[{type:'function_call',name:'reopen_action_review',arguments:'{}'}]});
  }
  if(url.hostname==='api.openai.com'&&body?.tools?.some((tool:Data)=>tool.name==='stop_reviewed_workflow')){
   assert.deepEqual(JSON.parse(String(body.input)).recentTurns,[],'private plan context stays out of the stop selector');
   assert.doesNotMatch(String(body.input),/Example Expo|friend@example/);
   if(mode==='Telegram stop during relink'){
    await saveSettings('owner',{...await settings('owner'),telegramChatId:'987',telegramUserId:'654'});
   }
   return Response.json({output:[{type:'function_call',name:'stop_reviewed_workflow',arguments:'{}'}]});
  }
  if(url.hostname==='api.openai.com'&&body?.tools?.some((tool:Data)=>tool.name==='plan_reviewed_workflow')&&JSON.parse(body.input).message===request){
   routerCalls++;
   if(mode==='model chooses not to launch'){
    assert.ok(body.tools.some((tool:Data)=>tool.name==='reply_directly'),'the model can choose a separate answer');
    return Response.json({output:[{type:'function_call',name:'reply_directly',arguments:JSON.stringify({reply:'Which part should we start with?'})}]});
   }
   if(mode==='model invents a write')return outWorkflowSelection([{kind:'calendar',instruction:'add it to my calendar'},{kind:'email',instruction:'email the summary to somebody else'}]);
   return outWorkflowSelection([
    {kind:'calendar',instruction:mode==='implicit cross-app request'?'Add it to my calendar':'add it to my calendar'},
    {kind:'email',instruction:mode==='implicit cross-app request'?'let friend@example.test know':'email the summary to friend@example.test'},
   ]);
  }
  if(url.hostname==='api.telegram.org'){
   const name=url.pathname.split('/').at(-1)!;
   const limited=()=>Response.json({ok:false,error_code:429,parameters:{retry_after:120}},{status:429});
   if(name==='sendMessage'&&String(body?.text).startsWith('Review Email')){
    emailPosts++;
    if(mode==='post rate limited'&&emailPosts===1)return limited();
    emailMessages.push(telegram.length+1);
    if(mode==='post response lost'&&emailPosts===1){
     telegram.push({method:name,body:body!});
     throw new Error('fixture lost Telegram send response after delivery');
    }
   }
   if(name==='editMessageReplyMarkup'&&emailMessages.includes(body?.message_id)){
    emailEdits.push(body!);
    if(emailEdits.length===1&&mode!=='post response lost'&&mode!=='posting interrupted'){
     const watch=f.rows('calendar-outcome-watch')[0];
     assert.equal(watch.review.stage,'button','the exact button is saved before its first edit');
     assert.equal(watch.review.button.messageId,body?.message_id);
     assert.ok(watch.nextCheckAt<watch.review.button.expiresAt,'a worker restart can recover before the button expires');
    }
    if(emailEdits.length===1&&(mode==='button rate limited'||mode==='relinked while waiting'))return limited();
    if(mode==='button response lost'){
     if(emailEdits.length===1){
      telegram.push({method:name,body:body!});
      throw new Error('fixture lost Telegram edit response after applying the keyboard');
     }
     return Response.json({ok:false,error_code:400,description:'Bad Request: message is not modified'},{status:400});
    }
   }
   telegram.push({method:name,body:body!});
   return Response.json({ok:true,result:name==='sendMessage'?{message_id:telegram.length}:true});
  }
  const eventBase='/calendar/v3/calendars/primary/events';
  if(url.hostname==='www.googleapis.com'){
   if(url.pathname===eventBase&&method==='POST'){
    calendar.push(body!);
    if(immediate)return Response.json({id:body!.id});
    throw new Error('fixture lost Calendar response');
   }
   if(calendar.length&&url.pathname===eventBase+'/'+calendar[0].id&&method==='GET'){
    calGets++;
    if(!calendarVisible)return new Response('{}',{status:404});
    const event=calendar[0];
    return Response.json({...event,status:'confirmed',htmlLink:'https://calendar.google.com/event?eid='+event.id});
   }
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname==='/gmail/v1/users/me/messages/send'&&method==='POST'){
   const raw=Buffer.from(body!.raw,'base64url').toString('utf8');
   const [header,plain]=raw.split('\r\n\r\n');
   mail.push({headers:header.split('\r\n').map(line=>({name:line.split(': ')[0],value:line.slice(line.indexOf(': ')+2)})),
    body:{data:Buffer.from(plain).toString('base64url')},mimeType:'text/plain'});
   return Response.json({id:'sent-expo'});
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname==='/gmail/v1/users/me/messages/sent-expo'){
   return Response.json({id:'sent-expo',labelIds:['SENT'],payload:mail[0]});
  }
  if(refreshCase&&url.hostname==='gmail.googleapis.com'){
   if(url.pathname.endsWith('/messages')&&url.searchParams.get('q')?.includes('in:inbox')){
    const ids=!refresh?['expo1']:mode==='invitation removed on refresh'?['unrelated']:mode==='unrelated inbox refresh'?['unrelated','expo1']:['expo1'];
    return Response.json({messages:ids.map(id=>({id}))});
   }
   if(url.pathname.endsWith('/messages/unrelated'))return Response.json({id:'unrelated',threadId:'new',internalDate:String(start),
    payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'Unrelated email'}],body:{data:Buffer.from('A different invitation.').toString('base64url')}}});
   if(refresh&&(mode==='invitation changed on refresh'||refreshAfterCheck)&&url.pathname.endsWith('/messages/expo1')){
    const original=await (await delegated(input,init)).json() as Data;
    original.payload.body.data=Buffer.from('The Example Expo moved to another date.').toString('base64url');
    return Response.json(original);
   }
  }
  return delegated(input,init);
 }) as typeof fetch;
 const deliver=async(update:Data)=>{
  const jobs:Promise<unknown>[]=[];
  const response=await webhookRequest(new Request('https://oron.example.test/api/telegram/webhook',{
   method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'synthetic-workflow-hook'},body:JSON.stringify(update),
  }),{waitUntil(promise){jobs.push(promise);}});
  await Promise.all(jobs);
  assert.equal(response.status,200,await response.text());
 };
 const chat={id:123,type:'private'};
 const from={id:456};
 const buttons=(label:string)=>telegram.filter(call=>call.method==='editMessageReplyMarkup'&&call.body.reply_markup.inline_keyboard[0][0].text===label);
 const callback=(id:number,card:Data)=>({update_id:id,callback_query:{id:String(id),from,message:{message_id:card.message_id,chat},data:card.reply_markup.inline_keyboard[0][0].callback_data}});
 const sendTexts=()=>telegram.filter(call=>call.method==='sendMessage').map(call=>String(call.body.text));
 const {syncSource}=await import('../lib/oron/sources.ts');
 const originalRevision=refreshCase?(await syncSource('owner','mail')).revision:null;
 const say=(id:number,text:string)=>deliver({update_id:id,message:{message_id:id,chat,from,text}});
 if(resumeWebPlan){
  const origin=await ask('owner',request,false,undefined,'current');
  assert.equal(origin.workflow?.status,'awaiting_approval');
  await say(690,readCurrentPlan);
  assert.match(sendTexts().at(-1)??'',/couldn’t find that plan in this chat/);
  assert.equal(buttons('Approve & run').length,0);
  await say(701,resumeNamedPlan);
  assert.ok(f.rows('message').some(row=>row.workflowRunId===origin.workflow?.runId&&row.conversationId!=='current'
   &&row.actionIds?.[0]===origin.actionIds[0]&&row.contextMessageRefs?.some((ref:Data)=>ref.id===origin.id&&ref.conversationId==='current')));
 }else await say(701,request);
 assert.equal(routerCalls,1);
 if(mode==='model chooses not to launch'||mode==='model invents a write'){
  assert.ok(sendTexts().includes(mode==='model chooses not to launch'?'Which part should we start with?':'Couldn’t match every step to your request. Can you spell out the steps you want?'));
  assert.equal(f.rows('workflow-run').length,0);
  assert.equal(f.rows('action').length,0);
  return;
 }
 const runId=f.rows('workflow-run')[0]?.id as string|undefined;
 assert.ok(runId);
 assert.deepEqual(f.rows('action').map(a=>[a.payload.kind,a.status,a.workflowRunId]),[['calendar','draft',runId]]);
 assert.equal(buttons('Approve & run').length,1);
 assert.deepEqual([calendar.length,mail.length],[0,0]);
 const approval=callback(702,buttons('Approve & run')[0].body);
 if(refreshCase&&!refreshAfterCheck){
  const sourceRefs=(await getRun('owner',runId))?.lineage.sourceRevisions;
  assert.deepEqual(sourceRefs?.[0].gmailProof?.documents.map(doc=>doc.id),['gmail:expo1']);
  assert.deepEqual(f.rows('action')[0].sourceRevisions[0].gmailProof,sourceRefs?.[0].gmailProof);
  refresh=true;
  const currentRevision=(await syncSource('owner','mail')).revision;
  assert.notEqual(currentRevision,originalRevision,'the collection really advanced');
  if(mode!=='unrelated inbox refresh'){
   await deliver(approval);
   assert.deepEqual([calendar.length,mail.length],[0,0]);
   assert.equal(f.rows('action').length,1,'the old review cannot authorize changed or removed evidence');
   assert.equal((await chatModule.advanceWorkflowRun('owner',runId))?.status,'stale');
   return;
  }
 }

 if(activeCheck){
  await deliver(approval);
  assert.equal(f.rows('action')[0]?.status,'unknown');
  assert.deepEqual([calendar.length,calGets,mail.length],[1,0,0]);
  const expired=buttons('Check status').at(-1);
  assert.ok(expired);
  t.mock.timers.setTime(start+11*60_000);
  calendarVisible=true;
  await deliver(callback(718,expired.body));
  assert.equal(calGets,0,'the original button has expired');
  await say(719,readNamedPlan);
  assert.match(sendTexts().at(-1)??'',/don’t have a verified result for the Calendar event/);
  assert.equal(buttons('Check status').length,1,'an ordinary status question stays read-free');
  await say(720,reopenActiveCheck);
  const fresh=buttons('Check status').at(-1);
  assert.ok(fresh&&fresh.body.message_id!==expired.body.message_id,'the active plan offers a new status check');
  assert.deepEqual([calendar.length,calGets,mail.length,buttons('Approve & run').length],[1,0,0,1]);
  if(refreshAfterCheck){
   refresh=true;
   assert.notEqual((await syncSource('owner','mail')).revision,originalRevision);
  }
  await deliver(callback(721,fresh.body));
  await deliver(callback(722,fresh.body));
  assert.deepEqual([calendar.length,calGets,mail.length],[1,refreshAfterCheck?0:1,0]);
  assert.equal(f.rows('action')[0]?.status,refreshAfterCheck?'unknown':'succeeded');
  assert.equal(buttons('Approve & run').length,refreshAfterCheck?1:2,'only a verified result opens the next review');
  assert.equal(emailPosts,refreshAfterCheck?0:1);
  return;
 }

 const stop=async(id:number,text='Stop this plan')=>deliver({update_id:id,message:{message_id:id,chat,from,text}});
 if(namedStop){
  const attemptFirst=mode==='stop named web plan after attempt';
  await stop(707);
  assert.match(sendTexts().at(-1)??'',/in this chat/);
  await stop(708,'Stop the plan “Example”');
  assert.match(sendTexts().at(-1)??'',/saved plan with that exact name/);
  await deliver({update_id:709,message:{message_id:709,chat,from,text:stopNamedPlan,forward_date:Math.floor(start/1000)}});
  assert.equal((await getRun('owner',runId))?.status,'awaiting_approval');
  if(attemptFirst){
   await deliver(approval);
   assert.equal(f.rows('action')[0]?.status,'unknown');
   assert.deepEqual([calendar.length,calGets,mail.length],[1,0,0]);
  }
  await stop(710,stopNamedPlan);
  await stop(710,stopNamedPlan);
  assert.equal((await getRun('owner',runId))?.status,'cancelled');
  const saved=f.rows('message').filter(row=>row.workflowStoppedId===runId);
  assert.equal(saved.length,1,'a replay keeps the same acknowledgement');
  assert.notEqual(saved[0].conversationId,'current');
  assert.deepEqual(saved[0].contextMessageRefs.map((ref:Data)=>ref.conversationId),['current','current']);
  assert.equal(saved[0].workflowStopChange,undefined);
  calendarVisible=true;
  t.mock.timers.setTime(start+16*60_000);
  await tickScheduled('owner',start+16*60_000);
  await deliver(approval);
  assert.deepEqual([calendar.length,calGets,mail.length],[attemptFirst?1:0,0,0]);
  assert.equal(f.rows('action').length,1);
  if(attemptFirst){
   await say(711,readNamedPlan);
   assert.match(sendTexts().at(-1)??'',/Plan stopped.*Calendar event still needs checking/);
   assert.equal(calGets,0,'a status projection reads the saved action only');
   const expired=buttons('Check status').at(-1);
   assert.ok(expired);
   await deliver(callback(712,expired.body));
   assert.equal(calGets,0,'an expired check cannot open the provider');
   await say(714,reopenEarlierCheck);
   const fresh=buttons('Check status').at(-1);
   assert.ok(fresh&&fresh.body.message_id!==expired.body.message_id);
   assert.equal(buttons('Approve & run').length,1,'reopening a check never offers a new approval');
   assert.equal(calGets,0,'the fresh button is still read-free before the tap');
   await deliver(callback(715,fresh.body));
   await deliver(callback(716,fresh.body));
   assert.deepEqual([calendar.length,calGets,mail.length],[1,1,0]);
   assert.equal(f.rows('action')[0]?.receipt?.verified,true);
   assert.equal((await getRun('owner',runId))?.status,'cancelled');
   await say(717,readNamedPlan);
   const reply=telegram.findLast(call=>call.method==='sendMessage')!.body;
   assert.match(reply.text,/plan was cancelled/i);
   assert.ok(reply.entities.some((entity:Data)=>entity.url==='https://calendar.google.com/event?eid='+calendar[0].id));
  }else{
   const retired=f.rows('action')[0];
   assert.equal(retired.status,'cancelled');
   assert.equal(retired.approval,undefined);
   await say(711,'/review');
   assert.match(sendTexts().at(-1)??'',/Nothing’s waiting for review/);
  }
  assert.equal(emailPosts,0);
  return;
 }
 if(mode==='Telegram stop before approval'||mode==='Telegram stop during relink'){
  if(mode==='Telegram stop before approval'){
   await deliver({update_id:707,message:{message_id:707,chat,from,text:'Stop this plan',forward_date:Math.floor(start/1000)}});
   assert.equal((await getRun('owner',runId))?.status,'awaiting_approval','forwarded text has no cancellation authority');
   await stop(708,'Stop the plan “a different fixture plan”');
   assert.equal((await getRun('owner',runId))?.status,'awaiting_approval','a wrong name cannot stop the current plan');
  }
  await stop(710);
  if(mode==='Telegram stop during relink'){
   assert.equal((await getRun('owner',runId))?.status,'awaiting_approval');
   assert.equal(sendTexts().filter(text=>text.includes('Stopped')).length,0);
   assert.ok(f.rows('message').every(row=>row.workflowStoppedId!==runId),'the old pair cannot persist a stop acknowledgement');
   assert.deepEqual([calendar.length,mail.length],[0,0]);
   return;
  }
  assert.equal((await getRun('owner',runId))?.status,'cancelled');
  assert.ok(sendTexts().includes('Stopped the remaining steps'));
  const acknowledgement=f.rows('message').find(row=>row.workflowStoppedId===runId);
  assert.ok(acknowledgement);
  assert.equal(acknowledgement.workflowStopChange,undefined,'pairing or guard snapshots are not persisted into chat');
  await stop(710);
  assert.equal(sendTexts().filter(text=>text==='Stopped the remaining steps').length,1);
  await deliver(approval);
  await deliver(approval);
  assert.deepEqual([calendar.length,mail.length],[0,0],'an earlier button cannot start a write after stopping the plan');
  return;
 }
 const postOwner=async(path:string, body:Data)=>{
  const {POST}=await import('../app/api/[...path]/route.ts');
  return POST(new Request('https://oron.example.test/api/'+path,{method:'POST',
   headers:{'Content-Type':'application/json',Origin:'https://oron.example.test'},body:JSON.stringify(body)}));
 };
 if(viaWeb){
  environment.webUser={userId:'owner'};
  if(immediate)environment.webBackground=[];
  t.after(()=>{delete environment.webUser;delete environment.webBackground;});
  const draft=f.rows('action')[0];
  if(prearmed){
   const {armActionOutcomeWatch}=await import('../lib/oron/action-outcome-watch.ts');
   assert.ok(await armActionOutcomeWatch('owner',draft,{chatId:'123',userId:'456'},runId));
  }
  const response=await postOwner('actions/'+draft.id+'/confirm',{revision:draft.revision});
  assert.equal(response.status,200,await response.clone().text());
  const result=await response.json() as Data;
  assert.equal(result.status,immediate?'succeeded':'unknown');
  assert.equal(result.executionSurface,'web');
  assert.equal(f.count('calendar-outcome-watch'),prearmed?1:0,'web approval does not add a Telegram callback watch');
 }else{
  await deliver(approval);
  await deliver(approval);
 }
 const tickAt=async(now:number)=>{t.mock.timers.setTime(now);await tickScheduled('owner',now);};
 if(immediate){
  const quiet=mode.endsWith('quiet hours'),relinked=mode.endsWith('relinked');
  await Promise.all(environment.webBackground);
  assert.equal(calGets,1,'the web approval independently verified the exact event');
  assert.deepEqual([calendar.length,mail.length],[1,0]);
  if(quiet)await saveSettings('owner',{...await settings('owner'),timeZone:'UTC',quietHours:{start:'12:00',end:'13:00'}});
  if(relinked)await saveSettings('owner',{...await settings('owner'),telegramChatId:'987',telegramUserId:'654'});
  await tickAt(start+(prearmed?16:1)*60_000);
  if(quiet){
   assert.equal(f.rows('action').find(a=>a.payload.kind==='email')?.status,'draft');
   assert.equal(emailPosts,0);
   assert.equal(sendTexts().filter(text=>text==='Booked').length,0);
   await tickAt(start+61*60_000);
  }
  const email=f.rows('action').find(a=>a.payload.kind==='email');
  assert.equal(email?.status,'draft');
  assert.equal(email?.payload.body,'https://calendar.google.com/event?eid='+calendar[0].id);
  assert.equal(emailPosts,relinked?0:1);
  assert.equal(sendTexts().filter(text=>text==='Booked').length,relinked?0:1);
  assert.equal(buttons('Approve & run').length,relinked?1:2);
  assert.deepEqual([calGets,calendar.length,mail.length],[1,1,0]);
  if(!relinked){
   const send=await postOwner('actions/'+email!.id+'/confirm',{revision:email!.revision});
   assert.equal(send.status,200,await send.clone().text());
   assert.equal((await send.json() as Data).status,'succeeded');
   await Promise.all(environment.webBackground);
  }
  await tickAt(start+92*60_000);
  await tickAt(start+124*60_000);
  assert.equal(emailPosts,relinked?0:1,'a processed execution never queues the same draft again');
  assert.equal(sendTexts().filter(text=>text==='Booked').length,relinked?0:1);
  assert.equal(sendTexts().filter(text=>text==='Sent').length,relinked?0:1);
  assert.deepEqual([calGets,calendar.length,mail.length],[1,1,relinked?0:1]);
  assert.equal((await getRun('owner',runId))?.status,relinked?'awaiting_approval':'succeeded');
  return;
 }
 assert.equal(calGets,0);
 assert.equal(f.rows('action')[0].status,'unknown');
 assert.equal(f.rows('action').length,1);
 assert.deepEqual([calendar.length,mail.length],[1,0]);
 if(!viaWeb)assert.ok(sendTexts().includes('I’ll check and let you know'));
 if(mode==='web approval then relink'){
  await saveSettings('owner',{...await settings('owner'),telegramChatId:'987',telegramUserId:'654'});
 }
 if(mode==='web approval on an older plan'){
  f.sqlite.prepare("UPDATE records SET data=json_remove(data,'$.telegramOutcomePair') WHERE id=?").run(runId);
 }
 await tickAt(start+16*60_000);
 assert.equal(calGets,1);
 if(mode==='web approval then cancel'||mode==='Telegram then cancel'){
  environment.webUser={userId:'owner'};
  t.after(()=>{delete environment.webUser;});
  if(mode==='Telegram then cancel'){
   await stop(711);
   assert.ok(sendTexts().includes('Stopped the remaining steps. The earlier action still needs checking'));
  }else{
   const cancelled=await postOwner('workflows/runs/'+runId+'/cancel',{});
   assert.equal(cancelled.status,200,await cancelled.clone().text());
  }
  calendarVisible=true;
  await tickAt(start+32*60_000);
  assert.equal(calGets,1,'canceling an armed plan stops later provider reads');
  assert.equal((await getRun('owner',runId))?.status,'cancelled');
  assert.equal(f.rows('action').length,1);
  assert.equal(emailPosts,0);
  return;
 }
 assert.equal(buttons('Approve & run').length,1,'a missing Calendar readback does not prepare the email');
 assert.equal((await advanceWorkflowRun('owner',runId))?.status,'paused_unknown');
 calendarVisible=true;
 const verifiedAt=start+32*60_000;
 if(mode.endsWith('approval during quiet hours')){
  await saveSettings('owner',{...await settings('owner'),timeZone:'UTC',quietHours:{start:'12:00',end:'13:00'}});
  await tickAt(verifiedAt);
  assert.equal(f.rows('action').find(a=>a.payload.kind==='email')?.status,'draft','quiet hours defer only delivery of the new approval');
  assert.deepEqual([calGets,emailPosts,mail.length],[2,0,0]);
  await tickAt(start+61*60_000);
  assert.deepEqual([calGets,emailPosts,mail.length],[2,1,0]);
  assert.equal(buttons('Approve & run').length,2);
  const secondApproval=callback(704,buttons('Approve & run')[1].body);
  await deliver(secondApproval);
  await deliver(secondApproval);
  assert.deepEqual([calendar.length,mail.length],[1,1]);
  assert.equal((await getRun('owner',runId))?.status,'succeeded');
  await tickAt(start+77*60_000);
  assert.deepEqual([calGets,emailPosts,calendar.length,mail.length],[2,1,1,1]);
  return;
 }
 const {claimRun}=await import('../lib/oron/workflow-store.ts');
 t.mock.timers.setTime(verifiedAt);
 if(mode==='action receipt storage unavailable'){
  const database=environment.DB;
  const prepare=database.prepare as (sql:string)=>Stmt;
  const actionId=f.rows('action')[0].id;
  let unavailableReads=0;
  database.prepare=(sql:string)=>{
   const statement=prepare(sql);
   if(sql!=="SELECT * FROM records WHERE owner=? AND kind='action' AND id=?")return statement;
   return {...statement,bind:(...values:SQLInputValue[])=>{
    const bound=statement.bind(...values);
    return {...bound,first:async()=>{
     const row=await bound.first();
     if(values[1]===actionId&&row&&JSON.parse(row.data).status==='succeeded'&&unavailableReads===0){
      unavailableReads++;
      throw new Error('The action record is temporarily unavailable');
     }
     return row;
    }};
   }};
  };
  t.after(()=>{database.prepare=prepare;});
  await tickAt(verifiedAt);
  assert.equal(unavailableReads,1,'the provider receipt is saved before the storage failure');
  assert.equal(f.rows('action')[0].receipt?.verified,true);
  assert.equal((await getRun('owner',runId))?.status,'paused_unknown','a read failure cannot mark a verified action missing or stop the plan');
  assert.equal(f.rows('action').length,1);
  assert.equal(f.rows('calendar-outcome-watch')[0].nextCheckAt,verifiedAt+60_000,'the next review rechecks progress on its own cadence');
  assert.deepEqual([calendar.length,calGets,mail.length],[1,2,0]);
 }else{
  assert.ok(await claimRun('owner',runId,verifiedAt),'the ordinary workflow scheduler owns the run lease');
  await tickAt(verifiedAt);
 }
 assert.equal(calGets,2);
 assert.equal(buttons('Approve & run').length,1,'a concurrent workflow lease delays the next review, without losing it');
 const resumedAt=verifiedAt+WORKFLOW_LIMITS.leaseMs+1000;
 if(mode==='posting interrupted'){
  t.mock.timers.setTime(resumedAt);
  await advanceWorkflowRun('owner',runId);
  const interrupted=f.rows('action').find(a=>a.payload.kind==='email');
  assert.ok(interrupted);
  // The preceding worker lost its process after recording the send attempt.
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.review',json(?),'$.leaseUntil',?) WHERE kind='calendar-outcome-watch'")
   .run(JSON.stringify({actionId:interrupted.id,stage:'posting'}),resumedAt-1);
 }
 await tickAt(resumedAt);
 await tickAt(resumedAt);
 assert.equal(calGets,2,'the workflow retry uses the already verified receipt');
 const email=f.rows('action').find(a=>a.payload.kind==='email')!;
 assert.equal(email.status,'draft');
 assert.equal(email.payload.body,'https://calendar.google.com/event?eid='+calendar[0].id);
 assert.equal(mail.length,0);
 if(mode==='web approval then relink'||mode==='web approval on an older plan'){
  assert.equal(emailPosts,0,'only the proven original Telegram pair receives an automatic review');
  assert.equal(buttons('Approve & run').length,1);
  assert.equal(sendTexts().filter(text=>text==='Booked').length,0);
  assert.deepEqual([calendar.length,mail.length],[1,0]);
  return;
 }
 if(mode==='relinked while waiting'){
  assert.equal(emailMessages.length,1);
  assert.equal(emailEdits.length,1);
  await saveSettings('owner',{...await settings('owner'),telegramChatId:'987',telegramUserId:'654'});
  await tickAt(resumedAt+120_000);
  assert.deepEqual([calendar.length,mail.length,emailMessages.length,emailEdits.length],[1,0,1,1]);
  assert.equal(f.rows('action').find(a=>a.id===email.id).status,'draft');
  assert.equal(buttons('Approve & run').length,1,'the prior pairing cannot attach or approve a pending review');
  return;
 }
 if(mode==='post rate limited'||mode==='button rate limited'||mode==='button response lost'){
  const nextAt=resumedAt+(mode==='button response lost'?60_000:120_000);
  await tickAt(nextAt-1);
  assert.equal(emailPosts,1,'no additional card is sent during backoff');
  assert.equal(emailEdits.length,mode==='post rate limited'?0:1);
  await tickAt(nextAt);
  await tickAt(nextAt);
  if(mode==='button rate limited'||mode==='button response lost'){
   assert.equal(emailEdits.length,2);
   assert.deepEqual(emailEdits[0],emailEdits[1],'the original message and exact approval button are reused');
  }
 }
 if(mode==='post response lost'||mode==='posting interrupted'){
  await tickAt(resumedAt+16*60_000);
  assert.equal(emailPosts,mode==='post response lost'?1:0,'a possibly delivered review is never reposted automatically');
  assert.equal(buttons('Approve & run').length,1);
  assert.equal(sendTexts().filter(text=>text.includes('Send /review to open it')).length,1);
  await deliver({update_id:703,message:{message_id:703,chat,from,text:`/review ${email.id}`}});
 }
 assert.equal(buttons('Approve & run').length,2,'the verified receipt opens the next exact Telegram review once');
 assert.equal(emailMessages.length,mode==='post response lost'?2:1,'every automatic recovery keeps one accepted card');
 assert.equal(mail.length,0,'only the second approval can send the email');
 const emailApproval=callback(704,buttons('Approve & run')[1].body);
 await deliver(emailApproval);
 await deliver(emailApproval);
 assert.deepEqual([calendar.length,mail.length],[1,1]);
 assert.equal(f.rows('action').find(a=>a.id===email.id).receipt?.verified,true);
 assert.equal((await getRun('owner',runId))?.status,'succeeded');
 assert.equal(sendTexts().filter(text=>text==='Booked').length,1);
 assert.equal(sendTexts().filter(text=>text==='Sent').length,1);
 if(resumeWebPlan){
  await say(705,readNamedPlan);
  assert.match(sendTexts().at(-1)??'',/verified each action/i);
  const final=telegram.findLast(call=>call.method==='sendMessage')!.body;
  assert.deepEqual(final.entities.filter((value:Data)=>value.type==='text_link').map((value:Data)=>value.url),[
   'https://calendar.google.com/event?eid='+calendar[0].id,'https://mail.google.com/mail/u/0/#all/sent-expo',
  ]);
  assert.deepEqual([routerCalls,recoveries,calendar.length,mail.length,buttons('Approve & run').length],[1,3,1,1,2]);
 }
});
}

test('a reviewed Calendar step preserves private visibility and the full spoken time range', async () => {
 const {readWorkflowRequestEvent}=await import('../lib/oron/workflow-request-event.ts');
 const now=Date.UTC(2026,10,30,12);
 const tail='called “Sync — 4 to 5 pm, with Guests” on 17 December 2026 from 3 to 3:15 pm London time.';
 const result=readWorkflowRequestEvent('First create a private, no-guests Google Calendar event '+tail,'America/New_York',now,now);
 assert.ok(result.fields);
 assert.deepEqual([result.fields.title,result.fields.start,result.fields.end,result.fields.visibility],
  ['Sync — 4 to 5 pm, with Guests','2026-12-17T15:00:00+00:00','2026-12-17T15:15:00+00:00','private']);
 const attendees=readWorkflowRequestEvent('First create a private Google Calendar event '+tail.replace('time.','time, with no guests except Maya.'),'Europe/London',now,now);
 assert.match(attendees.question??'',/no guests/);
 const rollover=readWorkflowRequestEvent('First create a private, no-guests Google Calendar event '+tail.replace('3 to 3:15 pm','11 to 1 pm'),'Europe/London',now,now);
 assert.match(rollover.question??'',/am or pm for each/);
});

test('Telegram closes a captured commitment only after both separately approved actions are verified', async t => {
 const start=Date.UTC(2026,10,30,12);
 t.mock.timers.enable({apis:['Date'],now:start});
 const f=await captureFixture(t);
 const prior={token:environment.TELEGRAM_BOT_TOKEN,secret:environment.TELEGRAM_WEBHOOK_SECRET,router:environment.MODEL_FIRST_ROUTER};
 environment.MODEL_FIRST_ROUTER='true';
 environment.TELEGRAM_BOT_TOKEN='12345:synthetic_workflow_bot_token_12345';
 environment.TELEGRAM_WEBHOOK_SECRET='synthetic-workflow-hook';
 t.after(()=>{environment.TELEGRAM_BOT_TOKEN=prior.token;environment.TELEGRAM_WEBHOOK_SECRET=prior.secret;environment.MODEL_FIRST_ROUTER=prior.router;});
 f.sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const {keySet,saveSettings,settings}=await import('../lib/oron/store.ts');
 await keySet('owner','owner');
 const saved=await settings('owner');
 await saveSettings('owner',{...saved,timeZone:'America/New_York',telegramChatId:'123',telegramUserId:'456',googleExpires:start+3_600_000,googleScopes:[...saved.googleScopes,'https://www.googleapis.com/auth/tasks']});
 const {webhookRequest}=await import('../lib/oron/telegram.ts');
 const {tickScheduled}=await import('../lib/oron/scheduling.ts');
 const {deliverDueFollowups,listFollowups}=await import('../lib/oron/followups.ts');
 const {settleCommitmentOutcomes}=await import('../lib/oron/commitment-outcome.ts');
 const commitmentTitle='coordinate Maya’s demo';
 const link='Could you mark my commitment “'+commitmentTitle+'” done once the plan “Oron Cross-app QA 306” is verified?';
 const commitmentStatus='What’s the status of my commitment “'+commitmentTitle+'”?';
 const request='Draft a two-step plan for my review. First create a private, no-guests Google Calendar event called “Oron Cross-app QA 306” on 17 December 2026 from 3 to 3:15 pm London time. After that event is verified, draft a Google Task called “Oron Cross-app QA follow-up” in my default list. Stop at the first approval card.';
 const sequence={...capturePlan,objective:'Review the Calendar event and follow-up task',slots:[],steps:[
  {id:'details',module:'request.calendar_event',version:1,dependsOn:[],required:true,inputs:[]},
  {id:'cal',module:'action.calendar',version:1,dependsOn:['details'],required:true,inputs:['title','start','end','timeZone','description','location','visibility'].map(field=>stepIn(field,'details',field))},
  {id:'task',module:'action.task',version:1,dependsOn:['cal'],required:true,inputs:[litIn('title','Oron Cross-app QA follow-up')]},
 ]};
 const telegram:Data[]=[];
 const calendar:Data[]=[];
 const tasks:Data[]=[];
 let calendarReadable=false,calendarReads=0,taskReads=0,taskSearches=0,taskReadable=false,routerCalls=0,plannerCalls=0,progressCalls=0;
 const delegated=captureFetch({planner:0,writes:0,gmail:0});
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(String(input)),method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.openai.com'&&Array.isArray(body?.tools)){
   const names=body.tools.map((tool:Data)=>tool.name),text=String(JSON.parse(body.input).message);
   const selection=(name:string,args:Data={})=>{
    assert.ok(names.includes(name),'signed webhook should offer the real tool');
    return Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
   };
   if(text.startsWith('Can you keep track of my promise'))return selection('capture_personal_commitment',{task:commitmentTitle,person:'Maya',deadlineDay:'17 December 2026',reminderRequested:true,reminderDay:'tmr',reminderTime:'5 pm',timeZone:null});
   if(text==='confirm commitment')return selection('review_personal_commitment');
   if(text.endsWith('after cancelling the Calendar draft?')){
    const payload=JSON.parse(body.input);
    assert.equal(payload.confirmedCommitment,commitmentTitle,'an older saved commitment is confirmed by the owner-scoped store');
    assert.match(String(body.instructions),/Do not ask where the commitment was saved/);
    assert.match(String(body.instructions),/Route status questions by what the owner is asking about/);
    assert.ok(names.includes('check_action_status'),'the model decides which of the eligible status tools fits');
   }
   if(text.includes('my commitment “'))return selection('track_commitment_outcome',{operation:text.includes('plan “')?'link':'status',commitmentTitle,planTitle:text.includes('plan “')?'Oron Cross-app QA 306':null});
   if(text.includes('the commitment “'))return selection('track_commitment_outcome',{operation:'link',commitmentTitle,planTitle:'Oron Cross-app QA'});
   if(text.includes('my commitment to coordinate'))return selection('track_commitment_outcome',{operation:'link',commitmentTitle,planTitle:null});
  }
  if(url.hostname==='api.openai.com'&&body?.tools?.some((tool:Data)=>tool.name==='plan_reviewed_workflow')&&JSON.parse(body.input).message===request){
   routerCalls++;
   return outWorkflowSelection([
    {kind:'calendar',instruction:'create a private, no-guests Google Calendar event called'},
    {kind:'task',instruction:'draft a Google Task called'},
   ]);
  }
  if(url.hostname==='api.openai.com'&&body?.tools?.some((tool:Data)=>tool.name==='read_workflow_progress')){
   const text=String(JSON.parse(body.input).message);
   if(text==='Hey')return Response.json({output:[{type:'function_call',name:'reply_directly',arguments:'{"reply":"Hey!"}'}]});
   progressCalls++;
   const args={operation:/show/i.test(text)?'review':'status',target:/QA 306/i.test(text)?'named':'latest',title:/QA 306/i.test(text)?'Oron Cross-app QA 306':null};
   return Response.json({output:[{type:'function_call',name:'read_workflow_progress',arguments:JSON.stringify(args)}]});
  }
  if(url.hostname==='api.openai.com'&&body?.text?.format?.name==='oron_workflow_plan'){
   const plannerInput=JSON.parse(body.input);
   assert.deepEqual(plannerInput.reviewedOrder,['calendar','task']);
   assert.ok(plannerInput.modules.some((module:Data)=>module.module==='request.calendar_event'));
   plannerCalls++;
   // The same in-chat request is retried after the model omits an action or tries it without the dependency.
   if(plannerCalls===1)return out({...sequence,steps:sequence.steps.slice(0,2)});
   if(plannerCalls===2)return out({...sequence,steps:sequence.steps.map(step=>step.id==='task'?{...step,dependsOn:[]}:step)});
   return out(sequence);
  }
  if(url.hostname==='api.telegram.org'){
   const name=url.pathname.split('/').at(-1)!;
   telegram.push({name,body});
   return Response.json({ok:true,result:name==='sendMessage'?{message_id:telegram.length}:true});
  }
  const events='/calendar/v3/calendars/primary/events';
  if(url.hostname==='www.googleapis.com'&&url.pathname===events&&method==='POST'){
   calendar.push(body!);
   return Response.json({id:body!.id});
  }
  if(url.hostname==='www.googleapis.com'&&calendar.length&&url.pathname===events+'/'+calendar[0].id){
   calendarReads++;
   const event=calendar[0];
   return Response.json({...event,visibility:calendarReadable?'private':'default',status:'confirmed',htmlLink:'https://calendar.google.com/event?eid='+event.id});
  }
  if(url.hostname==='tasks.googleapis.com'){
   if(url.pathname==='/tasks/v1/users/@me/lists/%40default')return Response.json({id:tasks.length?'replacement-list':'default-list',title:'My Tasks'});
   if(url.pathname==='/tasks/v1/users/@me/lists/default-list')return Response.json({id:'default-list',title:'My Tasks'});
   const collection='/tasks/v1/lists/default-list/tasks';
   const task={...tasks[0],id:'test-task',webViewLink:'https://tasks.google.com/task/test-task'};
   if(url.pathname===collection&&method==='POST'){tasks.push(body!);return new Response(null,{status:503});}
   if(url.pathname===collection&&method==='GET'){taskSearches++;return Response.json({items:[task]});}
   if(url.pathname===collection+'/test-task'){taskReads++;return Response.json({...task,deleted:!taskReadable});}
  }
  return delegated(input,init);
 }) as typeof fetch;
 const chat={id:123,type:'private'},from={id:456};
 const deliver=async(update:Data)=>{
  const jobs:Promise<unknown>[]=[];
  const response=await webhookRequest(new Request('https://oron.example.test/api/telegram/webhook',{
   method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'synthetic-workflow-hook'},body:JSON.stringify(update),
  }),{waitUntil(promise){jobs.push(promise);}});
  await Promise.all(jobs);
  assert.equal(response.status,200,await response.text());
 };
 const approvals=()=>telegram.filter(call=>call.name==='editMessageReplyMarkup'&&call.body.reply_markup.inline_keyboard[0]?.[0]?.text==='Approve & run');
 const say=(id:number,text:string)=>deliver({update_id:id,message:{message_id:id,chat,from,text}});
 const lastReply=()=>String(telegram.findLast(call=>call.name==='sendMessage')?.body.text);
 const readCommitment=async()=>(await listFollowups('owner'))[0];
 const approval=(id:number,index:number)=>{
  const c=approvals()[index].body;
  return {update_id:id,callback_query:{id:String(id),from,message:{chat,message_id:c.message_id},data:c.reply_markup.inline_keyboard[0][0].callback_data}};
 };
 await say(790,'Can you keep track of my promise to coordinate Maya’s demo by 17 December 2026? Nudge me tmr at 5 pm.');
 assert.match(lastReply(),/coordinate Maya’s demo/);
 assert.equal(await readCommitment(),undefined);
 await say(791,'confirm commitment');
 assert.equal((await readCommitment()).status,'active');
 assert.equal((await readCommitment()).dueAt,Date.parse('2026-12-01T22:00:00Z'));
 await deliver({update_id:801,message:{message_id:801,chat,from,text:request}});
 assert.deepEqual([routerCalls,plannerCalls],[1,3]);
 const runId=f.rows('workflow-run')[0]?.id as string;
 const [draft]=f.rows('action');
 assert.deepEqual([draft.payload.title,draft.payload.start,draft.payload.end,draft.payload.timeZone,draft.payload.visibility],
  ['Oron Cross-app QA 306','2026-12-17T15:00:00.000Z','2026-12-17T15:15:00.000Z','Europe/London','private']);
 assert.equal(draft.workflowRunId,runId);
 assert.equal(approvals().length,1);
 assert.deepEqual([calendar.length,tasks.length],[0,0]);
 assert.ok(telegram.some(call=>call.name==='sendMessage'&&String(call.body.text).includes('Private event')));
 await say(792,'Do not mark my commitment “'+commitmentTitle+'” done when the plan “Oron Cross-app QA 306” is verified.');
 assert.equal((await readCommitment()).commitment.completionPlan,undefined,'a model-selected link cannot override the owner’s wording');
 await say(798,link.replace('” done','” as pending'));
 assert.equal((await readCommitment()).commitment.completionPlan,undefined,'marking as pending is not consent to complete');
 await say(793,link.replace('Oron Cross-app QA 306','Oron Cross-app QA'));
 assert.equal((await readCommitment()).commitment.completionPlan,undefined,'the model cannot substitute a plan title');
 await say(796,link.replace('my commitment','the commitment').replace('Oron Cross-app QA 306','Oron Cross-app QA'));
 assert.match(lastReply(),/couldn’t find that reviewed plan/, 'matching a substring of a reviewed title is insufficient');
 await say(794,'Could you mark my commitment to coordinate Maya’s demo done once this plan is verified?');
 const contextualLink=(await readCommitment()).commitment.completionPlan;
 assert.equal(contextualLink.runId,runId,'a clear reference to the only reviewed plan can be resolved');
 await say(797,link);
 const armed=await readCommitment();
 assert.equal(armed.commitment.completionPlan.runId,runId);
 const {resolveCommitmentReview}=await import('../lib/oron/commitment-review.ts');
 const pending=await resolveCommitmentReview('owner',armed,armed.commitment.confirmationMessageId,Date.now()+60_000);
 assert.equal(pending?.ref.actionId,draft.id,'inventory reopening resolves the exact current workflow step');
 assert.equal(pending?.action.workflowRunId,runId);
 assert.deepEqual([calendar.length,tasks.length],[0,0],'resolving the existing approval does not execute a draft');
 assert.equal(armed.commitment.completionPlan.state,'tracking');
 assert.notEqual(armed.commitment.completionPlan.instructionMessageId,contextualLink.instructionMessageId,'the latest explicit binding owns the finish condition');
 assert.match(lastReply(),/once I’ve verified the whole plan/);
 assert.deepEqual([calendar.length,tasks.length],[0,0],'linking does not approve a provider write');
 const savedBeforeVerification=f.sqlite.prepare("SELECT data FROM records WHERE id=?").get(armed.id) as {data:string};
 const {ownerActions}=await import('../lib/oron/actions.ts');
 const originalDraft=f.sqlite.prepare('SELECT data,updated_at FROM records WHERE id=?').get(draft.id) as {data:string;updated_at:number};
 await ownerActions().cancel('owner',draft.id,null,draft.revision);
 assert.equal((await getRun('owner',runId))?.status,'awaiting_approval','a cancelled action can precede the next plan update');
 await say(799,commitmentStatus.replace(/\?$/,' after cancelling the Calendar draft?'));
 assert.match(lastReply(),/Still open\. The plan stopped before I could verify it/);
 assert.equal((await readCommitment()).status,'active');
 assert.deepEqual([calendar.length,calendarReads,tasks.length,approvals().length],[0,0,0,1],'a commitment status check reads the existing draft without calling Calendar or asking for another approval');
 f.sqlite.prepare('UPDATE records SET data=?,updated_at=? WHERE id=?').run(originalDraft.data,originalDraft.updated_at,draft.id);
 await say(804,'Hey');
 await say(805,'What happened to the “Oron Cross-app QA 306” plan?');
 assert.match(lastReply(),/Calendar event draft is waiting for your approval/);
 assert.equal(approvals().length,1,'a status request never opens another approval');

 const first=approval(802,0);
 await deliver(first);
 await deliver(first);
 assert.equal(calendar[0].visibility,'private');
 assert.deepEqual([calendar.length,tasks.length,calendarReads],[1,0,1]);
 assert.equal(f.rows('action')[0].status,'unknown');
 await say(806,'Where did that plan get to?');
 assert.match(lastReply(),/don’t have a verified result for the Calendar event/);
 assert.deepEqual([calendar.length,calendarReads],[1,1],'status reads the existing receipt without calling the provider');
 assert.equal((await advanceWorkflowRun('owner',runId))?.steps.cal.status,'paused_unknown');
 await say(795,commitmentStatus);
 assert.match(lastReply(),/Still open.*couldn’t confirm the provider result/);
 assert.equal((await readCommitment()).status,'active');
 assert.equal(approvals().length,1);

 calendarReadable=true;
 const tick=start+16*60_000;
 t.mock.timers.setTime(tick);
 await tickScheduled('owner',tick);
 const task=f.rows('action').find(action=>action.payload.kind==='task');
 assert.equal(task?.payload.title,'Oron Cross-app QA follow-up');
 assert.equal(task?.workflowRunId,runId);
 assert.equal(task?.status,'draft');
 assert.equal(tasks.length,0);
 assert.equal(approvals().length,2);
 assert.equal((await readCommitment()).status,'active','the first independent receipt cannot complete the whole plan');
 await say(807,'Show the pending approval for that plan again');
 assert.equal(approvals().length,3,'only the existing pending Task review is reissued');
 assert.equal(f.rows('action').length,2);
 const second=approval(803,2);
 await deliver(second);
 await deliver(second);
 assert.equal(tasks[0].title,'Oron Cross-app QA follow-up');
 assert.deepEqual([calendar.length,tasks.length,taskSearches,taskReads],[1,1,0,0]);
 assert.equal((await readCommitment()).status,'active','a lost Task response cannot finish the commitment');
 const staleTaskTick=tick+16*60_000;
 t.mock.timers.setTime(staleTaskTick);
 await tickScheduled('owner',staleTaskTick);
 assert.deepEqual([tasks.length,taskSearches,taskReads],[1,1,1]);
 assert.equal(f.rows('action').find(action=>action.payload.kind==='task')?.status,'unknown');
 assert.equal((await readCommitment()).status,'active','the listed candidate is no longer current on direct read');
 taskReadable=true;
 const verifiedTaskTick=staleTaskTick+16*60_000;
 t.mock.timers.setTime(verifiedTaskTick);
 await tickScheduled('owner',verifiedTaskTick);
 assert.deepEqual([calendar.length,tasks.length,taskSearches,taskReads],[1,1,2,2]);
 const done=await getRun('owner',runId);
 assert.equal(done?.status,'succeeded');
 assert.equal(done?.steps.task.verified,true);
 assert.equal((await readCommitment()).status,'completed');
 assert.equal((await readCommitment()).commitment.completionPlan.state,'verified');
 await say(808,'Did that plan finish? Include the receipt links');
 assert.match(lastReply(),/I verified each action in the plan/);
 const finalReply=telegram.findLast(call=>call.name==='sendMessage')!.body;
 assert.ok(finalReply.entities?.some((entity:Data)=>entity.url==='https://calendar.google.com/event?eid='+calendar[0].id),'Telegram links the exact verified event receipt');
 assert.ok(finalReply.entities?.some((entity:Data)=>entity.url==='https://tasks.google.com/task/test-task'),'Telegram links the exact verified Task');
 await say(809,'Did that plan finish?');
 assert.doesNotMatch(lastReply(),/Sources/);
 await say(810,commitmentStatus+' Include exact sources.');
 assert.equal(lastReply().split('\n')[0],'Done. I verified the linked plan');
 const receipts=telegram.findLast(call=>call.name==='sendMessage')!.body;
 assert.deepEqual(receipts.entities?.filter((entry:Data)=>entry.type==='text_link').map((entry:Data)=>entry.url).sort(),
  ['https://calendar.google.com/event?eid='+calendar[0].id,'https://tasks.google.com/task/test-task'].sort());
 await say(811,commitmentStatus);
 assert.doesNotMatch(lastReply(),/Sources/);
 const updateFixture=(data:string)=>f.sqlite.prepare("UPDATE records SET data=? WHERE id=?").run(data,armed.id);
 updateFixture(savedBeforeVerification.data);
 const taskRaw=(f.sqlite.prepare("SELECT data FROM records WHERE id=?").get(task!.id) as {data:string}).data;
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.receipt.externalId','different-task') WHERE id=?").run(task!.id);
 await settleCommitmentOutcomes('owner',tick);
 assert.equal((await readCommitment()).status,'active','a mismatched provider receipt leaves the commitment open');
 assert.equal((await readCommitment()).commitment.completionPlan.state,'unavailable');
 f.sqlite.prepare("UPDATE records SET data=? WHERE id=?").run(taskRaw,task!.id);
 updateFixture(savedBeforeVerification.data);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.payload.title','Different task') WHERE id=?").run(task!.id);
 await settleCommitmentOutcomes('owner',tick);
 assert.equal((await readCommitment()).status,'active','a verified receipt for an edited payload cannot complete the original plan');
 f.sqlite.prepare("UPDATE records SET data=? WHERE id=?").run(taskRaw,task!.id);
 updateFixture(savedBeforeVerification.data);
 const linkId=armed.commitment.completionPlan.instructionMessageId;
 const linkRow=f.sqlite.prepare("SELECT * FROM records WHERE id=?").get(linkId) as {id:string;owner:string;kind:string;data:string;created_at:number;updated_at:number};
 assert.equal(linkRow.kind,'message');
 f.sqlite.prepare('DELETE FROM records WHERE id=?').run(linkId);
 await settleCommitmentOutcomes('owner',tick);
 assert.equal((await readCommitment()).status,'active','the committed instruction is part of the finish condition');
 assert.equal((await readCommitment()).commitment.completionPlan.state,'unavailable');
 f.sqlite.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)')
  .run(linkRow.id,linkRow.owner,linkRow.kind,linkRow.data,linkRow.created_at,linkRow.updated_at);
 // Simulate a restart after the run was saved, before the commitment transition.
 updateFixture(savedBeforeVerification.data);
 await Promise.all([settleCommitmentOutcomes('owner',tick),settleCommitmentOutcomes('owner',tick)]);
 assert.equal((await readCommitment()).status,'completed');
 assert.equal(await deliverDueFollowups('owner',armed.dueAt,'America/New_York'),0,'verified completion suppresses the scheduled reminder');
 assert.equal(approvals().length,3);
 assert.deepEqual([progressCalls,plannerCalls,calendar.length,tasks.length],[5,3,1,1]);
});

const promiseTitle='coordinate Maya’s expo';
const capturePromise='Can you keep track of my promise to '+promiseTitle+'?';
const linkPromise='Mark my commitment “'+promiseTitle+'” done once that plan is verified.';
function selectPromise(body:Data,planTitle?:string) {
 if(!body?.tools?.length)return;
 const message=JSON.parse(body.input).message;
 const call=(name:string,args:Data)=>{
  assert.ok(body.tools.some((t:Data)=>t.name===name),name);
  return Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
 };
 if(message===capturePromise)return call('capture_personal_commitment',{task:promiseTitle,person:'Maya',
  deadlineDay:null,reminderRequested:false,reminderDay:null,reminderTime:null,timeZone:null});
 if(message==='confirm commitment')return call('review_personal_commitment',{});
 if(message?.includes(promiseTitle))return call('track_commitment_outcome',{operation:'link',commitmentTitle:promiseTitle,
  planTitle:planTitle??(message.includes('the plan “Second Expo”')?'Second Expo':null)});
}

const namedPlanConditions=[
 [' is verified.',true],[' is verified, please.',true],[' is verified?',true],
 ...[' and Maya replies.', ' and the venue confirms.', ' or I approve it manually.', ' only with a signed receipt.',
  ' after the ticket arrives.', ' and the deposit is verified.', '\nWait for the email.'].map(suffix=>[' is verified'+suffix,false] as const),
 [' and the deposit are verified.',false],
] as const;
const planReferences=['this','that'].flatMap(ref=>['Second Expo','Example Expo'].flatMap(title=>
 ['current','expired','changed'].map(state=>({mode:'link mixed '+ref+' '+title+' '+state,ref,title,state}))));
// Earlier routers also used latest for indirect follow-ups. Only literal
// recency can move the review away from a plan selected in a different chat.
const planFollowUps=[10,1_000,300_000,899_999,900_000,900_001,960_000].flatMap(delay=>
 ['Show its next approval','Can I review that plan?','Show the draft for that one','Show my latest plan','Review the most recent plan'].map(phrase=>({
  mode:'indirect review '+delay+' '+phrase,phrase,delay,latest:/latest|most recent/.test(phrase)
 })));
for(const mode of ['review','legacy latest','refresh','older run','expired','conflict','interrupted','other chat','removed anchor','changed draft','fixed expiry','explicit latest','revoked','legacy expired','changed plan','cancelled','negated','receipt check','receipt refreshed','same revision','replaced receipt','expired status','expired review in origin','link selected','link expired','link changed','link missing','link named','link conflicting','link negated','link extra condition','link named prefix',...planFollowUps.map(row=>row.mode),...planReferences.map(row=>row.mode),...namedPlanConditions.map(([text])=>'link condition '+JSON.stringify(text))] as const)
test('owner web plan selection: '+mode,async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,12,10)});
 const f=await captureFixture(t);
 const mixed=planReferences.find(row=>row.mode===mode);
 const counters={planner:0,writes:0,gmail:0};
 const network=captureFetch(counters);
 globalThis.fetch=network;
 const chats=conversationStore(environment.DB);
 await chats.create('owner','source-chat');
 const request='Find “Example Expo” in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const original=await ask('owner',request,false,undefined,'source-chat');
 globalThis.fetch=captureFetch(counters,'Second Expo');
 const other=await ask('owner',request.replace('“Example Expo”',mode.startsWith('link ')?'“Second Expo”':'the Second Expo'),false,undefined,'current');
 const run=original.workflow?.runId;
 assert.ok(run&&original.actionIds.length===1&&other.actionIds.length===1);
 assert.notEqual(other.actionIds[0],original.actionIds[0]);
 const before={...counters};
 const {executeTurn,turnAskOptions,turnFingerprint}=await import('../lib/oron/turns.ts');
 const prior=environment.MODEL_FIRST_ROUTER;
 t.after(()=>{environment.MODEL_FIRST_ROUTER=prior;});
 environment.MODEL_FIRST_ROUTER='true';
 let index=0;
 let payload:Data={};
 async function say(text:string,target:string,operation='review',chat='current'){
  globalThis.fetch=async(input,init)=>{
   if(String(input).startsWith('https://api.openai.com/')){
    const body=JSON.parse(String(init?.body));
    const promise=selectPromise(body,mixed?.title);
    if(promise)return promise;
    if(body.tools?.some((tool:Data)=>tool.name==='read_workflow_progress')){
     const tool=body.tools.find((tool:Data)=>tool.name==='read_workflow_progress');
     assert.ok(tool.parameters.properties.target.enum.includes('selected'));
     payload=JSON.parse(body.input);
     const name=target==='greeting'?'reply_directly':'read_workflow_progress';
     const args=target==='greeting'?{reply:'Hey'}:{operation,target,title:target==='named'?'Example Expo':null};
     return Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
    }
   }
   return network(input,init);
  };
  t.mock.timers.tick(10);
  const turn=await executeTurn({owner:'owner',conversationId:chat,key:'owner-plan-selection-'+(++index),channel:'web',
   requestHash:await turnFingerprint({text,index})},
   fence=>ask('owner',text,false,undefined,chat,turnAskOptions('owner',fence,{ownerWebChat:true})));
  assert.equal(turn.kind,'completed');
  return turn.result;
 }
 if(mode.startsWith('link ')){
  await chats.create('owner','promises');
  await say(capturePromise,'','','promises');
  await say('confirm commitment','','','promises');
  assert.equal(f.rows('followup')[0]?.status,'active');
 }
 const first=await say('How’s my plan “Example Expo” going?','named','status',mode==='expired review in origin'?'source-chat':'current');
 assert.match(first.reply.summary,/waiting for your approval/);
 assert.deepEqual(first.actionIds,[]);
 const follow=planFollowUps.find(row=>row.mode===mode);
 if(follow){
  // say() advances the fixture by ten milliseconds before each turn.
  t.mock.timers.tick(follow.delay-10);
  const actions=f.rows('action');
  const result=await say(follow.phrase,'latest','review');
  assert.deepEqual(counters,before);
  assert.deepEqual(f.rows('action'),actions);
  assert.deepEqual(result.actionIds,follow.latest?other.actionIds:follow.delay<900_000?original.actionIds:[]);
  return;
 }
 if(mode.startsWith('link ')){
  if(mode==='link expired'||mixed?.state==='expired')t.mock.timers.tick(16*60000);
  if(mode==='link missing')f.sqlite.prepare('DELETE FROM records WHERE id=?').run(original.userId);
  if(mode==='link changed'||mixed?.state==='changed')f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.planRevision',2) WHERE id=?").run(run);
  const condition=namedPlanConditions.find(([text])=>mode==='link condition '+JSON.stringify(text));
  const message=mixed?linkPromise.replace('that plan',mixed.ref+' plan “'+mixed.title+'”'):
   condition?linkPromise.replace('that plan is verified.','the plan “Second Expo”'+condition[0]):
   mode==='link named'?linkPromise.replace('that plan','the plan “Second Expo”'):
   mode==='link named prefix'?linkPromise.replace('that plan','Maya replies and the plan “Second Expo”'):
   mode==='link conflicting'?linkPromise.replace('that plan','that plan “Second Expo”'):
   mode==='link extra condition'?linkPromise.slice(0,-1)+' and Maya replies.':
   mode==='link negated'?'Do not '+linkPromise:linkPromise;
  const result=await say(message,'');
  const saved=f.rows('followup')[0].commitment.completionPlan;
  const agrees=mixed?.state==='current'&&mixed.title==='Example Expo';
  assert.equal(saved?.runId,mode==='link selected'||agrees?run:mode==='link named'||condition?.[1]?other.workflow?.runId:undefined,result.reply.summary);
  if(mixed){
   if(agrees)assert.ok(saved.selectionMessage?.id);
   else {assert.equal(saved,undefined);assert.match(result.reply.summary,/which reviewed plan/i);}
  }
  if(condition&&!condition[1]){
   assert.equal(saved,undefined);
   assert.match(result.reply.summary,/verification of that plan alone/i);
  }
  assert.deepEqual(result.actionIds,[]);
  assert.deepEqual(counters,before);
  return;
 }
 if(mode==='expired status'||mode==='expired review in origin'){
  t.mock.timers.tick(32*60000);
  const stale=mode==='expired status'?await say('Did that plan finish?','latest','status'):
   await say('Show that approval','latest','review','source-chat');
  assert.deepEqual(stale.actionIds,[]);
  assert.match(stale.reply.summary,/Which plan/);
  return;
 }
 if(mode==='older run'){
  environment.MODEL_FIRST_ROUTER='false';globalThis.fetch=network;
  for(let i=0;i<2;i++){
   t.mock.timers.tick(10);
   const extra=await ask('owner',request.replace('“Example Expo”','Example Expo')+' Ref '+i,false,undefined,'source-chat');
   assert.ok(extra.workflow?.runId);
  }
  Object.assign(before,counters);environment.MODEL_FIRST_ROUTER='true';
 }
 if(mode==='interrupted')await say('hey','greeting');
 if(mode==='other chat')await chats.create('owner','third');
 if(mode==='removed anchor')f.sqlite.prepare('DELETE FROM records WHERE id=?').run(original.userId);
 if(mode==='expired'||mode==='legacy expired')t.mock.timers.tick(16*60000);
 if(mode==='replaced receipt')f.sqlite.prepare("UPDATE records SET id='replacement-receipt' WHERE id=?").run(original.id);
 if(mode==='same revision')f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','unknown','$.executionId','new-attempt') WHERE id=?").run(original.actionIds[0]);
 if(mode==='changed plan')f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.planRevision',2) WHERE id=?").run(run);
 if(mode==='cancelled'){
  const {cancelWorkflowRun}=await import('../lib/oron/workflow-chat.ts');
  assert.equal(await cancelWorkflowRun('owner',run),true);
 }
 if(mode==='receipt check'||mode==='receipt refreshed'){
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','unknown','$.executionId','test-attempt','$.revision',json_extract(data,'$.revision')+1) WHERE id=?").run(original.actionIds[0]);
  if(mode==='receipt refreshed'){
   const refreshed=await say('What happened to it?','selected','status');
   assert.match(refreshed.reply.summary,/verified result/);
   assert.deepEqual(refreshed.actionIds,[]);
  }
 }
 if(mode==='revoked')f.setSettings({});
 if(mode==='changed draft')f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',json_extract(data,'$.revision')+1) WHERE kind='action' AND id=?").run(original.actionIds[0]);
 if(mode==='fixed expiry'||mode==='refresh'){
  t.mock.timers.tick(8*60000);
  const refreshed=await say('Is it still waiting?','selected','status');
  assert.match(refreshed.reply.summary,/waiting for your approval/);
  assert.deepEqual(refreshed.actionIds,[]);
  if(mode==='fixed expiry')t.mock.timers.tick(8*60000);
 }
 const snapshots=f.rows('action');
 const followUp=mode==='conflict'?'Show me “another plan”':mode==='negated'?'Don’t show that approval':'Show its next approval';
 const target=mode==='legacy latest'||mode==='legacy expired'?'latest':'selected';
 const result=mode==='explicit latest'?await say('Show my latest plan','latest'):
  await say(followUp,target,'review',mode==='other chat'?'third':'current');
 assert.deepEqual(counters,before,'progress must not plan, fetch new Gmail data or write to a provider');
 if(['review','legacy latest','refresh','older run','receipt refreshed'].includes(mode)){
  assert.deepEqual(result.actionIds,original.actionIds);
  assert.equal(payload.workflowSelectionAvailable,true);
  assert.doesNotMatch(JSON.stringify(payload),/friend@example|Example Expo|wfrun-|source-chat|gmail:expo1/);
  assert.ok(!JSON.stringify(payload).includes(original.actionIds[0]));
 }else if(mode==='explicit latest')assert.deepEqual(result.actionIds,other.actionIds);
 else assert.deepEqual(result.actionIds,[],mode+' must not fall back to the competing local plan');
 if(mode==='receipt refreshed'){
  const saved=f.rows('message').find(row=>row.id===result.id);
  assert.equal(saved.workflowReceiptCheck.id,original.actionIds[0]);
  assert.equal(saved.workflowReceiptCheck.stopped,false);
 }
 if(mode==='cancelled')assert.match(result.reply.summary,/cancelled/);
 if(mode==='changed draft'||mode==='receipt check'||mode==='same revision')assert.match(result.reply.summary,/changed/);
 assert.deepEqual(f.rows('action'),snapshots,'reading a plan must not change any action');
});

for(const fault of ['none','calendar','email','both','delayed local status','linked plan','removed selection','late link','late missing proof','late altered proof'])test('web plan approval and independent readback across chats, lost response: '+fault,async t=>{
 const lateLink=fault.startsWith('late ');
 const linked=fault==='linked plan'||fault==='removed selection';
 const delayed=fault==='delayed local status';
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,12,10)});
 const f=await captureFixture(t),counters={planner:0,writes:0,gmail:0};
 const prior=environment.MODEL_FIRST_ROUTER;
 t.after(()=>{environment.MODEL_FIRST_ROUTER=prior;delete environment.webUser;delete environment.webBackground;});
 environment.MODEL_FIRST_ROUTER='true';environment.webUser={userId:'owner'};environment.webBackground=[];
 const {keySet}=await import('../lib/oron/store.ts');
 await keySet('owner','owner');
 const store=conversationStore(environment.DB);await store.create('owner','review');
 const {POST}=await import('../app/api/[...path]/route.ts');
 const network=captureFetch(counters),calendar:Data[]=[],mail:Data[]=[];
 let lost=false,operation='',target='',calGets=0,mailGets=0;
 const planRequest='Find “Example Expo” in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input)),method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body):null;
  if((linked||lateLink)&&url.hostname==='api.openai.com'){
   const selected=selectPromise(body);
   if(selected)return selected;
  }
  if(url.hostname==='api.openai.com'&&body?.tools?.some((t:Data)=>t.name==='read_workflow_progress')){
   if(JSON.parse(body.input).message===planRequest)return outWorkflowSelection([{kind:'calendar',instruction:'add it to my calendar'},{kind:'email',instruction:'email the summary to friend@example.test'}]);
   const args={operation,target,title:target==='named'?'Example Expo':null};
   return Response.json({output:[{type:'function_call',name:'read_workflow_progress',arguments:JSON.stringify(args)}]});
  }
  const events='/calendar/v3/calendars/primary/events';
  if(url.hostname==='www.googleapis.com'&&url.pathname===events&&method==='POST'){
   calendar.push(body);
   if(lost)throw new Error('Calendar acknowledgement lost');
   return Response.json({id:body.id});
  }
  if(calendar.length&&url.hostname==='www.googleapis.com'&&url.pathname===events+'/'+calendar[0].id&&method==='GET'){
   if(lost)return new Response("{}",{status:404});
   calGets++;
   return Response.json({...calendar[0],status:'confirmed',htmlLink:'https://calendar.google.com/event?eid='+calendar[0].id});
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname.endsWith('/messages/send')&&method==='POST'){
   const [headers,plain]=Buffer.from(body.raw,'base64url').toString('utf8').split('\r\n\r\n');
   mail.push({headers:headers.split('\r\n').map(line=>({name:line.split(': ')[0],value:line.slice(line.indexOf(': ')+2)})),body:{data:Buffer.from(plain).toString('base64url')},mimeType:'text/plain'});
   if(lost)throw new Error('Gmail acknowledgement lost');
   return Response.json({id:'sent-expo'});
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname.endsWith('/messages')&&url.searchParams.get('q')?.startsWith('rfc822msgid:')){
   return Response.json({messages:lost?[]:[{id:'sent-expo'}]});
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname.endsWith('/messages/sent-expo')){
   mailGets++;return Response.json({id:'sent-expo',labelIds:['SENT'],payload:mail[0]});
  }
  return network(input,init);
 };
 async function post(path:string,body:Data){
  const response=await POST(new Request('https://oron.example.test/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://oron.example.test'},body:JSON.stringify(body)}));
  const data=await response.json() as Data;
  assert.equal(response.status,200,JSON.stringify(data).slice(0,220));
  while(environment.webBackground.length)await Promise.all(environment.webBackground.splice(0));

  return data;
 }
 async function chat(message:string,op:string,tgt:string,conversationId=delayed?'current':'review'){
  t.mock.timers.tick(10);
  operation=op;target=tgt;
  return post('chat',{message,conversationId,requestId:crypto.randomUUID()});
 }
 const launch=await chat(planRequest,'','','current');
 if(linked||lateLink){
  await store.create('owner','promises');
  await chat(capturePromise,'','','promises');
  await chat('confirm commitment','','','promises');
  assert.equal(f.rows('followup')[0]?.status,'active');
 }
 const progress=await chat('Is my plan “Example Expo” ready?','status','named');
 assert.match(progress.reply.summary,/approval/);
 if(linked){
  const link=await chat(linkPromise,'','');
  assert.deepEqual(link.actionIds,[]);
  const plan=f.rows('followup')[0].commitment.completionPlan;
  assert.ok(plan,'the shown plan must be linked before checking its run ID');
  assert.equal(plan.runId,f.rows('action')[0].workflowRunId);
  assert.deepEqual(plan.selectionMessage,{id:progress.id,conversationId:'review'});
  assert.equal(plan.state,'tracking');
  const selection=(id:string)=>f.rows('message').find(item=>item.id===id).ownerPlanSelection;
  assert.deepEqual(selection(link.id),selection(progress.id));
 }
 let review=await chat('Show its next approval','review','selected');
 assert.equal(review.actionIds.length,1);assert.deepEqual(launch.actionIds,review.actionIds);
 for (const kind of ['calendar','email']){
  const id=review.actionIds[0],action=f.rows('action').find(a=>a.id===id);
  assert.equal(action.payload.kind,kind);assert.equal(action.status,'draft');
  assert.equal(calendar.length,kind==='calendar'?0:1);assert.equal(mail.length,0);
  if(kind==='email')assert.equal(action.payload.body,'https://calendar.google.com/event?eid='+calendar[0].id);
  const path='actions/'+id+'/';
  const inspected=await post(path+'inspect',{revision:action.revision});
  if(fault==='removed selection'&&kind==='email')f.sqlite.prepare('DELETE FROM records WHERE id=?').run(progress.id);
  lost=fault===kind||fault==='both'||linked;
  let result=await post(path+'confirm',{revision:inspected.revision});
  if(lost){
    assert.equal(result.status,'unknown');
    if(linked)assert.equal(f.rows('followup')[0].status,'active');
    const status=await chat('Is it done?','status','selected');
    assert.match(status.reply.summary,/verified result/);
    assert.equal(mail.length,kind==="calendar"?0:1);
    const check=await chat('Show me the check','review','selected');assert.deepEqual(check.actionIds,[id]);
    const saved=f.rows('message').find(record=>record.id===check.id);
    assert.equal(saved.workflowReceiptCheck.id,id);
    lost=false;result=await post(path+'reconcile',{});
  }
  assert.equal(result.status,'succeeded');assert.ok(result.receipt.verified);
  const repeated=await post(path+'confirm',{revision:inspected.revision});
  assert.equal(repeated.status,'succeeded');
  if(linked){
   const saved=f.rows('followup')[0];
   const complete=kind==='email'&&fault==='linked plan';
   assert.equal(saved.status,complete?'completed':'active');
   assert.equal(saved.commitment.completionPlan.state,complete?'verified':kind==='email'?'unavailable':'tracking');
  }
  const late=delayed&&kind==='email';
  if(late)t.mock.timers.tick(32*60_000);
  const status=late?await chat('Did that plan finish? Include the receipt links','status','latest'):
   await chat('How’s that going?','status','selected');
  if(kind==='calendar'){
   assert.match(status.reply.summary,/email draft/);assert.deepEqual(status.actionIds,[]);
   review=await chat('Show its next approval','review','selected');
  }else{
   assert.match(status.reply.summary,/verified each action/);
   assert.deepEqual(status.reply.sources.map((source:Data)=>source.url),[
    'https://calendar.google.com/event?eid='+calendar[0].id,
    'https://mail.google.com/mail/u/0/#all/sent-expo',
   ]);
  }
 }
 if(lateLink){
  const commitment=()=>f.rows('followup')[0];
  assert.equal(commitment().status,'active');
  if(fault==='late missing proof')f.sqlite.prepare("DELETE FROM records WHERE kind='action' AND id=?").run(launch.actionIds[0]);
  if(fault==='late altered proof')f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.receipt.externalId','changed') WHERE kind='action' AND id=?").run(launch.actionIds[0]);
  const reply=await chat(linkPromise,'','');
  if(fault==='late link'){
   assert.equal(commitment().status,'completed',reply.reply.summary);
   assert.match(reply.reply.summary,/^Done.*verified/);
   assert.equal(commitment().commitment.completionPlan.state,'verified');
   assert.deepEqual(reply.reply.sources.map((s:Data)=>s.url),['https://calendar.google.com/event?eid='+calendar[0].id,
    'https://mail.google.com/mail/u/0/#all/sent-expo']);
  }else{
   assert.equal(commitment().status,'active');
   assert.equal(commitment().commitment.completionPlan,undefined);
   assert.doesNotMatch(reply.reply.summary,/^Done/);
  }
 }
 assert.deepEqual([calendar.length,mail.length,calGets,mailGets,counters.planner,counters.writes],[1,1,1,1,1,0]);
});

test('workflow progress keeps the original chat and evidence boundaries across replies',async t=>{
 const f=await captureFixture(t);
 globalThis.fetch=captureFetch({planner:0,writes:0,gmail:0});
 const {readWorkflowProgress}=await import('../lib/oron/workflow-progress.ts');
 const chats=conversationStore(environment.DB);
 const request='Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const result=await ask('owner',request,false,undefined,'current');
 const runId=result.workflow?.runId;
 assert.ok(runId);
 const named='What happened to the Example Expo plan?';
 const args={operation:'review',target:'named',title:'Example Expo'};
 const active=await readWorkflowProgress('owner','current',named,args);
 assert.equal(active.runGuard?.id,runId);
 assert.deepEqual(active.actionIds,result.actionIds);
 assert.deepEqual(active.provenance?.contextMessageRefs.slice(0,2).map(ref=>ref.id),[result.userId,result.id]);
 assert.deepEqual((await readWorkflowProgress('owner','current','check a different plan',args)).actionIds,undefined);
 assert.deepEqual((await readWorkflowProgress('owner','elsewhere',named,args)).actionIds,undefined);
 assert.deepEqual((await readWorkflowProgress('another-owner','current',named,args)).actionIds,undefined);
 assert.deepEqual((await readWorkflowProgress('owner','elsewhere','Show my plan “Example Expo”',args,true)).actionIds,undefined,
  'an old unnamed request cannot be matched by substring across private chats');

 f.sqlite.prepare("UPDATE records SET updated_at=updated_at+1 WHERE kind='workflow-run' AND id=?").run(runId);
 assert.equal(await chats.append('owner','current',named,active.reply,{
  ...active.provenance,workflowProgressGuard:active.runGuard,actionGuards:active.actions,
 }),null,'a newer workflow generation invalidates an in-flight status answer');
 f.sqlite.prepare("DELETE FROM records WHERE kind='message' AND id=?").run(result.userId);
 assert.deepEqual((await readWorkflowProgress('owner','current',named,args)).actionIds,undefined,'an uncommitted or removed anchor cannot reopen a draft');
});

test('an exact title shared across private chats cannot select either plan for stopping',async t=>{
 await captureFixture(t);
 globalThis.fetch=captureFetch({planner:0,writes:0,gmail:0});
 await conversationStore(environment.DB).create('owner','another');
 const request='Find “Example Expo” in my Gmail, add it to my calendar and email the summary to friend@example.test.';
 const first=await ask('owner',request,false,undefined,'current');
 const second=await ask('owner',request,false,undefined,'another');
 assert.ok(first.workflow?.runId&&second.workflow?.runId);
 assert.notEqual(first.workflow.runId,second.workflow.runId);
 const {reviewWorkflowStop}=await import('../lib/oron/workflow-stop.ts');
 const ambiguous=await reviewWorkflowStop('owner','current',{kind:'named',title:'Example Expo'});
 assert.equal(ambiguous.change,undefined);
 assert.match(ambiguous.summary,/More than one/);
 assert.equal((await reviewWorkflowStop('owner','current',{kind:'current'})).change?.run.id,first.workflow.runId);
 const stranger=await reviewWorkflowStop('another-owner','current',{kind:'named',title:'Example Expo'});
 assert.equal(stranger.change,undefined);
});

test('cancelling a workflow invalidates the write authority of its already reviewed draft',async t=>{
 const f=await captureFixture(t);
 const state={planner:0,writes:0,gmail:0};
 globalThis.fetch=captureFetch(state);
 const result=await ask('owner','Find the Example Expo in my Gmail, add it to my calendar and email the summary to friend@example.test.',false,undefined,'current');
 const runId=result.workflow?.runId;
 assert.ok(runId);
 const {ownerActions}=await import('../lib/oron/actions.ts');
 const {cancelWorkflowRun}=await import('../lib/oron/workflow-chat.ts');
 const actions=ownerActions();
 const action=await actions.get('owner',result.actionIds[0]);
 const reviewed=await actions.inspect('owner',action.id,action.revision);
 const approved=await actions.approve('owner',action.id,reviewed.revision);
 assert.equal(await cancelWorkflowRun('owner',runId),true);
 await assert.rejects(()=>actions.execute('owner',action.id,approved.revision));
 assert.equal(state.writes,0);
 const retired=f.rows('action').find(candidate=>candidate.id===action.id);
 assert.equal(retired?.status,'cancelled');
 assert.equal(retired?.approval,undefined);
 assert.equal(retired?.receipt,undefined);
});

test('Telegram can finish a named commitment after independent verification of a single reviewed Calendar event',async t=>{
 const start=Date.UTC(2026,10,30,12);
 t.mock.timers.enable({apis:['Date'],now:start});
 const f=await captureFixture(t);
 const prior={token:environment.TELEGRAM_BOT_TOKEN,secret:environment.TELEGRAM_WEBHOOK_SECRET,router:environment.MODEL_FIRST_ROUTER};
 environment.MODEL_FIRST_ROUTER='true';
 environment.TELEGRAM_BOT_TOKEN='12345:synthetic_workflow_bot_token_12345';
 environment.TELEGRAM_WEBHOOK_SECRET='synthetic-calendar-commitment';
 t.after(()=>{environment.TELEGRAM_BOT_TOKEN=prior.token;environment.TELEGRAM_WEBHOOK_SECRET=prior.secret;environment.MODEL_FIRST_ROUTER=prior.router;});
 f.sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const {keySet,saveSettings,settings}=await import('../lib/oron/store.ts');
 await keySet('owner','owner');
 await saveSettings('owner',{...await settings('owner'),timeZone:'Europe/London',telegramChatId:'123',telegramUserId:'456',googleExpires:start+3_600_000});
 const {webhookRequest}=await import('../lib/oron/telegram.ts');
 const {tickScheduled}=await import('../lib/oron/scheduling.ts');
 const {listFollowups}=await import('../lib/oron/followups.ts');
 const {settleDirectCommitmentOutcomes}=await import('../lib/oron/commitment-action-outcome.ts');
 const commitmentTitle='schedule Maya’s demo', eventTitle='Maya Demo QA Telegram';
 const booking='Schedule a private calendar event called “'+eventTitle+'” on 17 December 2026 from 3 to 3:15 pm London time.';
 const link='Mark my commitment “'+commitmentTitle+'” done once the Calendar event “'+eventTitle+'” is verified as added.';
 const status='What’s the status of my commitment “'+commitmentTitle+'”?';
 const telegram:Data[]=[], events:Data[]=[];
 let calendarReadable=false, calendarReads=0;
 const delegated=captureFetch({planner:0,writes:0,gmail:0});
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(String(input)), method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.openai.com'&&Array.isArray(body?.tools)){
   const tools=body.tools.map((tool:Data)=>tool.name);
   const message=String(JSON.parse(body.input).message);
   const select=(name:string,args:Data)=>{
    assert.ok(tools.includes(name),name+' must be available to the model');
    return Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
   };
   if(message.startsWith('Can you keep track of my promise'))return select('capture_personal_commitment',
    {task:commitmentTitle,person:'Maya',deadlineDay:null,reminderRequested:false,reminderDay:null,reminderTime:null,timeZone:null});
   if(message==='confirm commitment')return select('review_personal_commitment',{});
   if(message===booking)return select('prepare_calendar_booking',{request:booking,contextMode:'new_event',title:eventTitle,date:'2026-12-17',
    startTime:'15:00',endTime:'15:15',durationMinutes:null,timeZone:'Europe/London',location:null,description:null,venueSearchQuery:null});
   if(/my commitment/.test(message))return select('track_commitment_outcome',{operation:message.startsWith('What’s')?'status':'link',
    commitmentTitle,planTitle:null,calendarEventTitle:message.startsWith('What’s')?null:eventTitle});
  }
  if(url.hostname==='api.telegram.org'){
   const name=url.pathname.split('/').at(-1)!;
   telegram.push({name,body});
   return Response.json({ok:true,result:name==='sendMessage'?{message_id:telegram.length}:true});
  }
  if(url.hostname==='www.googleapis.com'){
   const calendar='/calendar/v3/calendars/primary/events';
   if(url.pathname.endsWith('/freeBusy'))return Response.json({calendars:{primary:{busy:[]}}});
   if(url.pathname===calendar&&method==='POST'){
    events.push(body!);
    return Response.json({id:body!.id});
   }
   if(events.length&&url.pathname===calendar+'/'+events[0].id){
    calendarReads++;
    return calendarReadable?Response.json({...events[0],status:'confirmed',htmlLink:'https://calendar.google.com/event?eid='+events[0].id}):new Response('{}',{status:404});
   }
  }
  return delegated(input,init);
 }) as typeof fetch;
 const chat={id:123,type:'private'},from={id:456};
 const deliver=async(update:Data)=>{
  const jobs:Promise<unknown>[]=[];
  const response=await webhookRequest(new Request('https://oron.example.test/api/telegram/webhook',{
   method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'synthetic-calendar-commitment'},body:JSON.stringify(update),
  }),{waitUntil(promise){jobs.push(promise);}});
  await Promise.all(jobs);
  assert.equal(response.status,200,await response.text());
 };
 const say=(id:number,text:string)=>deliver({update_id:id,message:{message_id:id,chat,from,text}});
 const lastMessage=()=>telegram.findLast(call=>call.name==='sendMessage')?.body;
 const lastReply=()=>String(lastMessage()?.text);
 const savedCommitment=async()=>(await listFollowups('owner'))[0]!;
 await say(910,'Can you keep track of my promise to schedule Maya’s demo?');
 await say(911,'confirm commitment');
 assert.equal((await savedCommitment()).status,'active');
 await say(912,link);
 assert.match(lastReply(),/couldn’t find that reviewed Calendar event/);
 await say(913,booking);
 const approval=telegram.findLast(call=>call.name==='editMessageReplyMarkup'&&call.body.reply_markup.inline_keyboard[0]?.[0]?.text==='Approve & run')?.body;
 const [draft]=f.rows('action');
 assert.equal(draft?.payload.title,eventTitle);
 assert.ok(approval,'the signed draft should include the approval callback');
 await say(914,link.replace('Mark','Do not mark'));
 await say(915,link.replace(eventTitle,'Another title'));
 assert.equal((await savedCommitment()).commitment.completionPlan,undefined,'no link from negation or a name the owner did not supply');
 await say(916,link);
 assert.match(lastReply(),/I’ll mark it done once I’ve verified it was added to your calendar/);
 const armed=await savedCommitment();
 assert.equal(armed.commitment.completionPlan.actionId,draft.id);
 assert.equal(events.length,0,'linking a finish condition grants no approval');
 const pending=f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(armed.id) as {data:string};
 const callback={update_id:918,callback_query:{id:'918',from,message:{chat,message_id:approval.message_id},data:approval.reply_markup.inline_keyboard[0][0].callback_data}};
 await deliver(callback);
 await deliver(callback);
 assert.deepEqual([events.length,calendarReads,f.rows('action')[0].status],[1,1,'unknown']);
 await say(919,status);
 assert.match(lastReply(),/Still open.*couldn’t confirm the Calendar result/);
 assert.equal((await savedCommitment()).status,'active');
 const tick=start+16*60_000;
 t.mock.timers.setTime(tick);
 calendarReadable=true;
 await tickScheduled('owner',tick);
 assert.deepEqual([events.length,calendarReads,(await savedCommitment()).status],[1,2,'completed']);
 await say(925,status+' Include exact sources.');
 assert.match(lastReply(),/Done\. I verified it was added to your calendar/);
 assert.ok(lastMessage()?.entities?.some((entry:Data)=>entry.url==='https://calendar.google.com/event?eid='+events[0].id));
 await say(926,status);
 assert.doesNotMatch(lastReply(),/Sources/);
 const reset=()=>f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(pending.data,armed.id);
 reset();
 const good=f.rows('action')[0];
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.payload.title','Different payload') WHERE id=?").run(draft.id);
 await settleDirectCommitmentOutcomes('owner',tick);
 assert.equal((await savedCommitment()).status,'active','a receipt from a changed payload does not close the commitment');
 assert.equal((await savedCommitment()).commitment.completionPlan.state,'unavailable');
 const boundReview=armed.commitment.completionPlan.evidenceMessageIds.at(-2);
 assert.ok(boundReview);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.payload.title',?) WHERE id=?").run(good.payload.title,draft.id);
 reset();
 f.sqlite.prepare("DELETE FROM records WHERE kind='message' AND id=?").run(boundReview);
 await settleDirectCommitmentOutcomes('owner',tick);
 assert.equal((await savedCommitment()).status,'active','the original committed review must still exist');
 assert.equal(events.length,1,'settlement never repeats a provider write');
});

test('Telegram verifies the approved Gmail send and the exact recipient reply as separate commitments',async t=>{
 const start=Date.UTC(2026,11,1,12);
 t.mock.timers.enable({apis:['Date'],now:start});
 const f=await captureFixture(t);
 const prior={token:environment.TELEGRAM_BOT_TOKEN,secret:environment.TELEGRAM_WEBHOOK_SECRET,router:environment.MODEL_FIRST_ROUTER};
 environment.MODEL_FIRST_ROUTER='true';
 environment.TELEGRAM_BOT_TOKEN='12345:synthetic_workflow_bot_token_12345';
 environment.TELEGRAM_WEBHOOK_SECRET='synthetic-gmail-commitment';
 t.after(()=>{environment.TELEGRAM_BOT_TOKEN=prior.token;environment.TELEGRAM_WEBHOOK_SECRET=prior.secret;environment.MODEL_FIRST_ROUTER=prior.router;});
 f.sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const {keySet,saveSettings,seal,settings}=await import('../lib/oron/store.ts');
 await keySet('owner','owner');
 await saveSettings('owner',{...await settings('owner'),timeZone:'Europe/London',telegramChatId:'123',telegramUserId:'456',googleExpires:start+8*3_600_000});
 const {webhookRequest}=await import('../lib/oron/telegram.ts');
 const {tickScheduled}=await import('../lib/oron/scheduling.ts');
 const {listFollowups}=await import('../lib/oron/followups.ts');
 const {settleDirectCommitmentOutcomes}=await import('../lib/oron/commitment-action-outcome.ts');
 const title='send Maya the agenda', replyTitle='get Maya’s agenda reply', subject='Oron QA agenda';
 const payload={kind:'email',to:'maya@example.test',subject,body:'Here is the synthetic agenda.'};
 const draft='Send an email to maya@example.test with subject “Oron QA agenda” and body “Here is the synthetic agenda.”';
 const link='Mark my commitment “send Maya the agenda” done once the email with subject “Oron QA agenda” is sent.';
 const status='What’s the status of my commitment “send Maya the agenda”?';
 const replyLink='Mark my commitment “get Maya’s agenda reply” done once the recipient replies to the email with subject “Oron QA agenda”.';
 const replyStatus='What’s the status of my commitment “get Maya’s agenda reply”?';
 const replyNotice='Gmail shows a reply. I marked “get Maya’s agenda reply” done';
 const telegram:Data[]=[], sent:Data[]=[];
 let exactSentMessage=false, reads=0, metadataReads=0, threadReads=0, genuineReply=false, failThread=true, swapGoogleConnection=false;
 let afterSentMetadata:(()=>Promise<void>)|undefined;
 const delegated=captureFetch({planner:0,writes:0,gmail:0});
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(String(input)), method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.openai.com'){
   const names=body?.tools?.map((tool:Data)=>tool.name);
   const select=(name:string,args:Data)=>Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
   if(typeof body?.input==='string'&&Array.isArray(names)){
    const message=String(JSON.parse(body.input).message);
    if(message.startsWith('Can you keep track of my promise'))return select('capture_personal_commitment',
     {task:message.includes(replyTitle)?replyTitle:title,person:'Maya',deadlineDay:null,reminderRequested:false,reminderDay:null,reminderTime:null,timeZone:null});
    if(message==='confirm commitment')return select('review_personal_commitment',{});
    if(message===draft)return select('prepare_external_action',{request:draft,kind:'email'});
    if(message.includes('my commitment')){
     const tool=body.tools.find((candidate:Data)=>candidate.name==='track_commitment_outcome');
     assert.ok(tool?.parameters?.properties?.emailSubject,'the model is offered the typed email target');
     assert.ok(tool?.parameters?.properties?.emailReplySubject,'the model distinguishes a reply from a send');
     const reading=message.startsWith('What’s'), stopping=message.startsWith('Stop'), reply=message.includes(replyTitle);
     return select('track_commitment_outcome',{operation:reading?'status':stopping?'stop':'link',commitmentTitle:reply?replyTitle:title,
      planTitle:null,calendarEventTitle:null,emailSubject:reading||reply?null:subject,emailReplySubject:reading||stopping||!reply?null:subject});
    }
   }
   if(names?.includes('prepare_external_action'))return select('prepare_external_action',{requestedAction:true,...payload});
   if(body?.text?.format?.name!=='personal_memory_facts')return out({summary:'Drafting your requested email',sections:[],sources:[],followUp:null});
  }
  if(url.hostname==='api.telegram.org'){
   const name=url.pathname.split('/').at(-1)!;
   telegram.push({name,body});
   return Response.json({ok:true,result:name==='sendMessage'?{message_id:telegram.length}:true});
  }
  const gmail='/gmail/v1/users/me/messages';
  if(url.hostname==='gmail.googleapis.com'){
   if(url.pathname===gmail+'/send'&&method==='POST'){
    const [header,plain]=Buffer.from(body!.raw,'base64url').toString('utf8').split('\r\n\r\n');
    sent.push({headers:header.split('\r\n').map(line=>({name:line.split(': ')[0],value:line.slice(line.indexOf(': ')+2)})),
     body:{data:Buffer.from(plain).toString('base64url')},mimeType:'text/plain'});
    return Response.json({id:'gmail-agenda-receipt'});
   }
   if(url.pathname===gmail+'/gmail-agenda-receipt'){
    const message=sent[0];
    if(url.searchParams.get('format')==='metadata'){
     metadataReads++;
     assert.deepEqual(url.searchParams.getAll('metadataHeaders'),['Message-ID','From','To']);
     assert.doesNotMatch(url.searchParams.get('fields')!,/body|snippet/);
     await afterSentMetadata?.();
     return Response.json({id:'gmail-agenda-receipt',threadId:'gmail-private-thread',internalDate:String(start),labelIds:['SENT'],payload:{headers:message.headers}});
    }
    reads++;
    return Response.json({id:'gmail-agenda-receipt',labelIds:['SENT'],payload:exactSentMessage?message:
     {...message,headers:message.headers.map((field:Data)=>field.name==='To'?{...field,value:'other@example.test'}:field)}});
   }
   if(url.pathname==='/gmail/v1/users/me/threads/gmail-private-thread'){
    threadReads++;
    assert.equal(method,'GET');
    assert.equal(url.searchParams.get('format'),'metadata');
    assert.ok(url.searchParams.getAll('metadataHeaders').includes('Authentication-Results'));
    assert.doesNotMatch(url.searchParams.get('fields')!,/body|snippet/);
    if(failThread)return new Response(null,{status:503});
    if(swapGoogleConnection){
     const replacement=await seal('different-fixture-google-token','owner');
     await saveSettings('owner',{...await settings('owner'),googleRefreshToken:replacement});
    }
    const marker=sent[0].headers.find((field:Data)=>field.name==='Message-ID').value;
    const received=(id:string,from:string,reference:string,options:{auto?:string;label?:string;time?:number;noAuthentication?:boolean}={})=>({
     id,threadId:'gmail-private-thread',internalDate:String(options.time??start+5_000),labelIds:[options.label??'INBOX'],
     payload:{headers:[{name:'From',value:from},{name:'References',value:reference},
      {name:'Authentication-Results',value:'mail.example.test; dmarc=pass header.from=example.test'},
      ...(options.noAuthentication?[]:[{name:'Authentication-Results',value:'mx.google.com;\r\n dkim=pass header.i=@example.test; dmarc=pass (p=REJECT) header.from=example.test'}]),
      ...(options.auto?[{name:'Auto-Submitted',value:options.auto}]:[])]},
    });
    const from='Maya <maya@example.test>';
    return Response.json({id:'gmail-private-thread',messages:[
     {id:'gmail-agenda-receipt',threadId:'gmail-private-thread',internalDate:String(start),labelIds:['SENT']},
     received('wrong-sender','someone@example.test',marker),
     received('same-thread-different-message',from,'<other-send@example.test>'),
     received('out-of-office',from,marker,{auto:'auto-replied'}),
     received('my-own-send',from,marker,{label:'SENT'}),
     received('discarded',from,marker,{label:'SPAM'}),
     received('older',from,marker,{time:start-1}),
     received('missing-authentication',from,marker,{noAuthentication:true,time:start+3_000}),
     ...(genuineReply?[received('exact-recipient-reply',from,'<earlier@example.test> '+marker)]:[]),
    ]});
   }
  }
  return delegated(input,init);
 }) as typeof fetch;
 const chat={id:123,type:'private'},from={id:456};
 const deliver=async(update:Data)=>{
  const jobs:Promise<unknown>[]=[];
  const response=await webhookRequest(new Request('https://oron.example.test/api/telegram/webhook',{
   method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'synthetic-gmail-commitment'},body:JSON.stringify(update),
  }),{waitUntil(promise){jobs.push(promise);}});
  await Promise.all(jobs);
  assert.equal(response.status,200,await response.text());
 };
 const say=(id:number,text:string)=>deliver({update_id:id,message:{message_id:id,chat,from,text}});
 const last=()=>telegram.findLast(call=>call.name==='sendMessage')!.body;
 const commitment=async(name=title)=>(await listFollowups('owner')).find(item=>item.title===name)!;
 await say(1030,'Can you keep track of my promise to send Maya the agenda?');
 await say(1031,'confirm commitment');
 assert.equal((await commitment()).status,'active');
 await say(1032,link);
 assert.match(last().text,/couldn’t find that reviewed email/);
 await say(1033,draft);
 const approval=telegram.findLast(call=>call.name==='editMessageReplyMarkup'&&call.body.reply_markup.inline_keyboard[0]?.[0]?.text==='Approve & run')?.body;
 const [action]=f.rows('action');
 assert.deepEqual(action?.payload,payload);
 assert.ok(approval);
 await say(1034,link.replace(subject,'Different subject'));
 await say(1035,link.replace('is sent.','is sent and Maya replies.'));
 assert.equal((await commitment()).commitment.completionPlan,undefined,'an invented subject or a recipient-dependent condition cannot bind');
 await say(1036,link);
 assert.match(last().text,/Gmail confirms the send/);
 const firstLink=(await commitment()).commitment.completionPlan;
 await say(1041,'Mark my commitment “send Maya the agenda” done once you’ve sent the email with subject “Oron QA agenda”.');
 assert.match(last().text,/Gmail confirms the send/);
 const bound=await commitment();
 assert.equal(bound.commitment.completionPlan.target,'gmail-send');
 assert.equal(bound.commitment.completionPlan.actionId,action.id);
 assert.notEqual(bound.commitment.completionPlan.instructionMessageId,firstLink.instructionMessageId);
 assert.equal(sent.length,0);
 await say(1042,'Can you keep track of my promise to get Maya’s agenda reply?');
 await say(1043,'confirm commitment');
 await say(1044,replyLink.replace('replies to','replies to and approves'));
 assert.equal((await commitment(replyTitle)).commitment.completionPlan,undefined,'an agreement condition cannot bind as a plain reply');
 await say(1045,replyLink);
 assert.match(last().text,/once Gmail shows a reply from the recipient/);
 await say(1046,'Mark my commitment “get Maya’s agenda reply” done once the email with subject “Oron QA agenda” gets a reply.');
 assert.match(last().text,/once Gmail shows a reply from the recipient/);
 const replyBound=await commitment(replyTitle);
 assert.equal(replyBound.commitment.completionPlan.target,'gmail-reply');
 assert.equal(replyBound.commitment.completionPlan.actionId,action.id);
 assert.deepEqual(replyBound.commitment.completionPlan.observation.telegram,{chatId:'123',userId:'456'});
 assert.equal(sent.length,0);
 const confirm={update_id:1037,callback_query:{id:'1037',from,message:{chat,message_id:approval.message_id},data:approval.reply_markup.inline_keyboard[0][0].callback_data}};
 await deliver(confirm);
 await deliver(confirm);
 assert.deepEqual([sent.length,reads,f.rows('action')[0].status],[1,1,'unknown']);
 await say(1038,status);
 assert.match(last().text,/Still open.*couldn’t confirm the Gmail result/);
 assert.equal((await commitment()).status,'active','a Sent result to the wrong recipient is not proof');
 const tick=start+16*60_000;
 t.mock.timers.setTime(tick);
 exactSentMessage=true;
 await tickScheduled('owner',tick);
 await settleDirectCommitmentOutcomes('owner',tick);
 assert.deepEqual([sent.length,reads,(await commitment()).status],[1,2,'completed']);
 await say(1039,status+' Include exact sources.');
 assert.match(last().text,/Done\. Gmail confirms it was sent/);
 assert.ok(last().entities.some((entity:Data)=>entity.url==='https://mail.google.com/mail/u/0/#all/gmail-agenda-receipt'));
 await say(1040,status);
 assert.doesNotMatch(last().text,/Sources/);
 assert.equal((await commitment(replyTitle)).status,'active','the exact Sent receipt cannot settle a reply condition');
 assert.deepEqual([metadataReads,threadReads],[1,1],'the provider error leaves the follow-up open');
 await say(1047,replyStatus);
 assert.match(last().text,/Still open.*haven’t verified a reply/);
 const advance=async(offset:number)=>{
  const at=start+offset*60_000;
  t.mock.timers.setTime(at);
  await Promise.all([tickScheduled('owner',at),tickScheduled('owner',at)]);
 };
 const prepare=environment.DB.prepare as (sql:string)=>Stmt;
 let stoppedAfterClaim=false;
 environment.DB.prepare=(sql:string)=>{
  const statement=prepare(sql);
  if(!sql.startsWith("UPDATE records SET data=json_set(data,'$.commitment.completionPlan',json(?))")
    ||!sql.endsWith(' RETURNING updated_at'))return statement;
  return {...statement,bind:(...values:SQLInputValue[])=>{
   const bound=statement.bind(...values);
   return {...bound,first:async()=>{
    const result=await bound.first();
    if(result&&!stoppedAfterClaim){
     stoppedAfterClaim=true;
     await say(1050,'Stop checking my commitment “get Maya’s agenda reply”.');
    }
    return result;
   }};
  }};
 };
 try{await advance(47);}finally{environment.DB.prepare=prepare;}
 assert.equal(stoppedAfterClaim,true,'the signed stop arrived after the due watch was claimed');
 assert.match(last().text,/stop checking for a reply.*commitment stays open/);
 assert.equal((await commitment(replyTitle)).commitment.completionPlan.state,'stopped');
 assert.deepEqual([metadataReads,threadReads],[1,1],'a stop after claim blocks both private Gmail reads');
 await say(1051,replyStatus);
 assert.match(last().text,/Still open.*stopped checking/);
 await say(1052,'Track my commitment “get Maya’s agenda reply” and let me know when the recipient replies to the email with subject “Oron QA agenda”.');
 assert.match(last().text,/once Gmail shows a reply from the recipient/);
 afterSentMetadata=async()=>{
  afterSentMetadata=undefined;
  await say(1057,'Stop checking my commitment “get Maya’s agenda reply”.');
 };
 await advance(48);
 assert.equal((await commitment(replyTitle)).commitment.completionPlan.state,'stopped');
 assert.deepEqual([metadataReads,threadReads],[2,1],'a stop while the Sent read was in flight blocks the next thread read');
 await say(1058,'Track my commitment “get Maya’s agenda reply” and let me know when the recipient replies to the email with subject “Oron QA agenda”.');
 failThread=false;
 await advance(49);
 assert.deepEqual([metadataReads,threadReads],[3,2],'overlapping ticks share the same claim');
 assert.equal((await commitment(replyTitle)).status,'active','old, unrelated, discarded, automated and unauthenticated messages cannot finish the follow-up');
 assert.equal(telegram.filter(call=>call.body?.text===replyNotice).length,0);
 genuineReply=true;
 await saveSettings('owner',{...await settings('owner'),quietHours:{start:'12:00',end:'15:00'}});
 const originalConnectionId=(await settings('owner')).googleConnectionId;
 await saveSettings('owner',{...await settings('owner'),googleConnectionId:'replacement-google-grant'});
 await advance(79);
 assert.deepEqual([metadataReads,threadReads],[3,2],'an approval from a prior Google grant must not read either Gmail endpoint');
 assert.equal((await commitment(replyTitle)).status,'active','a reply found in the replacement grant cannot close the commitment');
 await say(1054,replyStatus);
 assert.match(last().text,/Still open.*current Google connection/);
 await saveSettings('owner',{...await settings('owner'),googleConnectionId:originalConnectionId});
 const originalGoogleRefresh=(await settings('owner')).googleRefreshToken;
 swapGoogleConnection=true;
 await advance(110);
 assert.equal((await commitment(replyTitle)).status,'active','a connection change during the provider read cannot settle old evidence');
 await saveSettings('owner',{...await settings('owner'),googleRefreshToken:originalGoogleRefresh});
 swapGoogleConnection=false;
 await advance(141);
 const completed=await commitment(replyTitle);
 assert.equal(completed.status,'completed');
 assert.equal(completed.commitment.completionPlan.observation.proof.id,'exact-recipient-reply');
 assert.equal(completed.commitment.completionPlan.observation.proof.gmailDomainVerified,true);
 assert.equal(telegram.filter(call=>call.body?.text===replyNotice).length,0,'quiet hours defer the notice without blocking verification');
 f.sqlite.prepare("UPDATE records SET data=json_remove(data,'$.commitment.completionPlan.observation.proof.connection.approvalHash') WHERE id=?").run(completed.id);
 const legacyObservation=(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(completed.id) as {data:string}).data;
 await saveSettings('owner',{...await settings('owner'),googleConnectionId:'replacement-google-grant'});
 await say(1053,replyStatus+' Include exact sources.');
 assert.match(last().text,/marked done/);
 assert.doesNotMatch(JSON.stringify(last()),/Gmail shows a reply|exact-recipient-reply/,'saved evidence from an older release still requires the original approval grant');
 const {deliverObservedCommitmentNotices}=await import('../lib/oron/commitment-action-outcome.ts');
 const attemptedNotices: string[]=[];
 await deliverObservedCommitmentNotices('owner',start+141*60_000,async message=>{attemptedNotices.push(message);});
 assert.equal(attemptedNotices.length,0,'a legacy proof cannot send a notice under a replacement grant');
 assert.ok((await commitment(replyTitle)).commitment.completionPlan.observation.noticeClaimedAt);
 f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(legacyObservation,completed.id);
 await saveSettings('owner',{...await settings('owner'),googleConnectionId:originalConnectionId});
 await advance(181);
 await advance(216);
 assert.equal(telegram.filter(call=>call.body?.text===replyNotice).length,1,'verification delivers one concise notice to the original Telegram chat');
 assert.deepEqual([metadataReads,threadReads],[5,4],'no provider polls after verification');
 await say(1048,replyStatus+' Include exact sources.');
 const sourceLinks=last().entities.filter((entity:Data)=>entity.type==='text_link').map((entity:Data)=>entity.url);
 assert.deepEqual(sourceLinks,['https://mail.google.com/mail/u/0/#all/exact-recipient-reply']);
 await say(1049,replyStatus);
 assert.doesNotMatch(last().text,/Sources/);
 f.sqlite.prepare("UPDATE records SET data=json_remove(data,'$.commitment.completionPlan.observation.proof.gmailDomainVerified','$.commitment.completionPlan.observation.noticeClaimedAt') WHERE id=?").run(completed.id);
 await deliverObservedCommitmentNotices('owner',Date.now(),async message=>{attemptedNotices.push(message);});
 assert.equal(attemptedNotices.length,0,'legacy evidence alone cannot trigger an automatic notice on the original grant');
 genuineReply=false;
 await say(1055,replyStatus+' Include exact sources.');
 assert.match(last().text,/marked done/);
 assert.doesNotMatch(JSON.stringify(last()),/Gmail shows a reply|exact-recipient-reply/);
 genuineReply=true;
 await say(1056,replyStatus+' Include exact sources.');
 assert.deepEqual([metadataReads,threadReads],[7,6],'a legacy source is read again before it can be cited');
 assert.deepEqual(last().entities.filter((entity:Data)=>entity.type==='text_link').map((entity:Data)=>entity.url),sourceLinks,
  'a legacy receipt must still expose its exact source after re-verification');
 assert.equal(sent.length,1,'checking or repairing a commitment never repeats the send');
});

for(const crossChat of [false,true])test('Telegram follows the exact reviewed Google Task until the original account verifies completion'+(crossChat?' across chats':''),async t=>{
 const start=Date.UTC(2026,11,1,12);
 t.mock.timers.enable({apis:['Date'],now:start});
 const f=await captureFixture(t);
 const prior={token:environment.TELEGRAM_BOT_TOKEN,secret:environment.TELEGRAM_WEBHOOK_SECRET,router:environment.MODEL_FIRST_ROUTER};
 environment.MODEL_FIRST_ROUTER='true';
 environment.TELEGRAM_BOT_TOKEN='12345:synthetic_workflow_bot_token_12345';
 environment.TELEGRAM_WEBHOOK_SECRET='synthetic-task-commitment';
 t.after(()=>{environment.TELEGRAM_BOT_TOKEN=prior.token;environment.TELEGRAM_WEBHOOK_SECRET=prior.secret;environment.MODEL_FIRST_ROUTER=prior.router;});
 f.sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const {keySet,saveSettings,settings}=await import('../lib/oron/store.ts');
 await keySet('owner','owner');
 const initial=await settings('owner');
 const scopes=[...initial.googleScopes!,'https://www.googleapis.com/auth/tasks'];
 await saveSettings('owner',{...initial,timeZone:'Europe/London',telegramChatId:'123',telegramUserId:'456',
   googleConnectionId:'fixture-tasks-account',googleScopes:scopes,googleExpires:start+12*3_600_000});
 const {webhookRequest}=await import('../lib/oron/telegram.ts');
 const {tickScheduled}=await import('../lib/oron/scheduling.ts');
 const title='submit the slides', taskTitle='Final slide export', url='https://tasks.google.com/task/final-slide-export';
 const task={kind:'task',taskListId:'@default',title:taskTitle,notes:'Verify page numbers.',due:'2026-12-10'};
 const draft='Create the Google Task “Final slide export”, due 10 December 2026, with notes “Verify page numbers.”';
 const link='Track my commitment “submit the slides” until the Google Task “Final slide export” is marked complete.';
 const status='What’s the status of my commitment “submit the slides”?';
 const notice='Google Tasks shows it’s complete. I marked “submit the slides” done';
 const telegram:Data[]=[], writes:Data[]=[];
 let mode='pending', checks=0;
 const fallback=captureFetch({planner:0,writes:0,gmail:0});
 globalThis.fetch=(async(input,init)=>{
  const target=new URL(String(input)),method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(target.hostname==='api.openai.com'){
   const select=(name:string,args:Data)=>Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
   const tools=body?.tools??[],names=tools.map((tool:Data)=>tool.name);
   if(typeof body?.input==='string'&&Array.isArray(body?.tools)){
    const message=String(JSON.parse(body.input).message);
    if(message.startsWith('Can you keep track of my promise'))return select('capture_personal_commitment',
     {task:title,person:null,deadlineDay:null,reminderRequested:false,reminderDay:null,reminderTime:null,timeZone:null});
    if(message==='confirm commitment')return select('review_personal_commitment',{});
    if(message===draft)return select('prepare_external_action',{request:draft,kind:'task'});
    if(message.includes('my commitment')){
     const tool=tools.find((entry:Data)=>entry.name==='track_commitment_outcome');
     if(!tool){
      assert.notEqual(message,link,'the model should receive the task watch tool for exact owner consent');
      return select('clarify_request',{question:'Which outcome should finish this commitment?'});
     }
     assert.ok(tool.parameters.required.includes('taskCompletionTitle'));
     if(message===link)assert.ok(!names.includes('manage_goal_conversation'),'explicit private tracking should not route to generic goals');
     const operation=message.startsWith('What’s')?'status':message.startsWith('Stop')?'stop':'link';
     return select('track_commitment_outcome',{operation,commitmentTitle:title,planTitle:null,calendarEventTitle:null,
      emailSubject:null,emailReplySubject:null,taskCompletionTitle:operation==='link'?taskTitle:null});
    }
   }
   if(names.includes('prepare_external_action'))return select('prepare_external_action',{requestedAction:true,...task});
   if(body?.text?.format?.name!=='personal_memory_facts')return out({summary:'Preparing your task',sections:[],sources:[],followUp:null});
  }
  if(target.hostname==='api.telegram.org'){
   const name=target.pathname.split('/').at(-1)!;telegram.push({name,body});
   return Response.json({ok:true,result:name==='sendMessage'?{message_id:telegram.length}:true});
  }
  if(target.hostname==='tasks.googleapis.com'){
   if(target.pathname==='/tasks/v1/users/@me/lists/%40default')return Response.json({id:'approved-list',title:'My Tasks'});
   if(target.pathname==='/tasks/v1/lists/approved-list/tasks'&&method==='POST'){
    writes.push(body!);
    return Response.json({id:'final-slide-export'});
   }
   if(target.pathname==='/tasks/v1/lists/approved-list/tasks/final-slide-export'&&!target.search)
    return Response.json({...writes[0],id:'final-slide-export',status:'needsAction',webViewLink:url});
   if(target.pathname==='/tasks/v1/lists/approved-list/tasks/final-slide-export'){
    assert.equal(method,'GET');
    assert.equal(target.searchParams.get('fields'),'id,title,notes,due,status,completed,deleted,webViewLink');
    checks++;
    if(mode==='missing')return new Response(null,{status:404});
    if(mode==='rotated')await saveSettings('owner',{...await settings('owner'),googleConnectionId:'different-account'});
    return Response.json({...writes[0],...(mode==='edited'?{notes:'Replaced review marker'}:{}),id:mode==='different'?'different-task':'final-slide-export',
      status:mode==='pending'?'needsAction':'completed',
      completed:new Date(start+(mode==='too-early'?-60_000:1_000)).toISOString(),deleted:mode==='deleted',webViewLink:url});
   }
  }
  return fallback(input,init);
 }) as typeof fetch;
 const chat={id:123,type:'private'},from={id:456};
 const deliver=async(update:Data)=>{
  const jobs:Promise<unknown>[]=[];
  const response=await webhookRequest(new Request('https://oron.example.test/api/telegram/webhook',{
   method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'synthetic-task-commitment'},body:JSON.stringify(update),
  }),{waitUntil(promise){jobs.push(promise);}});
  await Promise.all(jobs);
  assert.equal(response.status,200,await response.text());
 };
 const say=(id:number,text:string)=>deliver({update_id:id,message:{message_id:id,chat,from,text}});
 const last=()=>telegram.findLast(call=>call.name==='sendMessage')!.body;
 const current=()=>f.rows('followup').find(item=>item.title===title)!;
 const advance=async(minutes:number)=>{
  const now=start+minutes*60_000;t.mock.timers.setTime(now);await tickScheduled('owner',now);
 };
 const capture='Can you keep track of my promise to submit the slides?';
 if(crossChat){
  const {db}=await import('../lib/oron/store.ts');
  const {conversationStore}=await import('../lib/oron/conversations.ts');
  const {executeTurn,turnAskOptions,turnFingerprint}=await import('../lib/oron/turns.ts');
  const origin='task-commitment-other-chat';
  await conversationStore(db()).create('owner',origin);
  for(const [index,text] of [capture,'confirm commitment'].entries()){
   const result=await executeTurn({owner:'owner',conversationId:origin,key:'test-cross-task-'+index,channel:'web',
    requestHash:await turnFingerprint({text,index})},
    turn=>ask('owner',text,false,undefined,origin,turnAskOptions('owner',turn,{ownerWebChat:true})));
   assert.equal(result.kind,'completed');
  }
 }else{
  await say(1200,capture);
  await say(1201,'confirm commitment');
 }
 await say(1202,draft);
 const approval=telegram.findLast(call=>call.name==='editMessageReplyMarkup'&&call.body.reply_markup.inline_keyboard[0]?.[0]?.text==='Approve & run')?.body;
 assert.ok(approval,JSON.stringify(last()));
 assert.deepEqual(f.rows('action')[0]?.payload,task);
 await say(1203,link.replace('marked complete','created'));
 await say(1204,link.replace(taskTitle,'Another task'));
 assert.equal(current().commitment.completionPlan,undefined);
 await say(1205,link);
 assert.match(last().text,/once Google Tasks shows that task is complete/);
 assert.equal(current().commitment.completionPlan.target,'google-task-complete');
 if(crossChat)assert.equal(current().commitment.completionPlan.actionScope.conversationId,f.rows('action')[0].conversationId);
 assert.equal(writes.length,0);
 const approve={update_id:1206,callback_query:{id:'1206',from,message:{chat,message_id:approval.message_id},data:approval.reply_markup.inline_keyboard[0][0].callback_data}};
 await deliver(approve);
 await deliver(approve);
 assert.equal(writes.length,1);
 assert.equal(f.rows('action')[0]?.status,'succeeded');
 await say(1207,status);
 assert.match(last().text,/Google Tasks hasn’t confirmed completion yet/);
 await advance(5);
 assert.equal(current().status,'active');
 await say(1210,'Stop tracking my commitment “submit the slides”.');
 assert.match(last().text,/stop checking for task completion/);
 assert.equal(current().commitment.completionPlan.state,'stopped');
 await advance(36);
 assert.equal(checks,1);
 await say(1211,link);
 assert.equal(current().commitment.completionPlan.state,'tracking');
 for(const [index,outcome] of ['missing','different','deleted','edited','too-early','rotated','complete'].entries()){
  mode=outcome;
  await advance(37+index*31);
  if(outcome!=='complete')assert.equal(current().status,'active',outcome+' cannot finish the commitment');
  if(outcome==='rotated')await saveSettings('owner',{...await settings('owner'),googleConnectionId:'fixture-tasks-account'});
 }
 assert.equal(checks,8);
 assert.equal(current().status,'completed');
 assert.equal(current().commitment.completionPlan.observation.proof.id,'final-slide-export');
 assert.equal(current().commitment.completionPlan.observation.proof.url,url);
 await advance(260);
 assert.equal(checks,8);
 assert.equal(writes.length,1);
 assert.equal(telegram.filter(call=>call.name==='sendMessage'&&call.body.text===notice).length,1);
 await say(1208,status+' Include exact sources.');
 assert.match(last().text,/verified the task was completed/);
 assert.ok(last().entities.some((entity:Data)=>entity.url===url));
 await say(1209,status);
 assert.doesNotMatch(last().text,/Sources/);
});

for(const scenario of ['Telegram','web','Telegram with a new pairing','web with a forgotten chat',
 'web verified immediately','web verified during quiet hours','web verified before relink','web verified before forget',
 'web verified and claimed manually','web verified before the commitment was linked',
 'cross-chat web','cross-chat web verified during quiet hours','cross-chat web with a forgotten chat'] as const)
test(`A reviewed Notion commitment keeps exact receipt and channel boundaries with ${scenario}`,async t=>{
 const crossChat=scenario.startsWith('cross-chat ');
 const modeName=scenario.replace(/^cross-chat /,'');
 const viaWeb=modeName.startsWith('web');
 const immediate=modeName.startsWith('web verified');
 const lateLink=modeName.endsWith('was linked');
 const start=Date.UTC(2026,11,1,12);
 t.mock.timers.enable({apis:['Date'],now:start});
 const f=await captureFixture(t);
 const prior={token:environment.TELEGRAM_BOT_TOKEN,secret:environment.TELEGRAM_WEBHOOK_SECRET,router:environment.MODEL_FIRST_ROUTER};
 environment.MODEL_FIRST_ROUTER='true';
 environment.TELEGRAM_BOT_TOKEN='12345:synthetic_workflow_bot_token_12345';
 environment.TELEGRAM_WEBHOOK_SECRET='synthetic-notion-commitment';
 t.after(()=>{environment.TELEGRAM_BOT_TOKEN=prior.token;environment.TELEGRAM_WEBHOOK_SECRET=prior.secret;environment.MODEL_FIRST_ROUTER=prior.router;});
 f.sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const {keySet,saveSettings,settings}=await import('../lib/oron/store.ts');
 await keySet('owner','owner');
 await saveSettings('owner',{...await settings('owner'),timeZone:'Europe/London',telegramChatId:'123',telegramUserId:'456',
   notionToken:await seal('synthetic-notion-token','owner'),googleExpires:start+12*3_600_000});
 const {webhookRequest}=await import('../lib/oron/telegram.ts');
 const {tickScheduled}=await import('../lib/oron/scheduling.ts');
 const title='log the design decision', pageTitle='Project Notes';
 const pageId='12345678-1234-5678-9234-567812345678', blockId='87654321-4321-4785-8321-876543218765';
 const blockCopy='87654321-4321-4785-8321-876543218766';
 const pageUrl='https://www.notion.so/'+pageId.replaceAll('-','');
 const proofUrl=pageUrl+'#'+blockId.replaceAll('-','');
 const reviewedNote={kind:'notion',pageId,text:'The dashboard ships with the accessible layout.'};
 const draft='Append “The dashboard ships with the accessible layout.” to the Notion page '+pageUrl;
 const secondNote={...reviewedNote,text:'The dashboard checklist is ready for review.'};
 const secondDraft='Append “The dashboard checklist is ready for review.” to the Notion page '+pageUrl;
 const prefixLink=(opening:string)=>'Mark my commitment “log the design decision” done once the Notion note starting with “'+opening+'” is appended.';
 const link='Mark my commitment “log the design decision” done once the note on Notion page “Project Notes” is appended.';
 const status='What’s the status of my commitment “log the design decision”?';
 const telegram:Data[]=[], writes:Data[]=[];
 let mode='wrong-parent', reads=0, lists=0, writingSecond=false;
 const fallback=captureFetch({planner:0,writes:0,gmail:0});
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(String(input)),method=init?.method??'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.openai.com'){
   const select=(name:string,args:Data)=>Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});
   const tools=body?.tools??[],names=tools.map((tool:Data)=>tool.name);
   if(typeof body?.input==='string'&&Array.isArray(body?.tools)){
    const message=String(JSON.parse(body.input).message);
    if(message.startsWith('Can you keep track of my promise'))return select('capture_personal_commitment',
     {task:title,person:null,deadlineDay:null,reminderRequested:false,reminderDay:null,reminderTime:null,timeZone:null});
    if(message==='confirm commitment')return select('review_personal_commitment',{});
    if(message===draft||message===secondDraft)return select('prepare_external_action',{request:message,kind:'notion'});
    if(message.includes('my commitment')){
     const tool=tools.find((entry:Data)=>entry.name==='track_commitment_outcome');
     assert.ok(tool?.parameters.required.includes('notionPageTitle'), JSON.stringify(names));
     const operation=message.startsWith('What’s')?'status':'link';
     const opening=message.match(/starting with “([^”]+)”/)?.[1]??null;
     assert.ok(tool.parameters.required.includes('notionNoteStart'));
     return select('track_commitment_outcome',{operation,commitmentTitle:title,planTitle:null,calendarEventTitle:null,
      emailSubject:null,emailReplySubject:null,taskCompletionTitle:null,notionPageTitle:operation==='link'&&!opening?pageTitle:null,notionNoteStart:opening});
    }
   }
   if(names.includes('prepare_external_action'))return select('prepare_external_action',{requestedAction:true,...(writingSecond?secondNote:reviewedNote)});
   if(body?.text?.format?.name!=='personal_memory_facts')return out({summary:'Drafting your note',sections:[],sources:[],followUp:null});
  }
  if(url.hostname==='api.telegram.org'){
   const name=url.pathname.split('/').at(-1)!;telegram.push({name,body});
   return Response.json({ok:true,result:name==='sendMessage'?{message_id:telegram.length}:true});
  }
  if(url.hostname==='api.notion.com'){
   if(url.pathname==='/v1/users/me')return Response.json({object:'user',id:'private-notion-integration'});
   if(url.pathname==='/v1/pages/'+pageId.replaceAll('-',''))return Response.json({object:'page',id:pageId,in_trash:false,
    properties:{Name:{type:'title',title:[{plain_text:pageTitle}]}}});
   const paragraph=(id:string,parent=pageId,inTrash=false)=>({object:'block',id,type:'paragraph',in_trash:inTrash,
    parent:{type:'page_id',page_id:parent},paragraph:writes[0]?.children[0].paragraph});
   if(url.pathname==='/v1/blocks/'+pageId.replaceAll('-','')+'/children'){
    if(method==='PATCH'){writes.push(body!);return Response.json({results:[{id:blockId}]});}
    assert.equal(method,'GET');
    lists++;
    const second=url.searchParams.get('start_cursor');
    if(mode==='duplicate'){
     if(second)assert.equal(second,'second-page');
     return Response.json({results:[paragraph(second?blockCopy:blockId)],has_more:!second,next_cursor:second?null:'second-page'});
    }
    return Response.json({results:[paragraph(blockId)],has_more:false,next_cursor:null});
   }
   if(url.pathname==='/v1/blocks/'+blockId){
    assert.equal(method,'GET');
    reads++;
    return Response.json(paragraph(blockId,mode==='wrong-parent'?blockCopy:pageId,mode==='trashed'));
   }
  }
  return fallback(input,init);
 }) as typeof fetch;
 const chat={id:123,type:'private'},from={id:456};
 const deliver=async(update:Data)=>{
  const jobs:Promise<unknown>[]=[];
  const response=await webhookRequest(new Request('https://oron.example.test/api/telegram/webhook',{
   method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'synthetic-notion-commitment'},body:JSON.stringify(update),
  }),{waitUntil(promise){jobs.push(promise);}});
  await Promise.all(jobs);
  assert.equal(response.status,200,await response.text());
 };
 const say=(id:number,text:string)=>deliver({update_id:id,message:{message_id:id,chat,from,text}});
 const last=()=>telegram.findLast(call=>call.name==='sendMessage')!.body;
 const current=()=>f.rows('followup').find(item=>item.title===title)!;
 const advance=async(minutes:number)=>{
  const now=start+minutes*60_000;t.mock.timers.setTime(now);
  if(viaWeb)await Promise.all([tickScheduled('owner',now),tickScheduled('owner',now)]);
  else await tickScheduled('owner',now);
 };
 const capture='Can you keep track of my promise to log the design decision?';
 const origin='notion-commitment-other-chat';
 if(crossChat){
  const {db}=await import('../lib/oron/store.ts');
  const {executeTurn,turnAskOptions,turnFingerprint}=await import('../lib/oron/turns.ts');
  await conversationStore(db()).create('owner',origin);
  for(const [index,text] of [capture,'confirm commitment'].entries()){
   const result=await executeTurn({owner:'owner',conversationId:origin,key:'test-cross-note-'+index,channel:'web',
    requestHash:await turnFingerprint({text,index})},
    turn=>ask('owner',text,false,undefined,origin,turnAskOptions('owner',turn,{ownerWebChat:true})));
   assert.equal(result.kind,'completed');
  }
 }else{
  await say(1301,capture);
  await say(1302,'confirm commitment');
 }
 await say(1303,link);
 assert.match(last().text,/couldn’t find a reviewed note/);
 await say(1304,draft);
 const approval=telegram.findLast(call=>call.name==='editMessageReplyMarkup'&&call.body.reply_markup.inline_keyboard[0]?.[0]?.text==='Approve & run')?.body;
 assert.ok(approval,JSON.stringify(last()));
 const [action]=f.rows('action');
 assert.deepEqual(action.payload,reviewedNote);
 assert.equal(action.target.title,pageTitle);
 await say(1305,link.replace('is appended','is appended and approved by Maya'));
 await say(1306,link.replace('Project Notes','Different Page'));
 assert.equal(current().commitment.completionPlan,undefined);
 if(!lateLink){
  await say(1307,link);
  assert.match(last().text,/once I’ve verified the note on that Notion page/);
  assert.equal(current().commitment.completionPlan.actionId,action.id);
  assert.equal(current().commitment.completionPlan.target,'notion-append');
  if(crossChat){
   assert.equal(current().commitment.conversationId,origin);
   assert.equal(current().commitment.completionPlan.actionScope.conversationId,action.conversationId);
   assert.notEqual(action.conversationId,origin);
  }
 }
 writingSecond=true;
 await say(1320,secondDraft);
 assert.equal(f.rows('action').length,2,'the Telegram inbox can contain several reviewed notes on one page');
 await say(1321,link);
 assert.match(last().text,/multiple reviews.*Quote the exact start/);
 await say(1322,prefixLink('The dashboard'));
 assert.match(last().text,/More than one reviewed note starts like that/);
 await say(1323,prefixLink('the dashboard ships'));
 assert.match(last().text,/couldn’t find a reviewed Notion note starting with that text/);
 if(!lateLink){
  await say(1324,prefixLink('The dashboard ships'));
  assert.equal(current().commitment.completionPlan.target,'notion-append-by-text');
  assert.equal(current().commitment.completionPlan.actionId,action.id);
 }
 const approvedNote=()=>f.rows('action').find(candidate=>candidate.id===action.id)!;
 assert.equal(writes.length,0);
 const approve={update_id:1308,callback_query:{id:'1308',from,message:{chat,message_id:approval.message_id},data:approval.reply_markup.inline_keyboard[0][0].callback_data}};
 if(!viaWeb){
  await deliver(approve);
  await deliver(approve);
 }else{
  t.mock.timers.setTime(start+1000);
  if(immediate)mode='verified';
  const {POST}=await import('../app/api/[...path]/route.ts');
  environment.webUser={userId:'owner'};
  t.after(()=>{delete environment.webUser;});
  const request=new Request('https://oron.example.test/api/actions/'+action.id+'/confirm',{
   method:'POST',headers:{'Content-Type':'application/json',Origin:'https://oron.example.test'},
   body:JSON.stringify({revision:approvedNote().revision}),
  });
  const response=await POST(request);
  assert.equal(response.status,200,await response.clone().text());
  assert.equal((await response.json() as {status:string}).status,immediate?'succeeded':'unknown');
  assert.equal(f.count('calendar-outcome-watch'),0,'the scheduled repair must discover a web approval without a Telegram callback');
 }
 const notices=()=>telegram.filter(call=>call.name==='sendMessage'&&call.body.text==='Saved');
 if(immediate){
  const quiet=scenario.endsWith('quiet hours'),relinked=scenario.endsWith('relink'),forgotten=scenario.endsWith('forget'),manual=scenario.endsWith('manually');
  assert.deepEqual([writes.length,reads,approvedNote().status],[1,1,'succeeded']);
  if(quiet)await saveSettings('owner',{...await settings('owner'),timeZone:'UTC',quietHours:{start:'12:00',end:'13:00'}});
  if(relinked)await saveSettings('owner',{...await settings('owner'),telegramChatId:'789',telegramUserId:'987'});
  if(forgotten){
   const {db}=await import('../lib/oron/store.ts');
   assert.ok(await conversationStore(db()).remove('owner',approvedNote().conversationId));
  }
  if(lateLink){
   t.mock.timers.setTime(start+2000);
   await say(1324,prefixLink('The dashboard ships'));
   assert.equal(current().commitment.completionPlan.actionId,action.id);
  }
  if(manual){
   const {claimDirectWebActionNotice}=await import('../lib/oron/action-outcome-watch.ts');
   const {ownerActions}=await import('../lib/oron/actions.ts');
   const saved=await ownerActions().get('owner',action.id);
   const claim=()=>claimDirectWebActionNotice('owner',saved,{chatId:'123',userId:'456'});
   assert.deepEqual((await Promise.all([claim(),claim()])).sort(),[false,true]);
  }
  assert.equal(notices().length,0);
  await advance(2);
  if(quiet){
   assert.equal(current().status,'completed','a verified effect still settles during quiet hours');
   assert.equal(notices().length,0);
  }
  if(relinked)await saveSettings('owner',{...await settings('owner'),telegramChatId:'123',telegramUserId:'456'});
  await advance(64);
  await advance(81);
  assert.deepEqual([lists,reads,writes.length],[0,1,1],'scheduled notices do not reread verified evidence or replay the write');
  assert.deepEqual(notices().map(call=>call.body.chat_id),forgotten||relinked||lateLink||manual?[]:['123']);
  if(!forgotten){
   assert.equal(current().status,'completed');
   await say(1310,status+' Include exact sources.');
   assert.match(last().text,/Done\. I verified the note in Notion/);
   assert.deepEqual(last().entities.filter((entity:Data)=>entity.type==='text_link').map((entity:Data)=>entity.url),[proofUrl]);
  }
  return;
 }
 assert.deepEqual([writes.length,reads,approvedNote().status],[1,1,'unknown']);
 await say(1309,status);
 assert.match(last().text,/Still open.*couldn’t confirm the Notion result/);
 assert.equal(notices().length,0);
 await advance(14);
 assert.equal(lists,0,'allow time for the original execution to finish');
 if(modeName==='web with a forgotten chat'){
  const {db}=await import('../lib/oron/store.ts');
  assert.ok(await conversationStore(db()).remove('owner',crossChat?origin:approvedNote().conversationId));
  mode='verified';
  await advance(30);
  assert.deepEqual([lists,reads,writes.length,approvedNote().status,notices().length],[0,1,1,'unknown',0]);
  return;
 }
 if(scenario==='Telegram with a new pairing'){
  await saveSettings('owner',{...await settings('owner'),telegramChatId:'789',telegramUserId:'987'});
 }
 mode='duplicate';
 await advance(16);
 assert.deepEqual([lists,reads,current().status],[2,1,'active']);
 mode='trashed';
 await advance(32);
 assert.deepEqual([lists,reads,current().status],[3,2,'active']);
 if(modeName==='web')await saveSettings('owner',{...await settings('owner'),quietHours:{start:'12:00',end:'13:00'}});
 mode='verified';
 await advance(48);
 if(modeName==='web'||scenario==='Telegram with a new pairing')assert.equal(notices().length,0);
 if(scenario==='Telegram with a new pairing'){
  await saveSettings('owner',{...await settings('owner'),telegramChatId:'123',telegramUserId:'456'});
 }
 assert.deepEqual([lists,reads,writes.length,current().status],[4,3,1,'completed']);
 assert.equal(approvedNote().receipt.url,proofUrl);
 await say(1310,status+' Include exact sources.');
 assert.match(last().text,/Done\. I verified the note in Notion/);
 assert.deepEqual(last().entities.filter((entity:Data)=>entity.type==='text_link').map((entity:Data)=>entity.url),[proofUrl]);
 await say(1311,status);
 assert.doesNotMatch(last().text,/Sources|notion\.so/);
 await advance(64);
 await advance(81);
 assert.deepEqual([lists,reads,writes.length],[4,3,1]);
 assert.deepEqual(notices().map(call=>call.body.chat_id),scenario==='Telegram with a new pairing'?[]:['123']);
});

// Historical property for 2904b2bb. The real planning entry point must enforce the depth requested in this turn.
const researchDepthCases = [
 { tail: 'then summarise the results', links: false },
 { tail: 'then give me a short recap', links: false },
 { tail: 'then summarise without opening any linked pages', links: false },
 { tail: 'then summarise. Do not fetch any source pages.', links: false },
 { tail: 'then open the original article and summarise it', links: true },
 { tail: 'then verify the claim against the source pages and recap it', links: true },
 { tail: 'then read the linked article and summarise its methods', links: true },
];
for (const [index, scenario] of researchDepthCases.entries()) {
 test(`Workflow planner exposes requested linked research depth case ${index + 1}`, async t => {
  fixture(t, false);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Planning clarification must stay within the injected fixture'));
  const { maybeRunWorkflowTurn } = await import('../lib/oron/workflow-chat.ts');
  const calls: string[][] = [];
  const result = await maybeRunWorkflowTurn({
   owner: 'owner', message: 'Search the web for public penguin population estimates and ' + scenario.tail,
   conversation: { id: 'current' }, web: true, attachments: [], controlIntent: false, continuation: false,
   linkedResearch: false, stages: [],
   options: { workflowPlanner: async input => {
    calls.push(input.capabilities);
    return { status: 'ok', output: { status: 'needs_input', question: 'Which population should I compare?' } };
   } },
  });
  assert.ok(result);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('web.search'));
  assert.equal(calls[0].includes('links.read'), scenario.links, scenario.tail);
 });
}

for (const change of ['same','unrelated refresh','cited text changes','cited message missing','grant rotated'] as const)
test('Gmail workflow lineage retains exact imported evidence through ' + change,async t=>{
 const f=fixture(t);
 const {lineageCurrent}=await import('../lib/oron/workflow-lineage.ts');
 const {currentPrivacyRevision}=await import('../lib/oron/workflow-store.ts');
 type LineageRun=Parameters<typeof lineageCurrent>[1];
 f.setSettings({googleConnectionId:'original-connection'});
 const cited={id:'gmail:fixture-mail',metadata:{workflowEvidenceDigest:'original-digest'}};
 const unrelated={id:'gmail:other-fixture',metadata:{workflowEvidenceDigest:'other-digest'}};
 const documents=change==='cited message missing'?[unrelated]:[unrelated,change==='cited text changes'?{...cited,metadata:{workflowEvidenceDigest:'changed-digest'}}:cited];
 f.insert('mail','source',{
  provider:'gmail',status:'ready',accessStatus:'available',revision:change==='same'?1:2,
  gmailDocumentGrant:change==='grant rotated'?'new-grant':'original-grant',
  gmailDocumentConnectionId:'original-connection',documents,
 });
 const run:LineageRun={
  id:'fixture-run',owner:'owner',conversationId:'current',requestId:'fixture-request',planRevision:1,planHash:'fixture-plan',
  plan:{version:1,family:'cross-source-brief',objective:'Review an exact fixture message',scope:{selectedSourceIds:['mail']},slots:[],
   capabilities:[],steps:[],gates:[],budgets:{maxSteps:1,maxInvocations:1,maxPlanningCalls:1,maxReplans:0},template:null},
  privacyRevision:await currentPrivacyRevision('owner'),status:'planned',steps:{},actionIds:[],
  lineage:{sourceRevisions:[{id:'mail',revision:1,gmailProof:{grant:'original-grant',documents:[{id:cited.id,digest:'original-digest'}]}}],
   contextMessageRefs:[],selectedSourceIds:['mail']},
  budget:{invocations:0,planningCalls:0,replans:0},lease:{fence:0,until:0},realWorld:false,limitations:[],createdAt:1,updatedAt:1,
 };
 assert.equal(await lineageCurrent('owner',run),change==='same'||change==='unrelated refresh');
});

for (const malformed of ['followup','action','notice'] as const)
test('Observed commitment repair isolates malformed ' + malformed,async t=>{
 const f=fixture(t);
 const {settleObservedCommitmentOutcomes,deliverObservedCommitmentNotices}=await import('../lib/oron/commitment-action-outcome.ts');
 const track=(actionId:string)=>({title:'Fixture title',status:'active',commitment:{conversationId:'current',completionPlan:{
  target:'gmail-reply',state:'tracking',actionId,commitmentTitle:'Different safe fixture title',observation:{checkAfter:1},
 }}});
 const broken="{";
 f.insert('good-action','action',{status:'succeeded'});
 f.insert('good-followup','followup',track('good-action'));
 const insertRaw=f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)');
 if(malformed==='action'){
  insertRaw.run('broken-action','owner','action',broken,1,1);
  f.insert('other-followup','followup',track('broken-action'));
 }else insertRaw.run('broken-followup','owner','followup',broken,1,1);
 const previous=globalThis.fetch;
 let attempts=0,notices=0;
 globalThis.fetch=async()=>{attempts++;throw new Error('Provider fixture must remain unused');};
 try{
  if(malformed==='notice'){
   const output=await Promise.allSettled([deliverObservedCommitmentNotices('owner',2,async()=>{notices++;})]);
   assert.equal(output[0].status,'fulfilled','a malformed adjacent follow-up cannot break the notice scan');
  }else{
   const output=await Promise.allSettled([settleObservedCommitmentOutcomes('owner',2)]);
   assert.equal(output[0].status,'fulfilled','a malformed row must not stop settlement of its valid neighbor');
   const data=JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get('good-followup')?.data));
   assert.equal(data.commitment.completionPlan.state,'unavailable');
  }
  assert.equal(attempts,0);assert.equal(notices,0);
  assert.equal(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(malformed==='action'?'broken-action':'broken-followup')?.data,broken);
 }finally{globalThis.fetch=previous;}
});

test('historical planner boundary withholds each supplied password before model submission',async()=>{
 const {openAiPlanner:fixturePlanner}=await import('../lib/oron/workflow-planner.ts');
 const taskTexts=['Compare my notes and Drive research.','Compare the supplied notes with my Drive research.','Compare my Drive research to the notes.'];
 for(const [index,task] of taskTexts.entries()){
  const secret='SyntheticPlannerOnly'+index;
  const seen:string[]=[];
  const planner=fixturePlanner({apiKey:'fixture-key',model:'fixture-model',fetcher:async(_url,init)=>{
   seen.push(JSON.parse(JSON.parse(String(init?.body)).input).request);
   return out({status:'needs_input',question:'Which document?'});
  }});
  assert.ok(planner);
  const result=await planner({message:task+' My password is "'+secret+'".',family:'cross-source-brief',
   recentMessages:[],capabilities:[],notionTargets:[],candidate:null,previousError:null});
  assert.equal(result.status,'ok');
  assert.equal(seen.length,1);
  assert.ok(seen[0].includes(task));
  assert.ok(seen[0].includes('[credential withheld]'));
  assert.ok(!seen[0].includes(secret));
 }
});

for(const stage of ['queued','posting','button'] as const)test('historical expired follow-on review reports uncertainty after '+stage,async t=>{
 const {checkActionOutcomeWatches}=await import('../lib/oron/action-outcome-watch.ts');
 const {actionHash}=await import('../lib/oron/actions-store.ts');
 const f=fixture(t,false),now=Date.parse('2027-01-11T12:00:00Z');
 t.mock.method(Date,'now',()=>now);
 const telegram={chatId:'41002',userId:'51002'};
 f.setSettings({telegramChatId:telegram.chatId,telegramUserId:telegram.userId});
 const payload={kind:'calendar',title:'Synthetic reviewed appointment'};
 f.insert('fixture-workflow','workflow-run',{conversationId:'current',status:'awaiting_approval'});
 f.insert('fixture-completed-event','action',{payload,conversationId:'current',status:'succeeded',revision:2,
  receipt:{provider:'calendar',verified:true,externalId:'fixture-receipt'}});
 f.insert('calendar-outcome:fixture-completed-event','calendar-outcome-watch',{
  actionId:'fixture-completed-event',conversationId:'current',payloadHash:await actionHash(payload),telegram,
  privacyRevision:0,workflowRunId:'fixture-workflow',nextCheckAt:now-1000,expiresAt:now-1000,noticePending:false,
  review:{actionId:'fixture-next-action',stage,...(stage==='button'?{button:{messageId:42,callbackData:'fixture',expiresAt:now-1000}}:{})},
 });
 const texts:{text:string;target:typeof telegram}[]=[],operations:string[]=[];
 const check=()=>checkActionOutcomeWatches('owner',now,'UTC',{start:'22:00',end:'07:00'},{
  text:async(text,target)=>{texts.push({text,target});},
  review:{
   post:async()=>{operations.push('post');return {status:'uncertain'};},
   attach:async()=>{operations.push('attach');return {status:'uncertain'};},
  },
 });
 await check();await check();
 assert.deepEqual(operations,[]);
 assert.deepEqual(texts,[{text:'Couldn’t confirm the next review. Send /review to open it',target:telegram}]);
 assert.equal(f.count('calendar-outcome-watch'),0);
 assert.equal(f.count('action'),1);
});
