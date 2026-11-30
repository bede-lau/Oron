import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('c'.repeat(32)),MODEL_FIRST_ROUTER:'false'};
(globalThis as unknown as Data).__oronAgendaEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-agenda:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-agenda:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-agenda:env')return {format:'module',source:'export const env=globalThis.__oronAgendaEnv;',shortCircuit:true};
  if(url==='oron-agenda:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal,get}=await import('../lib/oron/store.ts');
const {renderTelegramReply}=await import('../lib/oron/format.ts');
const {currentClassReply,isCurrentClassQuestion,isTeachingEvent}=await import('../lib/oron/calendar-class.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 const original=globalThis.fetch;const requests:string[]=[];
 t.after(()=>{globalThis.fetch=original;});
 return {sqlite,requests,mock(handler:(url:URL)=>Promise<Response>|Response){globalThis.fetch=async(input)=>{const url=new URL(String(input));requests.push(url.href);return handler(url);};}};
}
const event={id:'dinner-event',summary:'Bede <> Kassandra',status:'confirmed',start:{dateTime:'2026-10-23T19:00:00+01:00'},end:{dateTime:'2026-10-23T20:30:00+01:00'},htmlLink:'https://calendar.google.com/calendar/event?eid=dinner-event'};
const page=(items:unknown[])=>Response.json({items});

test('current class reads expanded occurrences from the owner’s selected timetable after model selection with no action',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 const previous=environment.MODEL_FIRST_ROUTER;environment.MODEL_FIRST_ROUTER='true';t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 const at=Date.now();
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:at+3_600_000,timeZone:'Europe/London'}));
 sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)').run('timetable','owner','source',JSON.stringify({provider:'calendar',title:'Timetable',status:'ready',accessStatus:'available',revision:1,selection:{calendarId:'course@group.calendar.google.com'}}),at,at);
 const current={...event,id:'class-occurrence',summary:'4CCE1MAP MATHEMATICS AND SEM1 000001/Tut02/01',recurringEventId:'class-series',start:{dateTime:new Date(at-60_000).toISOString()},end:{dateTime:new Date(at+60_000).toISOString()},location:'Room 302',htmlLink:'https://calendar.google.com/calendar/event?eid=class-occurrence'};
 mock(url=>{
  if(url.hostname==='api.openai.com')return Response.json({output:[{type:'function_call',name:'read_calendar_agenda',arguments:JSON.stringify({request:'Do I have a class right now?'})}]});
  assert.equal(url.hostname,'www.googleapis.com');
  assert.equal(url.searchParams.get('singleEvents'),'true');
  assert.equal(url.searchParams.get('timeZone'),'Europe/London');
  return url.pathname.endsWith('/primary/events')?page([{...current,id:'other',summary:'Spin class'}]):page([current,{...current,id:'cancelled',status:'cancelled'}]);
 });
 const result=await ask('owner','Do I have a class right now?');
 assert.notEqual(result.model,'deterministic');
 assert.equal(result.route.reason,'calendar_current_class');
 assert.equal(result.completion.status,'evidence_ready');
 assert.equal(result.reply.summary,'Your calendar shows a class in progress.');
 assert.match(result.reply.sections[0].items[0],/Tut02\/01\n.*\nRoom 302/);
 assert.deepEqual(result.reply.sources,[{title:current.summary,url:current.htmlLink}]);
 assert.deepEqual(requests.map(url=>new URL(url).hostname),['api.openai.com','www.googleapis.com','www.googleapis.com']);
 assert.equal(result.actionIds.length,0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get()?.n,0);
 const telegram=renderTelegramReply(result.reply,{includeSources:true});
 assert.ok(telegram.entities.some(entity=>entity.type==='text_link'&&entity.url===current.htmlLink));
});

test('current class distinguishes an inaccessible timetable from a clear read without classes',async t=>{
 const {sqlite,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000}));
 mock(url=>{assert.equal(url.hostname,'www.googleapis.com');return new Response(null,{status:403});});
 const unavailable=await ask('owner','What class do I have now?');
 assert.equal(unavailable.completion.status,'incomplete');
 assert.match(unavailable.reply.summary,/couldn’t read your Google Calendar/);
 assert.deepEqual(unavailable.reply.sources,[]);

 mock(url=>{assert.equal(url.hostname,'www.googleapis.com');return page([]);});
 const empty=await ask('owner','Is my class ongoing right now?');
 assert.equal(empty.completion.status,'evidence_ready');
 assert.match(empty.reply.summary,/on the Google calendars I checked/);
 assert.equal(empty.reply.sources.length,1);
});

