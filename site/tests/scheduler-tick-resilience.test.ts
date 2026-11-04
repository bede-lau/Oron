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
const service=await import('../../scheduler-service/index.mjs');
const {createGoal}=await import('../lib/oron/accountability.ts');
const {saveSettings}=await import('../lib/oron/store.ts');
const SECRET='s'.repeat(40);
const T0=Date.parse('2026-03-01T12:00:00Z');

async function signedTick(){
 const response=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:service.tickHeaders(SECRET) as Record<string,string>,body:'{}'}));
 return {status:response.status,body:await response.json() as Record<string,unknown>};
}

test('a record the delivery segment cannot read does not turn the whole scheduler tick into a 500 or stop due goal check-ins',async t=>{
 const {sqlite,telegram,errors}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:00:30Z');t.after(()=>{Date.now=realNow;});
 const healthy=await signedTick();
 assert.equal(healthy.status,200);assert.equal(healthy.body.ok,true);assert.equal(telegram.length,1,'the due goal check-in is delivered by a healthy full tick');
 // One unreadable follow-up row: list() parses record data, so the delivery segment throws before the jobs segment runs.
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('bad-followup','owner','followup','{not json',1,1);
 await createGoal('owner',{title:'Write',nextStep:'One paragraph',tone:'direct',schedule:{type:'daily',time:'09:00'}},T0);
 Date.now=()=>Date.parse('2026-03-02T09:01:30Z');
 const degraded=await signedTick();
 assert.equal(degraded.status,200,`the tick must report the failing segment instead of failing the request: ${JSON.stringify(degraded.body)} ${JSON.stringify(errors)}`);
 assert.equal(degraded.body.ok,true);assert.equal(degraded.body.duplicate,false);
 assert.equal(telegram.length,2,'the jobs segment still runs after the delivery segment fails');
 const receipt=sqlite.prepare("SELECT value FROM keys WHERE key='last-service-tick-error:owner'").get() as {value:string}|undefined;
 assert.ok(receipt,'the failing segment is recorded for the owner');
 const parsed=JSON.parse(receipt!.value) as Record<string,unknown>;
 assert.equal(parsed.segment,'delivery');assert.equal(parsed.name,'SyntaxError');
 assert.doesNotMatch(receipt!.value,/not json|owner/,'the receipt carries no record content or identifiers');
 const goalTick=await ROUTE_POST(new Request('http://localhost/api/service/goals',{method:'POST'}));
 assert.equal(goalTick.status,200,'the narrow goal tick never read follow-ups');
});

const OVERLOAD='D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window';
function overloadWhen(match:(sql:string)=>boolean){
 const base=(environment.DB as {prepare:(sql:string)=>unknown}).prepare;
 (environment.DB as {prepare:unknown}).prepare=(sql:string)=>{if(match(sql))return {bind:()=>({first:async()=>{throw new Error(OVERLOAD);},all:async()=>{throw new Error(OVERLOAD);},run:async()=>{throw new Error(OVERLOAD);}}),first:async()=>{throw new Error(OVERLOAD);},all:async()=>{throw new Error(OVERLOAD);},run:async()=>{throw new Error(OVERLOAD);}};return base(sql);};
 return ()=>{(environment.DB as {prepare:unknown}).prepare=base;};
}
test('a database overload inside the tick is reported as degraded with a retry window, stops the rest of that tick, and is never reported as ok',async t=>{
 const {sqlite,telegram,errors}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:00:30Z');t.after(()=>{Date.now=realNow;});
 const seen:string[]=[];const baseline=(environment.DB as {prepare:(sql:string)=>unknown}).prepare;(environment.DB as {prepare:unknown}).prepare=(sql:string)=>{seen.push(sql);return baseline(sql);};
 const restore=overloadWhen(sql=>/kind='watch'/.test(sql));t.after(restore);
 const degraded=await signedTick();
 assert.equal(degraded.status,200);assert.equal(degraded.body.ok,true);
 assert.deepEqual(degraded.body.degraded,{segment:'delivery',category:'database_overload',retryAfterMs:120000},JSON.stringify(degraded.body));
 assert.equal(telegram.length,0,'after an overload the jobs segment is not run inside the same window');
 assert.ok(!seen.some(sql=>/memory-learning-job|inbox|workflow-run|kind='event'/.test(sql)),'later segments issue no statements after an overload');
 const receipt=JSON.parse(String((sqlite.prepare("SELECT value FROM keys WHERE key='last-service-tick-error:owner'").get() as {value:string}).value)) as Record<string,unknown>;
 assert.equal(receipt.segment,'delivery');assert.equal(receipt.category,'database_overload');assert.equal(receipt.name,'Error');
 assert.ok(errors.some(args=>args[0]==='Oron service tick segment failed'&&args[1]==='delivery'&&args[3]==='database_overload'));
 restore();
 Date.now=()=>Date.parse('2026-03-02T09:03:00Z');
 const recovered=await signedTick();
 assert.equal(recovered.status,200);assert.equal('degraded' in recovered.body,false,'a clean tick carries no degraded marker');
 assert.equal(telegram.length,1,'the due check-in goes out on the next clean tick');
 assert.equal(sqlite.prepare("SELECT value FROM keys WHERE key='last-service-tick-error:owner'").get(),undefined,'the receipt clears on a clean tick');
});
test('a database overload before the tick lock becomes 503 with Retry-After, not a bare 500',async t=>{
 fixture(t);
 const restore=overloadWhen(sql=>/^INSERT OR IGNORE INTO keys/.test(sql));t.after(restore);
 const response=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:service.tickHeaders(SECRET) as Record<string,string>,body:'{}'}));
 assert.equal(response.status,503);assert.equal(response.headers.get('Retry-After'),'120');
 const body=await response.json() as Record<string,unknown>;assert.equal(body.category,'database_overload');assert.equal(body.retryAfterMs,120000);assert.doesNotMatch(String(body.error),/D1_ERROR|window/);
});

