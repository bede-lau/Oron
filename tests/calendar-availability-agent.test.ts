import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

/**
 * Provider-free regression for the Telegram report of 20 Oct 2026: a read-only
 * availability question must be answered from a fresh Google Calendar read with
 * zero model requests, through the real ask() pipeline and durable turn.
 */
const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('b'.repeat(32)),MODEL_FIRST_ROUTER:'false'};
(globalThis as unknown as Data).__oronAvailabilityEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-availability:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-availability:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-availability:env')return {format:'module',source:'export const env=globalThis.__oronAvailabilityEnv;',shortCircuit:true};
  if(url==='oron-availability:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal,get}=await import('../lib/oron/store.ts');
const {executeTurn,turnAskOptions,turnFingerprint}=await import('../lib/oron/turns.ts');
const {renderTelegramReply}=await import('../lib/oron/format.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 const original=globalThis.fetch;
 const requests:string[]=[];
 t.after(()=>{globalThis.fetch=original;});
 return {sqlite,requests,mock(handler:(url:URL)=>Promise<Response>|Response){globalThis.fetch=async(input)=>{const url=new URL(String(input));requests.push(url.href);return handler(url);};}};
}
const exact='What\'s a free time I can slot a dinner this week';
const page=(items:unknown[])=>Response.json({items});
const event=(start:string,end:string)=>({id:'e-'+start,status:'confirmed',start:{dateTime:start},end:{dateTime:end}});

test('the exact Telegram request is answered from a fresh calendar read with zero model requests',async t=>{
 // Frozen clock (Tue 20 Oct 2026): "this week" and "next week" are deterministic fixture scopes.
 (t as unknown as {mock:{timers:{enable:(o:{apis:'Date'[];now:number})=>void}}}).mock.timers.enable({apis:['Date'],now:Date.UTC(2026,9,20,11,27)});
 const {sqlite,requests,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000}));
 mock(url=>{
  if(url.hostname==='www.googleapis.com'&&/^\/calendar\/v3\/calendars\/primary\/events$/.test(url.pathname)){
   const min=url.searchParams.get('timeMin')!;const first=new Date(Date.parse(min)+18*3_600_000).toISOString();
   return page([event(first,new Date(Date.parse(first)+4*3_600_000).toISOString())]);
  }
  throw new Error('Unexpected request '+url.href);
 });
 const result=await ask('owner',exact);
 assert.equal(result.model,'deterministic');assert.equal(result.route.reason,'calendar_availability');
 assert.ok(!requests.some(url=>url.includes('api.openai.com')),'no model request');
 assert.equal(requests.filter(url=>url.includes('/calendar/v3/calendars/primary/events')).length,1);
 assert.ok(!requests.some(url=>/calendarList|freeBusy/.test(url)));
 assert.match(result.reply.summary,/^(?:[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}(?: \d{4})? [\d:]+ [ap]m–[\d:]+ [ap]m works for dinner \(London time\)(?:\.\s|$)|I couldn’t find a free 90-minute dinner this week)/);
 assert.doesNotMatch(result.reply.summary,/can’t see your calendar|could work|tentative/i);
 assert.equal(result.completion.checks[0].id,'calendar_availability_read');
 const saved=await get('owner','message',result.id);
 assert.ok(saved);assert.equal(saved.availability.kind,'dinner');assert.deepEqual(saved.availability.calendars,['primary']);
 // Telegram rendering keeps the v87 contract: conversational text, no Sources block.
 const rendered=renderTelegramReply(result.reply);
 assert.doesNotMatch(rendered.text,/\bSources\b/);assert.ok(!rendered.entities.some(entity=>entity.type==='text_link'));
 assert.equal(result.actionIds.length,0);
 const actions=sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get() as {n:number};
 assert.equal(actions.n,0,'no event draft was created');

 // A short follow-up in the same conversation inherits the dinner request and stays model-free.
 const followUp=await ask('owner','What about next week?',false,undefined,result.conversation.id);
 assert.equal(followUp.model,'deterministic');
 assert.ok(!requests.some(url=>url.includes('api.openai.com')));
 assert.match(followUp.reply.summary,/Tue 27 Oct/);
 const followUpRead=requests.filter(url=>url.includes('/calendar/v3/calendars/primary/events'));
 assert.equal(followUpRead.length,2);
 assert.notEqual(new URL(followUpRead[1]).searchParams.get('timeMin'),new URL(followUpRead[0]).searchParams.get('timeMin'));
});

test('a denied or failed calendar read is reported honestly through a durable turn, with no model fallback and no invented slot',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000}));
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('chat-1','owner','conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}));
 mock(url=>url.hostname==='www.googleapis.com'?new Response(null,{status:403}):Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'model answer',sections:[],sources:[],followUp:null})}]}]}));
 const requestHash=await turnFingerprint({message:exact});
 const outcome=await executeTurn({owner:'owner',conversationId:'chat-1',key:'telegram-1',requestHash,channel:'telegram'},turn=>ask('owner',exact,false,undefined,'chat-1',turnAskOptions('owner',turn,{})));
 assert.equal(outcome.kind,'completed');
 if(outcome.kind!=='completed')return;
 assert.ok(!requests.some(url=>url.includes('api.openai.com')),'no model fallback');
 assert.equal(outcome.result.reply.summary,'I couldn’t check your calendar just now, so I can’t confirm a time yet');
 assert.equal(outcome.result.completion.status,'incomplete');
 const turn=sqlite.prepare("SELECT data FROM records WHERE kind='agent-run'").all() as {data:string}[];
 assert.ok(turn.some(row=>JSON.parse(row.data).status==='succeeded'),'turn receipt committed with the honest answer');
});

