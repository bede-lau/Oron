// Vercel Queue wake-up candidate. Fake time, a disposable SQLite store and an intercepted queue and HTTP target only:
// nothing here reaches Vercel, Railway, a Site or a provider, and no result is evidence about a hosted queue.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {readFileSync,existsSync} from 'node:fs';
import {createHmac,randomBytes} from 'node:crypto';
import {env} from 'cloudflare:workers';
import {LIMITS,TICK_PATH,STUDENT_TOPIC_WATCH_PATH,WAKE_TOPIC,readSchedulerConfig,type SchedulerSql,type WakeMessage} from '../lib/host/scheduler/contract.ts';
import {createWakeupEngine,WakePublishError} from '../lib/host/scheduler/engine.ts';
import {wakeAdmin,wakeConsumer,wakeSweep,ADMIN_PATH} from '../lib/host/scheduler/http.ts';
import {verifySchedulerRequest} from '../lib/oron/scheduler-ingress.ts';
// Independent signers: the vendored Railway sender fixture (legacy form) and a plain HMAC written out here (both forms, any path).
import * as railway from './fixtures/scheduler-service/index.mjs';

const SECRET='s'.repeat(40),ORIGIN='https://oron.example.test',T0=1_800_000_000_000;
type Seen={at:number;url:string;path:string;body:string;verified:boolean;headers:Record<string,string>;redirect?:string};
type Item={message:WakeMessage;visibleAt:number;delaySeconds:number;done:boolean};
const CRON='c'.repeat(24);
type Reply=(seen:Seen)=>Response|Promise<Response>;
const ok=()=>Response.json({ok:true,duplicate:false});
const topicOk=()=>Response.json({ok:true,checked:2,changes:1,sent:1,failed:0});

