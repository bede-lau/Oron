import assert from 'node:assert/strict';
import test from 'node:test';
import type {Data} from '../lib/oron/store';
import {ask,venueFixture} from './calendar-venue-harness.ts';
const {executeTurn,turnAskOptions,turnFingerprint}=await import('../lib/oron/turns.ts');

const RT24='Oron routing test RT24. What is 14 + 35? Reply with just the number.';
const NOW=Date.UTC(2026,10,24,10,0);
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(o:{apis:'Date'[];now:number})=>void}}};
const nulls={title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,colour:null,venueSearchQuery:null};
const bookingTools=['clarify_request','prepare_calendar_booking'];
const readTools=['answer_with_context','check_calendar_availability','clarify_request','read_calendar_agenda','reply_directly','search_personal_sources','search_public_web'];

function setup(context:Context){
 context.mock.timers.enable({apis:['Date'],now:NOW});
 const routed:{tools:string[];input:Data}[]=[],answers:Data[]=[],answer={text:'49'};
 const provider=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
  const body=JSON.parse(String(init?.body)) as Data;
  if(body.tool_choice==='required'){
   const tools=(body.tools as Data[]).map(tool=>String(tool.name));
   routed.push({tools,input:JSON.parse(body.input)});
   const decision=fixture.decisions.shift();assert.ok(decision,'each router call needs a fixture decision');
   if(decision.name==='router_http_error')return new Response('{}',{status:Number(decision.arguments.status)});
   assert.ok(tools.includes(decision.name),`router fixture ${decision.name} must be an offered tool`);
   return Response.json({output:[{type:'function_call',name:decision.name,arguments:JSON.stringify(decision.arguments)}],usage:{input_tokens:10,output_tokens:10}});
  }
  answers.push(body);
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:answer.text,sections:[],sources:[],followUp:null})}]}],usage:{input_tokens:10,output_tokens:2}});
 }) as typeof fetch;
 const fixture:ReturnType<typeof venueFixture>=venueFixture(context,provider);
 fixture.insert('telegram-default','conversation',{title:'Telegram',messageCount:0});
 let update=0;
 /** The production Telegram entry: one durable turn per bot update, channel telegram, then ask(). */
 const telegram=async(prompt:string)=>{
  const outcome=await executeTurn({owner:'owner',conversationId:'telegram-default',key:`telegram:synthetic:${++update}`,requestHash:await turnFingerprint({owner:'owner',conversationId:'telegram-default',channel:'telegram',prompt}),channel:'telegram',retryFailed:true},turn=>ask('owner',prompt,false,undefined,'telegram-default',turnAskOptions('owner',turn,{deferMemoryJob:true})));
  assert.equal(outcome.kind,'completed',JSON.stringify(outcome));
  if(outcome.kind!=='completed')throw new Error('turn did not complete');
  return outcome.result;
 };
 const openClarification=async()=>{
  const request='Add an event to my calendar tomorrow';
  fixture.enqueue('prepare_calendar_booking',{request,contextMode:'new_event',...nulls,date:'2026-11-25'});
  const pending=await telegram(request);
  assert.equal(pending.completion.status,'needs_input',JSON.stringify(pending.reply));
  assert.match(pending.reply.summary,/^What time on Wed 25 Nov\?$/);assert.equal(fixture.assistant()?.actionIntent?.status,'needs_input');
  return pending;
 };
 const writes=()=>fixture.requests.filter(request=>request.url.includes('googleapis.com')&&request.method!=='GET').length;
 const actions=()=>Number((fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get() as {n:number}).n);
 return {get fixture(){return fixture;},routed,answers,answer,telegram,openClarification,writes,actions};
}

test('RT24: an unrelated Telegram question is answered while a Calendar title and time clarification is open',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const pending=await h.openClarification();
 h.fixture.enqueue('answer_with_context',{request:RT24,needsCalculation:true});
 const result=await h.telegram(RT24);
 assert.equal(result.reply.summary,'49',JSON.stringify(result.reply));
 assert.notEqual(result.reply.summary,pending.reply.summary);
 assert.doesNotMatch(result.reply.summary,/called|what time|which day/i);
 assert.equal(h.routed.length,2,'an already-correct decision needs no retry');
 assert.equal(h.actions(),0);assert.equal(h.writes(),0);
});

