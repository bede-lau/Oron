// From site: node --experimental-loader ./tests/node-loader.mjs --test tests/student-google-review-differential.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const baseline='3b505a63';
const routePath='app/api/[...path]/route.ts';
const adapters=['google-calendar','google-event','gmail-label','gmail-provider-draft'];
const root=new URL('../',import.meta.url);
const originalSourcesLoaded=new Set();

if(process.env.ORON_GOOGLE_REVIEW_BASELINE==='1'){
 const sources=new Map([routePath,...adapters.map(name=>'lib/oron/student-'+name+'.ts')].map(path=>[
  fileURLToPath(new URL(path,root)),execFileSync('git',['show',baseline+':site/'+path],{cwd:root,encoding:'utf8'})
 ]));
 registerHooks({load(url,context,next){
  if(!url.startsWith('file:'))return next(url,context);
  const path=fileURLToPath(url),source=sources.get(path);
  if(source===undefined)return next(url,context);
  originalSourcesLoaded.add(path);
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
  return {format:'module',shortCircuit:true,source:outputText};
 }});
}

if(process.argv.includes('--probe')){
 const {googleFixture}=await import('./student-google-calendar-fixture.ts');
 const routes=await import(new URL(routePath,root));
 const {seal}=await import('../lib/oron/store.ts');
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
 const f=googleFixture();
 const actor='student-a',base='/api/student-workspace/';
 const results={};
 const ask=async(label,path,{who=actor,method='GET',body,accept='application/json',origin='http://localhost'}={})=>{
  const headers=new Headers({accept,origin,'content-type':'application/json'});
  if(who){headers.set('oai-authenticated-user-id',who);headers.set('oai-authenticated-user-email',who+'@example.test');}
  const previous=globalThis.__studentHeaders;
  globalThis.__studentHeaders=()=>headers;
  try{
   const reply=await routes[method](new Request('http://localhost'+base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}));
   results[label]={status:reply.status,headers:Object.fromEntries(reply.headers),body:await reply.text()};
   return reply.status;
  }finally{globalThis.__studentHeaders=previous;}
 };
 try{
  const reads=['google-calendar','gmail','gmail-content','contacts'];
  const services=[...reads,'google-event','gmail-label','gmail-provider-draft'];
  for(const service of services){
   await ask(service+'/anonymous',service+'/callback',{who:null,accept:'text/html'});
   await ask(service+'/unrelated actor',service,{who:'other'});
   if(service!=='google-calendar')await ask(service+'/feature disabled',service+'/callback',{accept:'text/html'});
  }
  f.enableMail();f.enableContent();f.enableContacts();f.enableWrites();f.enableGmailLabelWrite();
  Object.assign(f.config,{STUDENT_GMAIL_DRAFT_WRITE_PARTICIPANTS:'["student-a"]',STUDENT_GMAIL_DRAFT_WRITE_PROJECT_NUMBER:'998822',STUDENT_GMAIL_DRAFT_WRITE_CLIENT_ID:'998822-draft.apps.googleusercontent.com',STUDENT_GMAIL_DRAFT_WRITE_CLIENT_SECRET:'synthetic-draft'});
  for(const service of services){
   await ask(service+'/GET',service);
   await ask(service+'/undefined operation',service,{method:'POST',body:{}});
   await ask(service+'/unsupported method',service,{method:'PATCH',body:{}});
   await ask(service+'/JSON callback rejection',service+'/callback');
   await ask(service+'/HTML callback rejection',service+'/callback',{accept:'text/html'});
   await ask(service+'/accept header case-sensitivity',service+'/callback',{accept:'TEXT/HTML'});
   await ask(service+'/callback POST',service+'/callback',{method:'POST',body:{}});
   await ask(service+'/extra callback segment',service+'/callback/extra');
   await ask(service+'/null request',service,{method:'POST',body:null});
   await ask(service+'/foreign request origin',service,{method:'POST',body:{operation:'start'},origin:'https://outside.test'});
  }
  for(const operation of ['reviewMove','reviewCancel','move','cancel','review-capture','review-group-plan']){
   assert.equal(await ask('google-event/reject unexpected '+operation,'google-event',{method:'POST',body:{operation,extra:'disallowed'}}),400);
   await ask('google-event/invalid '+operation+' version','google-event',{method:'POST',body:{operation,version:'retired'}});
  }
  for(const service of reads){
   const {path}=await f.beginAt(actor,base+service,'differential-subject');
   const query=new URL('http://localhost'+path);
   const state=query.searchParams.get('state'),code=query.searchParams.get('code');
   await ask(service+'/duplicate code',service+'/callback?'+new URLSearchParams([['state',state],['code',code],['code',code]]));
   await ask(service+'/duplicate state',service+'/callback?'+new URLSearchParams([['state',state],['state',state],['code',code]]));
   assert.equal(await ask(service+'/accepted callback',path.slice(base.length),{accept:'text/html'}),303);
   await ask(service+'/callback replay',path.slice(base.length),{accept:'text/html'});
   const row=f.sqlite.prepare('SELECT value FROM keys WHERE key LIKE ?').get('student-'+service+':%');
   assert.ok(row,service);
   const stored=JSON.parse(row.value);
   results[service+'/persisted review']={fields:Object.keys(stored),phase:stored.phase,subject:stored.subject,generation:stored.generation,config:stored.config};
   await ask(service+'/confirmed',service,{method:'POST',body:{operation:'confirm',version:stored.version}});
   assert.equal(results[service+'/confirmed'].status,200);
   const confirmed=JSON.parse(results[service+'/confirmed'].body);
   if(confirmed.version)confirmed.version='fixture-version';
   results[service+'/confirmed'].body=confirmed;
  }
  const access=await studentWorkspace(actor);
  assert.equal(access.mode,'student');
  const grant=access.grant;
  for(const [service,contextName] of [['gmail-label','student-gmail-label-oauth-v1'],['gmail-provider-draft','student-gmail-draft-oauth-v1']]){
   const key='student-'+service+':'+grant.scope+':legacy-row',expires=Date.now()+60_000;
   const state=await seal(JSON.stringify({key,revision:'prior-fixture',expires}),JSON.stringify([contextName,grant.scope,grant.generation]));
   const raw=JSON.stringify({phase:'oauth',revision:'prior-fixture',generation:grant.generation,metadataVersion:'prior-connection',expires,
    sealed:await seal(JSON.stringify({proof:{state:'inactive-legacy-state'}}),key)});
   f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run(key,raw,Date.now());
   await ask(service+'/prior row and stale proof',service+'/callback?'+new URLSearchParams({state,code:'not-sent-to-provider'}));
   await ask(service+'/prior row and duplicate state',service+'/callback?'+new URLSearchParams([['state',state],['state',state],['code','unused']]));
   await ask(service+'/prior row and duplicate code',service+'/callback?'+new URLSearchParams([['state',state],['code','one'],['code','two']]));
   results[service+'/prior row untouched']=f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(key).value===raw;
   assert.equal(results[service+'/prior row untouched'],true);
   assert.equal(results[service+'/prior row and stale proof'].status,409);
  }
  if(process.env.ORON_GOOGLE_REVIEW_BASELINE==='1'){
   assert.deepEqual([...originalSourcesLoaded].sort(),[routePath,...adapters.map(name=>'lib/oron/student-'+name+'.ts')].map(path=>fileURLToPath(new URL(path,root))).sort());
  }
  results['synthetic provider call paths']=f.calls.map(call=>call.path);
  process.stdout.write(JSON.stringify(results));
 }finally{f.close();}
}else if(process.argv[1]===fileURLToPath(import.meta.url)){
 test('reviewed Google routes match the pinned HTTP and persisted envelope behavior',()=>{
  function probe(mode){
   const env={...process.env};
   delete env.OPENAI_API_KEY;
   const stdout=execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','--experimental-loader','./tests/node-loader.mjs',fileURLToPath(import.meta.url),'--probe'],{
    cwd:root,env:{...env,ORON_GOOGLE_REVIEW_BASELINE:mode},encoding:'utf8'
   });
   return JSON.parse(stdout);
  }
  const original=probe('1');
  assert.deepEqual(probe('0'),original);
  console.log(Object.keys(original).length+' exact compared HTTP, persisted-row and provider-call outcomes');
 });
}
