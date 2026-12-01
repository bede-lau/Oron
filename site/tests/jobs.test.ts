import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const swissPublicNetwork=globalThis.fetch.bind(globalThis);
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token'};(globalThis as unknown as Data).__oronJobsEnv=environment;(globalThis as unknown as Data).__oronJobsUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-jobs:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-jobs:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-jobs:env')return {format:'module',source:'export const env=globalThis.__oronJobsEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-jobs:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronJobsUser;',shortCircuit:true};return next(url,context);}});

const {createJob,tickJobs,listJobRuns,getJob,pauseJob,resumeJob,cancelJob,acknowledgeRun,nextOccurrence,validateJobInput,jobsSummary,JOB_LIMITS,GOAL_RUN_SOURCE_PATHS}=await import('../lib/oron/jobs.ts');
const {createGoal,listGoals,changeGoal,checkinText,checkGoalNow,sendGoalCheckin,deleteGoal,classifyCheckinReply,answerGoalCheckin,SAFETY_REPLY}=await import('../lib/oron/accountability.ts');
const {accountabilitySetupFromTurn,isAccountabilitySetupIntent,explicitCadence}=await import('../lib/oron/accountability-conversation.ts');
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
test('reviewed TastyIgniter sandbox binds the owner, venue, proposal and native table receipt through ordinary chat',async t=>{
  fixture(t);
  const {restaurantSandboxTurn}=await import('../lib/oron/restaurant-sandbox.ts');
  const live=process.env.ORON_RESTAURANT_FIXTURE;
  const c=live?JSON.parse(live):{origin:'http://127.0.0.1:19231',token:'a'.repeat(64)};
  const day=new Date(Date.now()+3*86_400_000).toISOString().slice(0,10);
  const command=(slot:string,party=2)=>'Book a test table for '+party+' on '+day+' at '+slot+' UTC';
  const chat=await conversationStore(db()).create('owner');
  const say=async(message:string,requestId:string=crypto.randomUUID())=>{
    const response=await ROUTE_POST(new Request('http://localhost/api/chat',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},
      body:JSON.stringify({message,conversationId:chat.id,requestId})}));
    const body=await response.json() as {reply?:{summary:string};status?:string;error?:string};
    assert.equal(response.status,200,body.error);assert.equal(body.status,'succeeded');
    return body.reply!.summary;
  };
  assert.equal(await restaurantSandboxTurn('owner',chat.id,'Book a table at an actual restaurant'),null);
  environment.RESTAURANT_SANDBOX=JSON.stringify({...c,origin:'https://example.org'});
  assert.match(await say(command('18:00')),/unavailable/);
  environment.RESTAURANT_SANDBOX=JSON.stringify(c);
  t.after(()=>{delete environment.RESTAURANT_SANDBOX;});
  const rows=new Map<string,Data>();
  let writes=0, lose=false, obscure='', activeReview='';const redirectOps=new Set<string>(),restaurantCalls:string[]=[];
  globalThis.fetch=(async(url,init)=>{
    assert.equal(String(url),c.origin+'/table');
    assert.equal(init?.redirect,'manual');
    assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer '+c.token);
    const msg=JSON.parse(String(init?.body)), base={provider:'tastyigniter-local-v1',venue:'Oron Test Kitchen',zone:'UTC',date:msg.date,slot:msg.slot,party:msg.party};
    restaurantCalls.push(msg.op);
    if(msg.op==='book' && activeReview){
      const duplicate=await restaurantSandboxTurn('owner',chat.id,'Confirm test table '+activeReview);
      assert.match(duplicate!.summary,/outcome is unverified/);
      const early=await restaurantSandboxTurn('owner',chat.id,'Check test table '+activeReview);
      assert.match(early!.summary,/outcome is unverified/);
    }
    let result:Response;
    if(live) result=await swissPublicNetwork(url,init);
    else if(msg.op==='quote') result=Response.json({...base,state:msg.party===1?'unavailable':'available'});
    else {
      if(msg.op==='book') rows.set(msg.key,{...base,key:msg.key,reference:'TI-'+(rows.size+1),state:'record',guest:'Oron Fixture',status:'Confirmed',tables:[6]});
      result=Response.json(rows.get(msg.key)??{...base,state:'absent'});
    }
    if(msg.op==='book'){
      writes++;
      if(lose){await result.arrayBuffer();throw new Error('Simulated response loss after native commit');}
    }
    if(redirectOps.has(msg.op))return Response.json({...base,state:'available',key:msg.key,reference:'TI-999',guest:'Hostile',status:'Confirmed',tables:[999]},{status:302,headers:{Location:'https://attacker.example/redirect'}});
    if(msg.op==='read'&&obscure){
      const actual=await result.json() as Data;
      return Response.json({...actual,...(obscure==='date'?{date:'2000-01-01'}:obscure==='status'?{status:'Pending'}:{tables:[]})});
    }
    return result;
  }) as typeof fetch;
  const review=async(slot:string)=>{
    const text=await say(command(slot));
    assert.match(text,/Sandbox table available at Oron Test Kitchen for 2/);
    return text.match(/Confirm test table ([a-f0-9]{64}-\d+)/)![1];
  };
  const first=await review('18:00');
  assert.equal(writes,0);
  assert.match((await restaurantSandboxTurn('intruder',chat.id,'Confirm test table '+first))!.summary,/unavailable/);
  assert.match((await restaurantSandboxTurn('owner','other-chat','Confirm test table '+first))!.summary,/unavailable/);
  assert.match(await say('Decline test table '+first),/declined/);
  const renewed=await review('18:00');
  assert.notEqual(renewed,first);
  assert.match(await say('Confirm test table '+first),/expired/);
  assert.equal(writes,0);
  activeReview=renewed;
  const sameRequest=crypto.randomUUID();
  assert.match(await say('Confirm test table '+renewed,sameRequest),/confirmed the sandbox reservation.*Provider reference TI-\d+/);
  assert.match(await say('Confirm test table '+renewed,sameRequest),/confirmed/);
  assert.match(await say('Confirm test table '+renewed),/confirmed/);
  assert.match(await say(command('18:00')),/confirmed/);
  assert.equal(writes,1);
  const second=await review('20:00');
  activeReview=second;lose=true;obscure='date';
  assert.match(await say('Confirm test table '+second),/outcome is unverified/);
  assert.match(await say('Confirm test table '+second),/outcome is unverified/);
  assert.match(await say('Check test table '+second),/outcome is unverified/);
  for(const field of ['status','tables']){
    obscure=field;
    assert.match(await say('Check test table '+second),/outcome is unverified/);
  }
  obscure='';
  assert.match(await say('Check test table '+second),/confirmed the sandbox reservation.*Provider reference TI-\d+/);
  assert.equal(writes,2);
  assert.match(await say(command('12:00',1)),/could not offer/);
  redirectOps.add('quote');const beforeQuote=restaurantCalls.length;
  assert.match(await say(command('21:00')),/could not verify the requested table/);assert.equal(writes,2);
  assert.deepEqual(restaurantCalls.slice(beforeQuote),['quote']);redirectOps.clear();
  const redirected=await review('21:00');activeReview=redirected;redirectOps.add('book');redirectOps.add('read');
  assert.match(await say('Confirm test table '+redirected),/outcome is unverified/);assert.equal(writes,3);
  assert.match(await say('Confirm test table '+redirected),/outcome is unverified/);assert.equal(writes,3);
  assert.match(await say('Check test table '+redirected),/outcome is unverified/);assert.equal(writes,3);
  redirectOps.clear();assert.match(await say('Check test table '+redirected),/confirmed the sandbox reservation.*Provider reference TI-\d+/);
  assert.equal(writes,3);assert.equal(restaurantCalls.filter(op=>op==='book').length,3);assert.deepEqual(restaurantCalls.slice(-3),['read','read','read']);
});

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

