import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {StudentStudyGoal,StudyGoalReview} from '../lib/oron/student-study-goals.ts';
const {tickStudentStudyGoals,STUDENT_DELIVERY_LIMITS}=await import('../lib/oron/student-study-delivery.ts');
const {GOAL_RUN_SOURCE_PATHS}=await import('../lib/oron/jobs.ts');
import {createHmac} from 'node:crypto';

const owner='private-owner',a='student-a',b='student-b',path='/api/student-workspace/study-goals';
const ingress=GOAL_RUN_SOURCE_PATHS.schedulerIngress;
const start=Date.parse('2026-11-25T17:45:00Z'),due=Date.parse('2026-11-25T18:00:00Z');
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);
 const original=Date.now;let now=start;Date.now=()=>now;t.after(()=>{Date.now=original;});
 const api=async<T>(actor:string,body?:object)=>{
  const res=await f.request(actor,path,body?'POST':'GET',body);
  return {status:res.status,data:await res.json() as T};
 };
 const list=async(actor:string)=>(await api<{goals:StudentStudyGoal[]}>(actor)).data.goals;
 const save=async(actor:string,title:string,time='18:00')=>{
  const review=await api<StudyGoalReview>(actor,{operation:'review',title,nextStep:'Study '+title,schedule:{type:'daily',time},timeZone:'Europe/London',tone:'gentle'});
  assert.equal(review.status,200);
  const result=await api<StudentStudyGoal>(actor,{operation:'confirm',token:review.data.token});
  assert.equal(result.status,200);return result.data;
 };
 const control=(actor:string,goal:StudentStudyGoal,operation:string)=>api<StudentStudyGoal>(actor,{operation,id:goal.id,version:goal.version});
 const tick=()=>tickStudentStudyGoals(owner,now,ingress);
 return {...f,save,control,list,set:(v:number)=>{now=v;},tick};
}

