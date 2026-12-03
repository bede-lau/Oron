import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import type {AssistantReply} from '../lib/oron/format.ts';
import {groceryFixture} from './grocery-basket-fixture.ts';
const {db}=await import('../lib/oron/store.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const owner='private-owner';

type ToolChoice={name:string;args?:object};
type ModelRequest={input:unknown;tools:{name:string}[]};

test('ride outcomes persist per chat, require the latest exact ID and stay private and provider-free',async t=>{
 const f=await groceryFixture();
 const originalFetch=globalThis.fetch;
 t.after(()=>{globalThis.fetch=originalFetch;f.close();});
 Object.assign(env,{MODEL_FIRST_ROUTER:'true',OPENAI_API_KEY:'synthetic-ride-outcome-test'});
 const choices:ToolChoice[]=[];
 const modelInputs:string[]=[];
 const modelCalls:string[]=[];
 globalThis.fetch=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input));
  assert.equal(url.origin,'https://api.openai.com','ride outcome must not contact any ride or data provider');
  assert.equal(url.pathname,'/v1/responses');
  const body=JSON.parse(String(init?.body)) as ModelRequest;
  const choice=choices.shift();assert.ok(choice,'unexpected model request');
  const serialized=JSON.stringify(body.input);
  modelInputs.push(serialized);modelCalls.push(choice.name);
  assert.ok(body.tools.some(tool=>tool.name===choice.name),`expected ${choice.name} to be offered`);
  return Response.json({output:[{type:'function_call',name:choice.name,arguments:JSON.stringify(choice.args??{})}]});
 };

 const chats=conversationStore(db());
 const first=await chats.create(owner);
 const api=(message:string,conversationId=first.id,actor=owner,requestId=crypto.randomUUID())=>
  f.request(actor,'/api/chat','POST',{message,conversationId,requestId});
 const ask=async(message:string,conversationId=first.id)=>{
  const response=await api(message,conversationId),data=await response.json() as {reply:AssistantReply};
  assert.equal(response.status,200,JSON.stringify(data));return data.reply;
 };
 const text=(reply:AssistantReply)=>JSON.stringify({summary:reply.summary,sections:reply.sections,sources:reply.sources});
 const rideSideEffectCount=()=>Number(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE owner=? AND kind IN ('task-capture','action','job','auto-memory')").get(owner)!.n);
 const pickId=(reply:AssistantReply)=>{
  const found=[...text(reply).matchAll(/Ride outcome ([a-f0-9]{16}): booked/gi)].map(match=>match[1]);
  assert.equal(found.length,1,'only the prepared response should expose one generated report ID');
  return found[0];
 };

 choices.push({name:'prepare_ride_handoff'});
 const review=await ask('Get an Uber from Synthetic Cedar Station to Synthetic Oak Station');
 assert.match(text(review),/Synthetic Cedar Station/);assert.match(text(review),/Synthetic Oak Station/);
 assert.doesNotMatch(text(review),/Ride outcome [a-f0-9]{16}/i);
 assert.deepEqual(review.sources,[]);

 choices.push({name:'prepare_ride_handoff'});
 const prepared=await ask('Prepare Uber link');
 const firstId=pickId(prepared);
 assert.match(text(prepared),/not booked/);assert.match(text(prepared),/unsure/);
 assert.match(text(prepared),/your choice|you choose|confirm the fare/i);
 assert.match(text(prepared),/cannot verify Uber|can’t verify Uber/i);
 assert.equal(prepared.sources.length,1);assert.equal(new URL(prepared.sources[0].url).origin,'https://m.uber.com');
 assert.equal(rideSideEffectCount(),0,'preparing a ride handoff creates no task, action, job, or auto-memory');

 // A normal model-routed turn intervenes. Its context must contain the private
 // marker only, not the reviewed places or the generated handoff ID.
 choices.push({name:'reply_directly',args:{reply:'anytime'}});
 assert.match((await ask('Thanks!')).summary,/anytime/i);
 const unrelatedSideEffects=rideSideEffectCount();
 const afterThanks=modelInputs.at(-1)!;
 assert.doesNotMatch(afterThanks,/Synthetic Cedar Station|Synthetic Oak Station/);
 assert.doesNotMatch(afterThanks,new RegExp(firstId,'i'));

 choices.push({name:'read_ride_handoff_outcome'});
 const statusResponse=await api('Check my last ride handoff',first.id);
 assert.equal(statusResponse.status,200);
 const status=(await statusResponse.json() as {reply:AssistantReply}).reply;
 assert.match(text(status),/No outcome has been reported yet/i);
 assert.match(text(status),new RegExp(firstId,'i'));
 assert.deepEqual(status.sources,[]);assert.doesNotMatch(text(status),/https?:\/\//i);
 assert.equal(modelCalls.at(-1),'read_ride_handoff_outcome');
 assert.equal(choices.length,0,'status lookup goes through the model');

 const other=await chats.create(owner);
 choices.push({name:'read_ride_handoff_outcome'});
 const otherStatus=await ask('Check my last ride handoff',other.id);
 assert.match(otherStatus.summary,/don’t have a recent Uber handoff/i);
 choices.push({name:'record_ride_handoff_outcome'});
 const crossChatReport=await api(`Ride outcome ${firstId}: booked`,other.id);
 assert.equal(crossChatReport.status,200);
 assert.match((await crossChatReport.text()),/don’t have a recent Uber handoff/i);
 assert.equal(choices.length,0);
 assert.equal((await api('Prepare Uber link',first.id,'student-a')).status,403);

 choices.push({name:'prepare_ride_handoff'});
 const secondReview=await ask('Get an Uber from Synthetic Elm Station to Synthetic Pine Station');
 assert.match(text(secondReview),/Synthetic Elm Station/);assert.match(text(secondReview),/Synthetic Pine Station/);
 choices.push({name:'prepare_ride_handoff'});
 const secondPrepared=await ask('Prepare Uber link');
 const secondId=pickId(secondPrepared);assert.notEqual(secondId,firstId);
 assert.equal(rideSideEffectCount(),unrelatedSideEffects,'preparing the second ride adds no side effects beyond the unrelated chat turn');

 choices.push({name:'record_ride_handoff_outcome'});
 const staleReport=await api(`Ride outcome ${firstId}: booked`,first.id);
 assert.equal(staleReport.status,200);
 const staleText=await staleReport.text();assert.match(staleText,/not the latest ride handoff/i);
 assert.doesNotMatch(staleText,/Saved your report that this ride was booked/i);
 const report=`Ride outcome ${secondId}: booked`;
 choices.push({name:'clarify_request',args:{question:'Do you want to record the outcome?'}});
 assert.match(text(await ask(report)),/Do you want to record the outcome/);
 choices.push({name:'read_ride_handoff_outcome'});
 assert.match(text(await ask(report)),/couldn’t check that ride outcome/i);
 choices.push({name:'read_ride_handoff_outcome'});
 const stillWaiting=await api('Check my last ride handoff',first.id);
 const stillWaitingText=await stillWaiting.text();
 assert.match(stillWaitingText,/No outcome has been reported yet/i);assert.match(stillWaitingText,new RegExp(secondId,'i'));

 choices.push({name:'record_ride_handoff_outcome'});
 const recorded=await api(report,first.id);
 assert.equal(recorded.status,200);
 const recordedText=await recorded.text();
 assert.match(recordedText,/You reported this ride as booked/i);
 assert.match(recordedText,/not a verified Uber booking|Uber has not confirmed it to Oron/i);
 assert.doesNotMatch(recordedText,/booked successfully|Uber confirmed/i);
 choices.push({name:'read_ride_handoff_outcome'});
 const confirmedStatus=await api('Check my last ride handoff',first.id);
 const confirmedText=await confirmedStatus.text();
 assert.match(confirmedText,/You reported this ride as booked/i);
 assert.match(confirmedText,/not a verified Uber booking|Uber has not confirmed it to Oron/i);
 assert.deepEqual(f.requests,[],'the endpoint must not fetch ride, booking, or evidence providers');
 assert.equal(choices.length,0,'every report and status request went through model dispatch');
 for(const input of modelInputs){
  assert.doesNotMatch(input,/Synthetic (?:Cedar|Oak|Elm|Pine) Station/);
  assert.doesNotMatch(input,new RegExp(firstId+'|'+secondId,'i'));
 }
 assert.equal(rideSideEffectCount(),unrelatedSideEffects,'status and report operations create no extra task, action, job, or auto-memory');

 const messages=(await chats.messages(owner,first.id))?.messages??[];
 const privateMessages=messages.filter(message=>message.privateRide===true);
 assert.ok(privateMessages.length>=4,'ride turns remain marked private in saved chat history');
 assert.ok(privateMessages.every(message=>message.privateCalculation===true));
});