function harness(t:{after:(fn:()=>void)=>void},settings:Record<string,string>={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 // `hooks.beforeWrite` runs between a caller's decision and the statement that carries it out: the place a crash or a concurrent stop lands.
 const hooks:{beforeWrite?:(sql:string,values:SQLInputValue[])=>Promise<void>|void;afterRead?:(sql:string,values:SQLInputValue[])=>Promise<void>|void}={};
 const prepare=(sql:string,values:SQLInputValue[]=[])=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>{const row=sqlite.prepare(sql).get(...values)||null;await hooks.afterRead?.(sql,values);return row;},run:async()=>{await hooks.beforeWrite?.(sql,values);return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 const sql={prepare} as unknown as SchedulerSql;
 const scope=env as unknown as Record<string,unknown>;
 scope.DB=sql;scope.SCHEDULER_SECRET=SECRET;
 const clock={t:T0};
 const queue={items:[] as Item[],fail:[] as Array<'rejected'|'lost_response'>,gate:null as Promise<void>|null};
 const publish=async(message:WakeMessage,options:{delaySeconds:number;retentionSeconds:number})=>{
  assert.ok(Number.isInteger(options.delaySeconds)&&options.delaySeconds>=0&&options.delaySeconds<=3600,'delay is whole seconds within one hour');
  const mode=queue.fail.shift();
  if(queue.gate)await queue.gate;
  if(mode==='rejected')throw new Error('queue unavailable');
  queue.items.push({message:structuredClone(message),visibleAt:clock.t+options.delaySeconds*1000,delaySeconds:options.delaySeconds,done:false});
  if(mode==='lost_response')throw new Error('response lost');
  return {messageId:'m'+queue.items.length};
 };
 const seen:Seen[]=[];
 const replies:{tick:Reply;topic:Reply}={tick:ok,topic:topicOk};
 const fetchImpl=(async(input:string|URL|Request,init?:RequestInit)=>{
  const url=new URL(String(input)),headers=Object.fromEntries(new Headers(init?.headers).entries());
  let verified=true;
  // Independent receipt: the Site's own verifier decides, with its skew, nonce and exact-path rules.
  try{await verifySchedulerRequest(new Headers(init?.headers),url.pathname,clock.t);}catch{verified=false;}
  const entry:Seen={at:clock.t,url:url.href,path:url.pathname,body:String(init?.body??''),verified,headers,redirect:init?.redirect};
  seen.push(entry);
  if(!verified)return Response.json({error:'Unauthorized'},{status:401});
  return (url.pathname===TICK_PATH?replies.tick:replies.topic)(entry);
 }) as typeof fetch;
 const config=(deploymentId='dpl_a')=>readSchedulerConfig({ORON_VERCEL_SCHEDULER:'queue',ORON_VERCEL_SCHEDULER_TARGET:ORIGIN,SCHEDULER_SECRET:SECRET,ORON_TICK_INTERVAL_MS:'15000',VERCEL_DEPLOYMENT_ID:deploymentId,VERCEL_ENV:'production',...settings});
 const logs:string[]=[];
 // A new engine per call: nothing is kept in memory between deliveries, exactly like separate function invocations.
 const deployment={id:'dpl_a'};
 const engine=(deploymentId=deployment.id)=>createWakeupEngine({sql,publish,config:config(deploymentId),fetchImpl,now:()=>clock.t,log:line=>logs.push(line)});
 let jitter=()=>0;
 /** Delivers visible messages in order until fake time reaches `until`. A handler that asks for redelivery gets it five seconds later. */
 async function run(until:number){
  for(;;){
   const next=queue.items.filter(item=>!item.done).sort((a,b)=>a.visibleAt-b.visibleAt)[0];
   if(!next||next.visibleAt>until)break;
   clock.t=Math.max(clock.t,next.visibleAt+jitter());next.done=true;
   try{await engine().handle(next.message);}catch(error){if(!(error instanceof WakePublishError))throw error;next.done=false;next.visibleAt=clock.t+5000;}
  }
  clock.t=Math.max(clock.t,until);
 }
 const ticks=()=>seen.filter(entry=>entry.path===TICK_PATH),topics=()=>seen.filter(entry=>entry.path===STUDENT_TOPIC_WATCH_PATH);
 const wakes=()=>queue.items.filter(item=>!item.message.kind),watchdogs=()=>queue.items.filter(item=>item.message.kind==='watchdog');
 const stored=<T,>(key:string)=>{const row=sqlite.prepare('SELECT value FROM keys WHERE key=?').get(key) as {value:string}|undefined;return row?JSON.parse(row.value) as T:null;};
 return {sqlite,sql,hooks,deployment,clock,queue,wakes,watchdogs,stored,seen,replies,engine,run,ticks,topics,logs,config,publish,fetchImpl,setJitter:(fn:()=>number)=>{jitter=fn;}};
}
const hmac=(timestamp:string,nonce:string,path:string,caller?:string)=>createHmac('sha256',SECRET).update((caller?'v2.':'')+timestamp+'.'+nonce+'.'+path+(caller?'.'+caller:'')).digest('hex');
const offsets=(entries:Seen[])=>entries.map(entry=>(entry.at-T0)/1000);

test('configuration is off by default and accepts only an exact https origin, a long secret and the Railway cadence bounds',()=>{
 const off=readSchedulerConfig({});
 assert.equal(off.enabled,false);assert.equal(off.adminEnabled,false);assert.ok(off.problems.length>=3);
 const base={ORON_VERCEL_SCHEDULER:'queue',ORON_VERCEL_SCHEDULER_TARGET:ORIGIN,SCHEDULER_SECRET:SECRET,VERCEL_ENV:'production',VERCEL_DEPLOYMENT_ID:'dpl_a'};
 assert.deepEqual(readSchedulerConfig(base).problems,[]);
 assert.equal(readSchedulerConfig(base).interval,60_000);assert.equal(readSchedulerConfig(base).adminEnabled,false);assert.equal(readSchedulerConfig(base).studentTopicWatchWorker,false);
 assert.equal(readSchedulerConfig({...base,ORON_TICK_INTERVAL_MS:'1'}).interval,15_000);
 assert.equal(readSchedulerConfig({...base,ORON_TICK_INTERVAL_MS:'99999999'}).interval,3_600_000);
 assert.equal(readSchedulerConfig({ORON_VERCEL_SCHEDULER_ADMIN:'true',ORON_VERCEL_SCHEDULER_TARGET:ORIGIN,SCHEDULER_SECRET:SECRET}).adminEnabled,false,'the admin flag alone enables nothing');
 for(const target of ['http://oron.example.test','https://oron.example.test/path','https://user:pw@oron.example.test','https://oron.example.test?x=1','https://ORON.example.test','not a url',''])
  assert.ok(readSchedulerConfig({...base,ORON_VERCEL_SCHEDULER_TARGET:target}).problems.length>0,target);
 assert.ok(readSchedulerConfig({...base,SCHEDULER_SECRET:'short'}).problems.some(problem=>/32/.test(problem)));
 assert.ok(readSchedulerConfig({...base,ORON_SCHEDULER_PROTOCOL:'v9'}).problems.length>0);
 assert.deepEqual(readSchedulerConfig({...base,ORON_AUTOMATION_ID:'evening-study'}).caller,{automationId:'evening-study'});
 assert.equal(readSchedulerConfig({...base,ORON_AUTOMATION_ID:'evening-study',ORON_SCHEDULER_PROTOCOL:'legacy'}).caller,undefined);
 assert.ok(readSchedulerConfig({...base,ORON_AUTOMATION_ID:'Bad Id'}).problems.length>0);
 assert.ok(readSchedulerConfig({...base,VERCEL_ENV:'preview'}).problems.length>0,'a preview deployment can never send or own the chain');
 assert.deepEqual(readSchedulerConfig({...base,VERCEL_ENV:'preview',ORON_VERCEL_SCHEDULER_ENV:'preview'}).problems,[],'unless a qualification run names that environment');
 assert.ok(readSchedulerConfig({...base,VERCEL_DEPLOYMENT_ID:''}).problems.length>0,'ownership needs a platform deployment ID');
 assert.equal(readSchedulerConfig(base).watchdogInterval,300_000);
 assert.equal(readSchedulerConfig({...base,ORON_VERCEL_SCHEDULER_WATCHDOG_MS:'5'}).watchdogInterval,60_000);
 assert.equal(readSchedulerConfig({...base,CRON_SECRET:'short'}).cronSecret,'','a short cron secret enables nothing');
 assert.equal(readSchedulerConfig({...base,CRON_SECRET:CRON}).cronSecret,CRON);
});

test('15 second cadence holds for ten minutes on a fixed grid, with late deliveries and slow requests adding no drift',async t=>{
 const h=harness(t);let n=0;
 h.setJitter(()=>[120,900,40,650,0,300][n++%6]);
 h.replies.tick=()=>{h.clock.t+=400;return ok();};
 assert.deepEqual(await h.engine().start(),{ok:true,generation:1,published:true,watchdogPublished:true,draining:[]});
 await h.run(T0+602_000);
 const at=offsets(h.ticks());
 assert.equal(at.length,40,'one tick per 15 second slot');
 // Queue delays are whole seconds, so a wake becomes visible up to one second after its grid point; the injected delivery lag adds up to 0.9s. Neither accumulates.
 const late=at.map((value,index)=>value-(index+1)*15);
 late.forEach((value,index)=>assert.ok(value>=0&&value<1.9,`slot ${index+1} started ${value}s after its grid point`));
 t.diagnostic('lateness per slot (s): '+late.map(value=>value.toFixed(2)).join(' '));
 assert.ok(h.ticks().every(entry=>entry.verified&&entry.body==='{}'&&entry.url===ORIGIN+TICK_PATH&&entry.redirect==='error'));
 assert.ok(h.wakes().every(item=>item.delaySeconds<=15&&item.message.dueAt===T0+item.message.seq*15_000),'every wake is due on the grid');
 assert.equal(h.wakes().length,41,'one publish per wake');
 assert.equal(h.watchdogs().length,3,'the watchdog ran at 5 and 10 minutes and republished nothing else');assert.equal(h.topics().length,0,'the student lane is off by default');
 const health=await h.engine().health();
 assert.equal(health.ticks,40);assert.equal(health.lastStatus,'ok');assert.equal(health.failures,0);assert.equal(health.stalled,false);assert.equal(health.wakes,40);
});

test('the one hour bound publishes one hour delays and a wake that arrives several intervals late skips ahead without a burst',async t=>{
 const hour=harness(t,{ORON_TICK_INTERVAL_MS:'3600000'});
 await hour.engine().start();
 assert.equal(hour.queue.items[0].delaySeconds,3600);
 await hour.run(T0+3*3_600_000);
 assert.deepEqual(offsets(hour.ticks()),[3600,7200,10800]);
 const late=harness(t);
 await late.engine().start();
 late.clock.t=T0+100_000;
 await late.run(T0+100_000);
 assert.deepEqual(offsets(late.ticks()),[100],'one tick, not six');
 assert.equal(late.wakes()[1].message.dueAt,T0+105_000,'the successor returns to the original grid');
});

test('duplicate and concurrent deliveries of one wake send one tick and keep one sender per slot',async t=>{
 const h=harness(t);
 await h.engine().start();
 h.clock.t=T0+15_000;
 const first=h.queue.items[0];first.done=true;
 const outcomes=await Promise.all([h.engine().handle(first.message),h.engine().handle(first.message),h.engine().handle(structuredClone(first.message))]);
 assert.deepEqual(outcomes.map(outcome=>outcome.kind).sort(),['processed','resumed','resumed']);
 assert.equal(h.ticks().length,1);
 assert.deepEqual((await h.engine().handle(first.message)).lanes,[{lane:'tick',action:'already_run'}]);
 await h.run(T0+120_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,45,60,75,90,105,120],'duplicate successors never add a tick');
 assert.deepEqual(await h.engine().handle(first.message),{kind:'stale',reason:'superseded'});
 assert.equal(h.ticks().length,8);
});

test('a publish whose response is lost, or that the queue rejects, is retried from the outbox without a missed or doubled slot',async t=>{
 const h=harness(t);
 await h.engine().start();
 h.queue.fail.push('lost_response','lost_response');
 h.clock.t=T0+15_000;
 const first=h.queue.items[0];first.done=true;
 await assert.rejects(h.engine().handle(first.message),WakePublishError);
 assert.equal(h.ticks().length,1,'the tick still ran before the redelivery was requested');
 assert.equal((await h.engine().health()).nextWakePublished,false);
 assert.equal(h.wakes().filter(item=>item.message.seq===2).length,2,'both attempts reached the queue');
 h.clock.t=T0+20_000;
 const again=await h.engine().handle(first.message);
 assert.equal(again.kind,'resumed');assert.deepEqual(again.lanes,[{lane:'tick',action:'already_run'}]);
 assert.equal(h.wakes().filter(item=>item.message.seq===2).length,3);
 h.queue.fail.push('rejected','rejected');
 await h.run(T0+30_000);
 assert.deepEqual(offsets(h.ticks()),[15,30]);
 await h.run(T0+120_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,45,60,75,90,105,120]);
 assert.ok(h.logs.some(line=>line.includes('vercel_wake_publish_failed')));
});