test('signed wake-up routes only individually enabled goals to each verified student chat, with scoped receipts',async t=>{
 const f=await setup(t);
 await f.link(a,101);await f.link(b,202);
 const math=await f.save(a,'Private algebra'),history=await f.save(b,'Private history');
 await f.save(a,'Web only biology');
 assert.equal((await f.control(b,math,'enableTelegram')).status,409);
 assert.equal((await f.control(a,math,'enableTelegram')).status,200);
 assert.equal((await f.control(b,history,'enableTelegram')).status,200);
 f.set(due);
 const secret='student-schedule-fixture-'.repeat(3);Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
 const {POST}=await import('../app/api/[...path]/route.ts');
 const request=(headers:Record<string,string>)=>POST(new Request('http://localhost'+ingress,{method:'POST',headers,body:'{}'}));
 assert.equal((await request({})).status,401);assert.equal(f.sends.length,0);
 const caller={automationId:'student-study-checkins',deploymentId:'00000000-0000-4000-8000-000000000001',replicaId:'00000000-0000-4000-8000-000000000002'};
 const timestamp=String(Math.floor(due/1000)), nonce=crypto.randomUUID().replaceAll('-',''), identity=JSON.stringify(caller);
 const signature=createHmac('sha256',secret).update(['v2',timestamp,nonce,ingress,identity].join('.')).digest('hex');
 const verified=await request({'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,'x-oron-scheduler-caller':identity,authorization:'Oron-HMAC-v2 '+signature});
 assert.equal(verified.status,200);
 assert.deepEqual(f.sends.map(v=>v.chatId).sort(),['101','202']);
 assert.ok(f.sends.find(x=>x.chatId==='101')!.text.includes('Private algebra'));
 assert.ok(f.sends.find(x=>x.chatId==='202')!.text.includes('Private history'));
 assert.ok(!JSON.stringify(f.sends).includes('Web only biology'));
 const rows=await Promise.all([f.list(a),f.list(b)]);
 for(const [student,goal] of [[0,math],[1,history]] as const){
  const row=rows[student].find(v=>v.id===goal.id)!;
  assert.equal(row.telegram?.latest?.sourcePath,ingress);assert.equal(row.telegram?.latest?.status,'sent');
  assert.ok(row.telegram?.latest?.messageId);assert.equal(row.telegram?.latest?.scheduledFor,due);
  assert.equal(row.lastCheckedAt,null);assert.equal(row.due,true);
 }
 const stored=f.sqlite.prepare("SELECT json_extract(data,'$.telegram.latest.schedulerCredential') AS attribution FROM records WHERE id=?").get(math.id);
 const evidence=JSON.parse(String(stored?.attribution));
 assert.equal(evidence.credentialLabel,'Oron wake-up scheduler credential');
 assert.equal(evidence.signedTimestamp,Math.floor(due/1000));assert.deepEqual(evidence.caller,caller);
 assert.match(evidence.requestNonce,/^[a-f0-9]{32}$/);
 assert.match(JSON.stringify(rows[0]),/Private algebra/);assert.doesNotMatch(JSON.stringify(rows[0]),/Private history/);
 await Promise.all([f.tick(),f.tick()]);assert.equal(f.sends.length,2);
});

test('rejected sends retry once with backoff; uncertain accepts and restarted workers never replay an occurrence',async t=>{
 const f=await setup(t);await f.link(a,101);
 const goal=await f.save(a,'Coursework');await f.control(a,goal,'enableTelegram');
 f.set(due);f.respond(()=>Response.json({ok:false,error_code:429},{status:429}));
 await Promise.all([f.tick(),f.tick()]);assert.equal(f.sends.length,1);
 assert.equal((await f.list(a))[0].telegram?.latest?.status,'failed');
 f.set(due+STUDENT_DELIVERY_LIMITS.retryMs-1);await f.tick();assert.equal(f.sends.length,1);
 f.set(due+STUDENT_DELIVERY_LIMITS.retryMs);f.respond(()=>{throw new Error('simulated lost acknowledgement');});
 await f.tick();assert.equal(f.sends.length,2);
 assert.equal((await f.list(a))[0].telegram?.latest?.status,'uncertain');
 f.respond(undefined);f.set(due+30*60_000);await f.tick();assert.equal(f.sends.length,2);
 f.set(due+24*60*60_000);await f.tick();assert.equal(f.sends.length,3);
 assert.equal((await f.list(a))[0].telegram?.latest?.status,'sent');
});

test('quiet hours, pause, resume, terminal stop and channel relinking gate scheduled student sends',async t=>{
 const f=await setup(t);await f.link(a,101);
 let goal=await f.save(a,'Evening reading','23:00');
 goal=(await f.control(a,goal,'enableTelegram')).data;
 f.set(Date.parse('2026-11-25T23:00:00Z'));assert.equal((await f.tick()).deferred,1);
 assert.equal(f.sends.length,0);
 assert.equal((await f.list(a))[0].telegram?.nextAt,Date.parse('2026-11-26T07:00:00Z'));
 goal=(await f.control(a,goal,'pauseTelegram')).data;
 f.set(Date.parse('2026-11-26T07:00:00Z'));await f.tick();assert.equal(f.sends.length,0);
 goal=(await f.control(a,goal,'enableTelegram')).data;
 f.set(Date.parse('2026-11-27T07:00:00Z'));await f.tick();assert.equal(f.sends.length,1);
 const linked=await f.channel(a);await f.channel(a,{operation:'unlink',version:linked.data.version});
 await f.link(a,303);
 assert.equal((await f.list(a))[0].telegram?.enabled,false,'the workspace reflects a replaced channel immediately');
 f.set(Date.parse('2026-11-28T07:00:00Z'));await f.tick();assert.equal(f.sends.length,1);
 goal=(await f.list(a))[0];assert.equal(goal.telegram?.enabled,false);
 goal=(await f.control(a,goal,'enableTelegram')).data;
 goal=(await f.control(a,goal,'stop')).data;
 assert.equal(goal.status,'stopped');assert.equal(goal.telegram?.enabled,false);
 f.set(Date.parse('2026-11-29T07:00:00Z'));await f.tick();assert.equal(f.sends.length,1);
 assert.ok(!f.sends.some(v=>v.chatId==='901'||v.chatId==='303'));
});

test('bounded ticks drain due recipients; a removed grant cannot send and a late occurrence is skipped',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 for(let i=0;i<STUDENT_DELIVERY_LIMITS.perTick+2;i++)await f.control(a,await f.save(a,'Task '+i),'enableTelegram');
 await f.control(b,await f.save(b,'Removed grant'),'enableTelegram');
 const revoke=await f.request(owner,'/api/student-workspace-access','POST',{actor:b,active:false,generation:null});assert.equal(revoke.status,200);
 f.set(due);assert.equal((await f.tick()).sent,STUDENT_DELIVERY_LIMITS.perTick);assert.equal((await f.tick()).sent,2);
 assert.ok(f.sends.every(v=>v.chatId==='101'));
 f.set(due+25*60*60_000);const late=await f.tick();assert.equal(late.missed,STUDENT_DELIVERY_LIMITS.perTick+2);assert.equal(late.sent,0);
});


test('signed private replies check, pause or stop only the current goal which produced the replied-to message',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 for(const [actor,title] of [[a,'Chemistry'],[a,'Spanish'],[a,'Physics'],[b,'Other student']]){
  assert.equal((await f.control(actor,await f.save(actor,title),'enableTelegram')).status,200);
 }
 f.set(due);await f.tick();
 const goals=await f.list(a),other=(await f.list(b))[0];
 const find=(title:string)=>goals.find(g=>g.title===title)!;
 const reply=(chat:number,id:number,text:string,ref:number,sender=123456)=>{
  const update=f.update(chat,text,id);
  return {...update,message:{...update.message,reply_to_message:{message_id:ref,chat:{id:chat,type:'private'},from:{id:sender,is_bot:true}}}};
 };
 const chemistry=find('Chemistry'),spanish=find('Spanish'),physics=find('Physics');
 const ref=(g:StudentStudyGoal)=>g.telegram!.latest!.messageId!;
 await f.hook(reply(202,71100,'stop',ref(chemistry)));
 await f.hook(reply(101,71101,'stop',ref(chemistry),98765));
 assert.equal((await f.list(a)).find(g=>g.id===chemistry.id)!.status,'active');
 const check=reply(101,71102,'check in',ref(chemistry));
 await f.hook(check);await f.hook(check);
 await f.hook(reply(101,71103,'pause',ref(spanish)));
 await f.hook(reply(101,71104,'stop',ref(physics)));
 const after=await f.list(a);
 assert.equal(after.find(g=>g.id===chemistry.id)!.lastCheckedAt,due);
 assert.equal(after.find(g=>g.id===spanish.id)!.telegram?.enabled,false);
 assert.equal(after.find(g=>g.id===physics.id)!.status,'stopped');
 assert.equal((await f.list(b)).find(g=>g.id===other.id)!.status,'active');
 assert.equal(f.sends.filter(s=>s.text==='Your check-in was recorded.').length,1);
 assert.ok(!f.sends.some(s=>s.chatId==='901'));
});


