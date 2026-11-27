import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {contactsApi,googleFixture,type GoogleOptions} from './student-google-calendar-fixture.ts';
import type {StudentContactsResult} from '../lib/oron/student-contacts.ts';


const a='student-a',b='student-b',sa='fixture-google-a-001',sb='fixture-google-b-002';
const scope='openid https://www.googleapis.com/auth/contacts.readonly';
const name='Re\u0301sume\u0301  Chen';
const person=(id:string,displayName:string,address?:string)=>({person:{resourceName:'people/'+id,names:[{displayName}],...(address?{emailAddresses:[{value:address}]}:{})}});
function setup(t:TestContext){
 const f=googleFixture();t.after(f.close);f.enableContacts();f.enableMail();f.enableWrites();
 const wait=globalThis.setTimeout,delays:number[]=[];let atWarmup:(()=>void)|undefined;
 t.mock.method(globalThis,'setTimeout',(fn:(...args:unknown[])=>void,ms?:number,...args:unknown[])=>{
  if(ms===3000){delays.push(ms);if(atWarmup)queueMicrotask(atWarmup);}return wait(fn,ms===3000?0:ms,...args);
 });
 const op=(actor:string,body:object)=>f.request(actor,contactsApi,'POST',body);
 const status=async(actor:string)=>await (await f.request(actor,contactsApi)).json() as {phase:string;version:string};
 const flow=async(actor:string,sub:string,opts:GoogleOptions={})=>{
  const r=await op(actor,{operation:'start'});assert.equal(r.status,200);
  const u=new URL((await r.json() as {url:string}).url);
  assert.equal(u.searchParams.get('scope'),scope);assert.equal(u.searchParams.get('code_challenge_method'),'S256');
  assert.equal(u.searchParams.get('include_granted_scopes'),'false');assert.equal(u.searchParams.get('client_id'),'550011-contacts.apps.googleusercontent.com');
  return f.approvalPath(u,sub,opts);
 };
 const connect=async(actor:string,sub:string,opts:GoogleOptions={})=>{
  const callback=await f.request(actor,await flow(actor,sub,opts));assert.equal(callback.status,303);
  const pending=await status(actor);assert.equal(pending.phase,'review');
  assert.equal((await op(actor,{operation:'search',version:pending.version,name})).status,409);
  assert.equal((await op(actor,{operation:'confirm',version:pending.version})).status,200);
  return (await status(actor)).version;
 };
 const read=(actor:string,version:string,query=name,email?:boolean)=>op(actor,{operation:'search',name:query,version,...(email===undefined?{}:{includeEmail:email})});
 return {...f,op,status,flow,connect,read,delays,atWarmup:(fn:()=>void)=>{atWarmup=fn;}};
}

test('two independent signed students match exact names, preserve duplicate records and disclose saved emails only on explicit request',async t=>{
 const f=setup(t),av=await f.connect(a,sa),bv=await f.connect(b,sb);
 const calls:{term:string;mask:string;sub:string}[]=[];
 f.peopleResponse((url,sub)=>{
  const q=url.searchParams,term=q.get('query')!,mask=q.get('readMask')!;
  assert.equal(q.size,5);assert.equal(q.get('sources'),'READ_SOURCE_TYPE_CONTACT');assert.equal(q.get('pageSize'),'10');
  assert.doesNotMatch(q.get('fields')!,/photo|phone|directory|membership|organization|biography|etag/i);
  assert.equal(q.get('fields')!.includes('emailAddresses'),mask.includes('emailAddresses'));
  calls.push({term,mask,sub});if(!term)return Response.json({});
  return Response.json({results:[person('one',name,sub+'@example.invalid'),person('two','RÉSUMÉ Chen','second@example.invalid'),person('prefix','Résumé Chenoweth','other@example.invalid')]});
 });
 const query='  résumé CHEN  ',r=await f.read(a,av,query);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
 let result=await r.json() as StudentContactsResult;
 assert.deepEqual(result.matches,[{name},{name:'RÉSUMÉ Chen'}]);assert.equal(result.coverage,'bounded');assert.equal(result.atLimit,false);assert.ok(Number.isFinite(result.checkedAt));
 assert.deepEqual(calls.map(c=>[c.term,c.mask,c.sub]),[['','names',sa],['résumé CHEN','names',sa]]);
 result=await (await f.read(b,bv,query,true)).json() as StudentContactsResult;
 assert.deepEqual(result.matches,[{name,emails:[sb+'@example.invalid']},{name:'RÉSUMÉ Chen',emails:['second@example.invalid']}]);
 assert.deepEqual(calls.slice(2).map(c=>[c.term,c.mask,c.sub]),[['','names',sb],['résumé CHEN','names,emailAddresses',sb]]);
 assert.deepEqual(f.delays,[3000,3000]);assert.equal((await f.read(b,av)).status,409);assert.equal(calls.length,4);
 const stored=JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all())+JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all());
 for(const privateValue of [name,'Chen',sa,sb,'@example.invalid','fixture-access-','fixture-refresh-'])assert.ok(!stored.includes(privateValue));
});

