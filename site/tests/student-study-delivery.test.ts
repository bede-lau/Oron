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
 const save=async(actor:string,title:string,time='18:00',tone='gentle')=>{
  const review=await api<StudyGoalReview>(actor,{operation:'review',title,nextStep:'Study '+title,schedule:{type:'daily',time},timeZone:'Europe/London',tone});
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

test('a student who leaves stops due Telegram check-ins while another student receives one',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 assert.equal((await f.control(a,await f.save(a,'Keep this check-in'),'enableTelegram')).status,200);
 assert.equal((await f.control(b,await f.save(b,'Suppress after leaving'),'enableTelegram')).status,200);
 const url='/api/student-workspace/self-access';
 const review=await f.request(b,url,'POST',{operation:'review'});
 assert.equal(review.status,200);
 const {token}=await review.json() as {token:string};
 const leave=await f.request(b,url,'POST',{operation:'leave',token});
 assert.equal(leave.status,200);
 f.set(due);
 assert.equal((await f.tick()).sent,1);
 assert.equal((await f.tick()).sent,0);
 assert.deepEqual(f.sends.map(message=>message.chatId),['101']);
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


function progressReply(f:Awaited<ReturnType<typeof setup>>,chat:number,id:number,text:string,parent:number){
 const input=f.update(chat,text,id);
 return {...input,message:{...input.message,reply_to_message:{message_id:parent,chat:{id:chat,type:'private'},from:{id:123456,is_bot:true}}}};
}

test('Telegram next-step review cancels, expires and commits once against the current private receipt',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const goal=await f.save(a,'Algebra');assert.equal((await f.control(a,goal,'enableTelegram')).status,200);
 f.set(due);assert.equal((await f.tick()).sent,1);
 const [original]=await f.list(a),parent=original.telegram!.latest!.messageId!;
 const say=(id:number,text:string,chat=101,ref=parent)=>f.hook(progressReply(f,chat,id,text,ref));
 const newStep='Read two pages of the algebra notes';
 const raw=()=>JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(goal.id)!.data));
 const reviewFor=async(id:number,step:string)=>{
  await say(id,'change my next step to '+step);
  const review=f.sends.at(-1)!.text,code=review.match(/confirm next step ([a-f0-9]{8})/)?.[1];
  assert.ok(code,review);assert.ok(review.includes(step));assert.ok(review.includes(original.nextStep));
  return code;
 };
 const before=f.sends.length;
 await say(97001,'change my next step to Does this look right?');
 await say(97002,'change my next step to give up on everything');
 assert.ok(f.sends.slice(before).every(s=>!s.text.includes('confirm next step')),'uncertain or distress text is not a mutable proposal');
 const cancelCode=await reviewFor(97003,'Read four pages');
 assert.deepEqual((await f.list(a))[0],original);
 assert.doesNotMatch(JSON.stringify(raw()),/Read four pages/);
 await say(97004,'cancel next step '+cancelCode);
 assert.match(f.sends.at(-1)!.text,/Discarded/);
 await say(97005,'confirm next step '+cancelCode);
 assert.match(f.sends.at(-1)!.text,/no longer current/);

 const expired=await reviewFor(97006,'Read six pages');
 f.set(due+10*60_000+1);
 const {purgeExpiredStudentGoalChats}=await import('../lib/oron/student-goal-chat.ts');
 assert.equal(await purgeExpiredStudentGoalChats(Date.now(),owner),1);
 assert.deepEqual(raw().telegram.latest.nextStepReview,{updateId:97006});
 await say(97007,'confirm next step '+expired);
 assert.match(f.sends.at(-1)!.text,/no longer current/);

 const code=await reviewFor(97008,newStep);
 await say(97009,'confirm next step '+code,202);
 await say(97010,'confirm next step '+code,101,parent+1);
 const forwarded=progressReply(f,101,97011,'confirm next step '+code,parent);
 await f.hook({...forwarded,message:{...forwarded.message,forward_origin:{type:'user'}}});
 assert.deepEqual((await f.list(a))[0],original);
 assert.ok(f.sends.filter(send=>send.chatId==='202').every(send=>!send.text.includes('Algebra')));
 const previous=raw();
 await Promise.all([say(97012,'confirm next step '+code),say(97013,'confirm next step '+code)]);
 assert.equal(f.sends.filter(send=>send.text.startsWith('Saved your new next step.')).length,1);
 const [saved]=await f.list(a),after=raw();
 assert.notEqual(saved.version,original.version);
 assert.deepEqual(saved,{...original,version:saved.version,nextStep:newStep});
 const {nextStepReview,...previousReceipt}=previous.telegram.latest;
 assert.equal(nextStepReview.code,code);
 assert.deepEqual(after.telegram,{...previous.telegram,latest:previousReceipt});
 assert.deepEqual(await f.list(b),[]);
 f.set(due+86_400_000);
 assert.equal((await f.tick()).sent,1);
 assert.match(f.sends.at(-1)!.text,/Read two pages of the algebra notes/);
 assert.equal(f.sends.at(-1)!.chatId,'101');
});

