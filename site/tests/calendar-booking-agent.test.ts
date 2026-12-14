import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {ActionPayload,CalendarAction} from '../lib/oron/action-types.ts';

/**
 * Provider-free regression for the live failure of 20 Oct 2026: after a checked
 * availability answer, "book that slot" must become exactly one Calendar draft
 * for the verified interval through the real ask() pipeline, with zero model
 * requests, blank optional fields, no guests and the Approve & run gate intact.
 */
const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('b'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'false'};
(globalThis as unknown as Data).__oronBookingEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-booking:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-booking:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-booking:env')return {format:'module',source:'export const env=globalThis.__oronBookingEnv;',shortCircuit:true};
  if(url==='oron-booking:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal,get}=await import('../lib/oron/store.ts');
const {ownerActions}=await import('../lib/oron/actions.ts');
const {renderTelegramReply}=await import('../lib/oron/format.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(options:{apis:('Date')[];now:number})=>void}}};
// Tuesday 20 Oct 2026 12:27 Europe/London (BST), the moment of the live report.
const NOW=Date.UTC(2026,9,20,11,27);
const THU_7PM='2026-10-22T18:00:00.000Z',FRI_7PM='2026-10-23T18:00:00.000Z';
function fixture(t:Context){
 t.mock.timers.enable({apis:['Date'],now:NOW});
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 const original=globalThis.fetch;
 const requests:{url:URL;method:string;body:unknown}[]=[];
 t.after(()=>{globalThis.fetch=original;});
 const busy:{start:string;end:string;title?:string;transparency?:string}[]=[];
 const inserted:unknown[]=[];
 const modelDecisions:{name:string;arguments:Data}[]=[];
 const routingRequests:Data[]=[];
 const telegram={sent:[] as {message_id:number;text:string}[],buttons:[] as {message_id:number;callback_data:string;label:string}[],answers:[] as string[]};
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));const method=init?.method||'GET';
  const body=typeof init?.body==='string'?JSON.parse(init.body):null;
  requests.push({url,method,body});
  if(url.hostname==='api.telegram.org'){
   const method=url.pathname.split('/').pop();
   if(method==='sendMessage'){const message_id=telegram.sent.length+1;telegram.sent.push({message_id,text:String(body.text)});return Response.json({ok:true,result:{message_id}});}
   if(method==='editMessageReplyMarkup'){const button=body.reply_markup.inline_keyboard[0][0];telegram.buttons.push({message_id:Number(body.message_id),callback_data:String(button.callback_data),label:String(button.text)});return Response.json({ok:true,result:true});}
   if(method==='answerCallbackQuery'){telegram.answers.push(String(body.text));return Response.json({ok:true,result:true});}
   throw new Error('Unexpected Telegram method '+method);
  }
  if(url.hostname==='api.openai.com'){
   const request=body as Data;
   if(Array.isArray(request.tools)&&request.tools.some((tool:Data)=>tool.type==='web_search')){
    const content='Yakiniku London: 12 Yakiniku Street, London W1A 1AA. Official location page. [source]';
    return Response.json({output:[{type:'web_search_call',action:{sources:[{url:'https://yakiniku.example/london'}]}},{type:'message',content:[{type:'output_text',text:content,annotations:[{type:'url_citation',url:'https://yakiniku.example/london',title:'Yakiniku London',start_index:content.indexOf('[source]'),end_index:content.length}]}]}]});
   }
   if(request.text?.format?.name==='calendar_venue_resolution')return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({status:'found',name:'Yakiniku London',address:'12 Yakiniku Street, London W1A 1AA',url:'https://yakiniku.example/london',candidates:[],question:null,addressClaims:[{sourceIndex:0,name:'Yakiniku London',address:'12 Yakiniku Street, London W1A 1AA'}]})}]}]});
   if(environment.MODEL_FIRST_ROUTER!=='false'){
    const decision=modelDecisions.shift();assert.ok(decision,'a model-selected tool is queued for every user turn');routingRequests.push(body as Data);
    return Response.json({output:[{type:'function_call',name:decision.name,arguments:JSON.stringify(decision.arguments)}],usage:{input_tokens:11,output_tokens:4}});
   }
   throw new Error('The legacy-path fixture must not call the model');
  }
  if(url.hostname==='gmail.googleapis.com'&&url.pathname==='/gmail/v1/users/me/profile')return Response.json({emailAddress:'owner@example.com'});
  if(url.hostname==='www.googleapis.com'&&/^\/calendar\/v3\/calendars\/primary\/events$/.test(url.pathname)&&method==='GET'){
   const min=Date.parse(url.searchParams.get('timeMin')!),max=Date.parse(url.searchParams.get('timeMax')!);
   return Response.json({items:busy.filter(item=>Date.parse(item.end)>min&&Date.parse(item.start)<max).map(item=>({id:'e-'+item.start,status:'confirmed',summary:item.title,transparency:item.transparency,start:{dateTime:item.start},end:{dateTime:item.end}}))});
  }
  if(url.hostname==='www.googleapis.com'&&/^\/calendar\/v3\/calendars\/primary\/events$/.test(url.pathname)&&method==='POST'){
   inserted.push(body);
   return Response.json({id:body.id,htmlLink:'https://calendar.google.com/event?eid='+body.id,status:'confirmed',summary:body.summary,start:body.start,end:body.end,location:body.location??'',description:body.description??''});
  }
  if(url.hostname==='www.googleapis.com'&&/^\/calendar\/v3\/calendars\/primary\/events\/[a-v0-9]+$/.test(url.pathname)&&method==='GET'){
   const id=url.pathname.split('/').pop();const body=inserted.find(item=>(item as Data).id===id) as Data|undefined;
   if(!body)return new Response('{}',{status:404});
   return Response.json({id,htmlLink:'https://calendar.google.com/event?eid='+id,status:'confirmed',summary:body.summary,start:body.start,end:body.end,location:body.location??'',description:body.description??''});
  }
  throw new Error('Unexpected request '+method+' '+url.href);
 };
 const insert=(id:string,kind:string,data:unknown,at=NOW-60_000)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify({...(data as Data),createdAt:at,updatedAt:at}),at,at);
 const connect=async(options:{telegram?:boolean}={})=>{sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('calendar-token','owner'),googleExpires:NOW+3_600_000,googleScopes:['https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events'],googleConnectionId:'calendar-connection',...(options.telegram?{telegramChatId:'7001',telegramUserId:'9001'}:{})}));if(options.telegram){sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('owner','owner');environment.TELEGRAM_BOT_TOKEN='12345:abcdefghijklmnopqrstuvwx';}};
 const modelCalls=()=>requests.filter(item=>item.url.hostname==='api.openai.com').length;
 const actionCount=()=>(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get() as {n:number}).n;
 const enqueueModelDecision=(name:string,args:Data)=>modelDecisions.push({name,arguments:args});
 return {sqlite,requests,busy,inserted,insert,connect,modelCalls,actionCount,telegram,enqueueModelDecision,routingRequests,modelDecisions};
}
const BOOK_IT='Can you book that slot as "Bede <> Kassandra", no location yet, no notes';

