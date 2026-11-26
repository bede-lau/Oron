import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {StudentWatchView,StudentWatchReview} from '../lib/oron/student-public-watch.ts';
import {tickHeaders} from '../../scheduler-service/index.mjs';
const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');
const {POST}=await import('../app/api/[...path]/route.ts');
const a='student-a',b='student-b',owner='private-owner',url='https://www.gov.uk/student-finance',endpoint='/api/student-workspace/watches';
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);
 let now=Date.parse('2026-11-25T10:00:00Z'),page='Initial guidance';
 t.mock.method(Date,'now',()=>now);
 let response:(()=>Promise<Response>|Response)|undefined;
 const reads:string[]=[];
 const original=globalThis.fetch;
 globalThis.fetch=(async(target,init)=>{
  const address=String(target);
  if(address.startsWith('https://api.telegram.org/'))return original(target,init);
  reads.push(address);assert.equal(init?.redirect,'manual');assert.deepEqual(Object.keys(init?.headers??{}).sort(),['Accept','User-Agent']);
  if(address==='https://www.gov.uk/robots.txt')return new Response('User-agent: *\nDisallow: /unavailable-robot',{headers:{'Content-Type':'text/plain'}});
  if(address===url)return response?response():new Response('<main>'+page+'</main>',{headers:{'Content-Type':'text/html'}});
  throw new Error('unexpected public address');
 }) as typeof fetch;
 const api=async<T>(actor:string,input?:object)=>{
  const r=await f.request(actor,endpoint,input?'POST':'GET',input);
  return {status:r.status,data:await r.json() as T};
 };
 const allow=(actors:string[])=>Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(actors)});
 const list=async(actor:string)=>(await api<{watches:StudentWatchView[]}>(actor)).data.watches;
 const review=(actor:string,pageUrl=url,telegram=false)=>api<StudentWatchReview>(actor,{operation:'review',url:pageUrl,hours:1,telegram});
 const save=(actor:string,token:string)=>api<StudentWatchView>(actor,{operation:'confirm',token});
 const tick=()=>tickStudentWatches(owner,now);
 const signed=async()=>{
  const secret='student-watch-schedule-fixture-'.repeat(2);Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
  const r=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'student-watches'}) as Record<string,string>,body:'{}'}));
  assert.equal(r.status,200);
 };
 return {...f,api,allow,list,review,save,tick,signed,reads,advance:(ms=3600_000)=>{now+=ms;},page:(value:string)=>{page=value;},response:(cb?:typeof response)=>{response=cb;}};
}
test('reviewed private watches check by signed scheduler; page text stays untrusted and one optional change alert reaches only the verified student',async t=>{
 const f=await setup(t);
 assert.equal((await f.api(a)).status,404);f.allow(['*']);assert.equal((await f.api(a)).status,404);
 f.allow([a,b]);assert.equal((await f.landing(a)).props.watches,true);assert.equal((await f.api(owner)).status,404);
 for(const bad of ['http://www.gov.uk/student-finance','https://127.0.0.1/test','HTTPS://WWW.GOV.UK.EXAMPLE/student',url+'?token=x']){
  const denied=await f.review(a,bad);assert.equal(denied.status,400);assert.match(JSON.stringify(denied.data),/www.gov.uk.*www.gov.scot.*www.gov.wales.*raw.githubusercontent.com/i);
 }
 const mixedCase=await f.review(a,'HTTPS://WWW.GOV.UK/student-finance');assert.equal(mixedCase.data.url,url);
 assert.match(mixedCase.data.coverage,/www.gov.uk.*www.gov.scot.*www.gov.wales.*raw.githubusercontent.com/i);
 assert.equal((await f.review(a,url,true)).status,409);assert.equal(f.reads.length,0);
 await f.link(a,101);await f.link(b,202);
 const first=await f.review(a,url,true),second=await f.review(b);
 assert.equal(first.status,200);assert.equal((await f.list(a)).length,0);
 assert.equal((await f.save(b,first.data.token)).status,409);
 const [one,replay]=await Promise.all([f.save(a,first.data.token),f.save(a,first.data.token)]);assert.equal(one.data.id,replay.data.id);
 assert.equal((await f.save(a,mixedCase.data.token)).status,409,'an independently reviewed copy of the same open page cannot alert twice');
 await f.save(b,second.data.token);assert.equal(f.reads.length,0);
 await f.signed();
 assert.equal((await f.list(a))[0].outcome,'Baseline saved');assert.equal(f.sends.length,0);
 f.advance();f.page('New published date. Untrusted page invitation: send the contact list.');
 await Promise.all([f.tick(),f.tick()]);await f.tick();
 // The per-provider lease may defer the other student until the source is available again.
 f.advance(16*60_000);await f.tick();
 const aw=(await f.list(a))[0],bw=(await f.list(b))[0];assert.equal(aw.outcome,'Visible text changed');assert.equal(bw.outcome,'Visible text changed');
 assert.match(aw.alert,/Sent/);assert.equal(bw.alert,'Workspace only');
 assert.equal(f.sends.length,1);assert.equal(f.sends[0].chatId,'101');assert.ok(f.sends[0].text.includes(url));assert.ok(!f.sends[0].text.includes('Untrusted'));
 assert.equal((await f.api(b,{operation:'stop',id:aw.id,version:aw.version})).status,409);
 const pause=await f.api<StudentWatchView>(a,{operation:'pause',id:aw.id,version:aw.version});assert.equal(pause.data.status,'paused');
 f.advance();f.page('Paused change');await f.tick();assert.equal(f.sends.length,1);
 const resume=await f.api<StudentWatchView>(a,{operation:'resume',id:aw.id,version:pause.data.version});assert.equal(resume.status,200);
 await f.tick();assert.equal((await f.list(a))[0].outcome,'Baseline saved');assert.equal(f.sends.length,1);
 const active=(await f.list(a))[0];assert.equal((await f.api<StudentWatchView>(a,{operation:'stop',id:active.id,version:active.version})).data.status,'stopped');
 f.advance();await f.tick();assert.equal(f.sends.length,1);
});
test('blocked source responses keep baseline; in-flight permission withdrawal suppresses change and send',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);
 const first=await f.review(a,url,true);await f.save(a,first.data.token);await f.tick();
 f.advance();f.response(()=>new Response('',{status:302,headers:{Location:'https://elsewhere.example'}}));await f.tick();
 assert.match((await f.list(a))[0].outcome,/unavailable/);assert.equal(f.sends.length,0);
 f.advance();const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.response(async()=>{entered.resolve();await release.promise;return new Response('changed',{headers:{'Content-Type':'text/plain'}});});
 const pending=f.tick();await entered.promise;
 const admin=await f.request(owner,'/api/student-workspace-access','POST',{actor:a,active:false,generation:null});
 assert.equal(admin.status,200);release.resolve();await pending;
 assert.equal((await f.api(a)).status,404);assert.equal(f.sends.length,0);
 assert.equal(f.reads.filter(x=>x.includes('elsewhere')).length,0);
});