test('RT24: a stale continue_event booking label or a direct reply never re-asks the paused event',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const pending=await h.openClarification();
 h.fixture.enqueue('prepare_calendar_booking',{request:RT24,contextMode:'continue_event',...nulls});
 h.fixture.enqueue('answer_with_context',{request:RT24,needsCalculation:true});
 const mislabelled=await h.telegram(RT24);
 assert.equal(mislabelled.reply.summary,'49',JSON.stringify(mislabelled.reply));
 h.fixture.enqueue('reply_directly',{reply:'49'});
 const direct=await h.telegram(RT24);
 assert.equal(direct.reply.summary,'49',JSON.stringify(direct.reply));
 assert.notEqual(direct.reply.summary,pending.reply.summary);
 // A field-less "new event" label must not open a second clarification either.
 h.fixture.enqueue('prepare_calendar_booking',{request:RT24,contextMode:'new_event',...nulls});
 h.fixture.enqueue('answer_with_context',{request:RT24,needsCalculation:true});
 const relabelled=await h.telegram(RT24);
 assert.equal(relabelled.reply.summary,'49',JSON.stringify(relabelled.reply));
 assert.equal(h.routed.length,6,'only the two misclassified turns are re-routed');
 for(const index of [2,5]){
  assert.deepEqual(h.routed[index].tools.toSorted(),readTools);
  assert.deepEqual(h.routed[index].input,{message:RT24,recentTurns:[],attachments:[]});
 }
 assert.equal(h.fixture.decisions.length,0);assert.equal(h.actions(),0);assert.equal(h.writes(),0);
});

test('the paused Calendar clarification resumes after RT24 and still needs approval',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 await h.openClarification();
 h.fixture.enqueue('answer_with_context',{request:RT24,needsCalculation:true});
 assert.equal((await h.telegram(RT24)).reply.summary,'49');
 assert.equal(h.fixture.assistant()?.pausedEvent?.v,1,'the standalone answer is saved as a paused detour');
 // A short time answer mislabelled as a direct reply is still forced back to the event.
 h.fixture.enqueue('reply_directly',{reply:'Sure'});
 h.fixture.enqueue('prepare_calendar_booking',{request:'7pm to 8pm',contextMode:'continue_event',...nulls,startTime:'19:00',endTime:'20:00'});
 const time=await h.telegram('7pm to 8pm');
 assert.equal(time.completion.status,'needs_input',JSON.stringify(time.reply));
 assert.match(time.reply.summary,/from 7pm to 8pm\. What should I call it\?$/,JSON.stringify(time.reply));
 assert.deepEqual(h.routed.at(-1)?.tools.toSorted(),bookingTools,'the follow-up offers booking or clarification');
 h.fixture.enqueue('prepare_calendar_booking',{request:'Dinner with Sam',contextMode:'continue_event',...nulls,title:'Dinner with Sam'});
 const drafted=await h.telegram('Dinner with Sam');
 assert.doesNotMatch(drafted.reply.summary,/^49$/);
 assert.equal(h.actions(),1,JSON.stringify(drafted.reply));
 const action=JSON.parse(String((h.fixture.sqlite.prepare("SELECT data FROM records WHERE kind='action'").get() as {data:string}).data)) as Data;
 assert.equal(action.status,'draft','the event is only drafted for approval');
 assert.match(JSON.stringify(action),/Dinner with Sam/);assert.match(JSON.stringify(action),/2026-11-25T19:00/);
 assert.equal(h.writes(),0,'nothing is written to Google before approval');
});

test('a fresh booking while a clarification is open is still a new event',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 await h.openClarification();
 const request='Schedule a new event "Board review" on 27 November 2026 from 2pm to 3pm';
 h.fixture.enqueue('prepare_calendar_booking',{request,contextMode:'new_event',...nulls,title:'Board review',date:'2026-11-27',startTime:'14:00',endTime:'15:00'});
 const drafted=await h.telegram(request);
 assert.equal(h.actions(),1,JSON.stringify(drafted.reply));
 const action=JSON.stringify(JSON.parse(String((h.fixture.sqlite.prepare("SELECT data FROM records WHERE kind='action'").get() as {data:string}).data)));
 assert.match(action,/Board review/);assert.match(action,/2026-11-27T14:00/);assert.doesNotMatch(action,/2026-11-25/);
 assert.equal(h.writes(),0);
});