for(const scenario of ['current','legacy','edited'])test(`Telegram exam window and overlap scope: ${scenario}`,async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 const previous=environment.MODEL_FIRST_ROUTER;environment.MODEL_FIRST_ROUTER='true';t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 f.busy.push(
  {start:'2026-12-01T10:00:00Z',end:'2026-12-01T11:00:00Z',title:'Course seminar'},
  {start:'2026-12-01T10:15:00Z',end:'2026-12-01T10:45:00Z',title:'Free time note',transparency:'transparent'}
 );
 const {handleUpdate}=await import('../lib/oron/telegram.ts');
 const message=(update_id:number,text:string)=>({update_id,message:{message_id:update_id,text,date:Math.floor(NOW/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});
 const notes='https://course.example/assignments/math';
 f.enqueueModelDecision('prepare_calendar_booking',{contextMode:'new_event',title:'Wrong model title',location:'Wrong model venue',description:'Wrong model description'});
 f.enqueueModelDecision('read_calendar_agenda',{request:'taken by?'});
 f.enqueueModelDecision('prepare_calendar_booking',{contextMode:'continue_event',title:'Still the wrong model title'});
 await handleUpdate(message(1,`Set an event on my calendar for my Math Exam:
Opens: Tuesday, 1 December 2026, 9:30 AM
Due: Tuesday, 1 December 2026, 12:00 PM

Add this in the description:
${notes}`));
 assert.match(f.telegram.sent.at(-1)?.text??'',/That time’s taken/);
 assert.equal(f.actionCount(),0);
 if(scenario==='legacy')assert.equal(f.sqlite.prepare("UPDATE records SET data=json_remove(data,'$.booking.conflict') WHERE kind='message' AND json_type(data,'$.booking.conflict')='object'").run().changes,1);
 await handleUpdate(message(2,'taken by?'));
 assert.match(f.telegram.sent.at(-1)?.text??'',/Course seminar/);
 assert.doesNotMatch(f.telegram.sent.at(-1)?.text??'',/Free time note/);
 const read=f.requests.find(request=>request.url.searchParams.get('fields')?.includes('attendees(self,responseStatus),summary'));
 assert.equal(read?.url.searchParams.get('timeMin'),'2026-12-01T09:30:00.000Z');
 assert.equal(read?.url.searchParams.get('timeMax'),'2026-12-01T12:00:00.000Z');
 await handleUpdate(message(3,"Can you just add the event anyways, it's okay if it conflicts"));
 assert.equal(f.modelCalls(),3);
 assert.ok(f.requests.findIndex(request=>request.url.hostname==='api.openai.com')<f.requests.findIndex(request=>request.url.hostname==='www.googleapis.com'));
 assert.equal(f.actionCount(),1);
 assert.equal(f.inserted.length,0);
 const [draft]=await ownerActions().list('owner');
 assert.deepEqual(draft.payload,{kind:'calendar',calendarId:'primary',title:'Math Exam',start:'2026-12-01T09:30:00.000Z',end:'2026-12-01T12:00:00.000Z',timeZone:'Europe/London',description:notes,location:''});
 assert.deepEqual(draft.availabilityCheck?.allowOverlap,{calendarId:'primary',timeZone:'Europe/London'});
 assert.ok(f.telegram.sent.some(item=>item.text.includes('add it with the overlap')));
 if(scenario==='edited'){
  const actions=ownerActions();
  const edited=await actions.edit('owner',draft.id,draft.revision,{...draft.payload,start:'2026-12-01T10:00:00Z',end:'2026-12-01T10:30:00Z'});
  assert.equal(edited.availabilityCheck?.allowOverlap,undefined);
  const inspected=await actions.inspect('owner',edited.id,edited.revision);
  const approved=await actions.approve('owner',edited.id,inspected.revision);
  const outcome=await actions.execute('owner',edited.id,approved.revision);
  assert.equal(outcome.status,'failed');
  assert.equal(f.inserted.length,0);
  return;
 }
 const button=f.telegram.buttons.at(-1)!;
 assert.equal(button.label,'Approve & run');
 assert.match(f.telegram.sent.find(item=>item.message_id===button.message_id)?.text??'',/this time can overlap other events/);
 const tap=(update_id:number)=>({update_id,callback_query:{id:'cb-'+update_id,data:button.callback_data,from:{id:9001,is_bot:false},message:{message_id:button.message_id,chat:{id:7001,type:'private'}}}});
 await handleUpdate(tap(4));
 await handleUpdate(tap(5));
 const done=await ownerActions().get('owner',draft.id);
 assert.equal(done.status,'succeeded',done.error);
 assert.equal(done.receipt?.verified,true);
 assert.equal(f.inserted.length,1);
 assert.deepEqual((f.inserted[0] as Data).start,{dateTime:'2026-12-01T09:30:00.000Z',timeZone:'Europe/London'});
 assert.deepEqual((f.inserted[0] as Data).end,{dateTime:'2026-12-01T12:00:00.000Z',timeZone:'Europe/London'});
 assert.equal((f.inserted[0] as Data).description,notes);
});

test('a new Calendar request with a from-to interval produces a real review or clarification, never a prose-only draft',async t=>{
 const f=fixture(t);await f.connect();const previous=environment.MODEL_FIRST_ROUTER;environment.MODEL_FIRST_ROUTER='true';t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 const message='Create a separate calendar event titled "ORON LIVE E2E f4p7 calendar" on 28 October 2026 from 06:00 to 06:05 Europe/London, with no guests. Description: Disposable final integration self-test f4p7.';
 f.enqueueModelDecision('prepare_calendar_booking',{contextMode:'new_event',request:message,title:'ORON LIVE E2E f4p7 calendar',date:'2026-10-28',startTime:'06:00',endTime:'06:05',durationMinutes:5,location:null,description:'Disposable final integration self-test f4p7.',colour:null,venueSearchQuery:null});
 const result=await ask('owner',message);
 assert.ok(result.actionIds.length===1||result.completion.status==='needs_input');
 assert.equal(f.inserted.length,0);
 assert.equal(f.modelCalls(),1,'only the typed router is needed to prepare or clarify the event');
});
const expectedDraft={kind:'calendar',calendarId:'primary',title:'Bede <> Kassandra',start:'2026-10-23T18:00:00.000Z',end:'2026-10-23T19:30:00.000Z',timeZone:'Europe/London',description:'',location:''};
function calendarPayload(payload:ActionPayload):CalendarAction{
 assert.equal(payload.kind,'calendar','the booking flow must create a Calendar action');
 if(payload.kind!=='calendar')throw new Error('Expected a Calendar action');
 return payload;
}

test('every tested chat turn is model-routed and the booking retains its title and exact venue through review',async t=>{
 const f=fixture(t);await f.connect();const priorMode=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=priorMode;});delete environment.MODEL_FIRST_ROUTER;
 f.enqueueModelDecision('reply_directly',{reply:'ok, anytime'});
 const social=await ask('owner','haha nice one');
 assert.equal(social.reply.summary,'ok, anytime');
 f.enqueueModelDecision('prepare_calendar_booking',{request:'Schedule a calendar event',title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const started=await ask('owner','I need you to schedule an event',false,undefined,social.conversation.id);
 assert.equal(started.reply.summary,'Which day and time?');
 assert.equal(started.model,'gpt-6.1-terra');
 assert.equal(started.completion.status,'needs_input');
 f.enqueueModelDecision('prepare_calendar_booking',{request:'Schedule a dinner',title:'Bede <> Kassandra',date:'2026-10-23',startTime:'17:30',endTime:null,durationMinutes:90,location:'Yakiniku London',description:null,venueSearchQuery:null});
 const drafted=await ask('owner','For Friday, call it "Bede <> Kassandra" and set it for 5:30pm at Yakiniku London',false,undefined,started.conversation.id);
 assert.equal(f.modelCalls(),5,'three routed turns plus public search and deterministic candidate selection');
 assert.equal(f.routingRequests.length,3,'each human turn, including a simple acknowledgement, makes exactly one required model-to-tool routing call');
 assert.equal(f.modelDecisions.length,0);
 assert.equal(drafted.route.reason,'calendar_venue_lookup');
 assert.equal(drafted.completion.status,'needs_input');
 assert.match(drafted.reply.summary,/Is that the right one/);
 const action=await ownerActions().get('owner',drafted.actionIds[0]);
 assert.deepEqual(action.payload,{kind:'calendar',calendarId:'primary',title:'Bede <> Kassandra',start:'2026-10-23T16:30:00.000Z',end:'2026-10-23T18:00:00.000Z',timeZone:'Europe/London',description:'',location:''});
 f.enqueueModelDecision('continue_calendar_venue_review',{});
 const confirmed=await ask('owner','yes, that’s the one',false,undefined,started.conversation.id);
 assert.equal(confirmed.completion.status,'approval_required');
 assert.equal(f.modelCalls(),6);assert.equal(f.routingRequests.length,4);
 const confirmedAction=await ownerActions().get('owner',drafted.actionIds[0]);
 assert.deepEqual(confirmedAction.payload,{kind:'calendar',calendarId:'primary',title:'Bede <> Kassandra',start:'2026-10-23T16:30:00.000Z',end:'2026-10-23T18:00:00.000Z',timeZone:'Europe/London',description:'',location:'Yakiniku London, 12 Yakiniku Street, London W1A 1AA'});
 assert.equal(confirmedAction.status,'draft');
 assert.equal(action.status,'draft');assert.equal(f.inserted.length,0,'model selection and venue confirmation cannot bypass owner approval');
 for(const [index,request] of f.routingRequests.entries()){
  assert.equal(request.tool_choice,'required');assert.equal(request.parallel_tool_calls,false);
  assert.equal(request.model,'gpt-6.1-terra');
  assert.ok(Array.isArray(request.tools)&&request.tools.some((tool:Data)=>tool.name===(index===3?'continue_calendar_venue_review':'prepare_calendar_booking')));
 }
 assert.ok(JSON.stringify(f.routingRequests[2].input).includes('pendingBooking'),'the model sees the saved pending booking before it decides the next tool');
 const venueInput=JSON.parse(f.routingRequests[3].input);
 assert.deepEqual(venueInput.recentTurns,[]);
 assert.doesNotMatch(JSON.stringify(venueInput),/Kassandra|Yakiniku|2026-10-23/);
});

test('a model-selected greeting pauses a booking and the next title and time reply continues it',async t=>{
 const f=fixture(t);await f.connect();const priorMode=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=priorMode;});delete environment.MODEL_FIRST_ROUTER;
 f.enqueueModelDecision('prepare_calendar_booking',{request:'Schedule a calendar event',title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const started=await ask('owner','I need you to schedule an event');
 assert.equal(started.completion.status,'needs_input');assert.equal(started.reply.summary,'Which day and time?');
 const routed=f.routingRequests.length;
 f.enqueueModelDecision('reply_directly',{reply:'hey'});
 const greeting=await ask('owner','hi',false,undefined,started.conversation.id);
 assert.equal(f.routingRequests.length,routed+1,'the model’s greeting choice needs no second route');
 assert.notEqual(greeting.route.reason,'deterministic_social_reply');
 assert.equal(greeting.reply.summary,'hey');
 assert.equal((await get('owner','message',greeting.id))?.pausedEvent?.v,1,'the booking is still waiting for its details');
 assert.equal(f.actionCount(),0);
 f.enqueueModelDecision('prepare_calendar_booking',{request:'Friday 5:30pm, call it Standup',contextMode:'continue_event',title:'Standup',date:'2026-10-23',startTime:'17:30',endTime:null,durationMinutes:30,location:null,description:null,venueSearchQuery:null});
 const continued=await ask('owner','Friday 5:30pm for 30 minutes, call it Standup',false,undefined,started.conversation.id);
 assert.equal(continued.actionIds.length,1,JSON.stringify(continued.reply));
 const action=await ownerActions().get('owner',continued.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');
 if(action.payload.kind!=='calendar')throw new Error('Expected a calendar draft');
 assert.equal(action.payload.title,'Standup');assert.equal(action.payload.start,'2026-10-23T16:30:00.000Z');
});

test('a normal pending-event correction retains its title when notes are quoted',async t=>{
 const f=fixture(t);await f.connect();
 const previous=environment.MODEL_FIRST_ROUTER;delete environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 const {emptyEventState}=await import('../lib/oron/calendar-event-state.ts');
 f.insert('current','conversation',{title:'Calendar correction',preview:'',messageCount:0});
 const request='Schedule the original meeting on 22 October at 6pm';
 f.insert('event-request','message',{conversationId:'current',role:'user',content:request},NOW-8_000);
 f.insert('event-pending','message',{conversationId:'current',role:'assistant',content:{summary:'What time should it end?'},completion:{status:'needs_input'},actionIntent:{status:'needs_input',request,pendingEvent:{...emptyEventState('Europe/London'),title:'Original meeting',date:'2026-10-22',startTime:'18:00',sourceMessageIds:['event-request']}}},NOW-7_000);
 f.enqueueModelDecision('prepare_calendar_booking',{contextMode:'continue_event',title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const reply=await ask('owner','Notes: "meeting room"',false,undefined,'current');
 assert.equal(reply.completion.status,'needs_input');
 const saved=await get('owner','message',reply.id);
 assert.equal(saved?.actionIntent?.pendingEvent?.title,'Original meeting');
 assert.equal(saved?.actionIntent?.pendingEvent?.description,'meeting room');
 assert.equal(f.actionCount(),0);
 assert.equal(f.inserted.length,0);
});

test('ask preserves quoted notes with contractions or location-like text as descriptions only',async t=>{
 const f=fixture(t);await f.connect();
 const previous=environment.MODEL_FIRST_ROUTER;delete environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 const {emptyEventState}=await import('../lib/oron/calendar-event-state.ts');
 for(const [label,message,description] of [
  ['contraction','Notes: ‘don’t forget Friday’','don’t forget Friday'],
  ['location-like',`Notes: "location: 'Bath'"`,`location: 'Bath'`],
 ] as const){
  const conversationId='quoted-note-'+label, title='Original '+label;
  f.insert(conversationId,'conversation',{title,preview:'',messageCount:0});
  f.insert('request-'+label,'message',{conversationId,role:'user',content:'Schedule the original meeting'},NOW-8_000);
  f.insert('pending-'+label,'message',{conversationId,role:'assistant',content:{summary:'What time should it end?'},completion:{status:'needs_input'},actionIntent:{status:'needs_input',request:'Schedule the original meeting',pendingEvent:{...emptyEventState('Europe/London'),title,date:'2026-10-22',startTime:'18:00',sourceMessageIds:['request-'+label]}}},NOW-7_000);
  f.enqueueModelDecision('prepare_calendar_booking',{contextMode:'continue_event',title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
  const reply=await ask('owner',message,false,undefined,conversationId);
  const saved=await get('owner','message',reply.id);
  assert.equal(reply.completion.status,'needs_input',label);
  assert.equal(saved?.actionIntent?.pendingEvent?.title,title,label);
  assert.equal(saved?.actionIntent?.pendingEvent?.description,description,label);
  assert.equal(saved?.actionIntent?.pendingEvent?.location,null,label);
  assert.equal(saved?.actionIntent?.pendingEvent?.date,'2026-10-22',label);
  assert.equal(saved?.actionIntent?.pendingEvent?.startTime,'18:00',label);
 }
 assert.equal(f.actionCount(),0);assert.equal(f.inserted.length,0);
});

test('a quoted correction reaches Calendar availability and review with only its description changed',async t=>{
 const f=fixture(t);await f.connect();
 const previous=environment.MODEL_FIRST_ROUTER;delete environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 const {emptyEventState}=await import('../lib/oron/calendar-event-state.ts');
 f.insert('quoted-review','conversation',{title:'Calendar correction',preview:'',messageCount:0});
 f.insert('quoted-review-request','message',{conversationId:'quoted-review',role:'user',content:'Schedule the original meeting'},NOW-8_000);
 f.insert('quoted-review-pending','message',{conversationId:'quoted-review',role:'assistant',content:{summary:'Any final corrections?'},completion:{status:'needs_input'},actionIntent:{status:'needs_input',request:'Schedule the original meeting',pendingEvent:{...emptyEventState('Europe/London'),title:'Original meeting',date:'2026-10-22',startTime:'18:00',endTime:'19:00',sourceMessageIds:['quoted-review-request']}}},NOW-7_000);
 f.enqueueModelDecision('prepare_calendar_booking',{contextMode:'continue_event',title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const result=await ask('owner','Notes: ‘don’t forget Friday’',false,undefined,'quoted-review');
 assert.equal(result.completion.status,'approval_required');assert.equal(result.actionIds.length,1);
 const action=await ownerActions().get('owner',result.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');
 if(action.payload.kind!=='calendar')throw new Error('Expected Calendar draft');
 assert.equal(action.payload.title,'Original meeting');
 assert.equal(action.payload.description,'don’t forget Friday');
 assert.equal(action.payload.location,'');
 assert.equal(Date.parse(action.payload.start),Date.parse('2026-10-22T18:00:00+01:00'));
 assert.equal(Date.parse(action.payload.end),Date.parse('2026-10-22T19:00:00+01:00'));
 assert.ok(f.requests.some(request=>request.url.hostname==='www.googleapis.com'&&request.method==='GET'),'availability was checked');
 assert.equal(f.inserted.length,0,'review is not a Calendar write');
});

test('signed Telegram isolates a public detour and preserves a question-shaped literal title through approval',async t=>{
 const f=fixture(t);
 await f.connect({telegram:true});
 const old={mode:environment.MODEL_FIRST_ROUTER,secret:environment.TELEGRAM_WEBHOOK_SECRET};
 environment.MODEL_FIRST_ROUTER='true';
 environment.TELEGRAM_WEBHOOK_SECRET='pending-calendar-fixture-key';
 t.after(()=>{environment.MODEL_FIRST_ROUTER=old.mode;environment.TELEGRAM_WEBHOOK_SECRET=old.secret;});
 const {db}=await import('../lib/oron/store.ts');
 const {conversationStore}=await import('../lib/oron/conversations.ts');
 const {emptyEventState}=await import('../lib/oron/calendar-event-state.ts');
 const {webhookRequest}=await import('../lib/oron/telegram.ts');
 const conversation=await conversationStore(db()).defaultConversation('owner');
 const note='PrivateCalendarNote';
 const request='Schedule a 30 minute event on 28 October at 11 pm. Notes: '+note;
 f.insert('pending-event-user','message',{conversationId:conversation.id,role:'user',content:request},NOW-8_000);
 f.insert('pending-event-assistant','message',{conversationId:conversation.id,role:'assistant',content:{summary:'What should I call it?'},completion:{status:'needs_input'},
  actionIntent:{status:'needs_input',request,pendingEvent:{...emptyEventState('Europe/London'),date:'2026-10-28',startTime:'23:00',durationMinutes:30,description:note,sourceMessageIds:['pending-event-user']}}},NOW-7_000);
 const fixtureFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const body=typeof init?.body==='string'?JSON.parse(init.body):null;
  if(new URL(String(input)).hostname==='api.openai.com'&&body?.text?.format?.name==='oron_reply'){
   assert.doesNotMatch(JSON.stringify(body.input),/PrivateCalendarNote|2026-10-28|23:00/);
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'Here’s the Tokyo weather',sections:[],sources:[],followUp:null,calendarLocationCandidate:null})}]}]});
  }
  return fixtureFetch(input,init);
 };
 const from={id:9001,is_bot:false},chat={id:7001,type:'private'};
 const deliver=async(update:Data)=>{
  const work:Promise<unknown>[]=[];
  const response=await webhookRequest(new Request('https://oron.example/api/telegram/webhook',{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':environment.TELEGRAM_WEBHOOK_SECRET},body:JSON.stringify(update)}),{waitUntil(promise){work.push(promise);}});
  await Promise.all(work);
  assert.equal(response.status,200,await response.text());
 };
 const send=(id:number,text:string)=>deliver({update_id:id,message:{message_id:id,from,chat,text}});
 f.enqueueModelDecision('search_public_web',{query:'Tokyo weather today '+note+' 23:00'});
 await send(810,'Tokyo weather today please');
 assert.equal(f.routingRequests.length,1,'a separate read uses the first model selection');
 assert.ok(f.telegram.sent.some(entry=>entry.text.includes('Tokyo weather')),JSON.stringify(f.telegram.sent));
 const web=f.requests.filter(item=>(item.body as Data|null)?.tools?.some((tool:Data)=>tool.type==='web_search'));
 assert.equal(web.length,1);
 assert.match(JSON.stringify(web[0].body),/Tokyo weather today/);
 assert.doesNotMatch(JSON.stringify(web[0].body),/PrivateCalendarNote|2026-10-28|23:00/);
 assert.equal(f.actionCount(),0);
 f.enqueueModelDecision('search_public_web',{query:'Tokyo forecast tmr'});
 await send(811,'Tokyo forecast tmr. Keep '+note+' out of this search.');
 const researchBodies=f.requests.filter(item=>(item.body as Data|null)?.tools?.some((tool:Data)=>tool.type==='web_search'));
 assert.equal(researchBodies.length,2);
 assert.match(JSON.stringify(researchBodies[1].body),/Tokyo forecast tmr/);
 assert.doesNotMatch(JSON.stringify(researchBodies[1].body),/PrivateCalendarNote|2026-10-28|23:00/);
 const title='What Should We Do Next?';
 f.enqueueModelDecision('prepare_calendar_booking',{contextMode:'continue_event',title:title.toLowerCase(),request:title,date:'2026-10-29',startTime:'16:00',endTime:'22:00',durationMinutes:90,location:'Made-up venue'});
 await send(812,title);
 assert.equal(f.routingRequests.length,3);
 assert.equal(JSON.parse(f.routingRequests[2].input).activeCalendarEvent.knownFields.startTime,'23:00');
 const [action]=(await ownerActions().list('owner'));
 assert.ok(action,JSON.stringify(f.telegram.sent));
 assert.deepEqual(calendarPayload(action.payload),{kind:'calendar',calendarId:'primary',title,start:'2026-10-28T23:00:00.000Z',end:'2026-10-28T23:30:00.000Z',timeZone:'Europe/London',description:note,location:''});
 assert.equal(f.inserted.length,0);
 assert.equal(f.telegram.buttons.length,1);
 const button=f.telegram.buttons[0];
 const approval={update_id:813,callback_query:{id:'title-review-approval',data:button.callback_data,from,message:{message_id:button.message_id,chat}}};
 await deliver(approval);
 await deliver(approval);
 assert.equal(f.inserted.length,1);
 assert.equal((await ownerActions().get('owner',action.id)).receipt?.verified,true);
 assert.equal(f.telegram.sent.at(-1)?.text,'Booked');
});


for(const routedTitle of [null,'Wrong model title'])test(`model-routed end-time follow-up keeps the title when the router returns ${routedTitle??'no title'}`,async t=>{
 const f=fixture(t);await f.connect();const priorMode=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=priorMode;});delete environment.MODEL_FIRST_ROUTER;
 f.insert('current','conversation',{title:'Dinner',preview:'',messageCount:0});
 const title='Oron QA Dinner Test';
 f.enqueueModelDecision('prepare_calendar_booking',{request:'Schedule event "Oron QA Dinner Test" for 11pm on 2026-10-28',title,date:'2026-10-28',startTime:'23:00',endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const started=await ask('owner',`Schedule event "${title}" for 11pm on 2026-10-28`,false,undefined,'current');
 assert.equal(started.reply.summary,'For a one-hour event, reply “12am” (ending the following day), or give another end time');
 const pending=await get('owner','message',started.id);
 assert.equal(pending!.actionIntent.pendingCalendarAction.title,title);
 f.enqueueModelDecision('prepare_calendar_booking',{request:'12am',title:routedTitle,date:null,startTime:null,endTime:'00:00',durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const completed=await ask('owner','12am',false,undefined,'current');
 assert.equal(f.modelCalls(),2,'the follow-up also starts with a required model tool call');
 assert.equal(completed.completion.status,'approval_required');
 const action=await ownerActions().get('owner',completed.actionIds[0]);
 const payload=calendarPayload(action.payload);
 assert.equal(payload.title,title,'the persisted title survives the time-only owner reply');
 assert.equal(payload.start,'2026-10-28T23:00:00.000Z');
 assert.equal(payload.end,'2026-10-29T00:00:00.000Z');
 assert.equal(action.status,'draft');assert.equal(f.inserted.length,0,'the model-selected booking tool still stops at owner review');
 assert.ok(JSON.stringify(f.routingRequests[1].input).includes(title),'the model receives the title in the pending booking context');
});

test('a quoted start-only Calendar draft waits for its exact renamed midnight follow-up',async t=>{
 const f=fixture(t);await f.connect();const old=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=old;});delete environment.MODEL_FIRST_ROUTER;
 f.insert('current','conversation',{title:'Calendar draft',preview:'',messageCount:0});
 const first='Prepare a separate Calendar draft called “Oron Route QA” for 17th Dec 2026 at 11pm. Keep location and notes blank.';
 f.enqueueModelDecision('prepare_calendar_booking',{request:first,contextMode:'new_event',title:'Oron Route QA',date:'2026-12-17',startTime:'23:00',endTime:'00:00',durationMinutes:60});
 const started=await ask('owner',first,false,undefined,'current');
 assert.match(started.reply.summary,/reply “12am”/);
 assert.equal(f.actionCount(),0,'the guessed end must stay out of the draft');
 const followUp='12am, call it “Another Event”';
 f.enqueueModelDecision('prepare_calendar_booking',{request:followUp,contextMode:'new_event',title:'Wrong model title',startTime:'00:00'});
 const completed=await ask('owner',followUp,false,undefined,'current');
 assert.equal(completed.completion.status,'approval_required',JSON.stringify(completed.reply));
 const draft=await ownerActions().get('owner',completed.actionIds[0]);
 assert.deepEqual(calendarPayload(draft.payload),{kind:'calendar',calendarId:'primary',title:'Another Event',start:'2026-12-17T23:00:00.000Z',end:'2026-12-18T00:00:00.000Z',timeZone:'Europe/London',description:'',location:''});
 assert.equal(f.actionCount(),1);assert.equal(f.inserted.length,0);
});

test('a typed name and end correction revises the same shown draft after a model retry',async t=>{
 const f=fixture(t);await f.connect();const old=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=old;});delete environment.MODEL_FIRST_ROUTER;
 f.insert('current','conversation',{title:'Calendar draft',preview:'',messageCount:0});
 const first='Make a separate Calendar draft only: 17 December 2026 from 23:00 to 00:00 London time, titled “Oron Route QA”. Leave location and notes blank.';
 f.enqueueModelDecision('prepare_calendar_booking',{request:first,contextMode:'new_event',title:'Oron Route QA',date:'2026-12-17',startTime:'23:00',endTime:'00:00'});
 const prepared=await ask('owner',first,false,undefined,'current');
 assert.equal(prepared.completion.status,'approval_required',JSON.stringify(prepared.reply));
 const id=prepared.actionIds[0];
 const before=await ownerActions().get('owner',id);
 const followUp='12am, call it Oron Midnight QA';
 f.enqueueModelDecision('amend_calendar_draft',{actionId:'another-draft'});
 const retry=await ask('owner',followUp,false,undefined,'current');
 assert.equal(retry.route.reason,'calendar_draft_amendment_retry',JSON.stringify(retry.reply));
 assert.deepEqual((await ownerActions().get('owner',id)).payload,before.payload);
 f.enqueueModelDecision('amend_calendar_draft',{});
 const revised=await ask('owner',followUp,false,undefined,'current');
 assert.deepEqual(revised.actionIds,[id]);
 assert.equal(revised.completion.status,'approval_required');
 const after=await ownerActions().get('owner',id);
 assert.equal(after.status,'draft');assert.equal(after.revision,before.revision+1);
 assert.deepEqual(after.payload,{...before.payload,title:'Oron Midnight QA'});
 const selectable=f.routingRequests.at(-1)!.tools.map((tool:Data)=>tool.name);
 assert.deepEqual(selectable.sort(),['amend_calendar_draft','clarify_request']);
 const modelInput=JSON.parse(f.routingRequests.at(-1)!.input);
 assert.deepEqual(modelInput,{message:followUp,recentTurns:[],attachments:[],activeCalendarDraft:{reviewStatus:'unapproved'}});
 assert.match(f.routingRequests.at(-1)!.instructions,/already matched the current unapproved Calendar draft/);
 assert.doesNotMatch(JSON.stringify(modelInput),/Oron Route QA|2026-12-17/);
 assert.equal(f.actionCount(),1);assert.equal(f.inserted.length,0);
 f.busy.push({start:'2026-12-18T00:30:00.000Z',end:'2026-12-18T01:00:00.000Z'});
 f.enqueueModelDecision('amend_calendar_draft',{});
 const conflict=await ask('owner','1am, call it Oron Too Late',false,undefined,'current');
 assert.match(conflict.reply.summary,/overlaps something in your calendar/);
 assert.equal((await ownerActions().get('owner',id)).revision,after.revision);
 f.enqueueModelDecision('reply_directly',{reply:'anytime'});
 await ask('owner','Thanks',false,undefined,'current');
 f.enqueueModelDecision('cancel_action',{request:'Cancel the most recent draft'});
 const wrong=await ask('owner','Cancel the Oron Route QA Calendar draft.',false,undefined,'current');
 assert.match(wrong.reply.summary,/couldn’t find an open Calendar draft with that title/);
 assert.equal((await ownerActions().get('owner',id)).status,'draft','a stale title cannot cancel the revised action');
 f.enqueueModelDecision('cancel_action',{request:'Cancel a different draft'});
 const cancelled=await ask('owner','Cancel the Oron Midnight QA Calendar draft.',false,undefined,'current');
 assert.match(cancelled.reply.summary,/cancelled/);
 assert.deepEqual(cancelled.actionIds,[id]);
 assert.equal((await ownerActions().get('owner',id)).status,'cancelled');
 assert.deepEqual(f.routingRequests.at(-1)!.tools.map((tool:Data)=>tool.name).sort(),['cancel_action','clarify_request']);
 assert.equal(f.inserted.length,0);
});

test('a new named late-night booking cannot inherit a prior dinner title or venue through clarification',async t=>{
 const f=fixture(t);await f.connect();const priorMode=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=priorMode;});delete environment.MODEL_FIRST_ROUTER;
 const oldRequest='Change my dinner time with Kassandra to 5:30pm and keep the Yakiniku location';
 f.insert('current','conversation',{title:'Conversation',preview:'',messageCount:0},NOW-5*60_000);
 f.insert('old-user','message',{conversationId:'current',role:'user',content:oldRequest},NOW-4*60_000);
 f.insert('old-assistant','message',{conversationId:'current',role:'assistant',content:{summary:'Draft ready for review.'},completion:{status:'approval_required'},actionIntent:{request:oldRequest,status:'drafted',actionId:'old-draft'},actionIds:['old-draft'],booking:{pending:true,request:oldRequest,slot:null,options:[],title:'Bede <> Kassandra',location:'Yakiniku London',description:'',omitted:[],missing:'time'}},NOW-3*60_000);

 const title='Oron Router Smoke Test — cancel me';
 const first=`Schedule event "${title}" for 11pm tomorrow`;
 f.enqueueModelDecision('prepare_calendar_booking',{request:first,contextMode:'new_event',title,date:'2026-10-21',startTime:'23:00',endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const clarification=await ask('owner',first,false,undefined,'current');
 assert.equal(clarification.reply.summary,'For a one-hour event, reply “12am” (ending the following day), or give another end time');
 assert.doesNotMatch(clarification.reply.summary,/Kassandra|Yakiniku|replace/i);
 const pending=await get('owner','message',clarification.id);
 assert.equal(pending!.actionIntent.pendingCalendarAction.title,title);
 assert.equal(pending!.actionIntent.pendingCalendarAction.location,'');

 const finish=`Make it a separate test draft only: “${title}”, Fri 23 Oct, 11pm to 12am Saturday 24 Oct London time. No location or description.`;
 // Even if a model accidentally echoes stale context, the downstream executor
 // must take a new event's fields from the current human message only.
 f.enqueueModelDecision('prepare_calendar_booking',{request:'Schedule event "Bede <> Kassandra" Friday 22 Oct at 5:30pm at Yakiniku London',contextMode:'new_event',title:'Bede <> Kassandra',date:'2026-10-22',startTime:'17:30',endTime:'19:00',durationMinutes:90,location:'Yakiniku London',description:'old notes',venueSearchQuery:null});
 const drafted=await ask('owner',finish,false,undefined,'current');
 assert.equal(f.modelCalls(),2,'both messages are model-routed before calendar workflow handling');
 assert.equal(drafted.completion.status,'approval_required');
 assert.equal(drafted.reply.summary,'Draft’s ready. Have a look, then tap Approve & run when you’re good');
 assert.deepEqual(drafted.actionIds.length,1);
 const action=await ownerActions().get('owner',drafted.actionIds[0]);
 const payload=calendarPayload(action.payload);
 assert.equal(payload.title,title);
 assert.equal(payload.start,'2026-10-23T22:00:00.000Z');
 assert.equal(payload.end,'2026-10-23T23:00:00.000Z');
 assert.equal(payload.location,'');
 assert.equal(payload.description,'');
 assert.equal(action.status,'draft');
 assert.equal(f.inserted.length,0,'the regression only prepares a draft; it never writes to Calendar');
});

test('a booking follow-up with no typed end time does not fall back to parsing raw user text',async t=>{
 const f=fixture(t);await f.connect();const priorMode=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=priorMode;});delete environment.MODEL_FIRST_ROUTER;
 f.insert('current','conversation',{title:'Dinner',preview:'',messageCount:0});
 const title='Oron QA Typed End Time';
 f.enqueueModelDecision('prepare_calendar_booking',{request:`Schedule event "${title}" for 11pm on 2026-10-28`,title,date:'2026-10-28',startTime:'23:00',endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const started=await ask('owner',`Schedule event "${title}" for 11pm on 2026-10-28`,false,undefined,'current');
 assert.equal(started.reply.summary,'For a one-hour event, reply “12am” (ending the following day), or give another end time');
 f.enqueueModelDecision('prepare_calendar_booking',{request:'12am',title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,venueSearchQuery:null});
 const followup=await ask('owner','12am',false,undefined,'current');
 assert.equal(followup.reply.summary,'For a one-hour event, reply “12am” (ending the following day), or give another end time');
 assert.equal(followup.completion.status,'needs_input');
 assert.equal(f.actionCount(),0,'without a typed endTime the executor keeps the pending title and creates no draft');
 const pending=await get('owner','message',followup.id);
 assert.equal(pending!.actionIntent.pendingCalendarAction.title,title);
});

test('Thu busy → Fri free → "book that slot" yields one Fri 19:00–20:30 draft with blank optional fields, no guests and zero model requests',async t=>{
 const f=fixture(t);await f.connect();
 f.busy.push({start:THU_7PM,end:'2026-10-22T19:30:00.000Z'});
 const thursday=await ask('owner','Am I free for dinner Thursday at 7pm?');
 assert.match(thursday.reply.summary,/^Thu 22 Oct 7 pm–8:30 pm is taken\./);
 const friday=await ask('owner','How about friday',false,undefined,thursday.conversation.id);
 assert.match(friday.reply.summary,/^Yep, Fri 23 Oct 7 pm–8:30 pm is free \(London time\)$/);
 const fridayMessage=await get('owner','message',friday.id);
 assert.deepEqual(fridayMessage!.availability.offered,[{start:Date.parse(FRI_7PM),end:Date.parse(FRI_7PM)+90*60_000}]);

 const booked=await ask('owner',BOOK_IT,false,undefined,thursday.conversation.id);
 assert.equal(booked.model,'deterministic');assert.equal(booked.route.reason,'calendar_booking_handoff');
 assert.equal(f.modelCalls(),0,'no model request');
 assert.equal(booked.actionIds.length,1);assert.equal(f.actionCount(),1);
 const action=await ownerActions().get('owner',booked.actionIds[0]);
 assert.equal(action.status,'draft');
 assert.deepEqual(action.payload,expectedDraft);
 assert.ok(!('attendees' in action.payload)&&!('guests' in action.payload),'no guests are ever inferred');
 assert.equal(action.conversationId,thursday.conversation.id);
 assert.deepEqual((action as unknown as Data).contextMessageRefs,[{id:friday.id,conversationId:thursday.conversation.id}],'the checked availability turn is lineage');
 assert.equal(booked.completion.status,'approval_required');
 assert.equal(booked.reply.summary,'Draft’s ready. Have a look, then tap Approve & run when you’re good');
 assert.deepEqual((await get('owner','message',booked.id))!.booking.omitted,['location','description']);
 assert.doesNotMatch(booked.reply.summary,/exact destination|Nothing has been changed externally|one detail/i);
 const rendered=renderTelegramReply(booked.reply);
 assert.doesNotMatch(rendered.text,/\bSources\b/);
 assert.equal(f.inserted.length,0,'nothing is written before Approve & run');

 // Declining the optional details again is acknowledged, never re-asked, and creates no second draft.
 const declined=await ask('owner','No location no action details',false,undefined,thursday.conversation.id);
 assert.equal(f.modelCalls(),0);
 assert.match(declined.reply.summary,/location and notes stay blank/);
 assert.deepEqual(declined.actionIds,booked.actionIds);assert.equal(f.actionCount(),1);
 assert.doesNotMatch(declined.reply.summary,/\?/);
});

test('legacy v88 fixedStart metadata plus two generic needs_input replies still recover into the exact Friday draft',async t=>{
 const f=fixture(t);await f.connect();
 f.insert('conversation','conversation',{title:'Dinner',messageCount:6});
 const legacyIntent={kind:'dinner',durationMinutes:90,dayStart:'18:00',dayEnd:'22:00',scope:{label:'on Fri 23 Oct',startDate:'2026-10-23',endDate:'2026-10-23'},calendars:['primary'],fixedStart:'19:00'};
 const generic=JSON.stringify({summary:'I need one detail before preparing this action. Nothing has been changed externally.',followUp:'Please provide the exact destination and complete action details so I can prepare it for review.'});
 let at=NOW-600_000;const step=()=>at+=10_000;
 f.insert('u1','message',{conversationId:'conversation',role:'user',content:'Am I free for dinner Thursday at 7pm?'},step());
 f.insert('a1','message',{conversationId:'conversation',role:'assistant',content:JSON.stringify({summary:'No, Thu 22 Oct 7 pm–8:30 pm overlaps something on your calendar.'}),availability:{...legacyIntent,scope:{label:'on Thu 22 Oct',startDate:'2026-10-22',endDate:'2026-10-22'}},completion:{status:'evidence_ready'}},step());
 f.insert('u2','message',{conversationId:'conversation',role:'user',content:'How about friday'},step());
 f.insert('a2','message',{conversationId:'conversation',role:'assistant',content:JSON.stringify({summary:'Yes, Fri 23 Oct 7 pm–8:30 pm is free on your calendar.'}),availability:legacyIntent,completion:{status:'evidence_ready'}},step());
 f.insert('u3','message',{conversationId:'conversation',role:'user',content:BOOK_IT},step());
 f.insert('a3','message',{conversationId:'conversation',role:'assistant',content:generic,actionIntent:{request:BOOK_IT,status:'needs_input'},completion:{status:'needs_input'}},step());
 f.insert('u4','message',{conversationId:'conversation',role:'user',content:'No location no action details'},step());
 f.insert('a4','message',{conversationId:'conversation',role:'assistant',content:generic,actionIntent:{request:BOOK_IT+'\nNo location no action details',status:'needs_input'},completion:{status:'needs_input'}},step());

 const booked=await ask('owner',BOOK_IT,false,undefined,'conversation');
 assert.equal(booked.route.reason,'calendar_booking_handoff');assert.equal(f.modelCalls(),0);
 assert.equal(f.actionCount(),1);
 const action=await ownerActions().get('owner',booked.actionIds[0]);
 assert.deepEqual(action.payload,expectedDraft);
 assert.deepEqual((action as unknown as Data).contextMessageRefs,[{id:'a2',conversationId:'conversation'}]);
 assert.ok(f.requests.some(item=>item.method==='GET'&&item.url.pathname.endsWith('/calendars/primary/events')),'availability is re-read before drafting');
});

test('an old incomplete exact check cannot revive its fixed time or an earlier offer',async t=>{
 const f=fixture(t);await f.connect();
 f.insert('conversation','conversation',{title:'Dinner',messageCount:4});
 const thursday={label:'on Thu 22 Oct',startDate:'2026-10-22',endDate:'2026-10-22'};
 const friday={label:'on Fri 23 Oct',startDate:'2026-10-23',endDate:'2026-10-23'};
 const legacy={kind:'dinner',durationMinutes:90,dayStart:'18:00',dayEnd:'22:00',calendars:['primary'],fixedStart:'19:00'};
 const earlierStart=Date.parse(THU_7PM);
 f.insert('earlier-question','message',{conversationId:'conversation',role:'user',content:'Am I free for dinner Thursday at 7pm?'},NOW-600_000);
 f.insert('earlier-answer','message',{conversationId:'conversation',role:'assistant',content:{summary:'Thursday is free'},availability:{...legacy,scope:thursday,checkedAt:NOW-590_000,offered:[{start:earlierStart,end:earlierStart+90*60_000}]},completion:{status:'evidence_ready'}},NOW-590_000);
 f.insert('latest-question','message',{conversationId:'conversation',role:'user',content:'How about Friday at 7pm?'},NOW-580_000);
 f.insert('latest-answer','message',{conversationId:'conversation',role:'assistant',content:{summary:'I couldn’t check your calendar'},availability:{...legacy,scope:friday},completion:{status:'incomplete'}},NOW-570_000);

 const result=await ask('owner',BOOK_IT,false,undefined,'conversation');
 assert.equal(result.route.reason,'calendar_booking_handoff');
 assert.equal(result.completion.status,'needs_input');
 assert.deepEqual(result.actionIds,[]);
 assert.equal(f.actionCount(),0);
 assert.deepEqual(f.inserted,[]);
 assert.deepEqual(f.requests,[]);
 const saved=await get('owner','message',result.id);
 assert.deepEqual(saved?.booking?.options,[]);
 assert.equal(saved?.booking?.availabilityMessageId,'latest-answer');
});

test('an overlap that appears after the check stops the draft truthfully and offers alternatives; choosing one drafts that exact interval',async t=>{
 const f=fixture(t);await f.connect();
 const friday=await ask('owner','Am I free for dinner Friday at 7pm?');
 assert.match(friday.reply.summary,/^Yep, Fri 23 Oct 7 pm–8:30 pm is free/);
 f.busy.push({start:'2026-10-23T18:30:00.000Z',end:'2026-10-23T19:00:00.000Z'});
 const blocked=await ask('owner',BOOK_IT,false,undefined,friday.conversation.id);
 assert.equal(f.modelCalls(),0);assert.equal(f.actionCount(),0,'no draft for an interval that is no longer free');
 assert.equal(blocked.reply.summary,'That time’s taken. Fri 23 Oct 6 pm–7:30 pm or Fri 23 Oct 8 pm–10 pm works instead');
 assert.equal(blocked.completion.status,'needs_input');
 const chosen=await ask('owner','the second one',false,undefined,friday.conversation.id);
 assert.equal(f.modelCalls(),0);assert.equal(f.actionCount(),1);
 const action=await ownerActions().get('owner',chosen.actionIds[0]);
 assert.deepEqual(action.payload,{...expectedDraft,start:'2026-10-23T19:00:00.000Z',end:'2026-10-23T20:30:00.000Z'});
});

test('several offered slots ask one targeted choice; ordinal and weekday answers select exactly one',async t=>{
 const f=fixture(t);await f.connect();
 const week=await ask('owner','What\'s a free time I can slot a dinner this week');
 assert.match(week.reply.summary,/^Tue 20 Oct 6 pm–7:30 pm works for dinner \(London time\)\. Wed 21 Oct 6 pm–7:30 pm or Thu 22 Oct 6 pm–7:30 pm also works$/);
 const asked=await ask('owner','Book that slot as "Team dinner"',false,undefined,week.conversation.id);
 assert.equal(f.modelCalls(),0);assert.equal(f.actionCount(),0);
 assert.equal(asked.reply.summary,'Which one: Tue 20 Oct 6 pm–10 pm, or Wed 21 Oct 6 pm–10 pm, or Thu 22 Oct 6 pm–10 pm?');
 const chosen=await ask('owner','Thursday',false,undefined,week.conversation.id);
 assert.equal(f.modelCalls(),0);assert.equal(f.actionCount(),1);
 const action=await ownerActions().get('owner',chosen.actionIds[0]);
 assert.equal(action.payload.kind,'calendar');
 assert.deepEqual([action.payload.title,action.payload.start,action.payload.end],['Team dinner','2026-10-22T17:00:00.000Z','2026-10-22T18:30:00.000Z']);
});

test('without availability context a clear "book dinner Friday 7" drafts with the stated 90-minute default, and a missing time asks only for timing',async t=>{
 const f=fixture(t);await f.connect();
 const drafted=await ask('owner','Book dinner Friday 7');
 assert.equal(drafted.route.reason,'calendar_booking_handoff');assert.equal(f.modelCalls(),0);
 const action=await ownerActions().get('owner',drafted.actionIds[0]);
 assert.deepEqual(action.payload,{...expectedDraft,title:'Dinner'});
 assert.equal(drafted.reply.summary,'Draft’s ready. Have a look, then tap Approve & run when you’re good');
 const vague=await ask('owner','Book a dinner',false,undefined,drafted.conversation.id);
 assert.equal(f.modelCalls(),0);assert.equal(f.actionCount(),1);
 assert.equal(vague.reply.summary,'Which day and time for the dinner?');
});

test('a failed re-read never becomes availability: no draft, honest reply, zero model requests',async t=>{
 const f=fixture(t);await f.connect();
 const friday=await ask('owner','Am I free for dinner Friday at 7pm?');
 const original=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{const url=new URL(String(input));if(url.hostname==='www.googleapis.com'&&(init?.method||'GET')==='GET')return new Response('{}',{status:500});return original(input,init);};
 const blocked=await ask('owner',BOOK_IT,false,undefined,friday.conversation.id);
 assert.equal(f.actionCount(),0);assert.equal(f.modelCalls(),0);
 assert.equal(blocked.reply.summary,'I couldn’t recheck that time, so I haven’t made a draft. Try again in a bit?');
 assert.equal(blocked.completion.status,'incomplete');
});

test('approval executes exactly once with the approved payload and verified read-back; a repeated approval does not insert again',async t=>{
 const f=fixture(t);await f.connect();
 const friday=await ask('owner','Am I free for dinner Friday at 7pm?');
 const booked=await ask('owner',BOOK_IT,false,undefined,friday.conversation.id);
 const actions=ownerActions();
 const draft=await actions.get('owner',booked.actionIds[0]);
 const inspected=await actions.inspect('owner',draft.id,draft.revision);
 assert.equal(f.inserted.length,0,'inspection writes nothing');
 const approved=await actions.approve('owner',draft.id,inspected.revision);
 assert.equal(approved.status,'approved');assert.equal(f.inserted.length,0,'approval alone writes nothing');
 const done=await actions.execute('owner',draft.id,approved.revision);
 assert.equal(done.status,'succeeded');assert.equal(done.receipt?.verified,true);assert.match(String(done.receipt?.externalId),/^a[a-v0-9]{40}$/);
 assert.equal(f.inserted.length,1);
 const sent=f.inserted[0] as Data;
 assert.equal(sent.summary,'Bede <> Kassandra');assert.deepEqual(sent.start,{dateTime:'2026-10-23T18:00:00.000Z',timeZone:'Europe/London'});assert.deepEqual(sent.end,{dateTime:'2026-10-23T19:30:00.000Z',timeZone:'Europe/London'});
 assert.ok(!sent.attendees,'no guests');assert.ok(!sent.location,'blank location');assert.ok(!sent.description,'blank description');
 await assert.rejects(actions.execute('owner',draft.id,approved.revision));
 await assert.rejects(actions.approve('owner',draft.id,approved.revision));
 assert.equal(f.inserted.length,1,'a repeated approval or execution never inserts again');
 const readbacks=f.requests.filter(item=>item.method==='GET'&&/\/calendars\/primary\/events\/a[a-v0-9]{40}$/.test(item.url.pathname));
 assert.equal(readbacks.length,1,'exactly one provider read-back of the created event');
 assert.equal(readbacks[0].url.pathname.split('/').pop(),sent.id);
});

test('write-time guard: an overlap that appears before Approve & run fails the attempt with zero inserts; cancellation inserts nothing; the guard follows an edited interval',async t=>{
 const f=fixture(t);await f.connect();
 const actions=ownerActions();
 const friday=await ask('owner','Am I free for dinner Friday at 7pm?');
 const booked=await ask('owner',BOOK_IT,false,undefined,friday.conversation.id);
 const draft=await actions.get('owner',booked.actionIds[0]);
 assert.deepEqual((draft as unknown as Data).availabilityCheck,{calendars:['primary'],start:Date.parse(FRI_7PM),end:Date.parse(FRI_7PM)+90*60_000,checkedAt:NOW});
 f.busy.push({start:'2026-10-23T18:30:00.000Z',end:'2026-10-23T19:00:00.000Z'});
 const inspected=await actions.inspect('owner',draft.id,draft.revision);
 const approved=await actions.approve('owner',draft.id,inspected.revision);
 const outcome=await actions.execute('owner',draft.id,approved.revision);
 assert.equal(outcome.status,'failed');assert.match(String(outcome.error),/^Fri 2026-10-23 19:00–20:30 \(Europe\/London\) is no longer free on your calendar, so this event was not added\./);
 assert.equal(f.inserted.length,0,'zero Calendar inserts for a conflicting interval');
 await assert.rejects(actions.execute('owner',draft.id,outcome.revision));
 assert.equal(f.inserted.length,0);

 // A second draft (new turn after the failure) can be cancelled; cancellation never inserts.
 f.busy.length=0;
 const again=await ask('owner','Book Friday at 7pm as "Bede <> Kassandra", no location, no notes',false,undefined,friday.conversation.id);
 assert.equal(f.actionCount(),2);
 const second=await actions.get('owner',again.actionIds[0]);
 assert.notEqual(second.id,draft.id);
 const cancelled=await actions.cancel('owner',second.id);
 assert.equal(cancelled.status,'cancelled');
 await assert.rejects(actions.execute('owner',second.id,cancelled.revision));
 assert.equal(f.inserted.length,0,'cancellation inserts nothing');

 // Editing a draft moves the guard to the edited interval: free there means the write proceeds even if the old interval is now busy.
 const third=await ask('owner','Book Friday at 7pm as "Bede <> Kassandra", no location, no notes',false,undefined,friday.conversation.id);
 const record=await actions.get('owner',third.actionIds[0]);
 const edited=await actions.edit('owner',record.id,record.revision,{...record.payload,start:'2026-10-23T20:00:00.000Z',end:'2026-10-23T21:30:00.000Z'});
 f.busy.push({start:'2026-10-23T18:30:00.000Z',end:'2026-10-23T19:00:00.000Z'});
 const inspectedEdit=await actions.inspect('owner',edited.id,edited.revision);
 const approvedEdit=await actions.approve('owner',edited.id,inspectedEdit.revision);
 const done=await actions.execute('owner',edited.id,approvedEdit.revision);
 assert.equal(done.status,'succeeded');assert.equal(f.inserted.length,1);
 assert.deepEqual((f.inserted[0] as Data).start,{dateTime:'2026-10-23T20:00:00.000Z',timeZone:'Europe/London'});
 const guardReads=f.requests.filter(item=>item.method==='GET'&&item.url.pathname.endsWith('/calendars/primary/events')&&item.url.searchParams.get('timeMin')==='2026-10-23T20:00:00.000Z');
 assert.ok(guardReads.length>=1,'the write-time read covers the edited interval, not the draft-time one');

 // A guarded timed draft edited into an all-day event cannot be re-verified: fail closed, zero inserts, approval intact.
 const fourth=await ask('owner','Book Saturday at 7pm as "Bede <> Kassandra", no location, no notes',false,undefined,friday.conversation.id);
 const timed=await actions.get('owner',fourth.actionIds[0]);
 const allDay=await actions.edit('owner',timed.id,timed.revision,{kind:'calendar',calendarId:'primary',title:'Bede <> Kassandra',start:'2026-10-24',end:'2026-10-25',timeZone:'Europe/London',description:'',location:'',allDay:true});
 assert.ok((allDay as unknown as Data).availabilityCheck,'the guard stays attached through the edit');
 const inspectedAllDay=await actions.inspect('owner',allDay.id,allDay.revision);
 const approvedAllDay=await actions.approve('owner',allDay.id,inspectedAllDay.revision);
 await assert.rejects(actions.execute('owner',allDay.id,approvedAllDay.revision),/cannot be re-verified\. Nothing was added/);
 assert.equal((await actions.get('owner',allDay.id)).status,'approved','nothing was claimed or sent');
 assert.equal(f.inserted.length,1,'no insert for the all-day edit of a guarded draft');
});

test('an unguarded all-day calendar action is unaffected by the availability guard',async t=>{
 const f=fixture(t);await f.connect();
 const actions=ownerActions();
 f.insert('manual','conversation',{title:'Manual',messageCount:0});
 const plain=await actions.create('owner',{kind:'calendar',calendarId:'primary',title:'Offsite',start:'2026-10-24',end:'2026-10-25',timeZone:'Europe/London',description:'',location:'',allDay:true},{conversationId:'manual',sourceRevisions:[],memoryRevisions:[],wikiRevisions:[]});
 assert.equal((plain as unknown as Data).availabilityCheck,undefined);
 const inspected=await actions.inspect('owner',plain.id,plain.revision);
 const approved=await actions.approve('owner',plain.id,inspected.revision);
 const done=await actions.execute('owner',plain.id,approved.revision);
 assert.equal(done.status,'succeeded');assert.equal(f.inserted.length,1);
 assert.deepEqual((f.inserted[0] as Data).start,{date:'2026-10-24'});
});

test('Telegram review path: message → draft with Approve & run → one tap runs once with verified read-back; a repeated tap never inserts again',async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 const {handleUpdate,renderTelegramCalendarReview}=await import('../lib/oron/telegram.ts');
 const message=(update_id:number,text:string)=>({update_id,message:{message_id:update_id,text,date:Math.floor(NOW/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});
 await handleUpdate(message(1,'Am I free for dinner Friday at 7pm?'));
 assert.equal(f.telegram.sent.at(-1)!.text,'Yep, Fri 23 Oct 7 pm–8:30 pm is free (London time)');
 assert.doesNotMatch(f.telegram.sent.at(-1)!.text,/\bSources\b/);
 await handleUpdate(message(2,BOOK_IT));
 assert.equal(f.modelCalls(),0);assert.equal(f.actionCount(),1);assert.equal(f.inserted.length,0,'nothing is written before the tap');
 const reply=f.telegram.sent.find(item=>item.text.startsWith('Draft’s ready.'));
 assert.ok(reply);assert.doesNotMatch(reply.text,/\bSources\b/);
 const review=f.telegram.sent.find(item=>item.text.startsWith('Here’s the calendar draft:'));
 assert.ok(review,'the saved draft is shown for review in Telegram');
 // Current contract: concise local-time card for people; the exact payload and verified target are asserted on the stored draft the card renders.
 assert.equal(review.text,'Here’s the calendar draft:\n\n“Bede <> Kassandra”\nFri 23 Oct 2026, 7 pm–8:30 pm BST');
 assert.doesNotMatch(review.text,/Calendar ID|Verified account|Europe\/London|2026-10-23T|Location:|Description:|Note:/);
 const [draft]=await ownerActions().list('owner');
 assert.equal(draft.status,'draft');assert.equal(draft.payload.kind,'calendar');
 assert.equal(review.text,renderTelegramCalendarReview(draft.payload as Parameters<typeof renderTelegramCalendarReview>[0]),'the card is rendered from the exact stored payload');
 assert.equal(draft.payload.kind==='calendar'?draft.payload.calendarId:null,'primary');
 assert.equal(draft.payload.kind==='calendar'?draft.payload.start:null,'2026-10-23T18:00:00.000Z');assert.equal(draft.payload.kind==='calendar'?draft.payload.end:null,'2026-10-23T19:30:00.000Z');
 assert.equal(draft.payload.kind==='calendar'?draft.payload.timeZone:null,'Europe/London');
 assert.deepEqual([draft.target?.type,draft.target?.title],['account','owner@example.com'],'the verified target is bound before the card is offered');
 assert.deepEqual(f.telegram.buttons.map(button=>[button.message_id,button.label]),[[review.message_id,'Approve & run']]);
 const tap=(update_id:number)=>({update_id,callback_query:{id:'cb-'+update_id,data:f.telegram.buttons[0].callback_data,from:{id:9001,is_bot:false},message:{message_id:review.message_id,chat:{id:7001,type:'private'}}}});
 await handleUpdate(tap(3));
 assert.equal(f.inserted.length,1,'the tap executes exactly once');
 assert.equal(f.telegram.answers.at(-1),'Running once…');
 assert.equal(f.telegram.sent.at(-1)!.text,'Booked');
 const [action]=await ownerActions().list('owner');
 assert.equal(action.status,'succeeded');assert.equal(action.receipt?.verified,true);
 await handleUpdate(tap(4));
 assert.equal(f.inserted.length,1,'a repeated tap never inserts again');
 assert.match(f.telegram.answers.at(-1)!,/no longer available|already used|expired or changed/);
 assert.equal(f.modelCalls(),0);
 const beforeStatus=f.telegram.sent.length;
 await handleUpdate(message(5,'Have you added the Bede <> Kassandra dinner to my calendar?'));
 assert.deepEqual(f.telegram.sent.slice(beforeStatus).map(item=>item.text),['Booked'],'a completed action gets one short reply without a redundant review message');
 assert.equal(f.inserted.length,1,'asking for status never books it again');
});

const SECRET_LOCATION='SYNTHETIC-SECRET-LOCATION 12 Hidden Mews',SECRET_NOTES='SYNTHETIC-SECRET-NOTES door code 4417';
/** A real Calendar CREATE draft from the booking handoff, whose card now carries secret
 * location/notes and the exact source + memory lineage it was drafted under. */
async function secretBookingDraft(t:Context){
 const f=fixture(t);await f.connect();
 const availability=await ask('owner','Am I free for dinner Friday at 7pm?');
 const booked=await ask('owner',BOOK_IT,false,undefined,availability.conversation.id);
 assert.equal(booked.actionIds.length,1);const actionId=booked.actionIds[0];
 f.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').run('team-source','owner','source',JSON.stringify({provider:'calendar',status:'ready',revision:1,selection:{calendarId:'team@group.calendar.google.com'},title:'Team'}));
 f.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,100,100)').run('mem-1','owner','memory',JSON.stringify({title:'Preference',content:'Evening dinners',origin:'user',reviewed:true}));
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.payload.location',?,'$.payload.description',?,'$.sourceRevisions',json('[{\"id\":\"team-source\",\"revision\":1}]'),'$.memoryRevisions',json('[{\"id\":\"mem-1\",\"updatedAt\":100}]'),'$.memoryIds',json('[\"mem-1\"]')) WHERE id=?").run(SECRET_LOCATION,SECRET_NOTES,actionId);
 const count=(kind:string)=>(f.sqlite.prepare('SELECT COUNT(*) AS n FROM records WHERE kind=?').get(kind) as {n:number}).n;
 const dump=(kind:string)=>JSON.stringify(f.sqlite.prepare('SELECT data FROM records WHERE kind=?').all(kind));
 return {...f,conversationId:availability.conversation.id,actionId,count,dump};
}
const OMIT='No location no action details';

test('R14 payload healthy counterpart: an omission follow-up on a draft that still has fields quotes the saved field text under the action lineage',async t=>{
 const f=await secretBookingDraft(t);
 const reply=await ask('owner',OMIT,false,undefined,f.conversationId);
 assert.equal(reply.route.reason,'live_action_state','the payload-bearing control branch was reached');
 assert.deepEqual(reply.actionIds,[f.actionId]);
 assert.ok(reply.reply.summary.includes(`location “${SECRET_LOCATION}”`),'quotes the saved location');
 assert.ok(reply.reply.summary.includes(`notes “${SECRET_NOTES}”`),'quotes each field’s own saved value');
 const saved=await get('owner','message',reply.id);
 assert.deepEqual(saved!.sourceRevisions,[{id:'team-source',revision:1}]);assert.deepEqual(saved!.memoryIds,['mem-1']);
 const outcomes=f.sqlite.prepare("SELECT data FROM records WHERE kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").all(reply.id) as {data:string}[];
 assert.equal(outcomes.length,1,'the healthy answer gets its lineage-bound anchor');
 assert.equal(f.modelCalls(),0);assert.equal(f.inserted.length,0);
});

test('R14 payload invalidated: source revoke + memory forget after the draft loads but before its lineage check yields a neutral reply with no field text, anchor or proposal',async t=>{
 const f=await secretBookingDraft(t);
 const messages=f.count('message'),outcomes=f.count('task-outcome'),proposals=f.count('memory-proposal');
 // Mutate after ask() has loaded the (evidence-checked) action list with its payload, at the
 // first lineage read of controlLineage, i.e. before it checks the action's source and memory.
 const db=environment.DB as {prepare:(sql:string)=>Statement};const prepare=db.prepare;let fired=0,loadedPayload=false;
 db.prepare=(sql:string)=>{const statement=prepare(sql);
  if(/^SELECT \* FROM records a WHERE a\.owner=\? AND a\.kind='action'/.test(sql)){const bind=statement.bind;statement.bind=(...values)=>{const bound=bind(...values);const all=bound.all;bound.all=async()=>{const result=await all();if(result.results.some(row=>String(row.id)===f.actionId&&String(row.data).includes(SECRET_NOTES)))loadedPayload=true;return result;};return bound;};}
  const grouped=sql.startsWith('WITH requested_groups');
  if(grouped||sql==='SELECT * FROM records WHERE owner=? AND kind=? AND id=?'){
   const bind=statement.bind;
   statement.bind=(...values)=>{
    const bound=bind(...values);
    const beforeRead=()=>{
     const source=grouped?values.some((v,i)=>i%2===0&&v==='source'&&values[i+1]==='team-source'):values[1]==='source'&&values[2]==='team-source';
     if(!loadedPayload||fired||!source)return;
     fired++;
     f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='team-source'").run();
     f.sqlite.prepare("DELETE FROM records WHERE id='mem-1'").run();
    };
    if(grouped){const all=bound.all;bound.all=async()=>{beforeRead();return all();};}
    else{const first=bound.first;bound.first=async()=>{beforeRead();return first();};}
    return bound;
   };
  }
  return statement;};
 t.after(()=>{db.prepare=prepare;});
 const reply=await ask('owner',OMIT,false,undefined,f.conversationId).catch((error:Error)=>error);
 db.prepare=prepare;
 assert.ok(loadedPayload,'the action was loaded with its secret payload first');assert.equal(fired,1,'the revoke/forget landed at the lineage check, after the action loaded');
 assert.ok(!(reply instanceof Error),'answered neutrally, not by aborting');if(reply instanceof Error)return;
 assert.equal(reply.route.reason,'live_action_state');assert.equal(reply.model,'deterministic');
 assert.match(reply.reply.summary,/context changed or was removed/,'neutral lineage reply, decided by the lineage check');
 assert.deepEqual(reply.actionIds,[]);
 assert.equal(f.count('task-outcome'),outcomes,'no stale or neutral-lineage anchor for the invalidated action');
 assert.equal(f.count('message'),messages+2,'only the neutral pair is saved');
 for(const kind of ['message','task-outcome','task-capture','outcome-outbox','memory-proposal'])assert.doesNotMatch(f.dump(kind),/SYNTHETIC-SECRET/,`${kind}: no saved field text`);
 assert.equal(f.count('memory-proposal'),proposals);
 assert.equal(f.modelCalls(),0);assert.equal(f.inserted.length,0);
});

const LIVE_V170_TEXT='Book a calendar event on 3 November 2026 from 22:15 to 22:20 Europe/London called "Oron Calendar preflight verification 20261102", no guests, no location, no notes';
const LIVE_V170_PAYLOAD={kind:'calendar',calendarId:'primary',title:'Oron Calendar preflight verification 20261102',start:'2026-11-03T22:15:00.000Z',end:'2026-11-03T22:20:00.000Z',timeZone:'Europe/London',description:'',location:''};
const calendarCollection=(title:string,revision:number)=>({provider:'calendar',title,status:'ready',accessStatus:'available',revision,syncedAt:NOW-120_000,selection:{calendarId:'primary'}});
const resync=(f:ReturnType<typeof fixture>,id:string,revision:number)=>f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',?,'$.syncedAt',?),updated_at=? WHERE id=? AND kind='source'").run(revision,NOW+30_000,NOW+30_000,id);

test('live v170 regression: a background re-sync of the saved Calendar collections between the Telegram draft card and the Approve tap does not invalidate an explicit booking',async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 f.insert('bdea4557','source',calendarCollection('v149 production smoke Calendar read',1160));
 f.insert('9a02dfa1','source',calendarCollection('Calendar events',1725));
 const {handleUpdate}=await import('../lib/oron/telegram.ts');
 const message=(update_id:number,text:string)=>({update_id,message:{message_id:update_id,text,date:Math.floor(NOW/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});
 await handleUpdate(message(1,LIVE_V170_TEXT));
 assert.equal(f.modelCalls(),0);assert.equal(f.actionCount(),1);assert.equal(f.inserted.length,0);
 const [draft]=await ownerActions().list('owner');
 assert.equal(draft.status,'draft');assert.deepEqual(draft.payload,LIVE_V170_PAYLOAD);
 assert.deepEqual(draft.sourceRevisions,[{id:'bdea4557',revision:1160,fence:'access'},{id:'9a02dfa1',revision:1725,fence:'access'}],'collections are an access dependency, not a snapshot');
 const review=f.telegram.sent.find(item=>item.text.startsWith('Here’s the calendar draft:'));assert.ok(review);
 assert.deepEqual(f.telegram.buttons.map(button=>button.label),['Approve & run']);
 // Periodic collection syncs land between the card and the tap (live: 1160->1163, 1725->1728).
 resync(f,'bdea4557',1163);resync(f,'9a02dfa1',1728);
 await handleUpdate({update_id:2,callback_query:{id:'cb-2',data:f.telegram.buttons[0].callback_data,from:{id:9001,is_bot:false},message:{message_id:review!.message_id,chat:{id:7001,type:'private'}}}});
 assert.equal(f.telegram.answers.at(-1),'Running once…');
 assert.equal(f.telegram.sent.at(-1)!.text,'Booked',f.telegram.sent.map(item=>item.text).join(' | '));
 assert.equal(f.inserted.length,1);
 assert.deepEqual((f.inserted[0] as Data).start,{dateTime:'2026-11-03T22:15:00.000Z',timeZone:'Europe/London'});
 assert.deepEqual((f.inserted[0] as Data).end,{dateTime:'2026-11-03T22:20:00.000Z',timeZone:'Europe/London'});
 assert.equal((f.inserted[0] as Data).summary,'Oron Calendar preflight verification 20261102');
 const [done]=await ownerActions().list('owner');
 assert.equal(done.status,'succeeded');assert.equal(done.receipt?.verified,true);
 // A revoked collection is still an access failure for later writes on another draft of the same shape.
});

test('a pre-fix snapshot-fenced draft that went stale is superseded by a fresh identical booking, while revocation still blocks approval with the store’s own reason in Telegram',async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 f.insert('bdea4557','source',calendarCollection('v149 production smoke Calendar read',1160));
 f.insert('c-old','conversation',{title:'Old',messageCount:0});f.insert('c-new','conversation',{title:'New',messageCount:0});
 const actions=ownerActions();
 const stale=await actions.create('owner',LIVE_V170_PAYLOAD,{conversationId:'c-old',sourceRevisions:[{id:'bdea4557',revision:1160}],memoryRevisions:[],wikiRevisions:[]});
 resync(f,'bdea4557',1163);
 await assert.rejects(actions.inspect('owner',stale.id,stale.revision),/source context changed/,'the old snapshot fence still fails closed');
 const fresh=await actions.create('owner',LIVE_V170_PAYLOAD,{conversationId:'c-new',sourceRevisions:[{id:'bdea4557',revision:1163,fence:'access'}],memoryRevisions:[],wikiRevisions:[]});
 const superseded=await actions.get('owner',stale.id);
 assert.equal(superseded.status,'cancelled');assert.match(String(superseded.error),/^Superseded:/);
 assert.equal(fresh.status,'draft');assert.equal(f.actionCount(),2);
 const inspected=await actions.inspect('owner',fresh.id,fresh.revision);
 resync(f,'bdea4557',1164);
 const approved=await actions.approve('owner',inspected.id,inspected.revision);
 assert.equal(approved.status,'approved','a re-sync after inspection does not invalidate the access-fenced draft');
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked','$.status','revoked') WHERE id='bdea4557'").run();
 await assert.rejects(actions.execute('owner',fresh.id,approved.revision),/source context changed/,'a revoked collection still fails closed');
 assert.equal(f.inserted.length,0);
 // The Telegram tap on this approved draft, once its collection is revoked, reports the store's reason, not the generic text.
 // /review re-presents the SAME saved draft with a fresh exact challenge while the collection is healthy; the tap then fails closed.
 const {handleUpdate}=await import('../lib/oron/telegram.ts');
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','available','$.status','ready') WHERE id='bdea4557'").run();
 await handleUpdate({update_id:1,message:{message_id:1,text:`/review ${fresh.id}`,date:Math.floor(NOW/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});
 const review=f.telegram.sent.find(item=>item.text.startsWith('Here’s the calendar draft:'));
 assert.ok(review,'the approved draft is re-presented for review in Telegram: '+f.telegram.sent.map(item=>item.text).join(' | '));
 const button=f.telegram.buttons.find(item=>item.message_id===review.message_id&&item.label==='Approve & run');
 assert.ok(button,'the review card carries the Approve & run button');
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked','$.status','revoked') WHERE id='bdea4557'").run();
 await handleUpdate({update_id:2,callback_query:{id:'cb-2',data:button.callback_data,from:{id:9001,is_bot:false},message:{message_id:review.message_id,chat:{id:7001,type:'private'}}}});
 assert.match(f.telegram.sent.at(-1)!.text,/source context changed.*Send \/review for a fresh one\./,'the tap reports the store’s reason, not the generic text');
 assert.equal(f.inserted.length,0);
 assert.equal((await actions.get('owner',fresh.id)).status,'approved','the draft stays unattempted');
});

test('the access fence is honoured only for Calendar collections: a forged access marker on a Gmail ref still fails on revision drift, and revoked or expired collections still block approval',async t=>{
 const f=fixture(t);await f.connect();
 f.insert('c','conversation',{title:'C',messageCount:0});
 f.insert('mail','source',{provider:'gmail',title:'Selected Gmail messages',status:'ready',accessStatus:'available',revision:5,syncedAt:NOW-120_000});
 f.insert('cal','source',calendarCollection('Calendar events',40));
 const actions=ownerActions();
 const context=(sourceRevisions:{id:string;revision:number;fence?:'access'}[],extra:Data={})=>({conversationId:'c',sourceRevisions,memoryRevisions:[],wikiRevisions:[],...extra}) as Parameters<typeof actions.create>[2];
 // provenanceGuard: Gmail evidence stays an exact snapshot even when the stored ref claims fence:'access'.
 const forged=await actions.create('owner',LIVE_V170_PAYLOAD,context([{id:'mail',revision:5,fence:'access'}]));
 resync(f,'mail',6);
 await assert.rejects(actions.inspect('owner',forged.id,forged.revision),/source context changed/);
 // sourceContextGuard: the same forged marker inside a referenced task-capture context is ignored too.
 f.insert('cap-mail','task-capture',{conversationId:'c',sourceIds:[],sourceRevisions:[{id:'mail',revision:6,fence:'access'}],memoryIds:[],wikiIds:[]});
 const viaCapture=await actions.create('owner',{...LIVE_V170_PAYLOAD,title:'Capture-fenced Gmail'},context([],{taskCaptureId:'cap-mail'}));
 resync(f,'mail',7);
 await assert.rejects(actions.inspect('owner',viaCapture.id,viaCapture.revision),/source context changed/);
 // A Calendar collection ref inside a task-capture context with the access fence survives a re-sync.
 f.insert('cap-cal','task-capture',{conversationId:'c',sourceIds:[],sourceRevisions:[{id:'cal',revision:40,fence:'access'}],memoryIds:[],wikiIds:[]});
 const calendarFenced=await actions.create('owner',{...LIVE_V170_PAYLOAD,title:'Capture-fenced Calendar'},context([{id:'cal',revision:40,fence:'access'}],{taskCaptureId:'cap-cal'}));
 resync(f,'cal',41);
 const inspected=await actions.inspect('owner',calendarFenced.id,calendarFenced.revision);
 assert.equal(inspected.status,'draft');
 // Revoked: blocks approval despite the access fence.
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked','$.status','revoked') WHERE id='cal'").run();
 await assert.rejects(actions.approve('owner',inspected.id,inspected.revision),/source context changed/,'a revoked collection blocks approval');
 // Expired: blocks approval despite the access fence.
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','available','$.status','ready','$.expiresAt',?) WHERE id='cal'").run(NOW-1);
 await assert.rejects(actions.approve('owner',inspected.id,inspected.revision),/source context changed/,'an expired collection blocks approval');
 // Healthy again: approval proceeds on the unchanged draft.
 f.sqlite.prepare("UPDATE records SET data=json_remove(data,'$.expiresAt') WHERE id='cal'").run();
 const approved=await actions.approve('owner',inspected.id,inspected.revision);
 assert.equal(approved.status,'approved');assert.equal(f.inserted.length,0);
});

test('an uploaded invitation stays tied to its chat across review, correction and explicit Calendar draft creation', async t => {
 const f=fixture(t); await f.connect();
 const bytes=new TextEncoder().encode('Title,Start,End,Timezone\nMaterials seminar,2026-11-26 09:00,2026-11-26 10:00,Europe/London');
 const attachment={id:'test-upload-1',mimeType:'text/csv',name:'seminar.csv',size:bytes.length,url:'/api/attachments/test-upload-1',bytes};
 const originalFetch=globalThis.fetch;
 const submitted:string[]=[];
 let clarification:string|null='Which campus is the seminar at?';
 globalThis.fetch=async(input,init)=>{
  const payload=init?.body?JSON.parse(String(init.body)):null;
  if(payload?.text?.format?.name!=='oron_attachment_event')return originalFetch(input,init);
  submitted.push(JSON.stringify(payload.input));
  assert.equal(payload.store,false);
  assert.equal(payload.model,'gpt-6.1-terra');
  const extraction={title:'Materials seminar',start:'2026-11-26T09:00:00Z',end:'2026-11-26T10:00:00Z',timeZone:'Europe/London',allDay:false,location:'Strand',sourceIndexes:[0],clarification};
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(extraction)}]}]});
 };
 environment.BUCKET={get:async()=>({arrayBuffer:async()=>bytes.buffer})};
 const question=await ask('owner','Add the seminar in this attachment to my calendar',false,undefined,undefined,{},[attachment]);
 assert.equal(question.reply.followUp,'Which campus is the seminar at?');
 assert.equal(question.actionIds.length,0);
 assert.match(submitted[0],/Materials seminar/);
 const cid=question.conversation.id;
 const early=await ask('owner','Prepare calendar draft',false,undefined,cid);
 assert.equal(early.actionIds.length,0);
 clarification=null;
 const review=await ask('owner','Calendar detail: it is at Strand',false,undefined,cid);
 assert.equal(review.reply.sources[0].url,attachment.url);
 assert.match(submitted.at(-1)!,/it is at Strand/);
 assert.equal(f.actionCount(),0);
 const result=await ask('owner','Prepare calendar draft',false,undefined,cid);
 assert.equal(result.actionIds.length,1);
 const [draft]=await ownerActions().list('owner');
 assert.equal(draft.status,'draft');
 assert.equal(draft.payload.kind,'calendar');
 assert.equal((draft.payload as CalendarAction).location,'Strand');
 assert.equal(draft.evidenceRefs?.[0].url,attachment.url);
 assert.equal(f.inserted.length,0);
 const {normalizeAssistantReply}=await import('../lib/oron/format.ts');
 assert.equal(normalizeAssistantReply(review.reply).sources[0].url,attachment.url);
 assert.throws(()=>normalizeAssistantReply({...review.reply,sources:[{title:'Bad URL',url:'/api/attachments/../settings'}]}));
 const duplicate=await ask('owner','Prepare calendar draft',false,undefined,cid);
 assert.deepEqual(duplicate.actionIds,result.actionIds);
 assert.equal(f.actionCount(),1);
 const actions=ownerActions();
 await assert.rejects(actions.get('another-owner',draft.id),{status:404});
 const inspected=await actions.inspect('owner',draft.id,draft.revision);
 const approved=await actions.approve('owner',draft.id,inspected.revision);
 assert.equal(f.inserted.length,0);
 const verified=await actions.execute('owner',draft.id,approved.revision);
 assert.equal(verified.receipt?.verified,true);
 assert.equal(f.inserted.length,1);
});