test('after Telegram acceptance a storage fault leaves uncertainty and a fresh worker does not repeat the send',async t=>{
 const f=await setup(t);await f.link(a,101);
 const goal=await f.save(a,'Read chapter seven');await f.control(a,goal,'enableTelegram');f.set(due);
 f.onNext("SET data=json_set(data,'$.telegram.latest.status','sent'",()=>{throw new Error('Synthetic outage after provider acceptance');});
 await assert.rejects(f.tick(),/Synthetic outage/);
 assert.equal(f.sends.length,1);assert.equal((await f.list(a))[0].telegram?.latest?.status,'uncertain');
 const fresh=await import(new URL('../lib/oron/student-study-delivery.ts?worker-restart',import.meta.url).href) as typeof import('../lib/oron/student-study-delivery.ts');
 const resumed=await fresh.tickStudentStudyGoals(owner,due+60_000,ingress);
 assert.equal(resumed.sent,0);assert.equal(f.sends.length,1);
});

test('a stop during binding revalidation fences the actual outbound request',async t=>{
 const f=await setup(t);await f.link(a,101);
 const goal=await f.save(a,'Later revision');await f.control(a,goal,'enableTelegram');f.set(due);
 f.onNext("SELECT 1 AS ok FROM records WHERE id=?",()=>{
  f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.version','changed-by-other-request','$.telegram.enabled',json('false'),'$.telegram.dueAt',NULL,'$.telegram.readyAt',NULL) WHERE id=?").run(goal.id);
 });
 const result=await f.tick();assert.equal(result.failed,1);assert.equal(f.sends.length,0);
 assert.equal((await f.list(a))[0].telegram?.enabled,false);
});

