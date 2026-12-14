import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TELEGRAM_BOT_TOKEN:'fixture-telegram-token',SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:'s'.repeat(40)};(globalThis as unknown as Data).__oronTickEnv=environment;(globalThis as unknown as Data).__oronTickUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-tick:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-tick:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-tick:env')return {format:'module',source:'export const env=globalThis.__oronTickEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-tick:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronTickUser;',shortCircuit:true};return next(url,context);}});

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL, payload TEXT, reply TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{const results=[];for(const stmt of statements)results.push(await stmt.run());return results;}};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const telegram:string[]=[];
 globalThis.fetch=(async(url,init)=>{const target=String(url);if(target.startsWith('https://api.telegram.org/')){if(target.endsWith('/sendMessage'))telegram.push(JSON.parse(String(init?.body)).text);return Response.json({ok:true,result:target.endsWith('/sendMessage')?{message_id:telegram.length}:[]});}throw new Error(`unexpected fetch ${target}`);}) as typeof fetch;
 const errors:unknown[][]=[];const originalError=console.error;console.error=(...args:unknown[])=>{errors.push(args);};t.after(()=>{console.error=originalError;});
 sqlite.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('owner','owner',0)").run();
 return {sqlite,telegram,errors};
}
const {POST:ROUTE_POST}=await import('../app/api/[...path]/route.ts');
const service=await import('./fixtures/scheduler-service/index.mjs');
const {createGoal}=await import('../lib/oron/accountability.ts');
const {createFollowup}=await import('../lib/oron/followups.ts');
const {saveSettings}=await import('../lib/oron/store.ts');
const {SCHEDULER_SOURCE_READ_BUDGET_MS}=await import('../lib/oron/service.ts');
const SECRET='s'.repeat(40);
const T0=Date.parse('2026-03-01T12:00:00Z');

async function signedTick(){
 const response=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:service.tickHeaders(SECRET) as Record<string,string>,body:'{}'}));
 return {status:response.status,headers:response.headers,body:await response.json() as Record<string,unknown>};
}

// Historical property for 179fa1e69.  The optional watch lane is entered only
// when a configured, enrolled non-owner can have a watch.  It exercises both
// the signed scheduler ingress and the legacy service tick, which deliberately
// has no scheduler credential.  No watch row or provider is required.
test('student watch scheduler eligibility skips no-watch workspaces on signed and legacy ticks',async t=>{
 const originals=Object.getOwnPropertyDescriptors(environment);
 t.after(()=>{for(const key of ['STUDENT_JOURNAL_PARTICIPANTS','STUDENT_PUBLIC_WATCH_PARTICIPANTS']){if(originals[key])Object.defineProperty(environment,key,originals[key]);else delete environment[key];}});
 const signedSegments:string[]=[];
 t.mock.method(console,'info',(...args:unknown[])=>{if(args[0]==='Oron scheduler segment timing'&&typeof args[1]==='string')signedSegments.push(args[1]);});
 const scenarios=[
  {name:'missing watch configuration',journal:'[]',watch:undefined,eligible:false},
  {name:'empty configuration',journal:'[]',watch:'[]',eligible:false},
  {name:'owner-only configuration',journal:'["owner"]',watch:'["owner"]',eligible:false},
  {name:'unenrolled configuration',journal:'[]',watch:'["learner"]',eligible:false},
  {name:'enrolled learner',journal:'["learner"]',watch:'["learner"]',eligible:true},
 ] as const;
 for(const scenario of scenarios){
  fixture(t);
  environment.STUDENT_JOURNAL_PARTICIPANTS=scenario.journal;
  if(scenario.watch===undefined)delete environment.STUDENT_PUBLIC_WATCH_PARTICIPANTS;
  else environment.STUDENT_PUBLIC_WATCH_PARTICIPANTS=scenario.watch;
  signedSegments.length=0;
  const signed=await signedTick();
  const legacy=await ROUTE_POST(new Request('http://localhost/api/service/tick',{method:'POST'}));
  assert.equal(signed.status,200,scenario.name);
  assert.equal(legacy.status,200,scenario.name);
  const legacyBody=await legacy.json() as Record<string,unknown>;
  assert.equal(signedSegments.includes('student-watches'),scenario.eligible,`signed: ${scenario.name}; ${JSON.stringify(signed.body)}`);
  assert.equal('studentWatches' in legacyBody,scenario.eligible,`legacy: ${scenario.name}; ${JSON.stringify(legacyBody)}`);
 }
});

test('an unreadable follow-up cannot block other reminders or due goal check-ins',async t=>{
 const {sqlite,telegram,errors}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:00:30Z');t.after(()=>{Date.now=realNow;});
 const healthy=await signedTick();
 assert.equal(healthy.status,200);assert.equal(healthy.body.ok,true);assert.equal(telegram.length,1,'the due goal check-in is delivered by a healthy full tick');
 // Admit only readable, due follow-ups before evaluating their schedule fields.
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('bad-followup','owner','followup','{not json',1,1);
 await createGoal('owner',{title:'Write',nextStep:'One paragraph',tone:'direct',schedule:{type:'daily',time:'09:00'}},T0);
 Date.now=()=>Date.parse('2026-03-02T09:01:30Z');
 await createFollowup('owner',{title:'Valid reminder',dueAt:Date.now()-1000});
 const degraded=await signedTick();
 assert.equal(degraded.status,200,`the tick must report the failing segment instead of failing the request: ${JSON.stringify(degraded.body)} ${JSON.stringify(errors)}`);
 assert.equal(degraded.body.ok,true);assert.equal(degraded.body.duplicate,false);
 assert.equal(telegram.length,3,'the new goal and valid reminder both arrive');
 assert.ok(telegram.some(message=>message.includes('Valid reminder')));
 assert.ok(telegram.some(message=>message.includes('One paragraph')));
 const receipt=sqlite.prepare("SELECT value FROM keys WHERE key='last-service-tick-error:owner'").get();
 assert.equal(receipt,undefined,'an invalid unrelated row does not degrade the tick');
 const goalTick=await ROUTE_POST(new Request('http://localhost/api/service/goals',{method:'POST'}));
 assert.equal(goalTick.status,200,'the narrow goal tick never read follow-ups');
});

/** Exactly the message observed in the production Site log (no visible D1_ERROR prefix). */
const OVERLOAD='D1 DB is overloaded. Too many resources consumed within a 10 second window';
const PROVIDER_OVERLOAD='The model is currently overloaded with other requests. Please retry';
function throwWhen(match:(sql:string,binds:unknown[])=>boolean,message=OVERLOAD){
 const base=(environment.DB as {prepare:(sql:string)=>{bind:(...args:unknown[])=>unknown;first:unknown;all:unknown;run:unknown}}).prepare;
 const boom=async()=>{throw new Error(message);};
 (environment.DB as {prepare:unknown}).prepare=(sql:string)=>{
  if(match(sql,[]))return {bind:()=>({first:boom,all:boom,run:boom}),first:boom,all:boom,run:boom};
  const statement=base(sql);
  return {...statement,bind:(...args:unknown[])=>match(sql,args)?{first:boom,all:boom,run:boom}:statement.bind(...args)};
 };
 return ()=>{(environment.DB as {prepare:unknown}).prepare=base;};
}
const overloadWhen=(match:(sql:string)=>boolean)=>throwWhen(sql=>match(sql));
/** Runs `before` once, just before the first statement matching `match` executes (models a concurrent owner action in that window). */
function beforeWhen(match:(sql:string,binds:unknown[])=>boolean,before:()=>Promise<void>){
 const base=(environment.DB as {prepare:(sql:string)=>{bind:(...args:unknown[])=>{first:()=>Promise<unknown>;all:()=>Promise<unknown>;run:()=>Promise<unknown>};first:unknown;all:unknown;run:unknown}}).prepare;
 let fired=false;
 const wrap=<T extends {first:()=>Promise<unknown>;all:()=>Promise<unknown>;run:()=>Promise<unknown>}>(statement:T)=>({...statement,first:async()=>{if(!fired){fired=true;await before();}return statement.first();},all:async()=>{if(!fired){fired=true;await before();}return statement.all();},run:async()=>{if(!fired){fired=true;await before();}return statement.run();}});
 (environment.DB as {prepare:unknown}).prepare=(sql:string)=>{const statement=base(sql);return {...statement,bind:(...args:unknown[])=>match(sql,args)?wrap(statement.bind(...args)):statement.bind(...args)};};
 return ()=>{(environment.DB as {prepare:unknown}).prepare=base;};
}
function logStatements(t:{after:(fn:()=>void)=>void}){const seen:string[]=[];const base=(environment.DB as {prepare:(sql:string)=>unknown}).prepare;(environment.DB as {prepare:unknown}).prepare=(sql:string)=>{seen.push(sql);return base(sql);};t.after(()=>{(environment.DB as {prepare:unknown}).prepare=base;});return seen;}
async function dueGoalFixture(t:Parameters<typeof fixture>[0]){
 const f=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:00:30Z');t.after(()=>{Date.now=realNow;});
 return {...f,goal};
}
test('a database overload inside the tick is reported as degraded with a retry window, stops the rest of that tick, and is never reported as ok',async t=>{
 const {sqlite,telegram,errors}=await dueGoalFixture(t);
 const restore=overloadWhen(sql=>/kind='watch'/.test(sql));
 const seen=logStatements(t);t.after(restore);
 const degraded=await signedTick();
 assert.equal(degraded.status,503);assert.equal(degraded.headers.get('Retry-After'),'120');assert.equal(degraded.body.ok,false);
 assert.deepEqual(degraded.body.degraded,{segment:'delivery',category:'database_overload',retryAfterMs:120000,skippedRemaining:true},JSON.stringify(degraded.body));
 assert.equal(telegram.length,1,'the due check-in was already delivered by the goal-jobs segment, which runs before anything that can overload');
 const rejected=seen.findIndex(sql=>/kind='watch'/.test(sql));
 assert.ok(rejected>=0);
 assert.ok(!seen.slice(rejected+1).some(sql=>/memory-learning-job|inbox-image-cleanup|workflow-run/.test(sql)),'later segments issue no statements after an overload');
 const receipt=JSON.parse(String((sqlite.prepare("SELECT value FROM keys WHERE key='last-service-tick-error:owner'").get() as {value:string}).value)) as Record<string,unknown>;
 assert.equal(receipt.segment,'delivery');assert.equal(receipt.category,'database_overload');assert.equal(receipt.name,'Error');assert.equal(receipt.skippedRemaining,true);
 assert.ok(!JSON.stringify(receipt).includes('10 second'),'the receipt never carries the database message');
 assert.ok(errors.some(args=>args[0]==='Oron service tick segment failed'&&args[1]==='delivery'&&args[3]==='database_overload'));
 restore();
 Date.now=()=>Date.parse('2026-03-02T09:03:00Z');
 const recovered=await signedTick();
 assert.equal(recovered.status,200);assert.equal('degraded' in recovered.body,false,'a clean tick carries no degraded marker');
 assert.equal(telegram.length,1,'the clean tick does not send the occurrence again');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job-run' AND json_extract(data,'$.status')='sent'").get()!.n,1,'exactly one sent run across the goal-jobs pass, the general jobs pass and two ticks');
 assert.equal(sqlite.prepare("SELECT value FROM keys WHERE key='last-service-tick-error:owner'").get(),undefined,'the receipt clears on a clean tick');
});
test('an overload while checking commitment outcomes trips the delivery breaker before sending reminders',async t=>{
 const {telegram}=await dueGoalFixture(t);
 const now=Date.now();
 await createFollowup('owner',{title:'Reminder after the commitment check',dueAt:now-1000});
 const outcomeCheck=(sql:string)=>sql.includes("commitment.completionPlan.runId");
 const restore=overloadWhen(outcomeCheck);
 const seen=logStatements(t);t.after(restore);
 const failed=await signedTick();
 assert.equal(failed.status,503);
 assert.equal((failed.body.degraded as {segment:string}).segment,'delivery');
 const rejected=seen.findIndex(outcomeCheck);
 assert.ok(rejected>=0);
 assert.ok(!seen.slice(rejected+1).some(sql=>sql.includes("reminderSentAt")||/memory-learning-job|inbox-image-cleanup/.test(sql)));
 assert.ok(!telegram.some(message=>message.includes('Reminder after the commitment check')));
});

