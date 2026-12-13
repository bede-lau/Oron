import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('r'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'false'};
(globalThis as unknown as Data).__oronReviewEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-review:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-review:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-review:env')return {format:'module',source:'export const env=globalThis.__oronReviewEnv;',shortCircuit:true};
  if(url==='oron-review:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal}=await import('../lib/oron/store.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {learningStore}=await import('../lib/oron/learning.ts');
const {parseCalendarDay}=await import('../lib/oron/calendar-agenda-intent.ts');
const {zonedTimeToUtc}=await import('../lib/oron/schedule-time.ts');
const {decideCalendarTurn,parseCalendarTask}=await import('../lib/oron/calendar-task.ts');
const {refreshAutoMemory,setMemoryLearning,filterEligibleAutoMemories}=await import('../lib/oron/auto-memory.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
const ZONE='Europe/London';
const friday=(()=>{const day=parseCalendarDay('friday',Date.now(),ZONE);if(!day||!('date' in day))throw new Error('date');return day;})();
const saturday=(()=>{const day=parseCalendarDay('saturday',Date.now(),ZONE);if(!day||!('date' in day))throw new Error('date');return day;})();
const at=(date:string,time:string)=>new Date(zonedTimeToUtc(date,time,ZONE)).toISOString();
type Event={id:string;summary:string;status?:string;etag:string;updated:string;start:{dateTime:string;timeZone?:string};end:{dateTime:string;timeZone?:string};location?:string;htmlLink:string;recurringEventId?:string;calendar?:string};
const event=(id:string,summary:string,date:string,start:string,end:string,extra:Partial<Event>={}):Event=>({id,summary,status:'confirmed',etag:`"${id}-v1"`,updated:'2026-10-20T10:00:00.000Z',start:{dateTime:at(date,start)},end:{dateTime:at(date,end)},htmlLink:`https://calendar.google.com/calendar/event?eid=${id}`,...extra});

function fixture(t:{after:(fn:()=>void)=>void},options:{failOutcomeInserts?:number}={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 let failOutcomeInserts=options.failOutcomeInserts??0;
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values) as Data??null,all:async()=>({results:sqlite.prepare(sql).all(...values) as Data[]}),run:async()=>{
  if(failOutcomeInserts>0&&/INSERT INTO records/.test(sql)&&values[2]==='task-outcome'){failOutcomeInserts--;throw new Error('D1 storage temporarily unavailable');}
  return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const calls:{url:URL;method:string}[]=[],modelCalls:string[]=[];
 const calendar:{events:Event[];deny?:boolean}={events:[]};
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input)),method=init?.method||'GET';calls.push({url,method});
  if(url.hostname==='api.openai.com'){
   modelCalls.push(String(init?.body||''));
   const body=JSON.parse(String(init?.body||'{}'));
   // Stand-in classifier: status for receipt questions, otherwise none (no permission is ever granted).
   if(JSON.stringify(body.tools||[]).includes('classify_action_turn'))return Response.json({output:[{type:'function_call',name:'classify_action_turn',call_id:'c',arguments:JSON.stringify({intent:/go through|did it/i.test(JSON.stringify(body.input))?'status':'none',kind:null})}]});
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'ok, synthetic model reply',sections:[],sources:[],followUp:null,calendarLocationCandidate:null})}]}],usage:{input_tokens:1,output_tokens:1}});
  }
  if(url.hostname!=='www.googleapis.com')throw new Error('Unexpected outbound request in offline test: '+url.hostname);
  if(method!=='GET')throw new Error('Provider write attempted in a read/draft test');
  if(calendar.deny)return new Response(null,{status:401});
  const match=url.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
  if(!match)return new Response(null,{status:404});
  const calendarId=decodeURIComponent(match[1]);
  const mine=calendar.events.filter(item=>(item.calendar||'primary')===calendarId);
  if(match[2]){const found=mine.find(item=>item.id===decodeURIComponent(match[2]));if(!found)return new Response(null,{status:404});const {calendar:_c,...body}=found;void _c;return Response.json(body);}
  const min=Date.parse(url.searchParams.get('timeMin')||''),max=Date.parse(url.searchParams.get('timeMax')||'');
  return Response.json({items:mine.filter(item=>Date.parse(item.start.dateTime)>=min&&Date.parse(item.start.dateTime)<max).map(({calendar:_c,...body})=>{void _c;return body;})});
 };
 const rows=(kind:string)=>(sqlite.prepare('SELECT id,data,created_at,updated_at FROM records WHERE kind=?').all(kind) as Data[]).map(row=>({...JSON.parse(row.data),id:row.id}));
 const connect=async()=>sqlite.prepare('INSERT OR REPLACE INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000,timeZone:ZONE,googleConnectionId:'connection-1'}));
 const outcomeFor=(messageId:string)=>rows('task-outcome').filter(row=>row.observableResult?.messageId===messageId);
 return {sqlite,calls,calendar,rows,connect,outcomeFor,modelCalls};
}

const actionsOf=(rows:(kind:string)=>Data[])=>rows('action');

test('R5 held-out: quoted, reported, advice, hypothetical and negated edits never acquire a calendar task or draft; genuine commands still do',async t=>{
 const {calendar,connect,rows,modelCalls}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30',{start:{dateTime:at(friday.date,'19:00'),timeZone:ZONE},end:{dateTime:at(friday.date,'20:30'),timeZone:ZONE}})];
 for(const message of ['What does “move my dinner event Friday to 5pm” mean?','Should I move my dinner event Friday to 5pm?','Sam said move the dinner on Friday to 5pm','If I move dinner Friday to 5pm will it clash?','Don’t move my dinner on Friday to 5pm','Can I move my dinner on Friday to 5pm?','Should I move my dinner with Kassandra to 5pm?','Sam said: move dinner with Kassandra to 5pm']){
  const result=await ask('owner',message);
  assert.doesNotMatch(result.route.reason,/^calendar_task_update/,message);
  assert.equal(actionsOf(rows).length,0,message);
 }
 assert.ok(modelCalls.length>0,'non-directives fall through to the ordinary (intercepted) path');
 const quoted=await ask('owner','Move "Dinner with Kassandra" on Friday to 5pm');
 assert.match(quoted.route.reason,/^calendar_(?:task_update_draft|update_review)$/,'a quoted event title inside a genuine command is a target, not a quotation');
 assert.equal(actionsOf(rows).length,1,quoted.reply.summary);
 assert.equal(actionsOf(rows)[0].payload.start,at(friday.date,'17:00'));
 assert.equal(actionsOf(rows)[0].payload.eventId,'dinner-fri');
 const polite=await ask('owner','Can you move my dinner on Friday to 6pm?');
 assert.equal(polite.route.reason,'calendar_task_update_draft');
});