test('standalone requests are separated from event follow-ups',async()=>{
 const {emptyEventState,isStandaloneRequest}=await import('../lib/oron/calendar-event-state.ts');
 const state=emptyEventState('Europe/London');
 const standalone=[RT24,'What is the capital of France','Who won the 1966 World Cup?','Is Paris bigger than Rome?','Explain recursion briefly','Translate "bonjour" to English','Who wrote "Dune"?','Write a haiku about rain','Reply with just OK','12 * 4',
  // Generic words such as time, calendar, day, long or name do not make a question an event follow-up.
  'What time is it in Tokyo?','Which calendar app supports offline access?','How long is a marathon?','What day is Christmas?','How many minutes are in 3 hours?','What should I name my cat?','What is a good morning routine?'];
 const followUps=['Dinner with Sam','Dinner with Sam?','"What is next?"','call it "What is next?"','Team sync','7pm','7','from 7 to 9pm','tomorrow','Friday','how about Friday','what about 7?','What about tomorrow at 3?','is 8 ok?','for 2 hours','1 hour','Lunch at Dishoom','can it be at the office?','King’s College','make it blue','ok','yes','thanks','what time?','which day?','When does the meeting start?','What is the address of the Eiffel Tower?','Would "Team Sync" work?','"12 * 4"'];
 for(const message of standalone)assert.equal(isStandaloneRequest(message,state,NOW),true,message);
 for(const message of followUps)assert.equal(isStandaloneRequest(message,state,NOW),false,message);
});

test('a self-contained question that only shares a generic word with the event is not absorbed',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const pending=await h.openClarification();
 const tokyo='What time is it in Tokyo?';
 h.answer.text='It is 7pm in Tokyo';
 h.fixture.enqueue('prepare_calendar_booking',{request:tokyo,contextMode:'continue_event',...nulls});
 h.fixture.enqueue('answer_with_context',{request:tokyo});
 const result=await h.telegram(tokyo);
 assert.equal(result.reply.summary,'It is 7pm in Tokyo',JSON.stringify(result.reply));
 assert.notEqual(result.reply.summary,pending.reply.summary);
 assert.deepEqual(h.routed.at(-1)?.tools.toSorted(),readTools);
 assert.equal(h.fixture.assistant()?.pausedEvent?.v,1);
 assert.equal(h.fixture.decisions.length,0);assert.equal(h.actions(),0);assert.equal(h.writes(),0);
});

test('a contextual question that supplies slot values still continues the event',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 await h.openClarification();
 const followUp='What about tomorrow at 3?';
 h.fixture.enqueue('reply_directly',{reply:'Sure'});
 h.fixture.enqueue('prepare_calendar_booking',{request:followUp,contextMode:'continue_event',...nulls,date:'2026-11-25'});
 const result=await h.telegram(followUp);
 assert.equal(result.completion.status,'needs_input',JSON.stringify(result.reply));
 assert.match(result.reply.summary,/3am or 3pm/,JSON.stringify(result.reply));
 assert.deepEqual(h.routed.at(-1)?.tools.toSorted(),bookingTools,'the mislabelled follow-up offers booking or clarification');
 assert.equal(h.fixture.assistant()?.actionIntent?.status,'needs_input');
 assert.equal(h.answers.length,0);assert.equal(h.actions(),0);assert.equal(h.writes(),0);
});

test('with no router the legacy booking fallbacks do not absorb a standalone request',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const pending=await h.openClarification();
 const env=(globalThis as unknown as {__oronVenueEnv:Data}).__oronVenueEnv,previous=env.MODEL_FIRST_ROUTER;
 env.MODEL_FIRST_ROUTER='false';(context as unknown as Context).after(()=>{env.MODEL_FIRST_ROUTER=previous;});
 const result=await h.telegram(RT24);
 assert.equal(result.reply.summary,'49',JSON.stringify(result.reply));
 assert.notEqual(result.reply.summary,pending.reply.summary);
 assert.equal(h.routed.length,1,'only the opening request used the router');
 assert.equal(h.fixture.assistant()?.pausedEvent?.v,1);
 // The same no-router path still continues the event for a real answer.
 const time=await h.telegram('7pm to 8pm');
 assert.equal(time.completion.status,'needs_input',JSON.stringify(time.reply));
 assert.match(time.reply.summary,/from 7pm to 8pm\. What should I call it\?$/,JSON.stringify(time.reply));
 assert.equal(h.actions(),0);assert.equal(h.writes(),0);
});