test('overload inside the Telegram and sources segments (which keep their own catches) still trips the breaker',async t=>{
 const {telegram}=await dueGoalFixture(t);
 const restoreTelegram=throwWhen((sql,binds)=>/SELECT value FROM keys WHERE key=\?/.test(sql)&&binds[0]==='telegram-offset:owner');
 const first=await signedTick();restoreTelegram();
 assert.equal(first.status,503);assert.equal(first.headers.get('Retry-After'),'120');assert.deepEqual(first.body.degraded,{segment:'telegram',category:'database_overload',retryAfterMs:120000,skippedRemaining:true},JSON.stringify(first.body));
 assert.equal(telegram.length,1,'the check-in went out from the goal-jobs segment before the Telegram overload');
 Date.now=()=>Date.parse('2026-03-02T09:02:00Z');
 const restoreSources=throwWhen(sql=>/FROM records WHERE owner=\? AND kind='source'/.test(sql));
 const second=await signedTick();restoreSources();
 assert.equal(second.status,503);assert.equal(second.headers.get('Retry-After'),'120');assert.deepEqual(second.body.degraded,{segment:'sources',category:'database_overload',retryAfterMs:120000,skippedRemaining:true},JSON.stringify(second.body));
 assert.equal(telegram.length,1,'nothing new is due, nothing is resent');
 Date.now=()=>Date.parse('2026-03-02T09:04:00Z');
 const clean=await signedTick();assert.equal(clean.status,200);assert.equal('degraded' in clean.body,false);assert.equal(telegram.length,1);
});
test('ordering: a due accountability check-in is delivered exactly once per occurrence whether the tick is clean or an earlier segment overloads, and the general jobs pass never re-executes it',async t=>{
 const {sqlite,telegram}=await dueGoalFixture(t);
 const clean=await signedTick();assert.equal(clean.status,200);assert.equal('degraded' in clean.body,false);
 assert.equal(telegram.length,1,'one check-in');
 assert.equal((clean.body as {ok:boolean}).ok,true);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job-run'").get()!.n,1,'one job-run row: the general jobs pass found nothing due');
 // Next day: the occurrence is due again while the email watcher (the first segment after goal-jobs) overloads on its lock.
 Date.now=()=>Date.parse('2026-03-03T09:00:30Z');
 const restore=throwWhen((sql,binds)=>/^INSERT INTO keys/.test(sql)&&binds[0]==='proactive-email:owner:lock');
 const degraded=await signedTick();restore();
 assert.equal(degraded.status,503);assert.equal(degraded.headers.get('Retry-After'),'120');assert.equal((degraded.body.degraded as {segment:string}).segment,'proactive-email');
 assert.equal(telegram.length,2,'the second occurrence still went out before the overloaded segment');
 Date.now=()=>Date.parse('2026-03-03T09:02:00Z');
 const again=await signedTick();assert.equal(again.status,200);assert.equal(telegram.length,2,'no duplicate on the clean follow-up tick');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job-run' AND json_extract(data,'$.status')='sent'").get()!.n,2);
});
test('a provider error that merely says overloaded is not a database overload: no retry window, no breaker, jobs still run',async t=>{
 const {telegram}=await dueGoalFixture(t);
 const {isOverloadError}=await import('../lib/oron/service');
 assert.equal(isOverloadError(new Error(OVERLOAD)),true);assert.equal(isOverloadError(new Error('D1_ERROR: '+OVERLOAD)),true);
 assert.equal(isOverloadError(new Error(PROVIDER_OVERLOAD)),false);assert.equal(isOverloadError(new Error('Telegram: server overloaded')),false);
 const restore=throwWhen(sql=>/kind='watch'/.test(sql),PROVIDER_OVERLOAD);t.after(restore);
 const response=await signedTick();
 assert.equal(response.status,200);assert.deepEqual(response.body.degraded,{segment:'delivery',category:'unknown'},JSON.stringify(response.body));
 assert.equal(telegram.length,1,'other segments still ran');
});
test('a signed tick aborts a slow connected-source read, awaits its stale commit and still reaches due check-ins',async t=>{
 const {sqlite,telegram}=await dueGoalFixture(t);await createFollowup('owner',{title:'Deliver after source timeout',dueAt:Date.now()-1});sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('slow-source','owner','source',JSON.stringify({provider:'github',repo:'fixture/slow-source',title:'Slow source',status:'ready',accessStatus:'available',revision:1,content:'last verified snapshot',selection:{includeIssues:false,includePulls:false,includeReleases:false}}),1,1);
 const controller=new AbortController(),originalTimeout=AbortSignal.timeout;(AbortSignal as unknown as {timeout:(ms:number)=>AbortSignal}).timeout=(ms)=>ms===SCHEDULER_SOURCE_READ_BUDGET_MS?controller.signal:originalTimeout(ms);t.after(()=>{(AbortSignal as unknown as {timeout:(ms:number)=>AbortSignal}).timeout=originalTimeout;});
 let githubStarted=false;globalThis.fetch=(async(url,init)=>{const target=String(url);if(target.startsWith('https://api.telegram.org/')){if(target.endsWith('/sendMessage'))telegram.push(JSON.parse(String(init?.body)).text);return Response.json({ok:true,result:target.endsWith('/sendMessage')?{message_id:telegram.length}:[]});}if(target.startsWith('https://api.github.com/')){githubStarted=true;if(init?.signal?.aborted)throw new DOMException('aborted','AbortError');return await new Promise<Response>((_resolve,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));}throw new Error(`unexpected fetch ${target}`);}) as typeof fetch;
 const abortTimer=setTimeout(()=>controller.abort(),10);t.after(()=>clearTimeout(abortTimer));const timedOut=await signedTick();assert.equal(githubStarted,true,'the signed path reached the slow provider before its shared deadline completed');
 assert.equal(timedOut.status,200);assert.equal(telegram.length,2,'the due accountability check-in and later scheduled delivery both run once after source cancellation');assert.ok(sqlite.prepare("SELECT value FROM keys WHERE key='last-service-tick:owner'").get(),'the full tick reaches its post-job receipt');const stale=JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE id='slow-source'").get() as {data:string}).data));assert.equal(stale.status,'stale');assert.equal(stale.accessStatus,'available');assert.equal(stale.revision,1);assert.equal(stale.content,'last verified snapshot');assert.equal((sqlite.prepare("SELECT value FROM keys WHERE key='automation-sync-cursor:owner'").get() as {value:string}).value,'','the completed one-source wave commits its valid next cursor');
});
test('a database overload before the tick lock becomes 503 with Retry-After on the scheduler path only',async t=>{
 fixture(t);
 const restore=overloadWhen(sql=>/^INSERT OR IGNORE INTO keys/.test(sql));t.after(restore);
 const response=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:service.tickHeaders(SECRET) as Record<string,string>,body:'{}'}));
 assert.equal(response.status,503);assert.equal(response.headers.get('Retry-After'),'120');
 const body=await response.json() as Record<string,unknown>;assert.equal(body.category,'database_overload');assert.equal(body.retryAfterMs,120000);assert.doesNotMatch(String(body.error),/D1|window/);
});
test('while memory learning is off the tick reports the skip itself, with no status counts and no learning-status scans',async t=>{
 fixture(t);
 const seen=logStatements(t);
 const {refreshAutoMemoryForTick}=await import('../lib/oron/auto-memory');
 const result=await refreshAutoMemoryForTick('owner',{limit:4,budgetMs:1000});
 assert.equal(result.status,null);assert.equal(result.skippedReason,'disabled');assert.equal(result.remaining,null);
 assert.ok(!seen.some(sql=>/memory-learning-job|kind='memory'|kind='message'/.test(sql)),'no whole-kind learning scans while disabled');
});
test('an overload while claiming a job run leaves the job unsent, and nonce pruning is leased: replay still refused, a crashed pass retries after its lease',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const restore=overloadWhen(sql=>/'job-run'/.test(sql));t.after(restore);
 const degraded=await signedTick();
 assert.equal(degraded.status,503);assert.equal(degraded.headers.get('Retry-After'),'120');assert.equal((degraded.body.degraded as {segment:string}).segment,'goal-jobs');assert.equal((degraded.body.degraded as {category:string}).category,'database_overload');
 assert.equal(telegram.length,0);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job-run' AND json_extract(data,'$.status')='sent'").get()!.n,0,'nothing claims delivery succeeded');
 const job=JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 assert.notEqual(job.lastRunStatus,'sent');assert.equal(job.nextRunAt,Date.parse('2026-03-02T09:00:00Z'),'the due occurrence is still owed');
 restore();
 const headers=service.tickHeaders(SECRET) as Record<string,string>;
 const first=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers,body:'{}'}));assert.equal(first.status,200);assert.equal(telegram.length,1,'the owed check-in goes out on the next clean tick');
 // Force the 15 minute cadence to be due, seed an expired nonce and a live one, then prune.
 sqlite.prepare("UPDATE keys SET value='0' WHERE key='scheduler:nonce:pruned'").run();
 sqlite.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('scheduler:nonce:deadbeefdeadbeef','1',?)").run(Date.now()-20*60_000);
 const second=await signedTick();assert.equal(second.status,200);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key='scheduler:nonce:deadbeefdeadbeef'").get()!.n,0,'an expired nonce is pruned');
 assert.equal((sqlite.prepare("SELECT value FROM keys WHERE key='scheduler:nonce:pruned'").get() as {value:string}).value,String(Date.now()),'completion is stamped after the delete');
 assert.equal((sqlite.prepare("SELECT value FROM keys WHERE key='scheduler:nonce:prune-lease'").get() as {value:string}).value,'0','the lease is released');
 const replay=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers,body:'{}'}));assert.equal(replay.status,401,'the earlier nonce is still refused after pruning');
 // A pass that dies after taking the lease: completion is not stamped, the lease blocks only until it lapses (60 s), then the next tick prunes.
 sqlite.prepare("UPDATE keys SET value='0' WHERE key='scheduler:nonce:pruned'").run();
 const crash=overloadWhen(sql=>/^DELETE FROM keys WHERE key COLLATE BINARY/.test(sql));
 const third=await signedTick();crash();
 assert.equal(third.status,200,'a failed prune never fails the tick');
 assert.equal((sqlite.prepare("SELECT value FROM keys WHERE key='scheduler:nonce:pruned'").get() as {value:string}).value,'0','no completion stamp without the delete');
 assert.equal((sqlite.prepare("SELECT value FROM keys WHERE key='scheduler:nonce:prune-lease'").get() as {value:string}).value,String(Date.now()),'the lease stays held');
 sqlite.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('scheduler:nonce:cafecafecafecafe','1',?)").run(Date.now()-20*60_000);
 Date.now=()=>Date.parse('2026-03-02T09:01:00Z');
 const blocked=await signedTick();assert.equal(blocked.status,200);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key='scheduler:nonce:cafecafecafecafe'").get()!.n,1,'within the lease the crashed pass is not repeated');
 Date.now=()=>Date.parse('2026-03-02T09:01:35Z');
 const retried=await signedTick();assert.equal(retried.status,200);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key='scheduler:nonce:cafecafecafecafe'").get()!.n,0,'once the lease lapses the next tick prunes');
});
test('delivered, then the bookkeeping overloads: the occurrence is never resent, never reported failed, and the schedule recovers',async t=>{
 // Case 1: Telegram accepted the message, then finishRun (job-run UPDATE) overloads.
 const {sqlite,telegram,goal,errors}=await dueGoalFixture(t);
 const runStatus=()=>sqlite.prepare("SELECT json_extract(data,'$.status') AS s FROM records WHERE kind='job-run'").all().map(r=>(r as {s:string}).s);
 const job=()=>JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 const first=await signedTick();restoreFinish();
 assert.equal(first.status,503);assert.equal((first.body.degraded as {segment:string}).segment,'goal-jobs');
 assert.equal(telegram.length,1,'the message was sent once');
 assert.deepEqual(runStatus(),['running'],'the run keeps its lease; it is not marked failed');
 assert.notEqual(job().lastRunStatus,'failed');assert.equal(job().nextRunAt,Date.parse('2026-03-02T09:00:00Z'));
 assert.ok(!sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='event' AND json_extract(data,'$.type')='job.run.failed'").get()!.n,'no failed event');
 Date.now=()=>Date.parse('2026-03-02T09:02:00Z');
 const second=await signedTick();assert.equal(second.status,200);assert.equal('degraded' in second.body,false);
 assert.equal(telegram.length,1,'inside the lease nothing is resent');assert.deepEqual(runStatus(),['running']);
 Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
 const third=await signedTick();assert.equal(third.status,200);
 assert.equal(telegram.length,1,'after the lease lapses nothing is resent');
 // The durable goal-send receipt for this occurrence is exactly sent, so lease expiry closes the run as sent and advances (see the reconciliation test for the sending/uncertain cases).
 assert.deepEqual(runStatus(),['sent']);assert.equal(job().lastRunStatus,'sent');assert.equal(job().nextRunAt,Date.parse('2026-03-03T09:00:00Z'),'the schedule advanced, neither stuck as due nor held');
 assert.ok(!errors.some(args=>String(args[1]).includes('job.run.failed')));
});
test('delivered and recorded sent, then the schedule update overloads: next tick repairs the schedule without resending',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const job=()=>JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 const restoreAdvance=overloadWhen(sql=>/kind='job' AND id=\? AND json_extract\(data,'\$\.status'\)='active' AND json_extract\(data,'\$\.nextRunAt'\)=\?$/.test(sql)&&/^UPDATE/.test(sql));
 const first=await signedTick();restoreAdvance();
 assert.equal(first.status,503);assert.equal((first.body.degraded as {segment:string}).segment,'goal-jobs');
 assert.equal(telegram.length,1);
 assert.deepEqual(sqlite.prepare("SELECT json_extract(data,'$.status') AS s FROM records WHERE kind='job-run'").all().map(r=>(r as {s:string}).s),['sent']);
 assert.equal(job().nextRunAt,Date.parse('2026-03-02T09:00:00Z'),'the schedule was left pointing at the delivered occurrence');
 Date.now=()=>Date.parse('2026-03-02T09:03:00Z');
 const second=await signedTick();assert.equal(second.status,200);assert.equal('degraded' in second.body,false);
 assert.equal(telegram.length,1,'the delivered occurrence is not resent');
 assert.equal(job().nextRunAt,Date.parse('2026-03-03T09:00:00Z'),'the schedule advanced to the next occurrence');
 assert.equal(job().lastRunStatus,'sent');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job-run'").get()!.n,1);
});
test('lease expiry reconciles from the durable goal-send receipt: exactly sent closes the run as sent and advances without resending; sending or uncertain never does',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const job=()=>JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 const runStatus=()=>sqlite.prepare("SELECT json_extract(data,'$.status') AS s FROM records WHERE kind='job-run'").all().map(r=>(r as {s:string}).s);
 const receiptKey=`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-02T09:00:00Z')}`;
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 const first=await signedTick();restoreFinish();
 assert.equal(first.status,503);assert.equal(telegram.length,1);assert.deepEqual(runStatus(),['running']);
 const receipt=JSON.parse(String((sqlite.prepare('SELECT value FROM keys WHERE key=?').get(receiptKey) as {value:string}).value)) as {status:string};
 assert.equal(receipt.status,'sent','the durable per-occurrence receipt proves acceptance');
 Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
 const second=await signedTick();assert.equal(second.status,200);assert.equal('degraded' in second.body,false);
 assert.equal(telegram.length,1,'reconciliation never resends');
 assert.deepEqual(runStatus(),['sent']);assert.equal(job().lastRunStatus,'sent');assert.equal(job().nextRunAt,Date.parse('2026-03-03T09:00:00Z'),'the schedule advanced instead of being held');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='event' AND json_extract(data,'$.type')='job.run.sent'").get()!.n,1);
 // Same failure, but the receipt is not exactly sent: the uncertain hold stands.
 Date.now=()=>Date.parse('2026-03-03T09:00:30Z');
 const restoreAgain=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 const third=await signedTick();restoreAgain();assert.equal(third.status,503);assert.equal(telegram.length,2);
 const key2=`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-03T09:00:00Z')}`;
 sqlite.prepare("UPDATE keys SET value=json_set(value,'$.status','sending') WHERE key=?").run(key2);
 Date.now=()=>Date.parse('2026-03-03T12:00:00Z');
 const fourth=await signedTick();assert.equal(fourth.status,200);
 assert.equal(telegram.length,2,'a sending receipt is not proof: nothing is resent');
 assert.deepEqual(runStatus().sort(),['sent','uncertain']);assert.equal(job().lastRunStatus,'uncertain');assert.equal(job().nextRunAt,null,'held for the owner');
});
test('a transient receipt read failure at lease expiry leaves the run running (not uncertain); the next tick honours the sent receipt',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const job=()=>JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 const runStatus=()=>sqlite.prepare("SELECT json_extract(data,'$.status') AS s FROM records WHERE kind='job-run'").all().map(r=>(r as {s:string}).s);
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 await signedTick();restoreFinish();assert.equal(telegram.length,1);assert.deepEqual(runStatus(),['running']);
 Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
 const restoreRead=throwWhen((sql,binds)=>/SELECT value FROM keys WHERE key=\?/.test(sql)&&String(binds[0]).startsWith('goal-send:owner:'));
 const failed=await signedTick();restoreRead();
 assert.equal(failed.status,503);assert.equal(failed.headers.get('Retry-After'),'120');assert.equal((failed.body.degraded as {segment:string}).segment,'goal-jobs');
 assert.deepEqual(runStatus(),['running'],'a storage failure reading the receipt is not treated as an unproven receipt');
 assert.notEqual(job().lastRunStatus,'uncertain');
 Date.now=()=>Date.parse('2026-03-02T12:02:00Z');
 const next=await signedTick();assert.equal(next.status,200);
 assert.equal(telegram.length,1);assert.deepEqual(runStatus(),['sent']);assert.equal(job().nextRunAt,Date.parse('2026-03-03T09:00:00Z'));
 const run=JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job-run'").get() as {data:string}).data)) as Record<string,unknown>;
 assert.equal(run.sentAt,undefined,'no fabricated send time');assert.equal(run.recoveredAt,Date.parse('2026-03-02T12:02:00Z'));
});
test('after a goal-jobs overload no Telegram work runs, even with a runtime bot token configured',async t=>{
 const {telegram}=await dueGoalFixture(t);
 assert.ok(environment.TELEGRAM_BOT_TOKEN,'fixture configures a runtime token');
 const reads:string[]=[];const base=(environment.DB as {prepare:(sql:string)=>{bind:(...a:unknown[])=>unknown}}).prepare;
 (environment.DB as {prepare:unknown}).prepare=(sql:string)=>{const st=base(sql);return {...st,bind:(...args:unknown[])=>{reads.push(String(args[0]));return st.bind(...args);}};};
 t.after(()=>{(environment.DB as {prepare:unknown}).prepare=base;});
 const restore=overloadWhen(sql=>/'job-run'/.test(sql));
 const response=await signedTick();restore();
 assert.equal(response.status,503);assert.equal(response.headers.get('Retry-After'),'120');assert.equal((response.body.degraded as {segment:string}).segment,'goal-jobs');
 assert.equal(telegram.length,0);
 assert.ok(!reads.some(key=>key==='telegram-offset:owner'),'no Telegram polling after the overload');
});

