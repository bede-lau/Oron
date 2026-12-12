import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const a='student-a',b='student-b',yt='https://youtu.be/jNQXAC9IVRw',ig='https://www.instagram.com/reel/DfF3eqGSKKc/';
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);
 Object.assign(env,{ORON_SOCIAL_SERVICE_URL:'https://social-fixture.up.railway.app',ORON_SOCIAL_SERVICE_TOKEN:'fixture-only',OPENAI_API_KEY:'fixture-only'});
 const allow=(actors:string[])=>Object.assign(env,{STUDENT_SOCIAL_READ_PARTICIPANTS:JSON.stringify(actors)});allow([a,b]);
 await f.link(a,101);await f.link(b,202);
 const telegram=globalThis.fetch,providers:string[]=[],previews:boolean[]=[];
 const encoded=btoa('test fixture encoded media without genuine personal data');
 let after:(endpoint:string)=>Promise<void>=async()=>{},inaccessible=false;
 globalThis.fetch=async(input,init)=>{
  const u=new URL(String(input));if(u.hostname==='api.telegram.org'){
   if(u.pathname.endsWith('sendMessage'))previews.push(JSON.parse(String(init?.body)).link_preview_options?.is_disabled===true);
   return telegram(input,init);
  }
  providers.push(u.pathname);await after(u.pathname);
  if(u.hostname==='social-fixture.up.railway.app'&&u.pathname==='/v1/read'){
   assert.deepEqual(Object.keys(JSON.parse(String(init?.body))),['url']);
   const {url}=JSON.parse(String(init?.body));if(inaccessible)return new Response(null,{status:403});
   if(url===yt)return Response.json({titleOnly:true,caption:'A public lecture',author:'Lecturer'});
   assert.equal(url,ig);return Response.json({caption:'Published note',frames:[{seconds:8,jpeg:encoded}],audio:encoded,hasAudio:true,duration:124});
  }
  assert.equal(u.hostname,'api.openai.com');
  if(u.pathname==='/v1/audio/transcriptions')return Response.json({text:'Example spoken words'});
  assert.equal(u.pathname,'/v1/responses');assert.doesNotMatch(String(init?.body),/student-a|student-b|private-owner|fixture101/);
  const text=JSON.stringify({summary:'A short example. https://example.org/untrusted',shown:'A lecture slide at 0:08',said:'Example spoken words',caption:'Published note @linkspam'});
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
 };
 let serial=70000;
 const send=async(who:number,text:string,id=++serial)=>{await f.hook(f.update(who,text,id));return f.sends.at(-1)?.text??'';};
 const propose=async(who:number,text:string)=>{const reply=await send(who,text);assert.match(reply,/OpenAI.*90 seconds/);return /confirm read ([a-f0-9]{8})/.exec(reply)![1];};
 return {...f,allow,send,propose,providers,previews,after:(fn:typeof after)=>{after=fn;},deny:()=>{inaccessible=true;}};
}
test('signed private student reviews isolate two readers and dispatch one sanitized, modality-grounded reply',async t=>{
 const f=await setup(t);f.allow([a]);assert.match(await f.send(202,yt),/unavailable/);assert.deepEqual(f.providers,[]);
 f.allow([a,b]);const one=await f.propose(101,yt+'?tracking=hidden'),two=await f.propose(202,'What is shown and said in '+ig);
 assert.doesNotMatch(f.sends.at(-2)!.text,/tracking=hidden/);assert.match(f.sends.at(-2)!.text,/youtu\.be\/jNQXAC9IVRw/);
 const persisted=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-social-read:*'").all();assert.equal(persisted.length,2);assert.doesNotMatch(JSON.stringify(persisted),/youtu\.be|instagram\.com/);
 assert.match(await f.send(202,'confirm read '+one),/unavailable/);assert.deepEqual(f.providers,[]);
 const title=await f.send(101,'confirm read '+one);assert.match(title,/Post title\nA public lecture/);assert.match(title,/couldn’t verify what’s shown or said/);assert.match(title,/Lecturer on YouTube/);assert.ok(title.endsWith(yt));
 const asks=await Promise.all([f.send(202,'confirm read '+two),f.send(202,'confirm read '+two)]);
 const video=f.sends.find(s=>s.chatId==='202'&&s.text.includes('A lecture slide'))!.text;
 assert.match(video,/What’s shown\nA lecture slide at 0:08/);assert.match(video,/What’s said\nExample spoken words/);assert.match(video,/first 90 seconds/);assert.ok(video.endsWith(ig));assert.doesNotMatch(video,/example\.org|@linkspam/);
 assert.deepEqual(f.providers,['/v1/read','/v1/read','/v1/audio/transcriptions','/v1/responses']);assert.equal(asks.length,2);
 assert.equal(f.previews.every(Boolean),true);assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-social-read:*'").all()),/sealed|Published note|A public lecture|instagram\.com|youtu\.be/);
});
test('cancel, forwarded control, expiry, same-chat relink and revoked enrollment never reach the public reader',async t=>{
 const f=await setup(t);let now=Date.now();t.mock.method(Date,'now',()=>now);
 let code=await f.propose(101,yt);const forwarded=f.update(101,'confirm read '+code,97001);
 await f.hook({...forwarded,message:{...forwarded.message,forward_origin:{type:'user'}}});assert.deepEqual(f.providers,[]);
 assert.match(await f.send(101,'cancel read '+code),/cancelled/);assert.match(await f.send(101,'confirm read '+code),/unavailable/);
 code=await f.propose(101,yt);now+=601_000;assert.match(await f.send(101,'confirm read '+code),/unavailable/);
 code=await f.propose(101,yt);const old=(await f.channel(a)).data;await f.channel(a,{operation:'unlink',version:old.version});await f.link(a,101);
 assert.match(await f.send(101,'confirm read '+code),/unavailable/);
 code=await f.propose(101,yt);f.allow([b]);assert.match(await f.send(101,'confirm read '+code),/unavailable/);
 assert.deepEqual(f.providers,[]);assert.equal((await f.request('private-owner','/api/student-workspace-access','POST',{actor:a,active:false,generation:null})).status,200);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-social-read:*'").all()),/sealed/);
});
for(const stopAt of ['/v1/read','/v1/audio/transcriptions','/v1/responses'])test('withdrawn student access fences further processing and send after '+stopAt,async t=>{
 const f=await setup(t),code=await f.propose(101,ig),before=f.sends.length;
 f.after(async stage=>{if(stage===stopAt){
  const r=await f.request('private-owner','/api/student-workspace-access','POST',{actor:a,active:false,generation:null});assert.equal(r.status,200);
 }});
 await f.send(101,'confirm read '+code);assert.equal(f.sends.length,before);
 const all=['/v1/read','/v1/audio/transcriptions','/v1/responses'];assert.deepEqual(f.providers,all.slice(0,all.indexOf(stopAt)+1));
});
test('eligible Telegram help explains the feature and four supported platforms share the same mandatory review',async t=>{
 const f=await setup(t);assert.match(await f.send(101,'help'),/one-time read/);
 for(const [platform,url] of [['Instagram',ig],['Facebook','https://www.facebook.com/reel/1134423309335584/'],['X','https://x.com/NASA/status/2045196611173671319'],['YouTube',yt]]){
  const code=await f.propose(101,url);assert.ok(f.sends.at(-1)!.text.startsWith('Review this '+platform+' post\n'+url));await f.send(101,'cancel read '+code);
 }
 assert.doesNotMatch(await f.send(101,'Remind me to ask what is in '+yt+' tomorrow at 12:00 Europe/London'),/Review this YouTube post/);
 assert.deepEqual(f.providers,[]);
});
test('confirmed inaccessible exact post produces a bounded original-source reply and no model call',async t=>{
 const f=await setup(t);const code=await f.propose(101,ig);f.deny();
 const text=await f.send(101,'confirm read '+code);assert.match(text,/may require sign-in/);assert.ok(text.endsWith(ig));assert.deepEqual(f.providers,['/v1/read']);
});