test('R7 held-out: an independent request during a pending edit is a new topic; terse field answers still resume',async t=>{
 const {calendar,connect,rows}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30'),event('lunch-fri','Lunch with Ada',friday.date,'12:00','13:00')];
 const pending=await ask('owner','I want to edit the dinner on Friday');
 assert.match(pending.reply.summary,/What should I change/);
 const conversationId=pending.conversation.id;
 for(const message of ['Send Sam the report at 8pm','Change my reminder to 8pm','Should I make it 8pm?']){
  const result=await ask('owner',message,false,undefined,conversationId);
  assert.doesNotMatch(result.route.reason,/^calendar_task/,message);assert.equal(actionsOf(rows).length,0,message);
 }
 // The interrupting turns ended the pending edit; start again and answer tersely.
 const again=await ask('owner','I want to edit an event on Friday',false,undefined,conversationId);
 assert.match(again.reply.summary,/Which one on/);
 const ordinalTopic=await ask('owner','First, search my emails for receipts',false,undefined,conversationId);
 assert.doesNotMatch(ordinalTopic.route.reason,/^calendar_task/,'an ordinal inside a new request is not a selection');
 await ask('owner','I want to edit an event on Friday',false,undefined,conversationId);
 const picked=await ask('owner','the second one',false,undefined,conversationId);
 assert.equal(picked.route.reason,'calendar_task_calendar_update_change');
 const draft=await ask('owner','8pm',false,undefined,conversationId);
 assert.equal(draft.route.reason,'calendar_task_update_draft');
 assert.equal(actionsOf(rows)[0].payload.eventId,'dinner-fri','events are listed by start time; the second is the dinner');
});

test('R6: day membership uses the query timezone across midnight; provider zone is kept for the payload; DST is honoured',async t=>{
 const {calendar,connect,rows}=fixture(t);await connect();
 const late={...event('late-fri','Late dinner',friday.date,'00:30','01:30'),start:{dateTime:at(friday.date,'00:30'),timeZone:'America/Los_Angeles'},end:{dateTime:at(friday.date,'01:30'),timeZone:'America/Los_Angeles'}};
 calendar.events=[late];
 const first=await ask('owner','I want to edit the dinner on Friday');
 assert.match(first.reply.summary,/What should I change/,'a Friday 00:30 London event is still Friday in the query timezone');
 const draft=await ask('owner','move it to 1am',false,undefined,first.conversation.id);
 assert.equal(draft.route.reason,'calendar_task_update_draft');
 const action=actionsOf(rows)[0];assert.equal(action.payload.start,at(friday.date,'01:00'));assert.equal(action.payload.timeZone,'America/Los_Angeles');
 // UK clocks go back on 25 Oct 2026: 10am local after the change is 10:00Z, not 09:00Z.
 calendar.events=[{...event('dst','Sunday brunch','2026-10-25','09:00','10:00')}];
 const dst=await ask('owner','I want to edit the brunch on 25 October 2026');
 await ask('owner','move it to 10am',false,undefined,dst.conversation.id);
 const moved=actionsOf(rows).find(row=>row.payload.eventId==='dst');
 assert.equal(moved?.payload.start,new Date(zonedTimeToUtc('2026-10-25','10:00',ZONE)).toISOString());
 assert.equal(moved?.payload.start,'2026-10-25T10:00:00.000Z');
});

test('R8: malformed persisted task dates decode to null instead of throwing, and chat continues',async t=>{
 const {calendar,connect,sqlite}=fixture(t);await connect();
 const bad={v:1,operation:'update',phase:'select_target',date:'2026-99-99',label:'x',timeZone:ZONE,hint:{},candidates:[],selection:{calendarId:'primary',eventId:'e',title:'t',start:1,end:2,url:'https://calendar.google.com/x',etag:'e',updated:'u',timeZone:ZONE,date:'2026-02-30',selectedAt:1},paused:{v:1,operation:'read',phase:'answered',date:'0000-00-00',timeZone:ZONE}};
 const decoded=parseCalendarTask(bad);
 assert.equal(decoded?.date,null);assert.equal(decoded?.selection,null);assert.equal(decoded?.paused?.date,null);
 assert.equal(parseCalendarTask({...bad,date:'+275760-09-13'})?.date,null);
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30')];
 const chats=conversationStore(environment.DB as D1Database);const conversation=await chats.defaultConversation('owner');
 await chats.append('owner',conversation.id,'old',{summary:'old',sections:[],sources:[],followUp:null},{calendarTask:bad,sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[]});
 const read=await ask('owner','Is there a dinner event Friday?',false,undefined,conversation.id);
 assert.equal(read.route.reason,'calendar_task_read');void sqlite;
});

test('R9: a truncated list never yields an inferred target; ordinals over undisplayed items are refused; narrowing works',async t=>{
 const {calendar,connect,rows}=fixture(t);await connect();
 calendar.events=Array.from({length:10},(_,i)=>event(`dinner-${i}`,'Dinner',friday.date,`${String(12+i).padStart(2,'0')}:00`,`${String(12+i).padStart(2,'0')}:30`));
 const first=await ask('owner','I want to edit the dinner on Friday');
 assert.match(first.reply.summary,/You’ve got 10 events on .*Tell me its title or start time/);
 const last=await ask('owner','the last one',false,undefined,first.conversation.id);
 assert.doesNotMatch(last.reply.summary,/What should I change/,'“last” over an undisplayed list selects nothing');
 assert.equal(actionsOf(rows).length,0);
 const narrowed=await ask('owner','the 9pm one',false,undefined,first.conversation.id);
 assert.match(narrowed.reply.summary,/Dinner · 9–9:30 pm .*What should I change/);
 const draft=await ask('owner','make it 10pm',false,undefined,first.conversation.id);
 assert.equal(draft.route.reason,'calendar_task_update_draft');assert.equal(actionsOf(rows)[0].payload.eventId,'dinner-9');
 // A read showing 5 of 7 with a paused edit asks to narrow instead of offering selection.
 calendar.events=Array.from({length:7},(_,i)=>event(`d7-${i}`,'Dinner',saturday.date,`${String(12+i).padStart(2,'0')}:00`,`${String(12+i).padStart(2,'0')}:30`));
 const edit=await ask('owner','I want to edit an event for saturday');
 const read=await ask('owner','Is there a dinner event saturday?',false,undefined,edit.conversation.id);
 assert.match(read.reply.summary,/\+ 2 more/);assert.equal(read.reply.followUp,'Which one should I edit? Tell me its title or start time');
 const lastAgain=await ask('owner','the last one',false,undefined,edit.conversation.id);
 assert.doesNotMatch(lastAgain.reply.summary,/What should I change/);
});