test('bounded empty, capped results, missing email, malformed partials and Google errors remain distinct',async t=>{
 const f=setup(t),av=await f.connect(a,sa);
 for(const payload of [{},{results:[]},{results:Array.from({length:10},(_,i)=>person(String(i),'Prefix only '+i))}]){
  f.peopleResponse(url=>Response.json(url.searchParams.get('query')?payload:{}));
  const r=await f.read(a,av);assert.equal(r.status,200);const v=await r.json() as StudentContactsResult;
  assert.deepEqual(v.matches,[]);assert.equal(v.atLimit,'results' in payload&&payload.results!.length===10);
 }
 f.peopleResponse(u=>Response.json(u.searchParams.get('query')?{results:[person('c',name)]}:{}));
 assert.deepEqual((await (await f.read(a,av,name,true)).json() as StudentContactsResult).matches,[{name,emails:[]}]);
 f.peopleResponse(u=>Response.json(u.searchParams.get('query')?{results:[person('one','李')]}:{}));
 assert.deepEqual((await (await f.read(a,av,'李')).json() as StudentContactsResult).matches,[{name:'李'}]);
 const bad=[{error:{message:'private error'}},{results:null},{results:[person('ok',name),{}]},{results:[{person:{resourceName:'people/c'}}]},
  {results:[person('bad-name','Maya\u000bChen')]},{results:[person('unsafe/id',name)]},{results:[person('a',name),person('a',name)]},{results:Array.from({length:11},()=>person('x',name))},
  {results:[{person:{resourceName:'people/x',names:[{displayName:name,metadata:{source:{type:'PROFILE'}}}]}}]},
  {results:[{person:{resourceName:'people/x',names:[{displayName:name}],metadata:{deleted:true}}}]},
  {results:[person('x',name,'bad email')]}];
 for(const payload of bad){f.peopleResponse(u=>Response.json(u.searchParams.get('query')?payload:{}));const r=await f.read(a,av,name,true);assert.equal(r.status,502);assert.doesNotMatch(await r.text(),/private error|example.invalid|Chen/);}
 for(const [http,expect] of [[401,409],[403,409],[429,429],[503,502]]){
  f.peopleResponse(()=>Response.json({error:'PRIVATE PROVIDER BODY'},{status:http}));
  const r=await f.read(a,av);assert.equal(r.status,expect);assert.doesNotMatch(await r.text(),/PRIVATE PROVIDER BODY/);
 }
 f.peopleResponse(()=>new Response('{}',{headers:{'content-type':'application/json','content-length':'100001'}}));
 assert.equal((await f.read(a,av)).status,502);
});

async function googleFixtureCalendar(f:ReturnType<typeof setup>,actor:string){
 const started=await f.request(actor,'/api/student-workspace/google-calendar','POST',{operation:'start'});
 const approval=f.approvalPath(new URL((await started.json() as {url:string}).url),'fixture-independent-calendar');
 assert.equal((await f.request(actor,approval)).status,303);
 const url='/api/student-workspace/google-calendar',review=await (await f.request(actor,url)).json() as {version:string};
 return (await (await f.request(actor,url,'POST',{operation:'confirm',version:review.version})).json() as {version:string}).version;
}