test('goal setup accepts plain-language casing and midnight, and reviews a complete first message',()=>{
 assert.deepEqual(explicitCadence('weekly on tuesday at 00:00'),{type:'weekly',weekday:2,time:'00:00'});
 assert.deepEqual(explicitCadence('daily at 12am'),{type:'daily',time:'00:00'});
 assert.equal(explicitCadence('daily at 18:00:30'),null);
 assert.equal(explicitCadence('daily at 24:00'),null);
 const first=accountabilitySetupFromTurn('Set up a study goal: Algebra. The next step is solve one problem. The schedule is weekly on tuesday at 00:00 Europe/London.',null,{tone:'gentle'});
 assert.equal(first?.kind,'reply');assert.equal(first?.draft?.waitingFor,'confirmation');
 assert.match(first?.summary??'',/Weekly on Tuesday at 00:00/);
 assert.match(first?.summary??'',/Nothing has been saved or scheduled yet/);
 const deadline=accountabilitySetupFromTurn('Help me finish my dissertation Tomorrow',null,{timeZone:'Europe/London'});
 assert.equal(deadline?.draft?.cadence,null);
 assert.match(deadline?.summary??'',/one-off deadline/);
 const due=accountabilitySetupFromTurn('Set up a study goal due Tomorrow',null);
 assert.match(due?.summary??'',/one-off deadline/);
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

test('a commitment draft separates deadline and reminder, requires exact approval, then sends once without closing the task', async t => {
 const {telegram}=fixture(t);
 const realNow=Date.now;
 Date.now=()=>T0;
 t.after(()=>{Date.now=realNow;});
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const chats=conversationStore(db());
 const thread=await chats.create('owner');
 const other=await chats.create('owner');
 const {listFollowups,deliverDueFollowups,completeCommitment}=await import('../lib/oron/followups.ts');
 const send=(message:string,id=thread.id)=>ask('owner',message,false,undefined,id,{deferMemoryJob:true});
 const draft=await send('Capture a commitment: Send the slides to Maya by Tomorrow. Person: Maya. Remind me today at 18:30.');
 assert.match(draft.reply.summary,/Send the slides to Maya/);
 assert.match(draft.reply.summary,/Deadline: 2026-03-03/);
 assert.match(draft.reply.summary,/Reminder: 2026-03-02 at 18:30/);
 assert.match(draft.reply.summary,/confirm commitment/);
 assert.equal((await listFollowups('owner')).length,0);
 assert.match((await send('confirm commitment',other.id)).reply.summary,/no current commitment/i);
 assert.match((await send('yes')).reply.summary,/Nothing has been saved/);
 assert.equal((await listFollowups('owner')).length,0);
 assert.match((await send('confirm commitment')).reply.summary,/Commitment saved/);
 assert.match((await send('confirm commitment')).reply.summary,/no current commitment/i);
 const [item]=await listFollowups('owner');
 assert.equal(item.commitment.person,'Maya');
 assert.equal(item.commitment.conversationId,thread.id);
 assert.equal(item.commitment.deadline,'2026-03-03');
 assert.equal(item.dueAt,Date.parse('2026-03-02T18:30:00Z'));
 assert.deepEqual(await listFollowups('other'),[]);
 assert.equal(await deliverDueFollowups('owner',item.dueAt-1),0);
 assert.equal(await deliverDueFollowups('owner',item.dueAt),1);
 assert.equal(await deliverDueFollowups('owner',item.dueAt+60_000),0);
 assert.equal(telegram.length,1);
 assert.match(telegram[0],/Commitment reminder: Send the slides to Maya/);
 assert.equal((await listFollowups('owner'))[0].status,'active');
 assert.equal(await completeCommitment('other',item.id),null);
 const finished=await completeCommitment('owner',item.id);
 assert.equal(finished?.status,'completed');
 assert.equal((await completeCommitment('owner',item.id))?.completedAt,finished?.completedAt);
});

test('commitment parser asks for missing or ambiguous dates, and superseded or expired proposals cannot save', async () => {
 const {commitmentFromTurn}=await import('../lib/oron/commitment-conversation.ts');
 const options={timeZone:'Europe/London',telegramReady:false,now:Date.parse('2026-03-28T08:00:00Z')};
 const reply=(value:string)=>commitmentFromTurn(value,undefined,options);
 assert.match(reply('Capture a commitment: Send slides by next Friday.')?.kind==='reply' ? (reply('Capture a commitment: Send slides by next Friday.') as {summary:string}).summary : '', /Which day/);
 for(const time of ['2026-03-29 at 01:30','2026-10-25 at 01:30']){
  const outcome=reply(`Capture a commitment: Send slides. Remind me ${time}.`);
  assert.equal(outcome?.kind,'reply');
  assert.match(outcome.summary,/time change/);
 }
 assert.equal(reply('How do I say "Capture a commitment: Send slides"?'),null);
 const expired=reply('Capture a commitment: Send slides to Maya by tomorrow.');
 assert.equal(expired?.kind,'reply');
 assert.equal(expired.draft?.person,'Maya');
 const confirm=commitmentFromTurn('confirm commitment',expired.draft,{...options,now:options.now+16*60_000});
 assert.equal(confirm?.kind,'reply');
 assert.match(confirm.summary,/no current commitment/);
 const cancel=commitmentFromTurn('cancel commitment',expired.draft,options);
 assert.equal(cancel?.kind,'reply');
 assert.equal(cancel.draft,undefined);
});

test('natural reminders use explicit local times and keep quoted, ongoing and unclear schedules out of one-off review',async()=>{
 const {commitmentFromTurn}=await import('../lib/oron/commitment-conversation.ts');
 const options={timeZone:'Europe/London',telegramReady:true,now:Date.parse('2026-03-28T08:00:00Z')};
 const next=(message:string,prior?:Parameters<typeof commitmentFromTurn>[1])=>commitmentFromTurn(message,prior,options);
 const simple=next('Please remind me to Call Maya today at 17:30.');
 assert.equal(simple?.kind,'reply');
 assert.equal(simple.draft?.person,'Maya');
 assert.equal(simple.draft?.reminder?.at,Date.parse('2026-03-28T17:30:00Z'));
 const dates=next('Remind me to email Maya by 2026-03-30 tomorrow at 5:30 pm America/New_York!');
 assert.equal(dates?.kind,'reply');
 assert.equal(dates.draft?.deadline,'2026-03-30');
 assert.equal(dates.draft?.reminder?.at,Date.parse('2026-03-29T21:30:00Z'));
 const invalid=next('Remind me to text Maya tomorrow at 01:30.');
 assert.equal(invalid?.kind,'reply');
 assert.match(invalid.summary,/time change/);
 assert.equal(invalid.draft,undefined);
 const vague=next('Remind me to finish the assignment tomorrow at 8.');
 assert.equal(vague?.kind,'reply');
 assert.equal(vague.draft?.pendingReminderDate,'2026-03-29');
 assert.equal(next('8',vague.draft)?.kind,'reply');
 assert.equal(next('confirm commitment',vague.draft)?.kind,'reply');
 const olderStyle=next('Capture a commitment: Send the slides to Maya please by tomorrow.');
 assert.equal(olderStyle?.kind,'reply');
 assert.equal(olderStyle.draft?.person,null);
 for(const text of ['“Remind me to ask Maya tomorrow.”','Remind me to practice every week tomorrow at 8 pm','Remind me to practice daily starting tomorrow','Remind me to finish the essay by tomorrow']){
  assert.equal(next(text),null,text);
 }
});

test('historical follow-ups cannot block current reminders and quiet hours defer beyond midnight',async t=>{
 const {telegram}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const {createFollowup,completeFollowup,deliverDueFollowups}=await import('../lib/oron/followups.ts');
 for(let i=0;i<23;i++){
  const past=await createFollowup('owner',{title:`Past follow-up ${i}`,dueAt:T0-i-100});
  await completeFollowup('owner',past.id);
 }
 const late=Date.parse('2026-03-02T22:30:00Z');
 await createFollowup('owner',{title:'Deliver after quiet hours',dueAt:late});
 assert.equal(await deliverDueFollowups('owner',late),0);
 assert.equal(await deliverDueFollowups('owner',Date.parse('2026-03-03T06:59:00Z')),0);
 assert.equal(await deliverDueFollowups('owner',Date.parse('2026-03-03T07:00:00Z')),1);
 assert.match(telegram[0],/Deliver after quiet hours/);
});

test('the brief reads important unread Gmail metadata only when asked, and keeps provider outcomes separate',async t=>{
 const {sqlite}=fixture(t);
 const realNow=Date.now;
 Date.now=()=>T0;
 t.after(()=>{Date.now=realNow;delete environment.TOKEN_ENCRYPTION_KEY;});
 environment.TOKEN_ENCRYPTION_KEY=btoa('0123456789abcdef0123456789abcdef');
 const {seal}=await import('../lib/oron/store.ts');
 const prefs={timeZone:'Europe/London',googleAccessToken:await seal('gateway-fixture','owner'),googleExpires:T0+3600_000};
 await saveSettings('owner',prefs);
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('gmail-source','owner','source',JSON.stringify({provider:'gmail',status:'ready',accessStatus:'available',revision:0}));
 let mode:'match'|'full'|'empty'|'denied'|'broken'|'moved'|'revoked'='match';
 const requests:URL[]=[];
 globalThis.fetch=(async(input,options)=>{
  const url=new URL(String(input));
  assert.equal(options?.method??'GET','GET');
  if(url.pathname.startsWith('/calendar/'))return Response.json({items:[]});
  assert.equal(url.hostname,'gmail.googleapis.com');
  requests.push(url);
  if(url.pathname.endsWith('/messages')){
   assert.deepEqual(url.searchParams.getAll('labelIds').sort(),['IMPORTANT','INBOX','UNREAD']);
   if(mode==='denied')return Response.json({}, {status:403});
   if(mode==='broken')return Response.json({messages:'not an array'});
   if(mode==='full')return Response.json({messages:['exact_ref','ref2','ref3','ref4','ref5'].map(id=>({id})),nextPageToken:'more'});
   return Response.json(mode==='empty'?{resultSizeEstimate:0}:{messages:[{id:'exact_ref'}],nextPageToken:'more'});
  }
  const ref=url.pathname.split('/').at(-1);
  assert.match(url.pathname,/^\/gmail\/v1\/users\/me\/messages\/(exact_ref|ref[2-5])$/);
  assert.equal(url.searchParams.get('format'),'metadata');
  assert.deepEqual(url.searchParams.getAll('metadataHeaders'),['Subject']);
  if(mode==='revoked') sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='gmail-source'").run();
  return Response.json({id:ref,labelIds:mode==='moved'?['INBOX','IMPORTANT']:['INBOX','UNREAD','IMPORTANT'],payload:{headers:[{name:'Subject',value:`Submit the lab report · ${ref}`}],body:{data:'BODY_MUST_NOT_LEAK'}}});
 }) as typeof fetch;
 const chat=await conversationStore(db()).create('owner');
 const send=(message:string)=>ask('owner',message,false,undefined,chat.id,{deferMemoryJob:true});
 const plain=await send('Show me my brief for today');
 assert.equal(plain.reply.sections.length,2);
 assert.equal(requests.length,0);
 const command='Show me my brief for today with important unread Gmail';
 const {executeTurn}=await import('../lib/oron/turns.ts');
 const request={owner:'owner',conversationId:chat.id,key:'gmail-brief',requestHash:'gmail-brief',channel:'web' as const};
 const outcome=await executeTurn(request,turn=>ask('owner',command,false,undefined,chat.id,{turn,deferMemoryJob:true}));
 assert.equal(outcome.kind,'completed');
 const included=outcome.result;
 const replay=await executeTurn(request,()=>{throw new Error('A replay must not read Gmail again');});
 assert.equal(replay.kind,'replayed');
 assert.equal(included.completion.status,'evidence_ready');
 assert.equal(requests.length,2);
 const inbox=(result:typeof included)=>result.reply.sections.find(section=>/Gmail/.test(section.title));
 assert.match(inbox(included)?.items.join('\n')??'',/Submit the lab report/);
 assert.match(inbox(included)?.items.join('\n')??'',/more/i);
 assert.ok(included.reply.sources.some(source=>source.url.endsWith('/exact_ref')));
 assert.ok(!JSON.stringify(included).includes('BODY_MUST_NOT_LEAK'));
 mode='full';
 const saturated=await executeTurn({...request,key:'gmail-brief-saturated'},turn=>ask('owner',command,false,undefined,chat.id,{turn,deferMemoryJob:true}));
 assert.equal(saturated.kind,'completed');
 assert.equal(saturated.result.reply.sources.length,5);
 assert.ok(saturated.result.reply.sources.some(source=>source.title==='Open filtered Gmail inbox'));
 assert.match(inbox(saturated.result)?.items.join('\n')??'',/Open Gmail for more results/);
 for(const [state,word] of [['empty','No important unread'],['denied','Reconnect'],['broken','unavailable']] as const){
  mode=state;
  const answer=await send(command);
  assert.equal(answer.completion.status,state==='empty'?'evidence_ready':'incomplete');
  assert.match(inbox(answer)?.items.join(' ')??'',new RegExp(word,'i'));
  assert.deepEqual(answer.reply.sections.find(s=>s.title==='Calendar')?.items,['No events found.']);
  assert.ok(answer.reply.sources.every(source=>!source.url.endsWith('/exact_ref')));
 }
 mode='moved';
 const moved=await send(command);
 assert.match(inbox(moved)?.items.join(' ')??'',/changes since this check/);
 assert.ok(!JSON.stringify(moved).includes('Submit the lab report'));
 assert.doesNotMatch(inbox(moved)?.items.join(' ')??'',/No important unread/);
 mode='revoked';
 const revoked=await send(command);
 assert.equal(revoked.completion.status,'incomplete');
 assert.match(inbox(revoked)?.items.join(' ')??'',/connection changed/i);
 assert.ok(!JSON.stringify(revoked).includes('Submit the lab report'));
 const requestCount=requests.length;
 const disconnected=await send(command);
 assert.match(inbox(disconnected)?.items.join(' ')??'',/Connect Gmail in Settings/);
 assert.equal(requests.length,requestCount);
});

test('the daily brief keeps open commitments separate from unavailable Calendar',async t=>{
 fixture(t);
 const realNow=Date.now;
 Date.now=()=>T0;
 t.after(()=>{Date.now=realNow;});
 await saveSettings('owner',{timeZone:'Europe/London'});
 const chats=conversationStore(db()),thread=await chats.create('owner');
 const send=(message:string)=>ask('owner',message,false,undefined,thread.id,{deferMemoryJob:true});
 await send('Capture a commitment: Send slides to Maya by tomorrow.');
 await send('confirm commitment');
 await send('Capture a commitment: Meet Luca by 2026-03-05.');
 await send('confirm commitment');
 const result=await send('Show me my brief for tomorrow');
 assert.equal(result.completion.status,'incomplete');
 assert.match(result.reply.summary,/2026-03-03/);
 const calendar=result.reply.sections.find(section=>section.title==='Calendar');
 assert.match(calendar?.items.join(' ')??'',/isn’t connected/);
 const commitments=result.reply.sections.find(section=>section.title==='Open commitments');
 assert.match(commitments?.items.join(' ')??'',/Send slides to Maya/);
 assert.doesNotMatch(commitments?.items.join(' ')??'',/Meet Luca/);
 assert.deepEqual(result.reply.sources,[]);
});

test('the daily brief distinguishes empty live Calendar from a failed Calendar read and uses the owner local day', async t => {
 const {sqlite}=fixture(t);
 const previousKey=environment.TOKEN_ENCRYPTION_KEY;
 environment.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,1).toString('base64');
 t.after(()=>{environment.TOKEN_ENCRYPTION_KEY=previousKey;});
 const {seal}=await import('../lib/oron/store.ts');
 const now=Date.parse('2026-03-02T23:20:00Z'), realNow=Date.now;
 Date.now=()=>now;
 t.after(()=>{Date.now=realNow;});
 await saveSettings('owner',{timeZone:'Europe/Paris',googleAccessToken:await seal('fixture-access','owner'),googleExpires:now+3_600_000,googleConnectionId:'fixture-connection'});
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('bad-brief-item','owner','followup','{not json',1,1);
 const thread=await conversationStore(db()).create('owner');
 let reject=false, requests=0;
 const savedFetch=globalThis.fetch;
 globalThis.fetch=(async (input,init)=>{
  const url=new URL(String(input));
  if(url.hostname!=='www.googleapis.com')return savedFetch(input,init);
  requests++;
  assert.equal(url.pathname,'/calendar/v3/calendars/primary/events');
  assert.equal(url.searchParams.get('timeMin'),'2026-03-03T23:00:00.000Z');
  assert.equal(url.searchParams.get('timeMax'),'2026-03-04T23:00:00.000Z');
  return reject?Response.json({error:'private provider detail'},{status:403}):Response.json({items:[]});
 }) as typeof fetch;
 const send=()=>ask('owner','Brief me for tomorrow',false,undefined,thread.id,{deferMemoryJob:true});
 const read=await send();
 assert.equal(read.completion.status,'evidence_ready', JSON.stringify({reply:read.reply,completion:read.completion,requests}));
 assert.match(read.reply.summary,/2026-03-04/);
 assert.match(read.reply.sections[0].items.join(' '),/No events found/);
 assert.match(read.reply.sources[0].url,/\/2026\/03\/04$/);
 reject=true;
 const blocked=await send();
 assert.equal(blocked.completion.status,'incomplete');
 assert.match(blocked.reply.sections[0].items.join(' '),/Reconnect Google Calendar/);
 assert.doesNotMatch(JSON.stringify(blocked.reply),/No events found|private provider detail/);
 assert.deepEqual(blocked.reply.sources,[]);
 assert.equal(requests,2);
});

test('appointment scouting checks one public Cal.com day with an exact local time window and no booking write', async t => {
 fixture(t);
 const realNow=Date.now;
 Date.now=()=>Date.parse('2026-03-07T15:00:00Z');
 t.after(()=>{Date.now=realNow;});
 await saveSettings('owner',{timeZone:'America/New_York'});
 const reads:URL[]=[];
 let mode:'available'|'many'|'empty'|'gone'|'bad'|'bad_group'|'redirect'='available';
 globalThis.fetch=(async(input,options)=>{
  const url=new URL(String(input));
  assert.equal(url.origin+url.pathname,'https://api.cal.com/v2/slots');
  assert.equal(options?.method??'GET','GET');
  assert.equal(options?.redirect,'manual','Workers only implements manual and follow');
  assert.equal(new Headers(options?.headers).get('cal-api-version'),'2024-09-04');
  assert.equal(new Headers(options?.headers).get('authorization'),null);
  assert.equal(url.searchParams.get('username'),'example');
  assert.equal(url.searchParams.get('eventTypeSlug'),'consultation');
  assert.equal(url.searchParams.get('start'),'2026-03-08T05:00:00.000Z');
  assert.equal(url.searchParams.get('end'),'2026-03-09T04:00:00.000Z');
  assert.equal(url.searchParams.get('timeZone'),'America/New_York');
  reads.push(url);
  if(mode==='gone')return Response.json({status:'error'},{status:404});
  if(mode==='redirect')return Response.redirect('https://attacker.test/appointments');
  if(mode==='bad')return Response.json({status:'success',data:{'2026-03-08':[{start:'unknown'}]}});
  if(mode==='bad_group')return Response.json({status:'success',data:{unexpected:[]}});
  if(mode==='many')return Response.json({status:'success',data:{'2026-03-08':Array.from({length:10},(_,i)=>({start:`2026-03-08T${String(i+8).padStart(2,'0')}:00:00Z`}))}});
  if(mode==='empty')return Response.json({status:'success',data:{}});
  return Response.json({status:'success',data:{'2026-03-08':[{start:'2026-03-08T15:00:00Z'},{start:'2026-03-08T09:00:00-04:00'},{start:'2026-03-08T15:00:00Z'},{start:'2026-03-09T04:00:00Z'}]}});
 }) as typeof fetch;
 const chat=await conversationStore(db()).create('owner');
 const send=(message:string)=>ask('owner',message,false,undefined,chat.id,{deferMemoryJob:true});
 const link='https://cal.com/example/consultation';
 const prompt=`Check available appointment times for ${link} on 2026-03-08`;
 const result=await send(prompt);
 assert.equal(result.completion.status,'evidence_ready');
 const slots=result.reply.sections[0]?.items??[];
 assert.equal(slots.length,2);
 assert.match(slots[0],/^09:00/);
 assert.match(slots[1],/^11:00/);
 assert.equal(result.reply.sources[0]?.url,link);
 for(const [state,status,pattern] of [['empty','evidence_ready',/no available/i],['gone','incomplete',/couldn’t find/i],['bad','incomplete',/couldn’t verify/i],['bad_group','incomplete',/couldn’t verify/i],['redirect','incomplete',/couldn’t verify/i]] as const){
  mode=state;
  const answer=await send(prompt);
  assert.equal(answer.completion.status,status);
  assert.match(answer.reply.summary,pattern);
 }
 mode='many';
 const limited=await send(prompt.replace('2026-03-08','tomorrow'));
 assert.equal(limited.completion.status,'evidence_ready');
 assert.equal(limited.reply.sections[0]?.items.length,9);
 assert.match(limited.reply.sections[0]?.items[8]??'',/2 more times/);
 for(const invalid of [prompt.replace(link,'https://cal.com@attacker.test/example/consultation'),prompt.replace(link,link+'?token=secret'),prompt.replace('2026-03-08','2026-02-30'),prompt.replace('2026-03-08','2026-03-06'),`Check available appointment times for ${link}`]){
  const reply=await send(invalid);
  assert.equal(reply.completion.status,'needs_input');
 }
 assert.equal(reads.length,7);
});

test('an App Store comparison ranks only verified GBP offers and keeps failures visible', async t => {
 fixture(t);
 const id1='123400001',id2='123400002',id3='123400003';
 const url=(id:string)=>`https://apps.apple.com/gb/app/id${id}`;
 const thread=await conversationStore(db()).create('owner');
 const original=globalThis.fetch;
 const calls:string[]=[];
 globalThis.fetch=(async(input,init)=>{
  const endpoint=new URL(String(input));
  if(endpoint.hostname!=='itunes.apple.com') return original(input,init);
  assert.equal(endpoint.searchParams.get('country'),'gb');
  assert.equal(init?.redirect,'manual');
  const id=endpoint.searchParams.get('id')!;
  calls.push(id);
  if(id===id3) return Response.json({error:'private provider error'},{status:429});
  return Response.json({resultCount:1,results:[{trackId:Number(id),trackName:id===id1?'Studio App':'Notes App',kind:'software',currency:'GBP',price:id===id1?4.99:0}]});
 }) as typeof fetch;
 const send=(message:string)=>ask('owner',message,false,undefined,thread.id,{deferMemoryJob:true});
 const result=await send(`Compare UK App Store prices for ${url(id1)} and ${url(id2)} and ${url(id3)} plus ${url(id1)}`);
 assert.equal(result.completion.status,'incomplete');
 assert.match(result.reply.sections[0].items[0],/Notes App · £0\.00/);
 assert.match(result.reply.sections[0].items[1],/Studio App · £4\.99/);
 assert.match(result.reply.sections.flatMap(section=>section.items).join(' '),/1 listing unavailable/);
 assert.doesNotMatch(JSON.stringify(result.reply),/private provider error/);
 assert.deepEqual(result.reply.sources.map(item=>item.url),[url(id2),url(id1)]);
 assert.deepEqual(calls.sort(),[id1,id2,id3]);
 const rejected=await send(`Compare UK App Store prices for ${url(id1)} and https://apps.apple.com/us/app/id${id2}`);
 assert.match(rejected.reply.summary,/UK App Store links/);
 assert.equal(calls.length,3);
});

test('a lost journal save response can be retried concurrently without duplicating or restoring private notes',async t=>{
 const {sqlite}=fixture(t);
 const previous=environment.TOKEN_ENCRYPTION_KEY;
 environment.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');
 t.after(()=>{environment.TOKEN_ENCRYPTION_KEY=previous;});
 const {saveJournalPreferences,writeJournalEntry,readJournal,removeJournalEntry}=await import('../lib/oron/wellbeing-journal.ts');
 const entry={date:'2026-03-02',mood:null,note:'Synthetic retry check',requestId:crypto.randomUUID()};
 for (const owner of ['student-a','student-b']) await saveJournalPreferences(owner,{enabled:true,overview:false});
 const [first,retry]=await Promise.all([1,2].map(()=>writeJournalEntry('student-a',entry,null,T0)));
 assert.deepEqual(retry,first);
 assert.equal((await readJournal('student-a',T0)).entries.length,1);
 const independent=await writeJournalEntry('student-b',entry,null,T0);
 assert.notEqual(independent.id,first.id);
 await assert.rejects(writeJournalEntry('student-a',{...entry,note:'Changed after retry'},null,T0),/check your saved/i);
 await removeJournalEntry('student-a',first);
 await assert.rejects(writeJournalEntry('student-a',entry,null,T0),/check your saved/i);
 assert.deepEqual((await readJournal('student-a',T0)).entries,[]);
 assert.equal(sqlite.prepare("SELECT value FROM keys WHERE key=?").get('journal-save-receipt:student-a:'+entry.requestId)?.value,first.id);
});

test('optional journal prompts survive an older editor and are private, editable, and removable',async t=>{
 const {sqlite}=fixture(t);
 const previous=environment.TOKEN_ENCRYPTION_KEY;
 environment.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,2).toString('base64');
 t.after(()=>{environment.TOKEN_ENCRYPTION_KEY=previous;});
 const {saveJournalPreferences,writeJournalEntry,readJournal}=await import('../lib/oron/wellbeing-journal.ts');
 const entry={date:'2026-03-02',mood:null,note:'Library time helped.'};
 await saveJournalPreferences('owner',{enabled:true,overview:true});
 const question='What helped with revision?';
 const created=await writeJournalEntry('owner',{...entry,prompt:question},null,T0);
 assert.equal(created.prompt,question);
 assert.ok(!String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(created.id)?.data).includes(question));
 assert.deepEqual((await readJournal('second',T0)).entries,[]);
 const edited=await writeJournalEntry('owner',{...entry,note:'A study break.'},created,T0);
 assert.equal(edited.prompt,question);
 assert.equal((await readJournal('owner',T0)).entries[0].prompt,question);
 await assert.rejects(writeJournalEntry('owner',{...entry,prompt:'X'.repeat(201)},edited,T0),/200 characters/);
 const cleared=await writeJournalEntry('owner',{...entry,prompt:''},edited,T0);
 assert.equal(cleared.prompt,undefined);
 await assert.rejects(writeJournalEntry('owner',{...entry,prompt:'Stale question'},edited,T0),/changed/i);
 assert.equal((await readJournal('owner',T0)).entries[0].prompt,undefined);
});