test('current class uses inclusive starts and exclusive ends, with distinct UK local display',()=>{
 for(const title of ['4CCE1MAP MATHEMATICS AND SEM1 000001/Workshop02/01','4CCE1DTH DESIGN THINKING SEM1 000001/Prac03/01','4CCE1MAP MATHEMATICS AND SEM1 000001/Test/01'])assert.equal(isTeachingEvent(title),true,title);
 const start=Date.parse('2027-06-07T11:00:00Z');
 const end=Date.parse('2027-06-07T12:00:00Z');
 const base={id:'lecture',calendarId:'primary',title:'Materials Lecture 4',start,end,allDay:false,location:null,url:'https://calendar.google.com/calendar/event?eid=lecture'};
 const events=[base,{...base,id:'all-day',allDay:true},{...base,id:'ended',end:start},{...base,id:'future',start:start+1},{...base,id:'maths',title:'Tutorial: Mathematics',url:'https://calendar.google.com/calendar/event?eid=maths'},{...base,id:'reminder',title:'Reminder to prepare for class'}];
 const read={status:'complete' as const,events,calendars:['primary']};
 const reply=currentClassReply(read,start,'2027-06-07','Europe/London',5);
 assert.equal(reply.summary,'Your calendar shows 2 overlapping classes.');
 assert.deepEqual(reply.sections[0].items,['Materials Lecture 4\n12 pm–1 pm','Tutorial: Mathematics\n12 pm–1 pm']);
 assert.equal(currentClassReply(read,end,'2027-06-07','Europe/London',5).sections.length,0);
 const longEvent={...base,title:`Lecture: ${'🧪'.repeat(600)}`,location:'Long room name '.repeat(150),url:base.url+'a'.repeat(2048)};
 const compact=currentClassReply({...read,events:[longEvent]},start,'2027-06-07','Europe/London',5);
 assert.match(compact.sources[0].url,/\/r\/day\/2027\/06\/07$/);
 assert.match(renderTelegramReply(compact,{includeSources:true}).text,/Lecture: 🧪/);
 assert.equal(isCurrentClassQuestion('Do I have a class right now? Send an attendance code.'),false);
 assert.equal(isCurrentClassQuestion('Do I have a class tomorrow?'),false);
});

test('a read with an explicit no-change suffix asks the model to select Calendar and never creates an action',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 const previous=environment.MODEL_FIRST_ROUTER;environment.MODEL_FIRST_ROUTER='true';t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000,timeZone:'Europe/London'}));
 mock(url=>{if(url.hostname==='api.openai.com')return Response.json({output:[{type:'function_call',name:'read_calendar_agenda',arguments:JSON.stringify({request:'Read my Tuesday calendar'})}]});assert.equal(url.hostname,'www.googleapis.com');return page([{...event,start:{dateTime:'2026-10-27T09:00:00Z'},end:{dateTime:'2026-10-27T10:00:00Z'}}]);});
 const result=await ask('owner','ORON LIVE E2E f4p7. Read my calendar agenda for Tuesday 27 October 2026. Do not create or change any event.');
 assert.notEqual(result.model,'deterministic');assert.equal(result.route.reason,'calendar_agenda');
 assert.equal(result.completion.status,'evidence_ready');assert.equal(result.reply.summary,'I found one event.');
 assert.deepEqual(requests.map(url=>new URL(url).hostname),['api.openai.com','www.googleapis.com']);assert.equal(result.actionIds.length,0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get()?.n,0);
 assert.deepEqual(result.reply.sources,[{title:event.summary,url:event.htmlLink}]);
});

test('Telegram-style agenda question reads exact event details and source, with no model call or draft',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000,timeZone:'Europe/London'}));
 mock(url=>url.hostname==='www.googleapis.com'&&url.pathname.endsWith('/events')?page([event]):Response.json({output:[]}));
 const result=await ask('owner',"What's on my calendar Fri 23 Oct? include the exact source.");
 assert.equal(result.model,'deterministic');assert.equal(result.route.reason,'calendar_agenda');
 assert.equal(result.reply.summary,'I found one event.');
 assert.deepEqual(result.reply.sections,[{title:'Fri 23 Oct',items:['Bede <> Kassandra\n7–8:30 pm']}]);
 assert.deepEqual(result.reply.sources,[{title:'Bede <> Kassandra',url:event.htmlLink}]);
 assert.equal(result.completion.checks[0].id,'calendar_events_read');assert.equal(result.completion.status,'evidence_ready');
 assert.ok(!requests.some(url=>url.includes('api.openai.com')),'no LLM call is needed');
 assert.equal(requests.filter(url=>url.includes('/calendar/v3/calendars/primary/events')).length,1);
 const rendered=renderTelegramReply(result.reply,{includeSources:true});
 assert.ok(rendered.entities.some(entity=>entity.type==='text_link'&&entity.url===event.htmlLink),'Telegram citation keeps the exact event link');
 const saved=await get('owner','message',result.id);assert.equal(saved?.calendarAgenda.date,'2026-10-23');
 assert.equal(result.actionIds.length,0);assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get()?.n,0);

 const followUp=await ask('owner','and what time does it start?',false,undefined,result.conversation.id);
 assert.equal(followUp.model,'deterministic');assert.equal(followUp.reply.summary,'Bede <> Kassandra starts at 7 pm');
 assert.equal(requests.filter(url=>url.includes('/calendar/v3/calendars/primary/events')).length,2,'follow-up rechecks the exact date');
});