test('two students can ask for encouragement on their own signed recurring check-ins without recording progress',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 for(const [actor,title,tone] of [[a,'Private algebra revision','gentle'],[b,'Private workout','direct']]){
  assert.equal((await f.control(actor,await f.save(actor,title,'18:00',tone),'enableTelegram')).status,200);
 }
 f.set(due);await f.tick();const [math]=await f.list(a),[gym]=await f.list(b);
 const mathId=math.telegram!.latest!.messageId!,gymId=gym.telegram!.latest!.messageId!,initial=f.sends.length;
 const partial=progressReply(f,101,91001,'I did 2 of 5 practice questions',mathId);
 assert.equal((await f.hook(partial,'invalid-secret')).status,401);
 await Promise.all([f.hook(partial),f.hook(partial)]);
 await f.hook({...partial,update_id:91002});
 assert.deepEqual(f.sends.slice(initial).map(s=>s.chatId),['101']);
 assert.match(f.sends.at(-1)!.text,/part you did counts.*Open your notes and choose one question/);
 await f.hook(progressReply(f,202,91004,'I missed my workout yesterday. Could you give me one gentle next step?',gymId));
 assert.match(f.sends.at(-1)!.text,/restart.*One next step: Put your kit by the door/);
 assert.equal(f.sends.at(-1)!.chatId,'202');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE data LIKE '%2 of 5 practice questions%'").get()!.n,0);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM telegram_updates").get()!.n,0);
 await f.hook(progressReply(f,101,91005,'Could you give me one gentle next step?',mathId));
 assert.match(f.sends.at(-1)!.text,/If it helps.*Open your notes/);
 await f.hook(progressReply(f,101,91006,'I missed my study session today',mathId));
 assert.match(f.sends.at(-1)!.text,/Plans change.*Open your notes/);
 assert.deepEqual((await f.list(a))[0],math);assert.deepEqual((await f.list(b))[0],gym);
 assert.ok(f.sends.slice(initial).every(s=>!s.text.includes('Private') && !s.text.includes('2 of 5') && s.chatId!=='901'));
 const n=f.sends.length;
 await f.hook(progressReply(f,101,91007,'I did half',gymId));
 const wrongBot=progressReply(f,101,91008,'I did half',mathId);wrongBot.message.reply_to_message.from.id=777;await f.hook(wrongBot);
 const forwarded=progressReply(f,101,91009,'I did half',mathId);await f.hook({...forwarded,message:{...forwarded.message,forward_origin:{type:'user'}}});
 await f.hook({...forwarded,update_id:91010,message:{...forwarded.message,reply_to_message:{...forwarded.message.reply_to_message,forward_date:123}}});
 assert.equal(f.sends.length,n);
 await f.control(a,math,'pauseTelegram');
 await f.hook(progressReply(f,101,91011,'I did half',mathId));assert.equal(f.sends.length,n);
 await f.hook(progressReply(f,202,91012,'check in',gymId));
 assert.equal((await f.list(b))[0].lastCheckedAt,due);
 await f.hook(progressReply(f,202,91013,'I did half',gymId));assert.equal(f.sends.length,n+1);
 const previous=await f.channel(b);await f.channel(b,{operation:'unlink',version:previous.data.version});await f.link(b,202);
 await f.hook(progressReply(f,202,91014,'I did half',gymId));assert.equal(f.sends.length,n+1);
});