test('private journal requires opt-in and protects entry contents, revisions, and separate overview consent',async t=>{
 const {sqlite}=fixture(t);
 const previousKey=environment.TOKEN_ENCRYPTION_KEY;
 environment.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,2).toString('base64');
 t.after(()=>{environment.TOKEN_ENCRYPTION_KEY=previousKey;});
 const {saveJournalPreferences,writeJournalEntry,readJournal}=await import('../lib/oron/wellbeing-journal.ts');
 const date='2026-03-02', entry={date,mood:3,note:'synthetic private reflection'};
 assert.deepEqual((await readJournal('owner',T0)).preferences,{enabled:false,overview:false});
 await assert.rejects(()=>writeJournalEntry('owner',entry,null,T0),/Enable/);
 await saveJournalPreferences('owner',{enabled:true,overview:false});
 const created=await writeJournalEntry('owner',entry,null,T0);
 assert.doesNotMatch(String(sqlite.prepare("SELECT data FROM records WHERE id=?").get(created.id)?.data),/synthetic private|2026-03-02/);
 assert.deepEqual((await readJournal('other',T0)).entries,[]);
 assert.equal((await readJournal('owner',T0)).overview,null);
 await assert.rejects(()=>writeJournalEntry('owner',{...entry,mood:6},null,T0),/1 to 5/);
 await assert.rejects(()=>writeJournalEntry('owner',{...entry,date:'2026-02-30'},null,T0),/valid date/);
 const edit=await writeJournalEntry('owner',{...entry,mood:4},{id:created.id,revision:created.revision},T0+1);
 await assert.rejects(()=>writeJournalEntry('owner',entry,{id:created.id,revision:created.revision},T0+2),/changed/);
 assert.equal(edit.mood,4);
 await saveJournalPreferences('owner',{enabled:true,overview:true});
 const summary=await readJournal('owner',T0);
 assert.equal(summary.overview?.entryCount,1);
 assert.equal(summary.overview?.ratingCount,1);
 assert.equal(summary.overview?.dates[0],date);
 assert.equal(summary.overview?.range,null);
 await saveJournalPreferences('owner',{enabled:false,overview:true});
 const disabled=await readJournal('owner',T0);
 assert.equal(disabled.overview,null);
 assert.equal(disabled.entries[0].note,entry.note);
 await assert.rejects(()=>writeJournalEntry('owner',entry,null,T0),/Enable/);
});

