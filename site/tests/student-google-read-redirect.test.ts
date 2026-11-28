import assert from 'node:assert/strict';
import test from 'node:test';
import {contactsApi,googleFixture,mailApi} from './student-google-calendar-fixture.ts';
const actor='student-a',sub='fixture-google-a-001';
const redirect=()=>new Response('{"error":"invalid_grant","items":[],"results":[]}',{status:302,headers:{location:'https://other.example/', 'content-type':'application/json'}});
function intercept(match:(url:URL,init?:RequestInit)=>boolean){
 const original=globalThis.fetch,seen:string[]=[];
 globalThis.fetch=async(input,init)=>{const url=new URL(input instanceof Request?input.url:String(input));
  if(match(url,init)){seen.push(url.href);assert.equal(init?.redirect,'manual');return redirect();}
  assert.notEqual(url.hostname,'other.example');return original(input,init);
 };
 return {seen,restore:()=>{globalThis.fetch=original;}};
}
async function connectService(f:ReturnType<typeof googleFixture>,path:string){
 const start=await f.request(actor,path,'POST',{operation:'start'});assert.equal(start.status,200);
 const approval=f.approvalPath(new URL((await start.json() as {url:string}).url),sub);
 assert.equal((await f.request(actor,approval)).status,303);
 const review=await (await f.request(actor,path)).json() as {version:string};
 assert.equal((await f.request(actor,path,'POST',{operation:'confirm',version:review.version})).status,200);
 return (await (await f.request(actor,path)).json() as {phase:string;version:string}).version;
}
test('redirected JWKS cannot be followed or accepted as signing keys',async t=>{
 const f=googleFixture();t.after(f.close);const flow=await f.begin(actor,sub);
 const hook=intercept(url=>url.hostname==='www.googleapis.com'&&url.pathname==='/oauth2/v3/certs');
 try{assert.equal((await f.request(actor,flow.path)).status,409);assert.equal(hook.seen.length,1);assert.equal((await f.status(actor)).phase,'disconnected');}
 finally{hook.restore();}
});
test('redirected OAuth token exchange and userinfo are unavailable, not accepted or treated as invalid grant',async t=>{
 const f=googleFixture();t.after(f.close);
 for(const host of ['oauth2.googleapis.com','openidconnect.googleapis.com']){
  const flow=await f.begin(actor,sub);const hook=intercept(url=>url.hostname===host);
  try{assert.equal((await f.request(actor,flow.path)).status,502);assert.equal(hook.seen.length,1);assert.equal((await f.status(actor)).phase,'disconnected');}
  finally{hook.restore();}
 }
 const connected=await f.connect(actor,sub);assert.equal(connected.phase,'connected');
});
test('redirected Calendar read and refresh retain the same connected grant',async t=>{
 const f=googleFixture();t.after(f.close);const connected=await f.connect(actor,sub,{short:true});
 const body={operation:'read',version:connected.version,day:'tomorrow',zone:'Europe/London'};
 let hook=intercept(url=>url.hostname==='oauth2.googleapis.com');
 try{assert.equal((await f.op(actor,body)).status,502);assert.equal(hook.seen.length,1);assert.equal((await f.status(actor)).version,connected.version);}
 finally{hook.restore();}
 hook=intercept(url=>url.hostname==='www.googleapis.com'&&url.pathname.endsWith('/events'));
 try{assert.equal((await f.op(actor,body)).status,502);assert.equal(hook.seen.length,1);assert.equal((await f.status(actor)).phase,'connected');}
 finally{hook.restore();}
 assert.equal((await f.op(actor,body)).status,200);
});
test('redirected Inbox list or message never appears empty and retains the Gmail grant',async t=>{
 const f=googleFixture();t.after(f.close);f.enableMail();const version=await connectService(f,mailApi);
 const body={operation:'read',version,mode:'recent'};
 for(const isMessage of [false,true]){
  const hook=intercept(url=>url.hostname==='gmail.googleapis.com'&&(url.pathname.endsWith('/messages')!==isMessage));
  try{assert.equal((await f.request(actor,mailApi,'POST',body)).status,502);assert.ok(hook.seen.length>=1);assert.equal((await (await f.request(actor,mailApi)).json() as {version:string}).version,version);}
  finally{hook.restore();}
 }
 assert.equal((await f.request(actor,mailApi,'POST',body)).status,200);
});
test('redirected Contacts warm-up never appears as no matches and retains the connection',async t=>{
 const f=googleFixture();t.after(f.close);f.enableContacts();const version=await connectService(f,contactsApi);
 const hook=intercept(url=>url.hostname==='people.googleapis.com');
 try{const response=await f.request(actor,contactsApi,'POST',{operation:'search',version,name:'Synthetic Person'});assert.equal(response.status,502);assert.equal(hook.seen.length,1);assert.equal((await (await f.request(actor,contactsApi)).json() as {version:string}).version,version);}
 finally{hook.restore();}
});

test('redirected Contacts exact-name search cannot be parsed as an empty result',async t=>{
 const f=googleFixture();t.after(f.close);f.enableContacts();const version=await connectService(f,contactsApi);
 const realTimer=globalThis.setTimeout;t.mock.method(globalThis,'setTimeout',(fn:(...args:unknown[])=>void,ms?:number,...args:unknown[])=>realTimer(fn,ms===3000?0:ms,...args));
 f.peopleResponse(url=>{assert.equal(url.searchParams.get('query'),'');return Response.json({});});
 const hook=intercept(url=>url.hostname==='people.googleapis.com'&&url.searchParams.get('query')==='Synthetic Person');
 try{const response=await f.request(actor,contactsApi,'POST',{operation:'search',version,name:'Synthetic Person'});assert.equal(response.status,502);assert.equal(hook.seen.length,1);assert.equal((await (await f.request(actor,contactsApi)).json() as {version:string}).version,version);}
 finally{hook.restore();}
});
