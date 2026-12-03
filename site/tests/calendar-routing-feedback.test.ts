import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('r'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'false'};
(globalThis as unknown as Data).__oronRoutingEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-routing:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-routing:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-routing:env')return {format:'module',source:'export const env=globalThis.__oronRoutingEnv;',shortCircuit:true};
  if(url==='oron-routing:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal}=await import('../lib/oron/store.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {learningStore,outcomeIdForMessage}=await import('../lib/oron/learning.ts');
const {parseCalendarDay}=await import('../lib/oron/calendar-agenda-intent.ts');
const {zonedTimeToUtc}=await import('../lib/oron/schedule-time.ts');
const {findActionContinuation,isActionStatusQuestion}=await import('../lib/oron/action-continuation.ts');
const {prepareCalendarUpdate}=await import('../lib/oron/calendar-update.ts');
const {decideCalendarTurn,isCalendarReadQuestion,parseCalendarChange}=await import('../lib/oron/calendar-task.ts');
const {refreshAutoMemory,setMemoryLearning,memoryLearningStatus,usefulChatAnchor}=await import('../lib/oron/auto-memory.ts');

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
 const calls:{url:URL;method:string}[]=[];
 const calendar:{events:Event[];deny?:boolean}={events:[]};
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input)),method=init?.method||'GET';calls.push({url,method});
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
 return {sqlite,calls,calendar,rows,connect,outcomeFor,openAiCalls:()=>calls.filter(call=>call.url.hostname==='api.openai.com').length};
}
const writes=(calls:{method:string}[])=>calls.filter(call=>call.method!=='GET').length;
const listReads=(calls:{url:URL}[])=>calls.filter(call=>/\/events$/.test(call.url.pathname));

test('a quoted Calendar title selects one exact event among near matches',async t=>{
 const {calendar,connect,calls,rows}=fixture(t);await connect();
 calendar.events=[
  event('exact-event','tmr · Board prep',friday.date,'18:00','19:00'),
  event('near-event','Board prep check-in',friday.date,'19:00','19:30'),
 ];
 const draft=await ask('owner','Move my Calendar event “tmr · Board prep” on Friday to 8 pm');
 assert.equal(draft.actionIds.length,1,draft.reply.summary);
 const [saved]=rows('action');
 assert.equal(saved.payload.eventId,'exact-event');
 assert.equal(saved.payload.title,'tmr · Board prep');
 assert.equal(saved.payload.start,at(friday.date,'20:00'));
 assert.equal(saved.payload.end,at(friday.date,'21:00'));
 assert.equal(saved.status,'draft');
 assert.equal(writes(calls),0);
});

test('a missing exact Calendar title cannot draft a similar single event',async t=>{
 const {calendar,connect,calls,rows}=fixture(t);await connect();
 calendar.events=[event('near-event','Board prep check-in',friday.date,'18:00','19:00')];
 const missing=await ask('owner','Move my Calendar event “Board prep” on Friday to 8 pm');
 assert.equal(missing.actionIds.length,0,missing.reply.summary);
 assert.match(missing.reply.summary,/couldn’t find “Board prep”/i);
 assert.equal(rows('action').length,0);
 assert.ok(calls.some(call=>call.url.pathname.endsWith('/events')));
 assert.ok(calls.every(call=>!call.url.pathname.endsWith('/near-event')));
 const corrected=await ask('owner','“Board prep check-in”',false,undefined,missing.conversation.id);
 assert.equal(corrected.actionIds.length,1,corrected.reply.summary);
 assert.equal(rows('action')[0].payload.eventId,'near-event');
 assert.equal(rows('action')[0].payload.start,at(friday.date,'20:00'));
 assert.equal(writes(calls),0);
});

test('a date reply preserves an exact Calendar title and the requested change',async t=>{
 const {calendar,connect,calls,rows}=fixture(t);await connect();
 calendar.events=[event('exact-event','Ops review',friday.date,'18:00','19:00'),event('near-event','Design review',friday.date,'19:00','20:00')];
 const waiting=await ask('owner','Move my Calendar event “Ops review” to 8 pm');
 assert.match(waiting.reply.summary,/which day/i);
 assert.equal(calls.length,0);
 const draft=await ask('owner','Friday',false,undefined,waiting.conversation.id);
 assert.equal(draft.actionIds.length,1,draft.reply.summary);
 assert.equal(rows('action')[0].payload.eventId,'exact-event');
 assert.equal(rows('action')[0].payload.start,at(friday.date,'20:00'));
 assert.equal(writes(calls),0);
});

test('a quoted Calendar target and a quoted replacement venue keep their literal values',async t=>{
 const {calendar,connect,calls,rows}=fixture(t);await connect();
 calendar.events=[event('real-event','Mary’s rehearsal',friday.date,'18:00','19:00')];
 const draft=await ask('owner','Change the Calendar event ‘Mary’s rehearsal’ on Friday location to “Blank”');
 assert.equal(draft.actionIds.length,1,draft.reply.summary);
 const [saved]=rows('action');
 assert.equal(saved.payload.eventId,'real-event');
 assert.equal(saved.payload.title,'Mary’s rehearsal');
 assert.equal(saved.payload.location,'Blank');
 assert.equal(saved.payload.literalLocation,true);
 assert.equal(writes(calls),0);
});