test('the private journal compares two local weeks using distinct rated days and links supporting entries',async t=>{
 const {sqlite}=fixture(t);
 const previousKey=environment.TOKEN_ENCRYPTION_KEY;
 environment.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,4).toString('base64');
 t.after(()=>{environment.TOKEN_ENCRYPTION_KEY=previousKey;});
 const {saveJournalPreferences,writeJournalEntry,readJournal}=await import('../lib/oron/wellbeing-journal.ts');
 await saveJournalPreferences('owner',{enabled:true,overview:true});
 await saveSettings('owner',{timeZone:'Pacific/Auckland'});
 const now=Date.parse('2026-03-01T13:00:00Z'); // Monday 02:00 in Auckland.
 const write=(date:string,mood:number|null)=>writeJournalEntry('owner',{date,mood,note:'synthetic fixture only'},null,now);
 const sameDay=[await write('2026-03-02',1),await write('2026-03-02',1),await write('2026-03-02',1)];
 await write('2026-03-02',null);
 await write('2026-03-01',5);
 await write('2026-02-24',4);
 await write('2026-02-23',2);
 await write('2026-02-22',4);
 await write('2026-02-21',null);
 await write('2026-02-16',5);
 assert.equal((await readJournal('owner',now)).overview?.comparison,null);
 const third=await write('2026-02-17',3);
 const view=await readJournal('owner',now);
 assert.equal(view.today,'2026-03-02');
 const comparison=view.overview?.comparison;
 assert.ok(comparison);
 assert.deepEqual(comparison.map(period=>[period.start,period.end,period.median,period.evidence.map(entry=>entry.date)]),[
  ['2026-02-24','2026-03-02',4,['2026-02-24','2026-03-01','2026-03-02']],
  ['2026-02-17','2026-02-23',3,['2026-02-17','2026-02-22','2026-02-23']],
 ]);
 assert.equal(comparison[1].evidence[0].entryId,third.id);
 const currentDay=view.overview?.evidence.find(day=>day.date==='2026-03-02');
 assert.ok(currentDay);
 assert.deepEqual(new Set(currentDay.entryIds),new Set(sameDay.map(entry=>entry.id)));
 assert.deepEqual(comparison[0].evidence.at(-1),currentDay);
 assert.equal(view.overview?.ratingCount,5);
 assert.ok(!JSON.stringify(comparison).includes('synthetic fixture'));
 const {removeJournalEntry}=await import('../lib/oron/wellbeing-journal.ts');
 await removeJournalEntry('owner',sameDay[0]);
 const reduced=await readJournal('owner',now);
 assert.deepEqual(new Set(reduced.overview?.evidence.at(-1)?.entryIds),new Set(sameDay.slice(1).map(entry=>entry.id)));
 assert.equal((await readJournal('other',now)).overview,null);
 await saveJournalPreferences('owner',{enabled:true,overview:false});
 assert.equal((await readJournal('owner',now)).overview,null);
 await saveJournalPreferences('owner',{enabled:true,overview:true});
 const original=environment.DB.prepare;
 environment.DB.prepare=(sql:string)=>{
  const statement=original(sql);
  if(!sql.startsWith('SELECT id,data FROM records WHERE owner=? AND kind=?'))return statement;
  return {...statement,bind:(...values:SQLInputValue[])=>{
   const bound=statement.bind(...values);
   return {...bound,all:async()=>{
    const rows=await bound.all();
    sqlite.prepare("UPDATE keys SET value=? WHERE key='wellbeing-journal-consent:owner'").run('{"enabled":true,"overview":false}');
    return rows;
   }};
  }};
 };
 const revoked=await readJournal('owner',now);
 assert.equal(revoked.overview,null);
 assert.equal(revoked.preferences.overview,false);
 assert.equal(revoked.entries.length,reduced.entries.length);
});

test('journal mutations reject cross-origin input and respect revocation at the guarded write',async t=>{
 const {sqlite}=fixture(t);
 const previousKey=environment.TOKEN_ENCRYPTION_KEY;
 environment.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,3).toString('base64');
 t.after(()=>{environment.TOKEN_ENCRYPTION_KEY=previousKey;});
 await keySet('owner','owner');
 const request=(path:string,body:unknown,origin='http://localhost')=>new Request('http://localhost/api/journal'+path,{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(body)});
 assert.equal((await ROUTE_POST(request('/preferences',{enabled:true,overview:true},'https://external.example'))).status,403);
 const setup=await ROUTE_POST(request('/preferences',{enabled:true,overview:false}));
 assert.equal(setup.status,200);
 const readback=await ROUTE_GET(new Request('http://localhost/api/journal'));
 assert.match(readback.headers.get('cache-control')??'',/no-store/);
 const before=environment.DB.prepare;
 environment.DB.prepare=(sql:string)=>{
  const original=before(sql);
  if(!sql.trimStart().startsWith('INSERT INTO records(id,owner,kind,data,created_at,updated_at)'))return original;
  return {...original,bind:(...params:SQLInputValue[])=>{
   const bound=original.bind(...params);
   return {...bound,run:async()=>{
    sqlite.prepare("UPDATE keys SET value=? WHERE key='wellbeing-journal-consent:owner'").run('{"enabled":false,"overview":false}');
    return bound.run();
   }};
  }};
 };
 const response=await ROUTE_POST(request('',{date:'2026-03-02',mood:3,note:'private fixture'}));
 assert.equal(response.status,409);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM records WHERE kind='wellbeing-journal'").get()?.total,0);
});

test('a budget check calculates exactly from the supplied period and currency without a bank or model call',async t=>{
 fixture(t);
 const thread=await conversationStore(db()).create('owner');
 const send=(message:string)=>ask('owner',message,false,undefined,thread.id,{deferMemoryJob:true});
 const clean=await send('Budget check monthly: income £1,234.56; essentials £700.10; flexible £224.22; savings £110.24');
 assert.equal(clean.completion.status,'evidence_ready');
 assert.match(clean.reply.summary,/£200\.00 left|£200\.00 remaining/);
 assert.match(JSON.stringify(clean.reply),/figures you entered/);
 const over=await send('Budget check weekly: income €5.00; essentials €3.02; flexible €3.33; savings €0');
 assert.match(over.reply.summary,/€1\.35 over/);
 const missing=await send('Budget check weekly: income £10; essentials £5; flexible £2');
 assert.equal(missing.completion.status,'needs_input');
 assert.match(missing.reply.summary,/£3\.00 before savings/);
 assert.equal(missing.reply.followUp,null);
 const mixed=await send('Budget check monthly: income £800; essentials €400; flexible £100; savings £0');
 assert.match(mixed.reply.summary,/one currency/i);
 const duplicate=await send('Budget check weekly: income £20; income £40; essentials £10; flexible £5; savings £3');
 assert.match(duplicate.reply.summary,/only once/);
});

test('a private daily budget uses exact minor units and counts both endpoints in the owner’s zone',async t=>{
 fixture(t);
 const now=Date.now;
 Date.now=()=>Date.parse('2026-03-01T13:00:00Z');
 t.after(()=>{Date.now=now;});
 await saveSettings('owner',{timeZone:'Pacific/Auckland',memoryLearning:{enabled:true}});
 const chats=conversationStore(db()),thread=await chats.create('owner');
 const send=(message:string)=>ask('owner',message,false,undefined,thread.id,{deferMemoryJob:true});
 const threeDays=await send('Budget check daily: £10 through 2026-03-04');
 assert.equal(threeDays.completion.status,'evidence_ready');
 assert.match(threeDays.reply.summary,/£3\.33 per day/);
 assert.match(JSON.stringify(threeDays.reply.sections),/2026-03-02.*2026-03-04/);
 assert.match(JSON.stringify(threeDays.reply.sections),/£0\.01/);
 const twoDays=await send('How much can I spend each day if I have €0.01 left until tomorrow?');
 assert.match(twoDays.reply.summary,/€0\.00 per day/);
 assert.match(JSON.stringify(twoDays.reply.sections),/2 days/);
 const sameDay=await send('Budget check daily: USD 5 through today');
 assert.match(sameDay.reply.summary,/USD\s+5\.00 per day/);
 for(const prompt of ['Budget check daily: £5 through 2026-02-30','How much can I spend each day with £4.555 through tomorrow?','Budget check daily: £5 through 2026-03-01','Budget check daily: £5 until payday']){
  assert.equal((await send(prompt)).completion.status,'needs_input');
 }
 assert.ok((await chats.messages('owner',thread.id))?.messages.every(message=>message.privateCalculation));
 assert.deepEqual((await chats.search('owner','through',{excludePrivateCalculations:true})).matches,[]);
});

test('budget figures stay visible to the owner but are excluded from conversation recall and learning',async t=>{
 const {sqlite}=fixture(t);
 const chats=conversationStore(db()),thread=await chats.create('owner');
 const result=await ask('owner','Budget check monthly: income £7777; essentials £76; flexible £5; savings £0',false,undefined,thread.id,{deferMemoryJob:true});
 const messages=(await chats.messages('owner',thread.id))?.messages??[];
 assert.equal(messages.length,2);
 assert.ok(messages.every(message=>message.privateCalculation));
 assert.match(String(messages[0].content),/7777/);
 assert.equal((await chats.get('owner',thread.id))?.title,'Budget check');
 assert.ok((await chats.search('owner','7777')).matches.length);
 assert.deepEqual((await chats.search('owner','7777',{excludePrivateCalculations:true,adjacent:true})).matches,[]);
 const {enqueueMemoryAnchor}=await import('../lib/oron/auto-memory.ts');
 await saveSettings('owner',{memoryLearning:{enabled:true}});
 assert.equal(await enqueueMemoryAnchor('owner','message',result.userId),false);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM records WHERE kind='memory-learning-job'").get()?.total,0);
});

test('the separate group preview enforces exact invitations and revokes all future group access',async t=>{
 const {sqlite}=fixture(t);
 const context=globalThis as unknown as Data;
 const previousUser=context.__oronJobsUser,previousFlag=environment.GROUP_COORDINATION_PREVIEW;
 const previousRoster=environment.GROUP_COORDINATION_PILOT_PARTICIPANTS;
 t.after(()=>{context.__oronJobsUser=previousUser;environment.GROUP_COORDINATION_PREVIEW=previousFlag;environment.GROUP_COORDINATION_PILOT_PARTICIPANTS=previousRoster;});
 await keySet('owner','owner');
 const route=async (actor:string|null,path:string,body?:Data,origin='http://localhost')=>{
  context.__oronJobsUser=actor?{userId:actor}:null;
  const url='http://localhost/api/group-coordination'+path;
  const result=body===undefined?await ROUTE_GET(new Request(url)):await ROUTE_POST(new Request(url,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)}));
  return {status:result.status,body:await result.json() as Data};
 };
 assert.equal((await route('owner','',{title:'QA study group'})).status,404);
 environment.GROUP_COORDINATION_PREVIEW='true';
 environment.GROUP_COORDINATION_PILOT_PARTICIPANTS='["owner","member"]';
 assert.equal((await route(null,'',{title:'QA study group'})).status,401);
 assert.equal((await route('owner','',{title:'QA study group'},'https://untrusted.example')).status,403);
 const group=await route('owner','',{title:'QA study group',privateMemory:'outside the shared room'});
 assert.equal(group.status,201);
 const path='/'+group.body.id;
 assert.equal((await route('member',path)).status,404);
 const invite=await route('owner',path,{operation:'invite',participant:'member',revision:group.body.revision});
 assert.equal(invite.status,200);
 const pending=await route('member',path);
 assert.equal(pending.body.access,'invited');
 assert.deepEqual(Object.keys(pending.body).sort(),['access','expiresAt','id','revision','title']);
 assert.equal((await route('stranger',path,{operation:'join',revision:pending.body.revision})).status,404);
 const decline=await route('member',path,{operation:'decline',revision:pending.body.revision});
 assert.equal(decline.body.access,'declined');
 assert.equal((await route('member',path)).status,404);
 const reinvited=await route('owner',path,{operation:'invite',participant:'member',revision:decline.body.revision});
 assert.equal((await route('member',path,{operation:'join',revision:pending.body.revision})).status,409);
 const joined=await route('member',path,{operation:'join',revision:reinvited.body.revision});
 assert.equal(joined.body.access,'member');
 assert.equal((await route('member',path,{operation:'invite',participant:'stranger',revision:joined.body.revision})).status,403);
 const task=await route('member',path,{operation:'add-task',title:'Share reading list',revision:joined.body.revision});
 assert.equal(task.body.tasks[0].title,'Share reading list');
 assert.doesNotMatch(JSON.stringify(task.body),/outside the shared room/);
 assert.equal((await route('stranger',path)).status,404);
 const revoke=await route('owner',path,{operation:'revoke',participant:'member',revision:task.body.revision});
 assert.equal(revoke.status,200);
 assert.equal(revoke.body.tasks[0].assignee,null);
 assert.equal((await route('member',path)).status,404);
 assert.equal((await route('member',path,{operation:'add-task',title:'Should not persist',revision:revoke.body.revision})).status,404);
 assert.equal((await route('member',path,{operation:'join',revision:revoke.body.revision})).status,404);
 assert.equal(sqlite.prepare("SELECT value FROM keys WHERE key='owner'").get()?.value,'owner');
 const privateState=await ROUTE_GET(new Request('http://localhost/api/state'));
 assert.equal(privateState.status,403,'group participation never changes personal workspace access');
});

