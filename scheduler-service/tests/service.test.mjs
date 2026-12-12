import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHmac} from 'node:crypto';
import {readConfig,signTick,tickHeaders,sendTick,sendStudentTopicWatchWake,createService,startHealthServer,TICK_PATH,STUDENT_TOPIC_WATCH_PATH,LIMITS} from '../index.mjs';

const SECRET='s'.repeat(40);

function fixtureSite({secret=SECRET,status=200,hang=false}={}){
 const seen=[];const nonces=new Set();
 const server=createServer((req,res)=>{
  let body='';req.on('data',c=>{body+=c;});
  req.on('end',()=>{
   const ts=req.headers['x-oron-timestamp'];const nonce=req.headers['x-oron-nonce'];
   const expected=createHmac('sha256',secret).update(`${ts}.${nonce}.${TICK_PATH}`).digest('hex');
   const authorized=req.headers.authorization===`Oron-HMAC ${expected}`&&Math.abs(Math.floor(Date.now()/1000)-Number(ts))<=300&&!nonces.has(nonce);
   nonces.add(nonce);
   seen.push({path:req.url,authorized,body});
   if(hang)return;
   if(!authorized){res.writeHead(401,{'content-type':'application/json'});return res.end('{"error":"Unauthorized"}');}
   res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,duplicate:seen.filter(s=>s.authorized).length>1&&false}));
  });
 });
 return new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve({server,seen,url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(d=>{server.closeAllConnections?.();server.close(()=>d());})})));
}

test('config is opt-in: disabled, non-https or short secrets never start a run',()=>{
 assert.ok(readConfig({}).problems.length>=3);
 assert.ok(readConfig({ENABLED:'true',ORON_SITE_URL:'http://example.com',ORON_SCHEDULER_SECRET:SECRET}).problems.some(p=>/https/.test(p)));
 assert.ok(readConfig({ENABLED:'true',ORON_SITE_URL:'https://site.example',ORON_SCHEDULER_SECRET:'short'}).problems.some(p=>/32/.test(p)));
 const good=readConfig({ENABLED:'true',ORON_SITE_URL:'https://site.example/',ORON_SCHEDULER_SECRET:SECRET,ORON_TICK_INTERVAL_MS:'1'});
 assert.deepEqual(good.problems,[]);assert.equal(good.siteUrl,'https://site.example');assert.equal(good.interval,LIMITS.minIntervalMs);
 const fixture=readConfig({ENABLED:'true',ORON_SITE_URL:'http://127.0.0.1:9',ORON_SCHEDULER_SECRET:SECRET,ORON_ALLOW_HTTP_FIXTURE:'true'});
 assert.deepEqual(fixture.problems,[]);
});

test('ticks are signed with timestamp, nonce and path; a wrong secret or replayed nonce is rejected by the owned Site fixture',async t=>{
 const site=await fixtureSite();t.after(()=>site.close());
 const headers=tickHeaders(SECRET);
 assert.equal(headers.authorization,`Oron-HMAC ${signTick(SECRET,{timestamp:headers['x-oron-timestamp'],nonce:headers['x-oron-nonce']})}`);
 const config={siteUrl:site.url,secret:SECRET};
 const first=await sendTick(config);
 assert.ok(first.ok&&first.accepted);
 const wrong=await sendTick({siteUrl:site.url,secret:'x'.repeat(40)});
 assert.equal(wrong.status,401);assert.equal(wrong.accepted,false);
 const replay=await fetch(site.url+TICK_PATH,{method:'POST',headers,body:'{}'});
 const replayAgain=await fetch(site.url+TICK_PATH,{method:'POST',headers,body:'{}'});
 assert.equal(replay.status,200);assert.equal(replayAgain.status,401);
 assert.ok(site.seen.every(s=>s.path===TICK_PATH&&s.body==='{}'),'ticks carry no owner data');
});

test('a hanging Site is abandoned after the request timeout without crashing the loop',async t=>{
 const site=await fixtureSite({hang:true});t.after(()=>site.close());
 const original=LIMITS.requestTimeoutMs;LIMITS.requestTimeoutMs=300;t.after(()=>{LIMITS.requestTimeoutMs=original;});
 const result=await sendTick({siteUrl:site.url,secret:SECRET});
 assert.equal(result.ok,false);assert.equal(result.error,'timeout');
 assert.deepEqual(result.failure,{phase:'request',category:'deadline'});
});

