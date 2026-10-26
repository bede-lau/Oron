import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token'};(globalThis as unknown as Data).__oronJobsEnv=environment;(globalThis as unknown as Data).__oronJobsUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-jobs:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-jobs:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-jobs:env')return {format:'module',source:'export const env=globalThis.__oronJobsEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-jobs:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronJobsUser;',shortCircuit:true};return next(url,context);}});

const {createJob,tickJobs,listJobRuns,getJob,pauseJob,resumeJob,cancelJob,acknowledgeRun,nextOccurrence,validateJobInput,jobsSummary,JOB_LIMITS}=await import('../lib/oron/jobs.ts');
const {TelegramDeliveryError}=await import('../lib/oron/telegram.ts');
const {serviceTick}=await import('../lib/oron/service.ts');
const {GET:ROUTE_GET,POST:ROUTE_POST}=await import('../app/api/[...path]/route.ts');
const {saveSettings}=await import('../lib/oron/store.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const telegram:string[]=[];
 globalThis.fetch=(async(url,init)=>{const target=String(url);if(target.startsWith('https://api.telegram.org/')){if(target.endsWith('/sendMessage')){const body=JSON.parse(String(init?.body));telegram.push(body.text);}return Response.json({ok:true,result:target.endsWith('/sendMessage')?{message_id:telegram.length}:[]});}throw new Error(`unexpected fetch ${target}`);}) as typeof fetch;
 return {sqlite,telegram};
}
// 2026-03-02 is a Monday. 09:00 Europe/London in March (GMT) = 09:00Z.
const T0=Date.parse('2026-03-02T08:00:00Z');
const reminder=(over:Data={})=>({title:'Water the plants',schedule:{type:'daily',time:'09:00'},action:{type:'reminder',text:'water the plants'},timeZone:'Europe/London',...over});

test('next occurrence handles once, daily, weekly and DST in the owner time zone',()=>{
 assert.equal(nextOccurrence({type:'once',date:'2026-03-02',time:'09:00'},'Europe/London',T0),Date.parse('2026-03-02T09:00:00Z'));
 assert.equal(nextOccurrence({type:'once',date:'2026-03-02',time:'07:00'},'Europe/London',T0),null);
 assert.equal(nextOccurrence({type:'daily',time:'09:00'},'Europe/London',Date.parse('2026-03-02T09:00:00Z')),Date.parse('2026-03-03T09:00:00Z'));
 assert.equal(nextOccurrence({type:'weekly',weekday:3,time:'09:00'},'Europe/London',T0),Date.parse('2026-03-04T09:00:00Z'));
 // After the clocks go forward (29 March 2026), 09:00 London is 08:00Z.
 assert.equal(nextOccurrence({type:'daily',time:'09:00'},'Europe/London',Date.parse('2026-03-29T00:30:00Z')),Date.parse('2026-03-29T08:00:00Z'));
 assert.throws(()=>validateJobInput({title:'x',schedule:{type:'hourly',time:'09:00'},action:{type:'reminder',text:'y'}},'Europe/London'),/once, daily or weekly/);
 assert.throws(()=>validateJobInput({title:'x',schedule:{type:'daily',time:'9am'},action:{type:'reminder',text:'y'}},'Europe/London'),/HH:MM/);
 assert.throws(()=>validateJobInput({title:'x',schedule:{type:'daily',time:'09:00'},action:{type:'shell',command:'rm'}},'Europe/London'),/reminder, run a prompt/);
 assert.throws(()=>validateJobInput({title:'x',schedule:{type:'daily',time:'09:00'},action:{type:'reminder',text:'y'},timeZone:'Mars/Olympus'},'Europe/London'),/time zone/);
 assert.throws(()=>validateJobInput({title:'x',schedule:{type:'daily',time:'09:00'},action:{type:'reminder',text:'y'},source:'caption'},'Europe/London'),/Unknown job source/);
});

test('a due reminder is delivered once even when two ticks race, then advances',async t=>{
 const {telegram,sqlite}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',timeZone:'Europe/London',quietHours:{start:'22:00',end:'07:00'}});
 const job=await createJob('owner',reminder(),T0);
 assert.equal(job.status,'active');assert.equal(job.nextRunAt,Date.parse('2026-03-02T09:00:00Z'));
 assert.deepEqual(await tickJobs('owner',T0),{due:0,sent:0,failed:0,uncertain:0,skipped:0,deferred:0});
 const at=Date.parse('2026-03-02T09:00:30Z');
 const [a,b]=await Promise.all([tickJobs('owner',at),tickJobs('owner',at)]);
 assert.equal(a.sent+b.sent,1);
 assert.deepEqual(telegram,['Reminder: water the plants']);
 const again=await tickJobs('owner',at+60_000);
 assert.equal(again.due,0,'the occurrence is consumed');
 const after=(await getJob('owner',job.id))!;
 assert.equal(after.nextRunAt,Date.parse('2026-03-03T09:00:00Z'));assert.equal(after.lastRunStatus,'sent');assert.equal(after.runCount,1);
 const runs=await listJobRuns('owner',job.id);
 assert.equal(runs.length,1);assert.equal(runs[0].status,'sent');assert.equal(runs[0].leaseUntil,null);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='job-run'").get()!.n,1);
});