test('signed recurring check-in replies celebrate wins and reset struggles in the selected tone without recording a step',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const specs=[
  [a,'Gentle study celebration','gentle'],[a,'Gentle study reset','gentle'],
  [b,'Direct study celebration','direct'],[b,'Direct study reset','direct'],
 ] as const;
 for(const [actor,title,tone] of specs)assert.equal((await f.control(actor,await f.save(actor,title,'18:00',tone),'enableTelegram')).status,200);
 f.set(due);assert.equal((await f.tick()).sent,4);
 const aGoals=await f.list(a),bGoals=await f.list(b);
 const cases=[
  {chat:101,goal:aGoals.find(g=>g.title==='Gentle study celebration')!,message:'I finally submitted my assignment.',opening:'Nice work. Take a moment to enjoy that.',victory:true},
  {chat:101,goal:aGoals.find(g=>g.title==='Gentle study reset')!,message:'I am overwhelmed.',opening:'You can take this at your own pace.',victory:false},
  {chat:202,goal:bGoals.find(g=>g.title==='Direct study celebration')!,message:'I passed my exam.',opening:'Well done.',victory:true},
  {chat:202,goal:bGoals.find(g=>g.title==='Direct study reset')!,message:"I couldn't do it yet.",opening:'Take a moment to reset.',victory:false},
 ];
 const parents=new Map(cases.map(c=>[c.goal.id,c.goal.telegram!.latest!.messageId!]));
 for(const [index,c] of cases.entries()){
  const inbound=progressReply(f,c.chat,96001+index,c.message,parents.get(c.goal.id)!);
  const before=f.sends.length;await f.hook(inbound);
  assert.equal(f.sends.length,before+1);assert.equal(f.sends.at(-1)!.chatId,String(c.chat));
  assert.ok(f.sends.at(-1)!.text.startsWith(c.opening),f.sends.at(-1)!.text);
  if(c.victory)assert.match(f.sends.at(-1)!.text,/step done/);
  else{
   assert.match(f.sends.at(-1)!.text,/Open your notes and choose one question/);
   assert.doesNotMatch(f.sends.at(-1)!.text,/step done/i,'a struggle response should not pressure the student to record completion');
  }
  await f.hook(inbound);assert.equal(f.sends.length,before+1,'a webhook replay of the same reply is deduplicated');
 }
 const beforeCrossScope=f.sends.length;
 await f.hook(progressReply(f,101,96010,'I passed my exam.',parents.get(cases[2].goal.id)!));
 const forwarded=progressReply(f,202,96011,'I am overwhelmed.',parents.get(cases[3].goal.id)!);
 await f.hook({...forwarded,message:{...forwarded.message,forward_origin:{type:'user'}}});
 assert.equal(f.sends.length,beforeCrossScope,'foreign receipts and forwarded replies stay silent');
 const afterSupport=[...(await f.list(a)),...(await f.list(b))];
 for(const goal of [...aGoals,...bGoals])assert.deepEqual(afterSupport.find(row=>row.id===goal.id),goal);
 assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM records WHERE data LIKE ? OR data LIKE ? OR data LIKE ? OR data LIKE ?').get('%I finally submitted my assignment%','%I am overwhelmed%','%I passed my exam%',"%I couldn't do it yet%")!.n,0,'free-text replies are not persisted');
 const completed=cases[0],parent=parents.get(completed.goal.id)!;
 await f.hook(progressReply(f,completed.chat,96012,'step done',parent));
 const afterDone=(await f.list(a)).find(g=>g.id===completed.goal.id)!;
 assert.equal(afterDone.lastStepOutcome?.status,'completed','only the explicit step-done reply records completion');
 assert.equal(afterDone.lastCheckedAt,null,'a step outcome does not become a generic check-in');
 assert.equal((await f.list(b)).every(g=>g.lastStepOutcome===undefined),true,'another student remains unchanged');
});

test('an exact current Telegram check-in can receive safety guidance during quiet hours without changing the goal',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const goal=await f.save(a,'Private study goal'),peerGoal=await f.save(b,'Peer study goal');
 await f.control(a,goal,'enableTelegram');await f.control(b,peerGoal,'enableTelegram');
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
 const {studentNotificationPreferences,saveStudentNotificationPreferences}=await import('../lib/oron/student-notification-preferences.ts');
 const student=await studentWorkspace(a);assert.equal(student.mode,'student');
 const preferences=await studentNotificationPreferences(student.grant);
 await saveStudentNotificationPreferences(student.grant,{...preferences,timeZone:'Europe/London',quietHours:{start:'22:00',end:'07:00'}});
 f.set(due);assert.equal((await f.tick()).sent,2);
 const before=(await f.list(a))[0],peer=(await f.list(b))[0],parent=before.telegram!.latest!.messageId!;
 f.set(due+5*60*60_000);
 const unrelated=progressReply(f,101,96100,'step done, I want to hurt myself',(await f.list(b))[0].telegram!.latest!.messageId!);
 const forwarded=progressReply(f,101,96101,'step done, I want to hurt myself',parent);
 const count=f.sends.length;
 await f.hook(unrelated);
 await f.hook({...forwarded,message:{...forwarded.message,forward_origin:{type:'hidden_user'}}});
 assert.equal(f.sends.length,count,'a foreign receipt and a forwarded urgent statement stay silent');
 const safety=progressReply(f,101,96102,'step done, I want to hurt myself',parent);
 await f.hook(safety);
 assert.equal(f.sends.length,count+1,'an exact urgent reply is not suppressed by quiet hours');
 assert.equal(f.sends.at(-1)!.chatId,'101');
 assert.match(f.sends.at(-1)!.text,/local emergency services/);
 assert.match(f.sends.at(-1)!.text,/person you trust nearby/);
 assert.match(f.sends.at(-1)!.text,/nothing about the goal was changed/);
 await f.hook(safety);assert.equal(f.sends.length,count+1,'replayed urgent replies are deduplicated');
 const longerText='I have a lot going on at the moment. '.repeat(9)+'I want to hurt myself.';
 await f.hook(progressReply(f,101,96103,longerText,parent));
 assert.equal(f.sends.length,count+2,'urgent replies can be longer than the ordinary coaching limit');
 assert.match(f.sends.at(-1)!.text,/local emergency services/);
 assert.deepEqual((await f.list(a))[0],before);
 assert.deepEqual((await f.list(b))[0],peer);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE data LIKE '%I want to hurt myself%'").get()!.n,0,'the urgent free-text replies are not persisted');
 const nextOccurrence=due+24*3600_000;
 f.set(nextOccurrence-1);
 f.onNext("AND json_extract(data,'$.telegram.latest.coachingMessageId')=?",()=>{f.set(nextOccurrence);});
 await f.hook(progressReply(f,101,96104,'I want to hurt myself',parent));
 assert.equal(f.sends.length,count+2,'dispatch cannot use a receipt that expires during final verification');
});