test('process restart durability: state survives a stop/start cycle and the health endpoint reports it',async t=>{
 const site=await fixtureSite();t.after(()=>site.close());
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-'));
 const config=readConfig({ENABLED:'true',ORON_SITE_URL:site.url,ORON_SCHEDULER_SECRET:SECRET,ORON_ALLOW_HTTP_FIXTURE:'true',ORON_STATE_FILE:join(dir,'state.json')});
 const logs=[];
 const first=createService(config,{log:line=>logs.push(line)});
 await first.start();
 await first.tickOnce();await first.tickOnce();
 await first.stop();
 const persisted=JSON.parse(await readFile(config.stateFile,'utf8'));
 assert.equal(persisted.ticks,2);assert.equal(persisted.lastStatus,'ok');assert.equal(persisted.startedRuns,1);
 const second=createService(config,{log:line=>logs.push(line)});
 const restored=await second.start();
 assert.equal(restored.ticks,2,'closed-app state is read back on restart');
 assert.equal(restored.startedRuns,2);
 await second.tickOnce();
 const health=await startHealthServer(second,0);t.after(()=>new Promise(d=>health.close(()=>d())));
 const reply=await (await fetch(`http://127.0.0.1:${health.address().port}/healthz`)).json();
 assert.equal(reply.ticks,3);assert.equal(reply.startedRuns,2);assert.equal(reply.lastStatus,'ok');
 await second.stop();
 assert.ok(logs.every(line=>!line.includes(SECRET)),'logs never contain the secret');
 assert.equal(site.seen.filter(s=>s.authorized).length,3);
});


test('private Site service access is scoped to the configured origin and never follows redirects',async()=>{
 const config=readConfig({ENABLED:'true',ORON_SITE_URL:'https://site.example',ORON_SCHEDULER_SECRET:SECRET,ORON_SITE_ACCESS_TOKEN:'private-site-token'});
 let captured;const result=await sendTick(config,async(url,init)=>{captured={url,init};return Response.json({ok:true});});
 assert.equal(result.accepted,true);assert.equal(captured.url,'https://site.example/api/scheduler/tick');assert.equal(captured.init.headers['OAI-Sites-Authorization'],'Bearer private-site-token');assert.equal(captured.init.redirect,'error');
 assert.ok(readConfig({ENABLED:'true',ORON_SITE_URL:'https://user:password@site.example/private',ORON_SCHEDULER_SECRET:SECRET}).problems.length>0);
 const tooLarge=await sendTick(config,async()=>new Response('x'.repeat(4001)));assert.equal(tooLarge.ok,false);
});