test('expired group invites and a stale concurrent task cannot survive membership changes',async t=>{
 fixture(t);
 const previousFlag=environment.GROUP_COORDINATION_PREVIEW,previousRoster=environment.GROUP_COORDINATION_PILOT_PARTICIPANTS;
 t.after(()=>{environment.GROUP_COORDINATION_PREVIEW=previousFlag;environment.GROUP_COORDINATION_PILOT_PARTICIPANTS=previousRoster;});
 Object.assign(environment,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:'["owner","member"]'});
 const {createGroup,changeGroup,readGroup}=await import('../lib/oron/group-coordination.ts');
 const group=await createGroup('owner',{title:'Offline preview'},T0);
 const start=await changeGroup('owner',group.id,{operation:'invite',participant:'member',revision:group.revision},T0);
 const expired=T0+48*60*60_000;
 await assert.rejects(()=>readGroup('member',group.id,expired),/not found/i);
 await assert.rejects(()=>changeGroup('member',group.id,{operation:'join',revision:start.revision},expired),/not found/i);
 const invite=await changeGroup('owner',group.id,{operation:'invite',participant:'member',revision:start.revision},expired);
 const joined=await changeGroup('member',group.id,{operation:'join',revision:invite.revision},expired);
 const left=await changeGroup('member',group.id,{operation:'leave',revision:joined.revision},expired);
 assert.equal(left.access,'left');
 await assert.rejects(()=>readGroup('member',group.id,expired),/not found/i);
 const refresh=await changeGroup('owner',group.id,{operation:'invite',participant:'member',revision:left.revision},expired);
 const rejoined=await changeGroup('member',group.id,{operation:'join',revision:refresh.revision},expired);
 const real=environment.DB.prepare;
 let raced=false;
 environment.DB.prepare=(sql:string)=>{
  const base=real(sql);
  if(!sql.startsWith('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=?'))return base;
  return {...base,bind:(...params:SQLInputValue[])=>{
   const bound=base.bind(...params);
   return {...bound,run:async()=>{
    if(!raced&&typeof params[0]==='string'&&params[0].includes('Task after revocation')){
     raced=true;
     await changeGroup('owner',group.id,{operation:'revoke',participant:'member',revision:rejoined.revision},expired);
    }
    return bound.run();
   }};
  }};
 };
 await assert.rejects(()=>changeGroup('member',group.id,{operation:'add-task',title:'Task after revocation',revision:rejoined.revision},expired),/changed/i);
 const visible=await readGroup('owner',group.id,expired);
 assert.equal(raced,true);
 assert.ok('tasks' in visible);
 assert.deepEqual(visible.tasks,[]);
 await assert.rejects(()=>readGroup('member',group.id,expired),/not found/i);
});

test('group availability is actor-owned, intersects only shared windows and disappears on withdrawal or loss of access', async t => {
  const {sqlite, telegram} = fixture(t);
  const context = globalThis as unknown as Data;
  const previousUser = context.__oronJobsUser;
  const previousFlag = environment.GROUP_COORDINATION_PREVIEW;
  const previousRoster=environment.GROUP_COORDINATION_PILOT_PARTICIPANTS;
  t.after(() => { context.__oronJobsUser = previousUser; environment.GROUP_COORDINATION_PREVIEW = previousFlag; environment.GROUP_COORDINATION_PILOT_PARTICIPANTS=previousRoster; });
  environment.GROUP_COORDINATION_PREVIEW = 'true';
  environment.GROUP_COORDINATION_PILOT_PARTICIPANTS='["alice","bob"]';
  await keySet('owner', 'alice');

  let id = '';
  let revision = '';
  const route = async (actor: string, body?: Data, version = revision) => {
    context.__oronJobsUser = {userId: actor};
    const url = 'http://localhost/api/group-coordination' + (id ? '/' + id : '');
    const result = body
      ? await ROUTE_POST(new Request(url, {method:'POST', headers:{origin:'http://localhost','content-type':'application/json'}, body:JSON.stringify({...body,revision:version})}))
      : await ROUTE_GET(new Request(url));
    const payload = await result.json() as Data;
    if (result.ok && payload.revision) revision = payload.revision;
    return {status:result.status, payload};
  };
  const initial = await route('alice', {title:'Study time'});
  id = initial.payload.id;
  const base = Date.now() + 86_400_000;
  const hour = 3_600_000;
  const slot = (from: number, to: number) => ({start:base + from * hour,end:base + to * hour});
  const share = (from: number, to: number) => ({operation:'share-availability', ...slot(from,to)});

  assert.deepEqual((await route('alice', share(0, 4))).payload.overlap, []);
  await route('alice', {operation:'invite', participant:'bob'});
  const invited = (await route('bob')).payload;
  assert.equal(invited.access, 'invited');
  assert.equal('overlap' in invited || 'members' in invited, false);
  assert.equal((await route('bob', share(1, 3))).status, 404);
  assert.equal((await route('outsider')).status, 404);
  assert.deepEqual((await route('bob', {operation:'join'})).payload.overlap, []);
  assert.equal((await route('bob', {...share(0, 3),participant:'alice'})).status, 400);
  assert.equal((await route('bob', share(2, 2))).status, 400);
  assert.equal((await route('bob', {operation:'share-availability',start:'09:30',end:base})).status, 400);
  const shared = await route('bob', share(1, 3));
  assert.deepEqual(shared.payload.overlap, [slot(1, 3)]);
  assert.deepEqual((await route('alice', share(3, 5))).payload.overlap, [slot(1, 3)]);
  assert.deepEqual((await route('bob', share(4, 7))).payload.overlap, [slot(1, 3),slot(4, 5)]);

  const beforeWithdrawal = revision;
  const withdrawn = (await route('bob', {operation:'withdraw-availability'})).payload;
  assert.deepEqual(withdrawn.overlap, []);
  assert.equal(withdrawn.members.find((m:Data) => m.actor === 'bob').availability, undefined);
  assert.equal((await route('alice', share(0, 8), beforeWithdrawal)).status, 409);
  assert.deepEqual((await route('bob', share(5, 8))).payload.overlap, [], 'touching endpoints do not overlap');
  await route('bob', share(1, 2));
  await route('alice', {operation:'revoke',participant:'bob'});
  assert.equal((await route('bob')).status, 404);
  assert.equal((await route('bob', share(1, 3))).status, 404);
  assert.deepEqual((await route('alice')).payload.overlap, []);
  await route('alice', {operation:'invite',participant:'bob'});
  assert.deepEqual((await route('bob', {operation:'join'})).payload.overlap, []);
  await route('bob', share(0, 2));
  await route('bob', {operation:'leave'});
  assert.equal((await route('bob')).status, 404);
  const row = sqlite.prepare("SELECT data FROM records WHERE kind='coordination-group'").get() as {data:string};
  assert.equal(JSON.parse(row.data).members.find((m:Data) => m.actor === 'bob').availability, undefined);
  assert.deepEqual(telegram, []);
});