test('R1: every deterministic reply kind gets a guarded correction anchor',async t=>{
 t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-24T12:00:00.000Z') });
 const {calendar,connect,outcomeFor}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30')];
 const replies=[
  await ask('owner','Find a Yakiniku restaurant for dinner on Saturday 24 October, then make a Google Calendar draft titled "Oron live QA dinner" for 7pm, 90 minutes.'),
  await ask('owner','Schedule event "Team sync" for 11pm today'),
  await ask('owner',"What's on my calendar?"),
  await ask('owner',"What's on my calendar Friday?"),
 ];
 const edit=await ask('owner','I want to edit the dinner on Friday');
 await ask('owner','move it to 8pm',false,undefined,edit.conversation.id);
 const status=await ask('owner','did it go through?',false,undefined,edit.conversation.id);
 assert.equal(status.route.reason,'live_action_state');
 for(const result of [...replies,edit,status]){
  assert.equal(result.model,'deterministic',result.route.reason);
  assert.equal(outcomeFor(result.id).length,1,`${result.route.reason} has a correction anchor`);
 }
});

test('R13 acceptance: an older unrelated draft is never the status target after a new incomplete edit',async t=>{
 const {calendar,connect,rows}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30'),event('lunch-fri','Lunch',friday.date,'12:00','13:00')];
 const a=await ask('owner','I want to edit the lunch on Friday');
 await ask('owner','move it to 1pm',false,undefined,a.conversation.id);
 assert.equal(actionsOf(rows).length,1);
 const b=await ask('owner','I want to edit an event for friday',false,undefined,a.conversation.id);
 assert.match(b.reply.summary,/Which one/);
 const status=await ask('owner','did it go through?',false,undefined,a.conversation.id);
 assert.deepEqual(status.actionIds,[],'draft A is not reported for incomplete task B');
 assert.match(status.reply.summary,/Which action should I check/);
 // A cancelled task likewise has no receipt to report.
 await ask('owner','never mind',false,undefined,a.conversation.id);
 const after=await ask('owner','did it go through?',false,undefined,a.conversation.id);
 assert.deepEqual(after.actionIds,[]);
});

async function seedAnswer(sqlite:DatabaseSync,options:{memory?:Data;memoryUpdatedAt?:number}={}){
 const now=Date.now();
 const insert=(id:string,kind:string,data:Data,time=now)=>sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),time,time);
 insert('conversation-1','conversation',{title:'Chat'});insert('conversation-2','conversation',{title:'Other'});
 insert('memory-0','memory',options.memory??{title:'Note',content:'Production fact',origin:'user',reviewed:true},options.memoryUpdatedAt??100);
 for(const n of [1,2]){
  const conversationId=`conversation-${n}`;
  insert(`capture-${n}`,'task-capture',{conversationId,sourceIds:[],sourceRevisions:[],memoryIds:['memory-0'],wikiIds:[],attachmentIds:[],contextMessageRefs:[],unscopedContext:true,expiresAt:now+60_000,selectedSourceIds:null});
  insert(`user-${n}`,'message',{role:'user',content:`Private question ${n}`,conversationId,memoryIds:['memory-0'],sourceIds:[],sourceRevisions:[],wikiIds:[],attachmentIds:[]},now-1);
  insert(`answer-${n}`,'message',{role:'assistant',content:{summary:'ok',sections:[],sources:[],followUp:null},conversationId,memoryIds:['memory-0'],memoryRevisions:[{id:'memory-0',updatedAt:options.memoryUpdatedAt??100}],sourceIds:[],sourceRevisions:[],wikiIds:[],attachmentIds:[],taskCaptureId:`capture-${n}`,completion:{status:'evidence_ready',checks:[],limitations:[]}});
 }
 const input=(n:number)=>({objective:`Private question ${n}`,conversationId:`conversation-${n}`,memoryIds:['memory-0'],taskCaptureId:`capture-${n}`,model:'gpt-test',route:{reason:'synthesis'},result:'answered',observableResult:{messageId:`answer-${n}`,citationCount:0,stages:[]}});
 const pair=(n:number)=>({messageId:`answer-${n}`,userMessageId:`user-${n}`,conversationId:`conversation-${n}`});
 return {input,pair};
}

test('R4: an observation is only recorded for its exact committed pair and capture',async t=>{
 const {sqlite,rows}=fixture(t);const {input,pair}=await seedAnswer(sqlite);
 const ledger=learningStore(environment.DB as D1Database);
 for(const [label,args] of [
  ['other capture',[input(2),pair(1)]],
  ['other prompt',[input(1),{...pair(1),userMessageId:'user-2'}]],
  ['other conversation',[input(1),{...pair(1),conversationId:'conversation-2'}]],
  ['answer as prompt',[input(1),{...pair(1),userMessageId:'answer-1'}]],
 ] as const){
  const result=await ledger.recordAnswerOutcome('owner',args[0],args[1]);
  assert.deepEqual(result,{status:'failed',reason:'pair_mismatch'},label);
 }
 assert.equal(rows('task-outcome').length,0);assert.equal(rows('outcome-outbox').length,0,'no diagnostic is attached to another answer');
 const ok=await ledger.recordAnswerOutcome('owner',{...input(1),observableResult:{messageId:'answer-2'}},pair(1));
 assert.equal(ok.status,'recorded');assert.equal(rows('task-outcome')[0].observableResult.messageId,'answer-1','the observable answer is the pair’s own');
});