test('an uncertain hold whose notice event write failed is re-recorded on the next clean general pass: one event, one notice, never duplicated or reopened',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const job=()=>JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 const events=()=>Number(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='event' AND json_extract(data,'$.type')='job.run.uncertain'").get()!.n);
 const notices=()=>sqlite.prepare("SELECT id,json_extract(data,'$.status') AS s FROM records WHERE kind='notice'").all() as {id:string;s:string}[];
 // Delivered, bookkeeping overloaded, receipt downgraded to sending: lease expiry holds the run as uncertain.
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 await signedTick();restoreFinish();assert.equal(telegram.length,1);
 sqlite.prepare("UPDATE keys SET value=json_set(value,'$.status','sending') WHERE key=?").run(`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-02T09:00:00Z')}`);
 Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
 const restoreEvent=throwWhen((sql,binds)=>/INSERT OR IGNORE INTO records/.test(sql)&&String(binds[0]).startsWith('event:owner:job.run.uncertain:'));
 const held=await signedTick();restoreEvent();
 assert.equal(held.status,200);assert.equal(job().lastRunStatus,'uncertain');assert.equal(job().nextRunAt,null,'held for the owner');
 assert.equal(events(),0,'the best-effort event write was lost');assert.equal(notices().length,0);
 Date.now=()=>Date.parse('2026-03-02T12:02:00Z');
 const recovered=await signedTick();assert.equal(recovered.status,200);assert.equal('degraded' in recovered.body,false);
 assert.equal(events(),1,'re-recorded from the held job');assert.equal(notices().length,1);assert.equal(notices()[0].s,'open');
 assert.equal(telegram.length,1,'recovery never resends');assert.equal(job().nextRunAt,null,'the hold itself is unchanged');
 Date.now=()=>Date.parse('2026-03-02T12:04:00Z');
 await signedTick();assert.equal(events(),1);assert.equal(notices().length,1,'idempotent: no second event or notice');
 const {dismissNotice}=await import('../lib/oron/event-consumer.ts');
 assert.equal(await dismissNotice('owner',notices()[0].id,Date.now()),true);
 Date.now=()=>Date.parse('2026-03-02T12:06:00Z');
 await signedTick();assert.deepEqual(notices().map(n=>n.s),['dismissed'],'a dismissed notice is never reopened');assert.equal(events(),1);
});