function fixtureBody(body,status=200,headers={}){
 const server=createServer((req,res)=>{let data='';req.on('data',c=>{data+=c;});req.on('end',()=>{res.writeHead(status,{'content-type':'application/json',...headers});res.end(JSON.stringify(body));});});
 return new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve({url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(d=>{server.closeAllConnections?.();server.close(()=>d());})})));
}
test('a degraded tick is reported as degraded, not ok, and the next wake waits the Site retry window instead of doubling a failure backoff',async t=>{
 const site=await fixtureBody({ok:true,duplicate:false,degraded:{segment:'delivery',category:'database_overload',retryAfterMs:120000}});t.after(()=>site.close());
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-'));const logs=[];
 const config={...readConfig({ENABLED:'true',ORON_SITE_URL:site.url,ORON_SCHEDULER_SECRET:SECRET,ORON_ALLOW_HTTP_FIXTURE:'true',ORON_STATE_FILE:join(dir,'state.json')}),interval:50};
 const service=createService(config,{log:line=>logs.push(line)});await service.start();await service.stop();
 const result=await service.tickOnce();
 assert.equal(result.accepted,true);assert.deepEqual(result.degraded,{segment:'delivery',category:'database_overload'});assert.equal(result.retryAfterMs,120000);
 const health=service.health();
 assert.equal(health.lastStatus,'degraded:database_overload');assert.equal(health.failures,0,'a degraded tick is not a scheduler failure');assert.equal(health.nextDelayMs,120000);
 assert.ok(logs.some(line=>line.includes('"status":"degraded:database_overload"')));
 const state=JSON.parse(await readFile(join(dir,'state.json'),'utf8'));assert.equal(state.lastStatus,'degraded:database_overload');
});
test('a 503 with a retry window is a failure that waits that window and never exceeds the backoff ceiling',async t=>{
 const site=await fixtureBody({error:'The database is busy. Try again shortly.',category:'database_overload',retryAfterMs:120000},503,{'retry-after':'120'});t.after(()=>site.close());
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-'));
 const config={...readConfig({ENABLED:'true',ORON_SITE_URL:site.url,ORON_SCHEDULER_SECRET:SECRET,ORON_ALLOW_HTTP_FIXTURE:'true',ORON_STATE_FILE:join(dir,'state.json')}),interval:50};
 const service=createService(config,{log:()=>{}});await service.start();await service.stop();
 await service.tickOnce();
 const health=service.health();assert.equal(health.lastStatus,'failed:503');assert.equal(health.failures,1);assert.equal(health.nextDelayMs,120000);
 const huge=await fixtureBody({ok:true,degraded:{segment:'x',category:'database_overload',retryAfterMs:99_999_999}});t.after(()=>huge.close());
 const capped=createService({...config,siteUrl:huge.url},{log:()=>{}});await capped.start();await capped.stop();await capped.tickOnce();
 assert.equal(capped.health().nextDelayMs,LIMITS.backoffMaxMs);
});

test('transport diagnostics distinguish DNS, interrupted response and HTTP 503 without logging private error text',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-transport-'));
 const config={siteUrl:'https://fixture.example',secret:SECRET,interval:30_000,stateFile:join(dir,'state.json')};
 const logs=[];
 const fail=(code)=>new TypeError('fixture-private-transport-text',{cause:Object.assign(new Error(SECRET),{code})});
 const replies=[
  ()=>{throw fail('ENOTFOUND');},
  ()=>new Response(new ReadableStream({start(controller){controller.error(fail('UND_ERR_SOCKET'));}})),
  ()=>new Response('x'.repeat(LIMITS.maxBodyChars+1),{status:503,headers:{'retry-after':'120'}}),
  ()=>Response.json({ok:true}),
 ];
 const service=createService(config,{fetchImpl:async()=>replies.shift()(),log:line=>logs.push(line)});
 await service.start();await service.stop();
 for(let index=0;index<4;index++){
  await service.tickOnce();
  if(index===2)assert.equal(service.health().nextDelayMs,120_000);
 }
 const rows=logs.map(line=>JSON.parse(line));
 assert.deepEqual(rows.map(r=>[r.status,r.httpStatus,r.failurePhase,r.failureCategory]),[
  ['failed:unreachable',null,'request','dns'],
  ['failed:unreachable',200,'body','socket'],
  ['failed:503',503,'body_limit','size_limit'],
  ['ok',200,undefined,undefined],
 ]);
 assert.ok(rows.every(r=>Number.isInteger(r.durationMs)&&r.durationMs>=0));
 assert.ok(logs.every(line=>!line.includes(SECRET)&&!line.includes('fixture-private')));
 assert.equal(service.health().failures,0);
 assert.equal(service.health().nextDelayMs,config.interval);
});

test('standard Retry-After dates and seconds are bounded, and invalid values are ignored',async()=>{
 const now=Date.UTC(2026,10,26,5,0,0),config={siteUrl:'https://fixture.example',secret:SECRET};
 const response=(status,value)=>async()=>new Response('Edge unavailable',{status,headers:{'retry-after':value}});
 assert.equal((await sendTick(config,response(503,new Date(now+95_000).toUTCString()),now)).retryAfterMs,95_000);
 assert.equal((await sendTick(config,response(429,'9999999999999999999999'),now)).retryAfterMs,LIMITS.backoffMaxMs);
 for(const [status,value] of [[503,'9999-01-01'],[503,'1.5'],[503,new Date(now-1000).toUTCString()],[500,'120']]){
  assert.equal((await sendTick(config,response(status,value),now)).retryAfterMs,undefined);
 }
});

