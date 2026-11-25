import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'s'.repeat(40)};(globalThis as unknown as Data).__oronSchedulerEnv=environment;(globalThis as unknown as Data).__oronHealthUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-scheduler:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-scheduler:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-scheduler:env')return {format:'module',source:'export const env=globalThis.__oronSchedulerEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-scheduler:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronHealthUser;',shortCircuit:true};return next(url,context);}});


type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT, attempts INTEGER DEFAULT 0, payload TEXT, created_at INTEGER, updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{const results=[];for(const stmt of statements)results.push(await stmt.run());return results;}};
 const insert=(id:string,kind:string,data:unknown,at=1)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),at,at);
 return {sqlite,insert};
}const {POST:ROUTE_POST}=await import('../app/api/[...path]/route.ts');
const {verifySchedulerRequest,signSchedulerRequest,withTickLock,SCHEDULER_LIMITS}=await import('../lib/oron/scheduler-ingress.ts');
const service=await import('./fixtures/scheduler-service/index.mjs');
const SECRET='s'.repeat(40);

async function tick(headers:Record<string,string>){
 const response=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers,body:'{}'}));
 return {status:response.status,body:await response.json() as Record<string,unknown>};
}

test('a tick signed by the real scheduler service is accepted once; its replay, a bad signature, skew and a missing secret are refused',async t=>{
 const {sqlite}=fixture(t);
 sqlite.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner','owner',0)").run();
 const headers=service.tickHeaders(SECRET) as Record<string,string>;
 const first=await tick(headers);
 assert.equal(first.status,200);assert.equal(first.body.ok,true);assert.equal(first.body.duplicate,false);
 assert.equal('tick' in first.body,false,'the tick response carries no service detail');
 const replay=await tick(headers);
 assert.equal(replay.status,401,'the same nonce is refused');
 const forged={...service.tickHeaders(SECRET),authorization:'Oron-HMAC '+'0'.repeat(64)} as Record<string,string>;
 assert.equal((await tick(forged)).status,401);
 const skewed=service.tickHeaders(SECRET,Date.now()-(SCHEDULER_LIMITS.skewSeconds+60)*1000) as Record<string,string>;
 assert.equal((await tick(skewed)).status,401);
 assert.equal((await tick({authorization:'Bearer whatever'})).status,401);
 environment.SCHEDULER_SECRET='';
 assert.equal((await tick(service.tickHeaders(SECRET) as Record<string,string>)).status,403,'ingress is opt-in; no secret means no ingress');
 environment.SCHEDULER_SECRET='short';
 assert.equal((await tick(service.tickHeaders('short') as Record<string,string>)).status,403,'short secrets never enable it');
 environment.SCHEDULER_SECRET=SECRET;
});