test('R2: original evidence is bound atomically; a change between load and insert terminates instead of re-binding',async t=>{
 const {sqlite,rows}=fixture(t);
 // Auto memory with exact chat evidence.
 const now=Date.now();
 sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('evidence-msg','owner','message',JSON.stringify({role:'user',conversationId:'conversation-1',content:'My office is in Shoreditch.'}),50,50);
 const contentHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('My office is in Shoreditch.'))),v=>v.toString(16).padStart(2,'0')).join('');
 const memory={title:'Office',content:'Office in Shoreditch',origin:'auto',reviewed:false,learned:{factKey:'work.office',evidence:[{kind:'chat',anchorId:'evidence-msg',quote:'My office is in Shoreditch.',url:'https://oron.example/chat-source/evidence-msg',contentHash}]}};
 const {input,pair}=await seedAnswer(sqlite,{memory});void now;
 const ledger=learningStore(environment.DB as D1Database);
 // Mutate the evidence anchor exactly when the guarded outcome insert is about to run.
 const db=environment.DB as {prepare:(sql:string)=>Statement};const prepare=db.prepare;
 db.prepare=(sql:string)=>{const statement=prepare(sql);if(/INSERT INTO records \(id,owner,kind,data,created_at,updated_at\)\s+SELECT \?,\?,\?,\?,\?,\? WHERE NOT EXISTS/.test(sql)){const bind=statement.bind;statement.bind=(...values)=>{const bound=bind(...values);const run=bound.run;bound.run=async()=>{if(values[2]==='task-outcome')sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','My office moved.') WHERE id='evidence-msg'").run();return run();};return bound;};}return statement;};
 t.after(()=>{db.prepare=prepare;});
 const raced=await ledger.recordAnswerOutcome('owner',input(1),pair(1));
 assert.equal(raced.status==='recorded',false);assert.equal(rows('task-outcome').length,0,'the changed evidence anchor blocks the atomic insert');
 db.prepare=prepare;
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextAttemptAt',0) WHERE kind='outcome-outbox'").run();
 const retried=await ledger.retryOutcomeOutbox('owner');
 assert.ok(retried.every(item=>item.status!=='recorded'),'a retry never rebinds the answer to changed evidence');
 assert.equal(rows('task-outcome').length,0);
 // A memory revision changed after the answer: terminal, nothing rebound.
 sqlite.prepare("UPDATE records SET updated_at=101 WHERE id='memory-0'").run();
 assert.deepEqual(await ledger.recordAnswerOutcome('owner',input(2),pair(2)),{status:'failed',reason:'evidence_changed'});
});

test('R3: outbox leases are fenced and the attempt budget is monotonic',async t=>{
 const {sqlite,rows}=fixture(t,{failOutcomeInserts:10});const {input,pair}=await seedAnswer(sqlite);
 const ledger=learningStore(environment.DB as D1Database);
 const statuses=[];for(let i=0;i<4;i++)statuses.push((await ledger.recordAnswerOutcome('owner',input(1),pair(1))).status);
 assert.deepEqual(statuses,['retryable','retryable','failed','failed']);
 assert.equal(rows('outcome-outbox')[0].attempts,3,'repeated initial failures never reset an exhausted budget');
 // A fresh entry: a stale worker's release cannot overwrite a newer claim.
 sqlite.prepare("DELETE FROM records WHERE kind='outcome-outbox'").run();
 await ledger.recordAnswerOutcome('owner',input(2),pair(2));
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextAttemptAt',0,'$.leaseToken','old-worker','$.leaseUntil',1) WHERE kind='outcome-outbox'").run();
 const [claimed,concurrent]=await Promise.all([ledger.retryOutcomeOutbox('owner'),ledger.retryOutcomeOutbox('owner')]);
 assert.equal(claimed.length+concurrent.length,1,'exactly one worker claims a due entry');
 const before=rows('outcome-outbox')[0];
 assert.equal(await ledger.releaseOutboxClaim('owner','answer-2','old-worker','storage_unavailable'),'superseded','a superseded token reports honestly');
 assert.deepEqual(rows('outcome-outbox')[0],before,'the superseded token changes nothing');
 assert.ok(before.attempts>=2&&before.attempts<=3);
});

test('R3 race: a concurrent bump between due SELECT and claim exhausts the budget from the stored count',async t=>{
 const {sqlite,rows}=fixture(t,{failOutcomeInserts:3});const {input,pair}=await seedAnswer(sqlite);
 const ledger=learningStore(environment.DB as D1Database);
 assert.equal((await ledger.recordAnswerOutcome('owner',input(1),pair(1))).status,'retryable');
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextAttemptAt',0) WHERE kind='outcome-outbox'").run();
 assert.equal(rows('outcome-outbox')[0].attempts,1);
 // After the retry worker's due SELECT returns attempts=1, a concurrent worker (its
 // clock 60s behind, so its backoff is already due) bumps the unleased row to 2.
 const db=environment.DB as {prepare:(sql:string)=>Statement};const prepare=db.prepare;let selected=0,bumped=0,claimed=0;
 db.prepare=(sql:string)=>{const statement=prepare(sql);
  if(/^SELECT id,data FROM records WHERE owner=\? AND kind='outcome-outbox'/.test(sql)){const bind=statement.bind;statement.bind=(...values)=>{const bound=bind(...values);const all=bound.all;bound.all=async()=>{const result=await all();selected=result.results.length;assert.equal(JSON.parse(String(result.results[0].data)).attempts,1,'the SELECT saw the old count');
   db.prepare=prepare;const realNow=Date.now,skew=realNow()-60_000;Date.now=()=>skew;
   try{bumped=(await ledger.recordAnswerOutcome('owner',input(1),pair(1))).status==='retryable'?2:0;}finally{Date.now=realNow;db.prepare=hooked;}
   assert.equal(rows('outcome-outbox')[0].attempts,2,'the concurrent bump landed before the claim');return result;};return bound;};}
  if(/^UPDATE records SET data=json_set\(data,'\$\.attempts'/.test(sql))claimed++;
  return statement;};
 const hooked=db.prepare;t.after(()=>{db.prepare=prepare;});
 const results=await ledger.retryOutcomeOutbox('owner');
 db.prepare=prepare;
 assert.deepEqual([selected,bumped,claimed],[1,2,1],'SELECT -> concurrent bump -> claim ran in that order');
 assert.equal(results.length,1);assert.deepEqual({status:results[0].status,reason:(results[0] as {reason?:string}).reason},{status:'failed',reason:'storage_unavailable'},'the result is honest about the exhausted budget');
 const entry=rows('outcome-outbox')[0];
 assert.equal(entry.attempts,3);assert.equal(entry.status,'failed');assert.equal(entry.leaseToken,undefined);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextAttemptAt',0) WHERE kind='outcome-outbox'").run();
 assert.deepEqual(await ledger.retryOutcomeOutbox('owner'),[],'no further claim of an exhausted entry');
 assert.equal(rows('outcome-outbox')[0].attempts,3,'the budget never resets');assert.equal(rows('task-outcome').length,0);
});

test('R10: fresh/old alternation advances on failed extractions too',async t=>{
 const context=fixture(t);
 const original=globalThis.fetch;globalThis.fetch=async()=>{throw new Error('extraction outage');};t.after(()=>{globalThis.fetch=original;});
 const insert=(id:string,kind:string,data:Data,time:number)=>context.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),time,time);
 insert('conversation','conversation',{title:'Chat'},1);
 await setMemoryLearning('owner',true,'Bede Lau');
 for(let i=0;i<5;i++){insert(`old-${i}`,'message',{role:'user',conversationId:'conversation',content:`My old fact number ${i} is tea.`},100+i);insert(`job-old-${i}`,'memory-learning-job',{anchorKind:'message',anchorId:`old-${i}`,status:'queued'},100+i);}
 for(let round=0;round<6;round++){
  insert(`fresh-${round}`,'message',{role:'user',conversationId:'conversation',content:`My new fact number ${round} is coffee.`},10_000+round);
  insert(`job-fresh-${round}`,'memory-learning-job',{anchorKind:'message',anchorId:`fresh-${round}`,status:'queued'},10_000+round);
  await refreshAutoMemory('owner',{limit:1});
 }
 const attempted=context.rows('memory-learning-job').filter(job=>Number(job.attempts||0)>0).map(job=>job.anchorId);
 assert.ok(attempted.some(id=>id.startsWith('old-')),'old work is attempted during an outage');
 assert.ok(attempted.some(id=>id.startsWith('fresh-')),'fresh work is attempted too');
});

test('R11: central eligibility excludes machine-flagged synthetic memories and keeps unflagged QA notes',async t=>{
 fixture(t);
 const kept=await filterEligibleAutoMemories('owner',[{id:'a',title:'QA checklist',content:'real',origin:'user'},{id:'b',title:'Marker',content:'x',origin:'user',syntheticQa:true}]);
 assert.deepEqual(kept.map(memory=>memory.id),['a']);
 void decideCalendarTurn;
});

const {memoryProposalStore}=await import('../lib/oron/memory-proposals.ts');
function hookOutcomeInsert(sqlite:DatabaseSync,mutate:()=>void){
 const db=environment.DB as {prepare:(sql:string)=>Statement};const prepare=db.prepare;
 db.prepare=(sql:string)=>{const statement=prepare(sql);if(/SELECT \?,\?,\?,\?,\?,\? WHERE NOT EXISTS/.test(sql)){const bind=statement.bind;statement.bind=(...values)=>{const bound=bind(...values);const run=bound.run;bound.run=async()=>{if(values[2]==='task-outcome')mutate();return run();};return bound;};}return statement;};
 void sqlite;return ()=>{db.prepare=prepare;};
}

test('R14: a status answer inherits the checked action’s exact lineage; revoking its source invalidates the correction anchor and proposals',async t=>{
 const {sqlite,calendar,connect,rows,outcomeFor}=fixture(t);await connect();
 sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').run('team-source','owner','source',JSON.stringify({provider:'calendar',status:'ready',revision:1,selection:{calendarId:'team@group.calendar.google.com'},title:'Team'}));
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30')];
 const edit=await ask('owner','I want to edit the dinner on Friday');
 await ask('owner','move it to 8pm',false,undefined,edit.conversation.id);
 const action=rows('action')[0];assert.deepEqual(action.sourceRevisions,[{id:'team-source',revision:1,fence:'access'}]);
 const status=await ask('owner','did it go through?',false,undefined,edit.conversation.id);
 assert.equal(status.route.reason,'live_action_state');
 const saved=rows('message').find(row=>row.id===status.id)!;
 assert.deepEqual(saved.sourceRevisions,[{id:'team-source',revision:1,fence:'access'}],'the control answer carries the action’s exact source revision');
 const [outcome]=outcomeFor(status.id);assert.ok(outcome?.sourceIds.includes('team-source'));
 assert.doesNotMatch(JSON.stringify(rows('outcome-outbox')),/Dinner with Kassandra/);
 const proposals=memoryProposalStore(environment.DB as D1Database);
 await proposals.create('owner',{outcomeId:outcome.id,title:'Status style',content:'Keep status replies short.'});
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='team-source'").run();
 await assert.rejects(proposals.create('owner',{outcomeId:outcome.id,title:'Status style 2',content:'Another correction.'}),'a revoked source invalidates the correction anchor');
 // Atomic race: the source is revoked while the status answer's outcome insert is pending.
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','available') WHERE id='team-source'").run();
 const restore=hookOutcomeInsert(sqlite,()=>sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='team-source'").run());
 t.after(restore);
 const raced=await ask('owner','did it go through?',false,undefined,edit.conversation.id);restore();
 assert.equal(outcomeFor(raced.id).length,0,'the revoke wins atomically; no stale anchor is created');
 // With the source still revoked the action lineage is stale: the answer gets no anchor at all.
 const stale=await ask('owner','is it done?',false,undefined,edit.conversation.id).catch(error=>error);
 if(!(stale instanceof Error))assert.equal(outcomeFor(stale.id).length,0);
});

test('R2 residual: an edit-then-restore of identical memory JSON with an advanced revision during recording is rejected atomically',async t=>{
 const {sqlite,rows}=fixture(t);const {input,pair}=await seedAnswer(sqlite);
 const ledger=learningStore(environment.DB as D1Database);
 const restore=hookOutcomeInsert(sqlite,()=>sqlite.prepare("UPDATE records SET updated_at=999 WHERE id='memory-0'").run());t.after(restore);
 const raced=await ledger.recordAnswerOutcome('owner',input(1),pair(1));restore();
 assert.notEqual(raced.status,'recorded');assert.equal(rows('task-outcome').length,0);
 // The same race on a wiki revision.
 sqlite.prepare("UPDATE records SET updated_at=100 WHERE id='memory-0'").run();
 sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('wiki-0','owner','wiki-page',JSON.stringify({title:'Plan',content:'x',reviewed:true}),100,100);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.wikiIds',json('[\"wiki-0\"]'),'$.wikiRevisions',json('[{\"id\":\"wiki-0\",\"updatedAt\":100}]')) WHERE id='answer-2'").run();
 const restoreWiki=hookOutcomeInsert(sqlite,()=>sqlite.prepare("UPDATE records SET updated_at=999 WHERE id='wiki-0'").run());
 const wikiRaced=await ledger.recordAnswerOutcome('owner',{...input(2),wikiIds:['wiki-0']},pair(2));restoreWiki();
 assert.notEqual(wikiRaced.status,'recorded');assert.equal(rows('task-outcome').length,0);
});

test('R5 structural: advice/explanation requests never read or draft an edit; a short advisory sentence cannot resume one',async t=>{
 const {calendar,connect,rows,calls}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30')];
 for(const message of ['Would you recommend I move my dinner event Friday to 5pm?','Could you explain how to move my dinner event Friday to 5pm?']){
  const before=calls.filter(call=>call.url.hostname==='www.googleapis.com').length;
  const result=await ask('owner',message);
  assert.doesNotMatch(result.route.reason,/^calendar_task/,message);
  assert.equal(calls.filter(call=>call.url.hostname==='www.googleapis.com').length,before,`${message}: no calendar read`);
  assert.equal(rows('action').length,0,message);
 }
 const pending=await ask('owner','I want to edit the dinner on Friday');
 assert.match(pending.reply.summary,/What should I change/);
 const advisory=await ask('owner','I think 8pm is better',false,undefined,pending.conversation.id);
 assert.doesNotMatch(advisory.route.reason,/^calendar_task/);assert.equal(rows('action').length,0);
 await ask('owner','I want to edit the dinner on Friday',false,undefined,pending.conversation.id);
 const answer=await ask('owner','actually make it 9pm',false,undefined,pending.conversation.id);
 assert.equal(answer.route.reason,'calendar_task_update_draft','a natural polite time answer still completes the edit');
});

function hookMessageAppend(mutate:()=>void){
 const db=environment.DB as {prepare:(sql:string)=>Statement};const prepare=db.prepare;let fired=false;
 db.prepare=(sql:string)=>{const statement=prepare(sql);if(/SELECT \?,\?,'message',\?,updated_at-\?/.test(sql)){const bind=statement.bind;statement.bind=(...values)=>{const bound=bind(...values);const run=bound.run;bound.run=async()=>{if(!fired){fired=true;mutate();}return run();};return bound;};}return statement;};
 return ()=>{db.prepare=prepare;};
}
async function draftWithLineage(t:{after:(fn:()=>void)=>void}){
 const context=fixture(t);await context.connect();
 context.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').run('team-source','owner','source',JSON.stringify({provider:'calendar',status:'ready',revision:1,selection:{calendarId:'team@group.calendar.google.com'},title:'Team'}));
 context.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,100,100)').run('mem-1','owner','memory',JSON.stringify({title:'Preference',content:'Evening dinners',origin:'user',reviewed:true}));
 context.calendar.events=[event('secret-fri','Secret project dinner',friday.date,'19:00','20:30')];
 const edit=await ask('owner','I want to edit the dinner on Friday');
 await ask('owner','move it to 8pm',false,undefined,edit.conversation.id);
 const action=context.rows('action')[0];
 context.sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryRevisions',json('[{\"id\":\"mem-1\",\"updatedAt\":100}]'),'$.memoryIds',json('[\"mem-1\"]')) WHERE id=?").run(action.id);
 return {...context,conversationId:edit.conversation.id,action};
}

test('R14 fail-closed: stale source or memory after the action loads yields a neutral, payload-free reply with no anchor',async t=>{
 const {sqlite,rows,outcomeFor,conversationId,action}=await draftWithLineage(t);
 const ok=await ask('owner','did it go through?',false,undefined,conversationId);
 assert.deepEqual(ok.actionIds,[action.id]);assert.equal(outcomeFor(ok.id).length,1);
 assert.ok(outcomeFor(ok.id)[0].memoryIds.includes('mem-1'),'the action’s memory lineage is carried');
 sqlite.prepare("DELETE FROM records WHERE id='mem-1'").run();
 const memoryGone=await ask('owner','did it go through?',false,undefined,conversationId);
 assert.deepEqual(memoryGone.actionIds,[]);assert.doesNotMatch(JSON.stringify(memoryGone.reply),/Secret project/);
 assert.equal(memoryGone.model,'deterministic','never a model restatement');assert.match(memoryGone.reply.summary,/context changed or was removed|no longer available/);
 // Any anchor on the neutral reply carries none of the purged action's lineage.
 assert.ok(outcomeFor(memoryGone.id).every(outcome=>!outcome.memoryIds.includes('mem-1')&&!outcome.sourceIds.includes('team-source')));
 sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,100,100)').run('mem-1','owner','memory',JSON.stringify({title:'Preference',content:'Evening dinners',origin:'user',reviewed:true}));
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='team-source'").run();
 const sourceGone=await ask('owner','did it go through?',false,undefined,conversationId);
 assert.deepEqual(sourceGone.actionIds,[]);assert.equal(sourceGone.model,'deterministic');assert.doesNotMatch(JSON.stringify(sourceGone.reply),/Secret project/);assert.ok(outcomeFor(sourceGone.id).every(outcome=>!outcome.sourceIds.includes('team-source')&&!outcome.memoryIds.includes('mem-1')));
 assert.doesNotMatch(JSON.stringify(rows('outcome-outbox')),/Secret project/);
});

test('R14 atomic: source revoke, memory change or action purge between lineage check and append aborts the append with no stale message, pair or outcome',async t=>{
 const {sqlite,rows,conversationId,action}=await draftWithLineage(t);
 for(const [label,mutate] of [
  ['source revoked',()=>sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='team-source'").run()],
  ['memory changed',()=>sqlite.prepare("UPDATE records SET updated_at=101 WHERE id='mem-1'").run()],
  ['action purged',()=>sqlite.prepare("DELETE FROM records WHERE id=?").run(action.id)],
 ] as const){
  const messages=rows('message').length,outcomes=rows('task-outcome').length,proposals=rows('memory-proposal').length;
  const restore=hookMessageAppend(mutate);
  await assert.rejects(ask('owner','did it go through?',false,undefined,conversationId),/changed/,label);restore();
  assert.equal(rows('message').length,messages,`${label}: no stale pair`);assert.equal(rows('task-outcome').length,outcomes,label);assert.equal(rows('memory-proposal').length,proposals,label);
  // Reset for the next interleaving.
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','available') WHERE id='team-source'").run();
  sqlite.prepare("UPDATE records SET updated_at=100 WHERE id='mem-1'").run();
 }
});

test('R14: supplied wiki revisions are atomic at append',async t=>{
 const {sqlite}=fixture(t);
 sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').run('conv-w','owner','conversation',JSON.stringify({title:'w'}));
 sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,5,6)').run('wiki-x','owner','wiki-page',JSON.stringify({title:'x',content:'y',reviewed:true}));
 const chats=conversationStore(environment.DB as D1Database);
 const stale=await chats.append('owner','conv-w','q',{summary:'a',sections:[],sources:[],followUp:null},{wikiIds:['wiki-x'],wikiRevisions:[{id:'wiki-x',updatedAt:5}],sourceIds:[],sourceRevisions:[],memoryIds:[],attachmentIds:[]});
 assert.equal(stale,null,'a stale wiki revision blocks the write');
 const current=await chats.append('owner','conv-w','q',{summary:'a',sections:[],sources:[],followUp:null},{wikiIds:['wiki-x'],wikiRevisions:[{id:'wiki-x',updatedAt:6}],sourceIds:[],sourceRevisions:[],memoryIds:[],attachmentIds:[]});
 assert.ok(current);
});

test('R5/R7 polite field answers complete a pending edit; instruction requests never read the calendar',async t=>{
 const {calendar,connect,rows,calls}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30')];
 for(const [answer,clock] of [['8pm please','20:00'],['8pm, please','20:00'],['Can you make it 9pm?','21:00']] as const){
  const pending=await ask('owner','I want to edit the dinner on Friday');
  const draft=await ask('owner',answer,false,undefined,pending.conversation.id);
  assert.equal(draft.route.reason,'calendar_task_update_draft',answer);
  assert.equal(rows('action').at(-1)?.payload.start,at(friday.date,clock),answer);
 }
 const google=()=>calls.filter(call=>call.url.hostname==='www.googleapis.com').length;
 let before=google();
 const fresh=await ask('owner','Could you explain how to check my calendar?');
 assert.doesNotMatch(fresh.route.reason,/^calendar_task/);assert.equal(google(),before,'fresh instruction request: zero Calendar calls');
 const pending=await ask('owner','I want to edit an event for friday');
 before=google();
 const during=await ask('owner','Could you explain how to check my calendar?',false,undefined,pending.conversation.id);
 assert.doesNotMatch(during.route.reason,/^calendar_task/);assert.equal(google(),before,'pending edit: zero Calendar calls');
});

test('R6: a complete named edit binds day membership and the replacement clock to the owner zone across midnight and DST',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-20T12:00:00Z')});
 const {calendar,connect,rows}=fixture(t);await connect();
 const fridayBeforeClockChange='2026-10-23';
 const la=(date:string,start:string,end:string)=>({start:{dateTime:at(date,start),timeZone:'America/Los_Angeles'},end:{dateTime:at(date,end),timeZone:'America/Los_Angeles'}});
 calendar.events=[event('late-k','Dinner with Kassandra',fridayBeforeClockChange,'00:30','01:30',la(fridayBeforeClockChange,'00:30','01:30'))];
 const late=await ask('owner','Move dinner with Kassandra on Friday to 1am');
 assert.equal(late.route.reason,'calendar_update_review');
 let action=rows('action').at(-1)!;
 assert.equal(action.payload.eventId,'late-k');assert.equal(action.payload.start,at(fridayBeforeClockChange,'01:00'));assert.equal(action.payload.timeZone,'America/Los_Angeles');
 calendar.events=[event('dst-ada','Brunch with Ada','2026-10-25','09:00','10:00',la('2026-10-25','09:00','10:00'))];
 await ask('owner','Move brunch with Ada on 25 October 2026 to 10am');
 action=rows('action').at(-1)!;
 assert.equal(action.payload.eventId,'dst-ada');assert.equal(action.payload.start,'2026-10-25T10:00:00.000Z');assert.equal(action.payload.timeZone,'America/Los_Angeles');
});