for(const window of ['between the run read and the event insert','between the event insert and the notice handler'] as const){
 test(`acknowledging the uncertain run ${window} leaves no stale or duplicate notice`,async t=>{
  const {sqlite,telegram,goal}=await dueGoalFixture(t);
  const {acknowledgeRun}=await import('../lib/oron/jobs.ts');
  const events=()=>Number(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='event' AND json_extract(data,'$.type')='job.run.uncertain'").get()!.n);
  const notices=()=>sqlite.prepare("SELECT id,json_extract(data,'$.status') AS s FROM records WHERE kind='notice'").all() as {id:string;s:string}[];
  const runs=()=>sqlite.prepare("SELECT id,json_extract(data,'$.status') AS s FROM records WHERE kind='job-run'").all() as {id:string;s:string}[];
  const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
  await signedTick();restoreFinish();assert.equal(telegram.length,1);
  sqlite.prepare("UPDATE keys SET value=json_set(value,'$.status','sending') WHERE key=?").run(`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-02T09:00:00Z')}`);
  Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
  const restoreEvent=throwWhen((sql,binds)=>/INSERT OR IGNORE INTO records/.test(sql)&&String(binds[0]).startsWith('event:owner:job.run.uncertain:'));
  await signedTick();restoreEvent();
  assert.deepEqual(runs().map(r=>r.s),['uncertain']);assert.equal(events(),0);assert.equal(notices().length,0);
  const runId=runs()[0].id;
  const ack=async()=>{await acknowledgeRun('owner',goal.jobId,runId,true,Date.now());};
  const prefix=window.startsWith('between the run read')?'event:owner:job.run.uncertain:':'notice:owner:event:owner:job.run.uncertain:';
  const restoreRace=beforeWhen((sql,binds)=>/INSERT OR IGNORE INTO records/.test(sql)&&String(binds[0]).startsWith(prefix),ack);
  Date.now=()=>Date.parse('2026-03-02T12:02:00Z');
  const tick=await signedTick();restoreRace();
  assert.equal(tick.status,200);assert.equal('degraded' in tick.body,false);
  assert.deepEqual(runs().map(r=>r.s),['sent'],'the acknowledgement won');
  assert.equal(notices().filter(n=>n.s==='open').length,0,'no stale notice for a resolved run');
  assert.ok(events()<=1,'at most the audit event');
  Date.now=()=>Date.parse('2026-03-02T12:04:00Z');
  await signedTick();assert.equal(notices().filter(n=>n.s==='open').length,0);assert.equal(telegram.length,1,'nothing resent');
 });
}
test('acknowledging an uncertain run dismisses an already recorded notice for that occurrence',async t=>{
 const {sqlite,goal}=await dueGoalFixture(t);
 const {acknowledgeRun}=await import('../lib/oron/jobs.ts');
 const notices=()=>sqlite.prepare("SELECT id,json_extract(data,'$.status') AS s FROM records WHERE kind='notice'").all() as {id:string;s:string}[];
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 await signedTick();restoreFinish();
 sqlite.prepare("UPDATE keys SET value=json_set(value,'$.status','sending') WHERE key=?").run(`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-02T09:00:00Z')}`);
 Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
 await signedTick();
 assert.deepEqual(notices().map(n=>n.s),['open']);
 const runId=(sqlite.prepare("SELECT id FROM records WHERE kind='job-run'").get() as {id:string}).id;
 await acknowledgeRun('owner',goal.jobId,runId,true,Date.now());
 assert.deepEqual(notices().map(n=>n.s),['dismissed']);
 Date.now=()=>Date.parse('2026-03-02T12:02:00Z');
 await signedTick();assert.deepEqual(notices().map(n=>n.s),['dismissed'],'never reopened');
});

test('v188 attribution: the first-priority goal pass carries the scheduler ingress sourcePath onto the job-run, the goal-checkin-run and the send receipt; recovery never adds a second attribution',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const jobRuns=()=>sqlite.prepare("SELECT id,data FROM records WHERE kind='job-run'").all().map(r=>({id:(r as {id:string}).id,...JSON.parse((r as {data:string}).data) as Record<string,unknown>}) as {id:string}&Record<string,unknown>);
 const checkinRuns=()=>sqlite.prepare("SELECT id,data FROM records WHERE kind='goal-checkin-run'").all().map(r=>({id:(r as {id:string}).id,...JSON.parse((r as {data:string}).data) as Record<string,unknown>}) as {id:string}&Record<string,unknown>);
 const receipt=()=>JSON.parse(String((sqlite.prepare("SELECT value FROM keys WHERE key=?").get(`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-02T09:00:00Z')}`) as {value:string}).value)) as Record<string,unknown>;
 const first=await signedTick();assert.equal(first.status,200);assert.equal('degraded' in first.body,false);assert.equal(telegram.length,1);
 const [run]=jobRuns();assert.equal(jobRuns().length,1);
 assert.equal(run.status,'sent');assert.equal(run.goalCheckinSourcePath,'/api/scheduler/tick','the first pass uses the real ingress path, not internalGoalTick');
 const [checkin]=checkinRuns();assert.equal(checkinRuns().length,1);
 assert.equal(checkin.id,run.goalCheckinRunId);assert.equal(checkin.sourcePath,'/api/scheduler/tick');assert.equal(checkin.status,'sent');assert.equal(checkin.jobId,goal.jobId);
 assert.equal(receipt().runId,checkin.id);assert.equal(receipt().sourcePath,'/api/scheduler/tick');assert.equal(receipt().status,'sent');
 Date.now=()=>Date.parse('2026-03-02T09:05:00Z');
 await signedTick();assert.equal(jobRuns().length,1,'the general pass adds no second run');assert.equal(checkinRuns().length,1);assert.equal(telegram.length,1);
});
test('v188 attribution under overload: finishRun overloads after the send, the goal-checkin-run already says sent, and the next tick repairs the job-run without a second attribution or resend',async t=>{
 const {sqlite,telegram}=await dueGoalFixture(t);
 const jobRuns=()=>sqlite.prepare("SELECT id,data FROM records WHERE kind='job-run'").all().map(r=>({id:(r as {id:string}).id,...JSON.parse((r as {data:string}).data) as Record<string,unknown>}) as {id:string}&Record<string,unknown>);
 const checkinRuns=()=>sqlite.prepare("SELECT id,data FROM records WHERE kind='goal-checkin-run'").all().map(r=>({id:(r as {id:string}).id,...JSON.parse((r as {data:string}).data) as Record<string,unknown>}) as {id:string}&Record<string,unknown>);
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 const first=await signedTick();restoreFinish();
 assert.equal(first.status,503);assert.equal((first.body.degraded as {segment:string}).segment,'goal-jobs');assert.equal(telegram.length,1);
 assert.equal(jobRuns()[0].status,'running');assert.equal(jobRuns()[0].goalCheckinSourcePath,'/api/scheduler/tick');
 assert.deepEqual(checkinRuns().map(c=>c.status),['sent'],'attribution recorded sent before the bookkeeping failed');
 Date.now=()=>Date.parse('2026-03-02T09:12:00Z');
 const next=await signedTick();assert.equal('degraded' in next.body,false);
 assert.equal(jobRuns().length,1);assert.equal(jobRuns()[0].status,'sent');assert.equal(jobRuns()[0].goalCheckinRunId,checkinRuns()[0].id);
 assert.equal(checkinRuns().length,1,'no second goal-checkin-run');assert.equal(telegram.length,1,'never resent');
});