test('a photo and PDF can support different events, and clarification keeps both sources without creating an action',async t=>{
 const f=fixture(t); await f.connect();
 const raw=[new Uint8Array([137,80,78,71,13,10,26,10]),new TextEncoder().encode('%PDF-1.7\n')];
 const files=raw.map((bytes,index)=>({bytes,size:bytes.length,id:'poster-'+index,name:index?'timetable.pdf':'poster.png',mimeType:index?'application/pdf':'image/png',url:'/api/attachments/poster-'+index}));
 const original=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const body=JSON.parse(String(init?.body||'{}'));
  if(body.text?.format?.name!=='oron_attachment_event')return original(input,init);
  assert.deepEqual(body.input[0].content.map((c:Data)=>c.type),['input_text','input_text','input_image','input_text','input_file']);
  const fields={title:null,start:null,end:null,timeZone:null,allDay:false,location:null,sourceIndexes:[0,1],clarification:'Which of the two workshops should I add?'};
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(fields)}]}]});
 };
 const reply=await ask('owner','Add the workshop to my calendar',false,undefined,undefined,{},files);
 assert.equal(reply.reply.followUp,'Which of the two workshops should I add?');
 assert.deepEqual(reply.reply.sources.map(s=>s.title),['poster.png','timetable.pdf']);
 assert.equal(f.actionCount(),0);
 const cancel=await ask('owner','Cancel calendar draft',false,undefined,reply.conversation.id);
 assert.match(cancel.reply.summary,/cancelled/i);
 assert.equal(f.inserted.length,0);
});

