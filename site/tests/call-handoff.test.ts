import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {groceryFixture} from './grocery-basket-fixture.ts';
const {callHandoffTurn}=await import('../lib/oron/call-handoff.ts');
import {normalizeAssistantReply,normalizeModelReply} from '../lib/oron/format.ts';
const {db,saveSettings,seal}=await import('../lib/oron/store.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {ukCallNumber}=await import('../lib/oron/call-number.ts');
const owner='private-owner';
const mobile='+447700900123';
const readScope='https://www.googleapis.com/auth/contacts.readonly';

test('model-selected handoffs keep private destinations local and retain the original review across a question',async t=>{
 const f=await groceryFixture();t.after(f.close);
 Object.assign(env,{MODEL_FIRST_ROUTER:'true',OPENAI_API_KEY:'handoff-test'});
 const choices:Array<{offered:string;name?:string;args?:object}>=[];
 const requests:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal(new URL(String(input)).hostname,'api.openai.com','handoff routing does not contact the provider');
  const next=choices.shift();assert.ok(next);
  const body=JSON.parse(String(init?.body));
  assert.deepEqual(JSON.parse(body.input).recentTurns,[]);
  assert.doesNotMatch(body.input,/7700.?900123|447700900123|Private Fixture Road/);
  assert.deepEqual(body.tools.map((tool:{name:string})=>tool.name).sort(),['clarify_request',next.offered].sort());
  requests.push(next.offered);
  return Response.json({output:[{type:'function_call',name:next.name??next.offered,arguments:JSON.stringify(next.args??{})}]});
 });
 choices.push({offered:'prepare_call_handoff'});
 assert.equal((await f.ask('Call +44 7700 900123')).callHandoff,undefined);
 choices.push({offered:'prepare_call_handoff',name:'clarify_request',args:{question:'Can you repeat that?'}});
 const clarified=await f.ask('Prepare call link');
 assert.match(clarified.summary,/repeat/);
 assert.equal(clarified.callHandoff,undefined);
 assert.equal((await conversationStore(db()).get(owner,f.room.id))?.preview,'Private call handoff');
 choices.push({offered:'prepare_call_handoff'});
 assert.equal((await f.ask('Prepare call link')).callHandoff?.number,mobile);
 choices.push({offered:'prepare_ride_handoff'});
 const ride=await f.ask('Call a taxi from 15 Private Fixture Road to British Museum');
 assert.equal(ride.sources.length,0);
 assert.match(JSON.stringify(ride.sections),/Private Fixture Road/);
 choices.push({offered:'prepare_ride_handoff'});
 const rideLink=await f.ask('Prepare Uber link');
 assert.match(rideLink.sources[0]?.url??'',/^https:\/\/m\.uber\.com\//);
 assert.equal(requests.length,5);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM records WHERE kind IN ('action','job','auto-memory')").get()?.n,0);
});

test('typed handoff selector cannot add authorization before a shop or booking is read',async t=>{
 const f=await groceryFixture();t.after(f.close);
 Object.assign(env,{MODEL_FIRST_ROUTER:'true',OPENAI_API_KEY:'handoff-test'});
 const choices=['scout_grocery_basket','review_appointment_handoff'];
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal(new URL(String(input)).hostname,'api.openai.com');
  const next=choices.shift();assert.ok(next);
  const body=JSON.parse(String(init?.body));
  assert.deepEqual(body.tools.map((tool:{name:string})=>tool.name).sort(),['clarify_request',next].sort());
  return Response.json({output:[{type:'function_call',name:next,arguments:next==='scout_grocery_basket'?'{"approved":true}':'{}'}]});
 });
 const rejected=await f.api('Prepare grocery basket with 500g jumbo oats');
 assert.equal(rejected.status,502);
 assert.match(await rejected.text(),/invalid workspace tool/i);
 const link=await f.ask('Book an appointment at https://booking.example/appointments');
 assert.deepEqual(link.sources,[{title:'Provided booking page',url:'https://booking.example/appointments'}]);
 assert.equal(choices.length,0);
 assert.equal(f.requests.length,0);
});

test('owner web chat reviews a typed phone locally, binds the link to that chat, and skips auto memory',async t=>{
 const f=await groceryFixture();t.after(f.close);
 const review=await f.ask('Could you call +44 7700 900123?');
 assert.equal(review.callHandoff,undefined);assert.deepEqual(review.sources,[]);
 assert.match(JSON.stringify(review.sections),/447700900123/);
 assert.equal((await f.api('Prepare call link',f.room.id,'student-a')).status,403);
 const other=await conversationStore(db()).create(owner);
 assert.equal((await f.ask('Prepare call link',other.id)).callHandoff,undefined);
 const linked=await f.ask('Prepare call link');
 assert.equal(linked.callHandoff?.number,mobile);assert.deepEqual(linked.sources,[]);
 assert.equal(normalizeAssistantReply(linked).callHandoff?.number,mobile);
 assert.equal(normalizeModelReply(linked).callHandoff,undefined);
 assert.equal((await f.ask('Prepare call link')).callHandoff,undefined);
 assert.equal((await conversationStore(db()).get(owner,f.room.id))?.preview,'Private call handoff');
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM records WHERE kind IN ('action','job','task-capture','auto-memory')").get()!.n,0);
 assert.equal(f.requests.length,0);
});