test('quiet hours defer, a missed occurrence follows the job policy, and a once job completes',async t=>{
 const {telegram}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',quietHours:{start:'22:00',end:'07:00'}});
 const quiet=await createJob('owner',reminder({title:'Late',schedule:{type:'daily',time:'23:00'}}),T0);
 const night=Date.parse('2026-03-02T23:05:00Z');
 const deferred=await tickJobs('owner',night);
 assert.equal(deferred.deferred,1);assert.equal(deferred.quietUntil,Date.parse('2026-03-03T07:00:00Z'));
 assert.deepEqual(telegram,[]);
 // Catch up once after the quiet window even though it is past the grace period.
 const morning=Date.parse('2026-03-03T07:01:00Z');
 assert.equal((await tickJobs('owner',morning)).sent,1);
 assert.equal((await getJob('owner',quiet.id))!.nextRunAt,Date.parse('2026-03-03T23:00:00Z'));
 const skip=await createJob('owner',reminder({title:'Skip',schedule:{type:'once',date:'2026-03-04',time:'09:00'},missedPolicy:'skip'}),T0);
 const late=Date.parse('2026-03-04T10:00:00Z');
 const report=await tickJobs('owner',late);
 assert.equal(report.skipped,1);assert.equal(report.sent,1,'the daily job catches up once past the grace period');assert.equal(telegram.length,2);
 const done=(await getJob('owner',skip.id))!;
 assert.equal(done.status,'completed');assert.equal(done.nextRunAt,null);
 assert.equal((await listJobRuns('owner',skip.id))[0].reason,'missed_tick');
 const noChat=await createJob('owner',reminder({title:'No chat',schedule:{type:'once',date:'2026-03-05',time:'09:00'}}),T0);
 await saveSettings('owner',{quietHours:{start:'22:00',end:'07:00'}});
 const unready=await tickJobs('owner',Date.parse('2026-03-05T09:00:10Z'));
 assert.equal(unready.deferred,2,'the daily job and the once job both wait for a delivery path');assert.equal((await getJob('owner',noChat.id))!.nextRunAt,Date.parse('2026-03-05T09:00:00Z'),'not consumed without a delivery path');
});

test('pause, resume and cancel fence the schedule without replaying missed runs',async t=>{
 const {telegram}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1'});
 const job=await createJob('owner',reminder(),T0);
 await pauseJob('owner',job.id,T0);
 assert.equal((await tickJobs('owner',Date.parse('2026-03-02T09:00:30Z'))).due,0);
 await assert.rejects(pauseJob('owner',job.id),/paused/);
 const resumed=await resumeJob('owner',job.id,Date.parse('2026-03-04T12:00:00Z'));
 assert.equal(resumed.status,'active');assert.equal(resumed.nextRunAt,Date.parse('2026-03-05T09:00:00Z'));
 assert.deepEqual(telegram,[]);
 const cancelled=await cancelJob('owner',job.id);
 assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.nextRunAt,null);
 await assert.rejects(resumeJob('owner',job.id),/cancelled/);
 assert.equal((await tickJobs('owner',Date.parse('2026-03-05T09:00:30Z'))).due,0);
});