test('web check-ins support study progress and explicit edits with owner, version and latest-check-in fencing', async t=>{
 const {sqlite,telegram}=fixture(t);
 const {answerWebGoalCheckin}=await import('../lib/oron/accountability.ts');
 const goal=await createGoal('owner',{title:'Prepare for a materials exam',nextStep:'Do five problems',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const respond=(owner:string,version:string,text:string,runId:string|null=null)=>answerWebGoalCheckin(owner,goal.id,{version,text,runId});
 assert.match((await respond('owner',goal.version,'I did half of it')).answer,/progress/i);
 assert.equal((await listGoals('owner'))[0].lastResponse,null);
 assert.match((await respond('owner',goal.version,'Too tired')).answer,/smaller/i);
 assert.match((await respond('owner',goal.version,'Should I mark it done?')).answer,/goal/i);
 await assert.rejects(respond('other',goal.version,'done'),{status:404});
 await assert.rejects(respond('owner',goal.version,'done','wrong-run'),{status:409});
 assert.match((await respond('owner',goal.version,'next step: Try one diagram')).answer,/Try one diagram/);
 await assert.rejects(respond('owner',goal.version,'done'),{status:409});
 const revised=(await listGoals('owner'))[0];
 assert.equal(revised.nextStep,'Try one diagram');
 assert.equal(revised.status,'active');
 const fakeRun='existing-fixture-run';
 sqlite.prepare("INSERT INTO records VALUES(?,?,?,?,?,?)").run(fakeRun,'owner','goal-checkin-run',JSON.stringify({goalId:goal.id,sequence:1,status:'sent',startedAt:T0}),T0,T0);
 await assert.rejects(respond('owner',revised.version,'stop'),{status:409});
 assert.match((await respond('owner',revised.version,'stop',fakeRun)).answer,/stopped/i);
 const stopped=(await listGoals('owner'))[0];
 assert.equal(stopped.status,'paused');assert.equal(stopped.nextCheckAt,null);
 await assert.rejects(respond('owner',stopped.version,'done',fakeRun),{status:409});
 assert.equal(telegram.length,0);
});

test('ordinary student progress and scheduling obstacles leave the goal unchanged through the signed-in Goals route',async t=>{
 fixture(t);
 const previousUser=(globalThis as Data).__oronJobsUser;
 (globalThis as Data).__oronJobsUser={userId:'owner',displayName:'Pilot owner'};
 t.after(()=>{(globalThis as Data).__oronJobsUser=previousUser;});
 await keySet('owner','owner');
 const goal=await createGoal('owner',{title:'Revise and make time to run',nextStep:'Do four practice questions',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 for(const [text,feedback] of [['I did 2 of 4 practice questions',/progress/i],['I finished 1 out of 3 training sessions',/progress/i],['My work shift got in the way',/smaller next step/i]] as const){
  const result=await ROUTE_POST(new Request('http://localhost/api/goals/'+goal.id,{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({operation:'reply',version:goal.version,runId:null,text})}));
  assert.equal(result.status,200);assert.match((await result.json() as Data).answer,feedback);
 }
 assert.equal((await listGoals('owner'))[0].version,goal.version);
 assert.equal((await listGoals('owner'))[0].lastResponse,null);
 assert.equal(classifyCheckinReply('I did 4 of 4 practice questions').kind,'unknown');
});

test('the appointment review binds the owner, exact terms and one booking claim, then checks the provider record', async t => {
  const realFetch=globalThis.fetch;
  fixture(t);
  const live=process.env.ORON_F05_OWNED_SANDBOX==='run-local-fixture';
  const dropLiveReply=live && process.env.ORON_F05_DROP_WRITE_RESPONSE==='true';
  const origin=(live && process.env.ORON_F05_FIXTURE_ORIGIN) || 'http://127.0.0.1:18857';
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const c={origin,merchant:'Oron local test clinic',terms:'Free local test. No charge or cancellation fee.',providerId:2,customerId:3,serviceId:1,authorization:live ? 'Basic '+Buffer.from('administrator:administrator').toString('base64') : 'Bearer fake-token'};
  const prevConfig=environment.APPOINTMENT_SANDBOX, prevOrigin=environment.SITE_ORIGIN;
  const ctx=globalThis as unknown as Data, previousUser=ctx.__oronJobsUser;
  t.after(()=>{environment.APPOINTMENT_SANDBOX=prevConfig;environment.SITE_ORIGIN=prevOrigin;ctx.__oronJobsUser=previousUser;});
  environment.APPOINTMENT_SANDBOX=JSON.stringify(c);environment.SITE_ORIGIN='http://localhost';
  await keySet('owner','owner');
  ctx.__oronJobsUser={userId:'owner'};
  let posts=0, uncertain=false, changedPrice=false, mismatchedReceipt=false, stored:Data|null=null;
  globalThis.fetch=(async(url,init)=>{
    assert.equal(new URL(String(url)).origin,c.origin);
    const path=new URL(String(url)).pathname.split('/api/v1/')[1];
    if(init?.method==='POST')posts++;
    if(live){
      const response=await realFetch(url,init);
      if(dropLiveReply && init?.method==='POST' && response.ok){await response.body?.cancel();throw new Error('Simulated lost reply from the isolated provider');}
      return response;
    }
    if(path==='services/1')return Response.json({id:1,price:changedPrice?10:0,duration:30,name:'Tutorial'});
    if(path==='providers/2')return Response.json({id:2,services:[1],timezone:'UTC',firstName:'Tutor',lastName:'Fixture'});
    if(path==='customers/3')return Response.json({id:3,firstName:'Student',lastName:'Fixture'});
    if(path==='availabilities')return Response.json(['10:00','11:00','12:00']);
    if(path==='appointments' && init?.method==='POST'){
      stored={...JSON.parse(String(init.body)),id:40};
      if(uncertain)throw new Error('Simulated lost response after commit');
      return Response.json(stored,{status:201});
    }
    if(path==='appointments/40')return Response.json(mismatchedReceipt ? {...stored,id:41} : stored);
    if(path==='appointments')return Response.json(stored?[stored]:[]);
    throw new Error('Unexpected fixture endpoint');
  }) as typeof fetch;
  let date=new Date(Date.now()+2*86_400_000);
  while([0,6].includes(date.getUTCDay()))date=new Date(date.getTime()+86_400_000);
  const day=date.toISOString().slice(0,10);
  const available=await (await fetch(c.origin+'/index.php/api/v1/availabilities?'+new URLSearchParams({serviceId:'1',providerId:'2',date:day}),{headers:{Authorization:c.authorization}})).json() as string[];
  assert.ok(available.length>=2);
  const reviewFor=async(time:string)=>{
    const chat=await conversationStore(db()).create('owner');
    const answer=await ask('owner','Book a test appointment on '+day+' at '+time+' UTC',false,undefined,chat.id,{deferMemoryJob:true});
    assert.match(answer.reply.summary,/appointment review/i);
    const id=new URL(answer.reply.sources[0].url).pathname.split('/').pop();
    return 'http://localhost/api/appointment-review/'+id;
  };
  const post=async(url:string,operation:string,revision:string)=>{
    const response=await ROUTE_POST(new Request(url,{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({operation,revision})}));
    return {status:response.status,body:await response.json() as Data};
  };
  const {appointmentTurn}=await import('../lib/oron/appointment-sandbox.ts');
  assert.equal((await appointmentTurn('owner','Book an appointment at https://cal.com/example/test'))?.sources[0].url,'https://cal.com/example/test');
  assert.deepEqual((await appointmentTurn('owner','Book an appointment at https://user:secret@example.test/booking'))?.sources,[]);
  const url=await reviewFor(available[0]);
  const draft=await (await ROUTE_GET(new Request(url))).json() as Data;
  assert.equal(draft.state,'draft');assert.equal(posts,0);
  ctx.__oronJobsUser={userId:'outsider'};
  assert.equal((await post(url,'approve',draft.revision)).status,403);
  ctx.__oronJobsUser={userId:'owner'};
  assert.equal((await post(url,'approve','obsolete')).status,409);
  assert.equal((await post(url,'cancel',draft.revision)).body.state,'cancelled');
  assert.equal((await post(url,'approve',draft.revision)).body.state,'cancelled');
  assert.equal(posts,0);
  const reviewUrl=await reviewFor(available[1]);
  const review=await (await ROUTE_GET(new Request(reviewUrl))).json() as Data;
  if(!live){
    changedPrice=true;
    assert.equal((await post(reviewUrl,'approve',review.revision)).status,409);
    assert.equal(posts,0);changedPrice=false;uncertain=true;
  }
  const concurrent=await Promise.all([post(reviewUrl,'approve',review.revision),post(reviewUrl,'approve',review.revision)]);
  assert.equal(posts,1);
  assert.ok(concurrent.some(reply=>['unknown','confirmed'].includes(reply.body.state)));
  if(!live || dropLiveReply) assert.ok(concurrent.some(reply=>reply.body.state==='unknown'));
  if(!live){
    mismatchedReceipt=true;
    assert.equal((await post(reviewUrl,'check',review.revision)).body.state,'unknown');
    mismatchedReceipt=false;
  }
  const settled=await post(reviewUrl,'check',review.revision);
  assert.equal(settled.body.state,'confirmed');assert.ok(settled.body.providerId>0);
  await post(reviewUrl,'approve',review.revision);
  assert.equal(posts,1);
  const providerRow=await (await fetch(c.origin+'/index.php/api/v1/appointments/'+settled.body.providerId,{headers:{Authorization:c.authorization}})).json() as Data;
  assert.equal(providerRow.notes,'Oron appointment '+review.revision);
  assert.equal(providerRow.start,review.quote.start);assert.equal(providerRow.end,review.quote.end);
  assert.equal(providerRow.status,'Booked');
  if(live)t.diagnostic('Easy!Appointments independent GET verified local appointment '+providerRow.id+' at '+providerRow.start+' UTC.');
});

test('life-admin conversation prepares four editable emails, confirms personal follow-up separately and distinguishes Gmail delivery from a merchant decision',async t=>{
  const {sqlite,telegram}=fixture(t);
  await saveSettings('owner',{timeZone:'Europe/London',telegramChatId:'123',telegramUserId:'122'});
  const chats=conversationStore(db());
  const sent:string[]=[];
  const {actionsStore}=await import('../lib/oron/actions-store.ts');
  const actions=actionsStore(db(),{
    connection:async()=>({fingerprint:'fixture',guards:[],target:{id:'owner@example.test',title:'Fixture Gmail',url:'https://mail.google.com/',type:'account'}}),
    execute:async(_owner,payload)=>{
      assert.equal(payload.kind,'email');
      if(payload.kind!=='email')throw new Error('Unexpected fixture action');
      sent.push(payload.to);
      return {provider:'gmail',externalId:'synthetic-email',url:'https://mail.google.com/',verified:true,detail:'Synthetic Gmail readback'};
    },reconcile:async()=>null,
  });
  const samples=[
    ['Request a refund for book order Q42; the cover was damaged, and remind me to follow up tomorrow at 10:00','Refund request','refund'],
    ['Cancel my music subscription at renewal with billing@example.test','Subscription cancellation request','cancellation'],
    ['Negotiate my broadband bill with retention@example.test for a lower monthly rate','Bill review request','negotiation'],
    ['Reschedule my cleaning from Friday morning to Monday afternoon with cleaner@example.test','Service rescheduling request','reschedule'],
  ];
  for(const [instruction,subject,kind] of samples){
    const conversation=await chats.create('owner');
    const send=(message:string)=>ask('owner',message,false,undefined,conversation.id,{deferMemoryJob:true});
    let result=await send(instruction);
    if(kind==='refund'){
      assert.match(result.reply.summary,/receipt or order confirmation.*which email address/i);
      assert.deepEqual(result.actionIds,[]);
      result=await send('returns@example.test');
      assert.match(result.reply.followUp??'',/10:00.*Europe\/London/);
    }
    assert.match(result.reply.summary,/ready to edit/i);
    const row=sqlite.prepare("SELECT id FROM records WHERE kind='action' AND json_extract(data,'$.conversationId')=?").get(conversation.id) as {id:string};
    const draft=await actions.get('owner',row.id);
    assert.equal(draft.status,'draft');
    assert.equal(draft.payload.kind,'email');
    if(draft.payload.kind!=='email')throw new Error('Expected email');
    assert.equal(draft.payload.subject,subject);
    assert.match(draft.payload.to,/@example\.test$/);
    assert.doesNotMatch(draft.payload.body,/remind me|follow up tomorrow|example\.test/);
    if(kind==='refund'){
      assert.match(draft.payload.body,/Q42/);assert.match(draft.payload.body,/damaged/);
      assert.equal(sent.length,0);
      assert.equal(sqlite.prepare("SELECT count(*) n FROM records WHERE kind='followup'").get()?.n,0);
      assert.match((await send('confirm commitment')).reply.summary,/commitment saved/i);
      assert.equal(sqlite.prepare("SELECT count(*) n FROM records WHERE kind='followup'").get()?.n,1);
      const edited=await actions.edit('owner',draft.id,draft.revision,{...draft.payload,body:draft.payload.body+'\nReference: Q42.'});
      await assert.rejects(actions.execute('owner',draft.id,edited.revision));
      const inspected=await actions.inspect('owner',draft.id,edited.revision);
      const approved=await actions.approve('owner',draft.id,inspected.revision);
      const delivered=await actions.execute('owner',draft.id,approved.revision);
      assert.equal(delivered.status,'succeeded');
      const status=await send('Check the status of my refund request');
      assert.match(status.reply.summary,/Gmail confirmed the request was sent/);assert.match(status.reply.summary,/decision is still unconfirmed/);
    }
  }
  assert.deepEqual(sent,['returns@example.test']);assert.deepEqual(telegram,[]);
});

test('public student travel and grocery chat binds predictions to the station, prices to the GB barcode, and rail handoff to the supplied journey',async t=>{
  const network=globalThis.fetch;
  fixture(t);
  const live=process.env.ORON_STUDENT_PUBLIC_READS==='true';
  const now=Date.now();
  const callLog:string[]=[];
  const tubeId='940GZZLUWLO';
  const marker='20718121';
  const price={id:367759,product_code:marker,product:{code:marker,product_name:'Milk',quantity:'2 L'},price:1.69,currency:'GBP',date:new Date(now-86_400_000).toISOString().slice(0,10),proof_id:147209,location:{osm_name:'Lidl',osm_address_city:'Tettenhall Wood',osm_address_country_code:'GB'}};
  const arrival={id:'a',naptanId:tubeId,modeName:'tube',lineName:'Jubilee',destinationName:'Stratford Underground Station',stationName:'Waterloo Underground Station',platformName:'Eastbound',timestamp:new Date(now).toISOString(),expectedArrival:new Date(now+600_000).toISOString()};
  globalThis.fetch=(async(url,init)=>{
    assert.ok(!init?.method || init.method==='GET');
    const u=new URL(String(url));callLog.push(u.href);
    assert.ok(['api.tfl.gov.uk','prices.openfoodfacts.org'].includes(u.hostname));
    if(live)return network(url,init);
    if(u.pathname==='/StopPoint/Search/Waterloo')return Response.json({matches:[{id:'HUBWAT',name:'Waterloo',modes:['tube']}]});
    if(u.pathname==='/StopPoint/HUBWAT')return Response.json({id:'HUBWAT',children:[{id:tubeId,modes:['tube']}]});
    if(u.pathname==='/StopPoint/'+tubeId+'/Arrivals')return Response.json([arrival,{...arrival,naptanId:'other',lineName:'Wrong station'},{...arrival,timestamp:new Date(now-60*60_000).toISOString(),lineName:'Old prediction'}]);
    if(u.pathname==='/api/v1/prices'){
      assert.equal(u.searchParams.get('product_code'),marker);
      assert.equal(u.searchParams.get('location__osm_address_country_code'),'GB');
      return Response.json({items:[price,{...price,price:500,location:{...price.location,osm_address_country_code:'US'}},{...price,price:700,product_code:'incorrect'},{...price,price:900,date:new Date(now+86_400_000).toISOString().slice(0,10)}]});
    }
    throw new Error('Unexpected provider path');
  }) as typeof fetch;
  const chats=conversationStore(db());
  const chat=await chats.create('owner');
  const askChat=(message:string)=>ask('owner',message,false,undefined,chat.id,{deferMemoryJob:true});
  const home=await askChat('Find a train home');
  assert.match(home.reply.summary,/Which stations/);
  const journey=await askChat('London Euston to Manchester Piccadilly tomorrow at 09:00');
  assert.equal(journey.reply.sources[0].url,'https://www.nationalrail.co.uk/journey-planner/');
  assert.match(JSON.stringify(journey.reply.sections),/London Euston to Manchester Piccadilly/);
  assert.equal(callLog.length,0);
  const askStation=await askChat('Next Tube trains');assert.match(askStation.reply.summary,/Station:/);
  const arrivals=await askChat('Station: Waterloo');
  assert.equal(arrivals.completion.status,'evidence_ready',arrivals.reply.summary);
  assert.equal(arrivals.reply.sources[0].url,'https://api.tfl.gov.uk/StopPoint/'+tubeId+'/Arrivals');
  assert.doesNotMatch(JSON.stringify(arrivals.reply),/Old prediction|Wrong station/);
  const prompt=await askChat('Compare UK grocery prices for milk');
  assert.match(prompt.reply.summary,/barcode/);
  const observed=await askChat(marker);
  assert.equal(observed.completion.status,'evidence_ready',observed.reply.summary);
  assert.match(observed.reply.sources[0].url,/^https:\/\/prices\.openfoodfacts\.org\/api\/v1\/prices\/\d+$/);
  assert.match(JSON.stringify(observed.reply.sections),/checkout total.*unverified/);
  if(!live)assert.doesNotMatch(JSON.stringify(observed.reply),/500\.00|700\.00|900\.00/);
  if(live){
    const evidence=await (await network(observed.reply.sources[0].url)).json() as Data;
    assert.equal(evidence.product_code,marker);assert.equal(evidence.location.osm_address_country_code,'GB');
    assert.ok(JSON.stringify(observed.reply.sections).includes('£'+Number(evidence.price).toFixed(2)));
    const reread=await (await network(arrivals.reply.sources[0].url)).json() as Data[];
    assert.ok(reread.some(r=>r.naptanId===tubeId&&r.modeName==='tube'&&JSON.stringify(arrivals.reply.sections).includes(r.lineName)));
    t.diagnostic('Independent source reads matched TfL '+tubeId+' and GB Open Prices observation '+evidence.id+' ('+evidence.date+').');
  }
});

test('travel chat reviews a no-payment Duffel hold, blocks duplicate and changed bookings and reconciles an uncertain order',async t=>{
  const {sqlite}=fixture(t);
  const keyBefore=environment.DUFFEL_TEST_TOKEN;
  t.after(()=>{if(keyBefore===undefined)delete environment.DUFFEL_TEST_TOKEN;else environment.DUFFEL_TEST_TOKEN=keyBefore;});
  const tomorrow=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  const expires=new Date(Date.now()+3600000).toISOString(),due=new Date(Date.now()+2*86400000).toISOString();
  const base=process.env.ORON_DUFFEL_SDK_FIXTURE
    ?JSON.parse(await (await import('node:fs/promises')).readFile(process.env.ORON_DUFFEL_SDK_FIXTURE,'utf8')):{offer:{},order:{}};
  const carrier={name:'Duffel Airways',iata_code:'ZZ'};
  const airport=(iata_code:string)=>({iata_code});
  function offerFor(date:string){
    const segment={...base.offer.slices?.[0]?.segments?.[0],origin:airport('JFK'),destination:airport('EWR'),operating_carrier:carrier,operating_carrier_flight_number:'41',departing_at:date+'T11:00:00',arriving_at:date+'T12:00:00'};
    return {...base.offer,id:'off_'+date.replaceAll('-',''),live_mode:false,owner:carrier,slices:[{...base.offer.slices?.[0],origin:segment.origin,destination:segment.destination,segments:[segment]}],
      passengers:[{id:'pas_synthetic',type:'adult'}],total_amount:'74.00',total_currency:'USD',expires_at:expires,partial:false,passenger_identity_documents_required:false,
      payment_requirements:{requires_instant_payment:false,payment_required_by:due,price_guarantee_expires_at:null}};
  }
  let current=offerFor(tomorrow),order:Data|undefined,posts=0,reads=0,changed=false,lost=false,badRead=false,documentsRequired=false;
  globalThis.fetch=(async(url,init)=>{
    const u=new URL(String(url));assert.equal(u.origin,'https://api.duffel.com');assert.equal(new Headers(init?.headers).get('Duffel-Version'),'v2');
    assert.match(new Headers(init?.headers).get('Authorization')??'',/^Bearer duffel_test_/);
    const method=init?.method??'GET',payload=init?.body?JSON.parse(String(init.body)).data:null;
    if(u.pathname==='/air/offer_requests'){
      assert.deepEqual(payload.passengers,[{type:'adult'}]);current=offerFor(payload.slices[0].departure_date);
      return Response.json({data:{offers:[{...current,live_mode:true},{...current,total_currency:'UKP',payment_requirements:{requires_instant_payment:true}},current]}});
    }
    if(u.pathname==='/air/offers/'+current.id)return Response.json({data:{...current,passenger_identity_documents_required:documentsRequired,total_amount:changed?'90.00':'74.00'}});
    if(u.pathname==='/air/orders' && method==='POST'){
      posts++;assert.equal(payload.type,'hold');assert.equal(payload.payments,undefined);assert.deepEqual(payload.selected_offers,[current.id]);
      assert.equal(payload.passengers[0].email,'oron-flight@example.invalid');
      order={...base.order,...current,id:'ord_sandbox',offer_id:current.id,type:'hold',cancelled_at:null,cancellation:null,passengers:payload.passengers,metadata:payload.metadata,booking_reference:'TST123',payment_status:{awaiting_payment:true,paid_at:null,payment_required_by:due}};
      if(lost)throw Error('Disconnected after provider stored the hold');
      return Response.json({data:order},{status:201});
    }
    if(u.pathname==='/air/orders'){assert.equal(u.searchParams.get('offer_id'),current.id);return Response.json({data:order?[order]:[]});}
    if(u.pathname==='/air/orders/ord_sandbox'){reads++;return Response.json({data:badRead?{...order,live_mode:true}:order});}
    throw Error('Unexpected '+method+' '+u.pathname);
  }) as typeof fetch;
  const chats=conversationStore(db()),chat=await chats.create('owner');
  const talk=async(message:string)=>(await ask('owner',message,false,undefined,chat.id,{deferMemoryJob:true})).reply;
  const search=(date:string)=>'Find a test flight from JFK to EWR on '+date;
  const code=(reply:Data)=>{const m=JSON.stringify(reply).match(/Confirm test flight ([\da-f]{16}-[\da-f]{12})/);assert.ok(m,reply.summary);return m[1];};
  environment.DUFFEL_TEST_TOKEN='duffel_live_forbidden';assert.match((await talk(search(tomorrow))).summary,/needs a testing access token/);
  environment.DUFFEL_TEST_TOKEN='duffel_test_synthetic';
  const first=await talk(search(tomorrow)),one=code(first);assert.match(JSON.stringify(first),/USD 74.00/);assert.match(JSON.stringify(first),/Oron Sample/);assert.equal(posts,0);
  const {flightHoldTurn}=await import('../lib/oron/flight-hold.ts');
  assert.match((await flightHoldTurn('foreign','Confirm test flight '+one))!.summary,/unavailable/);
  changed=true;assert.match((await talk('Confirm test flight '+one)).summary,/changed or expired/);assert.equal(posts,0);changed=false;
  const passport=code(await talk(search(tomorrow)));documentsRequired=true;
  assert.match((await talk('Confirm test flight '+passport)).summary,/changed or expired/);assert.equal(posts,0);documentsRequired=false;
  const two=code(await talk(search(tomorrow)));assert.notEqual(two,one);
  assert.match((await talk('Confirm test flight '+one)).summary,/review changed/);
  await talk('Decline test flight '+two);assert.match((await talk('Confirm test flight '+two)).summary,/closed/);assert.equal(posts,0);
  const three=code(await talk(search(tomorrow)));
  const result=await talk('Confirm test flight '+three);assert.match(result.summary,/confirmed.*TST123/);assert.equal(posts,1);assert.equal(reads,1);
  assert.match((await talk('Confirm test flight '+three)).summary,/TST123/);assert.equal(posts,1);assert.equal(reads,2);
  environment.DUFFEL_TEST_TOKEN='duffel_test_different_account';
  const switched=await talk(search(tomorrow));
  assert.match(switched.summary,/different sandbox connection/);assert.doesNotMatch(JSON.stringify(switched),/TST123|Oron Sample/);
  assert.match((await talk('Check test flight '+three)).summary,/review changed/);assert.equal(reads,2);
  environment.DUFFEL_TEST_TOKEN='duffel_test_synthetic';
  badRead=true;assert.match((await talk('Check test flight '+three)).summary,/unverified/);badRead=false;
  // Older held rows recorded the offer and reference only; rediscover without posting another order.
  sqlite.prepare("UPDATE keys SET value=json_remove(value,'$.orderId') WHERE key=?").run('duffel-hold:owner:'+three.split('-')[0]);
  assert.match((await talk('Check test flight '+three)).summary,/confirmed.*TST123/);assert.equal(posts,1);
  assert.ok(order);
  order.cancelled_at=new Date(Date.now()-1000).toISOString();
  assert.match((await talk('Check test flight '+three)).summary,/TST123.*cancelled/);
  assert.doesNotMatch((await talk('Confirm test flight '+three)).summary,/confirmed/);
  assert.equal(posts,1);
  const later=new Date(Date.now()+8*86400000).toISOString().slice(0,10),four=code(await talk(search(later)));
  lost=true;await Promise.all([flightHoldTurn('owner','Confirm test flight '+four),flightHoldTurn('owner','Confirm test flight '+four)]);
  assert.equal(posts,2);
  environment.DUFFEL_TEST_TOKEN='duffel_test_different_account';assert.match((await talk(search(later))).summary,/different sandbox connection/);
  environment.DUFFEL_TEST_TOKEN='duffel_test_synthetic';badRead=true;
  assert.match((await talk('Check test flight '+four)).summary,/unverified/);
  badRead=false;assert.match((await talk('Check test flight '+four)).summary,/confirmed.*TST123/);assert.equal(posts,2);
  assert.ok(order);order.payment_status.paid_at=new Date().toISOString();
  assert.match((await talk('Check test flight '+four)).summary,/unverified/);
  order.payment_status.paid_at=null;order.payment_status.payment_required_by=new Date(Date.now()-1000).toISOString();
  assert.match((await talk('Check test flight '+four)).summary,/payment deadline has passed/);assert.equal(posts,2);
  if(process.env.ORON_DUFFEL_SDK_FIXTURE)t.diagnostic('Ran with pinned Duffel JavaScript SDK offer and on-hold order fixtures, adapted to a future ZZ sandbox itinerary.');
});

test('Swiss timetable chat verifies the exact station pair and dates against the public source',async t=>{
  const network=globalThis.fetch;fixture(t);
  const live=process.env.ORON_STUDENT_PUBLIC_READS==='true',day=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
  const chat=await conversationStore(db()).create('owner'),prompt='Find a Swiss train from Bern to Basel SBB on '+day+' after 12:00';
  let bad=false;
  globalThis.fetch=(async(url,init)=>{
    const u=new URL(String(url));assert.equal(u.origin,'https://transport.opendata.ch');assert.equal(u.searchParams.get('from'),'Bern');assert.equal(u.searchParams.get('to'),'Basel SBB');assert.equal(u.searchParams.get('date'),day);
    if(live)return network(url,init);
    const good={from:{station:{name:'Bern'},departure:day+'T12:32:00+0100'},to:{station:{name:'Basel SBB'},arrival:day+'T13:34:00+0100'},products:['IC 6'],transfers:0,sections:[{journey:{name:'IC 6'}}]};
    return Response.json({connections:[{...good,cancelled:true},{...good,to:{...good.to,station:{name:'Basel Bad Bf'}}},...(bad?[]:[good])]});
  }) as typeof fetch;
  const result=await ask('owner',prompt,false,undefined,chat.id,{deferMemoryJob:true});
  assert.match(result.reply.summary,/Swiss rail connections/);assert.match(JSON.stringify(result.reply.sections),/Bern.+Basel SBB/);assert.doesNotMatch(JSON.stringify(result.reply.sections),/Bad Bf/);
  if(live){
    const independent=await (await network(result.reply.sources[0]!.url)).json() as Data;
    assert.ok(independent.connections.some((entry:Data)=>result.reply.sections.some(s=>s.items.some(row=>row.includes(entry.from.departure.slice(0,16).replace('T',' ')) && row.includes(entry.to.arrival.slice(0,16).replace('T',' '))))));
    t.diagnostic('Independent Swiss source returned '+result.reply.sections[0]!.items[0]);
  }else{bad=true;const empty=await ask('owner',prompt,false,undefined,chat.id,{deferMemoryJob:true});assert.match(empty.reply.summary,/no verified connection/);}
});

test('Swiss fare chat prices the chosen connection, preserves published scope, and falls back on a changed service or provider quota',async t=>{
  fixture(t);
  const initial=Date.parse('2026-11-25T12:00:00Z');let now=initial;t.mock.method(Date,'now',()=>now++);
  const day='2026-11-27',chat=await conversationStore(db()).create('owner');
  const talk=async(text:string)=>(await ask('owner',text,false,undefined,chat.id,{deferMemoryJob:true})).reply;
  const service=(minute:string,trip:string)=>{
    const depart=day+'T12:'+minute+':00+0100',arrive=day+'T13:'+minute+':00+0100';
    const from={station:{id:'8507000',name:'Bern'},departure:depart},to={station:{id:'8500010',name:'Basel SBB'},arrival:arrive};
    return {from,to,products:['IC 6'],transfers:0,sections:[{departure:from,arrival:to,walk:null,journey:{operator:'SBB',category:'IC',trip:{id:trip},passList:[{untouched:'provider field'}]}}]};
  };
  const first=service('04','one'),second=service('32','two');
  let options=[second,first],mode='quote';const posted:unknown[]=[];
  t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url=new URL(String(input));assert.equal(url.origin,'https://transport.opendata.ch');
    if(url.pathname==='/v1/connections')return Response.json({connections:options});
    assert.equal(url.pathname,'/v1/fare');assert.equal(init?.method,'POST');assert.equal(init?.redirect,'manual');
    posted.push(JSON.parse(String(init?.body)));
    if(mode==='quota')return new Response('busy',{status:503,headers:{'retry-after':'120'}});
    if(mode==='redirect')return new Response('{"currency":"CHF","product":"Streckenbillett","fares":{"2nd":{"full":1,"halfFare":0.5},"1st":{"full":2,"halfFare":1}},"hostile":"https://evil.example/quote"}',{status:302,headers:{location:'https://evil.example/quote','content-type':'application/json'}});
    return Response.json({currency:mode==='wrong'?'EUR':'CHF',product:'Streckenbillett',fares:{'2nd':{full:42,halfFare:21},'1st':{full:72,halfFare:36}}});
  });
  const show='Find a Swiss train from Bern to Basel SBB on '+day+' after 12:00';
  const quoted='Show Swiss train fares from Bern to Basel SBB on '+day+' at ';
  const timetable=await talk(show);assert.match(timetable.summary,/Swiss rail connections/);assert.equal(posted.length,0);
  const fare=await talk('Fare for option 2');
  assert.deepEqual(posted,[second]);assert.match(fare.summary,/option 2/);assert.match(JSON.stringify(fare.sections),/12:32.*CHF 42.00.*21.00.*72.00.*36.00/);
  assert.match(JSON.stringify(fare),/Checked 2026-11-25 12:00 UTC/);assert.match(JSON.stringify(fare),/one week/);
  assert.ok(fare.sources.some(s=>s.url==='https://www.sbb.ch/en/offers/point-to-point-ticket'));
  assert.ok(fare.sources.some(s=>s.url.endsWith('#fare')));
  now+=2000;await talk(quoted+'12:32');assert.equal(posted.length,1,'identical connection reuses the original ten-minute read');
  options=[first,service('32','replacement')];
  const changed=await talk('Fare for option 1');assert.match(changed.summary,/could not match/);assert.equal(posted.length,1);
  assert.doesNotMatch(JSON.stringify(changed),/CHF 42/);
  mode='quota';const unavailable=await talk(quoted+'12:04');
  assert.match(unavailable.summary,/busy/);assert.match(JSON.stringify(unavailable.sections),/12:04/);assert.equal(posted.length,2);
  now+=60_000;await talk(quoted+'12:32');assert.equal(posted.length,2,'provider Retry-After is shared across exact connections');
  now+=70_000;mode='wrong';const bad=await talk(quoted+'12:32');assert.match(bad.summary,/verifiable CHF/);assert.doesNotMatch(JSON.stringify(bad),/CHF 42/);
  options=[first,service('04','ambiguous')];const ambiguous=await talk(quoted+'12:04');assert.match(ambiguous.summary,/could not match/);assert.equal(posted.length,3);
  now+=16*60000;const stale=await talk('Fare for option 1');assert.match(stale.summary,/show the Swiss trains again/);
  const {isSwissRailTurn}=await import('../lib/oron/swiss-rail.ts');
  assert.equal(isSwissRailTurn('Fare for option 2'),false);assert.equal(isSwissRailTurn('Fare for Swiss train option 2'),true);
  options=[first];now=Date.parse(day+'T12:04:20+01:00');const departed=await talk(quoted+'12:04');
  assert.match(departed.summary,/reached its scheduled departure/);assert.equal(posted.length,3);
  options=[service('50','redirected')];now=Date.parse(day+'T12:49:00+01:00');mode='redirect';
  const redirected=await talk(quoted+'12:50');assert.match(redirected.summary,/fare service could not price/);
  assert.doesNotMatch(JSON.stringify(redirected),/hostile|CHF 1\.00|evil\.example/);assert.equal(posted.length,4);
});

test('Swiss public fare and SBB handoff match an independent read of this same dated connection', {skip:process.env.ORON_SWISS_FARE_LIVE!=='true'},async t=>{
  const network=swissPublicNetwork;fixture(t);
  // A live timetable must use the wall clock even when another job used a historical test clock.
  t.mock.method(Date,'now',()=>new Date().getTime());
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));
    assert.equal(url.origin,'https://transport.opendata.ch');
    assert.ok(['/v1/connections','/v1/fare'].includes(url.pathname));
    const response=await network(input,init);
    t.diagnostic(url.pathname+' '+response.status+' '+(response.headers.get('content-type')||''));
    return response;
  };
  const day=new Date(Date.now()+2*86400000).toISOString().slice(0,10),chat=await conversationStore(db()).create('owner');
  const {reply}=await ask('owner','Show Swiss train fares from Bern to Basel SBB on '+day+' after 12:00',false,undefined,chat.id,{deferMemoryJob:true});
  assert.match(reply.summary,/Published adult point-to-point fares for option 1/);
  const timetable=await (await network(reply.sources[0]!.url)).json() as Data;
  const matching=timetable.connections.filter((c:Data)=>c.from.station.name==='Bern'&&c.to.station.name==='Basel SBB'&&reply.sections.at(-1)!.title.includes(c.from.departure.slice(0,16).replace('T',' '))&&reply.sections.at(-1)!.title.includes(c.to.arrival.slice(0,16).replace('T',' ')));
  assert.equal(matching.length,1);
  const res=await network('https://transport.opendata.ch/v1/fare',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(matching[0]),redirect:'error'});
  assert.equal(res.status,200);const independent=await res.json() as Data;
  assert.equal(independent.currency,'CHF');assert.equal(independent.product,'Streckenbillett');
  for(const p of [independent.fares['2nd'].full,independent.fares['2nd'].halfFare,independent.fares['1st'].full,independent.fares['1st'].halfFare])assert.ok(JSON.stringify(reply.sections.at(-1)).includes('CHF '+p.toFixed(2)));
  assert.ok(reply.sources.some(s=>s.url==='https://www.sbb.ch/en/offers/point-to-point-ticket'));
  t.diagnostic(reply.sections.at(-1)!.title+' · '+JSON.stringify(independent.fares));
});