test('a time follow-up returns only the single timed event and its exact source',async t=>{
 const {sqlite,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000,timeZone:'Europe/London'}));
 const allDay={id:'hackathon-event',summary:'Encode London Hackathon',status:'confirmed',start:{date:'2026-10-23'},end:{date:'2026-10-24'},htmlLink:'https://calendar.google.com/calendar/event?eid=hackathon-event'};
 mock(url=>url.hostname==='www.googleapis.com'&&url.pathname.endsWith('/events')?page([allDay,event]):Response.json({output:[]}));
 const agenda=await ask('owner',"What's on my calendar Fri 23 Oct?");
 assert.equal(agenda.reply.summary,'I found 2 events.');
 assert.deepEqual(agenda.reply.sections,[{title:'Fri 23 Oct',items:['Encode London Hackathon\nall day','Bede <> Kassandra\n7–8:30 pm']}]);
 const followUp=await ask('owner','and what time does the dinner start?',false,undefined,agenda.conversation.id);
 assert.equal(followUp.reply.summary,'Bede <> Kassandra starts at 7 pm');
 assert.deepEqual(followUp.reply.sources,[{title:'Bede <> Kassandra',url:event.htmlLink}]);
});

test('a missing date asks one short clarification and the answer completes it; denied access is honest',async t=>{
 const {sqlite,requests,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000,timeZone:'Europe/London'}));
 mock(url=>url.hostname==='www.googleapis.com'?page([event]):Response.json({output:[]}));
 const clarification=await ask('owner',"What's on my calendar?");
 assert.equal(clarification.model,'deterministic');assert.equal(clarification.reply.summary,'Which date should I check?');assert.equal(requests.length,0);
 const answer=await ask('owner','Friday',false,undefined,clarification.conversation.id);
 assert.equal(answer.route.reason,'calendar_agenda');assert.equal(answer.reply.summary,'I found one event.');assert.ok(answer.reply.sections.some(section=>section.items.some(item=>item.includes('Bede <> Kassandra'))));assert.equal(requests.length,1);

 mock(()=>new Response(null,{status:403}));
 const failed=await ask('owner',"What's on my calendar Fri 23 Oct?");
 assert.equal(failed.completion.status,'incomplete');assert.deepEqual(failed.reply.sources,[]);
 assert.equal(failed.reply.summary,'I can’t read Google Calendar yet. Reconnect it in Settings and I’ll try again');
 assert.ok(!failed.reply.summary.includes('receipt'));
});

test('long event titles and venue addresses survive Calendar reading and reply formatting intact',async t=>{
 const {sqlite,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000,timeZone:'Europe/London'}));
 const title=`Quarterly planning workshop ${'for the full leadership team '.repeat(12)}`.trim();
 const location=`Floor 4, ${'North Wing, Building 18, Example Street, London, United Kingdom, '.repeat(6)}14 Example Street, St.`;
 const longEvent={...event,summary:title,location};
 mock(url=>url.hostname==='www.googleapis.com'&&url.pathname.endsWith('/events')?page([longEvent]):Response.json({output:[]}));
 const result=await ask('owner',"What's on my calendar Fri 23 Oct?");
 assert.equal(result.reply.summary,'I found one event.');
 assert.deepEqual(result.reply.sections,[{title:'Fri 23 Oct',items:[`${title}\n7–8:30 pm\n${location}`]}]);
 assert.deepEqual(result.reply.sources,[{title,url:event.htmlLink}]);
});

test('an agenda that exceeds display bounds asks for a smaller range without partial events or sources',async t=>{
 const {sqlite,mock}=fixture(t);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:Date.now()+3_600_000,timeZone:'Europe/London'}));
 const oversized={...event,summary:'Event title '.repeat(800),location:null};
 mock(url=>url.hostname==='www.googleapis.com'&&url.pathname.endsWith('/events')?page([oversized]):Response.json({output:[]}));
 const result=await ask('owner',"What's on my calendar Fri 23 Oct?");
 assert.equal(result.reply.summary,'That’s too much for one reply. Which day or week should I show?');
 assert.deepEqual(result.reply.sections,[]);
 assert.deepEqual(result.reply.sources,[]);
 assert.equal(result.completion.status,'needs_input');
 assert.deepEqual(result.completion.checks.at(-1),{id:'calendar_agenda_presented',status:'missing',detail:'Choose a smaller date range to display the complete agenda.'});
});