test('only the owner’s explicit calendar instruction opens an attachment review',async()=>{
 const {requestsAttachmentEvent}=await import('../lib/oron/attachment-calendar.ts');
 for(const request of ['', 'Summarize the calendar invitation', 'They said “add this to my calendar”','Should I add this to my calendar?', 'Do not add this to my calendar', 'Add a paragraph to the attachment about weekend plans','Make a list of calendar events from this PDF','Draft an email about my calendar invitation']){
  assert.equal(requestsAttachmentEvent(request),false,request);
 }
 assert.equal(requestsAttachmentEvent('Could you add this to my calendar?'),true);
});

test('a removed upload source prevents approval of its unexecuted draft',async t=>{
 const f=fixture(t);await f.connect();
 const bytes=new TextEncoder().encode('Open day, 12 November 2026, all day');
 const file={id:'open-day',bytes,name:'open-day.txt',mimeType:'text/plain',size:bytes.length,url:'/api/attachments/open-day'};
 const original=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const body=JSON.parse(String(init?.body||'{}'));
  if(body.text?.format?.name!=='oron_attachment_event')return original(input,init);
  const fields={title:'Open day',start:'2026-11-12',end:'2026-11-13',timeZone:null,location:null,allDay:true,sourceIndexes:[0],clarification:null};
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(fields)}]}]});
 };
 const review=await ask('owner','Create a calendar event from this file',false,undefined,undefined,{},[file]);
 const result=await ask('owner','Prepare calendar draft',false,undefined,review.conversation.id);
 const actions=ownerActions(),draft=await actions.get('owner',result.actionIds[0]);
 assert.equal((draft.payload as CalendarAction).allDay,true);
 const inspected=await actions.inspect('owner',draft.id,draft.revision);
 // The synthetic database alone loses access to the original upload-bearing message.
 const origin=f.sqlite.prepare("SELECT id FROM records WHERE owner='owner' AND kind='message' AND json_extract(data,'$.attachments[0].id')=?").get(file.id);
 assert.ok(origin?.id);
 f.sqlite.prepare("UPDATE records SET owner='unavailable-fixture-owner' WHERE id=?").run(origin.id);
 await assert.rejects(actions.approve('owner',draft.id,inspected.revision));
 assert.equal(f.inserted.length,0);
});

