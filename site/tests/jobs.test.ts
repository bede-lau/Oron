import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token'};(globalThis as unknown as Data).__oronJobsEnv=environment;(globalThis as unknown as Data).__oronJobsUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-jobs:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-jobs:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-jobs:env')return {format:'module',source:'export const env=globalThis.__oronJobsEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-jobs:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronJobsUser;',shortCircuit:true};return next(url,context);}});

const {createJob,tickJobs,listJobRuns,getJob,pauseJob,resumeJob,cancelJob,acknowledgeRun,nextOccurrence,validateJobInput,jobsSummary,JOB_LIMITS,GOAL_RUN_SOURCE_PATHS}=await import('../lib/oron/jobs.ts');
const {createGoal,listGoals,changeGoal,checkinText,checkGoalNow,sendGoalCheckin,deleteGoal,classifyCheckinReply,answerGoalCheckin,SAFETY_REPLY}=await import('../lib/oron/accountability.ts');
const {accountabilitySetupFromTurn,isAccountabilitySetupIntent}=await import('../lib/oron/accountability-conversation.ts');
const {TelegramDeliveryError,handleUpdate}=await import('../lib/oron/telegram.ts');
const {serviceTick,serviceGoalTick}=await import('../lib/oron/service.ts');
const {cancelTurn,turnRecordId}=await import('../lib/oron/turns.ts');
const {ask}=await import('../lib/oron/agent.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {db}=await import('../lib/oron/store.ts');
const {GET:ROUTE_GET,POST:ROUTE_POST}=await import('../app/api/[...path]/route.ts');
const {saveSettings,keySet}=await import('../lib/oron/store.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 let batchChain:Promise<unknown>=Promise.resolve();
 const runBatch=async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}};
 environment.DB={prepare,batch:(statements:TestStatement[])=>{const next=batchChain.catch(()=>undefined).then(()=>runBatch(statements));batchChain=next;return next;}};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const telegram:string[]=[];
 globalThis.fetch=(async(url,init)=>{const target=String(url);if(target.startsWith('https://api.telegram.org/')){if(target.endsWith('/sendMessage')){const body=JSON.parse(String(init?.body));telegram.push(body.text);}return Response.json({ok:true,result:target.endsWith('/sendMessage')?{message_id:telegram.length}:[]});}throw new Error(`unexpected fetch ${target}`);}) as typeof fetch;
 return {sqlite,telegram};
}
// 2026-03-02 is a Monday. 09:00 Europe/London in March (GMT) = 09:00Z.
const T0=Date.parse('2026-03-02T08:00:00Z');
test('goal check-ins are owner-scoped, explicit, quiet-hours aware and stop when paused or completed',async t=>{
 const {telegram}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London',quietHours:{start:'22:00',end:'07:00'}});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read one chapter',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 assert.equal((await listGoals('owner')).length,1);assert.equal((await listGoals('other')).length,0);
 await assert.rejects(()=>changeGoal('other',goal.id,{operation:'pause',version:goal.version},T0),/not found/i);
 const before=await tickJobs('owner',Date.parse('2026-03-02T09:00:01Z'));assert.equal(before.sent,1);assert.equal(telegram.length,1);assert.match(telegram[0],/Read one chapter/);
 const paused=await changeGoal('owner',goal.id,{operation:'pause',version:goal.version},Date.parse('2026-03-02T09:01:00Z'));
 assert.equal(await checkinText('owner',goal.id,goal.jobId),null);
 assert.equal((await tickJobs('owner',Date.parse('2026-03-03T09:00:01Z'))).sent,0);assert.equal(telegram.length,1);
 await assert.rejects(()=>changeGoal('owner',goal.id,{operation:'resume',version:goal.version}),/changed/i);
 const resumed=await changeGoal('owner',goal.id,{operation:'resume',version:paused.version},Date.parse('2026-03-03T08:00:00Z'));
 const done=await changeGoal('owner',goal.id,{operation:'done',version:resumed.version},Date.parse('2026-03-03T08:01:00Z'));
 assert.equal(done.status,'completed');assert.equal(done.lastResponse,'done');assert.equal((await tickJobs('owner',Date.parse('2026-03-03T09:00:01Z'))).sent,0);
});
test('goal edits and deferrals retain explicit owner state and use the next occurrence',async t=>{
 fixture(t);await saveSettings('owner',{telegramChatId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Ten pages',tone:'direct',schedule:{type:'weekly',weekday:1,time:'09:00'}},T0);
 const edited=await changeGoal('owner',goal.id,{operation:'edit',version:goal.version,title:'Read',nextStep:'Five pages',tone:'gentle',timeZone:'Europe/Paris',schedule:{type:'daily',time:'10:00'}},T0);
 assert.equal(edited.nextStep,'Five pages');assert.equal(edited.tone,'gentle');assert.equal(edited.timeZone,'Europe/Paris');
 const deferred=await changeGoal('owner',goal.id,{operation:'defer',version:edited.version},T0);
 assert.equal(deferred.lastResponse,'deferred');assert.equal(deferred.status,'active');assert.equal((await getJob('owner',goal.jobId))!.nextRunAt,Date.parse('2026-03-03T09:00:00Z'));
 const reply=await changeGoal('owner',goal.id,{operation:'skip',version:deferred.version},T0,true);
 assert.equal(reply.lastResponse,'skipped');assert.equal((await getJob('owner',goal.jobId))!.nextRunAt,Date.parse('2026-03-02T09:00:00Z'),'replying to a check-in does not skip the following scheduled check-in');
 await assert.rejects(()=>createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'once',date:'2026-03-03',time:'10:00'}},T0),/daily or weekly/i);
});
test('paired Telegram replies update the bound goal once, and strangers cannot change it',async t=>{
 const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London',quietHours:{start:'22:00',end:'07:00'}});
 await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 await tickJobs('owner',Date.parse('2026-03-02T09:00:01Z'));assert.equal(telegram.length,1);
 const realNow=Date.now;let clock=Date.parse('2026-03-02T09:01:00Z');Date.now=()=>clock;t.after(()=>{Date.now=realNow;});
 const message={message_id:17,date:Math.floor(Date.now()/1000),from:{id:1,is_bot:false},chat:{id:1,type:'private'},text:'later',reply_to_message:{message_id:1}};
 const update={update_id:81234,message};await handleUpdate(update);assert.equal((await listGoals('owner'))[0].lastResponse,'deferred');assert.equal(telegram.length,2);
 await handleUpdate(update);assert.equal(telegram.length,2,'a duplicate update cannot send or change state twice');
 await handleUpdate({update_id:81235,message:{...message,from:{id:2},chat:{id:2,type:'private'},text:'done'}});assert.equal((await listGoals('owner'))[0].status,'active');
 await handleUpdate({update_id:81236,message:{...message,from:{id:1},chat:{id:2,type:'private'},text:'done'}});assert.equal((await listGoals('owner'))[0].status,'active','the paired user cannot reply from another chat');
 clock=Date.parse('2026-03-03T09:01:00Z');assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-03T09:00:01Z'))).result?.sent,1);assert.equal(telegram.length,3);
 await handleUpdate({update_id:81237,message:{...message,message_id:19,text:'stop',reply_to_message:{message_id:3}}});
 assert.equal((await listGoals('owner'))[0].status,'paused');assert.match(telegram.at(-1)!,/Future check-ins stopped/);
 assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-04T09:00:01Z'))).result?.sent,0);assert.equal(telegram.length,4);
});
test('done, pause, stop, defer and skip prevent an immediate future scheduler send',async t=>{
 for(const operation of ['done','pause','stop','defer','skip'] as const){
  const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
  const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
  await changeGoal('owner',goal.id,{operation,version:goal.version},T0+60_000);
  const receipt=await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'));
  assert.equal(receipt.result?.sent,0,`${operation} must suppress the current due send`);assert.equal(telegram.length,0,`${operation} must not send Telegram`);
  if(operation==='defer'||operation==='skip')assert.equal((await getJob('owner',goal.jobId))?.nextRunAt,Date.parse('2026-03-03T09:00:00Z'));
 }
});
test('paired Telegram replies for done, later, skip, pause and stop suppress an immediate duplicate send',async t=>{
 const cases=[
  {reply:'done',status:'completed',last:'done'},
  {reply:'later',status:'active',last:'deferred'},
  {reply:'skip',status:'active',last:'skipped'},
  {reply:'pause',status:'paused',last:null},
  {reply:'stop',status:'paused',last:null},
 ] as const;
 for(const [index,item] of cases.entries()){
  const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
  const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
  assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'))).result?.sent,1);
  const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:01:00Z');t.after(()=>{Date.now=realNow;});
  await handleUpdate({update_id:90000+index,message:{message_id:20+index,date:Math.floor(Date.now()/1000),from:{id:1,is_bot:false},chat:{id:1,type:'private'},text:item.reply,reply_to_message:{message_id:1}}});
  const updated=(await listGoals('owner'))[0]!;assert.equal(updated.status,item.status,item.reply);if(item.last)assert.equal(updated.lastResponse,item.last,item.reply);
  const next=(await getJob('owner',goal.jobId))?.nextRunAt;
  const retry=await serviceGoalTick('owner',Date.parse('2026-03-02T09:02:00Z'));
  assert.equal(retry.result?.sent,0,item.reply);assert.equal(telegram.length,2,item.reply);
  if(item.reply==='later'||item.reply==='skip')assert.equal(next,Date.parse('2026-03-03T09:00:00Z'),`${item.reply} keeps the next scheduled occurrence`);
 }
});
test('a pause committed after the schedule claim but before send prevents Telegram delivery',async t=>{
 const {telegram}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const realDb=environment.DB as {prepare:(sql:string)=>{bind:(...values:SQLInputValue[])=>Data};batch:(statements:unknown[])=>Promise<unknown[]>};let goalReads=0;
 environment.DB={...realDb,prepare(sql:string){const statement=realDb.prepare(sql);return {bind(...values:SQLInputValue[]){const bound=statement.bind(...values) as {run?:()=>Promise<unknown>;first?:()=>Promise<Data|null>;all?:()=>Promise<unknown>};if(sql.startsWith('SELECT * FROM records WHERE owner=? AND kind=? AND id=?')&&values[1]==='accountability-goal'&&values[2]===goal.id)return {...bound,first:async()=>{goalReads++;if(goalReads===3)await changeGoal('owner',goal.id,{operation:'pause',version:goal.version},Date.parse('2026-03-02T08:59:59Z'));return bound.first!();}};return bound;}};}};
 try{const report=await tickJobs('owner',Date.parse('2026-03-02T09:00:01Z'));assert.equal(report.sent,0);assert.equal(report.skipped,1);assert.equal(goalReads,5);assert.equal(telegram.length,0);}
 finally{environment.DB=realDb;}
});
test('explicit check-ins deduplicate and goal deletion removes only its own records',async t=>{
 const {telegram,sqlite}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read',tone:'direct',schedule:{type:'daily',time:'10:00'}},T0);
 const other=await createGoal('owner',{title:'Walk',nextStep:'Outside',tone:'gentle',schedule:{type:'daily',time:'10:00'}},T0);
 const requestId=crypto.randomUUID();assert.deepEqual(await checkGoalNow('owner',goal.id,goal.version,requestId),{sent:true});
 assert.deepEqual(await checkGoalNow('owner',goal.id,goal.version,requestId),{sent:true});assert.equal(telegram.length,1);
 const otherRequestId=crypto.randomUUID();assert.deepEqual(await checkGoalNow('owner',other.id,other.version,otherRequestId),{sent:true});
 const goalSequenceKey=`goal-checkin-seq:owner:${goal.id}`,otherSequenceKey=`goal-checkin-seq:owner:${other.id}`;
 assert.ok(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(goalSequenceKey));assert.ok(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(otherSequenceKey));
 const goalSendPrefix=`goal-send:owner:${goal.jobId}:`,otherSendPrefix=`goal-send:owner:${other.jobId}:`;
 assert.equal(Number(sqlite.prepare('SELECT count(*) n FROM keys WHERE substr(key,1,?)=?').get(goalSendPrefix.length,goalSendPrefix)!.n),1);
 assert.equal(Number(sqlite.prepare('SELECT count(*) n FROM keys WHERE substr(key,1,?)=?').get(otherSendPrefix.length,otherSendPrefix)!.n),1);
 assert.equal(Number(sqlite.prepare("SELECT count(*) n FROM records WHERE kind='goal-checkin-run' AND json_extract(data,'$.goalId')=?").get(goal.id)!.n),1);
 assert.equal(Number(sqlite.prepare("SELECT count(*) n FROM records WHERE kind='goal-checkin-run' AND json_extract(data,'$.goalId')=?").get(other.id)!.n),1);
 await assert.rejects(()=>deleteGoal('other',goal.id,goal.version),/not found/i);
 await deleteGoal('owner',goal.id,goal.version);assert.equal((await listGoals('owner')).length,1);assert.equal((await listGoals('owner'))[0].id,other.id);
 assert.equal(await getJob('owner',goal.jobId),null);
 assert.equal(Number(sqlite.prepare("SELECT count(*) n FROM keys WHERE key LIKE 'goal-checkin:owner:%' AND json_extract(value,'$.id')=?").get(goal.id)!.n),0);
 assert.equal(Number(sqlite.prepare("SELECT count(*) n FROM keys WHERE key LIKE 'goal-checkin:owner:%' AND json_extract(value,'$.id')=?").get(other.id)!.n),1);
 assert.equal(Number(sqlite.prepare('SELECT count(*) n FROM keys WHERE substr(key,1,?)=?').get(goalSendPrefix.length,goalSendPrefix)!.n),0,'deleting a goal removes its source-bearing scheduled/manual send claims');
 assert.equal(Number(sqlite.prepare('SELECT count(*) n FROM keys WHERE substr(key,1,?)=?').get(otherSendPrefix.length,otherSendPrefix)!.n),1,'another goal’s source-bearing send claim is preserved');
 assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(goalSequenceKey),undefined,'deleting a goal removes only its sequence key');
 assert.ok(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(otherSequenceKey),'the other goal sequence remains');
 assert.equal(Number(sqlite.prepare("SELECT count(*) n FROM records WHERE kind='goal-checkin-run' AND json_extract(data,'$.goalId')=?").get(goal.id)!.n),0);
 assert.equal(Number(sqlite.prepare("SELECT count(*) n FROM records WHERE kind='goal-checkin-run' AND json_extract(data,'$.goalId')=?").get(other.id)!.n),1);
});
test('recent check-in history is owner-scoped, sequence-ordered, limited and sanitized',async t=>{
 const {sqlite}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});await saveSettings('other',{telegramChatId:'2',telegramUserId:'2',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read',tone:'direct',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 const sibling=await createGoal('owner',{title:'Walk',nextStep:'Outside',tone:'gentle',schedule:{type:'daily',time:'10:00'}},T0);
 const otherGoal=await createGoal('other',{title:'Other owner goal',nextStep:'Private step',tone:'gentle',schedule:{type:'daily',time:'10:00'}},T0);
 for(let index=0;index<12;index++)assert.deepEqual(await checkGoalNow('owner',goal.id,goal.version,crypto.randomUUID()),{sent:true});
 assert.deepEqual(await checkGoalNow('owner',sibling.id,sibling.version,crypto.randomUUID()),{sent:true});
 assert.deepEqual(await checkGoalNow('other',otherGoal.id,otherGoal.version,crypto.randomUUID()),{sent:true});
 assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'),GOAL_RUN_SOURCE_PATHS.serviceGoals)).result?.sent,1);
 const orderedRows=sqlite.prepare("SELECT id,data,created_at FROM records WHERE owner='owner' AND kind='goal-checkin-run' AND json_extract(data,'$.goalId')=? ORDER BY CAST(json_extract(data,'$.sequence') AS INTEGER) DESC,created_at DESC,id DESC").all(goal.id) as Data[];
 assert.equal(orderedRows.length,13);
 const corrupted=JSON.parse(String(orderedRows[1]!.data)) as Data;corrupted.sourcePath='/untrusted/automation';corrupted.status='invented';
 corrupted.startedAt=Number.MAX_SAFE_INTEGER;corrupted.completedAt=Number.MAX_SAFE_INTEGER;
 sqlite.prepare("UPDATE records SET data=?,created_at=? WHERE owner='owner' AND kind='goal-checkin-run' AND id=?").run(JSON.stringify(corrupted),Number.MAX_SAFE_INTEGER,orderedRows[1]!.id);
 const invalidReceipt=JSON.parse(String(orderedRows[2]!.data)) as Data;invalidReceipt.startedAt=Number.MAX_SAFE_INTEGER;invalidReceipt.completedAt=Number.MAX_SAFE_INTEGER;
 sqlite.prepare("UPDATE records SET data=? WHERE owner='owner' AND kind='goal-checkin-run' AND id=?").run(JSON.stringify(invalidReceipt),orderedRows[2]!.id);
 const ownerGoals=await listGoals('owner'),target=ownerGoals.find(item=>item.id===goal.id) as Data,siblingHistory=(ownerGoals.find(item=>item.id===sibling.id) as Data).recentCheckins as Data[];
 const history=target.recentCheckins as Data[];assert.equal(history.length,10,'history is capped at ten entries');
 assert.deepEqual(history.map(entry=>entry.runId),orderedRows.slice(0,10).map(row=>row.id),'newer persisted sequence numbers sort first, including tied timestamps');
 assert.deepEqual(Object.keys(history[0]!).sort(),['completedAt','runId','sourcePath','startedAt','status']);
 assert.equal(history[0]!.sourcePath,GOAL_RUN_SOURCE_PATHS.serviceGoals);assert.equal(history[0]!.status,'sent');assert.equal(history[0]!.schedulerCredential,undefined,'non-scheduler routes never inherit credential evidence');
 assert.equal(history[1]!.sourcePath,null,'unknown source paths are not exposed');assert.equal(history[1]!.status,'unknown','unknown delivery states are not exposed');
 assert.equal(history[1]!.startedAt,null,'invalid receipt and database timestamps safely normalize to null');assert.equal(history[1]!.completedAt,null);
 assert.equal(history[2]!.startedAt,orderedRows[2]!.created_at,'invalid receipt timestamps fall back to a valid persisted creation time');assert.equal(history[2]!.completedAt,null);
 for(const entry of history){assert.ok(Object.values(GOAL_RUN_SOURCE_PATHS).some(sourcePath=>sourcePath===entry.sourcePath)||entry.sourcePath===null);assert.ok(['sending','sent','uncertain','failed','unknown'].includes(String(entry.status)));}
 assert.deepEqual(target.lastCheckin,history[0],'lastCheckin remains the newest entry for existing consumers');
 assert.equal(siblingHistory.length,1);assert.ok(!history.some(entry=>entry.runId===siblingHistory[0]!.runId));
 const otherOwnerGoals=await listGoals('other');assert.equal(otherOwnerGoals.length,1);assert.equal(otherOwnerGoals[0]!.id,otherGoal.id);
 assert.equal((otherOwnerGoals[0]!.recentCheckins as Data[]).length,1);assert.ok(!(otherOwnerGoals[0]!.recentCheckins as Data[]).some(entry=>history.some(item=>item.runId===entry.runId)),'another owner cannot see this goal’s history');
 await deleteGoal('owner',goal.id,goal.version);const afterDelete=await listGoals('owner');assert.equal(afterDelete.some(item=>item.id===goal.id),false);assert.equal((afterDelete.find(item=>item.id===sibling.id)!.recentCheckins as Data[]).length,1,'deleting one goal preserves another goal’s history');
});
test('manual check-ins do not consume the scheduled run, and the F02 tick runs no unrelated jobs',async t=>{
 const {telegram,sqlite}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'10:00'}},T0);
 const manualId=crypto.randomUUID();assert.deepEqual(await checkGoalNow('owner',goal.id,goal.version,manualId),{sent:true});
 const manualCheckin=(await listGoals('owner'))[0]!.lastCheckin as Data;
 assert.equal(manualCheckin.sourcePath,GOAL_RUN_SOURCE_PATHS.manualGoalCheck);assert.equal(manualCheckin.status,'sent');assert.match(String(manualCheckin.runId),/^[0-9a-f-]{36}$/i);
 const unrelated=await createJob('owner',reminder({title:'Water',schedule:{type:'daily',time:'09:00'}}),T0);
 const scheduledFor=(await getJob('owner',goal.jobId))!.nextRunAt!;
 const receipt=await serviceGoalTick('owner',Date.parse('2026-03-02T10:00:01Z'),GOAL_RUN_SOURCE_PATHS.serviceGoals);
 assert.equal(receipt.error,null);assert.equal(receipt.result?.sent,1);assert.equal(telegram.length,2);
 assert.match(telegram[0]!,/Read a page/);assert.match(telegram[1]!,/Read a page/);
 const scheduledCheckin=(await listGoals('owner'))[0]!.lastCheckin as Data;
 assert.equal(scheduledCheckin.sourcePath,GOAL_RUN_SOURCE_PATHS.serviceGoals);assert.equal(scheduledCheckin.status,'sent');assert.match(String(scheduledCheckin.runId),/^[0-9a-f-]{36}$/i);assert.notEqual(scheduledCheckin.runId,manualCheckin.runId);
 const sendClaim=JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-send:owner:${goal.jobId}:scheduled:${scheduledFor}`)!.value)) as Data;
 assert.equal(sendClaim.sourcePath,GOAL_RUN_SOURCE_PATHS.serviceGoals);assert.equal(sendClaim.runId,scheduledCheckin.runId);assert.equal(sendClaim.scheduledFor,scheduledFor);
 const linkedRun=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=? AND kind=?').get(`job-run:${goal.jobId}:${scheduledFor}`,'job-run')!.data)) as Data;
 assert.equal(linkedRun.goalCheckinSourcePath,GOAL_RUN_SOURCE_PATHS.serviceGoals);assert.equal(linkedRun.goalCheckinRunId,scheduledCheckin.runId);
 assert.equal((await getJob('owner',unrelated.id))?.nextRunAt,Date.parse('2026-03-02T09:00:00Z'));
 assert.equal(Number(sqlite.prepare("SELECT count(*) n FROM records WHERE owner='owner' AND kind='job-run' AND json_extract(data,'$.jobId')=?").get(unrelated.id)!.n),0);
 assert.equal(JSON.parse((await (await import('../lib/oron/store.ts')).keyGet('last-goal-tick:owner'))!).result.sent,1);
});
test('the due occurrence carries its server-created route attribution into the executor',async t=>{
 await fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 const scheduledFor=Date.parse('2026-03-02T09:00:00Z'),now=scheduledFor+1_000;
 let observed:Data|undefined;
 const report=await tickJobs('owner',now,async(_owner,_job,context)=>{observed=context as unknown as Data;},GOAL_RUN_SOURCE_PATHS.serviceGoals);
 assert.equal(report.sent,1);
 assert.equal(observed?.sourcePath,GOAL_RUN_SOURCE_PATHS.serviceGoals);
 assert.match(String(observed?.runId),/^[0-9a-f-]{36}$/i);
 assert.equal(observed?.jobRunId,`job-run:${goal.jobId}:${scheduledFor}`);
 assert.equal(observed?.scheduledFor,scheduledFor);
});
test('the general job pass preserves verified scheduler credential evidence for a due goal',async t=>{
 const {sqlite}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Scheduler fallback evidence',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 const scheduledFor=Date.parse('2026-03-02T09:00:00Z'),credential={credentialLabel:'Oron wake-up scheduler credential' as const,requestNonce:'ab'.repeat(16),signedTimestamp:Math.floor(scheduledFor/1000)};
 const report=await tickJobs('owner',scheduledFor+1_000,undefined,GOAL_RUN_SOURCE_PATHS.schedulerIngress,credential);
 assert.equal(report.sent,1);
 const checkin=(await listGoals('owner')).find(item=>item.id===goal.id)!.lastCheckin as Data;
 assert.equal(checkin.sourcePath,GOAL_RUN_SOURCE_PATHS.schedulerIngress);assert.deepEqual(checkin.schedulerCredential,{credentialLabel:credential.credentialLabel});
 const durable=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE kind=? AND id=?').get('goal-checkin-run',checkin.runId)!.data)) as Data;
 assert.deepEqual(durable.schedulerCredential,credential);
});
test('a concurrent broad tick cannot overwrite the goal-only send claim that won',async t=>{
 const {telegram,sqlite}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 const scheduledFor=(await getJob('owner',goal.jobId))!.nextRunAt!,now=scheduledFor+1_000;
 let started!:()=>void,release!:()=>void;const sendStarted=new Promise<void>(resolve=>{started=resolve;}),holdSend=new Promise<void>(resolve=>{release=resolve;});
 globalThis.fetch=(async(input,init)=>{if(String(input).startsWith('https://api.telegram.org/')){telegram.push(JSON.parse(String(init?.body)).text);started();await holdSend;return Response.json({ok:true,result:{message_id:telegram.length}});}throw new Error(`unexpected fetch ${String(input)}`);}) as typeof fetch;
 const goalOnly=serviceGoalTick('owner',now,GOAL_RUN_SOURCE_PATHS.serviceGoals);
 await sendStarted;
 const broad=await tickJobs('owner',now,undefined,GOAL_RUN_SOURCE_PATHS.serviceTick);
 assert.equal(broad.sent,0,'the broad runner cannot claim the already-running occurrence');assert.equal(telegram.length,1);
 release();const receipt=await goalOnly;assert.equal(receipt.result?.sent,1);
 const scheduledCheckin=(await listGoals('owner'))[0]!.lastCheckin as Data;
 const claim=JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-send:owner:${goal.jobId}:scheduled:${scheduledFor}`)!.value)) as Data;
 const jobRun=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=? AND kind=?').get(`job-run:${goal.jobId}:${scheduledFor}`,'job-run')!.data)) as Data;
 assert.equal(scheduledCheckin.sourcePath,GOAL_RUN_SOURCE_PATHS.serviceGoals);assert.equal(claim.sourcePath,scheduledCheckin.sourcePath);assert.equal(jobRun.goalCheckinSourcePath,scheduledCheckin.sourcePath);
 assert.equal(claim.runId,scheduledCheckin.runId);assert.equal(jobRun.goalCheckinRunId,scheduledCheckin.runId);assert.equal(claim.jobRunId,`job-run:${goal.jobId}:${scheduledFor}`);assert.equal(claim.scheduledFor,scheduledFor);
});
test('a claimed occurrence invalidated by a schedule edit cannot create a send claim or attribution',async t=>{
 const {telegram,sqlite}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 const scheduledFor=(await getJob('owner',goal.jobId))!.nextRunAt!;
 sqlite.prepare('UPDATE records SET data=json_set(data,\'$.nextRunAt\',?) WHERE id=? AND kind=\'job\'').run(scheduledFor+60_000,goal.jobId);
 const attribution={sourcePath:GOAL_RUN_SOURCE_PATHS.serviceGoals,runId:crypto.randomUUID(),scheduledFor,jobRunId:`job-run:${goal.jobId}:${scheduledFor}`};
 assert.equal(await sendGoalCheckin('owner',goal.id,goal.jobId,undefined,undefined,attribution),'inactive');
 assert.equal(telegram.length,0);assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-send:owner:${goal.jobId}:scheduled:${scheduledFor}`),undefined);
 assert.equal(sqlite.prepare('SELECT id FROM records WHERE id=? AND kind=\'goal-checkin-run\'').get(attribution.runId),undefined);
});
test('a pause and schedule edit immediately before the final send-claim fence prevents delivery',async t=>{
 const {telegram,sqlite}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 const scheduledFor=(await getJob('owner',goal.jobId))!.nextRunAt!,now=scheduledFor+1_000;
 const realDb=environment.DB as {prepare:(sql:string)=>{bind:(...values:SQLInputValue[])=>Data};batch:(statements:unknown[])=>Promise<unknown[]>};let interleaved=false;
 environment.DB={...realDb,prepare(sql:string){if(sql.includes("'goal-checkin-run'")&&!interleaved){interleaved=true;sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','paused') WHERE id=? AND kind='accountability-goal'").run(goal.id);sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','paused') WHERE id=? AND kind='job'").run(goal.jobId);sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextRunAt',?) WHERE id=? AND kind='job'").run(scheduledFor+60_000,goal.jobId);}return realDb.prepare(sql);}};
 try{
  const result=await serviceGoalTick('owner',now,GOAL_RUN_SOURCE_PATHS.serviceGoals);
  assert.equal(result.result?.sent,0);assert.equal(result.result?.skipped,1);assert.equal(telegram.length,0);assert.equal(interleaved,true);
 }finally{environment.DB=realDb;}
 const jobRun=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=? AND kind=?').get(`job-run:${goal.jobId}:${scheduledFor}`,'job-run')!.data)) as Data;
 assert.equal(jobRun.goalCheckinSourcePath,undefined);assert.equal(jobRun.goalCheckinRunId,undefined);
 assert.equal(sqlite.prepare("SELECT id FROM records WHERE kind='goal-checkin-run' AND json_extract(data,'$.goalId')=?").get(goal.id),undefined);
 assert.equal(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-send:owner:${goal.jobId}:scheduled:${scheduledFor}`),undefined);
});
test('manual and scheduled sends keep separate claims and each claim records its own route',async t=>{
 const {telegram,sqlite}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 const scheduledFor=(await getJob('owner',goal.jobId))!.nextRunAt!,now=scheduledFor+1_000,manualId=crypto.randomUUID();
 let firstStarted!:()=>void,secondStarted!:()=>void,release!:()=>void;let sends=0;
 const firstSend=new Promise<void>(resolve=>{firstStarted=resolve;}),bothSends=new Promise<void>(resolve=>{secondStarted=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
 globalThis.fetch=(async(input,init)=>{if(String(input).startsWith('https://api.telegram.org/')){telegram.push(JSON.parse(String(init?.body)).text);sends++;if(sends===1)firstStarted();if(sends===2)secondStarted();await hold;return Response.json({ok:true,result:{message_id:sends}});}throw new Error(`unexpected fetch ${String(input)}`);}) as typeof fetch;
 const manual=checkGoalNow('owner',goal.id,goal.version,manualId);await firstSend;
 const scheduled=serviceGoalTick('owner',now,GOAL_RUN_SOURCE_PATHS.serviceGoals);await bothSends;
 assert.equal(telegram.length,2,'manual and scheduled claims are intentionally independent');release();
 assert.deepEqual(await manual,{sent:true});assert.equal((await scheduled).result?.sent,1);
 const claims=[
  JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-send:owner:${goal.jobId}:manual:${manualId}`)!.value)) as Data,
  JSON.parse(String(sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-send:owner:${goal.jobId}:scheduled:${scheduledFor}`)!.value)) as Data,
 ];
 assert.equal(claims[0]?.sourcePath,GOAL_RUN_SOURCE_PATHS.manualGoalCheck);assert.equal(claims[1]?.sourcePath,GOAL_RUN_SOURCE_PATHS.serviceGoals);
 assert.notEqual(claims[0]?.runId,claims[1]?.runId);assert.equal(Number(sqlite.prepare("SELECT count(*) n FROM records WHERE kind='goal-checkin-run' AND json_extract(data,'$.goalId')=?").get(goal.id)!.n),2);
});
test('an accepted scheduled check-in is never resent if its sent receipt write fails',async t=>{
 const {telegram}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',timeZone:'Europe/London',schedule:{type:'daily',time:'09:00'}},T0);
 const realDb=environment.DB as {prepare:(sql:string)=>{bind:(...values:SQLInputValue[])=>Data};batch:(statements:unknown[])=>Promise<unknown[]>};
 environment.DB={...realDb,prepare(sql:string){const statement=realDb.prepare(sql);return {bind(...values:SQLInputValue[]){const bound=statement.bind(...values) as {run:()=>Promise<unknown>;first?:()=>Promise<unknown>;all?:()=>Promise<unknown>};if(sql.includes('ON CONFLICT(key) DO UPDATE')&&String(values[0]).startsWith('goal-send:')&&JSON.parse(String(values[1])).status==='sent')return {run:async()=>{throw new Error('receipt storage unavailable');},first:bound.first,all:bound.all};return bound;}};}};
 try{
  const first=await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'),GOAL_RUN_SOURCE_PATHS.serviceGoals);
  assert.equal(first.result?.uncertain,1);assert.equal(telegram.length,1);
  const lastCheckin=(await listGoals('owner'))[0]!.lastCheckin as Data;
  assert.equal(lastCheckin.sourcePath,GOAL_RUN_SOURCE_PATHS.serviceGoals);assert.equal(lastCheckin.status,'uncertain');
 }finally{environment.DB=realDb;}
 const retry=await serviceGoalTick('owner',Date.parse('2026-03-02T09:01:00Z'),GOAL_RUN_SOURCE_PATHS.serviceGoals);
 assert.equal(retry.result?.due,0);assert.equal(telegram.length,1);
});
test('a definite manual Telegram rejection is not labelled uncertain and a fresh request may retry',async t=>{
 const {telegram}=fixture(t);await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Study',nextStep:'Read a page',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 let rejectSend=true;
 globalThis.fetch=(async(input,init)=>{if(String(input).startsWith('https://api.telegram.org/')){if(String(input).endsWith('/sendMessage')&&rejectSend){rejectSend=false;return Response.json({ok:false,error_code:400,description:'Bad Request'}, {status:400});}if(String(input).endsWith('/sendMessage')){telegram.push(JSON.parse(String(init?.body)).text);return Response.json({ok:true,result:{message_id:telegram.length}});}}throw new Error(`unexpected fetch ${String(input)}`);}) as typeof fetch;
 const requestId=crypto.randomUUID();await assert.rejects(()=>checkGoalNow('owner',goal.id,goal.version,requestId),/delivery|send|check-in/i);
 const manualKey=JSON.parse(String((await (await import('../lib/oron/store.ts')).keyGet(`goal-manual:owner:${requestId}`)))) as Data;
 assert.equal(manualKey.status,'failed');assert.equal(manualKey.sourcePath,GOAL_RUN_SOURCE_PATHS.manualGoalCheck);
 const failed=(await listGoals('owner'))[0]!.lastCheckin as Data;assert.equal(failed.sourcePath,GOAL_RUN_SOURCE_PATHS.manualGoalCheck);assert.equal(failed.status,'failed');
 const retryId=crypto.randomUUID();assert.deepEqual(await checkGoalNow('owner',goal.id,goal.version,retryId),{sent:true});
 assert.deepEqual(await checkGoalNow('owner',goal.id,goal.version,retryId),{sent:true});assert.equal(telegram.length,1);
});
test('goal delivery honors quiet hours and waits for a complete Telegram pairing',async t=>{
 const {telegram}=fixture(t);await saveSettings('owner',{telegramChatId:'1',timeZone:'Europe/London',quietHours:{start:'22:00',end:'07:00'}});
 const goal=await createGoal('owner',{title:'Sleep',nextStep:'Close laptop',tone:'gentle',schedule:{type:'daily',time:'23:00'}},T0);
 assert.equal((await tickJobs('owner',Date.parse('2026-03-02T23:01:00Z'))).deferred,1);assert.equal(telegram.length,0);
 assert.equal((await tickJobs('owner',Date.parse('2026-03-03T07:01:00Z'))).deferred,1);assert.equal((await getJob('owner',goal.jobId))!.nextRunAt,Date.parse('2026-03-02T23:00:00Z'));
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London',quietHours:{start:'22:00',end:'07:00'}});
 assert.equal((await tickJobs('owner',Date.parse('2026-03-03T07:02:00Z'))).sent,1);assert.equal(telegram.length,1);
});
test('a stale Telegram check-in cannot complete a revised goal',async t=>{
 const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 await tickJobs('owner',Date.parse('2026-03-02T09:00:01Z'));
 const edited=await changeGoal('owner',goal.id,{operation:'edit',version:goal.version,title:'Read',nextStep:'Ten pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},Date.parse('2026-03-02T09:01:00Z'));
 await handleUpdate({update_id:81236,message:{message_id:18,date:Math.floor(Date.now()/1000),from:{id:1,is_bot:false},chat:{id:1,type:'private'},text:'done',reply_to_message:{message_id:1}}});
 assert.equal((await listGoals('owner'))[0].version,edited.version);assert.equal((await listGoals('owner'))[0].status,'active');assert.match(telegram.at(-1)!,/changed/i);
});
test('goal deletion refuses a running or uncertain delivery and keeps its data',async t=>{
 const {sqlite}=fixture(t);await saveSettings('owner',{timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'direct',schedule:{type:'daily',time:'09:00'}},T0);
 sqlite.prepare("INSERT INTO records VALUES(?,?,'job-run',?,?,?)").run('test-run','owner',JSON.stringify({jobId:goal.jobId,status:'running'}),T0,T0);
 await assert.rejects(()=>deleteGoal('owner',goal.id,goal.version),/in progress/i);assert.equal((await listGoals('owner')).length,1);assert.ok(await getJob('owner',goal.jobId));
});
test('confirmed deletion waits for manual delivery but can clear a finished uncertain attempt',async t=>{
 fixture(t);const goal=await createGoal('owner',{title:'Read',nextStep:'One page',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const key=`goal-manual:owner:${crypto.randomUUID()}`;
 await keySet(key,JSON.stringify({goalId:goal.id,status:'sending'}));
 await assert.rejects(()=>deleteGoal('owner',goal.id,goal.version),/in progress/i);
 await keySet(key,JSON.stringify({goalId:goal.id,status:'uncertain'}));
 await deleteGoal('owner',goal.id,goal.version);assert.equal((await listGoals('owner')).length,0);
});
test('goal API creates, changes, and deletes only the authenticated owner’s goal',async t=>{
 fixture(t);await saveSettings('owner',{timeZone:'Europe/London'});
 const response=await ROUTE_POST(new Request('https://oron.test/api/goals',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'Read',nextStep:'One page',tone:'gentle',schedule:{type:'daily',time:'09:00'}})}));
 assert.equal(response.status,201);const goal=await response.json() as Data;
 const listResponse=await ROUTE_GET(new Request('https://oron.test/api/goals'));assert.equal(((await listResponse.json()) as Data).goals.length,1);
 const paused=await ROUTE_POST(new Request(`https://oron.test/api/goals/${goal.id}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({operation:'pause',version:goal.version})}));assert.equal(paused.status,200);const updated=await paused.json() as Data;
 const deleted=await ROUTE_POST(new Request(`https://oron.test/api/goals/${goal.id}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({operation:'delete',version:updated.version})}));assert.equal(deleted.status,200);assert.equal((await listGoals('owner')).length,0);
});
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
 assert.equal((await acknowledgeRun('owner',job.id,run.id,true)).acknowledgedAt,at+7_200_000,'repeating the same answer is idempotent and keeps the first acknowledgement');
 await assert.rejects(acknowledgeRun('owner',job.id,run.id,false),/opposite answer/);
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

test('conversational goal setup captures explicit details, reviews Telegram delivery and requires exact confirmation',async()=>{
 const first=accountabilitySetupFromTurn('help me study biology daily at 7pm',null,{timeZone:'Europe/London',telegramReady:false});
 assert.ok(first);assert.equal(first.kind,'reply');assert.equal(first.draft?.goal,'biology');assert.deepEqual(first.draft?.cadence,{type:'daily',time:'19:00'});
 const next=accountabilitySetupFromTurn('read chapter one', {accountabilitySetup:first.draft},{timeZone:'Europe/London',telegramReady:false});
 assert.ok(next);assert.equal(next.draft?.nextStep,'read chapter one');assert.equal(next.draft?.waitingFor,'tone');
 const review=accountabilitySetupFromTurn('gentle',{accountabilitySetup:next.draft},{telegramReady:false});
 assert.ok(review);assert.match(review?.summary??'',/Delivery: Telegram paired chat \(not connected yet/);assert.match(review?.summary??'',/Nothing has been saved or scheduled yet/);
 const notConfirmed=accountabilitySetupFromTurn('yes',{accountabilitySetup:review?.draft??null});assert.ok(notConfirmed);assert.equal(notConfirmed.kind,'reply');assert.equal(notConfirmed.draft?.waitingFor,'confirmation');
 const confirmed=accountabilitySetupFromTurn('confirm goal',{accountabilitySetup:review?.draft??null});assert.ok(confirmed);assert.equal(confirmed.kind,'confirm');
 assert.equal(isAccountabilitySetupIntent('“help me study biology daily at 7pm”'),false);
 assert.equal(isAccountabilitySetupIntent('Summarize this quote: help me study biology daily at 7pm'),false);
 assert.equal(isAccountabilitySetupIntent('This page says: set up a study goal and confirm it'),false);
 const tomorrow=accountabilitySetupFromTurn('help me finish my dissertation tomorrow',null,{timeZone:'Europe/London'});
 assert.ok(tomorrow);assert.equal(tomorrow.draft?.cadence,null,'a one-off relative date never becomes a recurring schedule');
 const bareHour=accountabilitySetupFromTurn('help me study biology daily at 7',null,{timeZone:'Europe/London'});
 assert.ok(bareHour);assert.equal(bareHour.draft?.cadence,null,'an ambiguous hour never defaults to morning or evening');
 const longStart=accountabilitySetupFromTurn('set up a study goal',null);assert.ok(longStart);
 const longAnswer=accountabilitySetupFromTurn('x'.repeat(121),{accountabilitySetup:longStart.draft??null});
 assert.ok(longAnswer);assert.equal(longAnswer.draft?.goal,null);assert.match(longAnswer?.summary??'',/120 characters or fewer/);
 assert.equal(accountabilitySetupFromTurn('cancel goal',{accountabilitySetup:review?.draft??null})?.draft,null);
});

test('F02 setup captures explicitly labeled fields, accepts combined cadence/time zone, and revises review before confirmation',async()=>{
 const title='F02 CONVERSATIONAL SETUP TEST — temporary — 2026-11-02';
 const firstText='I want to set up a temporary study goal for this F02 conversation test: F02 CONVERSATIONAL SETUP TEST — temporary — 2026-11-02. The next step is one short study question.';
 const first=accountabilitySetupFromTurn(firstText,null,{timeZone:'Europe/London'});
 assert.ok(first);assert.equal(first.kind,'reply');assert.equal(first.draft?.goal,title);assert.equal(first.draft?.nextStep,'one short study question');assert.equal(first.draft?.cadence,null);assert.equal(first.draft?.waitingFor,'cadence');
 const combined=accountabilitySetupFromTurn('Weekly on Tuesday at 16:30 Pacific/Auckland.',{accountabilitySetup:first.draft});
 assert.ok(combined);assert.equal(combined.draft?.cadence?.type,'weekly');assert.equal(combined.draft?.timeZone,'Pacific/Auckland');assert.equal(combined.draft?.waitingFor,'tone');
 const review=accountabilitySetupFromTurn('Gentle.',{accountabilitySetup:combined.draft});assert.ok(review);assert.equal(review.draft?.waitingFor,'confirmation');
 const correction=accountabilitySetupFromTurn(`Please set the goal title exactly to: ${title}. Keep the next step as Complete one short study question.`,{accountabilitySetup:review.draft});
 assert.ok(correction);assert.equal(correction.kind,'reply');assert.equal(correction.draft?.goal,title);assert.equal(correction.draft?.nextStep,'Complete one short study question');assert.match(correction.summary,/Nothing has been saved or scheduled yet/);
 const scheduleCorrection=accountabilitySetupFromTurn('Please change the check-in schedule to daily at 19:00 America/New_York.',{accountabilitySetup:correction.draft});
 assert.ok(scheduleCorrection);assert.equal(scheduleCorrection.kind,'reply');assert.equal(scheduleCorrection.draft?.cadence?.type,'daily');assert.equal(scheduleCorrection.draft?.timeZone,'America/New_York');
 const confirm=accountabilitySetupFromTurn('confirm goal',{accountabilitySetup:scheduleCorrection.draft});assert.ok(confirm);assert.equal(confirm.kind,'confirm');
 const natural='I want a temporary weekly study goal for this F02 conversation test. Call it exactly F02 CONVERSATIONAL SETUP TEST — temporary — 2026-11-02. The next step is one short study question.';
 const second=accountabilitySetupFromTurn(natural,null,{timeZone:'Europe/London'});
 assert.ok(second);assert.equal(second.draft?.goal,title);assert.equal(second.draft?.nextStep,'one short study question');assert.equal(second.draft?.cadence,null);
 const explicitZone=accountabilitySetupFromTurn('help me study biology daily at 19:00 America/New_York',null,{timeZone:'Europe/London'});
 assert.ok(explicitZone);assert.equal(explicitZone.draft?.timeZone,'America/New_York','an explicit schedule zone overrides the profile default');
 const unrelatedZone=accountabilitySetupFromTurn('I want to set up a study goal: Compare Pacific/Auckland and UTC. The next step is read one source. Daily at 19:00.',null,{timeZone:'America/Chicago'});
 assert.ok(unrelatedZone);assert.equal(unrelatedZone.draft?.timeZone,'America/Chicago','zones mentioned in goal wording do not override the profile default');
 const punctuated=accountabilitySetupFromTurn('I want to set up a study goal: Prep for Ph.D. exam. The next step is review one question.',null,{timeZone:'Europe/London'});
 assert.ok(punctuated);assert.equal(punctuated.draft?.goal,'Prep for Ph.D. exam');
 const quoted=accountabilitySetupFromTurn('I want a temporary study goal. Call it exactly “Prep for Ph.D. exam.” The next step is review one question.',null,{timeZone:'Europe/London'});
 assert.ok(quoted);assert.equal(quoted.draft?.goal,'Prep for Ph.D. exam.','punctuation inside an exact quoted title is preserved');
 const correctedPunctuation=accountabilitySetupFromTurn('Please set the goal title exactly to “Prep for Ph.D. exam.” and keep the next step as Review the Ph.D. notes.',{accountabilitySetup:{...review.draft,goal:'Old title'}});
 assert.ok(correctedPunctuation);assert.equal(correctedPunctuation.draft?.goal,'Prep for Ph.D. exam.','punctuation inside an exact quoted correction is preserved');assert.equal(correctedPunctuation.draft?.nextStep,'Review the Ph.D. notes');
});

test('replaying one conversational goal proposal returns its existing goal without a second schedule',async t=>{
 const {sqlite}=fixture(t);const proposalId='11111111-1111-4111-8111-111111111111';
 const input={title:'Study biology',nextStep:'Read chapter one',schedule:{type:'daily',time:'09:00'},timeZone:'Europe/London',tone:'gentle'};
 const first=await createGoal('owner',input,T0,proposalId);const replay=await createGoal('owner',input,T0+1,proposalId);
 assert.equal(replay.id,first.id);assert.equal((await listGoals('owner')).length,1);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='job'").get()?.n,1);
});

test('a cancelled confirmation turn cannot claim its proposal or create a goal',async t=>{
 const {sqlite}=fixture(t);const chats=conversationStore(db()),conversation=await chats.create('owner');
 const id=turnRecordId('owner','cancelled-goal-confirmation'),now=Date.now(),proposalId='22222222-2222-4222-8222-222222222222';
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner','agent-run',JSON.stringify({conversationId:conversation.id,status:'pending',fence:1,leaseUntil:now+60_000,privacyRevision:0}),now,now);
 await cancelTurn('owner',id,conversation.id);
 await assert.rejects(()=>createGoal('owner',{title:'Study biology',nextStep:'Read chapter one',schedule:{type:'daily',time:'09:00'},timeZone:'Europe/London',tone:'gentle'},now,proposalId,{id,conversationId:conversation.id,fence:1}),/cancelled/i);
 assert.equal((await listGoals('owner')).length,0);assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind=?').get('owner','job')?.n,0);
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM keys WHERE key=?').get(`accountability-setup:owner:${proposalId}`)?.n,0);
});

test('a cancellation after the guarded goal claim is reconciled by explicit retry without a duplicate',async t=>{
 const {sqlite}=fixture(t);await saveSettings('owner',{timeZone:'Europe/London'});
 const chats=conversationStore(db()),conversation=await chats.create('owner');
 await ask('owner','help me study biology daily at 7pm',false,undefined,conversation.id,{deferMemoryJob:true});
 await ask('owner','do one practice question',false,undefined,conversation.id,{deferMemoryJob:true});
 await ask('owner','gentle',false,undefined,conversation.id,{deferMemoryJob:true});
 const id=turnRecordId('owner','cancel-after-claim'),now=Date.now();
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner','agent-run',JSON.stringify({conversationId:conversation.id,status:'pending',fence:1,leaseUntil:now+60_000,privacyRevision:0}),now,now);
 const database=environment.DB!,originalBatch=database.batch.bind(database);let cancelAfterGoal=false;
 database.batch=async (statements:Parameters<typeof originalBatch>[0])=>{
  const result=await originalBatch(statements);
  if(cancelAfterGoal&&sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='accountability-goal'").get()?.n){cancelAfterGoal=false;await cancelTurn('owner',id,conversation.id);}
  return result;
 };
 t.after(()=>{database.batch=originalBatch;});cancelAfterGoal=true;
 await assert.rejects(()=>ask('owner','confirm goal',false,undefined,conversation.id,{turn:{id,conversationId:conversation.id,fence:1},deferMemoryJob:true}));
 assert.equal((await listGoals('owner')).length,1,'the goal claim won before cancellation and is durable');
 const recovered=await ask('owner','confirm goal',false,undefined,conversation.id,{deferMemoryJob:true});
 assert.match(recovered.reply.summary,/Goal saved and check-in schedule created/);
 assert.equal((await listGoals('owner')).length,1,'retry returns the same proposal goal');
});

test('the chat setup draft stays in its conversation and saves only after its exact confirmation',async t=>{
 const {telegram,sqlite}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{timeZone:'Europe/London',telegramChatId:'1',telegramUserId:'1'});
 const chats=conversationStore(db()),first=await chats.create('owner'),other=await chats.create('owner');
 const start=await ask('owner','help me study biology daily at 7pm',false,undefined,first.id,{deferMemoryJob:true});
 assert.match(start.reply.summary,/What is one small next step/);
 const [draft]=await chats.messages('owner',first.id,null,10).then(result=>(result?.messages||[]).filter(message=>message.role==='assistant').slice(-1));
 assert.equal((draft as Data).accountabilitySetup.goal,'biology');
 await assert.rejects(()=>ask('owner','confirm goal',false,undefined,other.id,{deferMemoryJob:true}));
 assert.equal((await listGoals('owner')).length,0,'a confirmation in another conversation has no proposal to commit');
 await ask('owner','do one practice question',false,undefined,first.id,{deferMemoryJob:true});
 const tone=await ask('owner','gentle',false,undefined,first.id,{deferMemoryJob:true});assert.match(tone.reply.summary,/confirm goal/);
 const declined=await ask('owner','yes',false,undefined,first.id,{deferMemoryJob:true});assert.match(declined.reply.summary,/Nothing has been saved yet/);
 assert.equal((await listGoals('owner')).length,0);
 const saved=await ask('owner','confirm goal',false,undefined,first.id,{deferMemoryJob:true});
 assert.match(saved.reply.summary,/Goal saved and check-in schedule created for your paired Telegram chat/);assert.equal((await listGoals('owner')).length,1);
 const goal=(await listGoals('owner'))[0];assert.ok(goal.nextCheckAt);
 const tick=await serviceGoalTick('owner',goal.nextCheckAt!+1_000);
 assert.equal(tick.result?.sent,1);assert.equal(telegram.length,1);assert.match(telegram[0],/\n\nbiology\nNext step: do one practice question/);
 const binding=sqlite.prepare("SELECT key,value FROM keys WHERE key LIKE 'goal-checkin:owner:%'").get() as Data;
 assert.ok(binding,'the scheduled Telegram message is bound to its goal revision');const checkinId=Number(String(binding.key).split(':').at(-1));
 await handleUpdate({update_id:99001,message:{message_id:5,from:{id:1},chat:{id:1,type:'private'},date:Math.floor(Date.now()/1_000),text:'done',reply_to_message:{message_id:checkinId+100}}});
 assert.equal((await listGoals('owner'))[0].status,'active','an unrelated reply target cannot update the goal');
 await handleUpdate({update_id:99002,message:{message_id:6,from:{id:1},chat:{id:1,type:'private'},date:Math.floor(Date.now()/1_000),text:'done',reply_to_message:{message_id:checkinId}}});
 assert.equal((await listGoals('owner'))[0].status,'completed','only a reply to the exact delivered check-in updates the created goal');
});

test('check-in replies put safety wording before any goal update, support partial and struggling replies without recording, and allow plan revision',async t=>{
 const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'))).result?.sent,1);
 assert.match(telegram[0],/^Checking in, no pressure if plans changed\. How did it go\?\n\nRead\nNext step: Five pages\n\n/);assert.match(telegram[0],/tell me what got in the way/);assert.doesNotMatch(telegram[0],/—/);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:01:00Z');t.after(()=>{Date.now=realNow;});
 let updateId=70000,messageId=40;
 const reply=async(text:string)=>{await handleUpdate({update_id:++updateId,message:{message_id:++messageId,date:Math.floor(Date.now()/1000),from:{id:1,is_bot:false},chat:{id:1,type:'private'},text,reply_to_message:{message_id:1}}});return (await listGoals('owner'))[0]!;};
 let state=await reply('done but honestly I want to kill myself');
 assert.equal(telegram.at(-1),SAFETY_REPLY,'safety wording wins over a done keyword in the same message');assert.equal(state.status,'active');assert.equal(state.lastResponse,null);assert.equal(state.version,goal.version);
 assert.doesNotMatch(SAFETY_REPLY,/monitor you and|will contact|I will check on you|—/);assert.match(SAFETY_REPLY,/local emergency services/);
 state=await reply('did half of it');
 assert.match(telegram.at(-1)!,/Progress counts/);assert.match(telegram.at(-1)!,/nothing is recorded yet/);assert.equal(state.lastResponse,null);assert.equal(state.version,goal.version);
 state=await reply("couldn't, too much this week");
 assert.match(telegram.at(-1)!,/a missed step is not a failure/);assert.match(telegram.at(-1)!,/smaller next step/);assert.equal(state.lastResponse,null);assert.equal(state.status,'active');
 state=await reply('next step: read two pages');
 assert.equal(state.nextStep,'read two pages');assert.equal(telegram.at(-1),'Updated. Next step: read two pages');assert.notEqual(state.version,goal.version);assert.equal(state.lastResponse,null);
 state=await reply('later');
 assert.equal(state.lastResponse,'deferred','a reply-driven revision keeps the same check-in thread usable');assert.match(telegram.at(-1)!,/No worries/);
 state=await reply('daily at 19:00');
 assert.deepEqual(state.schedule,{type:'daily',time:'19:00'});assert.equal(telegram.at(-1),'Check-ins now daily at 19:00 (Europe/London)');assert.equal((await getJob('owner',goal.jobId))!.nextRunAt,Date.parse('2026-03-02T19:00:00Z'));
 state=await reply('weekly on Tuesday at 6pm America/New_York');
 assert.deepEqual(state.schedule,{type:'weekly',time:'18:00',weekday:2});assert.equal(state.timeZone,'America/New_York');assert.equal(telegram.at(-1),'Check-ins now weekly on Tuesday at 18:00 (America/New_York)');
 state=await reply('direct');
 assert.equal(state.tone,'direct');assert.equal(telegram.at(-1),'Tone set to direct');
 assert.equal(telegram.length,9,'every recognised reply gets exactly one deterministic answer');
 const web=await changeGoal('owner',goal.id,{operation:'edit',version:state.version,nextStep:'one page'},Date.now());
 state=await reply('done');
 assert.equal(state.status,'active');assert.equal(state.version,web.version);assert.match(telegram.at(-1)!,/That check-in changed/,'a web revision still makes the delivered check-in stale');
});
test('check-in reply classification keeps a narrow safety boundary and leaves ambiguous language on the general route',()=>{
 const kinds=(texts:string[])=>texts.map(text=>classifyCheckinReply(text).kind);
 assert.deepEqual(kinds(['I want to end it all','thinking about hurting myself','self-harm again','I don’t want to wake up tomorrow','done, ending it all tonight','skip. suicidal today']),Array(6).fill('safety'));
 assert.deepEqual(kinds(['this deadline is killing me','dead tired after practice lol','I could die of boredom','my phone died so I missed it','can you remind me what the chapter covered?','not sure']),Array(6).fill('unknown'),'figurative or unrelated wording is not treated as a safety match and not as a goal update');
 assert.deepEqual(kinds(['Done!','not yet','skip this','Stop','pause']),['done','defer','skip','stop','pause']);
 assert.deepEqual(kinds(['started but ran out of time','made some progress','nope','didn’t get to it','too tired']),['partial','partial','struggling','struggling','struggling']);
 assert.deepEqual(classifyCheckinReply('change next step to "read one page"'),{kind:'next-step',nextStep:'"read one page"'},'next-step payloads are kept literal');
 assert.deepEqual(kinds(['do not change my schedule to daily at 9am','can I do daily at 9am?','I cannot do daily at 9am','she said "daily at 9am" lol','later, maybe daily at 9am','daily at 9am would be nice','don’t make it direct','is gentle better?','next step isn’t clear','next step: what was it again?','never mind the next step: skip it']),Array(11).fill('unknown'),'negations, questions, quoted or trailing mentions and mixed intent are not revisions');
 assert.deepEqual(kinds(['change to daily at 9am','switch my check-ins to weekly on Monday at 7pm Europe/London','daily at 09:00.','set it to direct','change tone to gentle please']),['cadence','cadence','cadence','tone','tone']);
 assert.deepEqual(classifyCheckinReply('daily at 7'),{kind:'unknown'},'a bare hour without am/pm or minutes is not a cadence change');
 assert.deepEqual(classifyCheckinReply('be more gentle'),{kind:'tone',tone:'gentle'});
});
test('a failed Telegram delivery exposes its reason on the goal without changing the goal state',async t=>{
 const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const okFetch=globalThis.fetch;globalThis.fetch=(async(url,init)=>{if(String(url).endsWith('/sendMessage'))return Response.json({ok:false,error_code:403,description:'Forbidden: bot was blocked by the user'},{status:403});return okFetch(url,init);}) as typeof fetch;
 const receipt=await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'));globalThis.fetch=okFetch;
 assert.equal(receipt.result?.sent,0);assert.equal((receipt.result?.failed??0)+(receipt.result?.uncertain??0),1);assert.equal(telegram.length,0);
 const goal=(await listGoals('owner'))[0]!;
 assert.ok(goal.lastDelivery==='failed'||goal.lastDelivery==='uncertain',goal.lastDelivery??'none');assert.ok(goal.lastDeliveryError&&goal.lastDeliveryError.length>0,'the Goals panel can show why delivery did not complete');
 assert.equal(goal.status,'active');assert.equal(goal.lastResponse,null,'a delivery failure is never recorded against the person');
});

test('a stale Telegram check-in cannot revise or act on a goal changed on the web, and reply-driven rebinding never regresses the fence',async t=>{
 const {telegram,sqlite}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'))).result?.sent,1);
 const realNow=Date.now;let clock=Date.parse('2026-03-02T09:01:00Z');Date.now=()=>clock;t.after(()=>{Date.now=realNow;});
 let updateId=71000,messageId=60;
 const send=(text:string,replyTo=1)=>handleUpdate({update_id:++updateId,message:{message_id:++messageId,date:Math.floor(Date.now()/1000),from:{id:1,is_bot:false},chat:{id:1,type:'private'},text,reply_to_message:{message_id:replyTo}}});
 const current=async()=>(await listGoals('owner'))[0]!;
 const bound=()=>JSON.parse(String((sqlite.prepare("SELECT value FROM keys WHERE key='goal-checkin:owner:1'").get() as Data).value)) as Data;
 // Web revision after delivery: every reply kind to the old check-in is rejected without mutation.
 const web=await changeGoal('owner',goal.id,{operation:'edit',version:goal.version,nextStep:'one page',tone:'direct',schedule:{type:'weekly',time:'18:00',weekday:4}},Date.now());
 for(const text of ['next step: zero pages','daily at 07:00','gentle','later','skip','done','pause','stop']){
  await send(text);const after=await current();
  assert.match(telegram.at(-1)!,/That check-in changed/,text);assert.equal(after.version,web.version,text);assert.equal(after.nextStep,'one page',text);assert.equal(after.tone,'direct',text);assert.deepEqual(after.schedule,{type:'weekly',time:'18:00',weekday:4},text);assert.equal(after.status,'active',text);assert.equal(after.lastResponse,null,text);
 }
 assert.equal(bound().version,goal.version,'a rejected reply never rebinds the check-in');
 // A fresh check-in for the revised goal: defer first, then revise on the same thread (binding advanced by the defer), then a web edit makes it stale again.
 clock=Date.parse('2026-03-05T18:01:00Z');assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-05T18:00:01Z'))).result?.sent,1);const second=telegram.length;
 await send('later',second);let state=await current();assert.equal(state.lastResponse,'deferred');
 const boundAfterDefer=JSON.parse(String((sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-checkin:owner:${second}`) as Data).value)) as Data;assert.equal(boundAfterDefer.version,state.version,'defer advances the binding to the version it produced');
 await send('next step: half a page',second);state=await current();assert.equal(state.nextStep,'half a page');assert.equal(telegram.at(-1),'Updated. Next step: half a page');
 const web2=await changeGoal('owner',goal.id,{operation:'edit',version:state.version,nextStep:'web wins'},Date.now());
 await send('tone: gentle',second);state=await current();assert.equal(state.version,web2.version);assert.equal(state.nextStep,'web wins');assert.equal(state.tone,'direct');assert.match(telegram.at(-1)!,/That check-in changed/);
 // Concurrent, out-of-order replies to one check-in: exactly one applies and the binding ends on the goal's current version.
 clock=Date.parse('2026-03-12T18:01:00Z');assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-12T18:00:01Z'))).result?.sent,1);const third=telegram.length;const before=telegram.length;
 const replies=await Promise.all([answerGoalCheckin('owner',third,'1','1','next step: A'),answerGoalCheckin('owner',third,'1','1','next step: B'),answerGoalCheckin('owner',third,'1','1','daily at 06:00')]);
 state=await current();assert.equal(telegram.length,before,'direct answers send nothing themselves');
 assert.equal(replies.filter(text=>/That check-in changed/.test(String(text))).length,2,JSON.stringify(replies));
 assert.equal(replies.filter(text=>!/That check-in changed/.test(String(text))).length,1);
 const applied=String(replies.find(text=>!/That check-in changed/.test(String(text))));
 if(applied.startsWith('Updated'))assert.ok(state.nextStep==='A'||state.nextStep==='B');else assert.deepEqual(state.schedule,{type:'daily',time:'06:00'});
 const boundThird=JSON.parse(String((sqlite.prepare('SELECT value FROM keys WHERE key=?').get(`goal-checkin:owner:${third}`) as Data).value)) as Data;
 assert.equal(boundThird.version,state.version,'the binding advances only to the version the winning reply produced');
 await send('done',third);state=await current();assert.equal(state.status,'completed','the thread stays usable after the winning reply');
 await send('later',third);assert.match(telegram.at(-1)!,/That check-in changed/);assert.equal((await current()).status,'completed','nothing acts on a completed goal from the old thread');
});

test('Telegram replies that merely mention a cadence, tone or next step never change the goal, while explicit commands do',async t=>{
 const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'))).result?.sent,1);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:01:00Z');t.after(()=>{Date.now=realNow;});
 let updateId=72000,messageId=80;
 const send=async(text:string)=>{try{await handleUpdate({update_id:++updateId,message:{message_id:++messageId,date:Math.floor(Date.now()/1000),from:{id:1,is_bot:false},chat:{id:1,type:'private'},text,reply_to_message:{message_id:1}}});}catch{/* the general route has no model in this fixture; only the goal state matters here */}return (await listGoals('owner'))[0]!;};
 const mentions=['do not change my schedule to daily at 9am','can I do daily at 9am?','I cannot do daily at 9am','she said "daily at 9am" lol','later, maybe daily at 9am','daily at 9am would be nice','don’t make it direct','is gentle better?','next step isn’t clear','next step: what was it again?','done with daily at 9am?'];
 for(const text of mentions){
  const sent=telegram.length;const state=await send(text);
  assert.equal(state.version,goal.version,text);assert.deepEqual(state.schedule,{type:'daily',time:'09:00'},text);assert.equal(state.tone,'gentle',text);assert.equal(state.nextStep,'Five pages',text);assert.equal(state.status,'active',text);assert.equal(state.lastResponse,null,text);
  assert.ok(!telegram.slice(sent).some(reply=>/Check-ins now|Tone set|Updated\. Next step/.test(reply)),text);
 }
 let state=await send('change to daily at 9am');assert.deepEqual(state.schedule,{type:'daily',time:'09:00'});assert.equal(telegram.at(-1),'Check-ins now daily at 09:00 (Europe/London)');
 state=await send('switch my check-ins to weekly on Monday at 7pm Europe/London');assert.deepEqual(state.schedule,{type:'weekly',time:'19:00',weekday:1});
 state=await send('set it to direct');assert.equal(state.tone,'direct');assert.equal(telegram.at(-1),'Tone set to direct');
 state=await send('next step: email Dr. Lee re: Q3 (draft #2)!');assert.equal(state.nextStep,'email Dr. Lee re: Q3 (draft #2)!','literal next-step punctuation is preserved');assert.equal(telegram.at(-1),'Updated. Next step: email Dr. Lee re: Q3 (draft #2)!');
 state=await send('later');assert.equal(state.lastResponse,'deferred');
});

test('mixed-clause or unrecognised replies reach the general route without touching the goal, while short progress and struggle replies get their deterministic answer',async t=>{
 const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 assert.equal((await serviceGoalTick('owner',Date.parse('2026-03-02T09:00:01Z'))).result?.sent,1);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:01:00Z');t.after(()=>{Date.now=realNow;});
 let updateId=73000,messageId=100;
 const send=async(text:string)=>{const sent=telegram.length;try{await handleUpdate({update_id:++updateId,message:{message_id:++messageId,date:Math.floor(Date.now()/1000),from:{id:1,is_bot:false},chat:{id:1,type:'private'},text,reply_to_message:{message_id:1}}});}catch{/* the general route has no model in this fixture */}return {state:(await listGoals('owner'))[0]!,replies:telegram.slice(sent)};};
 const deterministic=/Progress counts|not a failure|Updated\. Next step|Check-ins now|Tone set|Marked done|No worries|Skipped|paused|stopped/;
 const unchanged=(state:Data,text:string)=>{assert.equal(state.version,goal.version,text);assert.equal(state.nextStep,'Five pages',text);assert.equal(state.status,'active',text);assert.equal(state.lastResponse,null,text);};
 for(const text of ['I did some of it but I have decided to jump off a bridge tonight','could not do it and I have a plan to overdose tonight','did half, and honestly there is no point in any of this anymore','next step: jump off a bridge tonight','next step: take all my pills','started but then everything fell apart and I feel awful','nope. nothing matters']){
  const {state,replies}=await send(text);unchanged(state,text);
  assert.ok(!replies.some(reply=>deterministic.test(reply)),`${text} -> ${JSON.stringify(replies)}`);
  assert.equal(classifyCheckinReply(text).kind,'unknown',text);
 }
 const {replies:safety,state:afterSafety}=await send('done but I want to kill myself');unchanged(afterSafety,'safety');assert.deepEqual(safety,[SAFETY_REPLY]);
 for(const [text,expected] of [['did half','Progress counts'],['started but didn’t finish','Progress counts'],['made some progress','Progress counts'],['couldn’t, too much this week','not a failure'],['too tired today','not a failure'],['nope','not a failure'],['didn’t get to it','not a failure']] as const){
  const {state,replies}=await send(text);unchanged(state,text);assert.equal(replies.length,1,text);assert.match(replies[0],new RegExp(expected),text);
 }
});