test('incident: incomplete edit, typo existence read and "confirm with my calendar" read Friday with no title prompt, Eventbrite request or draft',async t=>{
 const {calls,calendar,connect,rows,outcomeFor}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30'),event('standup-fri','Standup',friday.date,'09:00','09:30'),event('dinner-sat','Dinner with Kassandra',saturday.date,'19:00','20:30')];
 const first=await ask('owner','Ok so I want to edit an event for friday');
 assert.equal(first.model,'deterministic');assert.match(first.route.reason,/^calendar_task/);
 assert.match(first.reply.summary,new RegExp(`Which one on ${friday.label}\\?`));
 assert.doesNotMatch(first.reply.summary,/call the event|Eventbrite/i);
 const second=await ask('owner','DoIs there a dinner event for friday',false,undefined,first.conversation.id);
 assert.equal(second.route.reason,'calendar_task_read');
 assert.equal(second.reply.summary,`Dinner with Kassandra · 7–8:30 pm on ${friday.label}`);
 assert.deepEqual(second.reply.sources,[{title:'Dinner with Kassandra',url:'https://calendar.google.com/calendar/event?eid=dinner-fri'}]);
 assert.equal(second.reply.followUp,'Is Dinner with Kassandra the one to edit?');
 const third=await ask('owner','Is it, can you confirm with my calendar',false,undefined,first.conversation.id);
 assert.equal(third.route.reason,'calendar_task_read');
 assert.match(third.reply.summary,/Dinner with Kassandra · 7–8:30 pm/);
 for(const result of [first,second,third]){
  assert.doesNotMatch(JSON.stringify(result.reply),/Eventbrite|call the event|receipt/i);
  assert.equal(result.actionIds.length,0);
  assert.equal(outcomeFor(result.id).length,1,'every answer has a durable correction anchor');
 }
 assert.equal(rows('action').length,0);assert.equal(writes(calls),0);
 for(const read of listReads(calls)){assert.equal(read.url.searchParams.get('timeMin'),at(friday.date,'00:00'),'reads are bound to the requested Friday only');}
 assert.equal(calls.filter(call=>call.url.hostname==='api.openai.com').length,0,'no model call for a deterministic calendar task');
 // The exact correction-anchor query used by the UI finds each answer.
 const anchor=(await (environment.DB as {prepare:(sql:string)=>Statement}).prepare("SELECT o.id FROM records o WHERE o.owner=? AND o.kind='task-outcome' AND json_extract(o.data,'$.observableResult.messageId')=?").bind('owner',third.id).first());
 assert.equal(anchor?.id,await outcomeIdForMessage('owner',third.id));
});

test('a stale unrelated create prompt is paused by the read, not absorbed into it, and resumes afterwards',async t=>{
 const {calendar,connect,rows}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Bede <> Kassandra',friday.date,'19:00','20:30')];
 const chats=conversationStore(environment.DB as D1Database);const conversation=await chats.defaultConversation('owner');
 const request='Add Team lunch to my calendar';
 await chats.append('owner',conversation.id,request,{summary:'What should I call the event?',sections:[],sources:[],followUp:null},{actionIntent:{request,status:'needs_input'},completion:{status:'needs_input',checks:[],limitations:[]},sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[]});
 const read=await ask('owner','Do I have dinner Friday?',false,undefined,conversation.id);
 assert.equal(read.route.reason,'calendar_task_read');
 assert.equal(read.reply.summary,`Nothing called dinner on ${friday.label}, but you’ve got Bede <> Kassandra · 7–8:30 pm that evening`);
 assert.doesNotMatch(read.reply.summary,/call the event/i);assert.equal(rows('action').length,0);
 const saved=rows('message').find(row=>row.id===read.id);assert.equal(saved?.calendarTask?.pausedIntent,true);
 // The paused prompt resumes with the original request; the read question is not concatenated into it.
 const turns=rows('message').sort((a,b)=>a.id===read.id?1:b.id===read.id?-1:0).map(row=>({id:row.id,role:row.role,content:row.content,completion:row.completion,actionIntent:row.actionIntent,calendarTask:row.calendarTask}));
 const ordered=[turns.find(turn=>turn.role==='user'&&turn.content===request)!,turns.find(turn=>turn.role==='assistant'&&turn.actionIntent)!,turns.find(turn=>turn.role==='user'&&turn.content==='Do I have dinner Friday?')!,turns.find(turn=>turn.id===read.id)!];
 const resumed=findActionContinuation(ordered,'Team lunch');
 assert.equal(resumed?.kind,'clarification');assert.equal(resumed?.request,`${request}\nTeam lunch`);
});