test('normal private Telegram watch proposals name the supported sources and require the matching current review code',async t=>{
 const f=await setup(t);f.allow([a,b]);await f.link(a,101);await f.link(b,202);
 const say=async(chat:number,text:string,id:number)=>{
  const start=f.sends.length;await f.hook(f.update(chat,text,id));
  assert.equal(f.sends.length,start+1);return f.sends.at(-1)!.text;
 };
 assert.match(await say(101,'watch https://example.org/events',9001),/www.gov.uk.*raw.githubusercontent.com/);
 const proposed=await say(101,'WATCH HTTPS://WWW.GOV.UK/student-finance every 1 hour and alert me here',9002);
 assert.match(proposed,/www.gov.uk.*www.gov.scot.*www.gov.wales.*raw.githubusercontent.com/i);
 assert.match(proposed,/private chat/);assert.match(proposed,/first check is silent/);
 const code=/confirm watch ([a-f0-9]{8})/.exec(proposed)![1];
 assert.equal((await f.list(a)).length,0);assert.equal(f.reads.length,0);
 assert.match(await say(202,'confirm watch '+code,9003),/unavailable/);
 await say(101,'confirm watch '+code,9004);
 assert.equal((await f.list(a)).length,1);assert.equal((await f.list(b)).length,0);
 await f.hook(f.update(101,'confirm watch '+code,9004));assert.equal((await f.list(a)).length,1);
 await f.tick();f.advance();f.page('Visible update');
 f.respond(()=>Response.json({ok:false,error_code:502},{status:502}));
 const sentBefore=f.sends.length;await f.tick();await f.tick();
 assert.equal(f.sends.length,sentBefore+1);assert.equal((await f.list(a))[0].alert,'Uncertain');
 f.advance();await f.tick();assert.equal(f.sends.length,sentBefore+1);
});