test('shutdown drains an active wake and concurrent callers share its receipt', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'oron-sched-drain-'));
 const config = { siteUrl: 'https://fixture.example', secret: SECRET, interval: 60_000, stateFile: join(dir, 'state.json') };
 let acknowledge;
 const releaseProvider = new Promise(resolve => { acknowledge = resolve; });
 let requests = 0;
 const service = createService(config, {log: () => {}, fetchImpl: async () => {
  requests++;
  await releaseProvider;
  return Response.json({ok: true});
 }});
 await service.start();
 const first = service.tickOnce();
 const second = service.tickOnce();
 let stopped = false;
 const shutdown = service.stop().then(() => { stopped = true; });
 try {
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.equal(stopped, false);
 } finally {
  acknowledge();
 }
 await Promise.all([first, second, shutdown]);
 const persisted = JSON.parse(await readFile(config.stateFile, 'utf8'));
 assert.equal(persisted.ticks, 1);
});

test('scheduler signs explicitly configured public identifiers and excludes unrelated deployment variables',()=>{
 const serviceId='01234567-89ab-cdef-0123-456789abcdef';
 const base={ENABLED:'true',ORON_SITE_URL:'https://example.test',ORON_SCHEDULER_SECRET:SECRET,ORON_SITE_ACCESS_TOKEN:'private-test-token',RAILWAY_SERVICE_ID:serviceId,RAILWAY_PROJECT_NAME:'private-name'};
 const normal=readConfig({...base,ORON_AUTOMATION_ID:'evening-study'});
 assert.deepEqual(normal.problems,[]);assert.deepEqual(normal.caller,{automationId:'evening-study',serviceId});
 const headers=tickHeaders(SECRET,Date.now(),normal.caller),raw=headers['x-oron-scheduler-caller'];
 const expected=createHmac('sha256',SECRET).update('v2.'+headers['x-oron-timestamp']+'.'+headers['x-oron-nonce']+'.'+TICK_PATH+'.'+raw).digest('hex');
 assert.equal(headers.authorization,'Oron-HMAC-v2 '+expected);assert.deepEqual(JSON.parse(raw),normal.caller);
 assert.doesNotMatch(raw,/private|token|secret/i);
 assert.deepEqual(readConfig(base).caller,{serviceId});
 assert.equal(readConfig({...base,RAILWAY_SERVICE_ID:''}).caller,undefined);
 assert.deepEqual(readConfig({...base,ORON_AUTOMATION_ID:'arbitrary sensitive content'}).problems,['ORON_AUTOMATION_ID has an invalid identifier format']);
 assert.deepEqual(readConfig({...base,RAILWAY_REPLICA_ID:'unverified-name'}).problems,['RAILWAY_REPLICA_ID has an invalid identifier format']);
});

test('the new sender can keep using the old Site protocol during rollout and never retries a rejected declaration as unsigned metadata',async t=>{
 const legacy=await fixtureSite();t.after(()=>legacy.close());
 const env={ENABLED:'true',ORON_SITE_URL:legacy.url,ORON_ALLOW_HTTP_FIXTURE:'true',ORON_SCHEDULER_SECRET:SECRET,ORON_AUTOMATION_ID:'study'};
 assert.equal((await sendTick(readConfig(env))).status,401);
 assert.equal(legacy.seen.length,1);
 const compatible=readConfig({...env,ORON_SCHEDULER_PROTOCOL:'legacy'});
 assert.deepEqual(compatible.problems,[]);assert.equal(compatible.caller,undefined);
 assert.equal((await sendTick(compatible)).status,200);
 assert.equal(legacy.seen.length,2);
 assert.deepEqual(readConfig({...env,ORON_AUTOMATION_ID:SECRET}).problems,['ORON_AUTOMATION_ID has an invalid identifier format']);
});