test('strict independent enrollment, project, scopes and signed matching subject before any People read',async t=>{
 const f=setup(t);
 for(const who of [null,'private-owner','outsider'])assert.ok((await f.request(who,contactsApi)).status>=400);
 for(const opts of [{scope:'openid https://www.googleapis.com/auth/contacts'},{scope:scope+' email'},{accessSub:sb},{nonce:'bad'},{badSignature:true}]){
  const path=await f.flow(a,sa,opts);assert.equal((await f.request(b,path)).status,409);assert.equal((await f.request(a,path)).status,409);
 }
 const calendar=await googleFixtureCalendar(f,a);
 const first=await f.connect(a,sa);assert.equal((await f.request(b,await f.flow(b,sa))).status,409);
 for(const invalid of [{name:' '},{name:'A\r\nB'},{name:'OK',includeEmail:'yes'},{name:'OK',url:'https://example.invalid'},{name:'Bad\u0000name'}])assert.equal((await f.op(a,{operation:'search',version:first,...invalid})).status,400);
 for(const operation of ['read','send','create','delete','directory'])assert.equal((await f.op(a,{operation,version:first})).status,400);
 const prev=f.config.STUDENT_CONTACTS_PROJECT_NUMBER,client=f.config.STUDENT_CONTACTS_CLIENT_ID;
 for(const project of ['991133','771122','881133','661144']){
  f.config.STUDENT_CONTACTS_PROJECT_NUMBER=project;f.config.STUDENT_CONTACTS_CLIENT_ID=project+'-collision.apps.googleusercontent.com';
  assert.equal((await f.op(b,{operation:'start'})).status,503);
 }
 f.config.STUDENT_CONTACTS_PROJECT_NUMBER=prev;f.config.STUDENT_CONTACTS_CLIENT_ID=client;
 assert.equal((await f.op(a,{operation:'disconnect',version:first})).status,200);
 assert.equal((await (await f.request(a,'/api/student-workspace/google-calendar')).json() as {version:string}).version,calendar);
 const av=await f.connect(a,sa,{short:true,refreshSub:sb});assert.equal((await f.read(a,av)).status,409);
 f.config.STUDENT_CONTACTS_PARTICIPANTS='["student-a"]';assert.equal((await f.request(b,contactsApi)).status,404);
 assert.ok(!f.calls.some(c=>c.path.includes('people.googleapis.com')));
});

for(const phase of ['during warmup','after data','during refresh','tab cancellation'] as const)test('current connection wins '+phase,async t=>{
 const f=setup(t),cv=await f.connect(a,sa,{short:phase==='during refresh'}),bv=await f.connect(b,sb);
 const calls:string[]=[];const controller=new AbortController();
 const disconnect=async()=>{assert.equal((await f.op(a,{operation:'disconnect',version:cv})).status,200);};
 if(phase==='during refresh')f.atRefresh(disconnect);
 f.peopleResponse(async u=>{
  const q=u.searchParams.get('query')!;calls.push(q);
  if(phase==='during warmup'&&!q)await disconnect();
  if(phase==='after data'&&q){
   const revoke=await f.request('private-owner','/api/student-workspace-access','POST',{actor:a,active:false,generation:null});assert.equal(revoke.status,200);
  }
  return Response.json(q?{results:[person('x',name)]}:{});
 });
 if(phase==='tab cancellation'){
  t.mock.getter(Request.prototype,'signal',()=>controller.signal);
  f.atWarmup(()=>controller.abort());
  const res=await f.read(a,cv);assert.equal(res.status,409);assert.match(await res.text(),/cancelled/);
 }else{const res=await f.read(a,cv);assert.ok([404,409].includes(res.status));assert.doesNotMatch(await res.text(),/Chen/);}
 assert.deepEqual(calls,phase==='after data'?['',name]:phase==='during refresh'?[]:['']);assert.equal((await f.status(b)).version,bv);
 if(phase==='after data'){
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM keys WHERE key GLOB 'student-contacts:*'").get()?.n,1);
  const v=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-workspace-access:*'").get()!.value;
  assert.equal((await f.request('private-owner','/api/student-workspace-access','POST',{actor:a,active:true,generation:v})).status,200);
  assert.equal((await f.status(a)).phase,'disconnected');assert.equal((await f.read(a,cv)).status,409);
 }
});