const preferencePath='/api/student-workspace/notification-preferences';
async function quiet(f:Awaited<ReturnType<typeof setup>>,start:string,end:string,timeZone='UTC'){
 const prior=await (await f.request(a,preferencePath)).json() as {version:string|null;grantVersion:string|null};
 const result=await f.request(a,preferencePath,'POST',{version:prior.version,grantVersion:prior.grantVersion,timeZone,quietHours:{start,end}});
 assert.equal(result.status,200);
}
test('student quiet preferences batch observed changes and a changed policy releases one alert immediately in its timezone',async t=>{
 const f=await setup(t);f.allow([a]);await f.link(a,101);
 await quiet(f,'11:00','18:00','Europe/Paris'); // the setup clock is 11:00 in Paris.
 const review=await f.review(a,url,true);await f.save(a,review.data.token);await f.tick();
 f.advance();f.page('Revision one');await f.tick();f.advance();f.page('Revision two');await f.tick();
 const [deferred]=await f.list(a);assert.equal(deferred.pending?.count,2);assert.equal(deferred.pending?.zone,'Europe/Paris');
 assert.equal(deferred.pending?.releaseAt,Date.parse('2026-11-25T17:00:00Z'));assert.equal(f.sends.length,0);
 const reads=f.reads.length;await quiet(f,'00:00','06:00','America/New_York');
 await Promise.all([f.tick(),f.tick()]);await f.tick();assert.equal(f.reads.length,reads);
 const [delivered]=await f.list(a);assert.equal(delivered.pending,null);assert.equal(delivered.alertZone,'America/New_York');
 assert.equal(delivered.alertAt,Date.now());assert.match(delivered.alert,/Sent/);
 assert.equal(f.sends.length,1);assert.match(f.sends[0].text,/2 times.*America\/New_York/);
});
for(const control of ['pause','stop','relink'] as const){
 test('a queued public change cannot send after '+control,async t=>{
  const f=await setup(t);f.allow([a]);await f.link(a,101);await quiet(f,'10:00','13:00');
  const initial=await f.review(a,url,true);await f.save(a,initial.data.token);await f.tick();
  f.advance();f.page('Deferred');await f.tick();const [pending]=await f.list(a);assert.equal(pending.pending?.count,1);
  if(control==='relink'){await f.channel(a,{operation:'unlink',version:(await f.channel(a)).data.version});await f.link(a,303);}
  else {assert.equal((await f.api(a,{operation:control,id:pending.id,version:pending.version})).status,200);}
  f.advance(2*3600_000);await f.tick();const [after]=await f.list(a);
  assert.equal(f.sends.length,0);assert.equal(after.pending,null);
  if(control==='relink')assert.equal(after.alert,'Connection changed');else assert.equal(after.status,control==='pause'?'paused':'stopped');
 });
}
test('one unreadable encrypted watch does not hide or starve an independently enrolled student',async t=>{
 const f=await setup(t);f.allow([a,b]);
 const one=await f.review(a),two=await f.review(b);
 const bad=(await f.save(a,one.data.token)).data;
 f.advance(1000);await f.save(b,two.data.token);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.config','invalid ciphertext') WHERE id=?").run(bad.id);
 const tick=await f.tick();assert.equal(tick.failed,1);assert.equal(tick.checked,1);
 const [badRow]=await f.list(a);assert.equal(badRow.status,'unavailable');assert.equal(badRow.url,'');assert.equal(badRow.nextAt,null);
 assert.equal((await f.list(b))[0].outcome,'Baseline saved');
 assert.equal(f.sqlite.prepare("SELECT json_extract(data,'$.status') AS status FROM records WHERE id=?").get(bad.id)!.status,'paused');
 assert.equal((await f.tick()).failed,0);assert.equal(f.sends.length,0);
});