test('acknowledgement is resumable: a failed notice dismissal surfaces an error, the retry finishes without 409, and the delivery fence is untouched',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const {acknowledgeRun}=await import('../lib/oron/jobs.ts');
 const notices=()=>sqlite.prepare("SELECT id,json_extract(data,'$.status') AS s FROM records WHERE kind='notice'").all() as {id:string;s:string}[];
 const runs=()=>sqlite.prepare("SELECT id,json_extract(data,'$.status') AS s,json_extract(data,'$.acknowledgedAt') AS a FROM records WHERE kind='job-run'").all() as {id:string;s:string;a:number|null}[];
 const job=()=>JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 await signedTick();restoreFinish();
 sqlite.prepare("UPDATE keys SET value=json_set(value,'$.status','sending') WHERE key=?").run(`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-02T09:00:00Z')}`);
 Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
 await signedTick();assert.deepEqual(notices().map(n=>n.s),['open']);assert.equal(job().nextRunAt,null);
 const runId=runs()[0].id;
 const {HttpError}=await import('../lib/oron/auth.ts');
 // First ordering failure: the run is saved, then the job schedule write fails.
 const restoreJobWrite=throwWhen(sql=>/^UPDATE records SET data=json_set\(data,'\$\.nextRunAt'/.test(sql)&&/kind='job' AND id=\?/.test(sql));
 await assert.rejects(acknowledgeRun('owner',goal.jobId,runId,true,Date.now()),/overloaded/);
 restoreJobWrite();
 assert.deepEqual(runs().map(r=>r.s),['sent'],'the acknowledgement itself succeeded');assert.equal(typeof runs()[0].a,'number');
 assert.equal(job().nextRunAt,null,'the schedule is still held');assert.deepEqual(notices().map(n=>n.s),['open']);
 // Second ordering failure on the retry: the schedule advance now succeeds, then the notice dismissal fails.
 const restoreDismiss=throwWhen(sql=>/^UPDATE records SET data=json_set\(data,'\$\.status','dismissed'\)/.test(sql));
 await assert.rejects(acknowledgeRun('owner',goal.jobId,runId,true,Date.now()),/overloaded/);
 restoreDismiss();
 assert.deepEqual(runs().map(r=>r.s),['sent'],'the acknowledgement itself succeeded');assert.equal(typeof runs()[0].a,'number');
 assert.equal(job().nextRunAt,Date.parse('2026-03-03T09:00:00Z'),'the schedule moved on');assert.deepEqual(notices().map(n=>n.s),['open'],'the stale notice is still open');
 Date.now=()=>Date.parse('2026-03-02T12:01:00Z');
 await assert.rejects(acknowledgeRun('owner',goal.jobId,runId,false,Date.now()),(e:unknown)=>e instanceof HttpError&&e.status===409&&/opposite answer/.test(e.message),'the opposite answer is refused, not merged');
 assert.deepEqual(notices().map(n=>n.s),['open'],'a refused repeat changes nothing');
 const retried=await acknowledgeRun('owner',goal.jobId,runId,true,Date.now());
 assert.equal(retried.status,'sent');assert.equal(retried.acknowledgedAt,Date.parse('2026-03-02T12:00:00Z'),'the first acknowledgement is kept');
 assert.deepEqual(notices().map(n=>n.s),['dismissed']);assert.equal(job().nextRunAt,Date.parse('2026-03-03T09:00:00Z'),'not advanced twice');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job-run'").get()!.n,1);assert.equal(telegram.length,1,'nothing resent');
 await signedTick();assert.equal(telegram.length,1);assert.deepEqual(notices().map(n=>n.s),['dismissed']);
 const sentRun=sqlite.prepare("SELECT id FROM records WHERE kind='job-run'").get() as {id:string};
 sqlite.prepare("UPDATE records SET data=json_remove(data,'$.acknowledgedAt') WHERE kind='job-run' AND id=?").run(sentRun.id);
 await assert.rejects(acknowledgeRun('owner',goal.jobId,sentRun.id,true,Date.now()),(e:unknown)=>e instanceof HttpError&&e.status===409&&/Only an uncertain delivery/.test(e.message),'a terminal run that was never acknowledged still gets 409');
});

test('mid-recovery failure: the job-run closes as sent but the goal-checkin-run update fails; the next tick repairs provenance and the schedule with exact fencing, nothing resent',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const job=()=>JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 const rows=(kind:string)=>sqlite.prepare("SELECT id,data FROM records WHERE kind=? ORDER BY id").all(kind).map(r=>({id:(r as {id:string}).id,...JSON.parse((r as {data:string}).data) as Record<string,unknown>}) as {id:string}&Record<string,unknown>);
 const occurrence=Date.parse('2026-03-02T09:00:00Z');
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 await signedTick();restoreFinish();
 assert.equal(telegram.length,1);assert.equal(rows('job-run')[0].status,'running');assert.equal(rows('goal-checkin-run')[0].status,'sent','sendGoalCheckin closed its own row before finishRun failed');
 // Model the attribution row left open by a failed updateCheckinRun, plus a decoy 'sending' row for another occurrence that must never be touched.
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','sending') WHERE kind='goal-checkin-run'").run();
 const decoyId='decoy-checkin-run';
 sqlite.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)").run(decoyId,'owner','goal-checkin-run',JSON.stringify({goalId:goal.id,jobId:goal.jobId,sourcePath:'/api/scheduler/tick',runId:decoyId,sequence:99,scheduledFor:occurrence+86_400_000,status:'sending',startedAt:Date.now()}),Date.now(),Date.now());
 // Lease expiry: the job-run CAS closes as sent, then the goal-checkin-run repair overloads before the schedule advances.
 Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
 const restoreRepair=overloadWhen(sql=>/^UPDATE records SET data=json_set\(data,'\$\.status','sent','\$\.recoveredAt',\?\)/.test(sql)&&/kind='goal-checkin-run'/.test(sql));
 const second=await signedTick();restoreRepair();
 assert.equal(second.status,503);assert.equal((second.body.degraded as {segment:string}).segment,'goal-jobs');
 const run=rows('job-run')[0];assert.equal(run.status,'sent');assert.equal(run.recoveredAt,Date.parse('2026-03-02T12:00:00Z'));assert.equal(run.sentAt,undefined);
 const stuck=rows('goal-checkin-run').find(r=>r.id===run.goalCheckinRunId)!;assert.equal(stuck.status,'sending','the attribution row is still open after the mid-recovery failure');
 assert.equal(job().nextRunAt,occurrence,'the schedule still points at the delivered occurrence');
 // Next clean tick: the terminal sent run is found, provenance converges, the schedule advances; one job-run, one Telegram message, decoy untouched.
 Date.now=()=>Date.parse('2026-03-02T12:03:00Z');
 const third=await signedTick();assert.equal(third.status,200);assert.equal('degraded' in third.body,false);
 const repaired=rows('goal-checkin-run').find(r=>r.id===run.goalCheckinRunId)!;
 assert.equal(repaired.status,'sent');assert.equal(repaired.recoveredAt,Date.parse('2026-03-02T12:03:00Z'));assert.equal(repaired.completedAt,stuck.completedAt,'the earlier completion time is left as recorded, not rewritten to recovery time');
 assert.equal(repaired.goalId,goal.id);assert.equal(repaired.jobId,goal.jobId);assert.equal(repaired.scheduledFor,occurrence);
 assert.equal(rows('goal-checkin-run').find(r=>r.id===decoyId)!.status,'sending','another occurrence\'s row is never closed by this run');
 assert.equal(job().nextRunAt,Date.parse('2026-03-03T09:00:00Z'));assert.equal(job().lastRunStatus,'sent');
 assert.equal(rows('job-run').length,1);assert.equal(telegram.length,1,'nothing resent');
 // Idempotent: another clean tick changes nothing.
 Date.now=()=>Date.parse('2026-03-02T12:05:00Z');
 await signedTick();assert.equal(rows('goal-checkin-run').find(r=>r.id===run.goalCheckinRunId)!.recoveredAt,Date.parse('2026-03-02T12:03:00Z'));assert.equal(telegram.length,1);assert.equal(rows('job-run').length,1);
});