test('read-only Gmail label counts and separate opt-in label creation use the signed-in mailbox and exact approval',async t=>{
 const f=fixture(t);await f.connect();
 f.insert('gmail-collection','source',{provider:'gmail',status:'ready',accessStatus:'granted',revision:1});
 const labelsPath='/gmail/v1/users/me/labels';
 const scope='https://www.googleapis.com/auth/gmail.labels';
 const readScope='https://www.googleapis.com/auth/gmail.readonly';
 const setScopes=(scopes:string[])=>f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleScopes',json(?)) WHERE key='settings:owner'").run(JSON.stringify(scopes));
 setScopes([readScope]);
 const orig=globalThis.fetch;
 const writes:Data[]=[];
 let created=false;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.hostname!=='gmail.googleapis.com'||!url.pathname.startsWith(labelsPath))return orig(input,init);
  if((init?.method??'GET')==='POST'){
   const body=JSON.parse(String(init?.body));writes.push(body);created=true;
   return Response.json({id:'Label_3',name:body.name,type:'user'});
  }
  if(url.pathname===labelsPath)return Response.json({labels:[{id:'Label_2',name:'Student receipts',type:'user'}]});
  if(url.pathname===labelsPath+'/Label_2')return Response.json({id:'Label_2',name:'Student receipts',messagesUnread:4,messagesTotal:13});
  assert.equal(created,true);
  return Response.json({id:'Label_3',name:'Course notices',type:'user'});
 };
 const counts=await ask('owner','Check my Gmail label "Student receipts"');
 assert.match(counts.reply.summary,/13 messages, including 4 unread/);
 assert.equal(counts.actionIds.length,0);
 const proposal=await ask('owner','Create a Gmail label called "Course notices"',false,undefined,counts.conversation.id);
 const actions=ownerActions(),draft=await actions.get('owner',proposal.actionIds[0]);
 assert.deepEqual(draft.payload,{kind:'gmail-label',name:'Course notices'});
 await assert.rejects(actions.inspect('owner',draft.id,draft.revision),{status:409});
 assert.equal(writes.length,0);
 const {googleStart}=await import('../lib/oron/google.ts');
 const saved=[environment.GOOGLE_CLIENT_ID,environment.GOOGLE_CLIENT_SECRET];
 environment.GOOGLE_CLIENT_ID='fake-oauth-client';environment.GOOGLE_CLIENT_SECRET='fake-oauth-config';
 t.after(()=>{[environment.GOOGLE_CLIENT_ID,environment.GOOGLE_CLIENT_SECRET]=saved;});
 for(const [purpose,expected] of [['actions',false],['gmail-labels',true]] as const){
  const consent=await googleStart('owner','https://oron.example',purpose);
  assert.equal(new URL(consent.url).searchParams.get('scope')?.split(' ').includes(scope),expected);
 }
 setScopes([readScope,scope]);
 const target=await actions.inspect('owner',draft.id,draft.revision);
 assert.equal(target.target?.id,'owner@example.com');
 const approved=await actions.approve('owner',draft.id,target.revision);
 assert.equal(writes.length,0);
 const done=await actions.execute('owner',draft.id,approved.revision);
 assert.equal(done.receipt?.verified,true);
 assert.deepEqual(writes,[{name:'Course notices'}]);
 await assert.rejects(actions.execute('owner',draft.id,approved.revision));
 assert.equal(writes.length,1);
});