test('student topic wake is opt-in and signs an empty POST for its own exact Site path',async()=>{
 const defaults=readConfig({ENABLED:'true',ORON_SITE_URL:'https://site.example',ORON_SCHEDULER_SECRET:SECRET});assert.equal(defaults.studentTopicWatchWorker,false);
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-student-path-'));
 const config=readConfig({ENABLED:'true',ORON_SITE_URL:'https://site.example',ORON_SCHEDULER_SECRET:SECRET,ORON_SITE_ACCESS_TOKEN:'private-site-token',ORON_AUTOMATION_ID:'student-watches',ORON_STUDENT_TOPIC_WATCH_WORKER:'true',ORON_STATE_FILE:join(dir,'state.json')});
 assert.deepEqual(config.problems,[]);assert.equal(config.studentTopicWatchWorker,true);
 let captured;const logs=[];const service=createService(config,{log:line=>logs.push(line),fetchImpl:async(url,init)=>{captured={url,init};return Response.json({ok:true,checked:2,changes:1,sent:1,failed:0,private:'must-not-log'});}});
 await service.start();await service.stop();const result=await service.studentTopicWatchOnce();
 assert.equal(result.accepted,true);assert.deepEqual(result.counts,{checked:2,changes:1,sent:1,failed:0});
 assert.equal(captured.url,'https://site.example'+STUDENT_TOPIC_WATCH_PATH);assert.equal(captured.init.method,'POST');assert.equal(captured.init.body,'');assert.equal(captured.init.redirect,'error');
 assert.equal(captured.init.headers['OAI-Sites-Authorization'],'Bearer private-site-token');
 const headers=captured.init.headers,caller=headers['x-oron-scheduler-caller'];
 const expected=createHmac('sha256',SECRET).update(`v2.${headers['x-oron-timestamp']}.${headers['x-oron-nonce']}.${STUDENT_TOPIC_WATCH_PATH}.${caller}`).digest('hex');
 assert.equal(headers.authorization,'Oron-HMAC-v2 '+expected);assert.deepEqual(JSON.parse(caller),{automationId:'student-watches'});
 assert.ok(logs.every(line=>!line.includes(SECRET)&&!line.includes('private-site-token')&&!line.includes('must-not-log')));
});

test('a held student topic wake does not block the ordinary tick and shutdown drains both lanes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-student-drain-'));
 const config={...readConfig({ENABLED:'true',ORON_SITE_URL:'https://fixture.example',ORON_SCHEDULER_SECRET:SECRET,ORON_STUDENT_TOPIC_WATCH_WORKER:'true'}),interval:60_000,stateFile:join(dir,'state.json')};
 let releaseTopic,releaseTick,topicStartedResolve,tickStartedResolve;
 const topicStarted=new Promise(resolve=>{topicStartedResolve=resolve;}),tickStarted=new Promise(resolve=>{tickStartedResolve=resolve;});
 const topicWait=new Promise(resolve=>{releaseTopic=()=>resolve(Response.json({ok:true,checked:1,changes:0,sent:0,failed:0}));});
 const tickWait=new Promise(resolve=>{releaseTick=()=>resolve(Response.json({ok:true,duplicate:false}));});
 const service=createService(config,{log:()=>{},fetchImpl:async(url)=>{
  if(url.endsWith(TICK_PATH)){tickStartedResolve();return await tickWait;}
  if(url.endsWith(STUDENT_TOPIC_WATCH_PATH)){topicStartedResolve();return await topicWait;}
  throw new Error('unexpected URL');
 }});
 await service.start();const tick=service.tickOnce(),topic=service.studentTopicWatchOnce();
 await Promise.all([tickStarted,topicStarted]);let stopped=false;const shutdown=service.stop().then(()=>{stopped=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(stopped,false);
 try{releaseTick();const tickResult=await tick;assert.equal(tickResult.accepted,true);assert.equal(stopped,false);}
 finally{releaseTopic();}
 const topicResult=await topic;await shutdown;assert.equal(topicResult.accepted,true);assert.equal(stopped,true);
});