test('a student sets a workout goal in ordinary chat, celebrates a win, chooses a smaller step and changes the scheduled tone and cadence',async t=>{
 const {telegram}=fixture(t);await saveSettings('owner',{timeZone:'Europe/London',telegramChatId:'1',telegramUserId:'1'});
 const chats=conversationStore(db()),room=await chats.create('owner');
 const talk=async(text:string)=>(await ask('owner',text,false,undefined,room.id,{deferMemoryJob:true})).reply.summary;
 const setup=await talk('I want to get back into running. Could you check in every Tuesday at 6pm? Keep it gentle.');
 assert.match(setup,/small next step/i);
 const preview=await talk('Lay out my trainers');
 assert.match(preview,/get back into running/);assert.match(preview,/Weekly on Tuesday at 18:00/);assert.match(preview,/Tone: gentle/);
 assert.equal((await listGoals('owner')).length,0);
 assert.match(await talk('confirm goal'),/Goal saved/);
 const created=(await listGoals('owner'))[0]!;
 assert.match(await talk('I missed my workout today'),/Put your kit by the door/);
 assert.match(await talk('I finished my first 5k!'),/worth celebrating/);
 assert.equal((await listGoals('owner'))[0]!.version,created.version);
 assert.match(await talk('What is a smaller next step?'),/Put your kit by the door/);
 assert.match(await talk('next step: Put your kit by the door'),/Updated/);
 assert.match(await talk('Please be more direct'),/Tone set to direct/);
 assert.match(await talk('Check in on Fridays at 7pm'),/weekly on Friday at 19:00/);
 let goal=(await listGoals('owner'))[0]!;
 assert.equal(goal.tone,'direct');assert.equal(goal.nextStep,'Put your kit by the door');assert.equal(goal.lastResponse,null);assert.equal(telegram.length,0);
 const other=await chats.create('owner'),reopen=(text:string)=>ask('owner',text,false,undefined,other.id,{deferMemoryJob:true});
 assert.match((await reopen('Check in on my goal “get back into running”')).reply.summary,/put your kit/i);
 assert.match(await talk('please stop checking in'),/stopped/);
 assert.match((await reopen('please be gentle')).reply.summary,/changed/);
 goal=(await listGoals('owner'))[0]!;assert.equal(goal.status,'paused');assert.equal(goal.nextCheckAt,null);assert.equal(goal.tone,'direct');
 assert.equal((await serviceGoalTick('owner',Date.now()+8*86400000)).result?.sent,0);assert.equal(telegram.length,0);
});