test('an uncertain delivery holds the job until the owner acknowledges, and a dead worker never resends',async t=>{
 const {telegram}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1'});
 const job=await createJob('owner',reminder(),T0);
 const at=Date.parse('2026-03-02T09:00:30Z');
 const report=await tickJobs('owner',at,async()=>{throw new TelegramDeliveryError(true);});
 assert.equal(report.uncertain,1);
 let current=(await getJob('owner',job.id))!;
 assert.equal(current.nextRunAt,null);assert.equal(current.lastRunStatus,'uncertain');assert.equal(current.status,'active');
 assert.equal((await tickJobs('owner',at+3_600_000)).due,0,'held while uncertain');
 const run=(await listJobRuns('owner',job.id))[0];
 await assert.rejects(acknowledgeRun('owner',job.id,'job-run:nope:1',true),/Run not found/);
 const acknowledged=await acknowledgeRun('owner',job.id,run.id,true,at+7_200_000);
 assert.equal(acknowledged.status,'sent');
 current=(await getJob('owner',job.id))!;
 assert.equal(current.nextRunAt,Date.parse('2026-03-03T09:00:00Z'));
 await assert.rejects(acknowledgeRun('owner',job.id,run.id,true),/Only an uncertain/);
 // Restart mid-run: a lease that expired flips the run to uncertain instead of resending.
 const second=Date.parse('2026-03-03T09:00:30Z');
 const hang=tickJobs('owner',second,()=>new Promise(()=>{}));
 void hang;
 await new Promise(resolve=>setTimeout(resolve,10));
 const later=await tickJobs('owner',second+JOB_LIMITS.leaseMs+1);
 assert.equal(later.sent,0);assert.equal(later.due,1);
 const runs=await listJobRuns('owner',job.id);
 assert.equal(runs[0].status,'uncertain');assert.equal(runs[0].error,'lease_expired_mid_run');
 assert.deepEqual(telegram,[]);
 // F01: the lease-expired occurrence holds the schedule and the owner's acknowledgement moves the job to the next day.
 current=(await getJob('owner',job.id))!;
 assert.equal(current.nextRunAt,null,'the schedule is held until the owner confirms');
 await acknowledgeRun('owner',job.id,runs[0].id,true,second+JOB_LIMITS.leaseMs+2);
 current=(await getJob('owner',job.id))!;
 assert.equal(current.nextRunAt,Date.parse('2026-03-04T09:00:00Z'),'acknowledging a lease-expired run advances to the next occurrence');
 const resumed=await tickJobs('owner',Date.parse('2026-03-04T09:00:05Z'));
 assert.ok(resumed.sent>=1,'the job delivers again after acknowledgement');
 // A plain failure retries on the next occurrence and the error is recorded.
 const failing=await createJob('owner',reminder({title:'Flaky',schedule:{type:'once',date:'2026-03-06',time:'09:00'}}),T0);
 const failed=await tickJobs('owner',Date.parse('2026-03-06T09:00:05Z'),async()=>{throw new Error('provider exploded with secret sk-abcdefghijklmnopqrstuvwxyz0123456789');});
 assert.ok(failed.failed>=1,'the flaky job is recorded as failed (the daily job is due in the same tick)');
 const flaky=(await getJob('owner',failing.id))!;
 assert.equal(flaky.status,'completed');assert.equal(flaky.lastRunStatus,'failed');
 const summary=await jobsSummary('owner',Date.parse('2026-03-06T09:00:05Z'));
 assert.equal(summary.uncertainRuns,0,'the lease-expired run was acknowledged above');assert.equal(summary.active,1);
});

test('the service tick runs jobs and the API exposes owner-only control',async t=>{
 const {telegram}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',timeZone:'Europe/London'});
 const realNow=Date.now;Date.now=()=>T0;t.after(()=>{Date.now=realNow;});
 const created=await ROUTE_POST(new Request('https://oron.test/api/jobs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...reminder(),source:'telegram'})}));
 assert.equal(created.status,201);
 const job=await created.json() as Data;
 assert.equal(job.source,'web','the API never trusts a caller-supplied source');
 const bad=await ROUTE_POST(new Request('https://oron.test/api/jobs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'x',schedule:{type:'daily',time:'09:00'},action:{type:'shell'}})}));
 assert.equal(bad.status,400);
 const listed=await (await ROUTE_GET(new Request('https://oron.test/api/jobs'))).json() as Data;
 assert.equal(listed.jobs.length,1);assert.equal(listed.summary.active,1);
 Date.now=()=>Date.parse('2026-03-02T09:00:30Z');
 const tick=await serviceTick('owner');
 assert.equal((tick.jobs as Data).sent,1);
 assert.deepEqual(telegram,['Reminder: water the plants']);
 const detail=await (await ROUTE_GET(new Request(`https://oron.test/api/jobs/${job.id}`))).json() as Data;
 assert.equal(detail.runs.length,1);assert.equal(detail.runs[0].status,'sent');
 const pausedResponse=await ROUTE_POST(new Request(`https://oron.test/api/jobs/${job.id}/pause`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}));
 const paused=await pausedResponse.json() as Data;
 assert.equal(pausedResponse.status,200,JSON.stringify(paused));
 assert.equal(paused.status,'paused');
 const unknown=await ROUTE_GET(new Request('https://oron.test/api/jobs/missing'));
 assert.equal(unknown.status,404);
 const ack=await ROUTE_POST(new Request(`https://oron.test/api/jobs/${job.id}/runs/${encodeURIComponent(detail.runs[0].id)}/acknowledge`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({received:true})}));
 assert.equal(ack.status,409);
});