test('edit → existence read → select → change drafts one exact UPDATE (not CREATE) that still needs approval',async t=>{
 const {calls,calendar,connect,rows}=fixture(t);await connect();
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30',{location:'Old place'}),event('standup-fri','Standup',friday.date,'09:00','09:30')];
 const edit=await ask('owner','I want to edit an event for friday');
 const read=await ask('owner','Is there a dinner event Friday?',false,undefined,edit.conversation.id);
 assert.equal(read.reply.followUp,'Is Dinner with Kassandra the one to edit?');
 const select=await ask('owner','yes',false,undefined,edit.conversation.id);
 assert.equal(select.route.reason,'calendar_task_calendar_update_change');
 assert.match(select.reply.summary,/What should I change, the time or the location\?/);
 assert.equal(rows('action').length,0,'selection is never approval or a draft');
 const draft=await ask('owner','move it to 8pm',false,undefined,edit.conversation.id);
 assert.equal(draft.route.reason,'calendar_task_update_draft');assert.equal(draft.completion.status,'approval_required');
 const actions=rows('action');assert.equal(actions.length,1);
 const action=actions[0];assert.equal(action.status,'draft');assert.equal(action.payload.kind,'calendar-update');
 assert.equal(action.payload.eventId,'dinner-fri');assert.equal(action.payload.calendarId,'primary');
 assert.equal(action.payload.start,at(friday.date,'20:00'));assert.equal(action.payload.end,at(friday.date,'21:30'),'duration is preserved');
 assert.equal(action.payload.previous.etag,'"dinner-fri-v1"');assert.equal(action.payload.location,'Old place');
 assert.equal(writes(calls),0,'drafting performs no provider write');
 assert.ok(calls.filter(call=>call.url.pathname.endsWith('/events/dinner-fri')).length>=2,'the exact event is re-read before selection and before drafting');
 const status=await ask('owner','did it go through?',false,undefined,edit.conversation.id);
 assert.deepEqual(status.actionIds,[action.id],'status binds to the exact drafted action');
});

test('same-name events stay ambiguous on the requested day; other days are out of scope; races fail closed',async t=>{
 const {calendar,connect,rows}=fixture(t);await connect();
 calendar.events=[event('dinner-a','Dinner',friday.date,'18:00','19:00'),event('dinner-b','Dinner',friday.date,'20:00','21:00'),event('dinner-sat','Dinner',saturday.date,'19:00','20:00')];
 const first=await ask('owner','Change my dinner on Friday to 9pm');
 assert.match(first.reply.summary,new RegExp(`Which one on ${friday.label}\\? Dinner · 6–7 pm; Dinner · 8–9 pm`));
 assert.equal(rows('action').length,0);
 const picked=await ask('owner','the second one',false,undefined,first.conversation.id);
 assert.equal(picked.route.reason,'calendar_task_update_draft','the pending change carries over to the selected event');
 assert.equal(rows('action')[0].payload.eventId,'dinner-b');
 // Stale revision between selection and drafting.
 const second=await ask('owner','I want to edit the dinner on Friday',false,undefined,first.conversation.id);
 assert.match(second.reply.summary,/Which one/);
 await ask('owner','the first one',false,undefined,first.conversation.id);
 calendar.events[0]={...calendar.events[0],etag:'"dinner-a-v2"',updated:'2026-10-21T11:00:00.000Z'};
 const stale=await ask('owner','make it 7pm',false,undefined,first.conversation.id);
 assert.match(stale.reply.summary,/changed since I picked it/);assert.equal(rows('action').length,1);
 // Revoked access fails closed with no draft.
 await ask('owner','edit the dinner on friday',false,undefined,first.conversation.id);
 calendar.deny=true;
 const denied=await ask('owner','the first one',false,undefined,first.conversation.id);
 assert.match(denied.reply.summary,/Reconnect it in Settings/);assert.equal(rows('action').length,1);
 calendar.deny=false;
 const cancelled=await ask('owner','never mind',false,undefined,first.conversation.id);
 assert.equal(cancelled.route.reason,'calendar_task_cancelled');assert.equal(rows('action').length,1);
});

test('a recurring occurrence on a connected non-primary calendar is selected and drafted exactly',async t=>{
 const {sqlite,calendar,connect,rows}=fixture(t);await connect();
 sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').run('team-source','owner','source',JSON.stringify({provider:'calendar',status:'ready',revision:1,selection:{calendarId:'team@group.calendar.google.com'},title:'Team'}));
 calendar.events=[event('weekly_20261023T170000Z','Weekly sync',friday.date,'18:00','18:30',{calendar:'team@group.calendar.google.com',recurringEventId:'weekly'})];
 const first=await ask('owner','Can you move my meeting on Friday to 6:30pm?');
 assert.equal(first.reply.summary,`Is it Weekly sync · 6–6:30 pm?`,'a title that does not name the hinted type needs confirmation');
 const confirmed=await ask('owner','yes',false,undefined,first.conversation.id);
 assert.equal(confirmed.route.reason,'calendar_task_update_draft');
 assert.match(confirmed.reply.summary,/just this occurrence/);
 const action=rows('action')[0];assert.equal(action.payload.calendarId,'team@group.calendar.google.com');assert.equal(action.payload.eventId,'weekly_20261023T170000Z');
 assert.equal(action.payload.start,at(friday.date,'18:30'));
});