test('accepted invited Telegram grants require the social channel roster and fence expiry or revocation at the first write',async t=>{
 const f=await setup(t),actor='social-invited';let now=Date.now();t.mock.method(Date,'now',()=>now);
 const issued=await f.request('private-owner','/api/student-invitations','POST',{operation:'create',email:actor+'@example.test'});
 assert.equal(issued.status,200);const {code}=await issued.json() as {code:string};
 assert.equal((await f.request(actor,'/api/student-workspace/invitation','POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'})).status,200);
 await f.link(actor,303);
 f.allow([]);assert.doesNotMatch(await f.send(303,'help'),/one-time read/);assert.match(await f.send(303,yt),/unavailable/);assert.deepEqual(f.providers,[]);
 f.allow([actor]);assert.match(await f.send(303,'help'),/one-time read/);
 let review=await f.propose(303,yt);
 f.onNext('UPDATE keys SET value=?',()=>{now+=600_001;});
 assert.match(await f.send(303,'confirm read '+review),/unavailable/);assert.deepEqual(f.providers,[],'expiry at SQLite write time prevents a provider call');
 now-=600_001;review=await f.propose(303,yt);await f.send(303,'confirm read '+review);
 const consumed=String(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-social-read:*'").get()?.value),sentBefore=f.sends.length,providersBefore=f.providers.length;
 await f.send(303,yt,1);
 assert.equal(f.sends.length,sentBefore,'an older Telegram update cannot replace the consumed invitation marker');
 assert.equal(String(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-social-read:*'").get()?.value),consumed);
 assert.equal(f.providers.length,providersBefore);
 review=await f.propose(303,yt);
 const access=await f.request('private-owner','/api/student-workspace-access','POST',{actor,active:false,generation:null});assert.equal(access.status,200);
 const sent=f.sends.length,providers=f.providers.length;await f.send(303,'confirm read '+review);assert.equal(f.sends.length,sent,'revocation sends no stale preview or provider reply');assert.equal(f.providers.length,providers,'revocation fences an invitation-scoped review');
});