test('R15/R11: short explicit facts are learned; acknowledgements cost nothing; machine-marked source evidence is never learned',async t=>{
 const context=fixture(t);
 let modelCalls=0;
 const original=globalThis.fetch;
 globalThis.fetch=async(_url,init)=>{modelCalls++;const request=JSON.parse(String(init?.body));const e=JSON.parse(request.input).evidence[0];return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts:[{factKey:'fact.'+e.evidenceId.replace(/[^a-z0-9]/gi,'').slice(-12),category:'preference',title:'Fact '+e.evidenceId.slice(-6),content:e.content,quote:e.content,evidenceId:e.evidenceId,confidence:0.9}]})}]}]});};
 t.after(()=>{globalThis.fetch=original;});
 const insert=(id:string,kind:string,data:Data,time:number)=>context.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),time,time);
 insert('conversation','conversation',{title:'Chat'},1);
 await setMemoryLearning('owner',true,'Bede Lau');
 insert('ack','message',{role:'user',conversationId:'conversation',content:'ok thanks!'},2);
 insert('tea','message',{role:'user',conversationId:'conversation',content:'I like tea'},3);
 insert('vegan','message',{role:'user',conversationId:'conversation',content:'I’m vegan'},4);
 for(let i=0;i<3;i++)await refreshAutoMemory('owner',{limit:2});
 const learned=context.rows('memory').map(memory=>memory.content);
 assert.ok(learned.includes('I like tea'));assert.ok(learned.includes('I’m vegan'));
 assert.equal(modelCalls,2,'the acknowledgement used zero extraction calls');
 const doc=(id:string,sourceId:string,body:string,extra:Data={})=>insert(id,'source-document',{provider:'drive',sourceId,documentId:'drive:'+id,parentRevision:1,syncToken:'one',url:`https://drive.google.com/file/d/${id}/view`,learningBody:body,...extra},10);
 insert('qa-source','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one',syntheticQa:true},10);
 insert('real-source','source',{status:'ready',provider:'drive',revision:1,docSyncToken:'one',title:'QA checklist'},10);
 doc('marked-parent','qa-source','Bede Lau prefers purple synthetic markers.');
 doc('marked-doc','real-source','Bede Lau prefers orange synthetic markers.',{syntheticQa:true});
 doc('real-qa-note','real-source','Bede Lau prefers release QA checklists.');
 for(let i=0;i<4;i++)await refreshAutoMemory('owner',{limit:3});
 const contents=context.rows('memory').map(memory=>memory.content).join('|');
 assert.doesNotMatch(contents,/purple|orange/,'machine-marked source or document evidence is never learned');
 assert.match(contents,/release QA checklists/,'an unflagged QA work note is still learned');
});