test('continuation units: bare "is it" is not a receipt status and a question is never a missing-field value',()=>{
 assert.equal(isActionStatusQuestion('Is it, can you confirm with my calendar'),false);
 assert.equal(isActionStatusQuestion('Is it on my calendar?'),true);
 assert.equal(isActionStatusQuestion('Is it booked?'),true);
 const turns=[{role:'user',content:'Add an event to my calendar'},{role:'assistant',content:'What should I call the event?',completion:{status:'needs_input'},actionIntent:{request:'Add an event to my calendar',status:'needs_input' as const}}];
 assert.equal(findActionContinuation(turns,'DoIs there a dinner event for friday'),null);
 assert.equal(findActionContinuation(turns,'Do I have dinner Friday?'),null);
 assert.equal(findActionContinuation(turns,'Team lunch')?.kind,'clarification');
 for(const read of ['Is there a dinner event Friday?','Do I have dinner Friday?','can you confirm with my calendar','DoIs there a dinner event for friday'])assert.equal(isCalendarReadQuestion(read),true,read);
 for(const other of ['Add dinner to my calendar Friday','Am I free Friday evening?','Is there a restaurant called Benu?','Do I have any new emails?'])assert.equal(isCalendarReadQuestion(other),false,other);
 assert.deepEqual(parseCalendarChange('move it to 8pm'),{clock:'20:00'});
 assert.deepEqual(parseCalendarChange('change the end time to 9:15pm'),{endClock:'21:15'});
 assert.deepEqual(parseCalendarChange('set the location to Yakiniku Kappo'),{location:'Yakiniku Kappo'});
 assert.equal(parseCalendarChange('move it to 8'),null,'an hour without am/pm is never guessed');
 // Eventbrite-linked status stays on its verified path; an explicit dated read does not.
 const base={task:null,now:Date.now(),timeZone:ZONE,cancel:false,legacyPending:true,continuation:true,completeNamedEdit:false};
 assert.equal(decideCalendarTurn('can you confirm with my calendar',{...base,eventbriteLinked:true}),null);
 assert.equal(decideCalendarTurn('Is there a dinner event Friday?',{...base,eventbriteLinked:true})?.kind,'read');
 // An older field prompt keeps ordinary field answers.
 assert.equal(decideCalendarTurn('Change the end time to 3pm.',{...base,eventbriteLinked:false}),null);
});

test('named existing-event edits are bound to the explicitly requested day',async()=>{
 const list=[event('k-fri','Dinner with Kassandra',friday.date,'19:00','20:30',{start:{dateTime:at(friday.date,'19:00'),timeZone:ZONE},end:{dateTime:at(friday.date,'20:30'),timeZone:ZONE}}),event('k-sat','Dinner with Kassandra',saturday.date,'19:00','20:30',{start:{dateTime:at(saturday.date,'19:00'),timeZone:ZONE},end:{dateTime:at(saturday.date,'20:30'),timeZone:ZONE}})];
 const fetcher=async(input:RequestInfo|URL)=>{const url=new URL(String(input));const id=url.pathname.split('/events/')[1];return Response.json(id?list.find(item=>item.id===decodeURIComponent(id)):{items:list,timeZone:ZONE});};
 const options={fetcher:fetcher as typeof fetch,token:async()=>'token',timeZone:ZONE};
 const fri=await prepareCalendarUpdate('owner','Move dinner with Kassandra on Friday to 8pm',options);
 assert.equal(fri.payload?.eventId,'k-fri');
 const both=await prepareCalendarUpdate('owner','Move dinner with Kassandra to 8pm',options);
 assert.equal(both.payload,null);assert.match(both.clarification||'',/couple events/);
 const none=await prepareCalendarUpdate('owner','Move dinner with Kassandra on Sunday to 8pm',options);
 assert.equal(none.payload,null);assert.match(none.clarification||'',/couldn’t find an event with Kassandra on Sun/);
});