test('a signed broad scheduler request records its fixed route path despite forged attribution headers',async t=>{
 const {sqlite}=fixture(t);
 sqlite.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').run('owner','owner',Date.now());
 const {createGoal,listGoals}=await import('../lib/oron/accountability.ts');
 const {saveSettings}=await import('../lib/oron/store.ts');
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'UTC',quietHours:{start:'22:00',end:'07:00'}});
 const goal=await createGoal('owner',{title:'Scheduler attribution test',nextStep:'Read one page',tone:'gentle',timeZone:'UTC',schedule:{type:'daily',time:'09:00'}},Date.now()-86_400_000);
 const jobRow=sqlite.prepare('SELECT data FROM records WHERE id=? AND kind=?').get(goal.jobId,'job') as {data:string};const job=JSON.parse(jobRow.data) as Data;job.nextRunAt=Date.now()-1;job.respectQuietHours=false;sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(job),goal.jobId);
 const sibling=await createGoal('owner',{title:'Second scheduler attribution test',nextStep:'Review one note',tone:'gentle',timeZone:'UTC',schedule:{type:'daily',time:'09:00'}},Date.now()-86_400_000);
 const siblingJobRow=sqlite.prepare('SELECT data FROM records WHERE id=? AND kind=?').get(sibling.jobId,'job') as {data:string};const siblingJob=JSON.parse(siblingJobRow.data) as Data;siblingJob.nextRunAt=job.nextRunAt;siblingJob.respectQuietHours=false;sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(siblingJob),sibling.jobId);
 const originalFetch=globalThis.fetch;
 let telegramSends=0;
 globalThis.fetch=(async(input:RequestInfo|URL)=>{const url=String(input);if(url.startsWith('https://api.telegram.org/')){if(url.endsWith('/getWebhookInfo'))return Response.json({ok:true,result:{url:''}});if(url.endsWith('/getUpdates'))return Response.json({ok:true,result:[]});if(url.endsWith('/sendMessage'))return Response.json({ok:true,result:{message_id:81+(telegramSends++)}});return Response.json({ok:true,result:[]});}throw new Error(`Unexpected network request: ${url}`);}) as typeof fetch;
 try{
  const headers=service.tickHeaders(SECRET) as Record<string,string>;
  const signedTimestamp=headers['x-oron-timestamp'],requestNonce=headers['x-oron-nonce'];
  headers['x-oron-source-path']='/api/service/goals';headers['x-oron-automation-id']='Automation_forged';headers['x-oron-run-id']='forged-run';
  const response=await tick(headers);assert.equal(response.status,200);assert.equal(response.body.duplicate,false);
  const savedGoal=(await listGoals('owner')).find(item=>item.id===goal.id)!;const saved=savedGoal.lastCheckin as Data;
  assert.equal(saved.sourcePath,'/api/scheduler/tick');assert.notEqual(saved.runId,'forged-run');assert.equal(saved.status,'sent',JSON.stringify(savedGoal));
  assert.deepEqual(saved.schedulerCredential,{credentialLabel:'Oron wake-up scheduler credential'},'the owner API exposes the label but not raw request correlation');
  const durable=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE kind=? AND id=?').get('goal-checkin-run',saved.runId)!.data)) as Data;
  assert.deepEqual(durable.schedulerCredential,{credentialLabel:'Oron wake-up scheduler credential',requestNonce,signedTimestamp:Number(signedTimestamp)});
  const siblingSaved=(await listGoals('owner')).find(item=>item.id===sibling.id)!.lastCheckin as Data;
  assert.deepEqual(siblingSaved.schedulerCredential,saved.schedulerCredential,'one signed request can be correlated across goal records');assert.notEqual(siblingSaved.runId,saved.runId,'each goal keeps its own unique claim identity');
  const claim=JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-send:owner:${goal.jobId}:scheduled:${job.nextRunAt}`)!.value)) as Data;
  assert.equal(claim.sourcePath,'/api/scheduler/tick');assert.equal(claim.runId,saved.runId);assert.deepEqual(claim.schedulerCredential,durable.schedulerCredential);
  const jobRun=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE kind=? AND id=?').get('job-run',`job-run:${goal.jobId}:${job.nextRunAt}`)!.data)) as Data;
  assert.equal(jobRun.goalCheckinCredentialLabel,'Oron wake-up scheduler credential');assert.equal(jobRun.goalCheckinRequestNonce,requestNonce);assert.equal(jobRun.goalCheckinSignedTimestamp,Number(signedTimestamp));
  assert.deepEqual((await listGoals('owner')).find(item=>item.id===goal.id)!.lastCheckin,saved);
  assert.equal((await tick(headers)).status,401,'replay cannot create a second claim or send');
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM records WHERE kind='goal-checkin-run'").get()!.count,2);
  assert.equal(telegramSends,2);
 }finally{globalThis.fetch=originalFetch;}
});

test('the Site signature matches the service signature byte for byte and headers are validated strictly',async t=>{
 fixture(t);
 const timestamp=String(Math.floor(Date.now()/1000));const nonce='ab'.repeat(16);
 assert.equal(await signSchedulerRequest(SECRET,timestamp,nonce),service.signTick(SECRET,{timestamp,nonce}));
 await assert.rejects(verifySchedulerRequest(new Headers({'x-oron-timestamp':timestamp,'x-oron-nonce':'not-hex','authorization':'Oron-HMAC '+'a'.repeat(64)})),/Unauthorized/);
 await assert.rejects(verifySchedulerRequest(new Headers({'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,'authorization':'Oron-HMAC '+(await signSchedulerRequest(SECRET,timestamp,nonce,'/api/other'))})),/Unauthorized/,'the path is part of the signature');
 const ok=await verifySchedulerRequest(new Headers({'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,'authorization':'Oron-HMAC '+(await signSchedulerRequest(SECRET,timestamp,nonce))}));
 assert.equal(ok.nonce,nonce);assert.equal(ok.timestamp,Number(timestamp));assert.equal(ok.credentialLabel,'Oron wake-up scheduler credential');
});

test('overlapping ticks collapse to one unit of work and a crashed holder releases the lock after the window',async t=>{
 fixture(t);
 let runs=0;
 const slow=withTickLock(Date.now(),async()=>{runs++;await new Promise(r=>setTimeout(r,120));return 'done';});
 await new Promise(r=>setTimeout(r,20));
 const duplicate=await withTickLock(Date.now(),async()=>{runs++;return 'second';});
 assert.deepEqual(duplicate,{duplicate:true});
 assert.deepEqual(await slow,{duplicate:false,result:'done'});
 assert.equal(runs,1);
 const stale=await withTickLock(Date.now()+SCHEDULER_LIMITS.lockMs+1,async()=>'after');
 assert.deepEqual(stale,{duplicate:false,result:'after'});
});

test('two truly concurrent ticks collapse to one and a replayed nonce is refused under concurrency',async t=>{
 fixture(t);
 let runs=0;
 const work=async()=>{runs++;await new Promise(r=>setTimeout(r,30));return runs;};
 const now=Date.now();
 const results=await Promise.all([withTickLock(now,work),withTickLock(now,work),withTickLock(now,work)]);
 assert.equal(runs,1,'exactly one caller acquired the lock');
 assert.equal(results.filter(r=>r.duplicate).length,2);
 const secret='s'.repeat(40);environment.SCHEDULER_SECRET=secret;
 const timestamp=String(Math.floor(now/1000));const nonce='ab'.repeat(12);
 const headers=new Headers({'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:`Oron-HMAC ${await signSchedulerRequest(secret,timestamp,nonce)}`});
 const outcomes=await Promise.all([0,1,2].map(()=>verifySchedulerRequest(headers,undefined,now).then(()=>'ok',e=>`refused:${(e as {status?:number}).status}`)));
 assert.deepEqual(outcomes.sort(),['ok','refused:401','refused:401']);
});


test('an expired holder cannot release the replacement tick lease',async t=>{
 fixture(t);let releaseOld!:()=>void,releaseNew!:()=>void;
 const old=withTickLock(1000,async()=>await new Promise<void>(resolve=>{releaseOld=resolve;}));await new Promise(r=>setTimeout(r,5));
 const replacement=withTickLock(1000+SCHEDULER_LIMITS.lockMs+1,async()=>await new Promise<void>(resolve=>{releaseNew=resolve;}));await new Promise(r=>setTimeout(r,5));
 releaseOld();await old;
 assert.deepEqual(await withTickLock(1000+SCHEDULER_LIMITS.lockMs+2,async()=>{}),{duplicate:true});
 releaseNew();await replacement;
});

test('signed scheduler declarations stay with the exact durable check-in across shared credentials, distinct automations and missing automation labels',async t=>{
 const {sqlite}=fixture(t);
 const {createGoal,listGoals}=await import('../lib/oron/accountability.ts');
 const {saveSettings}=await import('../lib/oron/store.ts');
 sqlite.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').run('owner','owner',Date.now());
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'UTC'});
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 let deliveries=0;
 globalThis.fetch=(async input=>{
  const url=String(input);assert.equal(new URL(url).hostname,'api.telegram.org');
  if(url.endsWith('/sendMessage'))return Response.json({ok:true,result:{message_id:++deliveries}});
  return Response.json({ok:true,result:url.endsWith('/getWebhookInfo')?{url:''}:[]});
 }) as typeof fetch;
 const serviceId='11111111-3333-4444-8888-aaaaaaaabbbb',deploymentId='22222222-3333-4444-8888-aaaaaaaabbbb',replicaId='33333333-3333-4444-8888-aaaaaaaabbbb';
 // The standalone Site bundle still exercises the documented wire contract. In the monorepo the current service signs the real request.
 const source=new URL('../../scheduler-service/index.mjs',import.meta.url);
 const {existsSync}=await import('node:fs');
 const current=existsSync(source)?await import(source.href):null;
 for(const label of ['evening-study','weekend-workout',undefined]){
  const goal=await createGoal('owner',{title:'Verify '+(label??'unlabelled'),nextStep:'One page',tone:'gentle',timeZone:'UTC',schedule:{type:'daily',time:'09:00'}},Date.now()-86400000);
  const due=Date.now()-200;
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextRunAt',?,'$.respectQuietHours',json('false')) WHERE id=?").run(due,goal.jobId);
  const caller={...(label?{automationId:label}:{}),serviceId,deploymentId,replicaId};
  let request:Record<string,string>={};
  if(current){
   const config=current.readConfig({ENABLED:'true',ORON_SITE_URL:'https://fixture.example',ORON_SCHEDULER_SECRET:SECRET,ORON_AUTOMATION_ID:label,RAILWAY_SERVICE_ID:serviceId,RAILWAY_DEPLOYMENT_ID:deploymentId,RAILWAY_REPLICA_ID:replicaId});
   assert.deepEqual(config.problems,[]);
   const result=await current.sendTick(config,async(_url:string,init:RequestInit)=>{
    request=Object.fromEntries(new Headers(init.headers));
    return ROUTE_POST(new Request('http://localhost/api/scheduler/tick',init));
   });
   assert.equal(result.accepted,true);
  }else{
   const timestamp=String(Math.floor(Date.now()/1000)),nonce=crypto.randomUUID().replaceAll('-',''),serialized=JSON.stringify(caller);
   request={'x-oron-nonce':nonce,'x-oron-timestamp':timestamp,'x-oron-scheduler-caller':serialized,authorization:'Oron-HMAC-v2 '+await signSchedulerRequest(SECRET,timestamp,nonce,undefined,serialized)};
   assert.equal((await tick(request)).status,200);
  }
  const history=(await listGoals('owner')).find(row=>row.id===goal.id)!.lastCheckin!;
  assert.equal(history.status,'sent');assert.equal(history.sourcePath,'/api/scheduler/tick');assert.deepEqual(history.schedulerCredential,{credentialLabel:'Oron wake-up scheduler credential',caller});
  const record=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(history.runId)!.data));
  assert.equal(record.goalId,goal.id);assert.deepEqual(record.schedulerCredential.caller,caller);assert.equal(record.schedulerCredential.requestNonce,request['x-oron-nonce']);
  const claim=JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('goal-send:owner:'+goal.jobId+':scheduled:'+due)!.value));
  assert.equal(claim.runId,history.runId);assert.deepEqual(claim.schedulerCredential.caller,caller);
  const jobRun=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get('job-run:'+goal.jobId+':'+due)!.data));
  assert.equal(jobRun.goalCheckinRunId,history.runId);assert.deepEqual(jobRun.goalCheckinCaller,caller);
  assert.equal((await tick(request)).status,401);
 }
 assert.equal(deliveries,3);
 const time=String(Math.floor(Date.now()/1000)),nonce=crypto.randomUUID().replaceAll('-',''),serialized=JSON.stringify({automationId:'study'});
 const signed={'x-oron-nonce':nonce,'x-oron-timestamp':time,'x-oron-scheduler-caller':serialized,authorization:'Oron-HMAC-v2 '+await signSchedulerRequest(SECRET,time,nonce,undefined,serialized)};
 assert.equal((await tick({...signed,'x-oron-scheduler-caller':JSON.stringify({automationId:'workout'})})).status,401);
 assert.equal((await tick({...signed,authorization:'Oron-HMAC '+await signSchedulerRequest(SECRET,time,nonce)})).status,401);
 assert.equal((await tick({...signed,'x-oron-scheduler-caller':'{}'})).status,401);
 assert.equal((await tick(signed)).status,200);
 assert.equal(deliveries,3);
 if(current)t.diagnostic('Current scheduler-service sendTick signed all three requests through the real Site ingress and SQLite check-in receipts.');
});