test('concurrent opposite acknowledgements: the run transition is conditional on the current uncertain state, so exactly one answer wins and the other gets 409; a concurrent same answer is a repeat',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const {acknowledgeRun}=await import('../lib/oron/jobs.ts');
 const {HttpError}=await import('../lib/oron/auth.ts');
 const runs=()=>sqlite.prepare("SELECT id,json_extract(data,'$.status') AS s,json_extract(data,'$.acknowledgedAt') AS a,json_extract(data,'$.error') AS e FROM records WHERE kind='job-run'").all() as {id:string;s:string;a:number|null;e:string|null}[];
 const job=()=>JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 const notices=()=>sqlite.prepare("SELECT json_extract(data,'$.status') AS s FROM records WHERE kind='notice'").all().map(r=>(r as {s:string}).s);
 const restoreFinish=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 await signedTick();restoreFinish();
 sqlite.prepare("UPDATE keys SET value=json_set(value,'$.status','sending') WHERE key=?").run(`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-02T09:00:00Z')}`);
 Date.now=()=>Date.parse('2026-03-02T12:00:00Z');
 await signedTick();assert.deepEqual(runs().map(r=>r.s),['uncertain']);assert.deepEqual(notices(),['open']);
 const runId=runs()[0].id;
 const ackSql=/^UPDATE records SET data=json_set\(data,'\$\.status',json\(\?\),'\$\.acknowledgedAt',json\(\?\).*kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='uncertain'$/;
 // Worker A read the run as uncertain; between its read and its conditional write, worker B's "not received" answer lands.
 const otherAt=Date.parse('2026-03-02T11:59:59Z');
 const restoreRace=beforeWhen(sql=>ackSql.test(sql),async()=>{await acknowledgeRun('owner',goal.jobId,runId,false,otherAt);});
 await assert.rejects(acknowledgeRun('owner',goal.jobId,runId,true,Date.now()),(e:unknown)=>e instanceof HttpError&&e.status===409&&/opposite answer/.test(e.message),'the late opposite answer loses');
 restoreRace();
 assert.deepEqual(runs().map(r=>[r.s,r.a,r.e]),[['failed',otherAt,'owner_reported_not_received']],'only the first answer is recorded');
 assert.equal(job().lastRunStatus,'failed');assert.equal(job().nextRunAt,Date.parse('2026-03-03T09:00:00Z'),'the schedule advanced once');assert.deepEqual(notices(),['dismissed']);
 assert.equal(telegram.length,1,'nothing resent');assert.equal(runs().length,1);
 // A concurrent same answer on another occurrence is a repeat: the loser returns the recorded run instead of failing.
 Date.now=()=>Date.parse('2026-03-03T09:00:30Z');
 const restoreAgain=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
 await signedTick();restoreAgain();assert.equal(telegram.length,2);
 sqlite.prepare("UPDATE keys SET value=json_set(value,'$.status','sending') WHERE key=?").run(`goal-send:owner:${goal.jobId}:scheduled:${Date.parse('2026-03-03T09:00:00Z')}`);
 Date.now=()=>Date.parse('2026-03-03T12:00:00Z');
 await signedTick();const second=runs().find(r=>r.s==='uncertain')!;assert.ok(second);
 const firstAt=Date.parse('2026-03-03T11:59:58Z');
 const restoreSame=beforeWhen(sql=>ackSql.test(sql),async()=>{await acknowledgeRun('owner',goal.jobId,second.id,true,firstAt);});
 const loser=await acknowledgeRun('owner',goal.jobId,second.id,true,Date.now());restoreSame();
 assert.equal(loser.status,'sent');assert.equal(loser.acknowledgedAt,firstAt,'the loser reports the recorded acknowledgement, not its own time');
 assert.equal(runs().filter(r=>r.id===second.id)[0].a,firstAt);assert.equal(job().nextRunAt,Date.parse('2026-03-04T09:00:00Z'));assert.equal(telegram.length,2);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='notice' AND json_extract(data,'$.status')='open'").get()!.n,0);
});