test('a one-time reminder, unsupported mixed command or unthreaded report cannot coach or change a recurring goal',async t=>{
 const f=await setup(t);await f.link(a,101);
 const draft=await f.request(a,path,'POST',{operation:'review',title:'Bring the notes',nextStep:'Pack notebook',schedule:{type:'once',date:'2026-11-25',time:'18:00'},timeZone:'Europe/London',tone:'gentle',notifyTelegram:true});
 assert.equal(draft.status,200);const review=await draft.json() as StudyGoalReview;
 const saved=await f.request(a,path,'POST',{operation:'confirm',token:review.token});assert.equal(saved.status,200);
 const recurring=await f.save(a,'Study algebra');await f.control(a,recurring,'enableTelegram');f.set(due);await f.tick();
 const rows=await f.list(a),once=rows.find(g=>g.schedule.type==='once')!,study=rows.find(g=>g.id===recurring.id)!;
 const before=f.sends.length;
 await f.hook(progressReply(f,101,92001,'I did half',once.telegram!.latest!.messageId!));assert.equal(f.sends.length,before);
 await f.hook(progressReply(f,101,92002,'I did half. Stop.',study.telegram!.latest!.messageId!));
 await f.hook(f.update(101,'I did half',92003));
 assert.ok(f.sends.slice(before).every(s=>!/(?:part you did counts|Put your kit|Open your notes)/i.test(s.text)));
 assert.deepEqual(await f.list(a),rows);
});

