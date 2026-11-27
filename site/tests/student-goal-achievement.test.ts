import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {tickHeaders} from '../../scheduler-service/index.mjs';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {StudentStudyGoal,StudyGoalReview,GoalAchievementReview} from '../lib/oron/student-study-goals.ts';
const {POST}=await import('../app/api/[...path]/route.ts');
const a='student-a',b='student-b',path='/api/student-workspace/study-goals',owner='private-owner';
function latch(){let open!:()=>void;const ready=new Promise<void>(resolve=>{open=resolve;});return {ready,open};}
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);
 const start=Date.parse('2026-11-25T17:45:00Z'),secret='achievement-scope-synthetic-wake-'.repeat(2);let now=start;
 t.mock.method(Date,'now',()=>now);Object.assign(env,{SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:secret});
 const api=(actor:string,body:object)=>f.request(actor,path,'POST',body);
 const data=async<T>(result:Promise<Response>,status=200)=>{const r=await result;assert.equal(r.status,status);return await r.json() as T;};
 const create=async(actor:string,title:string,type='daily',time='18:00')=>{
  const r=await data<StudyGoalReview>(api(actor,{operation:'review',title,nextStep:'Try one paragraph',timeZone:'Europe/London',tone:'gentle',
   schedule:type==='once'?{type,date:'2026-11-26',time}:{type,time}}));
  return data<StudentStudyGoal>(api(actor,{operation:'confirm',token:r.token}));
 };
 const ctrl=(actor:string,goal:StudentStudyGoal,operation:string)=>api(actor,{operation,id:goal.id,version:goal.version});
 const review=(actor:string,g:StudentStudyGoal)=>data<GoalAchievementReview>(ctrl(actor,g,'reviewAchievement'));
 const settle=(actor:string,r:GoalAchievementReview,cancel=false,extra:object={})=>api(actor,{operation:cancel?'cancelAchievement':'confirmAchievement',id:r.id,version:r.version,token:r.token,...(!cancel?{confirmed:true}:{}),...extra});
 const list=async(actor:string)=>(await data<{goals:StudentStudyGoal[]}>(f.request(actor,path))).goals;
 const tick=async()=>{const r=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'achievement-fixture'}) as Record<string,string>,body:'{}'}));assert.equal(r.status,200);};
 return {...f,api,data,ctrl,create,review,settle,list,tick,set:(iso:string)=>{now=Date.parse(iso);},advance:(ms:number)=>{now+=ms;}};
}

test('signed review is scoped to one live recurring goal, can be cancelled or superseded, and only exact confirmed retries acknowledge achievement',async t=>{
 const f=await setup(t),one=await f.create(a,'Finish reading Hamlet'),two=await f.create(b,'Write my conclusion');
 const once=await f.create(a,'One-off reminder','once');assert.equal((await f.ctrl(a,once,'reviewAchievement')).status,409);
 assert.equal((await f.ctrl(b,one,'reviewAchievement')).status,409);
 const cancelled=await f.review(a,one);assert.equal(cancelled.title,one.title);
 assert.equal((await f.settle(a,cancelled,true)).status,200);assert.equal((await f.settle(a,cancelled)).status,409);
 const older=await f.review(a,one),current=await f.review(a,one);assert.equal((await f.settle(a,older)).status,409);
 for(const extra of [{confirmed:false},{id:two.id},{version:two.version},{completedAt:Date.now()},{token:current.token.slice(2)}])assert.equal((await f.settle(a,current,false,extra)).status,409);
 assert.equal((await f.settle(b,current)).status,409);
 const replies=await Promise.all([f.settle(a,current),f.settle(a,current)]);assert.ok(replies.every(r=>r.status===200));
 const achieved=await replies[0].json() as StudentStudyGoal;
 assert.equal(achieved.status,'completed');assert.equal(achieved.completedAt,Date.now());assert.equal(achieved.nextDueAt,null);assert.equal(achieved.lastCheckedAt,null);
 assert.equal((await f.list(b))[0].status,'active');assert.equal((await f.ctrl(a,achieved,'enableTelegram')).status,409);
 f.advance(600001);assert.equal((await f.data<StudentStudyGoal>(f.settle(a,current))).completedAt,achieved.completedAt);
 assert.equal((await f.settle(a,current,false,{version:achieved.version})).status,409);assert.equal((await f.settle(a,older)).status,409);
 const brief=await f.request(a,'/api/student-workspace/day?day=tomorrow&zone=Europe%2FLondon');assert.doesNotMatch(await brief.text(),/Hamlet/);
 const stopped=await f.data<StudentStudyGoal>(f.ctrl(b,two,'stop'));assert.equal(stopped.status,'stopped');assert.equal(stopped.completedAt,undefined);
 assert.equal((await f.ctrl(a,achieved,'remove')).status,200);assert.equal((await f.settle(a,current)).status,409);
 assert.ok(!(await f.list(a)).some(g=>g.id===one.id));
});