async function seedAnswer(sqlite:DatabaseSync,options:{memoryRaw?:string;captureExpiresAt?:number}={}){
 const now=Date.now();
 const insert=(id:string,kind:string,data:string,time=now)=>sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id,'owner',kind,data,time,time);
 insert('conversation-1','conversation',JSON.stringify({title:'Chat'}));
 const memoryIds:string[]=[];
 for(let i=0;i<7;i++){const id=`memory-${i}`;memoryIds.push(id);insert(id,'memory',i===0&&options.memoryRaw?options.memoryRaw:JSON.stringify({title:`Note ${i}`,content:`Production fact ${i}`,origin:'user',reviewed:true,version:1}));}
 insert('capture-1','task-capture',JSON.stringify({conversationId:'conversation-1',sourceIds:[],sourceRevisions:[],memoryIds,wikiIds:[],attachmentIds:[],contextMessageRefs:[],unscopedContext:true,expiresAt:options.captureExpiresAt??now+60_000,selectedSourceIds:null}));
 insert('user-1','message',JSON.stringify({role:'user',content:'Private question about my week',conversationId:'conversation-1',memoryIds,sourceIds:[],sourceRevisions:[],wikiIds:[],attachmentIds:[]}),now-1);
 insert('answer-1','message',JSON.stringify({role:'assistant',content:{summary:'ok',sections:[],sources:[],followUp:null},conversationId:'conversation-1',memoryIds,sourceIds:[],sourceRevisions:[],wikiIds:[],attachmentIds:[],taskCaptureId:'capture-1',completion:{status:'evidence_ready',checks:[],limitations:[]}}));
 return {memoryIds,input:{objective:'Private question about my week',conversationId:'conversation-1',sourceIds:[],memoryIds,wikiIds:[],taskCaptureId:'capture-1',model:'gpt-test',route:{reason:'synthesis'},selectedSourceIds:null,sourceRevisions:[],result:'answered',completion:{status:'evidence_ready'},observableResult:{messageId:'answer-1',citationCount:0,stages:[]}},pair:{messageId:'answer-1',userMessageId:'user-1',conversationId:'conversation-1'}};
}

test('outcomes: production-shaped seven-memory lineage records once, including SQL-formatted rows; retries are idempotent',async t=>{
 const {sqlite,rows}=fixture(t);
 // A memory row whose stored JSON text was produced by SQL json functions (2.0) is unchanged evidence.
 const {input,pair}=await seedAnswer(sqlite,{memoryRaw:'{"title":"Note 0","content":"Production fact 0","origin":"user","reviewed":true,"version":2.0}'});
 const ledger=learningStore(environment.DB as D1Database);
 const first=await ledger.recordAnswerOutcome('owner',input,pair);
 assert.equal(first.status,'recorded');
 const again=await ledger.recordAnswerOutcome('owner',input,pair);
 assert.equal(again.status,'recorded');
 assert.equal(rows('task-outcome').length,1,'one outcome per committed answer');
 assert.equal(rows('outcome-outbox').length,0);
});

test('outcomes: expired or forgotten context yields a bounded reason code, no outcome and no content in diagnostics',async t=>{
 const {sqlite,rows}=fixture(t);
 const {input,pair}=await seedAnswer(sqlite,{captureExpiresAt:Date.now()-1});
 const ledger=learningStore(environment.DB as D1Database);
 const expired=await ledger.recordAnswerOutcome('owner',input,pair);
 assert.deepEqual(expired,{status:'failed',reason:'context_expired'});
 assert.equal(rows('task-outcome').length,0);
 const outbox=rows('outcome-outbox');assert.equal(outbox.length,1);
 assert.equal(outbox[0].reason,'context_expired');assert.equal(outbox[0].status,'failed');
 assert.doesNotMatch(JSON.stringify(outbox),/Private question|Production fact/,'diagnostics hold identifiers and codes only');
 assert.deepEqual(await ledger.retryOutcomeOutbox('owner'),[],'terminal failures are not retried');
 assert.deepEqual((await ledger.outcomeDiagnostics('owner')).failed,{context_expired:1});
 sqlite.prepare("DELETE FROM records WHERE id='answer-1'").run();sqlite.prepare("DELETE FROM records WHERE kind='outcome-outbox'").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',?) WHERE id='capture-1'").run(Date.now()+60_000);
 const forgotten=await ledger.recordAnswerOutcome('owner',input,pair);
 assert.deepEqual(forgotten,{status:'failed',reason:'answer_forgotten'});
 assert.equal(rows('outcome-outbox').length,0,'no diagnostic is created for an answer that is gone');
 assert.equal(rows('task-outcome').length,0);
});

test('outcomes: a transient storage failure is visible, retried once with fences rechecked, and never duplicated or resurrected',async t=>{
 const {sqlite,rows}=fixture(t,{failOutcomeInserts:1});
 const {input,pair}=await seedAnswer(sqlite);
 const ledger=learningStore(environment.DB as D1Database);
 const failed=await ledger.recordAnswerOutcome('owner',input,pair);
 assert.deepEqual(failed,{status:'retryable',reason:'storage_unavailable'});
 assert.equal(rows('task-outcome').length,0);
 assert.deepEqual(await ledger.retryOutcomeOutbox('owner'),[],'the retry waits for its bounded backoff');
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.nextAttemptAt',0) WHERE kind='outcome-outbox'").run();
 const [retried]=await ledger.retryOutcomeOutbox('owner');
 assert.equal(retried.status,'recorded');assert.equal(rows('task-outcome').length,1);assert.equal(rows('outcome-outbox').length,0);
 assert.equal(rows('task-outcome')[0].id,await outcomeIdForMessage('owner','answer-1'));
 assert.equal(rows('task-outcome')[0].objective,'Private question about my week');
 // A retry after the answer's recorded memory revision changed is terminal and writes nothing.
 sqlite.prepare("DELETE FROM records WHERE kind='task-outcome'").run();
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.memoryRevisions',json(?)) WHERE id='answer-1'").run(JSON.stringify([{id:'memory-1',updatedAt:1}]));
 const stale=await ledger.recordAnswerOutcome('owner',input,pair);
 assert.deepEqual(stale,{status:'failed',reason:'evidence_changed'});
 assert.equal(rows('task-outcome').length,0,'stale context is never re-bound to fresh dependencies');
});