for(const variant of ['valid','other conversation','other prompt','forgotten prompt','forgotten answer','changed role','changed capture','moved prompt'] as const)
test('outcome replay checks the original pair even with a saved outcome: '+variant,async t=>{
 const {sqlite,rows}=fixture(t),{input,pair}=await seedAnswer(sqlite);
 const {reconcileReplayFeedback}=await import('../lib/oron/replay-feedback.ts');
 const ledger=learningStore(environment.DB as D1Database);
 const ref=pair(1);
 assert.equal((await ledger.recordAnswerOutcome('owner',input(1),ref)).status,'recorded');
 const saved=rows('task-outcome');
 if(variant==='other conversation')ref.conversationId='conversation-2';
 if(variant==='other prompt')ref.userMessageId='user-2';
 if(variant==='forgotten prompt')sqlite.exec("DELETE FROM records WHERE id='user-1'");
 if(variant==='forgotten answer')sqlite.exec("DELETE FROM records WHERE id='answer-1'");
 if(variant==='changed role')sqlite.exec("UPDATE records SET data=json_set(data,'$.role','user') WHERE id='answer-1'");
 if(variant==='changed capture')sqlite.exec("UPDATE records SET data=json_set(data,'$.taskCaptureId','capture-2') WHERE id='answer-1'");
 if(variant==='moved prompt')sqlite.exec("UPDATE records SET created_at=created_at-1 WHERE id='user-1'");
 const observed:string[]=[];
 const result=await reconcileReplayFeedback('owner',ref,async(_,data)=>observed.push(data.messageId));
 assert.deepEqual(observed,variant==='valid'?['user-1']:[]);
 if(variant==='valid'){assert.equal(result?.status,'recorded');assert.equal(result?.created,false);}
 else assert.deepEqual(result,{status:'failed',reason:variant.startsWith('forgotten')?'answer_forgotten':'pair_mismatch'});
 assert.deepEqual(rows('task-outcome'),saved);
 assert.deepEqual(rows('outcome-outbox'),[]);
});