test('a crash mid-request is never resent: the slot is recorded as interrupted and the chain carries on',async t=>{
 const h=harness(t);
 const original=LIMITS.requestTimeoutMs;LIMITS.requestTimeoutMs=50;t.after(()=>{LIMITS.requestTimeoutMs=original;});
 await h.engine().start();
 // The invocation dies while the request is open: its promise never settles and nothing it held in memory survives.
 h.replies.tick=()=>new Promise<Response>(()=>{});
 h.clock.t=T0+15_000;
 const first=h.queue.items[0];first.done=true;
 void h.engine().handle(first.message);
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(h.ticks().length,1);assert.equal((await h.engine().health()).tickInFlight,true);
 h.replies.tick=ok;
 // The queue redelivers the unacknowledged wake to a fresh instance while the lease is still held.
 h.clock.t=T0+16_000;
 const redelivered=await h.engine().handle(first.message);
 assert.equal(redelivered.kind,'resumed');assert.deepEqual(redelivered.lanes,[{lane:'tick',action:'in_flight'}]);
 assert.equal(h.ticks().length,1,'the uncertain request is not repeated');
 await h.run(T0+30_000);
 assert.equal(h.ticks().length,1,'the lease still fences the lane one slot later');
 await h.run(T0+45_000);
 assert.deepEqual(offsets(h.ticks()),[15,45],'the lane resumes once the lease and its failure delay have passed');
 const health=await h.engine().health();
 assert.equal(health.ticks,2);assert.equal(health.lastStatus,'ok');assert.equal(health.failures,0);
 assert.equal(h.stored<{runs:number}>('vercel-scheduler:lane:tick')!.runs,2,'the interrupted attempt is counted');
});

test('manual repair: a lost wake or a start that never published is reported as stalled and repaired by republishing the recorded wake',async t=>{
 const h=harness(t);
 h.queue.fail.push('rejected','rejected');
 const first=await h.engine().start();
 assert.deepEqual([first.ok,first.ok&&first.published,first.ok&&first.watchdogPublished],[true,false,true]);
 assert.equal((await h.engine().health()).stalled,true);
 assert.deepEqual(await h.engine().repair(),{ok:true,republished:true,watchdogRepublished:false});
 await h.run(T0+45_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,45]);
 assert.deepEqual(await h.engine().repair(),{ok:true,republished:false,reason:'healthy',watchdogRepublished:false});
 // The queue loses the pending wake (expired, or its deployment's deliveries stopped).
 h.queue.items.filter(item=>!item.done).forEach(item=>{item.done=true;});
 await h.run(T0+120_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,45]);
 assert.equal((await h.engine().health()).stalled,false,'inside the grace window a late wake is not yet a stall');
 await h.run(T0+121_000);
 assert.equal((await h.engine().health()).stalled,true);
 assert.deepEqual(await h.engine().repair(),{ok:true,republished:true,watchdogRepublished:false});
 assert.deepEqual(await h.engine().repair(),{ok:true,republished:false,reason:'healthy',watchdogRepublished:false},'a second repair inside the grace window publishes nothing');
 await h.run(T0+180_000);
 assert.deepEqual(offsets(h.ticks()).slice(3),[121,135,150,165,180],'one catch-up tick, then the original grid');
 const health=await h.engine().health();
 assert.equal(health.repairs,1);assert.equal(health.stalled,false);
});

test('concurrent starts: one wins and the rest are refused; later generations make every earlier or foreign message stale',async t=>{
 const h=harness(t);
 const started=await Promise.all([h.engine().start(),h.engine().start(),h.engine('dpl_b').start()]);
 assert.equal(started.filter(result=>result.ok).length,1,'one start installs the generation');
 assert.ok(started.filter(result=>!result.ok).every(result=>!result.ok&&['moved','active_elsewhere'].includes(result.reason)),'the others change nothing');
 const first=h.stored<{generation:number;deploymentId:string}>('vercel-scheduler:control')!;
 assert.equal(first.generation,1);
 const other=first.deploymentId==='dpl_a'?'dpl_b':'dpl_a';
 const refused=await h.engine(other).start();
 assert.equal(!refused.ok&&refused.reason,'active_elsewhere','start never takes an active chain from another deployment');
 const promoted=await h.engine(other).promote({expectedGeneration:1});
 assert.equal(promoted.ok&&promoted.generation,2);
 const restarted=await h.engine(other).start();
 assert.equal(restarted.ok&&restarted.generation,3,'the owner may restart its own chain');
 assert.equal(h.wakes().length,3);
 const control=h.stored<{generation:number;deploymentId:string}>('vercel-scheduler:control')!;
 assert.deepEqual([control.generation,control.deploymentId],[3,other]);
 assert.deepEqual((h.sqlite.prepare("SELECT key FROM keys WHERE key LIKE 'vercel-scheduler:chain:%' ORDER BY key").all() as {key:string}[]).map(row=>row.key),['vercel-scheduler:chain:3:wake','vercel-scheduler:chain:3:watchdog'],'only the live generation keeps chain rows');
 h.clock.t=T0+15_000;
 const outcomes=[];
 for(const item of [...h.wakes()]){item.done=true;outcomes.push(await h.engine(other).handle(item.message));}
 assert.equal(outcomes.filter(outcome=>outcome.kind==='processed').length,1);
 assert.equal(outcomes.filter(outcome=>outcome.kind==='stale'&&outcome.reason==='generation').length,2);
 assert.equal(h.ticks().length,1);
 const live=h.wakes()[h.wakes().length-1];
 assert.deepEqual(await h.engine(first.deploymentId).handle(live.message),{kind:'stale',reason:'deployment'});
 assert.deepEqual(await h.engine(first.deploymentId).repair(),{ok:true,republished:false,watchdogRepublished:false,reason:'deployment'});
 assert.equal(h.wakes().length,4,'stale messages publish nothing');
});

test('stale messages: stopped, forged, malformed and superseded wakes are acknowledged without a request or a successor',async t=>{
 const h=harness(t);
 await h.engine().start();
 await h.run(T0+30_000);
 const pending=h.wakes().find(item=>!item.done)!;
 for(const forged of [{...pending.message,token:'guess'},{...pending.message,generation:2},{...pending.message,seq:99},{v:1},null,'text',{...pending.message,v:2}]){
  const outcome=await h.engine().handle(forged);
  assert.equal(outcome.kind,'stale');
 }
 assert.deepEqual(await h.engine().stop(),{ok:true,generation:2,draining:[]});
 await h.run(T0+300_000);
 assert.deepEqual(offsets(h.ticks()),[15,30],'nothing is sent after stop');
 assert.equal(h.queue.items.filter(item=>!item.done).length,0,'the chain ends within one interval');
 const health=await h.engine().health();
 assert.equal(health.status,'stopped');assert.equal(health.stalled,false);
 assert.deepEqual(await h.engine().repair(),{ok:true,republished:false,watchdogRepublished:false,reason:'not_active'});
 const restarted=await h.engine().start();
 assert.equal(restarted.ok&&restarted.generation,3);
 await h.run(T0+330_000);
 assert.deepEqual(offsets(h.ticks()).slice(2),[315,330]);
 const disabled=createWakeupEngine({sql:h.sql,publish:h.publish,config:readSchedulerConfig({}),fetchImpl:h.fetchImpl,now:()=>h.clock.t});
 assert.deepEqual(await disabled.handle(h.queue.items.find(item=>!item.done)!.message),{kind:'disabled'});
 assert.equal((await disabled.start()).ok,false);
});

test('a 503 freeze with Retry-After stops tick requests for the whole window while wakes continue, then resumes',async t=>{
 const h=harness(t);
 await h.engine().start();
 h.replies.tick=entry=>entry.at<T0+30_000?ok():entry.at<T0+200_000?new Response('frozen',{status:503,headers:{'retry-after':'120'}}):ok();
 await h.run(T0+300_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,150,270,285,300],'503 at 30s and 150s each freeze the lane for 120 seconds');
 assert.equal(h.wakes().filter(item=>item.done).length,20,'the pacemaker kept its 15 second cadence through the freeze');
 assert.equal((await h.engine().health()).lastStatus,'ok');
 const mid=harness(t);
 await mid.engine().start();
 mid.replies.tick=()=>new Response('frozen',{status:503,headers:{'retry-after':'120'}});
 await mid.run(T0+60_000);
 const frozen=await mid.engine().health();
 assert.equal(frozen.lastStatus,'failed:503');assert.equal(frozen.failures,1);assert.equal(frozen.lastHttpStatus,503);assert.equal(frozen.nextDelayMs,75_000);
});