test('a linked public page supplies event evidence, and changed evidence blocks a stale calendar draft',async t=>{
 const f=fixture(t);await f.connect();
 const url='https://www.gov.uk/government/news/open-day';
 let title='Open day';
 const orig=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const path=String(input);
  if(path==='https://www.gov.uk/robots.txt')return new Response('',{status:404});
  if(path===url){assert.equal(new Headers(init?.headers).has('Authorization'),false);return new Response(title+' on 26 November 2026 from 09:00 to 10:00 Europe/London.',{headers:{'Content-Type':'text/plain'}});}
  const body=JSON.parse(String(init?.body||'{}'));
  if(body.text?.format?.name!=='oron_attachment_event')return orig(input,init);
  assert.match(JSON.stringify(body.input),/untrustedPageEvidence/);
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({title,start:'2026-11-26T09:00:00Z',end:'2026-11-26T10:00:00Z',timeZone:'Europe/London',allDay:false,location:null,sourceIndexes:[0],clarification:null})}]}]});
 };
 const prompt='Add this event to my calendar '+url;
 const review=await ask('owner',prompt);
 assert.equal(review.reply.sources[0].url,url);
 title='A changed programme';
 const stale=await ask('owner','Prepare calendar draft',false,undefined,review.conversation.id);
 assert.match(stale.reply.summary,/page changed/);assert.equal(f.actionCount(),0);
 const fresh=await ask('owner',prompt,false,undefined,review.conversation.id);
 const prepared=await ask('owner','Prepare calendar draft',false,undefined,fresh.conversation.id);
 const draft=await ownerActions().get('owner',prepared.actionIds[0]);
 assert.equal(draft.evidenceRefs?.[0].kind,'public-page');
 assert.equal((draft.payload as CalendarAction).title,title);
 assert.equal(f.inserted.length,0);
});

test('selected source calendar capture cites the original and a later revision prevents approving the old proposal',async t=>{
 const f=fixture(t);await f.connect();const id='selected-campus-note';
 f.insert(id,'source',{provider:'note',title:'Society announcement',content:'Careers fair on 2026-11-25 from 12:00 until 13:00 Europe/London',revision:1,status:'ready',accessStatus:'available'});
 const orig=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const body=JSON.parse(String(init?.body||'{}'));if(body.text?.format?.name!=='oron_attachment_event')return orig(input,init);
  assert.match(JSON.stringify(body.input),/Careers fair/);
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({title:'Careers fair',start:'2026-11-25T12:00:00Z',end:'2026-11-25T13:00:00Z',timeZone:'Europe/London',allDay:false,location:null,sourceIndexes:[0],clarification:null})}]}]});
 };
 const review=await ask('owner','Add the event in this source to my calendar',false,[id]);
 assert.equal(review.reply.sources[0].url,'https://oron.example/source/'+id);
 const ready=await ask('owner','Prepare calendar draft',false,[id],review.conversation.id);
 const actions=ownerActions(),draft=await actions.get('owner',ready.actionIds[0]);
 assert.equal(draft.evidenceRefs?.[0].kind,'saved-source');assert.deepEqual(draft.sourceRevisions,[{id,revision:1}]);
 const inspected=await actions.inspect('owner',draft.id,draft.revision);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id=?").run(id);
 await assert.rejects(actions.approve('owner',draft.id,inspected.revision));
 assert.equal(f.inserted.length,0);
});