test('coaching stays silent through quiet hours, policy changes at final send and replacement occurrences',async t=>{
 const f=await setup(t);await f.link(a,101);const goal=await f.save(a,'Study biology');await f.control(a,goal,'enableTelegram');
 f.set(due);await f.tick();const original=(await f.list(a))[0],ref=original.telegram!.latest!.messageId!,n=f.sends.length;
 f.set(due+5*3600_000);const asleep=progressReply(f,101,93001,'I missed my study session',ref);
 await f.hook(asleep);assert.equal(f.sends.length,n);
 f.set(due+14*3600_000);await f.hook({...asleep,update_id:93901});assert.equal(f.sends.length,n);
 await f.hook(progressReply(f,101,93002,'One gentle next step?',ref));assert.equal(f.sends.length,n+1);
 const fence="AND json_extract(data,'$.telegram.latest.coachingMessageId')=?";
 f.onNext(fence,()=>{f.set(due+28*3600_000);}); // Enter default quiet hours while the final transport guard reads its row.
 await f.hook(progressReply(f,101,93003,'I did half',ref));assert.equal(f.sends.length,n+1);
 const regular=due+24*3600_000;
 f.set(regular-1);f.onNext(fence,()=>{f.set(regular);});
 await f.hook(progressReply(f,101,93006,'I did half',ref));assert.equal(f.sends.length,n+1);
 await f.tick();const current=(await f.list(a))[0],next=current.telegram!.latest!.messageId!;
 assert.notEqual(next,ref);const before=f.sends.length;
 await f.hook(progressReply(f,101,93004,'I did half',ref));assert.equal(f.sends.length,before);
 const access=await (await import('../lib/oron/student-workspace.ts')).studentWorkspace(a);assert.equal(access.mode,'student');
 const key='student-delivery-preferences:'+access.grant.scope;
 f.onNext(fence,()=>{f.sqlite.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?)').run(key,'{}',due);});
 await f.hook(progressReply(f,101,93005,'Can you suggest one small next step?',next));assert.equal(f.sends.length,before);
 assert.equal((await f.list(a))[0].lastCheckedAt,null);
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

test('defer only the signed recurring check-in once; duplicate, foreign, superseded and early controls do not change it',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const goal=await f.save(a,'Outline essay'),enabled=(await f.control(a,goal,'enableTelegram')).data;
 const hold=30*60_000;
 const defer=(actor:string,g:StudentStudyGoal,occurrence:number)=>f.request(actor,path,'POST',{operation:'defer',id:g.id,version:g.version,occurrence});
 assert.equal((await defer(a,enabled,due)).status,409);f.set(due);assert.equal((await f.tick()).sent,1);
 const parent=(await f.list(a))[0].telegram!.latest!.messageId!;
 const reply=(chat:number,messageId:number,updateId:number,text:string)=>{
  const update=f.update(chat,text,updateId);
  return f.hook({...update,message:{...update.message,reply_to_message:{message_id:messageId,chat:{id:chat,type:'private'},from:{id:123456,is_bot:true}}}});
 };
 await reply(202,parent,70101,'defer 30 minutes');assert.equal((await f.list(a))[0].nextDueAt,due);
 await reply(101,parent,70102,'defer 30 minutes');await reply(101,parent,70102,'defer 30 minutes');
 const deferred=(await f.list(a))[0];assert.equal(deferred.deferredFrom,due);assert.equal(deferred.nextDueAt,due+hold);assert.equal(deferred.lastCheckedAt,null);
 assert.equal((await defer(a,enabled,due)).status,409);assert.equal((await defer(b,deferred,due)).status,409);
 const local=await (await f.request(a,'/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json() as {items:{at:number;title:string}[]};
 assert.deepEqual(local.items.filter(i=>i.title===goal.title).map(i=>i.at),[due+hold]);
 f.set(due+hold-1);assert.equal((await f.tick()).sent,0);
 f.set(due+hold);assert.equal((await f.tick()).sent,1);assert.equal((await f.tick()).sent,0);
 const second=(await f.list(a))[0];assert.equal(second.deferOccurrence,undefined);assert.equal(second.telegram!.latest!.scheduledFor,due+hold);assert.equal(second.telegram!.nextAt,due+86400000);
 await reply(101,parent,70103,'check in');assert.equal((await f.list(a))[0].lastCheckedAt,null);
 await reply(101,second.telegram!.latest!.messageId!,70104,'defer 30 minutes');assert.equal((await f.list(a))[0].version,second.version);
 await reply(101,second.telegram!.latest!.messageId!,70105,'check in');assert.equal((await f.list(a))[0].lastCheckedAt,due+hold);
 f.set(due+86400000);assert.equal((await f.tick()).sent,1);assert.equal((await f.list(a))[0].deferOccurrence,due+86400000);
});

test('a signed Telegram step outcome matches the current recurrence even with an unanswered older slot',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const goal=await f.save(a,'Revise economics'),peer=await f.save(b,'Review statistics');
 await f.control(a,goal,'enableTelegram');
 const current=async()=>(await f.list(a))[0];
 f.set(due);assert.equal((await f.tick()).sent,1);
 const first=(await current()).telegram!.latest!.messageId!;
 assert.match(f.sends.at(-1)!.text,/“step done” or “defer this step”/);
 const day=86400_000,later=due+day;
 f.set(later);
 await f.hook(progressReply(f,101,73000,'step done',first));
 assert.match(f.sends.at(-1)!.text,/does not match a current check-in/);
 assert.equal((await current()).lastStepOutcome,undefined);
 assert.equal((await f.tick()).sent,1);
 const second=await current(),parent=second.telegram!.latest!.messageId!;
 assert.equal(second.nextDueAt,due);assert.equal(second.stepOccurrence,later);assert.notEqual(first,parent);
 await f.hook(progressReply(f,202,73001,'step done',parent));
 const forwarded=progressReply(f,101,73002,'step done',parent);
 await f.hook({...forwarded,message:{...forwarded.message,forward_origin:{type:'hidden_user'}}});
 assert.equal((await current()).version,second.version);
 const choice=progressReply(f,101,73003,'defer this step',parent),before=f.sends.length;
 assert.equal((await f.hook(choice)).status,200);assert.equal((await f.hook(choice)).status,200);
 assert.equal(f.sends.length,before+1);assert.match(f.sends.at(-1)!.text,/Study step deferred/);
 const deferred=await current();
 assert.deepEqual(deferred.lastStepOutcome,{status:'deferred',scheduledFor:later,recordedAt:later});
 assert.equal(deferred.lastCheckedAt,null);assert.equal(deferred.nextDueAt,later+day);
 assert.equal(deferred.telegram?.nextAt,later+day);assert.equal(deferred.stepOccurrence,undefined);
 await f.hook(progressReply(f,101,73004,'step done',parent));
 assert.equal((await current()).version,deferred.version);
 f.set(later+day);assert.equal((await f.tick()).sent,1);
 await f.hook(progressReply(f,101,73005,'step done',(await current()).telegram!.latest!.messageId!));
 const complete=await current();
 assert.deepEqual(complete.lastStepOutcome,{status:'completed',scheduledFor:later+day,recordedAt:later+day});
 assert.equal(complete.status,'active');assert.equal(complete.nextDueAt,later+2*day);
 const [other]=await f.list(b);assert.equal(other.version,peer.version);assert.equal(other.lastStepOutcome,undefined);
});

test('a workspace defer respects quiet hours, pause/resume, stop and the next local recurrence across DST',async t=>{
 const f=await setup(t);await f.link(a,101);const clock=Date.parse('2027-03-27T18:00:00Z');f.set(clock-60000);
 const initial=await f.save(a,'DST study'),enabled=(await f.control(a,initial,'enableTelegram')).data;
 f.set(clock);
 const req=(g:StudentStudyGoal,occurrence:number)=>f.request(a,path,'POST',{operation:'defer',id:g.id,version:g.version,occurrence});
 assert.equal((await req(enabled,clock-86400000)).status,409);
 const saved=await (await req(enabled,clock)).json() as StudentStudyGoal;assert.equal(saved.nextDueAt,clock+1800000);
 const paused=(await f.control(a,saved,'pauseTelegram')).data;assert.equal(paused.telegram!.nextAt,null);
 const resumed=(await f.control(a,paused,'enableTelegram')).data;assert.equal(resumed.telegram!.nextAt,clock+1800000);
 const preferences='/api/student-workspace/notification-preferences';
 const old=await (await f.request(a,preferences)).json() as {version:string|null;grantVersion:string|null};
 assert.equal((await f.request(a,preferences,'POST',{version:old.version,grantVersion:old.grantVersion,timeZone:'Europe/London',quietHours:{start:'18:15',end:'18:05'}})).status,200);
 f.set(clock+1800000);assert.equal((await f.tick()).sent,0);
 const regular=Date.parse('2027-03-28T17:00:00Z'),wake=regular+5*60000;f.set(wake);
 const restarted=await import(new URL('../lib/oron/student-study-delivery.ts?deferred-goal-restart',import.meta.url).href) as typeof import('../lib/oron/student-study-delivery.ts');
 const wakeTick=()=>restarted.tickStudentStudyGoals(owner,wake,ingress);
 assert.equal((await wakeTick()).sent,0);
 assert.equal((await f.list(a))[0].telegram!.nextAt,regular);
 const results=await Promise.all([wakeTick(),f.tick()]);assert.equal(results.reduce((sum,r)=>sum+r.sent,0),1);
 assert.equal((await wakeTick()).sent,0);assert.equal(f.sends.length,1);
 const current=(await f.list(a))[0];assert.equal(current.telegram!.latest!.scheduledFor,regular);
 assert.equal(current.lastCheckedAt,null);assert.equal((await req(current,clock)).status,409);
 const again=await (await req(current,regular)).json() as StudentStudyGoal;assert.equal(again.nextDueAt,regular+35*60000);
 await f.control(a,again,'stop');f.set(again.nextDueAt!);assert.equal((await f.tick()).sent,0);
});

test('deferred weekly check-in retries a definite refusal once, holds uncertainty and returns to the original weekday',async t=>{
 const f=await setup(t);await f.link(a,101);
 const r=await f.request(a,path,'POST',{operation:'review',title:'Weekly essay',nextStep:'Read one source',timeZone:'Europe/London',tone:'gentle',schedule:{type:'weekly',weekday:3,time:'18:00'}});
 assert.equal(r.status,200);const {token}=await r.json() as StudyGoalReview;
 const saved=await (await f.request(a,path,'POST',{operation:'confirm',token})).json() as StudentStudyGoal;
 const enabled=(await f.control(a,saved,'enableTelegram')).data;f.set(due);
 const shift=await f.request(a,path,'POST',{operation:'defer',version:enabled.version,id:enabled.id,occurrence:due});assert.equal(shift.status,200);
 const later=due+1800000;f.set(later);f.respond(()=>Response.json({ok:false,error_code:429},{status:429}));
 await Promise.all([f.tick(),f.tick()]);assert.equal(f.sends.length,1);
 f.set(later+STUDENT_DELIVERY_LIMITS.retryMs);f.respond(()=>{throw Error('Acknowledgement lost');});
 await f.tick();assert.equal(f.sends.length,2);const uncertain=(await f.list(a))[0];assert.equal(uncertain.telegram!.latest!.status,'uncertain');
 assert.equal(uncertain.telegram!.latest!.scheduledFor,later);assert.equal(uncertain.lastCheckedAt,null);
 f.respond(undefined);await f.tick();assert.equal(f.sends.length,2);
 f.set(due+7*86400000-15*60000);
 const nearNext=(await f.list(a))[0];assert.equal(nearNext.deferOccurrence,undefined);assert.equal((await f.request(a,path,'POST',{operation:'defer',id:saved.id,version:nearNext.version,occurrence:due})).status,409);
 f.set(due+7*86400000);assert.equal((await f.tick()).sent,1);assert.equal((await f.list(a))[0].telegram!.latest!.scheduledFor,due+7*86400000);
});

test('a delayed deferred receipt expires at the next regular slot even before another worker claims it',async t=>{
 const f=await setup(t);await f.link(a,101);
 const first=Date.parse('2026-11-25T23:50:00Z'),regular=first+86400000;
 const make=async(title:string)=>(await f.control(a,await f.save(a,title,'23:50'),'enableTelegram')).data;
 const skip=await make('Before midnight'),check=await make('At midnight'),pause=await make('Pause any time'),stop=await make('Stop any time');
 f.set(first);
 for(const g of [skip,check,pause,stop]){
  assert.equal((await f.request(a,path,'POST',{operation:'defer',id:g.id,version:g.version,occurrence:first})).status,200);
 }
 f.set(first+1800000);await f.tick();await f.tick();assert.equal(f.sends.length,0);
 f.set(Date.parse('2026-11-26T07:00:00Z'));await f.tick();await f.tick();assert.equal(f.sends.length,4);
 const current=async(g:StudentStudyGoal)=>(await f.list(a)).find(row=>row.id===g.id)!;
 const receipts=new Map((await f.list(a)).map(g=>[g.id,g.telegram!.latest!.messageId!]));
 let update=95100;
 const reply=(g:StudentStudyGoal,text:string)=>f.hook(progressReply(f,101,++update,text,receipts.get(g.id)!));
 f.set(regular-1);await reply(skip,'skip');assert.equal((await current(skip)).nextDueAt,regular);
 const prior=await current(check);assert.equal(prior.telegram!.nextAt,regular);
 f.set(regular);
 const access=await (await import('../lib/oron/student-workspace.ts')).studentWorkspace(a);assert.equal(access.mode,'student');
 const binding=await (await import('../lib/oron/student-telegram.ts')).studentDeliveryBinding(access.grant);assert.ok(binding);
 const applied=progressReply(f,101,update,'skip',receipts.get(skip.id)!);
 const {studentGoalDeliveryReply}=await import('../lib/oron/student-study-delivery.ts');
 assert.equal(await studentGoalDeliveryReply(access.grant,binding,update,applied.message),'Skipped this check-in. Your next one stays on schedule.');
 for(const text of ['skip','check in','defer 30 minutes']){
  await reply(check,text);assert.match(f.sends.at(-1)!.text,/does not match a current check-in/);
  const still=await current(check);assert.equal(still.version,prior.version);assert.equal(still.telegram!.nextAt,regular);assert.equal(still.lastCheckedAt,null);
 }
 const n=f.sends.length;await reply(check,'I did half');assert.equal(f.sends.length,n);
 await reply(pause,'pause');assert.equal((await current(pause)).telegram!.enabled,false);
 await reply(stop,'stop');assert.equal((await current(stop)).status,'stopped');
 f.set(Date.parse('2026-11-27T07:00:00Z'));await f.tick();await f.tick();
 const regularReceipt=(await current(check)).telegram!.latest!;assert.equal(regularReceipt.scheduledFor,regular);assert.notEqual(regularReceipt.messageId,receipts.get(check.id));
 await f.hook(progressReply(f,101,++update,'check in',regularReceipt.messageId!));assert.equal((await current(check)).lastCheckedAt,Date.now());
});

test('a signed scheduler wake keeps the latest quiet-held workout slot, and reply controls apply once',async t=>{
 const f=await setup(t);await f.link(a,101);await f.link(b,202);
 const dates=['2026-11-25T23:30:00Z','2026-11-26T06:30:00Z','2026-11-26T07:00:00Z'];
 const [late,morning,released]=dates.map(value=>Date.parse(value));
 const review=await f.request(a,path,'POST',{operation:'review',title:'Campus workouts',nextStep:'Pack my gym bag',
  schedule:{type:'routine',slots:[{weekday:3,time:'23:30',label:'Campus walk'},{weekday:4,time:'06:30',label:'Gym session'}]},
  tone:'gentle',timeZone:'Europe/London'});
 assert.equal(review.status,200,await review.clone().text());
 const {token}=await review.json() as StudyGoalReview;
 const saved=await f.request(a,path,'POST',{operation:'confirm',token});
 assert.equal(saved.status,200);
 const goal=await saved.json() as StudentStudyGoal;
 assert.equal((await f.control(a,goal,'enableTelegram')).status,200);
 const current=async()=>(await f.list(a))[0];
 const secret='student-workout-scheduler-fixture-only-'.repeat(3);
 Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
 const {POST}=await import('../app/api/[...path]/route.ts');
 async function wake(at:number){
  f.set(at);
  const timestamp=String(Math.floor(at/1000)),nonce=crypto.randomUUID().replaceAll('-','');
  const actor=JSON.stringify({automationId:'student-workout-scheduler'});
  const signature=createHmac('sha256',secret).update(['v2',timestamp,nonce,ingress,actor].join('.')).digest('hex');
  const req=new Request('http://localhost'+ingress,{method:'POST',body:'{}',
   headers:{'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,'x-oron-scheduler-caller':actor,authorization:'Oron-HMAC-v2 '+signature}});
  const result=await POST(req);
  assert.equal(result.status,200,await result.text());
 }
 await wake(late);await wake(morning);assert.equal(f.sends.length,0);
 await wake(released);assert.equal(f.sends.length,0);
 assert.equal((await current()).telegram?.latest?.scheduledFor,late);
 assert.equal((await current()).telegram?.latest?.status,'missed');
 await wake(released);await wake(released);
 assert.equal(f.sends.length,1);
 assert.equal(f.sends[0].chatId,'101');
 assert.match(f.sends[0].text,/Workout check-in: Campus workouts\nSession: Gym session/);
 assert.doesNotMatch(f.sends[0].text,/Campus walk/);
 const inbound=(id:number,text:string,parent:number,chat=101)=>f.hook(progressReply(f,chat,id,text,parent));
 const delivered=await current(),parent=delivered.telegram!.latest!.messageId!;
 assert.equal(delivered.telegram?.latest?.scheduledFor,morning);
 assert.equal(delivered.workoutHistory,undefined);
 await inbound(83001,'step done',parent,202);
 assert.equal((await current()).workoutHistory,undefined);
 await inbound(83002,'I missed my workout',parent);
 assert.match(f.sends.at(-1)!.text,/Pack my gym bag/);
 assert.equal((await current()).workoutHistory,undefined);
 await inbound(83003,'step done',parent);await inbound(83003,'step done',parent);
 assert.match(f.sends.at(-1)!.text,/Workout session completed/);
 const finished=await current();
 assert.deepEqual(finished.workoutHistory,[{status:'completed',scheduledFor:morning,recordedAt:released,session:'Gym session'}]);
 assert.equal((await f.control(a,finished,'pauseTelegram')).status,200);
 const count=f.sends.length;
 const nextWeek=7*86_400_000;
 await wake(late+nextWeek);assert.equal(f.sends.length,count);
 assert.equal((await f.control(a,await current(),'enableTelegram')).status,200);
 assert.equal((await f.control(a,await current(),'stop')).status,200);
 await wake(released+nextWeek);assert.equal(f.sends.length,count);
 assert.equal((await current()).status,'stopped');
 assert.deepEqual((await f.list(b)),[]);
});

test('historical study cleanup touches only enrolled scope for the current owner',async t=>{
 const {studentFixture}=await import('./student-workspace-fixture.ts');
 const {studentWorkspaceScope}=await import('../lib/oron/student-workspace.ts');
 const {purgeExpiredStudentGoalChats}=await import('../lib/oron/student-goal-chat.ts');
 const f=studentFixture();t.after(f.close);
 f.allowGoals([a,b]);Object.assign(env,{STUDENT_TELEGRAM_PARTICIPANTS:JSON.stringify([a])});
 const rows=await Promise.all([
  studentWorkspaceScope(owner,a),studentWorkspaceScope(owner,b),studentWorkspaceScope('fixture-other-owner',a),
 ]);
 const expiry=Date.parse('2026-11-25T18:00:00Z');
 const read=(id:string)=>JSON.parse(String(f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(id)?.data)).telegram.latest.nextStepReview;
 rows.forEach((scope,index)=>{
  for(const offset of [-1,0,1]){
   const id=index+':'+offset;
   const data={telegram:{latest:{nextStepReview:{token:'fixture-token-'+id,expires:expiry+offset,updateId:id}}}};
   f.sqlite.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'student-study-goal',?,0,0)").run(id,scope,JSON.stringify(data));
  }
 });
 await purgeExpiredStudentGoalChats(expiry,owner);
 rows.forEach((_,index)=>{
  for(const offset of [-1,0,1]){
   const id=index+':'+offset;
   assert.deepEqual(read(id),index===0&&offset<=0?{updateId:id}:{token:'fixture-token-'+id,expires:expiry+offset,updateId:id});
  }
 });
});