test('acknowledgement schedule write is guarded: a pause, a newer schedule, or a schedule/time-zone edit between read and write is never overwritten, and the next occurrence comes from the fresh settings',async t=>{
 const {sqlite,telegram,goal}=await dueGoalFixture(t);
 const {acknowledgeRun}=await import('../lib/oron/jobs.ts');
 const jobRow=()=>sqlite.prepare("SELECT data,updated_at FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string;updated_at:number};
 const job=()=>JSON.parse(jobRow().data) as Record<string,unknown>;
 const setJob=(patch:Record<string,unknown>)=>{const next={...job(),...patch};sqlite.prepare("UPDATE records SET data=?,updated_at=updated_at+1 WHERE kind='job' AND id=?").run(JSON.stringify(next),goal.jobId);};
 const uncertainRun=async(occurrence:string)=>{
  const restore=overloadWhen(sql=>/kind='job-run' AND id=\? AND json_extract\(data,'\$\.status'\)='running'$/.test(sql));
  await signedTick();restore();
  sqlite.prepare("UPDATE keys SET value=json_set(value,'$.status','sending') WHERE key=?").run(`goal-send:owner:${goal.jobId}:scheduled:${Date.parse(occurrence)}`);
  Date.now=()=>Date.parse(occurrence)+3*3_600_000;
  await signedTick();
  const row=sqlite.prepare("SELECT id FROM records WHERE kind='job-run' AND json_extract(data,'$.status')='uncertain'").get() as {id:string};
  assert.ok(row,'an uncertain run is held');assert.equal(job().nextRunAt,null);return row.id;
 };
 const jobWrite=/^UPDATE records SET data=json_set\(data,'\$\.nextRunAt'.*kind='job' AND id=\? AND json_extract\(data,'\$\.status'\)='active' AND .*updated_at=\? AND json_extract\(data,'\$\.schedule'\)=json\(\?\) AND json_extract\(data,'\$\.timeZone'\)=\?$/;
 const setJobSameMillisecond=(patch:Record<string,unknown>)=>{const next={...job(),...patch};sqlite.prepare("UPDATE records SET data=? WHERE kind='job' AND id=?").run(JSON.stringify(next),goal.jobId);};
 // 1. A pause lands between the job read and the guarded write: the job stays paused, the acknowledgement itself still succeeds.
 const run1=await uncertainRun('2026-03-02T09:00:00Z');
 const restorePause=beforeWhen(sql=>jobWrite.test(sql),async()=>{setJob({status:'paused'});});
 const ack1=await acknowledgeRun('owner',goal.jobId,run1,true,Date.now());restorePause();
 assert.equal(ack1.status,'sent');assert.equal(job().status,'paused');assert.equal(job().nextRunAt,null,'the pause is not overwritten');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='notice' AND json_extract(data,'$.status')='open'").get()!.n,0);
 // Resume (as the app would) and let the job run again.
 setJob({status:'active',nextRunAt:Date.parse('2026-03-03T09:00:00Z')});
 Date.now=()=>Date.parse('2026-03-03T09:00:30Z');
 // 2. A schedule and time-zone edit with nextRunAt unchanged (still held): the write is retried against the fresh settings.
 const run2=await uncertainRun('2026-03-03T09:00:00Z');
 const restoreEdit=beforeWhen(sql=>jobWrite.test(sql),async()=>{setJob({schedule:{type:'daily',time:'18:30'},timeZone:'Asia/Tokyo',title:'Edited while acknowledging'});});
 const ack2=await acknowledgeRun('owner',goal.jobId,run2,false,Date.now());restoreEdit();
 assert.equal(ack2.status,'failed');
 assert.equal(job().title,'Edited while acknowledging','unrelated fields from the edit are preserved');assert.deepEqual(job().schedule,{type:'daily',time:'18:30'});assert.equal(job().timeZone,'Asia/Tokyo');
 assert.equal(job().nextRunAt,Date.parse('2026-03-04T09:30:00Z'),'the next occurrence is 18:30 Tokyo (09:30Z) after now from the edited settings, not 09:00Z from the stale read');
 assert.equal(job().lastRunStatus,'failed');assert.equal(job().status,'active');
 // 2b. Same-millisecond edit: schedule and time zone change while updated_at and nextRunAt stay identical, so a version
 // check alone would miss it; the exact schedule/timeZone guard catches it and the retry recomputes from the edited values.
 setJob({schedule:{type:'daily',time:'09:00'},timeZone:'UTC',nextRunAt:Date.parse('2026-03-04T09:00:00Z')});
 Date.now=()=>Date.parse('2026-03-04T09:00:30Z');
 const run2b=await uncertainRun('2026-03-04T09:00:00Z');
 const before2b=jobRow().updated_at;
 const restoreSameMs=beforeWhen(sql=>jobWrite.test(sql),async()=>{setJobSameMillisecond({schedule:{type:'weekly',time:'07:15',weekday:1},timeZone:'America/New_York'});assert.equal(jobRow().updated_at,before2b,'the edit shares the millisecond');});
 const ack2b=await acknowledgeRun('owner',goal.jobId,run2b,true,Date.now());restoreSameMs();
 assert.equal(ack2b.status,'sent');assert.deepEqual(job().schedule,{type:'weekly',time:'07:15',weekday:1});assert.equal(job().timeZone,'America/New_York');
 assert.equal(job().nextRunAt,Date.parse('2026-03-09T11:15:00Z'),'next Monday 07:15 New York (11:15Z, EST) from the same-millisecond edit, not 09:00Z daily from the stale read');
 // 3. A newer schedule already moved the job on (nextRunAt neither null nor this occurrence): left alone, no error.
 setJob({schedule:{type:'daily',time:'09:00'},timeZone:'UTC',nextRunAt:Date.parse('2026-03-05T09:00:00Z')});
 Date.now=()=>Date.parse('2026-03-05T09:00:30Z');
 const run3=await uncertainRun('2026-03-05T09:00:00Z');
 const restoreNewer=beforeWhen(sql=>jobWrite.test(sql),async()=>{setJob({nextRunAt:Date.parse('2026-03-09T09:30:00Z')});});
 const ack3=await acknowledgeRun('owner',goal.jobId,run3,true,Date.now());restoreNewer();
 assert.equal(ack3.status,'sent');assert.equal(job().nextRunAt,Date.parse('2026-03-09T09:30:00Z'),'the newer schedule is kept');
 // Retry of the same answer finishes without error and changes nothing.
 const again=await acknowledgeRun('owner',goal.jobId,run3,true,Date.now());assert.equal(again.acknowledgedAt,ack3.acknowledgedAt);assert.equal(job().nextRunAt,Date.parse('2026-03-09T09:30:00Z'));
 assert.equal(telegram.length,4,'nothing resent');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job-run'").get()!.n,4);
});

test('D1 query-family diagnostic on the tick path: one numeric log line per tick with the flag on, none with it off, and the response is byte-identical',async t=>{
 const {sqlite,telegram}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:00:30Z');t.after(()=>{Date.now=realNow;});
 const lines:string[]=[];const originalLog=console.log;console.log=(...args:unknown[])=>{if(args[0]==='Oron d1 families')lines.push(String(args[1]));};t.after(()=>{console.log=originalLog;});
 const off=await signedTick();assert.equal(off.status,200);assert.equal(lines.length,0,'nothing is logged while the diagnostic is off');
 environment.D1_QUERY_DIAGNOSTIC='on';environment.D1_QUERY_DIAGNOSTIC_UNTIL='2026-03-02T20:00:00Z';t.after(()=>{delete environment.D1_QUERY_DIAGNOSTIC;delete environment.D1_QUERY_DIAGNOSTIC_UNTIL;});
 const {resetD1LogCheckpoints}=await import('../lib/oron/d1-diagnostic.ts');resetD1LogCheckpoints();t.after(()=>resetD1LogCheckpoints());
 Date.now=()=>Date.parse('2026-03-02T09:01:30Z');
 const on=await signedTick();assert.equal(on.status,200);assert.deepEqual(Object.keys(on.body).sort(),Object.keys(off.body).sort(),'the response shape is unchanged by the diagnostic');
 assert.equal(lines.length,1,'the first tick in a cold isolate emits its delta');
 Date.now=()=>Date.parse('2026-03-02T09:01:40Z');
 const second=await signedTick();assert.equal(second.status,200);assert.equal(lines.length,2,'one line per tick');lines.shift();
 const line=JSON.parse(lines[0]) as {source:string;globalTotal:boolean;scope:string;totals:{calls:number;rowsRead:number};unmeasured:Record<string,unknown>;top:{key:string;verb:string;table:string;kind:string|null;count:number}[]};
 assert.equal(line.source,'scheduler-tick');assert.equal(line.globalTotal,false);
 assert.equal(line.scope,'isolate-delta');assert.ok(line.totals.calls>10,'the tick itself ran statements');assert.ok(line.top.length>=1&&line.top.length<=12);
 assert.equal(line.unmeasured.otherConsumers,'unknown');assert.equal(line.unmeasured.otherIsolates,'unknown');assert.equal(typeof line.unmeasured.metalessCalls,'number');
 for(const entry of line.top){assert.match(entry.key,/^(?:SELECT|INSERT|UPDATE|DELETE|unknown):(?:records|keys|telegram_updates|contexts|unknown):(?:pk|key-eq|key-range|owner-kind-json|owner-kind|unknown):[a-z-]+$|^unlisted-batch$/);assert.ok(['SELECT','INSERT','UPDATE','DELETE','unknown'].includes(entry.verb));assert.ok(['records','keys','telegram_updates','contexts','unknown'].includes(entry.table));}
 assert.doesNotMatch(lines[0],/"owner"|"Read"|Five pages|Europe|json_extract|SELECT \*|'/,'no identifiers, literals or SQL text in the line');
 // A tick that overloads still logs its delta (finally), and the overload response is unchanged.
 Date.now=()=>Date.parse('2026-03-02T09:02:30Z');
 const restore=overloadWhen(sql=>/^INSERT INTO keys \(key,value,updated_at\) VALUES \(\?,\?,\?\) ON CONFLICT\(key\) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE CAST/.test(sql));
 const overloaded=await signedTick();restore();
 assert.equal(overloaded.status,503);assert.equal((overloaded.body as {category:string}).category,'database_overload');
 assert.equal(lines.length,2,'the line is emitted even when the tick throws');
 assert.equal(telegram.length,1);
 // Bridge path: POST /api/service/inbox/outbox keeps its own checkpoint, logs at most once per 60 s, and responses are unchanged.
 const outbox=()=>ROUTE_POST(new Request('http://localhost/api/service/inbox/outbox',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({accountId:'acct-1'})}));
 delete environment.D1_QUERY_DIAGNOSTIC;
 const offPoll=await outbox();const offBody=await offPoll.text();
 environment.D1_QUERY_DIAGNOSTIC='on';
 Date.now=()=>Date.parse('2026-03-02T09:03:00Z');
 const p1=await outbox();assert.equal(p1.status,offPoll.status);assert.equal(await p1.text(),offBody,'the response is byte-identical with the diagnostic on');
 assert.equal(lines.length,3,'the first bridge poll in this isolate emits its delta (overlapping the tick lines, as stated)');
 assert.equal((JSON.parse(lines[2]) as {source:string}).source,'service-inbox');
 Date.now=()=>Date.parse('2026-03-02T09:03:30Z');
 await outbox();assert.equal(lines.length,3,'inside the 60 s window nothing more is logged');
 Date.now=()=>Date.parse('2026-03-02T09:04:01Z');
 await Promise.all([outbox(),outbox(),outbox()]);
 assert.equal(lines.length,4,'after the window one line for the burst');
 const poll=JSON.parse(lines[3]) as {source:string;globalTotal:boolean;windowMs:number;overlaps:Record<string,string>};
 assert.equal(poll.source,'service-inbox');assert.equal(poll.globalTotal,false);assert.ok(poll.windowMs>=60_000);assert.equal(poll.overlaps.otherSource,'possible');
 assert.doesNotMatch(lines[3],/acct-1|"owner"|json_extract|SELECT \*|'/);
 Date.now=()=>Date.parse('2026-03-02T09:05:05Z');
 const bad=await ROUTE_POST(new Request('http://localhost/api/service/inbox/outbox',{method:'POST',headers:{'content-type':'application/json'},body:'not json'}));
 assert.ok(bad.status>=400,'an invalid request still fails the same way');assert.equal(lines.length,5,'the line is still emitted on the error path (finally)');
 // Expiry during operation on the real routes: past the deadline a tick records and logs nothing and the inspection route says enabled=false.
 Date.now=()=>Date.parse('2026-03-02T20:00:01Z');
 const expired=await signedTick();assert.equal(expired.status,200);assert.equal(lines.length,5,'no line after the deadline');
 assert.equal(('degraded' in expired.body),false);
 // Activation failure on the real routes: a deadline getter that throws leaves tick and bridge responses unchanged and logs nothing.
 Object.defineProperty(environment,'D1_QUERY_DIAGNOSTIC_UNTIL',{configurable:true,get(){throw new Error('env broken');}});
 Date.now=()=>Date.parse('2026-03-02T09:06:00Z');
 const brokenTick=await signedTick();assert.equal(brokenTick.status,200);assert.deepEqual(Object.keys(brokenTick.body).sort(),Object.keys(off.body).sort());
 const brokenPoll=await outbox();assert.equal(brokenPoll.status,offPoll.status);assert.equal(await brokenPoll.text(),offBody);
 assert.equal(lines.length,5,'nothing logged when activation fails');
 const count=sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key LIKE '%diagnostic%' OR key LIKE '%families%'").get() as {n:number};
 assert.equal(count.n,0,'nothing is persisted');
});

test('a slow segment defers later work and the next signed tick resumes fairly without repeating a goal check-in',async t=>{
 const {sqlite,telegram}=await dueGoalFixture(t);
 const originalInfo=console.info;const timings:unknown[][]=[];console.info=(...args:unknown[])=>{timings.push(args);};t.after(()=>{console.info=originalInfo;});
 const restore=beforeWhen((sql)=>/SELECT id FROM records WHERE owner=\? AND kind='event'/.test(sql),async()=>{Date.now=()=>Date.parse('2026-03-02T09:00:51Z');});
 t.after(restore);
 const first=await signedTick();restore();
 assert.equal(first.status,200);assert.deepEqual(first.body.deferred,{remaining:7});
 assert.equal(telegram.length,1,'the due goal was sent before slow work');
 assert.equal((sqlite.prepare("SELECT value FROM keys WHERE key='scheduler:segment-cursor:owner'").get() as {value:string}).value,'1');
 assert.ok(timings.some(args=>args[0]==='Oron scheduler segment timing'&&args[1]==='events'&&args[2]===21000));
 assert.ok(timings.every(args=>args.length===3&&typeof args[1]==='string'&&typeof args[2]==='number'),'timings contain only a segment name and duration');
 const second=await signedTick();assert.equal(second.status,200);assert.equal('deferred' in second.body,false);
 assert.equal(telegram.length,1,'the next tick does not resend the check-in');
 assert.ok(timings.some(args=>args[1]==='memory-learning'),'later work is reached on the next tick');
 const names=timings.filter(args=>args[0]==='Oron scheduler segment timing').map(args=>args[1]);
 assert.ok(names.indexOf('telegram')<names.indexOf('jobs'),'Telegram commands are processed before general jobs');
 assert.ok(names.indexOf('sources')<names.indexOf('delivery'),'source refresh precedes scheduled delivery');
});

test('an overload after cursor reservation rotates the next signed tick past the failed segment',async t=>{
 const {sqlite,telegram}=await dueGoalFixture(t);
 const restore=throwWhen(sql=>/SELECT id FROM records WHERE owner=\? AND kind='event'/.test(sql));t.after(restore);
 const first=await signedTick();assert.equal(first.status,503);assert.equal(first.headers.get('Retry-After'),'120');assert.equal(telegram.length,1);
 assert.equal((sqlite.prepare("SELECT value FROM keys WHERE key='scheduler:segment-cursor:owner'").get() as {value:string}).value,'1');
 restore();
 const seen:unknown[][]=[];const originalInfo=console.info;console.info=(...args:unknown[])=>{seen.push(args);};t.after(()=>{console.info=originalInfo;});
 const next=await signedTick();assert.equal(next.status,200);assert.equal(telegram.length,1);
 const names=seen.filter(args=>args[0]==='Oron scheduler segment timing').map(args=>args[1]);
 assert.ok(names.indexOf('whatsapp-advisories')<names.indexOf('events'),'the recovery starts at the next segment');
});

// Historical property for b0b6014c. Only the exact held occurrence can recover its missing notice.
for (const elapsedMinutes of [5, 20, 120]) {
 test(`Held job reconstructs one exact notice after ${elapsedMinutes} minutes`, async t => {
  const { sqlite, telegram, goal } = await dueGoalFixture(t);
  const { jobRunId, tickAccountabilityJobs } = await import('../lib/oron/jobs.ts');
  const { eventId } = await import('../lib/oron/events.ts');
  const { dismissNotice } = await import('../lib/oron/event-consumer.ts');
  const scheduledFor = Date.parse('2026-03-02T09:00:00Z');
  let now = scheduledFor + elapsedMinutes * 60_000;
  Date.now = () => now;
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextRunAt',NULL,'$.lastRunStatus','uncertain','$.lastRunAt',?) WHERE id=?")
   .run(scheduledFor, goal.jobId);
  const runKey = jobRunId(goal.jobId, scheduledFor);
  for (const occurrence of [scheduledFor - 24 * 60 * 60_000, scheduledFor]) {
   sqlite.prepare("INSERT INTO records VALUES(?,'owner','job-run',?,?,?)").run(
    jobRunId(goal.jobId, occurrence), JSON.stringify({
     jobId: goal.jobId, scheduledFor: occurrence, status: 'uncertain', startedAt: occurrence, attempts: 1,
    }), occurrence, occurrence,
   );
  }
  const events = () => sqlite.prepare("SELECT id FROM records WHERE kind='event' AND json_extract(data,'$.type')='job.run.uncertain'").all()
   .map(row => row.id);
  const notices = () => sqlite.prepare("SELECT id,json_extract(data,'$.status') AS status FROM records WHERE kind='notice'").all();
  const before = sqlite.prepare("SELECT data FROM records WHERE id=?").get(goal.jobId)?.data;
  await tickAccountabilityJobs('owner', now);
  assert.deepEqual(events(), []);
  assert.deepEqual(notices(), []);

  assert.equal((await signedTick()).status, 200);
  assert.deepEqual(events(), [eventId('owner', 'job.run.uncertain', runKey)]);
  assert.equal(notices().length, 1);
  assert.equal(notices()[0].status, 'open');
  assert.equal(await dismissNotice('owner', String(notices()[0].id), now), true);
  now += 60_000;
  assert.equal((await signedTick()).status, 200);
  assert.deepEqual(events(), [eventId('owner', 'job.run.uncertain', runKey)]);
  assert.deepEqual(notices().map(notice => notice.status), ['dismissed']);
  assert.equal(sqlite.prepare("SELECT data FROM records WHERE id=?").get(goal.jobId)?.data, before);
  assert.deepEqual(telegram, []);
 });
}

// Historical property for ee21f5b1. One malformed legacy record cannot stop outcome lookup.
for (const corruptedKind of ['followup', 'workflow-run'] as const) {
 for (const malformed of ['{', '{"invalid":}', 'truncated legacy text']) {
  test(`Commitment outcome lookup skips malformed ${corruptedKind} rows: ${malformed}`, async t => {
   const { sqlite, telegram } = await dueGoalFixture(t);
   const { settleCommitmentOutcomes } = await import('../lib/oron/commitment-outcome.ts');
   const initial = Date.now();
   const insert = sqlite.prepare("INSERT INTO records VALUES(?,'owner',?,?,?,?)");
   const tracking = (runId: string) => JSON.stringify({
    title: 'Fixture follow-up', status: 'active', commitment: { completionPlan: { state: 'tracking', runId } },
   });
   const scheduled = tracking('fixture-healthy-run');
   insert.run('fixture-valid-followup', 'followup', scheduled, initial, initial);
   insert.run('fixture-healthy-run', 'workflow-run', JSON.stringify({ status: 'running', privacyRevision: 0 }), initial, initial);
   if (corruptedKind === 'workflow-run') {
    insert.run('fixture-another-followup', 'followup', tracking('fixture-malformed'), initial, initial);
   } else {
    insert.run('fixture-another-run', 'workflow-run', JSON.stringify({ status: 'succeeded', privacyRevision: 0 }), initial, initial);
   }
   insert.run('fixture-malformed', corruptedKind, malformed, initial, initial);

   const rows = sqlite.prepare('SELECT id,data FROM records WHERE id LIKE ? ORDER BY id');
   const prior = rows.all('fixture-%');
   await assert.doesNotReject(settleCommitmentOutcomes('owner', initial));
   await assert.doesNotReject(settleCommitmentOutcomes('owner', initial + 60_000, 'fixture-healthy-run'));
   assert.deepEqual(rows.all('fixture-%'), prior);
   assert.deepEqual(telegram, []);
  });
 }
}

test('an overload after the email lease is claimed reaches the signed scheduler breaker',async t=>{
 const {telegram}=fixture(t);
 const seen=logStatements(t);
 let fired=false;
 const restore=throwWhen((sql,binds)=>!fired&&binds.includes('proactive-email:owner:state')&&/^INSERT INTO keys/.test(sql)&&(fired=true));
 t.after(restore);
 const response=await signedTick();
 assert.equal(response.status,503);
 assert.equal(response.headers.get('Retry-After'),'120');
 assert.deepEqual(response.body.degraded,{segment:'proactive-email',category:'database_overload',retryAfterMs:120000,skippedRemaining:true});
 assert.ok(!seen.some(sql=>/kind='watch'|workflow-run/.test(sql)));
 assert.deepEqual(telegram,[]);
});

test('a continuously enabled refresh runs even when student watch eligibility changes at the budget boundary',async t=>{
 fixture(t);
 const env={SITE_ORIGIN:'https://example.invalid',TOKEN_ENCRYPTION_KEY:'x'.repeat(32),STUDENT_JOURNAL_PARTICIPANTS:'["learner"]',STUDENT_PUBLIC_WATCH_PARTICIPANTS:'[]'};
 const originals=Object.getOwnPropertyDescriptors(environment);
 Object.assign(environment,env);
 t.after(()=>{for(const key of Object.keys(env)){if(originals[key])Object.defineProperty(environment,key,originals[key]);else delete environment[key];}});
 let now=T0;
 t.mock.method(Date,'now',()=>now);
 const seen:string[]=[];
 t.mock.method(console,'info',(...args:unknown[])=>{
  if(args[0]!=='Oron scheduler segment timing')return;
  if(args[1]==='student-watch-discovery')now+=21_000;
  if(args[1]==='youtube-push'||args[1]==='student-watches')seen.push(args[1]);
 });
 // A signed tick still runs one deferrable task when the first phase used the whole budget.
 // Remove the watch after its first turn and bring it back every ninth tick.
 for(let tick=1;tick<=22;tick++){
  environment.STUDENT_PUBLIC_WATCH_PARTICIPANTS=tick<=9||tick%9===0?'["learner"]':'[]';
  now+=60_000;
  const result=await signedTick();
  assert.equal(result.status,200);
  assert.ok(result.body.deferred);
 }
 assert.ok(seen.includes('student-watches'));
 assert.ok(seen.filter(name=>name==='youtube-push').length>=2,JSON.stringify(seen));
});