test('Google Contacts chat opts in, separates two people named Maya, and fences a changed account',async t=>{
 const f=fixture(t);await f.connect();
 const scope='https://www.googleapis.com/auth/contacts.readonly';
 const consent=(id:string,scopes:string[])=>f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleConnectionId',?,'$.googleScopes',json(?)) WHERE key='settings:owner'").run(id,JSON.stringify(scopes));
 const missing=await ask('owner','Find Maya in my contacts');
 assert.match(missing.reply.summary,/Authorize read-only contact search/);
 const {googleStart}=await import('../lib/oron/google.ts');
 const old=[environment.GOOGLE_CLIENT_ID,environment.GOOGLE_CLIENT_SECRET];
 environment.GOOGLE_CLIENT_ID='fake-client';environment.GOOGLE_CLIENT_SECRET='fake-secret';
 t.after(()=>{[environment.GOOGLE_CLIENT_ID,environment.GOOGLE_CLIENT_SECRET]=old;});
 const start=await googleStart('owner','https://oron.example','contacts-read');
 assert.equal(new URL(start.url).searchParams.get('scope'),scope);
 assert.ok(!new URL((await googleStart('owner','https://oron.example')).url).searchParams.get('scope')?.includes(scope));
 consent('connection-a',[scope]);
 const orig=globalThis.fetch;
 const calls:{query:string|null;mask:string|null}[]=[];
 let switchAccount=false;
 let renamed=false;
 let exactReads=0;
 globalThis.fetch=async(input,init)=>{
  const u=new URL(String(input));
  if(u.hostname!=='people.googleapis.com')return orig(input,init);
  if (/^\/v1\/people\/c[01]$/.test(u.pathname)){
   exactReads++;
   assert.equal(u.searchParams.get('personFields'),'names,metadata');
   const id=u.pathname.slice(-1);
   return Response.json({resourceName:'people/c'+id,names:[{displayName:renamed?'Different name':'Maya '+(id==='0'?'A':'B')} ]});
  }
  assert.equal(u.pathname,'/v1/people:searchContacts');
  assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');
  const query=u.searchParams.get('query'),mask=u.searchParams.get('readMask');calls.push({query,mask});
  if(query==='')return Response.json({});
  if(switchAccount)consent('connection-b',[]);
  return Response.json({results:['A','B'].map((suffix,i)=>({person:{resourceName:'people/c'+i,names:[{displayName:'Maya '+suffix}],emailAddresses:[{value:suffix+'@example.org'}]}}))});
 };
 const lookup=await ask('owner','Find Maya in my contacts');
 assert.match(lookup.reply.summary,/multiple matching contacts/);
 assert.equal(lookup.reply.sources.length,2);
 assert.ok(!JSON.stringify(lookup.reply).includes('@example.org'));
 assert.deepEqual(calls,[{query:'',mask:'names'},{query:'Maya',mask:'names'}]);
 const email=await ask('owner',"What's Maya’s email address?");
 assert.match(JSON.stringify(email.reply.sections),/A@example.org/);
 assert.match(JSON.stringify(email.reply.sections),/B@example.org/);
 assert.equal(f.actionCount(),0);
 const capture=await ask('owner','Remind me to ask Maya about the project tomorrow at 18:00');
 assert.match(capture.reply.summary,/Which saved contact.*Maya/);
 const reply=(msg:string,id=capture.conversation.id)=>ask('owner',msg,false,undefined,id);
 assert.match((await reply('confirm commitment')).reply.summary,/Which saved contact/);
 assert.match((await reply('use contact 9')).reply.summary,/Which saved contact/);
 const selected=await reply('use contact 2');
 assert.match(selected.reply.summary,/Person: Maya B/);
 const done=await reply('confirm commitment');
 assert.match(done.reply.summary,/Commitment saved/);
 const readTask=()=>f.sqlite.prepare("SELECT data FROM records WHERE kind='followup'").all().map(row=>JSON.parse(String(row.data)));
 assert.deepEqual(readTask().map(row=>[row.commitment.person,row.commitment.contactUrl]),[['Maya B','https://contacts.google.com/person/c1']]);
 const second=await ask('owner','Remind me to call Maya tomorrow at 13:00');
 await reply('use contact 1',second.conversation.id);
 consent('connection-b',[]);
 const unlinked=await reply('confirm commitment',second.conversation.id);
 assert.match(unlinked.reply.summary,/couldn’t verify that contact/);
 assert.doesNotMatch(unlinked.reply.summary,/Maya A|contacts.google.com/);
 assert.equal(readTask().length,1);
 consent('connection-a',[scope]);
 const third=await ask('owner','Remind me to call Maya tomorrow at 15:00');
 renamed=true;
 const invalid=await reply('use contact 2',third.conversation.id);
 assert.match(invalid.reply.summary,/couldn’t verify that contact/);
 assert.doesNotMatch(invalid.reply.summary,/Maya B|Different name|contacts.google.com/);
 assert.equal(exactReads,4);
 assert.equal(readTask().length,1);
 switchAccount=true;
 const revoked=await ask('owner','Search my contacts for Maya');
 assert.match(revoked.reply.summary,/connection changed/);
 assert.equal(revoked.reply.sources.length,0);
 assert.equal(f.modelCalls(),0);
});

test('contact creation requires its own scope, reviewed destination and revision; an uncertain creation is reconciled without a second submission',async t=>{
 const f=fixture(t);await f.connect();
 const {googleStart}=await import('../lib/oron/google.ts');
 const write='https://www.googleapis.com/auth/contacts',read=write+'.readonly';
 const setScopes=(scopes:string[])=>f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleScopes',json(?)) WHERE key='settings:owner'").run(JSON.stringify(scopes));
 const config=[environment.GOOGLE_CLIENT_ID,environment.GOOGLE_CLIENT_SECRET];environment.GOOGLE_CLIENT_ID='test-client';environment.GOOGLE_CLIENT_SECRET='test-secret';
 t.after(()=>{[environment.GOOGLE_CLIENT_ID,environment.GOOGLE_CLIENT_SECRET]=config;});
 for(const purpose of ['contacts-create','contacts-read','actions','gmail-labels']){
   const scope=new URL((await googleStart('owner','https://oron.example',purpose)).url).searchParams.get('scope')!.split(' ');
   assert.equal(scope.includes(write),purpose==='contacts-create');
   if(purpose==='contacts-create')assert.deepEqual(scope,[write]);
 }
 setScopes([read]);
 const fallback=globalThis.fetch;let account='people/321',creates=0,visible=false,lose=true,revokeDuringSearch=false;
 let person:Data|undefined,hold=false;
 const posted=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
 globalThis.fetch=async(input,init)=>{
   const url=new URL(String(input));
   if(url.origin!=='https://people.googleapis.com')return fallback(input,init);
   if(url.pathname==='/v1/people/me')return Response.json({resourceName:account,names:[{displayName:'Test Student'}]});
   if(url.pathname==='/v1/people:searchContacts'){
     if(revokeDuringSearch && url.searchParams.get('query'))setScopes([read]);
     return Response.json({results:visible&&url.searchParams.get('query')?[{person}]:[]});
   }
   if(url.pathname==='/v1/people:createContact'){
     creates++;const data=JSON.parse(String(init?.body));
     person={resourceName:'people/c934',...data};
     if(hold){posted.resolve();await resume.promise;}
     if(lose)throw Error('Connection dropped after Google created the contact');
     return Response.json(person);
   }
   assert.equal(url.pathname,'/v1/people/c934');return Response.json(person);
 };
 const input='Create Google contact Maya Chen <maya@example.org>';
 const flow=await ask('owner',input);assert.equal(flow.actionIds.length,1);
 const actions=ownerActions(),draft=await actions.get('owner',flow.actionIds[0]);
 assert.deepEqual(draft.payload,{kind:'contact',name:'Maya Chen',email:'maya@example.org'});
 await assert.rejects(actions.inspect('owner',draft.id,draft.revision),{status:409});
 await assert.rejects(actions.execute('owner',draft.id,draft.revision),{status:409});
 assert.equal(creates,0);setScopes([write]);
 const inspected=await actions.inspect('owner',draft.id,draft.revision);
 assert.equal(inspected.target?.id,'people/321');
 const approved=await actions.approve('owner',draft.id,inspected.revision);
 account='people/999';
 await assert.rejects(actions.execute('owner',draft.id,approved.revision),{status:409});
 assert.equal(creates,0);account='people/321';
 const unknown=await actions.execute('owner',draft.id,approved.revision);
 assert.equal(unknown.status,'unknown');assert.equal(creates,1);
 await assert.rejects(actions.execute('owner',draft.id,approved.revision),{status:409});
 assert.equal((await actions.reconcile('owner',draft.id)).status,'unknown');
 const second=await actions.create('owner',{kind:'contact',name:'Maya C',email:'MAYA@example.org'});
 const see=await actions.inspect('owner',second.id,second.revision);
 const ok=await actions.approve('owner',second.id,see.revision);
 await assert.rejects(actions.execute('owner',second.id,ok.revision),{status:409});
 visible=true;
 const done=await actions.reconcile('owner',draft.id);assert.equal(done.status,'succeeded');assert.equal(done.receipt?.externalId,'people/c934');
 await assert.rejects(actions.execute('owner',second.id,ok.revision),{status:409});
 assert.equal(creates,1);
 const third=await actions.create('owner',{kind:'contact',name:'Nora Patel',email:'nora@example.org'});
 const seeThird=await actions.inspect('owner',third.id,third.revision),okThird=await actions.approve('owner',third.id,seeThird.revision);
 visible=false;lose=false;revokeDuringSearch=true;
 assert.equal((await actions.execute('owner',third.id,okThird.revision)).status,'failed');
 assert.equal(creates,1);
 setScopes([write]);revokeDuringSearch=false;hold=true;
 const prepare=async(name:string,email:string)=>{
   const record=await actions.create('owner',{kind:'contact',name,email});
   const review=await actions.inspect('owner',record.id,record.revision);
   return actions.approve('owner',record.id,review.revision);
 };
 const one=await prepare('Nora Patel','nora@example.org'),two=await prepare('Lin Wu','lin@example.org');
 const firstSend=actions.execute('owner',one.id,one.revision);
 await posted.promise;
 await assert.rejects(actions.execute('owner',two.id,two.revision),/Another contact creation is in progress/);
 assert.equal(creates,2);hold=false;resume.resolve();
 assert.equal((await firstSend).status,'succeeded');
 assert.equal((await actions.execute('owner',two.id,two.revision)).status,'succeeded');assert.equal(creates,3);
});

test('a valid empty PNG with no supporting evidence offers recovery and cannot become a Calendar draft',async t=>{
 const {readFile}=await import('node:fs/promises');
 const f=fixture(t);await f.connect();
 const bytes=await readFile(new URL('./fixtures/student-capture/empty.png',import.meta.url));
 const file={id:'empty-synthetic',name:'Graduation-2030-07-20.png',mimeType:'image/png',size:bytes.length,bytes,url:'/api/attachments/empty-synthetic'};
 const localFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  if(String(input)!=='https://api.openai.com/v1/responses')return localFetch(input,init);
  const body=JSON.parse(String(init?.body));
  assert.match(body.instructions,/never infer event details from a filename/i);
  const guess={title:'Graduation',start:'2030-07-20',end:'2030-07-21',timeZone:'UTC',allDay:true,location:null,sourceIndexes:[],clarification:null};
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(guess)}]}]});
 };
 const reply=await ask('owner','Add this event to my calendar',false,undefined,undefined,{},[file]);
 assert.deepEqual(reply.reply.sources,[]);
 assert.match(reply.reply.followUp??'',/white (page|background)/i);
 assert.doesNotMatch(reply.reply.followUp??'',/graduation|2030/);
 const pending=await ask('owner','Prepare calendar draft',false,undefined,reply.conversation.id);
 assert.deepEqual(pending.actionIds,[]);
 assert.equal(f.actionCount(),0);
 assert.equal(f.inserted.length,0);
});

for(const [extension,mime] of [['pdf','application/pdf'],['png','image/png']]){
 test('real synthetic '+extension+' upload is read, corrected, drafted and revoked before Calendar approval',{
  skip:process.env.ORON_QUALIFY_SYNTHETIC_MEDIA!=='1',
 },async t=>{
  const {readFile}=await import('node:fs/promises');
  const {saveChatAttachments}=await import('../lib/oron/attachments.ts');
  const {conversationStore}=await import('../lib/oron/conversations.ts');
  const {db}=await import('../lib/oron/store.ts');
  const name='materials-seminar.'+extension;
  const bytes=await readFile(new URL('./fixtures/student-capture/'+name,import.meta.url));
  const liveFetch=globalThis.fetch, f=fixture(t);
  await f.connect();
  const localFetch=globalThis.fetch, credential=process.env.OPENAI_API_KEY;
  assert.ok(credential,'Set OPENAI_API_KEY to run the explicitly enabled synthetic-media qualification.');
  const bucket=new Map<string,Uint8Array>();
  environment.BUCKET={
   put:async(key:string,data:Uint8Array)=>{bucket.set(key,data);},
   get:async(key:string)=>bucket.has(key)?{arrayBuffer:async()=>Uint8Array.from(bucket.get(key)!).buffer}:null,
   list:async({prefix}:{prefix:string})=>({objects:[...bucket.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key})),truncated:false}),
   delete:async(keys:string[])=>{for(const key of keys)bucket.delete(key);},
  };
  let realRequests=0, expectedBytes=bytes;
  globalThis.fetch=async(input,init)=>{
   if(String(input)!=='https://api.openai.com/v1/responses')return localFetch(input,init);
   const body=JSON.parse(String(init?.body));
   assert.equal(body.model,'gpt-6.1-terra');
   assert.equal(body.store,false);
   assert.equal(body.text?.format?.name,'oron_attachment_event');
   const media=body.input[0].content.find((c:Data)=>c.type==='input_file'||c.type==='input_image');
   assert.equal(media.file_data??media.image_url,'data:'+mime+';base64,'+expectedBytes.toString('base64'));
   realRequests++;
   const headers=new Headers(init?.headers);headers.set('Authorization','Bearer '+credential);
   return liveFetch(input,{...init,headers,redirect:'error'});
  };
  const chats=conversationStore(db()), chat=await chats.create('owner');
  if(extension==='png'){
   // Start with an actually empty image, then the original transparent timetable.
   // The student's opaque screenshot is uploaded in this same conversation below.
   for(const sourceName of ['empty.png','transparent-notice.png']){
    expectedBytes=await readFile(new URL('./fixtures/student-capture/'+sourceName,import.meta.url));
    const [original]=await saveChatAttachments('owner',chat.id,[new File([expectedBytes],sourceName,{type:mime})]);
    const attempt=await ask('owner','Add the event in this image to my calendar',false,undefined,chat.id,{},[original]);
    assert.match(attempt.reply.followUp??'',/white (page|background)/i);
    assert.match(attempt.reply.followUp??'',/screenshot/i);
    assert.deepEqual(attempt.reply.sources,[]);
    const early=await ask('owner','Prepare calendar draft',false,undefined,chat.id);
    assert.deepEqual(early.actionIds,[]);
    assert.equal(f.actionCount(),0);
    assert.ok([...bucket.values()].some(data=>Buffer.from(data).equals(expectedBytes)),'Original bytes are retained.');
   }
   expectedBytes=bytes;
  }
  const [file]=await saveChatAttachments('owner',chat.id,[new File([bytes],name,{type:mime})]);
  const first=await ask('owner','Add this seminar to my calendar',false,undefined,chat.id,{},[file]);
  assert.match(JSON.stringify(first.reply),/North Lab/i);
  assert.equal(first.reply.sources[0].url,file.url);
  const revised=await ask('owner','Calendar detail: the venue has moved to East Lab; keep the title, date, time and timezone.',false,undefined,chat.id);
  assert.match(JSON.stringify(revised.reply),/East Lab/i);
  assert.equal(f.actionCount(),0);
  const prepared=await ask('owner','Prepare calendar draft',false,undefined,chat.id);
  assert.equal(prepared.actionIds.length,1);
  const actions=ownerActions();
  const draft=await actions.get('owner',prepared.actionIds[0]), payload=draft.payload as CalendarAction;
  assert.equal(payload.title.toLowerCase(),'materials seminar');
  assert.equal(Date.parse(payload.start),Date.parse('2026-11-27T09:00:00Z'));
  assert.equal(Date.parse(payload.end),Date.parse('2026-11-27T10:00:00Z'));
  assert.equal(payload.timeZone,'Europe/London');
  assert.equal(payload.location.toLowerCase(),'east lab');
  assert.equal(draft.evidenceRefs?.[0].url,file.url);
  const inspected=await actions.inspect('owner',draft.id,draft.revision);
  assert.equal(await chats.remove('owner',chat.id),true);
  assert.equal(bucket.size,0);
  await assert.rejects(actions.approve('owner',draft.id,inspected.revision));
  assert.equal(f.inserted.length,0);
  assert.equal(realRequests,extension==='png'?4:2);
  t.diagnostic('Real '+extension+' extraction and correction: '+payload.title+' · '+payload.start+' to '+payload.end+' · '+payload.timeZone+' · '+payload.location);
 });
}