test('a wake-up during quiet hours cannot refresh an old missed occurrence into a morning send',async t=>{
 const f=await setup(t);await f.link(a,101);
 await f.control(a,await f.save(a,'Afternoon study'),'enableTelegram');
 f.set(Date.parse('2026-11-25T23:45:00Z'));await f.tick();assert.equal(f.sends.length,0);
 f.set(Date.parse('2026-11-26T07:00:00Z'));
 const result=await f.tick();assert.equal(result.missed,1);assert.equal(result.sent,0);assert.equal(f.sends.length,0);
});


test('private quiet hours use the student preference zone and a new setting releases a waiting occurrence',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
 const {studentNotificationPreferences,saveStudentNotificationPreferences}=await import('../lib/oron/student-notification-preferences.ts');
 const student=await studentWorkspace(a);
 assert.equal(student.mode,'student');
 const grant=student.grant;
 const saveQuiet=async(start:string,end:string)=>{
  const current=await studentNotificationPreferences(grant);
  return saveStudentNotificationPreferences(grant,{...current,timeZone:'America/New_York',quietHours:{start,end}});
 };
 await saveQuiet('12:00','17:00');
 await f.control(a,await f.save(a,'Private revision'),'enableTelegram');
 await f.control(b,await f.save(b,'Other recipient'),'enableTelegram');
 f.set(due);
 assert.equal((await f.tick()).deferred,1);assert.deepEqual(f.sends.map(s=>s.chatId),['202']);
 const paused=(await f.list(a))[0];
 assert.equal(paused.telegram?.nextAt,Date.parse('2026-11-25T22:00:00Z'));
 f.set(due+5*60_000);
 await saveQuiet('22:30','07:00');
 assert.equal((await f.tick()).sent,1);
 assert.deepEqual(f.sends.map(s=>s.chatId),['202','101']);
 assert.equal((await f.list(a))[0].telegram?.latest?.scheduledFor,due);
 f.set(due+6*60_000);await f.tick();assert.equal(f.sends.length,2);
});

test('a quiet-hour edit after the claim prevents external I/O and rechecks the same occurrence',async t=>{
 const f=await setup(t);await f.link(a,101);
 const goal=await f.save(a,'Wait for a fresh decision');await f.control(a,goal,'enableTelegram');f.set(due);
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
 const {saveStudentNotificationPreferences}=await import('../lib/oron/student-notification-preferences.ts');
 const student=await studentWorkspace(a);assert.equal(student.mode,'student');
 await saveStudentNotificationPreferences(student.grant,{timeZone:'Europe/London',quietHours:{start:'22:00',end:'07:00'},version:null,grantVersion:null});
 f.onNext("SELECT 1 AS ok FROM records WHERE id=?",()=>{
  // Replace the precise stored policy as the final pre-send SQL starts.
  f.sqlite.prepare("DELETE FROM keys WHERE key GLOB 'student-delivery-preferences:*'").run();
 });
 assert.equal((await f.tick()).deferred,1);assert.equal(f.sends.length,0);
 const snapshot=(await f.list(a))[0];
 assert.equal(snapshot.telegram?.nextAt,due);
 assert.equal((await f.tick()).sent,1);assert.equal(f.sends.length,1);
 assert.equal((await f.list(a))[0].telegram?.latest?.scheduledFor,due);
});