test('rejects service/short/premium numbers, extensions, notes, ambiguous text, expired and cancelled requests',async()=>{
 assert.equal(ukCallNumber(mobile+'\n'),null);
 for(const dest of ['112','999','+44999','020 7946 0000','+44 9000 000000','+44 7000 900123','+44 7700 900123 x55','+44 7700 900123;ext=3','+44 7700 900123#4','+44 7700 900123 or +44 7700 900124','Ava, gate code 3456','police','Ava about lunch','Ava emergency','friend\nnotes in the file']){
  const result=await callHandoffTurn(owner,'Call '+dest);assert.ok(result);assert.equal(result.pending,undefined,dest);assert.equal(result.reply.callHandoff,undefined,dest);
 }
 for(const prompt of ['Call it a day','Call a taxi','Find a train','Phone bill refund'])assert.equal(await callHandoffTurn(owner,prompt),null,prompt);
 const a=await callHandoffTurn(owner,'Call +44 20 7946 0000',undefined,1000);
 assert.equal((await callHandoffTurn(owner,'Prepare call link',a?.pending,601000))?.reply.callHandoff,undefined);
 assert.equal((await callHandoffTurn(owner,'Cancel call',a?.pending,1001))?.pending,undefined);
 assert.throws(()=>normalizeAssistantReply({...a!.reply,callHandoff:{number:mobile+';ext=9',expires:123456}}));
});

test('saved contact requires explicit People read and exact named single number, then checks again at confirmation',async t=>{
 const f=await groceryFixture(false);t.after(f.close);
 const token=await seal('synthetic-people-token',owner);
 const settings={googleAccessToken:token,googleExpires:Date.now()+3_600_000,googleConnectionId:'test-connection',googleScopes:[readScope]};
 await saveSettings(owner,settings);
 const logs:string[]=[];
 let name='Ava Example', phones=['+44 7700 900123'],duplicate=false,rotate=false;
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const u=new URL(String(input));assert.equal(u.origin,'https://people.googleapis.com');assert.equal(init?.method||'GET','GET');
  assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer synthetic-people-token');
  const person={resourceName:'people/c123',names:[{displayName:name}]};
  logs.push(u.pathname+'?'+u.searchParams.toString());
  if(u.pathname==='/v1/people:searchContacts'){
   assert.equal(u.searchParams.get('readMask'),'names');
   assert.ok(['','Ava Example'].includes(u.searchParams.get('query')!));
   return Response.json({results:u.searchParams.get('query')?[{person},...(duplicate?[{person:{...person,resourceName:'people/c456'}}]:[])]:[]});
  }
  assert.equal(u.pathname,'/v1/people/c123');assert.equal(u.searchParams.get('personFields'),'names,metadata,phoneNumbers');
  if(rotate)await saveSettings(owner,{...settings,googleConnectionId:'rotated'});
  return Response.json({...person,phoneNumbers:phones.map(value=>({value})),biographies:[{value:'private provider note'}]});
 });
 const start=async()=>{const prompt=await f.ask('Call Ava Example');assert.equal(prompt.callHandoff,undefined);return f.ask('Look up contact for call');};
 const pending=await f.ask('Call Ava Example in my Google contacts');assert.match(pending.summary,/Search Google Contacts/);assert.equal(logs.length,0);
 let review=await f.ask('Look up contact for call');assert.equal(logs.length,3);assert.equal(review.callHandoff,undefined);assert.match(JSON.stringify(review.sections),/Ava Example/);
 assert.doesNotMatch(JSON.stringify(review),/private provider note/);
 assert.equal((await f.ask('Prepare call link')).callHandoff?.number,mobile);assert.equal(logs.length,6);
 await start();phones=['+44 7700 900124'];assert.equal((await f.ask('Prepare call link')).callHandoff,undefined);
 phones=['+44 7700 900123','+44 7700 900124'];assert.deepEqual((await start()).sections,[]);
 phones=['+44 7700 900123 ext 3'];assert.deepEqual((await start()).sections,[]);
 phones=['+44 7700 900123'];duplicate=true;assert.deepEqual((await start()).sections,[]);
 duplicate=false;name='Ava Example-Smith';assert.deepEqual((await start()).sections,[]);
 name='Ava Example';review=await start();assert.ok(review.sections.length);
 await saveSettings(owner,{...settings,googleScopes:[]});const n=logs.length;
 assert.equal((await f.ask('Prepare call link')).callHandoff,undefined);assert.equal(logs.length,n);
 await saveSettings(owner,settings);await start();rotate=true;assert.equal((await f.ask('Prepare call link')).callHandoff,undefined);
 rotate=false;await saveSettings(owner,settings);await start();
 f.onNext("UPDATE records SET data=json_set(data,'$.title'",()=>{
  f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.googleScopes',json_array()) WHERE key=?").run('settings:'+owner);
 });
 assert.equal((await f.api('Prepare call link')).status,409);
 const saved=await conversationStore(db()).messages(owner,f.room.id,null,3);
 assert.equal(saved?.messages.at(-1)?.content && JSON.stringify(saved.messages.at(-1)!.content).includes('"callHandoff"'),false);
});