for(const initial of ['new','duplicate','retry'] as const)for(const mutation of ['capture','role','content','time','prompt time'] as const)
test('answer snapshot cannot change during observation: '+initial+' '+mutation,async t=>{
 const {sqlite,rows}=fixture(t,{failOutcomeInserts:initial==='retry'?1:0}),{input,pair}=await seedAnswer(sqlite);
 const ledger=learningStore(environment.DB as D1Database);
 if(initial!=='new'){
  const first=await ledger.recordAnswerOutcome('owner',input(1),pair(1));
  assert.equal(first.status,initial==='retry'?'retryable':'recorded');
  sqlite.exec("UPDATE records SET data=json_set(data,'$.nextAttemptAt',0) WHERE kind='outcome-outbox'");
 }
 const before=rows('task-outcome');
 const db=environment.DB as {prepare:(sql:string)=>Statement},original=db.prepare;
 let fired=false;
 const change={
  capture:"data=json_set(data,'$.taskCaptureId','capture-2')",
  role:"data=json_set(data,'$.role','user')",
  content:"data=json_set(data,'$.content.summary','Changed answer')",
  time:'created_at=created_at+1','prompt time':'created_at=created_at-1',
 }[mutation];
 db.prepare=sql=>{
  const stmt=original(sql);
  return {...stmt,bind:(...args)=>{
   if(!fired&&args.includes('capture-1')&&args.includes('task-capture')){
    fired=true;sqlite.exec("UPDATE records SET "+change+" WHERE id='"+(mutation==='prompt time'?'user-1':'answer-1')+"'");
   }
   return stmt.bind(...args);
  }};
 };
 t.after(()=>{db.prepare=original;});
 const result=initial==='retry'?(await ledger.retryOutcomeOutbox('owner'))[0]:await ledger.recordAnswerOutcome('owner',input(1),pair(1));
 assert.equal(fired,true);
 assert.notEqual(result.status,'recorded');
 assert.deepEqual(rows('task-outcome'),before);
});


test('outcome replay reports exactly one creation across concurrent recoveries',async t=>{
 const {sqlite,rows}=fixture(t),{pair}=await seedAnswer(sqlite);
 const ledger=learningStore(environment.DB as D1Database);
 const results=await Promise.all(Array.from({length:4},()=>ledger.reconcileAnswerOutcome('owner',pair(1))));
 assert.ok(results.every(r=>r.status==='recorded'));
 assert.equal(rows('task-outcome').length,1);
 assert.equal(results.filter(r=>r.created).length,1);
 sqlite.exec("DELETE FROM records WHERE kind='task-capture'");
 const prior=await ledger.reconcileAnswerOutcome('owner',pair(1));
 assert.equal(prior.status,'recorded');
 assert.equal(prior.created,false);
});