function memoryFixture(t:{after:(fn:()=>void)=>void},onModel?:()=>Promise<void>|void){
 const context=fixture(t);
 const original=globalThis.fetch;
 let modelCalls=0;
 globalThis.fetch=async(_url,init)=>{modelCalls++;await onModel?.();const request=JSON.parse(String(init?.body));const input=JSON.parse(request.input);const e=input.evidence[0];return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts:[{factKey:'fact.'+e.evidenceId.replace(/[^a-z0-9]/gi,'').slice(-12),category:'profile',title:'Fact '+e.evidenceId.slice(-6),content:e.content,quote:e.content,evidenceId:e.evidenceId,confidence:0.9}]})}]}]});};
 t.after(()=>{globalThis.fetch=original;});
 const insert=(id:string,kind:string,data:Data,time:number)=>context.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),time,time);
 insert('conversation','conversation',{title:'Chat'},1);
 return {...context,insert,modelCalls:()=>modelCalls};
}

test('queue: fresh useful messages progress, old work is not starved, and backfill never outgrows consumption',async t=>{
 const {insert,rows,sqlite}=memoryFixture(t);
 await setMemoryLearning('owner',true,'Bede Lau');
 for(let i=0;i<30;i++){insert(`old-${i}`,'message',{role:'user',conversationId:'conversation',content:`My old preference number ${i} is tea.`},100+i);insert(`job-old-${i}`,'memory-learning-job',{anchorKind:'message',anchorId:`old-${i}`,status:'queued'},100+i);}
 for(let i=0;i<40;i++)insert(`unqueued-${i}`,'message',{role:'user',conversationId:'conversation',content:`My unqueued detail ${i} is coffee.`},50+i);
 insert('fresh','message',{role:'user',conversationId:'conversation',content:'My new office is in Shoreditch.'},10_000);
 insert('job-fresh','memory-learning-job',{anchorKind:'message',anchorId:'fresh',status:'queued'},10_000);
 const jobsBefore=rows('memory-learning-job').length;
 const first=await refreshAutoMemory('owner',{limit:1});
 const second=await refreshAutoMemory('owner',{limit:1});
 assert.equal(first.enqueued+second.enqueued,0,'a large backlog is drained before more backfill is queued');
 assert.equal(rows('memory-learning-job').length,jobsBefore);
 const done=new Set(rows('memory-learning-job').filter(job=>job.status==='done').map(job=>job.anchorId));
 assert.ok(done.has('fresh'),'the fresh message is processed promptly');
 assert.ok(done.has('old-0'),'the oldest queued work also progresses');
 assert.ok(first.hasMore&&first.remaining>=first.status.queue.queued,'hasMore keeps counting queued work');
 void sqlite;
});

test('queue: questions and acknowledgements are skipped without a model call; synthetic QA and opt-out generations are fenced',async t=>{
 let flip:(()=>Promise<void>)|undefined;
 const {insert,rows,modelCalls}=memoryFixture(t,()=>flip?.());
 await setMemoryLearning('owner',true,'Bede Lau');
 insert('question','message',{role:'user',conversationId:'conversation',content:'Is there a dinner event for friday'},1);
 insert('thanks','message',{role:'user',conversationId:'conversation',content:'ok thanks!'},2);
 insert('synthetic','message',{role:'user',conversationId:'conversation',content:'My synthetic QA marker preference is purple.',syntheticQa:true},3);
 const run=await refreshAutoMemory('owner',{limit:2});
 assert.equal(modelCalls(),0);assert.equal(run.saved,0);
 assert.ok(rows('memory-learning-job').filter(job=>['question','thanks'].includes(job.anchorId)).every(job=>job.status==='skipped'));
 assert.ok(!rows('memory-learning-job').some(job=>job.anchorId==='synthetic'),'machine-flagged synthetic messages are never anchored');
 assert.equal((await memoryLearningStatus('owner')).backfill.remaining,0);
 assert.equal(usefulChatAnchor('Do I have dinner Friday?'),false);
 assert.equal(usefulChatAnchor('I prefer window seats when I fly.'),true);
 // Disable+re-enable during extraction advances the generation; the old claim cannot write.
 insert('fact','message',{role:'user',conversationId:'conversation',content:'My partner is called Alex.'},4);
 flip=async()=>{flip=undefined;await setMemoryLearning('owner',false);await setMemoryLearning('owner',true);};
 await refreshAutoMemory('owner',{limit:1});
 assert.equal(rows('memory').length,0,'a write claimed under an older opt-in generation is rejected');
});