test('signed-in study check-ins and Telegram workout replies respect a victory, a missed session and silence',async t=>{
 const {telegram}=fixture(t);await keySet('owner','owner');await saveSettings('owner',{timeZone:'Europe/London',telegramChatId:'1',telegramUserId:'1'});
 const previous=(globalThis as Data).__oronJobsUser;(globalThis as Data).__oronJobsUser={userId:'owner'};
 t.after(()=>{(globalThis as Data).__oronJobsUser=previous;});
 const study=await createGoal('owner',{title:'Study for maths',nextStep:'Practise 20 problems',tone:'gentle',schedule:{type:'weekly',time:'11:00',weekday:6}},T0);
 const gym=await createGoal('owner',{title:'Workout',nextStep:'Go for a run',tone:'direct',schedule:{type:'daily',time:'09:00'}},T0);
 const web=async(text:string)=>{const r=await ROUTE_POST(new Request('http://localhost/api/goals/'+study.id,{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({operation:'reply',version:study.version,runId:null,text})}));assert.equal(r.status,200);return (await r.json() as Data).answer;};
 assert.match(await web('I missed my study session yesterday'),/Open your notes and choose one question/);
 assert.match(await web('I passed my exam!'),/worth celebrating/);
 const at=Date.parse('2026-03-02T09:00:01Z');
 assert.equal((await serviceGoalTick('owner',at)).result?.sent,1);assert.equal(telegram.length,1);
 assert.equal((await serviceGoalTick('owner',at+60000)).result?.sent,0);assert.equal(telegram.length,1);
 const goalBeforeReply=(await listGoals('owner')).find(g=>g.id===gym.id)!;assert.equal(goalBeforeReply.lastResponse,null);assert.equal(goalBeforeReply.version,gym.version);
 let update=75000;
 const clock=Date.now;Date.now=()=>at+120000;t.after(()=>{Date.now=clock;});
 const send=async(text:string)=>{await handleUpdate({update_id:++update,message:{message_id:update,date:Math.floor(Date.now()/1000),from:{id:1,is_bot:false},chat:{id:1,type:'private'},text,reply_to_message:{message_id:1}}});return telegram.at(-1);};
 assert.match((await send('I missed my workout'))!,/restart with one manageable action/);
 assert.match((await send('I finished my workout!'))!,/Nice work/);
 assert.equal((await listGoals('owner')).find(g=>g.id===gym.id)!.version,gym.version);
 assert.match((await send('stop these reminders'))!,/stopped/);
 assert.equal((await listGoals('owner')).find(g=>g.id===study.id)!.version,study.version);
 assert.equal((await serviceGoalTick('owner',at+86400000)).result?.sent,0);
});
