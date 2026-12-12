import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {contactsApi,googleFixture} from './student-google-calendar-fixture.ts';

const chat='/api/student-workspace/chat',access='/api/student-workspace-access';
const a='student-a',b='student-b',subA='fixture-chat-contact-a',subB='fixture-chat-contact-b';
type ContactLookup=
 |{state:'not-enabled'|'disconnected'|'unavailable'|'clarify'}
 |{state:'ambiguous'|'limited'|'missing';checkedAt:number}
 |{state:'verified';checkedAt:number;match:{name:string;emails?:string[]}};
type Chat={messages:{id:string;role:'user'|'assistant';text:string}[];review:null|{id:string;stage:string;expiresAt:number;fields:unknown};contactLookup?:ContactLookup};

const person=(id:string,name:string,emails:string[]=[])=>({resourceName:'people/'+id,names:[{displayName:name,metadata:{source:{type:'CONTACT'}}}],emailAddresses:emails.map(value=>({value,metadata:{source:{type:'CONTACT'}}}))});

function setup(t:TestContext){
 const f=googleFixture();t.after(f.close);f.enableContacts();f.allowGoals([a,b]);
 const wait=globalThis.setTimeout;
 t.mock.method(globalThis,'setTimeout',(fn:(...args:unknown[])=>void,ms?:number,...args:unknown[])=>wait(fn,ms===3000?0:ms,...args));
 const op=(actor:string,body:object)=>f.request(actor,contactsApi,'POST',body);
 const status=async(actor:string)=>(await (await f.request(actor,contactsApi)).json()) as {phase:string;version:string};
 async function connect(actor:string,sub:string){
  const started=await op(actor,{operation:'start'});assert.equal(started.status,200,await started.clone().text());
  const callback=f.approvalPath(new URL((await started.json() as {url:string}).url),sub);
  assert.equal((await f.request(actor,callback)).status,303);const pending=await status(actor);assert.equal(pending.phase,'review');
  assert.equal((await op(actor,{operation:'confirm',version:pending.version})).status,200);return (await status(actor)).version;
 }
 return {...f,op,status,connect};
}

function send(text:string){return {operation:'send',requestId:crypto.randomUUID(),text,timeZone:'Europe/London'};}
async function post(f:ReturnType<typeof setup>,actor:string,text:string,status=200){
 const response=await f.request(actor,chat,'POST',send(text));assert.equal(response.status,status,await response.clone().text());return response;
}
async function lookup(f:ReturnType<typeof setup>,actor:string,text:string){
 const response=await post(f,actor,text);const result=await response.json() as Chat;assert.ok(result.contactLookup,'the ordinary chat envelope carries an ephemeral contact result');return {chat:result,lookup:result.contactLookup};
}

test('explicit contact chat lookups verify current selected data without history, proofs, or peer leakage',async t=>{
 const f=setup(t);await f.connect(a,subA);await f.connect(b,subB);
 f.peopleResponse((url,sub)=>{
  const query=url.searchParams.get('query');if(!query)return Response.json({});
  const email=url.searchParams.get('readMask')?.includes('emailAddresses');
  const own=sub===subA?{id:'maya-a',name:'Maya Chen',email:'maya.a@example.test'}:{id:'maya-b',name:'Maya Chen',email:'maya.b@example.test'};
  return Response.json({results:[{person:person(own.id,own.name,email?[own.email]:[])}]});
 });
 f.peopleGetResponse((url,sub)=>{
  const own=sub===subA?{id:'maya-a',email:'maya.a@example.test'}:{id:'maya-b',email:'maya.b@example.test'};
  assert.equal(url.pathname,'/v1/people/'+own.id);return Response.json({...person(own.id,'Maya Chen',[own.email]),metadata:{sources:[{type:'CONTACT',id:own.id}]}});
 });
 const draft=await post(f,a,'Capture a commitment: Draft the history essay by 2030-06-17 at 16:00 Europe/London.');
 const before=await draft.json() as Chat;assert.equal(before.review?.stage,'draft');
 const chatKeys=JSON.stringify(f.sqlite.prepare("SELECT key,value FROM keys WHERE key GLOB 'student-web-chat:*'").all());
 const noEmail=await lookup(f,a,'Find Maya Chen in my contacts');
 assert.deepEqual(noEmail.lookup?.state==='verified'?noEmail.lookup.match:undefined,{name:'Maya Chen'});assert.ok(noEmail.lookup&&'checkedAt'in noEmail.lookup&&Number.isFinite(noEmail.lookup.checkedAt));
 assert.deepEqual(noEmail.chat.messages,before.messages);assert.deepEqual(noEmail.chat.review,before.review,'read-only lookup preserves a separate pending task');
 const email=await lookup(f,a,"What’s Maya Chen’s email?");
 assert.deepEqual(email.lookup?.state==='verified'?email.lookup.match:undefined,{name:'Maya Chen',emails:['maya.a@example.test']});
 const peer=await lookup(f,b,"What’s Maya Chen’s email?");
 assert.deepEqual(peer.lookup?.state==='verified'?peer.lookup.match:undefined,{name:'Maya Chen',emails:['maya.b@example.test']});
 for(const result of [noEmail.lookup,email.lookup,peer.lookup])assert.doesNotMatch(JSON.stringify(result),/selection|people\/|maya-[ab]|fixture-access|fixture-refresh/);
 assert.equal(JSON.stringify(f.sqlite.prepare("SELECT key,value FROM keys WHERE key GLOB 'student-web-chat:*'").all()),chatKeys,'the query and provider result are never saved as conversation history');
 assert.equal(Number(f.sqlite.prepare("SELECT COUNT(*) n FROM records WHERE kind IN ('action','workflow-request','workflow-run')").get()?.n??0),0,'contact reads have no action or workflow side effect');
 assert.equal(f.contentCalls.length,0);assert.equal(f.inserts.length,0);
});