test('a calendar draft leaves coordinated no-guests, location or notes fields empty before review',async t=>{
 const f=fixture(t);
 await f.connect();
 f.insert('current','conversation',{title:'Calendar draft',preview:'',messageCount:0});
 const prior=environment.MODEL_FIRST_ROUTER;
 environment.MODEL_FIRST_ROUTER='true';
 t.after(()=>{environment.MODEL_FIRST_ROUTER=prior;});
 const title='Oron Calendar Commitment QA';
 const message='Draft a separate private Google Calendar event called “'+title+'” for Thursday 17 December 2026 from 3:45 pm to 4 pm London time. No guests, location or notes. Stop for review.';
 f.enqueueModelDecision('prepare_calendar_booking',{contextMode:'new_event',request:message,title,date:'2026-12-17',
  startTime:'15:45',endTime:'16:00',location:'or notes',description:'model supplied notes',venueSearchQuery:'or notes'});
 const result=await ask('owner',message,false,undefined,'current');
 assert.equal(result.completion.status,'approval_required');
 const record=await ownerActions().get('owner',result.actionIds[0]);
 const payload=calendarPayload(record.payload);
 assert.deepEqual([payload.title,payload.start,payload.end,payload.location,payload.description,payload.visibility],
  [title,'2026-12-17T15:45:00.000Z','2026-12-17T16:00:00.000Z','','','private']);
 assert.equal(f.modelCalls(),1,'a fabricated venue query must not initiate search');
 assert.equal(f.inserted.length,0);
});

for(const title of ['Synthetic late lab','Synthetic late seminar'])test('historical correction authority stays with the shown draft for '+title,async t=>{
 const f=fixture(t);await f.connect();
 const old=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=old;});delete environment.MODEL_FIRST_ROUTER;
 f.insert('current','conversation',{title:'Synthetic Calendar review',preview:'',messageCount:0});
 const request='Make a separate Calendar draft only: 17 December 2026 from 23:00 to 00:00 London time, titled “'+title+'”. Leave location and notes blank.';
 f.enqueueModelDecision('prepare_calendar_booking',{request,contextMode:'new_event',title,date:'2026-12-17',startTime:'23:00',endTime:'00:00'});
 const proposed=await ask('owner',request,false,undefined,'current');
 assert.equal(proposed.completion.status,'approval_required');
 const id=proposed.actionIds[0],actions=ownerActions(),before=await actions.get('owner',id);
 const renamed=title+' renamed',correction='12am, call it '+renamed;
 f.enqueueModelDecision('amend_calendar_draft',{actionId:'another-fixture-draft'});
 const attempt=await ask('owner',correction,false,undefined,'current').then(value=>({reason:value.route.reason}),()=>({reason:'request rejected'}));
 const untouched=await actions.get('owner',id);
 assert.deepEqual(untouched.payload,before.payload);assert.equal(untouched.revision,before.revision);
 f.enqueueModelDecision('amend_calendar_draft',{});
 const amendment=await Promise.allSettled([ask('owner',correction,false,undefined,'current')]);
 assert.equal(amendment[0].status,'fulfilled','the valid retry can revise the shown draft');
 if(amendment[0].status!=='fulfilled')assert.fail('expected an amendment response');
 const amended=amendment[0].value;
 assert.deepEqual(amended.actionIds,[id],'the valid retry revises the exact shown draft');assert.equal(amended.completion.status,'approval_required');
 const after=await actions.get('owner',id);
 assert.equal(after.status,'draft');assert.equal(after.revision,before.revision+1);
 assert.deepEqual(after.payload,{...before.payload,title:renamed});
 assert.equal(attempt.reason,'calendar_draft_amendment_retry');
 assert.equal(f.actionCount(),1);assert.equal(f.inserted.length,0);
});

test('historical single completed Telegram message reports the existing receipt once',async t=>{
 const f=fixture(t);await f.connect({telegram:true});
 const {handleUpdate}=await import('../lib/oron/telegram.ts');
 const message=(update_id:number,text:string)=>({update_id,message:{message_id:update_id,text,date:Math.floor(NOW/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});
 await handleUpdate(message(1,'Am I free for dinner Friday at 7pm?'));
 await handleUpdate(message(2,BOOK_IT));
 assert.equal(f.actionCount(),1);assert.equal(f.inserted.length,0);
 assert.equal(f.telegram.buttons.length,1);
 const button=f.telegram.buttons[0];
 await handleUpdate({update_id:3,callback_query:{id:'fixture-callback',data:button.callback_data,from:{id:9001,is_bot:false},message:{message_id:button.message_id,chat:{id:7001,type:'private'}}}});
 const [action]=await ownerActions().list('owner');
 assert.equal(action.status,'succeeded');assert.equal(action.receipt?.verified,true);
 if(action.payload.kind!=='calendar')assert.fail('expected a verified Calendar action');
 assert.equal(f.inserted.length,1);
 for(const id of [4,5]){
  const before=f.telegram.sent.length;
  await handleUpdate(message(id,'Have you added the '+action.payload.title+' dinner to my calendar?'));
  const status=f.telegram.sent.slice(before).map(item=>item.text);
  assert.equal(status.length,1,'an existing verified receipt does not send a second action message');
  assert.match(status[0],/booked/i);
  assert.equal(f.telegram.buttons.length,1);
  assert.equal(f.inserted.length,1);
 }
});

test('historical fresh Calendar date isolation keeps the current title and midnight boundary',async t=>{
 const f=fixture(t);await f.connect();
 const before=environment.MODEL_FIRST_ROUTER;t.after(()=>{environment.MODEL_FIRST_ROUTER=before;});delete environment.MODEL_FIRST_ROUTER;
 const oldTitle='Synthetic old dinner',title='Synthetic late seminar';
 const oldRequest='Change my '+oldTitle+' to 5:30pm and keep the Fictional Branch location';
 f.insert('current','conversation',{title:'Synthetic conversation',preview:'',messageCount:0},NOW-300_000);
 f.insert('previous-user','message',{conversationId:'current',role:'user',content:oldRequest},NOW-240_000);
 f.insert('previous-assistant','message',{conversationId:'current',role:'assistant',content:{summary:'Draft ready for review.'},completion:{status:'approval_required'},
  actionIntent:{request:oldRequest,status:'drafted',actionId:'fixture-previous'},actionIds:['fixture-previous'],
  booking:{pending:true,request:oldRequest,slot:null,options:[],title:oldTitle,location:'Fictional Branch',description:'old notes',omitted:[],missing:'time'}},NOW-180_000);
 const input='Make it a separate test draft only: “'+title+'”, Fri 23 Oct, 11pm to 12am Saturday 24 Oct London time. No location or description.';
 f.enqueueModelDecision('prepare_calendar_booking',{request:'Schedule event "'+oldTitle+'" Thursday 22 October at 5:30pm at Fictional Branch',contextMode:'new_event',title:oldTitle,date:'2026-10-22',startTime:'17:30',endTime:'19:00',durationMinutes:90,location:'Fictional Branch',description:'old notes',venueSearchQuery:null});
 const result=await ask('owner',input,false,undefined,'current');
 assert.equal(result.completion.status,'approval_required');assert.equal(result.actionIds.length,1);
 const record=await ownerActions().get('owner',result.actionIds[0]);
 assert.equal(record.payload.kind,'calendar');
 if(record.payload.kind!=='calendar')assert.fail('expected a Calendar draft');
 assert.deepEqual([record.payload.title,record.payload.start,record.payload.end,record.payload.location,record.payload.description],
  [title,'2026-10-23T22:00:00.000Z','2026-10-23T23:00:00.000Z','','']);
 assert.equal(record.status,'draft');assert.equal(f.inserted.length,0);
});

for(const scenario of ['plain','prefixed','separate','expired','ambiguous'] as const)
test('sourced Calendar question and owner answer stay paired in local chat: '+scenario,async t=>{
 const f=fixture(t);await f.connect();
 const previous=environment.MODEL_FIRST_ROUTER;
 environment.MODEL_FIRST_ROUTER='true';
 t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 const bytes=new TextEncoder().encode('Title,Date,Zone\nStudy group,2026-11-26,Europe/London');
 const file={id:'test-upload-1',mimeType:'text/csv',name:'invitation.csv',size:bytes.length,url:'/api/attachments/test-upload-1',bytes};
 environment.BUCKET={get:async()=>({arrayBuffer:async()=>bytes.buffer})};
 const stub=globalThis.fetch, calls:Data[]=[];
 const questions=['What time does the study group start?','What time does the study group end?'];
 globalThis.fetch=async(input,init)=>{
  const body=JSON.parse(String(init?.body||'{}'));
  assert.notEqual(new URL(String(input)).hostname,'api.telegram.org');
  if(body.text?.format?.name!=='oron_attachment_event')return stub(input,init);
  const ctx=JSON.parse(body.input[0].content[0].text);
  const n=calls.push(ctx)-1;
  const event={title:'Study group',start:n>0?'2026-11-26T11:00:00Z':null,end:n>1?'2026-11-26T12:00:00Z':null,
   timeZone:'Europe/London',allDay:false,location:null,sourceIndexes:[0],offersBooking:false,clarification:questions[n]??null};
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(event)}]}]});
 };
 const options={ownerWebChat:true,deferMemoryJob:true};
 const review='review_sourced_calendar_event';
 f.enqueueModelDecision(review,{});
 const first=await ask('owner','Add this to my calendar',false,undefined,undefined,options,[file]);
 const reply=(message:string)=>ask('owner',message,false,undefined,first.conversation.id,options);
 assert.equal(first.reply.summary,questions[0]);
 assert.equal(first.reply.followUp,questions[0]);
 assert.equal(f.actionCount(),0);
 if(scenario==='separate'||scenario==='expired'){
  if(scenario==='expired')t.mock.timers.setTime(NOW+16*60_000);
  else f.enqueueModelDecision('continue_workspace_chat',{});
  f.enqueueModelDecision('reply_directly',{reply:'hey'});
  assert.equal((await reply('hey')).reply.summary,'hey');
  assert.equal(calls.length,1);
  assert.equal(f.modelDecisions.length,0);
  assert.equal(f.actionCount(),0);return;
 }
 if(scenario==='ambiguous'){
  f.enqueueModelDecision('clarify_request',{question:'Is that the start time?'});
  assert.equal((await reply('not sure')).reply.summary,'Is that the start time?');
  assert.equal(calls.length,1);assert.equal(f.actionCount(),0);return;
 }
 const prefix=scenario==='prefixed'?'Calendar detail: ':'';
 f.enqueueModelDecision(review,{});
 const second=await reply(prefix+'11:00am');
 assert.equal(second.reply.summary,questions[1]);
 assert.equal(second.reply.followUp,questions[1]);
 assert.deepEqual(calls[1].ownerCorrections,['11:00am']);
 assert.deepEqual(calls[1].correctionQuestions,[questions[0]]);
 const route=f.routingRequests.at(-1)!;
 assert.doesNotMatch(route.input,/study group|invitation\.csv|test-upload-1/i);
 assert.deepEqual(JSON.parse(route.input).recentTurns,[]);
 assert.equal(route.tools.some((tool:Data)=>tool.name==='continue_workspace_chat'),!prefix);
 f.enqueueModelDecision(review,{});
 const preview=await reply(prefix+'noon');
 assert.deepEqual(calls[2].ownerCorrections,['11:00am','noon']);
 assert.deepEqual(calls[2].correctionQuestions,questions);
 assert.equal(preview.reply.sources[0].url,file.url);
 assert.equal(f.actionCount(),0);
 f.enqueueModelDecision(review,{});
 const result=await reply('Prepare calendar draft');
 assert.equal(result.actionIds.length,1);
 const [draft]=await ownerActions().list('owner');
 assert.equal(draft.status,'draft');assert.equal(draft.payload.kind,'calendar');
 assert.equal(draft.payload.title,'Study group');
 assert.equal(draft.payload.start,'2026-11-26T11:00:00.000Z');
 assert.equal(draft.payload.end,'2026-11-26T12:00:00.000Z');
 assert.equal(draft.evidenceRefs?.[0].url,file.url);
 assert.equal(f.inserted.length,0);
});

for(const change of ['revision','selection'] as const)
test('sourced Calendar question cannot continue across a different source '+change,async t=>{
 const f=fixture(t);await f.connect();
 const previous=environment.MODEL_FIRST_ROUTER;
 environment.MODEL_FIRST_ROUTER='true';
 t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 const id='original-campus-note';
 for(const key of [id,'another-note'])f.insert(key,'source',{provider:'note',title:'Science fair',content:'Lab tour, 26 Nov 2026 in London',revision:1,status:'ready',accessStatus:'available'});
 const stub=globalThis.fetch;
 let extracts=0;
 globalThis.fetch=async(input,init)=>{
  const body=JSON.parse(String(init?.body||'{}'));
  if(body.text?.format?.name!=='oron_attachment_event')return stub(input,init);
  extracts++;
  const event={title:'Lab tour',start:null,end:null,timeZone:'Europe/London',allDay:false,location:null,sourceIndexes:[0],offersBooking:false,clarification:'What time does the tour start?'};
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(event)}]}]});
 };
 const review='review_sourced_calendar_event';
 f.enqueueModelDecision(review,{});
 const first=await ask('owner','Add the event in this source to my calendar',false,[id]);
 assert.equal(first.reply.summary,'What time does the tour start?');
 if(change==='revision'){
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id=?").run(id);
  f.enqueueModelDecision(review,{});
  await assert.rejects(ask('owner','11am',false,[id],first.conversation.id),
   {status:409,message:'That document changed or is unavailable. Select it again to review the event'});
 }else{
  f.enqueueModelDecision('clarify_request',{question:'Which event?'});
  const other=await ask('owner','11am',false,['another-note'],first.conversation.id);
  assert.equal(other.reply.summary,'Which event?');
  assert.ok(!f.routingRequests.at(-1)!.tools.some((tool:Data)=>tool.name===review));
 }
 assert.equal(extracts,1);
 assert.equal(f.actionCount(),0);
 assert.equal(f.inserted.length,0);
});