test('an older pending-booking turn does not absorb a standalone request, with or without the router',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const request='Book dinner with Sam on 25 November 2026',question='What time should “Dinner with Sam” start on Wed 25 Nov?';
 h.fixture.insert('legacy-user','message',{conversationId:'telegram-default',role:'user',content:request},NOW-120_000);
 h.fixture.insert('legacy-assistant','message',{conversationId:'telegram-default',role:'assistant',content:{summary:question},completion:{status:'needs_input'},booking:{pending:true,request,slot:null,options:[],title:'Dinner with Sam',location:null,description:null,omitted:[],missing:'time'}},NOW-60_000);
 h.fixture.enqueue('prepare_calendar_booking',{request:RT24,contextMode:'continue_event',...nulls});
 h.fixture.enqueue('answer_with_context',{request:RT24});
 const routed=await h.telegram(RT24);
 assert.equal(routed.reply.summary,'49',JSON.stringify(routed.reply));
 h.fixture.sqlite.prepare("DELETE FROM records WHERE kind='message' AND id NOT IN ('legacy-user','legacy-assistant')").run();
 const env=(globalThis as unknown as {__oronVenueEnv:Data}).__oronVenueEnv,previous=env.MODEL_FIRST_ROUTER;
 env.MODEL_FIRST_ROUTER='false';(context as unknown as Context).after(()=>{env.MODEL_FIRST_ROUTER=previous;});
 const unrouted=await h.telegram(RT24);
 assert.equal(unrouted.reply.summary,'49',JSON.stringify(unrouted.reply));
 assert.equal(h.routed.length,2);assert.equal(h.actions(),0);assert.equal(h.writes(),0);
});

test('failed booking re-selection sends a retry and a later owner reply resumes the same event',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const pending=await h.openClarification();
 const followUp='7pm to 8pm, call it Dinner QA';
 h.fixture.enqueue('reply_directly',{reply:'sure'});
 h.fixture.enqueue('router_http_error',{status:503});
 h.fixture.enqueue('router_http_error',{status:503});
 const retry=await h.telegram(followUp);
 assert.equal(retry.completion.status,'needs_input');
 assert.equal(retry.route.reason,'calendar_routing_retry');
 assert.match(retry.reply.summary,/try it again/i);
 assert.equal(h.fixture.assistant()?.pausedEvent?.eventTurnId,pending.id);
 assert.equal(h.actions(),0);
 assert.equal(h.fixture.requests.filter(request=>request.url.includes('www.googleapis.com')).length,0);
 const stages=h.fixture.assistant()?.modelAccounting?.stages as {stage:string;status:string}[];
 assert.deepEqual(stages.map(stage=>[stage.stage,stage.status]),[['intent_dispatch','completed'],['intent_dispatch','failed']]);
 h.fixture.enqueue('prepare_calendar_booking',{request:followUp,contextMode:'continue_event',...nulls,startTime:'19:00',endTime:'20:00',title:'Wrong model title'});
 const resumed=await h.telegram(followUp);
 assert.equal(resumed.completion.status,'approval_required');
 assert.equal(h.actions(),1);
 const {data}=h.fixture.sqlite.prepare("SELECT data FROM records WHERE kind='action'").get() as {data:string};
 assert.match(data,/Dinner QA/);assert.match(data,/2026-11-25T19:00/);assert.doesNotMatch(data,/Wrong model title/);
 assert.equal(h.writes(),0);
});

test('a model-selected clarification can pause a Calendar event without rewriting it',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const pending=await h.openClarification();
 const followUp='7pm to 8pm, call it Dinner QA';
 h.fixture.enqueue('reply_directly',{reply:'sure'});
 h.fixture.enqueue('clarify_request',{question:'Can you send the time again?'});
 const clarification=await h.telegram(followUp);
 assert.equal(clarification.reply.summary,'Can you send the time again?');
 assert.equal(h.fixture.assistant()?.pausedEvent?.eventTurnId,pending.id);
 assert.equal(h.actions(),0);assert.equal(h.writes(),0);
 assert.equal(h.answers.length,0);
});