test('an ordinary done still records only its occurrence; a quiet-held goal and an individually paused goal can be explicitly achieved',async t=>{
 const f=await setup(t);await f.link(a,101);
 let day=await f.create(a,'Daily exercise');day=await f.data<StudentStudyGoal>(f.ctrl(a,day,'enableTelegram'));
 f.set('2026-11-25T18:00:00Z');await f.tick();
 const parent=(await f.list(a))[0].telegram!.latest!.messageId!;
 const msg=f.update(101,'done');Object.assign(msg.message,{reply_to_message:{message_id:parent,from:{id:123456,is_bot:true},chat:{id:101,type:'private'}}});
 await f.hook(msg);
 day=(await f.list(a))[0];assert.equal(day.status,'active');assert.equal(day.lastCheckedAt,Date.now());assert.ok(day.nextDueAt!>Date.now());assert.equal(day.completedAt,undefined);
 let evening=await f.create(a,'Quiet-held coursework','daily','23:00');
 evening=await f.data<StudentStudyGoal>(f.ctrl(a,evening,'enableTelegram'));
 f.set('2026-11-25T23:00:00Z');await f.tick();
 assert.equal((await f.list(a)).find(x=>x.id===evening.id)?.telegram?.nextAt,Date.parse('2026-11-26T07:00:00Z'));
 const before=f.sends.length,review=await f.review(a,evening),finished=await f.data<StudentStudyGoal>(f.settle(a,review));assert.equal(finished.telegram?.enabled,false);assert.equal(finished.telegram?.nextAt,null);
 f.set('2026-11-26T07:00:00Z');await f.tick();assert.equal(f.sends.length,before);
 const was=await f.review(a,day),paused=await f.data<StudentStudyGoal>(f.ctrl(a,day,'pauseTelegram'));
 assert.equal((await f.settle(a,was)).status,409);const achieved=await f.data<StudentStudyGoal>(f.settle(a,await f.review(a,paused)));
 assert.equal(achieved.lastCheckedAt,day.lastCheckedAt);assert.equal(achieved.telegram?.latest?.messageId,parent);
 f.set('2026-11-26T18:00:00Z');await f.tick();assert.equal(f.sends.length,before);
});

for(const phase of ['before provider','after provider started'] as const)test('achievement '+phase+' fences future sends and preserves the exact claimed outcome',async t=>{
 const f=await setup(t);await f.link(a,101);
 const goal=await f.data<StudentStudyGoal>(f.ctrl(a,await f.create(a,'Synthetic handoff'),'enableTelegram'));
 f.set('2026-11-25T17:59:00Z');
 const review=await f.review(a,goal),entered=latch(),release=latch();
 let intercepted=false;
 if(phase==='before provider'){
  type Stmt={bind:(...p:unknown[])=>Stmt;first:()=>Promise<unknown>};
  const db=env.DB as unknown as {prepare:(sql:string)=>Stmt},original=db.prepare;
  t.mock.method(db,'prepare',(sql:string)=>{
   const stmt=original(sql);
   if(intercepted||!sql.startsWith('SELECT 1 AS ok FROM records WHERE id=')||!sql.includes('$.telegram.latest.attemptId'))return stmt;
   return {...stmt,bind:(...p:unknown[])=>{const bound=stmt.bind(...p);return {...bound,first:async()=>{
    intercepted=true;entered.open();await release.ready;return bound.first();
   }};}};
  });
 }else f.respond(async chat=>{entered.open();await release.ready;return Response.json({ok:true,result:{chat:{id:Number(chat),type:'private'},message_id:567}});});
 f.set('2026-11-25T18:00:00Z');const tick=f.tick();await entered.ready;
 try{const finished=await f.data<StudentStudyGoal>(f.settle(a,review));assert.equal(finished.status,'completed');assert.equal(finished.telegram?.latest?.status,'uncertain');}finally{release.open();}
 await tick;
 const row=(await f.list(a))[0];assert.equal(row.telegram?.latest?.status,phase==='before provider'?'failed':'sent');
 assert.equal(row.telegram?.latest?.messageId,phase==='before provider'?undefined:567);assert.equal(row.telegram?.nextAt,null);
 assert.equal(f.sends.length,phase==='before provider'?0:1);
 f.advance(86400000);await f.tick();assert.equal(f.sends.length,phase==='before provider'?0:1);
});

test('racing cancellation and confirmation have a single winner',async t=>{
 const f=await setup(t),goal=await f.create(a,'Finish the outline'),review=await f.review(a,goal);
 const [cancel,finish]=await Promise.all([f.settle(a,review,true),f.settle(a,review)]);
 assert.deepEqual([cancel.status,finish.status].sort(),[200,409]);
 const saved=(await f.list(a))[0];assert.equal(saved.status,finish.status===200?'completed':'active');
 assert.equal((await f.settle(a,review)).status,finish.status);
});

test('expired unconsumed reviews and revoked generations cannot finish a goal',async t=>{
 const f=await setup(t),goal=await f.create(a,'Scoped research');
 const stale=await f.review(a,goal);f.advance(600000);assert.equal((await f.settle(a,stale)).status,409);
 const review=await f.review(a,goal),admin='/api/student-workspace-access';
 assert.equal((await f.request(owner,admin,'POST',{actor:a,active:false,generation:null})).status,200);
 assert.equal((await f.settle(a,review)).status,404);
 const generation=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-workspace-access:*'").get()!.value;
 assert.equal((await f.request(owner,admin,'POST',{actor:a,active:true,generation})).status,200);
 assert.equal((await f.settle(a,review)).status,409);
 const active=(await f.list(a))[0];assert.equal(active.status,'active');assert.equal(active.completedAt,undefined);
});