test('a signed skip and web skip advance the exact occurrence without recording completion',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const initial=await f.save(a,'Chemistry review'),enabled=(await f.control(a,initial,'enableTelegram')).data;
 const webOnly=await f.save(a,'Quiet library');
 assert.equal((await f.control(a,enabled,'skip')).status,409);
 f.set(due);assert.equal((await f.tick()).sent,1);
 const delivered=(await f.list(a)).find(row=>row.id===initial.id)!;
 const reply=(chat:number,id:number,text:string)=>{
  const update=f.update(chat,text,id);
  return {...update,message:{...update.message,reply_to_message:{message_id:delivered.telegram!.latest!.messageId,chat:{id:chat,type:'private'},from:{id:123456,is_bot:true}}}};
 };
 await f.hook(reply(202,86100,'skip'));
 assert.equal((await f.list(a)).find(row=>row.id===initial.id)!.due,true);
 await f.hook(reply(101,86101,'skip'));
 await f.hook(reply(101,86101,'skip'));
 await f.hook(reply(101,86102,'check in'));
 const updated=(await f.list(a)).find(row=>row.id===initial.id)!;
 assert.equal(updated.lastCheckedAt,null);
 assert.equal(updated.nextDueAt,due+24*60*60_000);
 assert.equal(updated.telegram!.latest!.messageId,delivered.telegram!.latest!.messageId);
 assert.equal((await f.control(a,webOnly,'skip')).data.lastCheckedAt,null);
 assert.equal((await f.control(a,webOnly,'check')).status,409);
 assert.equal((await f.tick()).sent,0);
 f.set(due+24*60*60_000);assert.equal((await f.tick()).sent,1);
 assert.equal(f.sends.filter(item=>/Study check-in: Chemistry review/.test(item.text)).length,2);
});

test('a reviewed goal revision preserves history and exact delivery but invalidates a stale occurrence',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const initial=await f.save(a,'Chemistry');
 await f.control(a,initial,'enableTelegram');
 f.set(due);assert.equal((await f.tick()).sent,1);
 const original=(await f.list(a))[0];
 const last=original.telegram?.latest?.messageId;
 const checked=(await f.control(a,original,'check')).data;
 const revise={operation:'reviewRevision',id:checked.id,version:checked.version,title:'Small chemistry step',
  nextStep:'Read one paragraph',schedule:{type:'daily',time:'19:00'},timeZone:'Europe/London',tone:'direct'};
 const post=(actor:string,input:object)=>f.request(actor,path,'POST',input);
 assert.equal((await post(b,revise)).status,409);
 const reviewResponse=await post(a,revise);assert.equal(reviewResponse.status,200);
 const review=await reviewResponse.json() as StudyGoalReview;
 assert.equal(review.nextDueAt,due+60*60_000);assert.equal(review.telegram,true);
 assert.equal((await f.list(a))[0].title,'Chemistry');
 assert.equal((await post(b,{operation:'confirm',token:review.token})).status,409);
 const commit=await post(a,{operation:'confirm',token:review.token});assert.equal(commit.status,200);
 const result=await commit.json() as StudentStudyGoal;
 assert.equal(result.id,initial.id);assert.equal(result.lastCheckedAt,due);assert.equal(result.telegram?.latest?.messageId,last);
 assert.equal(result.telegram?.nextAt,review.nextDueAt);
 assert.equal((await post(a,{operation:'confirm',token:review.token})).status,200);
 assert.equal((await f.control(a,checked,'stop')).status,409);
 f.set(review.nextDueAt);assert.equal((await f.tick()).sent,1);
 assert.match(f.sends.at(-1)!.text,/Small chemistry step[\s\S]*Next step: Read one paragraph/);
});
