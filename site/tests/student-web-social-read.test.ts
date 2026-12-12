import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
const path='/api/student-workspace/social-read',a='student-a',b='student-b';
const url='https://www.instagram.com/reel/AbCd1234/';
async function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);
 Object.assign(env,{ORON_SOCIAL_SERVICE_URL:'https://social-fixture.up.railway.app',ORON_SOCIAL_SERVICE_TOKEN:'fixture-only',OPENAI_API_KEY:'fixture-only'});
 const allow=(actors:string[])=>Object.assign(env,{STUDENT_WEB_SOCIAL_READ_PARTICIPANTS:JSON.stringify(actors)});
 const previous=globalThis.fetch; t.after(()=>{globalThis.fetch=previous;});
 const calls:string[]=[];let hook:(stage:string)=>Promise<void>=async()=>{};
 const encoded=btoa('synthetic encoded test media without any real user data');
 globalThis.fetch=async(input)=>{
  const u=new URL(String(input));calls.push(u.pathname);await hook(u.pathname);
  if(u.pathname==='/v1/read')return Response.json({caption:'Synthetic caption',frames:[{seconds:8,jpeg:encoded}],audio:encoded,duration:124});
  if(u.pathname==='/v1/audio/transcriptions')return Response.json({text:'Synthetic speech'});
  assert.equal(u.pathname,'/v1/responses');
  const text=JSON.stringify({summary:'Synthetic summary',shown:'A slide at 0:08',said:'Synthetic speech',caption:'Synthetic caption'});
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
 };
 const op=async(actor:string,body:object)=>{const r=await f.request(actor,path,'POST',body);return {status:r.status,data:await r.json() as {token:string;url:string;prompt:string;reply:{sections:{title:string}[];sources:{url:string}[]};limitations:string[]}};};
 const review=(actor=a,message='What is shown and said in '+url+'?tracking=private')=>op(actor,{operation:'review',message});
 return {...f,allow,calls,op,review,hook:(fn:typeof hook)=>{hook=fn;}};
}
test('signed web review is independently enrolled, exact, private, one-use and modality grounded',async t=>{
 const f=await setup(t);assert.equal((await f.review()).status,404);f.allow([a,b]);
 for(const link of ['https://evil.example/reel/AbCd1234','https://instagram.com.evil.example/reel/AbCd1234','https://www.tiktok.com/@a/video/123456789','https://www.instagram.com/reel/AbCd1234/ https://youtu.be/jNQXAC9IVRw'])assert.equal((await f.review(a,link)).status,400);
 for(const link of [url,'https://www.facebook.com/reel/123456789/','https://x.com/example/status/123456789','https://youtu.be/jNQXAC9IVRw'])assert.equal((await f.review(a,link)).status,200);
 const review=await f.review();assert.equal(review.data.url,url);assert.equal(review.data.prompt,'What is shown and said in');
 assert.deepEqual(f.calls,[]);
 const stored=JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-web-social-read:*'").all());
 assert.doesNotMatch(stored,/instagram|shown and said|tracking|sealed/);
 assert.doesNotMatch(stored,new RegExp(review.data.token.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 const marker=JSON.parse(String(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-web-social-read:*'").get()?.value));
 assert.deepEqual(Object.keys(marker).sort(),['expires','id','phase']);
 assert.equal((await f.op(b,{operation:'confirm',token:review.data.token})).status,409);
 assert.equal((await f.op(a,{operation:'confirm',token:review.data.token.slice(0,-2)+'AA'})).status,409);
 const [first,second]=await Promise.all([f.op(a,{operation:'confirm',token:review.data.token}),f.op(a,{operation:'confirm',token:review.data.token})]);
 assert.deepEqual([first.status,second.status].sort(),[200,409]);const result=(first.status===200?first:second).data;
 assert.deepEqual(result.reply.sections.map(s=>s.title),['What’s shown','What’s said','Post text','What I could verify']);
 assert.equal(result.reply.sources[0].url,url);assert.match(result.limitations.join(' '),/first 90 seconds/);
 assert.deepEqual(f.calls,['/v1/read','/v1/audio/transcriptions','/v1/responses']);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-web-social-read:*'").all()),/sealed|Synthetic|instagram/);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM keys WHERE key GLOB 'student-social-read:*' OR key GLOB 'student-telegram-binding:*'").get()?.n,0);
});
test('cancel, supersession and revocation fence running provider stages and response',async t=>{
 const f=await setup(t);f.allow([a,b]);
 for(const action of ['cancel','supersede','revoke'] as const){
  const review=await f.review();let invoked=false;
  f.hook(async stage=>{if(stage!=='/v1/read'||invoked)return;invoked=true;
   if(action==='cancel')assert.equal((await f.op(a,{operation:'cancel',token:review.data.token})).status,200);
   if(action==='supersede')assert.equal((await f.review(a,'https://youtu.be/jNQXAC9IVRw')).status,200);
   if(action==='revoke')assert.equal((await f.request('private-owner','/api/student-workspace-access','POST',{actor:a,active:false,generation:null})).status,200);
  });
  const before=f.calls.length;const result=await f.op(a,{operation:'confirm',token:review.data.token});
  assert.equal(result.status,action==='revoke'?404:409);assert.equal(result.data.reply,undefined);
  assert.deepEqual(f.calls.slice(before),['/v1/read']);
  assert.equal((await f.op(a,{operation:'confirm',token:review.data.token})).status,action==='revoke'?404:409);
 }
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-web-social-read:*'").all()),/sealed|instagram|Synthetic/);
});

test('expiry and preflight cancellation do not start providers',async t=>{
 const f=await setup(t);f.allow([a]);let now=Date.now();t.mock.method(Date,'now',()=>now);
 const cancelled=await f.review();assert.equal((await f.op(a,{operation:'cancel',token:cancelled.data.token})).status,200);
 assert.equal((await f.op(a,{operation:'confirm',token:cancelled.data.token})).status,409);
 const expired=await f.review();now+=600_001;assert.equal((await f.op(a,{operation:'confirm',token:expired.data.token})).status,409);
 assert.deepEqual(f.calls,[]);
});
for(const stage of ['/v1/audio/transcriptions','/v1/responses'])test('supersession during '+stage+' prevents later stages and delivery',async t=>{
 const f=await setup(t);f.allow([a]);const review=await f.review();let once=false;
 f.hook(async observed=>{if(observed===stage&&!once){once=true;assert.equal((await f.review(a,'https://youtu.be/jNQXAC9IVRw')).status,200);}});
 const result=await f.op(a,{operation:'confirm',token:review.data.token});assert.equal(result.status,409);assert.equal(result.data.reply,undefined);
 const stages=['/v1/read','/v1/audio/transcriptions','/v1/responses'];assert.deepEqual(f.calls,stages.slice(0,stages.indexOf(stage)+1));
});

test('accepted invited web grants require the web roster and bind marker plus database-time confirmation to the admission',async t=>{
 const f=await setup(t),actor='web-social-invited';let now=Date.now();t.mock.method(Date,'now',()=>now);
 const issued=await f.request('private-owner','/api/student-invitations','POST',{operation:'create',email:actor+'@example.test'});
 assert.equal(issued.status,200);const {code}=await issued.json() as {code:string};
 assert.equal((await f.request(actor,'/api/student-workspace/invitation','POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'})).status,200);
 assert.equal((await f.review(actor)).status,404,'acceptance alone does not bypass the web social-read roster');
 f.allow([actor]);let review=await f.review(actor);assert.equal(review.status,200);
 const marker=JSON.parse(String(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-web-social-read:*'").get()?.value));
 const invitation=f.sqlite.prepare("SELECT id FROM records WHERE kind='student-workspace-invitation' AND json_extract(data,'$.actor')=? AND json_extract(data,'$.status')='accepted'").get(actor) as {id:string};
 assert.equal(marker.invitation,invitation.id,'persisted review marker is bound to the exact accepted invitation');
 f.onNext('UPDATE keys SET value=?',()=>{now+=600_001;});
 assert.equal((await f.op(actor,{operation:'confirm',token:review.data.token})).status,409);
 assert.deepEqual(f.calls,[],'SQLite-time expiry prevents the first provider call');
 now-=600_001;review=await f.review(actor);
 assert.equal((await f.request('private-owner','/api/student-workspace-access','POST',{actor,active:false,generation:null})).status,200);
 assert.equal((await f.op(actor,{operation:'confirm',token:review.data.token})).status,404);
 assert.deepEqual(f.calls,[],'revocation fences an invitation-scoped token');
});

// Historical fix 61eb6d1c
for(const [platform,link] of [['instagram',url],['facebook','https://www.facebook.com/reel/123456789/'],['youtube','https://youtu.be/jNQXAC9IVRw']] as const)test('Social review retains only its lease marker before confirmation: '+platform,async t=>{
 const f=await setup(t);f.allow([a,b]);const now=Date.now();t.mock.method(Date,'now',()=>now);
 const first=await f.review(a,'Describe this synthetic post '+link);assert.equal(first.status,200);
 const second=await f.review(b,'Describe this separate synthetic post '+link);assert.equal(second.status,200);
 const rows=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-web-social-read:*'").all();
 assert.equal(rows.length,2);
 for(const row of rows){
  const marker=JSON.parse(String(row.value));
  assert.deepEqual(Object.keys(marker).sort(),['expires','id','phase']);
  assert.equal(marker.phase,'review');assert.equal(marker.expires,now+600_000);
  assert.equal(typeof marker.id,'string');
  assert.notEqual(row.value,first.data.token);assert.notEqual(row.value,second.data.token);
 }
 assert.equal((await f.op(b,{operation:'confirm',token:first.data.token})).status,409);
 assert.equal((await f.op(a,{operation:'cancel',token:first.data.token})).status,200);
 assert.deepEqual(f.calls,[]);
});