test('turn controls: a calendar update draft replays without re-running, and a lost lease writes nothing',async t=>{
 const {calendar,connect,rows}=fixture(t);await connect();
 const {admitTurn,continueTurn}=await import('../lib/oron/turns.ts');
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30')];
 const setup=await ask('owner','I want to edit the dinner on Friday');
 assert.match(setup.reply.summary,/What should I change/);
 const conversationId=setup.conversation.id;
 const input={owner:'owner',conversationId,key:'draft-turn',requestHash:'hash-draft',channel:'web' as const};
 const run=await continueTurn(await admitTurn(input),fence=>ask('owner','move it to 8pm',false,undefined,conversationId,{turn:fence}));
 assert.equal(run.kind,'completed');assert.equal(rows('action').length,1);
 const replay=await continueTurn(await admitTurn(input),async()=>{throw new Error('must not rerun');});
 assert.equal(replay.kind,'replayed');assert.equal(rows('action').length,1,'replay never duplicates the draft');
 const messagesBefore=rows('message').length,capturesBefore=rows('task-capture').length;
 const stale=await admitTurn({...input,key:'stale-turn',requestHash:'hash-stale'});
 const outcome=continueTurn(stale,async fence=>{
  (environment.DB as {prepare:(sql:string)=>Statement}).prepare("UPDATE records SET data=json_set(data,'$.leaseUntil',1) WHERE kind='agent-run' AND json_extract(data,'$.status')='pending'").bind().run();
  return ask('owner','actually make it 9pm',false,undefined,conversationId,{turn:fence});
 });
 await assert.rejects(outcome,/superseded/,'the lost fence is the reason nothing was written');
 assert.equal(rows('action').length,1);assert.equal(rows('message').length,messagesBefore);assert.equal(rows('task-capture').length,capturesBefore);
});

test('R1 transport replay: a committed deterministic turn missing its outcome is repaired once on same-ID replay without re-running anything',async t=>{
 const {sqlite,calls,calendar,connect,rows,outcomeFor,openAiCalls}=fixture(t);await connect();
 const {admitTurn,continueTurn}=await import('../lib/oron/turns.ts');
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30')];
 const conversation=await conversationStore(environment.DB as D1Database).defaultConversation('owner');
 const input={owner:'owner',conversationId:conversation.id,key:'r1-direct',requestHash:'hash-r1-direct',channel:'telegram' as const};
 const run=await continueTurn(await admitTurn(input),fence=>ask('owner','Do I have dinner Friday?',false,undefined,conversation.id,{turn:fence}));
 assert.equal(run.kind,'completed');
 const answer=(run as {result:{id:string;userId:string;reply:{summary:string};route:{reason:string}}}).result;
 assert.equal(answer.route.reason,'calendar_task_read');assert.equal(outcomeFor(answer.id).length,1);
 const captureId=rows('message').find(row=>row.id===answer.id)?.taskCaptureId;assert.equal(typeof captureId,'string');
 // A stop between the committed pair and its recording: no outcome and no outbox.
 sqlite.prepare("DELETE FROM records WHERE kind IN ('task-outcome','outcome-outbox')").run();
 const snapshot=()=>({calls:calls.length,model:openAiCalls(),messages:rows('message').length,captures:rows('task-capture').length,actions:rows('action').length});
 const before=snapshot();let reran=0;
 const rerun=async():Promise<never>=>{reran++;throw new Error('must not rerun');};
 const replay=await continueTurn(await admitTurn(input),rerun);
 assert.equal(replay.kind,'replayed');assert.equal(reran,0,'the original callback is never called');
 const receipt=(replay as {receipt:{messageId:string;userMessageId:string;reply:{summary:string}}}).receipt;
 assert.equal(receipt.messageId,answer.id);assert.equal(receipt.userMessageId,answer.userId);assert.equal(receipt.reply.summary,answer.reply.summary,'the immutable answer is unchanged');
 assert.deepEqual(snapshot(),before,'no task, model or provider work and no new pair, capture or draft');
 const repaired=outcomeFor(answer.id);assert.equal(repaired.length,1,'repaired from the exact receipt IDs');
 assert.equal(repaired[0].id,await outcomeIdForMessage('owner',answer.id));assert.equal(repaired[0].taskCaptureId,captureId,'bound to the original capture');
 const stamp=()=>(sqlite.prepare('SELECT updated_at FROM records WHERE id=?').get(repaired[0].id) as Data).updated_at;const first=stamp();
 assert.equal((await continueTurn(await admitTurn(input),rerun)).kind,'replayed');
 assert.equal(outcomeFor(answer.id).length,1);assert.equal(stamp(),first,'a repeated replay is idempotent');assert.equal(reran,0);assert.equal(rows('outcome-outbox').length,0);
 // Post-commit error: work commits its pair, then the worker fails before recording completes.
 let committed='';
 const crashed=await continueTurn(await admitTurn({...input,key:'r1-crash',requestHash:'hash-r1-crash'}),async fence=>{
  const result=await ask('owner','Is there a dinner event Friday?',false,undefined,conversation.id,{turn:fence});committed=result.id;
  sqlite.prepare("DELETE FROM records WHERE kind IN ('task-outcome','outcome-outbox') AND json_extract(data,'$.observableResult.messageId')=?").run(committed);
  throw new Error('worker crashed after commit');
 });
 assert.equal(crashed.kind,'replayed');assert.equal((crashed as {receipt:{messageId:string}}).receipt.messageId,committed);
 assert.equal(outcomeFor(committed).length,1,'post-commit recovery repairs the feedback too');
 assert.equal(openAiCalls(),0);assert.equal(writes(calls),0);
});

