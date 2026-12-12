// From site: node --experimental-loader ./tests/node-loader.mjs --test tests/model-transport-differential.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const root=new URL('../',import.meta.url);
const archived='52ef117c82230976101638a3580f1ec71e8f0df1';
const files=['behavior-semantic','workflow-planner','student-gmail-draft-suggestion','student-gmail-summary','student-calendar-capture'].map(name=>'lib/oron/'+name+'.ts');
const old=process.env.ORON_COMPARE_MODEL_TRANSPORT==='archived';
const loaded=new Set();
if(old){
 const sources=new Map(files.map(path=>[fileURLToPath(new URL(path,root)),execFileSync('git',['show',archived+':site/'+path],{cwd:root,encoding:'utf8'})]));
 registerHooks({load(url,context,next){
  const path=url.startsWith('file:')?fileURLToPath(url):'';
  const source=sources.get(path);
  if(source===undefined)return next(url,context);
  loaded.add(path);
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
  return {format:'module',shortCircuit:true,source:outputText};
 }});
}

if(process.argv.includes('--probe')){
 const {googleFixture,mailApi,contentApi}=await import('./student-google-calendar-fixture.ts');
 const {openAiSemanticClassifier}=await import('../lib/oron/behavior-semantic.ts');
 const {openAiPlanner}=await import('../lib/oron/workflow-planner.ts');
 const {recentInterpretationTraces,clearInterpretationTraces}=await import('../lib/oron/interpretation-model.ts');
 const providers=[
  ['semantic',openAiSemanticClassifier,{candidates:[{id:'1',text:'Short replies please'}]}],
  ['planner',openAiPlanner,{message:'Summarize this source',family:'cross-source-brief',recentMessages:[],capabilities:[],notionTargets:[],candidate:null,previousError:null,reviewedOrder:[]}],
 ];
 const output=parts=>({status:'completed',output:[{type:'reasoning'},{type:'message',content:parts}]});
 const result=(text=' Example response ')=>( {type:'output_text',text} );
 const scenarios={
  'success':()=>Response.json(output([result('{"scope":"fixture"}')])),
  'split message':()=>Response.json({output:[{type:'message',content:[result('{')]},{type:'message',content:[result('}')]}]}),
  'wrong shapes':()=>Response.json({output:[{type:'message',content:{text:'{}'}}]}),
  'bad JSON':()=>new Response('{'),
  'interrupted':()=>{throw new DOMException('late','TimeoutError');},
  'cancelled':()=>{throw new DOMException('cancelled','AbortError');},
  'offline':()=>{throw new TypeError('offline fixture');},
  'client error':()=>new Response('{}',{status:400}),
  'unavailable model':()=>new Response('{}',{status:404}),
  'rate limited':()=>new Response('{}',{status:429}),
  'server error':()=>new Response('{}',{status:503}),
 };
 const report={};
 const requestRecord=(url,init)=>({url:String(url),method:init.method,redirect:init.redirect,headers:[...new Headers(init.headers).entries()],body:String(init.body),signal:init.signal instanceof AbortSignal});
 for(const [name,factory,input] of providers){
  const model='gpt-6.1-terra';
  for(const [key,respond] of Object.entries(scenarios)){
   const calls=[],deadlines=[];
   const normalTimeout=AbortSignal.timeout;
   AbortSignal.timeout=function(ms){deadlines.push(ms);return normalTimeout.call(this,ms);};
   clearInterpretationTraces();
   try{
    const adapter=factory({apiKey:'fixture-key',model,maxCostUsd:1,outputUsdPerMillion:{[model]:1},fetcher:async(url,init)=>{calls.push(requestRecord(url,init));return respond();}});
    report[name+' '+key]={result:await adapter(input),calls,deadlines,trace:recentInterpretationTraces().map(({role,model,state,httpStatus,attempts,revision})=>({role,model,state,httpStatus,attempts,revision}))};
   }finally{AbortSignal.timeout=normalTimeout;}
  }
  report[name+' invalid config']=[{}, {apiKey:'fixture-key'},{model}, {apiKey:'fixture-key',model,maxCostUsd:0},{apiKey:'fixture-key',model,maxCostUsd:1},{apiKey:'fixture-key',model,maxCostUsd:1,outputUsdPerMillion:{[model]:-1}}].map(config=>factory(config)===null);
 }
 const f=googleFixture();
 try{
  f.enableMail();f.enableContent();
  const actor='student-a',account='fixture-a-111111';
  const post=(api,body)=>f.request(actor,api,'POST',body);
  const status=async api=>(await (await f.request(actor,api)).json()).version;
  const connect=async api=>{
   const started=await post(api,{operation:'start'});assert.equal(started.status,200);
   assert.equal((await f.request(actor,await f.approvalPath(new URL((await started.json()).url),account))).status,303);
   assert.equal((await post(api,{operation:'confirm',version:await status(api)})).status,200);
   return status(api);
  };
  const metadataVersion=await connect(mailApi),version=await connect(contentApi);
  const selection=(await (await post(mailApi,{operation:'read',mode:'recent',version:metadataVersion})).json()).headers[0];
  Object.assign(f.config,{STUDENT_GMAIL_SUMMARY_MODEL:'gpt-6-luna',STUDENT_GMAIL_DRAFT_MODEL:'gpt-6-luna',OPENAI_API_KEY:'fixture-key'});
  const {summaryProof}=await (await post(contentApi,{operation:'readContent',consent:'read',version,metadataVersion,selection:selection.contentSelection})).json();
  assert.ok(summaryProof);
  const requests={
   draft:{api:mailApi,key:'suggestion',body:{operation:'suggestReplyDraft',version:metadataVersion,selection:selection.draftSelection,instructions:'Decline politely',context:'I am unavailable.',consent:'generate'}},
   summary:{api:contentApi,key:'summary',body:{operation:'summarizeContent',consent:'summarize',version,metadataVersion,selection:selection.contentSelection,summaryProof}},
  };
  const initialFetch=globalThis.fetch;
  const invalidUtf8=JSON.stringify(output([result('xXx')]));
  const malformedBytes=Uint8Array.from(invalidUtf8.split('').map((x,i)=>i===invalidUtf8.indexOf('xXx')?0xff:x.charCodeAt(0)));
  const gmailScenarios={
   success:()=>Response.json(output([result()])),
   'failure':()=>new Response('{}',{status:503}),
   'redirect':()=>new Response(null,{status:302}),
   'invalid body':()=>new Response('{'),
   'invalid UTF8':()=>new Response(malformedBytes),
   'extra non-message':()=>Response.json({status:'completed',output:[{type:'function_call'},{type:'message',content:[result()]}]}),
   'multiple outputs':()=>Response.json(output([result('a'),result('b')])),
   'incomplete':()=>Response.json({status:'incomplete',output:[]}),
   'oversized':()=>new Response(' '.repeat(30001)),
  };
  for(const [name,request] of Object.entries(requests)){
   const quotaRows=()=>f.sqlite.prepare('SELECT key,value FROM keys WHERE key LIKE ?').all('student-gmail-'+request.key+'-limit:%');
   const removeQuota=()=>f.sqlite.prepare('DELETE FROM keys WHERE key LIKE ?').run('student-gmail-'+request.key+'-limit:%');
   for(const [key,respond] of Object.entries(gmailScenarios)){
    removeQuota();
    const calls=[];
    globalThis.fetch=async(url,init)=>{
     if(String(url)!=='https://api.openai.com/v1/responses')return initialFetch(url,init);
     calls.push(requestRecord(url,init));
     return respond();
    };
    const response=await post(request.api,request.body);
    const reply=await response.json();
    if(Object.hasOwn(reply,'checkedAt')){assert.ok(Number.isFinite(reply.checkedAt));delete reply.checkedAt;}
    report[name+' '+key]={http:response.status,reply,calls,quota:quotaRows().map(row=>JSON.parse(row.value).count)};
   }
   removeQuota();
   let modelCalls=0;
   globalThis.fetch=async(url,init)=>{
    if(String(url)!=='https://api.openai.com/v1/responses')return initialFetch(url,init);
    modelCalls++;return gmailScenarios.success();
   };
   const outcomes=[];
   for(let i=0;i<9;i++)outcomes.push((await post(request.api,request.body)).status);
   report[name+' quota']={outcomes,modelCalls,quota:quotaRows().map(row=>JSON.parse(row.value).count)};
  }
 }finally{f.close();}
 const {calendarCaptureFixture}=await import('./student-calendar-capture-fixture.ts');
 const calendar=calendarCaptureFixture();
 const readClock=Date.now;
 let now=Math.floor(readClock()/900000)*900000+60000;
 Date.now=()=>now;
 try{
  const outcomes=[];
  for(let i=0;i<9;i++)outcomes.push((await calendar.post('student-a',calendar.file())).status);
  const peer=(await calendar.post('student-b',calendar.file())).status;
  now+=900000;
  const rollover=(await calendar.post('student-a',calendar.file())).status;
  calendar.allow(['student-b']);
  const revoked=(await calendar.post('student-a',calendar.file())).status;
  report['calendar quota']={outcomes,peer,rollover,revoked,modelCalls:calendar.inputs.length};
 }finally{Date.now=readClock;calendar.close();}
 if(old)assert.deepEqual([...loaded].sort(),files.map(path=>fileURLToPath(new URL(path,root))).sort());
 process.stdout.write('COMPARISON '+JSON.stringify(report)+'\n');
}else{
 test('model adapters match pinned requests, failure translation and exact student quota effects',()=>{
  const run=mode=>{
   const env={...process.env,ORON_COMPARE_MODEL_TRANSPORT:mode};delete env.OPENAI_API_KEY;
   const result=execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','--experimental-loader','./tests/node-loader.mjs',fileURLToPath(import.meta.url),'--probe'],{cwd:root,env,encoding:'utf8',maxBuffer:2_000_000});
   return JSON.parse(result.split('\n').find(line=>line.startsWith('COMPARISON ')).slice('COMPARISON '.length));
  };
  const pinned=run('archived'),current=run('current');
  assert.deepEqual(current,pinned);
  assert.equal(Object.keys(current).length,45);
  assert.equal(current['summary extra non-message'].http,502);
  assert.equal(current['draft extra non-message'].http,200);
  assert.equal(current['summary invalid UTF8'].http,502);
  assert.equal(current['draft invalid UTF8'].http,200);
  assert.deepEqual(current['draft quota'].outcomes,[200,200,200,200,200,200,200,200,429]);
  assert.deepEqual(current['summary quota'].outcomes,current['draft quota'].outcomes);
  assert.equal(current['planner interrupted'].result.status,'timeout');
  assert.equal(current['semantic interrupted'].result.status,'transient');
  assert.deepEqual(current['calendar quota'],{outcomes:[200,200,200,200,200,200,200,200,429],peer:200,rollover:200,revoked:404,modelCalls:10});
  console.log('45 exact model transport, receipt and failure comparisons');
 });
}