test('contact chat distinguishes explicit ambiguity, caps, absence, unavailable reads, disabled access, and clarification',async t=>{
 const f=setup(t);await f.connect(a,subA);let scenario='ambiguous';
 f.peopleResponse(url=>{
  if(!url.searchParams.get('query'))return Response.json({});
  if(scenario==='ambiguous')return Response.json({results:[{person:person('one','Maya Chen')},{person:person('two','Maya Chen')} ]});
  if(scenario==='limited')return Response.json({results:Array.from({length:10},(_,index)=>({person:person(String(index),index===0?'Maya Chen':'Maya '+index)}))});
  if(scenario==='missing')return Response.json({results:[]});
  if(scenario==='failure')throw new Error('synthetic provider failure');
  return Response.json({});
 });
 for(const [next,expected] of [['ambiguous','ambiguous'],['limited','limited'],['missing','missing'],['failure','unavailable']] as const){
  scenario=next;const result=await lookup(f,a,'Find Maya Chen in my contacts');assert.equal(result.lookup?.state,expected);if(expected!=='unavailable')assert.ok(result.lookup&&'checkedAt'in result.lookup&&Number.isFinite(result.lookup.checkedAt));
 }
 const clarify=await lookup(f,a,"What’s Maya Chen’s email and send it to Joe?");assert.deepEqual(clarify.lookup,{state:'clarify'});
 const reads=f.peopleGetCalls.length;f.config.STUDENT_CONTACTS_PARTICIPANTS=JSON.stringify([a]);
 const disabled=await lookup(f,b,'Find Maya Chen in my contacts');assert.deepEqual(disabled.lookup,{state:'not-enabled'});assert.equal(f.peopleGetCalls.length,reads,'disabled chat access never reaches a provider');
});

test('connection or grant changes during a contact chat lookup discard the pending provider result',async t=>{
 const f=setup(t),version=await f.connect(a,subA);let disconnect=true;
 f.peopleResponse(async url=>{
  if(!url.searchParams.get('query'))return Response.json({});
  if(disconnect){disconnect=false;assert.equal((await f.op(a,{operation:'disconnect',version})).status,200);}
  return Response.json({results:[{person:person('maya','Maya Chen',['maya@example.test'])}]});
 });
 const changed=await lookup(f,a,"What’s Maya Chen’s email?");assert.deepEqual(changed.lookup,{state:'unavailable'});
 assert.deepEqual((await lookup(f,a,"What’s Maya Chen’s email?")).lookup,{state:'disconnected'});
 const replacement=await f.connect(a,subA);
 f.peopleResponse(url=>Response.json(url.searchParams.get('query')?{results:[{person:person('maya','Maya Chen',['maya@example.test'])}]}:{}));
 f.peopleGetResponse(()=>Response.json({...person('maya','Maya Lee',['maya@example.test']),metadata:{sources:[{type:'CONTACT',id:'maya'}]}}));
 assert.deepEqual((await lookup(f,a,"What’s Maya Chen’s email?")).lookup,{state:'unavailable'},'a changed provider record cannot be returned from the old search proof');
 f.peopleResponse(async url=>{
  if(!url.searchParams.get('query'))return Response.json({});
  const revoked=await f.request('private-owner',access,'POST',{actor:a,active:false,generation:null});assert.equal(revoked.status,200);
  return Response.json({results:[{person:person('maya','Maya Chen',['maya@example.test'])}]});
 });
 const denied=await post(f,a,'Find Maya Chen in my contacts',404);assert.doesNotMatch(await denied.text(),/Maya|example|people/);
 assert.equal((await f.op(a,{operation:'disconnect',version:replacement})).status,404);
});