test('R1 transport replay privacy: expired, forgotten or privacy-changed context never resurrects feedback or discloses a receipt',async t=>{
 const {sqlite,calendar,connect,rows,outcomeFor}=fixture(t);await connect();
 const {admitTurn,continueTurn}=await import('../lib/oron/turns.ts');
 const {conversationStore:store}=await import('../lib/oron/conversations.ts');
 calendar.events=[event('dinner-fri','Dinner with Kassandra',friday.date,'19:00','20:30')];
 const conversation=await store(environment.DB as D1Database).defaultConversation('owner');
 const rerun=async():Promise<never>=>{throw new Error('must not rerun');};
 const commit=async(key:string)=>{
  const input={owner:'owner',conversationId:conversation.id,key,requestHash:'hash-'+key,channel:'web' as const};
  const run=await continueTurn(await admitTurn(input),fence=>ask('owner','Do I have dinner Friday?',false,undefined,conversation.id,{turn:fence}));
  assert.equal(run.kind,'completed');const answer=(run as {result:{id:string;userId:string;taskCaptureId?:string}}).result;
  sqlite.prepare("DELETE FROM records WHERE kind IN ('task-outcome','outcome-outbox')").run();
  return {input,answer,capture:String(rows('message').find(row=>row.id===answer.id)?.taskCaptureId)};
 };
 // Expired capture: the receipt is still valid, but no feedback is created for it.
 const expired=await commit('r1-expired');
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',1) WHERE id=?").run(expired.capture);
 assert.equal((await continueTurn(await admitTurn(expired.input),rerun)).kind,'replayed');
 assert.equal(outcomeFor(expired.answer.id).length,0);assert.ok(rows('outcome-outbox').every(entry=>entry.status==='failed'&&entry.reason==='context_expired'),'only a terminal content-free diagnostic');
 // Forgotten during recovery: the pair vanishes while the guarded insert runs; the stale reply is not disclosed.
 const during=await commit('r1-during');
 const db=environment.DB as {prepare:(sql:string)=>Statement};const prepare=db.prepare;let fired=0;
 db.prepare=(sql:string)=>{const statement=prepare(sql);if(/^INSERT INTO records \(id,owner,kind,data,created_at,updated_at\)\s+SELECT \?,\?,\?,\?,\?,\? WHERE NOT EXISTS/.test(sql)){const bind=statement.bind;statement.bind=(...values)=>{const bound=bind(...values);const run=bound.run;bound.run=async()=>{if(values[2]==='task-outcome'&&String(values[3]).includes(during.answer.id)){fired++;sqlite.prepare('DELETE FROM records WHERE id IN (?,?)').run(during.answer.id,during.answer.userId);}return run();};return bound;};}return statement;};
 t.after(()=>{db.prepare=prepare;});
 const raced=await continueTurn(await admitTurn(during.input),rerun);
 db.prepare=prepare;
 assert.equal(fired,1,'the forget landed inside replay recovery');
 assert.deepEqual(raced,{kind:'unavailable'},'the receipt is re-validated after recovery');
 assert.equal(outcomeFor(during.answer.id).length,0);
 // Privacy changed before replay (chat deleted, messages still present): recovery is never attempted.
 const deleted=await commit('r1-deleted');
 sqlite.prepare("UPDATE records SET id='parked-conversation' WHERE id=?").run(conversation.id);
 assert.deepEqual(await continueTurn(await admitTurn(deleted.input),rerun),{kind:'unavailable'});
 assert.equal(outcomeFor(deleted.answer.id).length,0,'an invalid receipt never resurrects feedback');
 assert.ok(!rows('outcome-outbox').some(entry=>entry.messageId===deleted.answer.id));
 sqlite.prepare("UPDATE records SET id=? WHERE id='parked-conversation'").run(conversation.id);
 // A receipt without a genuine committed capture gets no feedback at all.
 const bare={owner:'owner',conversationId:conversation.id,key:'r1-bare',requestHash:'hash-r1-bare',channel:'web' as const};
 const plain=await continueTurn(await admitTurn(bare),async fence=>store(environment.DB as D1Database).append('owner',conversation.id,'hello',{summary:'Hi.',sections:[],sources:[],followUp:null},{sourceIds:[],sourceRevisions:[],memoryIds:[],wikiIds:[],attachmentIds:[]},[],undefined,fence));
 assert.equal(plain.kind,'completed');const bareId=(plain as {result:{id:string}}).result.id;
 assert.equal((await continueTurn(await admitTurn(bare),rerun)).kind,'replayed');
 assert.equal(outcomeFor(bareId).length,0);assert.ok(!rows('outcome-outbox').some(entry=>entry.messageId===bareId));
});