test('an explicit source scope or a create request leaves the deterministic path alone',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000}));
 mock(url=>{if(url.hostname==='www.googleapis.com')return page([]);return Response.json({output:[{type:'function_call',name:'classify_action_turn',arguments:JSON.stringify({intent:'none',kind:null})}]});});
 await ask('owner',exact,false,[]).catch(()=>undefined);
 assert.ok(!requests.some(url=>url.includes('/calendar/v3/')),'scoped request did not read the calendar deterministically');
});

test('a calendar source refreshed or revoked during the read fails the fenced append; a follow-up records its lineage',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000}));
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('chat-2','owner','conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}));
 sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run('cal-source','owner','source',JSON.stringify({provider:'calendar',title:'Team calendar',url:'https://calendar.google.com/',status:'ready',revision:7,selection:{calendarId:'team@group.calendar.google.com',limit:50}}));
 let raceOnce=true;
 mock(url=>{
  if(url.hostname!=='www.googleapis.com')throw new Error('Unexpected request '+url.href);
  if(url.pathname.includes('team%40group')&&raceOnce){raceOnce=false;sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',8) WHERE id='cal-source'").run();}
  return page([]);
 });
 await assert.rejects(ask('owner',exact,false,undefined,'chat-2'),/changed while Oron was checking the calendar/);
 assert.equal(requests.filter(url=>url.includes('/calendar/v3/')).length,2,'primary and the connected calendar were both read');
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='message'").get()!.n,0,'nothing was appended under a stale source revision');
 // Stable now: the answer records the exact calendar source revision it used.
 const result=await ask('owner',exact,false,undefined,'chat-2');
 const saved=await get('owner','message',result.id);
 assert.deepEqual(saved!.sourceRevisions,[{id:'cal-source',revision:8}]);assert.deepEqual(saved!.sourceIds,['cal-source']);
 assert.deepEqual(saved!.availability.calendars,['primary','team@group.calendar.google.com']);
 const followUp=await ask('owner','What about next week?',false,undefined,'chat-2');
 const followUpSaved=await get('owner','message',followUp.id);
 assert.deepEqual(followUpSaved!.contextMessageRefs,[{id:result.id,conversationId:'chat-2'}]);
 assert.ok(!requests.some(url=>url.includes('api.openai.com')));
});

test('an impossible date gets a clarification with no calendar or model request',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000}));
 mock(url=>{throw new Error('Unexpected request '+url.href);});
 const result=await ask('owner','Any free dinner time on 31 February?');
 assert.equal(result.route.reason,'calendar_availability_clarification');
 assert.equal(result.reply.summary,'“31 february” isn’t a real date. What date should I check?');assert.equal(result.reply.followUp,null);
 assert.equal(result.completion.status,'needs_input');
 assert.equal(requests.length,0);
 // "Friday" completes the pending request: a fresh calendar read, still no model request.
 mock(url=>{if(url.hostname==='www.googleapis.com')return page([]);throw new Error('Unexpected request '+url.href);});
 const friday=await ask('owner','Friday',false,undefined,result.conversation.id);
 assert.equal(friday.route.reason,'calendar_availability');
 assert.match(friday.reply.summary,/Fri \d{1,2} \w{3}.*works for dinner/);
 assert.equal(requests.filter(url=>url.includes('/calendar/v3/calendars/primary/events')).length,1);
 assert.ok(!requests.some(url=>url.includes('api.openai.com')));
 const fridayRead=new URL(requests.find(url=>url.includes('/calendar/v3/'))!);
 assert.equal(new Date(fridayRead.searchParams.get('timeMax')!).getTime()-new Date(fridayRead.searchParams.get('timeMin')!).getTime(),86_400_000,'exactly one day read');
});

test('an ambiguous "at 7" asks am/pm and "pm" completes it as an exact evening check with zero model requests',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000}));
 mock(url=>{if(url.hostname==='www.googleapis.com')return page([]);throw new Error('Unexpected request '+url.href);});
 const asked=await ask('owner','Am I free for a call Friday at 7?');
 assert.equal(asked.reply.summary,'Did you mean 7am or 7pm?');
 assert.equal(requests.length,0);
 const answer=await ask('owner','pm',false,undefined,asked.conversation.id);
 assert.equal(answer.route.reason,'calendar_availability');
 assert.match(answer.reply.summary,/^Yep, Fri \d{1,2} \w{3}(?: \d{4})? 7 pm–8 pm is free \(London time\)$/);
 assert.equal((await get('owner','message',answer.id))!.availability.fixedStart,'19:00');
 assert.ok(!requests.some(url=>url.includes('api.openai.com')));
});