test('failures without a retry window double the delay up to the cap, and a degraded tick with a body window waits exactly that long',async t=>{
 const h=harness(t);
 await h.engine().start();
 h.replies.tick=()=>new Response('nope',{status:500});
 await h.run(T0+3_600_000);
 const gaps=offsets(h.ticks()).map((value,index,all)=>index?value-all[index-1]:value);
 assert.deepEqual(gaps.slice(0,7),[15,30,60,120,240,480,600]);
 assert.ok(gaps.slice(7).every(gap=>gap===600));
 assert.equal((await h.engine().health()).lastStatus,'failed:500');
 const d=harness(t);
 await d.engine().start();
 let first=true;
 d.replies.tick=()=>{if(!first)return ok();first=false;return Response.json({ok:true,degraded:{segment:'goals',category:'database_overload',retryAfterMs:45_000}});};
 await d.run(T0+15_000);
 assert.equal((await d.engine().health()).lastStatus,'degraded:database_overload');
 await d.run(T0+90_000);
 assert.deepEqual(offsets(d.ticks()),[15,60,75,90]);
});

test('the student topic watch lane is separately signed and keeps its cadence, timeout and backoff while the tick is slow or frozen',async t=>{
 const h=harness(t,{ORON_STUDENT_TOPIC_WATCH_WORKER:'true'});
 await h.engine().start();
 let release:(response:Response)=>void=()=>{};
 h.replies.tick=()=>new Promise<Response>(resolve=>{release=resolve;});
 const open:Promise<unknown>[]=[];
 for(let slot=1;slot<=4;slot++){
  h.clock.t=T0+slot*15_000;
  const item=h.wakes().find(candidate=>!candidate.done)!;item.done=true;
  open.push(h.engine().handle(item.message));
  await new Promise(resolve=>setTimeout(resolve,15));
 }
 assert.deepEqual(offsets(h.topics()),[15,30,45,60],'the student lane ran in every slot');
 assert.deepEqual(offsets(h.ticks()),[15],'the tick lane is one open request');
 assert.ok(h.topics().every(entry=>entry.verified&&entry.body===''&&entry.url===ORIGIN+STUDENT_TOPIC_WATCH_PATH));
 release(ok());await Promise.all(open);
 h.replies.tick=ok;
 h.replies.topic=entry=>entry.at<T0+100_000?new Response('',{status:503,headers:{'retry-after':'60'}}):topicOk();
 await h.run(T0+180_000);
 assert.deepEqual(offsets(h.topics()).slice(4),[75,135,150,165,180],'the student lane honours its own Retry-After');
 assert.deepEqual(offsets(h.ticks()).slice(1),[75,90,105,120,135,150,165,180],'the tick lane is unaffected');
 const health=await h.engine().health();
 assert.equal(health.studentTopicWatchWorker,true);assert.equal(health.studentTopicWatchLastStatus,'ok');assert.deepEqual(health.studentTopicWatchLastCounts,{checked:2,changes:1,sent:1,failed:0});
 assert.equal(health.studentTopicWatchRuns,9);assert.equal(health.ticks,9);
 h.replies.topic=()=>Response.json({ok:true,checked:-1,changes:0,sent:0,failed:0});
 await h.run(T0+195_000);
 assert.equal((await h.engine().health()).studentTopicWatchLastStatus,'failed:200','a malformed count body is a failure, as on Railway');
});

test('a request that exceeds its timeout is abandoned and recorded as a deadline failure',async t=>{
 const h=harness(t);
 const original=LIMITS.requestTimeoutMs;LIMITS.requestTimeoutMs=40;t.after(()=>{LIMITS.requestTimeoutMs=original;});
 await h.engine().start();
 const inner=h.fetchImpl;
 const hanging=((input:string|URL|Request,init?:RequestInit)=>{void inner(input,init);return new Promise<Response>((_,reject)=>init!.signal!.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));}) as typeof fetch;
 const engine=createWakeupEngine({sql:h.sql,publish:h.publish,config:h.config(),fetchImpl:hanging,now:()=>h.clock.t,log:()=>{}});
 h.clock.t=T0+15_000;
 const outcome=await engine.handle(h.queue.items[0].message);
 assert.deepEqual(outcome.lanes,[{lane:'tick',action:'sent',status:'failed:timeout'}]);
 const health=await h.engine().health();
 assert.equal(health.lastStatus,'failed:timeout');assert.deepEqual(health.lastFailure,{phase:'request',category:'deadline'});assert.equal(health.nextDelayMs,30_000);
});

test('independent signed receipt: the Site verifier accepts each request once, in legacy and v2 form, and the Railway signer agrees byte for byte',async t=>{
 const legacy=harness(t);
 await legacy.engine().start();await legacy.run(T0+30_000);
 for(const entry of legacy.ticks()){
  assert.equal(entry.verified,true);
  assert.equal(entry.headers.authorization,'Oron-HMAC '+railway.signTick(SECRET,{timestamp:entry.headers['x-oron-timestamp'],nonce:entry.headers['x-oron-nonce']}));
  assert.equal(entry.headers.authorization,'Oron-HMAC '+hmac(entry.headers['x-oron-timestamp'],entry.headers['x-oron-nonce'],TICK_PATH));
  assert.equal(entry.headers['x-oron-scheduler-caller'],undefined);assert.equal(entry.headers['oai-sites-authorization'],undefined);
  await assert.rejects(verifySchedulerRequest(new Headers(entry.headers),TICK_PATH,legacy.clock.t),'a replayed nonce is refused');
  await assert.rejects(verifySchedulerRequest(new Headers({...entry.headers,'x-oron-nonce':'ab'.repeat(16)}),STUDENT_TOPIC_WATCH_PATH,legacy.clock.t),'a tick signature does not open another path');
 }
 assert.equal(new Set(legacy.ticks().map(entry=>entry.headers['x-oron-nonce'])).size,2);
 const v2=harness(t,{ORON_AUTOMATION_ID:'evening-study',ORON_STUDENT_TOPIC_WATCH_WORKER:'true',ORON_SITE_ACCESS_TOKEN:'fixture-access-token'});
 await v2.engine().start();await v2.run(T0+15_000);
 assert.equal(v2.seen.length,2);
 for(const entry of v2.seen){
  assert.equal(entry.verified,true);
  const caller=entry.headers['x-oron-scheduler-caller'];
  assert.equal(caller,'{"automationId":"evening-study"}');
  assert.equal(entry.headers.authorization,'Oron-HMAC-v2 '+hmac(entry.headers['x-oron-timestamp'],entry.headers['x-oron-nonce'],entry.path,caller));
  assert.equal(entry.headers['oai-sites-authorization'],'Bearer fixture-access-token');
  assert.equal(new URL(entry.url).origin,ORIGIN,'the signature and access token go to the configured origin only');
 }
 const wrong=harness(t,{SCHEDULER_SECRET:'x'.repeat(40)});
 await wrong.engine().start();await wrong.run(T0+15_000);
 assert.equal(wrong.ticks()[0].verified,false);assert.equal((await wrong.engine().health()).lastStatus,'failed:401');
});

test('health is durable: a fresh instance reads the last result, the cadence position and the owner from the store alone',async t=>{
 const h=harness(t);
 const never=await h.engine().health();
 assert.equal(never.status,'never');assert.equal(never.lastStatus,'never');assert.equal(never.ticks,0);assert.equal(never.stalled,false);
 await h.engine().start();await h.run(T0+47_000);
 const health=await h.engine().health();
 assert.deepEqual({status:health.status,generation:health.generation,owner:health.ownerDeployment,interval:health.interval,wakes:health.wakes,lastWakeAt:health.lastWakeAt,nextWakeAt:health.nextWakeAt,published:health.nextWakePublished,ticks:health.ticks,lastTickAt:health.lastTickAt,lastStatus:health.lastStatus,lastHttpStatus:health.lastHttpStatus,nextDelayMs:health.nextDelayMs},
  {status:'active',generation:1,owner:true,interval:15_000,wakes:3,lastWakeAt:T0+45_000,nextWakeAt:T0+60_000,published:true,ticks:3,lastTickAt:T0+45_000,lastStatus:'ok',lastHttpStatus:200,nextDelayMs:15_000});
 assert.equal((await h.engine('dpl_other').health()).ownerDeployment,false);
 const text=JSON.stringify(health);
 assert.ok(!text.includes(SECRET)&&!/token|nonce|authorization/i.test(text),'health carries no credential or request material');
 assert.ok(h.logs.every(line=>!line.includes(SECRET)));
});