test('student topic wake timeout is independent and the ordinary tick still completes',async t=>{
 const original=LIMITS.studentTopicWatchTimeoutMs;LIMITS.studentTopicWatchTimeoutMs=80;t.after(()=>{LIMITS.studentTopicWatchTimeoutMs=original;});
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-student-timeout-'));
 const config={...readConfig({ENABLED:'true',ORON_SITE_URL:'https://fixture.example',ORON_SCHEDULER_SECRET:SECRET,ORON_STUDENT_TOPIC_WATCH_WORKER:'true'}),interval:60_000,stateFile:join(dir,'state.json')};
 const service=createService(config,{log:()=>{},fetchImpl:async(url,init)=>{
  if(url.endsWith(TICK_PATH))return Response.json({ok:true});
  if(url.endsWith(STUDENT_TOPIC_WATCH_PATH))return await new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));
  throw new Error('unexpected URL');
 }});
 await service.start();const topic=service.studentTopicWatchOnce();
 const tick=await service.tickOnce();assert.equal(tick.accepted,true);
 const topicResult=await topic;assert.equal(topicResult.error,'timeout');assert.equal(topicResult.failure.category,'deadline');
 assert.equal(service.health().lastStatus,'ok');assert.equal(service.health().studentTopicWatchLastStatus,'failed:timeout');await service.stop();
});

test('student topic Retry-After bounds dates and seconds without changing the ordinary delay',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-student-retry-'));
 const config={...readConfig({ENABLED:'true',ORON_SITE_URL:'https://fixture.example',ORON_SCHEDULER_SECRET:SECRET,ORON_STUDENT_TOPIC_WATCH_WORKER:'true'}),interval:30_000,stateFile:join(dir,'state.json')};
 const now=Date.UTC(2026,10,28,12);
 let cancelled=false,status=503,retryAfter='120';
 const service=createService(config,{now:()=>now,log:()=>{},fetchImpl:async(url)=>{
  if(url.endsWith(TICK_PATH))return Response.json({ok:true});
  if(url.endsWith(STUDENT_TOPIC_WATCH_PATH))return new Response(new ReadableStream({cancel(){cancelled=true;}}),{status,headers:{'retry-after':retryAfter}});
  throw new Error('unexpected URL');
 }});
 t.after(async()=>{await service.stop();await rm(dir,{recursive:true,force:true});});
 await service.start();await service.tickOnce();
 for(const [code,header,expected] of [
  [503,'120',120_000],
  [429,new Date(now+95_000).toUTCString(),95_000],
  [503,new Date(now+3_600_000).toUTCString(),LIMITS.backoffMaxMs],
  [429,'3600',LIMITS.backoffMaxMs],
  [503,'15',15_000],
 ]){
  status=code;retryAfter=header;cancelled=false;
  const result=await service.studentTopicWatchOnce();
  const health=service.health();
  assert.equal(result.retryAfterMs,expected,header);
  assert.equal(health.studentTopicWatchNextDelayMs,Math.max(config.interval,expected),header);
  assert.equal(cancelled,true,header);
  assert.equal(health.nextDelayMs,config.interval,header);
  assert.equal(health.lastStatus,'ok',header);
  assert.equal(health.studentTopicWatchLastStatus,`failed:${code}`,header);
 }
});

test('student topic transport failures use a separate bounded exponential backoff',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'oron-sched-student-backoff-'));
 const config={...readConfig({ENABLED:'true',ORON_SITE_URL:'https://fixture.example',ORON_SCHEDULER_SECRET:SECRET,ORON_STUDENT_TOPIC_WATCH_WORKER:'true'}),interval:30_000,stateFile:join(dir,'state.json')};
 const service=createService(config,{log:()=>{},fetchImpl:async url=>{if(url.endsWith(TICK_PATH))return Response.json({ok:true});throw new TypeError('fixture network failure');}});
 await service.start();await service.tickOnce();await service.studentTopicWatchOnce();
 assert.equal(service.health().studentTopicWatchNextDelayMs,60_000);assert.equal(service.health().nextDelayMs,config.interval);
 await service.studentTopicWatchOnce();assert.equal(service.health().studentTopicWatchNextDelayMs,120_000);assert.equal(service.health().nextDelayMs,config.interval);
 for(let attempt=0;attempt<8;attempt++)await service.studentTopicWatchOnce();
 assert.equal(service.health().studentTopicWatchNextDelayMs,LIMITS.backoffMaxMs);assert.equal(service.health().nextDelayMs,config.interval);
 await service.stop();
});
