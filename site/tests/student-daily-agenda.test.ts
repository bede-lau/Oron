import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {AgendaReview,AgendaView} from '../lib/oron/student-daily-agenda.ts';
import type {StudentStudyGoal,StudyGoalReview} from '../lib/oron/student-study-goals.ts';
const {nextAgenda}=await import('../lib/oron/student-daily-agenda.ts');
const a='student-a',b='student-b',path='/api/student-workspace/daily-agenda',study='/api/student-workspace/study-goals';
const iso=(clock:string)=>Date.parse('2027-01-18T'+clock+':00Z');
async function ok<T>(r:Response){assert.equal(r.status,200,await r.clone().text());return await r.json() as T;}
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);let now=iso('06:00');t.mock.method(Date,'now',()=>now);
 const api=(who:string|null,body?:object)=>f.request(who,path,body?'POST':'GET',body);
 const view=(who=a)=>api(who).then(ok<AgendaView>);
 const review=(who=a,settings:object={})=>api(who,{operation:'review',version:null,day:'today',time:'06:50',timeZone:'Europe/London',...settings}).then(ok<AgendaReview>);
 const confirm=(who:string,token:string)=>api(who,{operation:'confirm',token});
 const save=async(who:string,time:string,title:string,notify=true,once=false)=>{
  const proposal=await ok<StudyGoalReview>(await f.request(who,study,'POST',{operation:'review',title,nextStep:'Private step',timeZone:'Europe/London',tone:'gentle',schedule:once?{type:'once',date:'2027-01-18',time}:{type:'daily',time}}));
  const goal=await ok<StudentStudyGoal>(await f.request(who,study,'POST',{operation:'confirm',token:proposal.token}));
  if(!notify)return goal;
  return ok<StudentStudyGoal>(await f.request(who,study,'POST',{operation:'enableTelegram',id:goal.id,version:goal.version}));
 };
 const secret='student-agenda-fixture-only-'.repeat(3);Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
 const {POST}=await import('../app/api/[...path]/route.ts');
 const tick=async()=>{
  const ingress='/api/scheduler/tick',timestamp=String(Math.floor(now/1000)),nonce=crypto.randomUUID().replaceAll('-','');
  const identity=JSON.stringify({automationId:'student-agenda',deploymentId:'00000000-0000-4000-8000-000000000001',replicaId:'00000000-0000-4000-8000-000000000002'});
  const sig=createHmac('sha256',secret).update(['v2',timestamp,nonce,ingress,identity].join('.')).digest('hex');
  const run=await POST(new Request('http://localhost'+ingress,{method:'POST',body:'{}',headers:{'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,'x-oron-scheduler-caller':identity,authorization:'Oron-HMAC-v2 '+sig}}));
  assert.equal(run.status,200);
 };
 return {...f,api,view,review,confirm,save,tick,set:(n:number)=>{now=n;}};
}
test('two signed student schedules send only bound counts after quiet hours, skip empty and retain exact acknowledgement',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 assert.equal((await f.view()).enabled,false);assert.equal((await f.view()).chatSuffix,'101');
 assert.equal((await f.api('private-owner')).status,404);assert.equal((await f.api(null)).status,401);
 await f.save(a,'15:30','Private A goal');await f.save(a,'17:00','Private A reminder',true,true);await f.save(a,'14:00','Workspace only',false);
 await f.save(b,'11:00','Workspace only B',false);
 assert.equal((await f.api(a,{operation:'review',version:null,day:'today',time:'06:50',timeZone:'+01:00'})).status,400);
 const first=await f.review(),proposal=await f.review(),other=await f.review(b);
 assert.equal(proposal.sample,'2027-01-18 · 1 reminder · 1 study goal');assert.equal(proposal.nextAt,iso('07:00'));
 assert.equal((await f.confirm(a,first.token)).status,409);assert.equal((await f.confirm(b,proposal.token)).status,409);
 assert.equal((await f.api(a,{operation:'confirm',token:proposal.token,chatId:'901'})).status,400);
 const confirmed=await ok<AgendaView>(await f.confirm(a,proposal.token));await ok(await f.confirm(b,other.token));
 assert.equal(confirmed.version,proposal.version);assert.equal((await f.view()).version,proposal.version);
 assert.equal((await ok<AgendaView>(await f.confirm(a,proposal.token))).version,confirmed.version);
 f.set(iso('06:50'));await f.tick();assert.equal(f.sends.length,0);
 f.set(iso('07:00'));await Promise.all([f.tick(),f.tick()]);
 assert.deepEqual(f.sends,[{chatId:'101',text:proposal.sample}]);assert.equal((await f.view()).latest?.status,'sent');
 assert.equal((await f.view(b)).latest?.status,'empty');await f.tick();assert.equal(f.sends.length,1);
 const stop={operation:'stop',version:confirmed.version};const stopped=await ok<AgendaView>(await f.api(a,stop));
 assert.equal(stopped.enabled,false);assert.equal((await ok<AgendaView>(await f.api(a,stop))).version,stopped.version);
 assert.equal((await f.confirm(a,proposal.token)).status,409);
 const next=await f.review(a,{version:stopped.version,time:'08:00',day:'tomorrow'});
 assert.equal(next.nextAt,Date.parse('2027-01-19T08:00Z'));
 assert.equal((await f.confirm(a,next.token)).status,200);assert.equal((await f.api(a,stop)).status,409);
});
test('stale chat, expired review and a new consent generation cannot release the earlier schedule',async t=>{
 const f=await setup(t);await f.link(a,101);
 const proposal=await f.review();f.set(proposal.expires);assert.equal((await f.confirm(a,proposal.token)).status,409);
 const second=await f.review();const link=await f.channel(a);
 assert.equal((await f.channel(a,{operation:'unlink',version:link.data.version})).status,200);
 assert.equal((await f.confirm(a,second.token)).status,409);await f.link(a,111);
 const third=await f.review();await ok(await f.confirm(a,third.token));
 const {updateStudentAccess,studentAccessList}=await import('../lib/oron/student-workspace.ts');
 assert.equal(await updateStudentAccess('private-owner',a,false,null),true);
 const revoked=(await studentAccessList('private-owner')).find(s=>s.actor===a)!;
 assert.equal(await updateStudentAccess('private-owner',a,true,revoked.generation),true);
 assert.equal((await f.view()).version,null);assert.equal((await f.confirm(a,third.token)).status,409);
 f.set(iso('07:00'));await f.tick();assert.equal(f.sends.length,0);
});
test('changing a contributing goal at the final send fence suppresses stale counts; ambiguous acceptance never resends',async t=>{
 const f=await setup(t);await f.link(a,101);const goal=await f.save(a,'13:00','Race canary');
 await ok(await f.confirm(a,(await f.review()).token));f.set(iso('07:00'));
 f.onNext("SELECT 1 AS ok FROM records WHERE owner=? AND id=? AND kind=? AND json_extract(data,'$.generation')",()=>{
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.telegram.enabled',json('false'),'$.version','changed') WHERE id=?").run(goal.id);
 });
 await f.tick();assert.equal(f.sends.length,0);await f.tick();assert.equal((await f.view()).latest?.status,'empty');
 await f.save(a,'14:00','Another private event');
 f.set(Date.parse('2027-01-19T07:00Z'));f.respond(()=>Response.json({ok:true,result:{message_id:44,chat:{id:999,type:'private'}}}));
 await f.tick();assert.equal((await f.view()).latest?.status,'uncertain');assert.equal(f.sends.length,1);
 await f.tick();assert.equal(f.sends.length,1);assert.doesNotMatch(f.sends[0].text,/private event/i);
});
test('signed scheduling shares four outbound attempts with ordinary check-ins and preserves late accepted receipt after stop',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 for(let i=0;i<4;i++)await f.save(b,'08:00','Regular '+i);
 await f.save(a,'16:00','Confidential');const schedule=await ok<AgendaView>(await f.confirm(a,(await f.review(a,{time:'08:00'})).token));
 f.set(iso('08:00'));const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.respond(async(id,text)=>{if(id==='101'&&text.startsWith('2027-')){entered.resolve();await release.promise;}return Response.json({ok:true,result:{message_id:42,chat:{type:'private',id:Number(id)}}});});
 // Normal goal ids are UUIDs and sort before the fixed agenda id at the same due time.
 await f.tick();assert.equal(f.sends.length,4);assert.ok(f.sends.every(s=>s.chatId==='202'));
 const running=f.tick();await entered.promise;
 try{assert.equal((await f.api(a,{operation:'stop',version:schedule.version})).status,200);}finally{release.resolve();}
 await running;const state=await f.view();assert.equal(state.enabled,false);assert.equal(state.latest?.status,'sent');assert.equal(state.latest?.messageId,42);
 await f.tick();assert.equal(f.sends.length,5);
});
test('quiet policy changes crossing midnight skip the original civil date and definitive provider rejection retries once',async t=>{
 const f=await setup(t);await f.link(a,101);await f.save(a,'19:30','Private');
 await ok(await f.confirm(a,(await f.review(a,{time:'20:00',day:'tomorrow'})).token));
 const prefs='/api/student-workspace/notification-preferences';
 const setHours=async(start:string,end:string)=>{
  const previous=await ok<{version:string|null;grantVersion:string|null}>(await f.request(a,prefs,'GET'));
  return ok(await f.request(a,prefs,'POST',{version:previous.version,grantVersion:previous.grantVersion,timeZone:'Europe/London',quietHours:{start,end}}));
 };
 await setHours('20:00','07:00');f.set(iso('20:00'));await f.tick();
 assert.equal((await f.view()).latest?.status,'missed');assert.equal(f.sends.length,0);
 await setHours('22:00','07:00');f.set(Date.parse('2027-01-19T20:00Z'));
 f.respond(()=>Response.json({ok:false,error_code:400,description:'fixture refusal'},{status:400}));
 await f.tick();assert.equal((await f.view()).latest?.status,'failed');
 f.set(Date.parse('2027-01-19T20:10Z'));await f.tick();await f.tick();
 assert.equal(f.sends.filter(s=>s.text.startsWith('2027-01-20')).length,2);assert.equal((await f.view()).latest?.status,'failed');
});
test('unreadable eligible contents record a failed check and never masquerade as empty',async t=>{
 const f=await setup(t);await f.link(a,101);const goal=await f.save(a,'16:00','Private unreadable');
 await ok(await f.confirm(a,(await f.review()).token));
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.payload','unreadable') WHERE id=?").run(goal.id);
 f.set(iso('07:00'));await f.tick();
 const view=await f.view();assert.equal(view.latest?.status,'failed');assert.equal(view.latest?.date,'2027-01-18');assert.equal(f.sends.length,0);
 f.set(iso('07:31'));await f.tick();assert.equal((await f.view()).latest?.status,'failed');assert.equal(f.sends.length,0);
});
test('spring gaps use the first valid minute; autumn repeats fire once per nominal date even after a schedule change',()=>{
 const config={day:'today' as const,time:'01:30',timeZone:'Europe/London'};
 assert.equal(new Date(nextAgenda(config,Date.parse('2027-03-27T20:00Z'))).toISOString(),'2027-03-28T01:00:00.000Z');
 assert.equal(new Date(nextAgenda(config,Date.parse('2027-10-30T20:00Z'))).toISOString(),'2027-10-31T01:30:00.000Z');
 assert.equal(new Date(nextAgenda({...config,time:'05:00'},Date.parse('2027-10-31T01:35Z'),'2027-10-31')).toISOString(),'2027-11-01T05:00:00.000Z');
});