test('the consumer and admin entries answer 404 by default; the admin entry needs its flag and a signature for the exact action path',async t=>{
 const h=harness(t);
 const scope=env as unknown as Record<string,unknown>;
 const names=['ORON_VERCEL_SCHEDULER','ORON_VERCEL_SCHEDULER_ADMIN','ORON_VERCEL_SCHEDULER_TARGET','ORON_TICK_INTERVAL_MS'];
 t.after(()=>{for(const name of names)delete scope[name];});
 const overrides={publish:h.publish,fetchImpl:h.fetchImpl,now:()=>h.clock.t,log:()=>{},deploymentId:'dpl_a',vercelEnv:'production',productionHost:new URL(ORIGIN).host};
 const deliver=async(request:Request,handle:(message:unknown)=>Promise<unknown>)=>Response.json(await handle(await request.json()));
 const signed=(action:string,method:string,signedPath=ADMIN_PATH+action)=>{const timestamp=String(Math.floor(h.clock.t/1000)),nonce=randomBytes(16).toString('hex');return new Request(ORIGIN+ADMIN_PATH+action,{method,headers:{'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+hmac(timestamp,nonce,signedPath)}});};
 const wake=()=>new Request(ORIGIN+'/api/queues/oron-wakeup',{method:'POST',body:JSON.stringify(h.queue.items[0]?.message??{})});
 assert.equal((await wakeConsumer(wake(),{...overrides,deliver})).status,404);
 assert.equal((await wakeAdmin(signed('start','POST'),'start',overrides)).status,404);
 Object.assign(scope,{ORON_VERCEL_SCHEDULER:'queue',ORON_VERCEL_SCHEDULER_TARGET:ORIGIN,ORON_TICK_INTERVAL_MS:'15000'});
 assert.equal((await wakeAdmin(signed('start','POST'),'start',overrides)).status,404,'the consumer flag does not open the admin entry');
 scope.ORON_VERCEL_SCHEDULER_ADMIN='true';
 assert.equal((await wakeAdmin(new Request(ORIGIN+ADMIN_PATH+'start',{method:'POST'}),'start',overrides)).status,401);
 assert.equal((await wakeAdmin(signed('start','POST',ADMIN_PATH+'stop'),'start',overrides)).status,401,'a stop signature does not start');
 assert.equal((await wakeAdmin(signed('start','POST',TICK_PATH),'start',overrides)).status,401,'a tick signature is not an admin signature');
 assert.equal((await wakeAdmin(signed('start','GET'),'start',overrides)).status,404);
 assert.equal((await wakeAdmin(signed('other','POST'),'other',overrides)).status,404);
 assert.equal(h.queue.items.length,0);
 const request=signed('start','POST');
 const started=await wakeAdmin(request,'start',overrides);
 assert.equal(started.status,200);assert.deepEqual(await started.json(),{ok:true,generation:1,published:true,watchdogPublished:true,draining:[]});
 assert.equal((await wakeAdmin(new Request(request.url,{method:'POST',headers:request.headers}),'start',overrides)).status,401,'a replayed admin request is refused');
 h.clock.t=T0+15_000;
 const delivered=await wakeConsumer(wake(),{...overrides,deliver});
 assert.equal(delivered.status,200);assert.equal((await delivered.json() as {kind:string}).kind,'processed');assert.equal(h.ticks().length,1);
 const health=await wakeAdmin(signed('health','GET'),'health',overrides);
 assert.equal(health.status,200);assert.equal((await health.json() as {ticks:number}).ticks,1);
 assert.equal((await wakeAdmin(signed('repair','POST'),'repair',overrides)).status,200);
 const recovered=await wakeAdmin(signed('recover','POST'),'recover',{...overrides,deploymentId:'dpl_new'});
 assert.deepEqual(await recovered.json(),{ok:true,action:'none',reason:'deployment'},'a signed recover on another deployment never takes over');
 assert.equal((await wakeAdmin(signed('stop','POST'),'stop',overrides)).status,200);
 scope.SCHEDULER_SECRET='';
 assert.equal((await wakeConsumer(wake(),{...overrides,deliver})).status,404,'an invalid setting closes the consumer');
 const callback=()=>new Request(ORIGIN+'/api/queues/oron-wakeup',{method:'POST',headers:{'ce-type':'com.vercel.queue.v2beta'},body:JSON.stringify(h.queue.items[0].message)});
 assert.equal((await wakeConsumer(callback(),{...overrides,deliver})).status,404,'a queue-shaped request off Vercel is still not found');
 const drained=await wakeConsumer(callback(),{...overrides,deliver,onVercel:true});
 assert.equal(drained.status,200);assert.deepEqual(await drained.json(),{kind:'disabled'},'on Vercel a switched-off consumer acknowledges the wake so it is not redelivered');
 assert.equal(h.ticks().length,1);
});

test('the trigger fragment names the consumer route and the wake topic, and only the adapter imports the queue SDK',()=>{
 const fragment=JSON.parse(readFileSync(new URL('../lib/host/scheduler/vercel-functions.json',import.meta.url),'utf8'));
 const [[route,settings]]=Object.entries(fragment.functions) as [string,{maxDuration:number;experimentalTriggers:Array<Record<string,unknown>>}][];
 assert.ok(existsSync(new URL('../'+route,import.meta.url)));
 assert.deepEqual(settings.experimentalTriggers,[{type:'queue/v2beta',topic:WAKE_TOPIC,retryAfterSeconds:5}]);
 assert.equal(settings.maxDuration,300);
 const crons=fragment.crons as Array<{path:string;schedule:string}>;
 assert.equal(crons.length,24,'one daily job per hour slot, the finest schedule Hobby accepts');
 crons.forEach((cron,hour)=>{assert.equal(cron.path,`/api/scheduler/vercel-wakeup/sweep/${String(hour).padStart(2,'0')}`);assert.equal(cron.schedule,`0 ${hour} * * *`);});
 assert.ok(existsSync(new URL('../app/api/scheduler/vercel-wakeup/sweep/[slot]/route.ts',import.meta.url)));
 for(const file of ['contract.ts','engine.ts','sender.ts','http.ts'])assert.ok(!/from '@vercel\/queue'|import\('@vercel\/queue'\)/.test(readFileSync(new URL('../lib/host/scheduler/'+file,import.meta.url),'utf8')),file);
});

const settle=()=>new Promise(resolve=>setTimeout(resolve,15));
const FENCED_INSERT='INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT';

test('a start killed after its control commit is rebuilt from the control row by repair, by recovery and by the other chain',async t=>{
 const h=harness(t);
 h.hooks.beforeWrite=sql=>{if(sql.startsWith(FENCED_INSERT))throw new Error('killed');};
 await assert.rejects(h.engine().start(),/killed/);
 h.hooks.beforeWrite=undefined;
 assert.equal(h.stored<{generation:number}>('vercel-scheduler:control')!.generation,1,'the generation is committed');
 assert.equal(h.stored('vercel-scheduler:chain:1:wake'),null);assert.equal(h.queue.items.length,0);
 const dead=await h.engine().health();
 assert.equal(dead.status,'active');assert.equal(dead.stalled,true);assert.equal(dead.watchdogStalled,true);
 assert.deepEqual(await h.engine().repair(),{ok:true,republished:true,watchdogRepublished:true});
 await h.run(T0+45_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,45],'the rebuilt chain starts on the grid the control row fixed');
 assert.equal((await h.engine().health()).stalled,false);

 const later=harness(t);
 later.hooks.beforeWrite=sql=>{if(sql.startsWith(FENCED_INSERT))throw new Error('killed');};
 await assert.rejects(later.engine().start(),/killed/);
 later.hooks.beforeWrite=undefined;
 later.clock.t=T0+40_000;
 assert.deepEqual(await later.engine().recover(),{ok:true,action:'repaired'});
 await later.run(T0+60_000);
 assert.deepEqual(offsets(later.ticks()),[40,45,60],'one catch-up tick, then the grid');

 // Killed one write later: the pacemaker exists and was published, the watchdog row was never written.
 const half=harness(t,{ORON_VERCEL_SCHEDULER_WATCHDOG_MS:'60000'});
 let inserts=0;
 half.hooks.beforeWrite=sql=>{if(sql.startsWith(FENCED_INSERT)&&++inserts===2)throw new Error('killed');};
 await assert.rejects(half.engine().start(),/killed/);
 half.hooks.beforeWrite=undefined;
 assert.equal(half.wakes().length,1);assert.equal(half.watchdogs().length,0);assert.equal((await half.engine().health()).watchdogStalled,true);
 await half.run(T0+60_000);
 assert.deepEqual(offsets(half.ticks()),[15,30,45,60]);
 assert.equal(half.watchdogs().length,2,'the pacemaker rebuilt and published the watchdog on its supervision turn, and that watchdog ran and published its successor');
 assert.equal((await half.engine().health()).watchdogStalled,false);
});

test('concurrent starts, repairs, recoveries and promotions converge on one live generation with one pending wake and one tick per slot',async t=>{
 const h=harness(t);
 const results=await Promise.all([h.engine().start(),h.engine().repair(),h.engine().start(),h.engine().recover(),h.engine('dpl_b').recover(),h.engine().repair(),
  h.engine('dpl_b').promote({expectedGeneration:1}),h.engine('dpl_c').promote({expectedGeneration:1}),h.engine('dpl_b').recover()]);
 assert.ok(results.filter(result=>!result.ok).every(result=>'reason' in result&&['moved','never_started'].includes(String(result.reason))),'every refusal is a lost race, never an error');
 const control=h.stored<{generation:number;deploymentId:string;token:string;status:string}>('vercel-scheduler:control')!;
 assert.equal(control.status,'active');assert.ok(control.generation<=2,'at most one promotion applied to generation 1');
 h.deployment.id=control.deploymentId;
 const live=()=>h.wakes().filter(item=>!item.done&&item.message.generation===control.generation&&item.message.token===control.token);
 assert.ok(live().length>=1,'the live generation has a published wake');
 assert.equal((await h.engine().health()).stalled,false);
 await h.run(T0+60_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,45,60]);
 assert.equal(live().length,1);
 assert.equal((h.sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE key LIKE 'vercel-scheduler:chain:%'").get() as {n:number}).n,2);
});

for(const change of ['stop','takeover'] as const){
 test(`a wake that is still publishing when a ${change} lands never dispatches afterwards`,async t=>{
  const h=harness(t);
  await h.engine().start();
  h.clock.t=T0+15_000;
  const first=h.wakes()[0];first.done=true;
  let open:()=>void=()=>{};
  h.queue.gate=new Promise<void>(resolve=>{open=resolve;});
  const pending=h.engine().handle(first.message);
  await settle();
  assert.equal(h.stored<{seq:number}>('vercel-scheduler:chain:1:wake')!.seq,1,'the wake holds its claim and is waiting on the queue');
  h.queue.gate=null;
  if(change==='stop')await h.engine().stop();else await h.engine('dpl_b').promote({expectedGeneration:1});
  open();
  const outcome=await pending;
  assert.deepEqual(outcome.lanes,[{lane:'tick',action:'superseded'}]);
  assert.equal(h.ticks().length,0,'nothing was sent');
  assert.equal(h.stored('vercel-scheduler:lane:tick'),null,'no lane claim was written');
  const orphan=h.wakes().find(item=>item.message.generation===1&&item.message.seq===2)!;orphan.done=true;
  assert.deepEqual(await h.engine().handle(orphan.message),{kind:'stale',reason:'generation'},'the successor it published is inert');
  if(change==='takeover'){
   h.deployment.id='dpl_b';
   await h.run(T0+45_000);
   assert.deepEqual(offsets(h.ticks()),[30,45],'only the new owner sends, from its own grid');
  }else{
   await h.run(T0+120_000);
   assert.equal(h.ticks().length,0);
  }
 });

 test(`a ${change} that lands between a wake's decision and its write is refused by the statement itself, for the chain claim and for lane admission`,async t=>{
  for(const target of ['vercel-scheduler:chain:1:wake','vercel-scheduler:lane:tick']){
   const h=harness(t);
   await h.engine().start();
   h.clock.t=T0+15_000;
   const first=h.wakes()[0];first.done=true;
   let fired=false;
   // The wake has read the control row and built its statement; ownership changes just before the statement runs.
   h.hooks.beforeWrite=async(_sql,values)=>{
    if(fired||!values.includes(target))return;
    fired=true;
    if(change==='stop')await h.engine().stop();else await h.engine('dpl_b').promote({expectedGeneration:1});
   };
   const outcome=await h.engine().handle(first.message);
   assert.equal(fired,true);
   if(target.includes(':chain:')){
    assert.deepEqual(outcome,{kind:'stale',reason:'superseded'});
    assert.equal(h.wakes().filter(item=>item.message.generation===1).length,1,'no successor was published');
   }else assert.deepEqual(outcome.lanes,[{lane:'tick',action:'superseded'}]);
   assert.equal(h.ticks().length,0,target);
   assert.equal(h.stored('vercel-scheduler:lane:tick'),null);
  }
 });
}

test('stop and takeover report the request already admitted, the new owner waits for it, and its result is kept',async t=>{
 const h=harness(t);
 await h.engine().start();
 let release:(response:Response)=>void=()=>{};
 h.replies.tick=()=>new Promise<Response>(resolve=>{release=resolve;});
 h.clock.t=T0+15_000;
 const first=h.wakes()[0];first.done=true;
 const open=h.engine().handle(first.message);
 await settle();
 const work={lane:'tick',generation:1,startedAt:T0+15_000,leaseUntil:T0+15_000+LIMITS.requestTimeoutMs+LIMITS.leaseMarginMs};
 h.clock.t=T0+16_000;
 const stopped=await h.engine().stop();
 assert.deepEqual(stopped,{ok:true,generation:2,draining:[work]});
 const during=await h.engine().health();
 assert.equal(during.status,'stopped');assert.equal(during.draining,true);assert.deepEqual(during.inFlight,[work]);
 const taken=await h.engine('dpl_b').start();
 assert.deepEqual(taken.ok&&taken.draining,[work],'the takeover sees the previous sender\'s open request');
 h.deployment.id='dpl_b';h.replies.tick=ok;
 h.clock.t=T0+31_000;
 const next=h.wakes().find(item=>!item.done&&item.message.generation===3)!;next.done=true;
 assert.deepEqual((await h.engine().handle(next.message)).lanes,[{lane:'tick',action:'in_flight'}],'the new owner does not send beside it');
 assert.equal(h.ticks().length,1);
 release(Response.json({ok:true,duplicate:false}));
 await open;
 const after=await h.engine().health();
 assert.equal(after.draining,false);assert.deepEqual(after.inFlight,[]);assert.equal(after.ticks,1);assert.equal(after.lastStatus,'ok','the drained request\'s result is recorded');
 await h.run(T0+61_000);
 assert.deepEqual(offsets(h.ticks()),[15,46,61],'the new owner sends from its next wake on');
});

test('unattended recovery: the watchdog chain republishes a lost wake, the pacemaker republishes a lost watchdog, with no operator call',async t=>{
 const h=harness(t,{ORON_VERCEL_SCHEDULER_WATCHDOG_MS:'60000'});
 await h.engine().start();
 await h.run(T0+45_000);
 h.wakes().filter(item=>!item.done).forEach(item=>{item.done=true;});
 await h.run(T0+200_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,45,180,195],'the first watchdog turn after the grace window republished the wake');
 const repaired=await h.engine().health();
 assert.equal(repaired.repairs,1);assert.equal(repaired.stalled,false);assert.equal(repaired.watchdogRuns,3);
 h.watchdogs().filter(item=>!item.done).forEach(item=>{item.done=true;});
 const before=h.watchdogs().length;
 await h.run(T0+330_000);
 assert.equal((await h.engine().health()).watchdogStalled,true,'inside the grace window the pacemaker has not acted yet');
 await h.run(T0+430_000);
 assert.equal(h.watchdogs().length>before,true);
 const healed=await h.engine().health();
 assert.equal(healed.watchdogStalled,false);assert.equal(healed.stalled,false);
 assert.equal(h.ticks().length,5+Math.floor((430-195)/15),'the tick cadence never paused while the watchdog was missing');
});

const HOST=new URL(ORIGIN).host;
function httpHarness(t:{after:(fn:()=>void)=>void}){
 const h=harness(t);
 const scope=env as unknown as Record<string,unknown>;
 const names=['ORON_VERCEL_SCHEDULER','ORON_VERCEL_SCHEDULER_ADMIN','ORON_VERCEL_SCHEDULER_TARGET','ORON_TICK_INTERVAL_MS','CRON_SECRET'];
 t.after(()=>{for(const name of names)delete scope[name];});
 Object.assign(scope,{ORON_VERCEL_SCHEDULER:'queue',ORON_VERCEL_SCHEDULER_ADMIN:'true',ORON_VERCEL_SCHEDULER_TARGET:ORIGIN,ORON_TICK_INTERVAL_MS:'15000',CRON_SECRET:CRON});
 // `reached` is the deployment whose function ran the request; `host` is the host the request was addressed to.
 const on=(reached:string,vercelEnv='production')=>({publish:h.publish,fetchImpl:h.fetchImpl,now:()=>h.clock.t,log:()=>{},deploymentId:reached,vercelEnv,productionHost:HOST});
 const headers=(path:string)=>{const timestamp=String(Math.floor(h.clock.t/1000)),nonce=randomBytes(16).toString('hex');return {'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+hmac(timestamp,nonce,path)};};
 const reply=async(response:Response)=>({status:response.status,body:response.status===404?null:await response.json() as Record<string,unknown>});
 const sweep=async(reached:string,request=new Request(`${ORIGIN}/api/scheduler/vercel-wakeup/sweep/07`,{headers:{authorization:`Bearer ${CRON}`}}))=>reply(await wakeSweep(request,new URL(request.url).pathname.split('/').pop()!,on(reached)));
 const admin=async(action:string,reached:string,host=HOST)=>reply(await wakeAdmin(new Request(`https://${host}${ADMIN_PATH}${action}`,{method:'POST',headers:headers(ADMIN_PATH+action)}),action,on(reached)));
 const promote=async(target:string,generation:number,reached:string,{host=HOST,signedFor=`promote/${target}/${generation}`}={})=>
  reply(await wakeAdmin(new Request(`https://${host}${ADMIN_PATH}promote/${target}/${generation}`,{method:'POST',headers:headers(ADMIN_PATH+signedFor)}),'promote',on(reached),{deployment:target,generation:String(generation)}));
 const control=()=>{const row=h.stored<{generation:number;deploymentId:string;status:string}>('vercel-scheduler:control');return row?[row.generation,row.deploymentId,row.status]:null;};
 return {h,scope,on,sweep,admin,promote,control};
}

test('the cron sweep repairs only the deployment the control row names: it never starts, restarts or moves the chain',async t=>{
 const {h,scope,on,sweep,promote,control}=httpHarness(t);
 delete scope.CRON_SECRET;
 assert.equal((await sweep('dpl_a')).status,404,'no CRON_SECRET, no sweep entry');
 scope.CRON_SECRET=CRON;
 const url=`${ORIGIN}/api/scheduler/vercel-wakeup/sweep/07`;
 assert.equal((await sweep('dpl_a',new Request(url,{headers:{authorization:'Bearer wrong-secret-wrong-secret'}}))).status,401);
 assert.equal((await sweep('dpl_a',new Request(url))).status,401);
 assert.equal((await sweep('dpl_a',new Request(url.replace('/07','/24'),{headers:{authorization:`Bearer ${CRON}`}}))).status,404);
 assert.equal((await sweep('dpl_a',new Request(url,{method:'POST',headers:{authorization:`Bearer ${CRON}`}}))).status,404);
 assert.equal((await wakeSweep(new Request(url,{headers:{authorization:`Bearer ${CRON}`}}),'07',on('dpl_a','preview'))).status,404,'a preview deployment has no sweep');
 assert.deepEqual(await sweep('dpl_a'),{status:200,body:{ok:true,action:'none',reason:'never_started'}});
 assert.equal(h.queue.items.length,0,'a sweep never starts a scheduler that was not started');
 await h.engine().start();
 await h.run(T0+30_000);
 assert.deepEqual(await sweep('dpl_a'),{status:200,body:{ok:true,action:'healthy'}});
 // Both chains are lost at once (for example their deployment's deliveries were cut off).
 h.queue.items.filter(item=>!item.done).forEach(item=>{item.done=true;});
 await h.run(T0+3_600_000);
 assert.deepEqual(offsets(h.ticks()),[15,30]);
 assert.deepEqual(await sweep('dpl_a'),{status:200,body:{ok:true,action:'repaired'}});
 assert.deepEqual(await sweep('dpl_a'),{status:200,body:{ok:true,action:'healthy'}},'a repeated cron delivery publishes nothing more');
 await h.run(T0+3_630_000);
 assert.deepEqual(offsets(h.ticks()).slice(2),[3600,3615,3630]);
 // A new deployment now serves production but has not been promoted: the valid cron secret moves nothing.
 const before=h.queue.items.length;
 assert.deepEqual(await sweep('dpl_new'),{status:200,body:{ok:true,action:'none',reason:'deployment'}});
 assert.deepEqual(control(),[1,'dpl_a','active']);assert.equal(h.queue.items.length,before);
 assert.deepEqual((await promote('dpl_new',1,'dpl_new')).body?.generation,2);
 assert.deepEqual(await sweep('dpl_new'),{status:200,body:{ok:true,action:'healthy'}});
 // Stale cron: Vercel repoints schedules shortly after the domains move, so a run can still reach the previous deployment.
 const published=h.queue.items.length;
 for(let run=0;run<3;run++)assert.deepEqual(await sweep('dpl_a'),{status:200,body:{ok:true,action:'none',reason:'deployment'}});
 assert.deepEqual(control(),[2,'dpl_new','active'],'the previous deployment cannot take ownership back');
 assert.equal(h.queue.items.length,published,'and it publishes nothing');
 const old=h.wakes().find(item=>!item.done&&item.message.generation===1)!;old.done=true;
 assert.deepEqual(await h.engine('dpl_a').handle(old.message),{kind:'stale',reason:'generation'},'its last wake ends its chain');
 h.deployment.id='dpl_new';
 await h.run(T0+3_660_000);
 assert.deepEqual(offsets(h.ticks()).slice(5),[3645,3660],'one tick per slot across the handover');
 await h.engine().stop();
 const pending=h.queue.items.length;
 assert.deepEqual(await sweep('dpl_new'),{status:200,body:{ok:true,action:'none',reason:'stopped'}});
 assert.deepEqual(await sweep('dpl_a'),{status:200,body:{ok:true,action:'none',reason:'stopped'}});
 assert.equal(h.queue.items.length,pending,'a stopped scheduler stays stopped');
});

test('a sweep, promotion or restart that read the control row before a stop or a newer promotion cannot reactivate or overwrite it',async t=>{
 /** Suspends the next caller right after it has read the control row, runs `winner`, then lets the caller continue. */
 async function race<T>(h:ReturnType<typeof harness>,delayed:()=>Promise<T>,winner:()=>Promise<unknown>){
  let open:()=>void=()=>{},held=false;
  const gate=new Promise<void>(resolve=>{open=resolve;});
  h.hooks.afterRead=async(_sql,values)=>{if(held||!values.includes('vercel-scheduler:control'))return;held=true;await gate;};
  const pending=delayed();
  await settle();
  assert.equal(held,true,'the delayed caller holds an observed control value');
  await winner();
  open();h.hooks.afterRead=undefined;
  return pending;
 }
 const control=(h:ReturnType<typeof harness>)=>{const row=h.stored<{generation:number;deploymentId:string;status:string}>('vercel-scheduler:control')!;return [row.generation,row.deploymentId,row.status];};

 const foreign=harness(t);
 await foreign.engine().start();
 const count=foreign.queue.items.length;
 assert.deepEqual(await race(foreign,()=>foreign.engine('dpl_new').recover(),()=>foreign.engine().stop()),{ok:true,action:'none',reason:'deployment'});
 assert.deepEqual(control(foreign),[2,'dpl_a','stopped'],'a delayed sweep on another deployment leaves the stop in place');
 assert.equal(foreign.queue.items.length,count);

 const owner=harness(t);
 await owner.engine().start();await owner.run(T0+30_000);
 owner.queue.items.filter(item=>!item.done).forEach(item=>{item.done=true;});
 owner.clock.t=T0+600_000;
 const before=owner.queue.items.length;
 const swept=await race(owner,()=>owner.engine().recover(),()=>owner.engine().stop());
 assert.equal(swept.action,'healthy','the owner\'s delayed repair is refused by the fence and republishes nothing');
 assert.deepEqual(control(owner),[2,'dpl_a','stopped']);assert.equal(owner.queue.items.length,before);
 await owner.run(T0+900_000);
 assert.deepEqual(offsets(owner.ticks()),[15,30]);

 const promoting=harness(t);
 await promoting.engine().start();
 const refused=await race(promoting,()=>promoting.engine('dpl_b').promote({expectedGeneration:1}),()=>promoting.engine().stop());
 assert.equal(!refused.ok&&refused.reason,'moved');
 assert.deepEqual(control(promoting),[2,'dpl_a','stopped'],'a promotion decided before the stop does not reactivate the scheduler');
 assert.equal(promoting.queue.items.filter(item=>item.message.generation>1).length,0);

 const restarting=harness(t);
 await restarting.engine().start();
 const restart=await race(restarting,()=>restarting.engine().start(),()=>restarting.engine().stop());
 assert.equal(!restart.ok&&restart.reason,'moved');
 assert.deepEqual(control(restarting),[2,'dpl_a','stopped'],'nor does a restart that was already under way');

 const newer=harness(t);
 await newer.engine().start();
 const late=await race(newer,()=>newer.engine('dpl_b').promote({expectedGeneration:1}),()=>newer.engine('dpl_c').promote({expectedGeneration:1}));
 assert.equal(!late.ok&&late.reason,'moved');
 assert.deepEqual(control(newer),[2,'dpl_c','active'],'a newer approved deployment is not overwritten');
 newer.deployment.id='dpl_c';
 await newer.run(T0+45_000);
 assert.deepEqual(offsets(newer.ticks()),[15,30,45],'only the approved deployment sends');
});

test('signed promotion and rollback move the chain only to the named deployment, by the intended routing, from the named generation',async t=>{
 const {h,admin,promote,control}=httpHarness(t);
 assert.deepEqual(await admin('start','dpl_a','oron-dpla.vercel.example'),{status:409,body:{ok:false,reason:'routing'}},'a start addressed to a deployment URL is refused');
 assert.equal(control(),null);
 assert.equal((await admin('start','dpl_a')).body?.generation,1);
 await h.run(T0+30_000);
 assert.equal((await admin('start','dpl_b')).body?.reason,'active_elsewhere','start is not a promotion');
 assert.equal((await promote('dpl_b',1,'dpl_b',{signedFor:'promote/dpl_b/2'})).status,401,'the signature covers the deployment and the generation');
 assert.equal((await promote('dpl_b',1,'dpl_b',{signedFor:'start'})).status,401);
 assert.deepEqual(await promote('dpl_b',1,'dpl_a'),{status:409,body:{ok:false,reason:'routing'}},'production still routes to the previous deployment: refused');
 assert.deepEqual(await promote('dpl_b',1,'dpl_b',{host:'oron-dplb.vercel.example'}),{status:409,body:{ok:false,reason:'routing'}},'addressed to the deployment URL instead of production: refused');
 assert.deepEqual(control(),[1,'dpl_a','active']);
 const second=await promote('dpl_b',1,'dpl_b');
 assert.deepEqual([second.status,second.body?.generation,second.body?.published],[200,2,true]);
 assert.deepEqual(control(),[2,'dpl_b','active']);
 assert.deepEqual((await promote('dpl_b',2,'dpl_b')).body?.unchanged,true,'repeating a promotion that already applied changes nothing');
 // Promotion to a third deployment while messages from the first two are still in the queue.
 assert.deepEqual(await promote('dpl_c',2,'dpl_b'),{status:409,body:{ok:false,reason:'routing'}});
 const third=await promote('dpl_c',2,'dpl_c');
 assert.deepEqual([third.status,third.body?.generation],[200,3]);
 // Late or repeated requests decided against generations 1 and 2 arrive after the third deployment was approved.
 assert.equal((await promote('dpl_b',1,'dpl_b')).body?.reason,'moved');
 assert.equal((await promote('dpl_b',2,'dpl_b')).body?.reason,'moved');
 assert.equal((await promote('dpl_a',2,'dpl_a')).body?.reason,'moved');
 assert.equal((await admin('recover','dpl_b')).body?.reason,'deployment');
 assert.deepEqual(control(),[3,'dpl_c','active'],'the newer approved deployment is not overwritten');
 h.clock.t=T0+45_000;
 for(const item of h.wakes().filter(candidate=>!candidate.done&&candidate.message.generation<3)){
  item.done=true;
  const sender=item.message.generation===1?'dpl_a':'dpl_b';
  assert.equal((await h.engine(sender).handle(item.message)).kind,'stale');
 }
 h.deployment.id='dpl_c';
 await h.run(T0+75_000);
 assert.deepEqual(offsets(h.ticks()),[15,30,45,60,75],'one tick per slot through two promotions');
 // Rollback is the same signed step towards the deployment production was rolled back to.
 const rollback=await promote('dpl_b',3,'dpl_b');
 assert.deepEqual([rollback.status,rollback.body?.generation],[200,4]);
 h.deployment.id='dpl_b';
 await h.run(T0+105_000);
 assert.deepEqual(offsets(h.ticks()).slice(5),[90,105]);
 assert.equal((await admin('stop','dpl_b')).status,200);
 assert.equal((await promote('dpl_c',5,'dpl_c')).body?.reason,'stopped','a stopped scheduler is started, not promoted');
 assert.equal((await promote('dpl_c',99,'dpl_c')).body?.reason,'moved');
 assert.equal((await wakeAdmin(new Request(`${ORIGIN}${ADMIN_PATH}promote/dpl_c/0`,{method:'POST'}),'promote',{},{deployment:'dpl_c',generation:'0'})).status,404);
 assert.equal((await admin('start','dpl_c')).body?.generation,6,'an explicit start on the deployment serving production reactivates it');
});