test('an overload while claiming a job run leaves the job unsent and unsent-looking, and nonce replay protection survives pruning and a failed prune',async t=>{
 const {sqlite,telegram}=fixture(t);
 await saveSettings('owner',{telegramChatId:'1',telegramUserId:'1',timeZone:'Europe/London'});
 const goal=await createGoal('owner',{title:'Read',nextStep:'Five pages',tone:'gentle',schedule:{type:'daily',time:'09:00'}},T0);
 const realNow=Date.now;Date.now=()=>Date.parse('2026-03-02T09:00:30Z');t.after(()=>{Date.now=realNow;});
 const restore=overloadWhen(sql=>/'job-run'/.test(sql));t.after(restore);
 const degraded=await signedTick();
 assert.equal(degraded.status,200);assert.equal((degraded.body.degraded as {segment:string}).segment,'jobs');assert.equal((degraded.body.degraded as {category:string}).category,'database_overload');
 assert.equal(telegram.length,0);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job-run' AND json_extract(data,'$.status')='sent'").get()!.n,0,'nothing claims delivery succeeded');
 const job=JSON.parse(String((sqlite.prepare("SELECT data FROM records WHERE kind='job' AND id=?").get(goal.jobId) as {data:string}).data)) as Record<string,unknown>;
 assert.notEqual(job.lastRunStatus,'sent');assert.equal(job.nextRunAt,Date.parse('2026-03-02T09:00:00Z'),'the due occurrence is still owed');
 restore();
 // Replay protection: the nonce of a tick stays claimed, pruning only removes nonces past the TTL, and a failed prune releases its claim.
 const headers=service.tickHeaders(SECRET) as Record<string,string>;
 const first=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers,body:'{}'}));assert.equal(first.status,200);assert.equal(telegram.length,1,'the owed check-in goes out on the next clean tick');
 sqlite.prepare("UPDATE keys SET updated_at=0 WHERE key='scheduler:nonce:pruned'").run();sqlite.prepare("UPDATE keys SET value='0' WHERE key='scheduler:nonce:pruned'").run();
 sqlite.prepare("INSERT INTO keys (key,value,updated_at) VALUES ('scheduler:nonce:deadbeefdeadbeef','1',?)").run(Date.now()-20*60_000);
 const second=await signedTick();assert.equal(second.status,200);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key='scheduler:nonce:deadbeefdeadbeef'").get()!.n,0,'an expired nonce is pruned');
 assert.ok(sqlite.prepare("SELECT value FROM keys WHERE key='scheduler:nonce:pruned'").get(),'the prune marker is never deleted');
 const replay=await ROUTE_POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers,body:'{}'}));assert.equal(replay.status,401,'the earlier nonce is still refused after pruning');
 sqlite.prepare("UPDATE keys SET value='0' WHERE key='scheduler:nonce:pruned'").run();
 const failPrune=overloadWhen(sql=>/^DELETE FROM keys WHERE key COLLATE BINARY/.test(sql));
 const third=await signedTick();failPrune();
 assert.equal(third.status,200,'a failed prune never fails the tick');
 assert.equal((sqlite.prepare("SELECT value FROM keys WHERE key='scheduler:nonce:pruned'").get() as {value:string}).value,'0','a failed prune releases its claim so the next tick retries');
});
