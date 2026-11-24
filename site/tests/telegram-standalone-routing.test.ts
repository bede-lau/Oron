import assert from 'node:assert/strict';
import test from 'node:test';
import type {Data} from '../lib/oron/store';
import {ask,venueFixture} from './calendar-venue-harness.ts';
const {executeTurn,turnAskOptions,turnFingerprint}=await import('../lib/oron/turns.ts');

const RT24='Oron routing test RT24. What is 14 + 35? Reply with just the number.';
const NOW=Date.UTC(2026,10,24,10,0);
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(o:{apis:'Date'[];now:number})=>void}}};
const nulls={title:null,date:null,startTime:null,endTime:null,durationMinutes:null,location:null,description:null,colour:null,venueSearchQuery:null};

function setup(context:Context){
 context.mock.timers.enable({apis:['Date'],now:NOW});
 const routed:{forced:boolean;tools:string[]}[]=[],answers:Data[]=[];
 const provider=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
  const body=JSON.parse(String(init?.body)) as Data;
  if(body.tool_choice==='required'){
   const tools=(body.tools as Data[]).map(tool=>String(tool.name));
   routed.push({forced:tools.length===1,tools});
   const decision=fixture.decisions.shift();assert.ok(decision,'each router call needs a fixture decision');
   if(decision.name==='router_http_error')return new Response('{}',{status:Number(decision.arguments.status)});
   assert.ok(tools.includes(decision.name),`router fixture ${decision.name} must be an offered tool`);
   return Response.json({output:[{type:'function_call',name:decision.name,arguments:JSON.stringify(decision.arguments)}],usage:{input_tokens:10,output_tokens:10}});
  }
  answers.push(body);
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'49',sections:[],sources:[],followUp:null})}]}],usage:{input_tokens:10,output_tokens:2}});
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
 return {get fixture(){return fixture;},routed,answers,telegram,openClarification,writes,actions};
}

test('RT24: an unrelated Telegram question is answered while a Calendar title and time clarification is open',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const pending=await h.openClarification();
 h.fixture.enqueue('answer_with_context',{request:RT24,needsCalculation:true});
 // Base behaviour: the label is discarded and the turn is force re-routed to the booking tool.
 h.fixture.enqueue('prepare_calendar_booking',{request:RT24,contextMode:'continue_event',...nulls});
 const result=await h.telegram(RT24);
 assert.equal(result.reply.summary,'49',JSON.stringify(result.reply));
 assert.notEqual(result.reply.summary,pending.reply.summary);
 assert.doesNotMatch(result.reply.summary,/called|what time|which day/i);
 assert.ok(!h.routed.some(call=>call.forced&&call.tools[0]==='prepare_calendar_booking'),'no forced booking re-route for a standalone request');
 assert.equal(h.actions(),0);assert.equal(h.writes(),0);
});

test('RT24: a stale continue_event booking label or a direct reply never re-asks the paused event',async context=>{
 const h=setup(context as unknown as Context);await h.fixture.connect();
 const pending=await h.openClarification();
 h.fixture.enqueue('prepare_calendar_booking',{request:RT24,contextMode:'continue_event',...nulls});
 const mislabelled=await h.telegram(RT24);
 assert.equal(mislabelled.reply.summary,'49',JSON.stringify(mislabelled.reply));
 h.fixture.enqueue('reply_directly',{reply:'49'});
 const direct=await h.telegram(RT24);
 assert.equal(direct.reply.summary,'49',JSON.stringify(direct.reply));
 assert.notEqual(direct.reply.summary,pending.reply.summary);
 assert.equal(h.routed.length,3,'one router call per turn, none forced');
 assert.ok(h.routed.every(call=>!call.forced));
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
 assert.ok(h.routed.at(-1)?.forced,'a real follow-up is still re-routed to the booking tool');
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
 const standalone=[RT24,'What is the capital of France','Who won the 1966 World Cup?','Is Paris bigger than Rome?','Explain recursion briefly','Translate "bonjour" to English','Write a haiku about rain','Reply with just OK','12 * 4'];
 const followUps=['Dinner with Sam','Dinner with Sam?','"What is next?"','call it "What is next?"','Team sync','7pm','7','from 7 to 9pm','tomorrow','Friday','how about Friday','what about 7?','is 8 ok?','for 2 hours','1 hour','Lunch at Dishoom','can it be at the office?','King’s College','make it blue','ok','yes','thanks','What time is it in Tokyo?'];
 for(const message of standalone)assert.equal(isStandaloneRequest(message,state,NOW),true,message);
 for(const message of followUps)assert.equal(isStandaloneRequest(message,state,NOW),false,message);
});
