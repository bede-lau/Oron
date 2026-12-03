import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {StudentDayResult} from '../lib/oron/student-reminder-brief.ts';
import type {StudentStudyGoal} from '../lib/oron/student-study-goals.ts';
const {tickStudentStudyGoals}=await import('../lib/oron/student-study-delivery.ts');
const one='student-a',two='student-b',endpoint='/api/student-workspace/day',privateGoals='/api/student-workspace/study-goals';
async function setup(t:TestContext){
 const f=await studentTelegramFixture();t.after(f.close);
 const original=Date.now;let now=Date.parse('2026-11-25T12:00:00Z');Date.now=()=>now;t.after(()=>{Date.now=original;});
 const call=async(actor:string,body:object)=>{const res=await f.request(actor,endpoint,'POST',body);return {status:res.status,data:await res.json() as StudentDayResult};};
 const brief=async(actor:string,day:string,zone:string)=>{const res=await f.request(actor,endpoint+'?'+new URLSearchParams({day,zone}));return {status:res.status,data:await res.json() as StudentDayResult};};
 const say=async(chat:number,text:string)=>{const before=f.sends.length;const result=await f.hook(f.update(chat,text));assert.equal(result.status,200);assert.equal(f.sends.length,before+1);return f.sends.at(-1)!.text;};
 return {...f,call,brief,say,set:(value:string)=>{now=Date.parse(value);},tick:()=>tickStudentStudyGoals('private-owner',now,'/internal/serviceTick')};
}

test('independent sessions review, correct, confirm and dismiss an encrypted one-off; briefs use local days and private records',async t=>{
 const f=await setup(t);
 const a=await f.call(one,{text:'Remind me to take my lab notes tomorrow at 09:15 Asia/Tokyo',timeZone:'Asia/Tokyo'});
 assert.equal(a.status,200);assert.equal(a.data.stage,'review');assert.match(a.data.message,/2026-11-26 at 09:15 Asia\/Tokyo/);
 const fix=await f.call(one,{text:'Actually, 08:15',version:a.data.version,timeZone:'Asia/Tokyo'});
 assert.equal(fix.data.stage,'review');assert.match(fix.data.message,/08:15/);
 assert.equal((await f.call(one,{text:'confirm reminder',version:a.data.version})).status,409);
 assert.equal((await f.call(two,{text:'confirm reminder',version:fix.data.version})).status,409);
 assert.equal((await f.call(one,{text:'confirm reminder',version:fix.data.version})).data.stage,'saved');
 const b=await f.call(two,{text:'Remind me to submit a private essay tomorrow at 11:00 UTC'});
 await f.call(two,{text:'confirm reminder',version:b.data.version});
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('owner-secret','private-owner','calendar-event',JSON.stringify({title:'Owner private appointment'}),Date.now(),Date.now());
 const next=(await f.brief(one,'tomorrow','Asia/Tokyo')).data;
 assert.equal(next.items?.length,1);assert.equal(next.items[0].time,'08:15');
 assert.equal(next.items[0].at,Date.parse('2026-11-25T23:15:00Z'));
 assert.match(next.message,/student calendar is not connected/i);
 assert.doesNotMatch(JSON.stringify(next),/Owner private appointment|private essay/);
 const utc=(await f.brief(one,'today','UTC')).data;assert.equal(utc.items?.[0].time,'23:15');
 assert.equal((await f.brief('private-owner','today','UTC')).status,404);
 assert.equal((await f.brief('outsider','today','UTC')).status,404);
 const reminder=next.items[0];
 assert.equal((await f.call(two,{operation:'dismiss',id:reminder.id,version:reminder.version})).status,409);
 assert.equal((await f.call(one,{operation:'dismiss',id:reminder.id,version:reminder.version})).status,200);
 assert.deepEqual((await f.brief(one,'tomorrow','Asia/Tokyo')).data.items,[]);
 assert.ok(!JSON.stringify(f.sqlite.prepare("SELECT data FROM records WHERE kind='student-study-goal'").all()).includes('lab notes'));
 assert.equal(f.sends.length,0);
});

test('an exact person-bearing web reminder can be deliberately converted into a reviewed private commitment',async t=>{
 const f=await setup(t);
 const phrase='Remind me to ask Maya about the group project tomorrow';
 const start=await f.call(one,{text:phrase,timeZone:'Europe/London'});
 assert.equal(start.status,200);assert.equal(start.data.stage,'pending');assert.deepEqual(start.data.reminderCommitment,{person:'Maya',date:'2026-11-26',time:'',timeZone:'Europe/London'});
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0,'capture is not a saved reminder or commitment');

 const peer=await f.call(two,{operation:'review-reminder-as-commitment',version:start.data.version});assert.equal(peer.status,409);
 const converted=await f.call(one,{operation:'review-reminder-as-commitment',version:start.data.version});
 assert.equal(converted.status,200);assert.equal(converted.data.stage,'pending');assert.equal(converted.data.captureText,phrase);
 assert.equal(converted.data.commitmentFields?.task,'ask Maya about the group project');assert.equal(converted.data.commitmentFields?.person,'Maya');assert.equal(converted.data.commitmentFields?.personState,'named');
 assert.equal(converted.data.commitmentFields?.date,'2026-11-26');assert.equal(converted.data.commitmentFields?.time,'');assert.equal(converted.data.commitmentFields?.timeZone,'Europe/London');
 assert.equal((await f.call(one,{text:'confirm reminder',version:converted.data.version})).data.stage,'pending','an unfilled time remains a review, never a write');
 const reviewed=await f.call(one,{operation:'review-commitment',version:converted.data.version,fields:{...converted.data.commitmentFields,time:'16:00',followUp:null}});
 assert.equal(reviewed.data.stage,'review');assert.equal((await f.call(one,{text:'confirm reminder',version:reviewed.data.version})).data.stage,'saved');
 const saved=(await f.brief(one,'tomorrow','Europe/London')).data;
 assert.deepEqual(saved.commitments?.map(item=>[item.fields.task,item.fields.person,item.status]),[['ask Maya about the group project','Maya','Unfinished']]);
 assert.equal(saved.reminders?.length,0,'the commitment has no unapproved or duplicate reminder');

 const ordinary=await f.call(one,{text:'Remind me to pack my notes tomorrow',timeZone:'Europe/London'});
 assert.equal(ordinary.data.reminderCommitment,undefined);
 assert.equal((await f.call(one,{operation:'review-reminder-as-commitment',version:ordinary.data.version})).status,409,'ordinary reminders cannot be silently retyped as commitments');
 const ordinaryReview=await f.call(one,{text:'Remind me to pack my notes tomorrow at 16:00',timeZone:'Europe/London'});
 assert.equal(ordinaryReview.data.stage,'review');assert.equal((await f.call(one,{text:'confirm reminder',version:ordinaryReview.data.version})).data.stage,'saved');
 const reschedule=await f.call(one,{text:'Move reminder “pack my notes” to 17:00',timeZone:'Europe/London'});
 assert.equal(reschedule.data.stage,'review');assert.equal((await f.call(one,{operation:'review-reminder-as-commitment',version:reschedule.data.version})).status,409,'a current ordinary reschedule cannot change record kind');
 const expired=await f.call(one,{text:phrase,timeZone:'Europe/London'});
 f.set('2026-11-25T12:11:00Z');
 assert.equal((await f.call(one,{operation:'review-reminder-as-commitment',version:start.data.version})).status,409,'old conversion receipts cannot be replayed after the reviewed commitment advanced');
 f.set('2026-11-25T12:22:00Z');
 assert.equal((await f.call(one,{operation:'review-reminder-as-commitment',version:expired.data.version})).status,409,'expired candidate cannot become a commitment');

 const racing=await f.call(one,{text:'Remind me to ask Maya about the lab report tomorrow at 18:00',timeZone:'Europe/London'});
 assert.equal(racing.data.stage,'review');assert.deepEqual(racing.data.reminderCommitment,{person:'Maya',date:'2026-11-26',time:'18:00',timeZone:'Europe/London'});
 const beforeRace=f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n as number;
 const [ordinaryConfirm,convertRace]=await Promise.all([
  f.call(one,{text:'confirm reminder',version:racing.data.version}),
  f.call(one,{operation:'review-reminder-as-commitment',version:racing.data.version}),
 ]);
 assert.ok(ordinaryConfirm.status===409||convertRace.status===409,'exactly one competing intent may claim the current ordinary review');
 const afterRace=f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n as number;
 assert.ok(afterRace-beforeRace<=1,'a racing conversion and ordinary confirmation cannot create two records');

 const convertWins=await f.call(one,{text:'Remind me to ask Maya about the green notebook tomorrow at 18:30',timeZone:'Europe/London'});
 assert.equal(convertWins.data.stage,'review');const beforeConvertWins=f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n as number;
 assert.equal((await f.call(one,{operation:'review-reminder-as-commitment',version:convertWins.data.version})).data.stage,'pending');
 assert.equal((await f.call(one,{text:'confirm reminder',version:convertWins.data.version})).status,409,'conversion claims the named ordinary review before its old confirmation can write');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,beforeConvertWins,'conversion itself creates no durable reminder');

 const stranded=await f.call(one,{text:'Remind me to ask Maya about the blue notebook tomorrow at 19:00',timeZone:'Europe/London'});
 assert.equal(stranded.data.stage,'review');const beforeStranded=f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n as number;
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>{throw new Error('synthetic cursor-clear outage');});
 assert.equal((await f.call(one,{text:'confirm reminder',version:stranded.data.version})).status,500);
 assert.equal((await f.call(one,{operation:'review-reminder-as-commitment',version:stranded.data.version})).status,409,'a committed ordinary reminder fences the old un-cleared cursor');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,beforeStranded+1,'the failed cursor clear cannot create a second durable row');

 await f.link(one,101);
 assert.match(await f.say(101,phrase),/What time.*ask Maya about the group project/i,'the existing Telegram reminder channel stays a normal one-off reminder');
 assert.ok(!f.sends.some(item=>item.chatId==='202'));
});

test('the private Day timeline shows commitment deadlines and distinct follow-ups without duplicates or Telegram disclosure',async t=>{
 const f=await setup(t);
 const save=async(task:string,followUp:{date:string;time:string;timeZone:string}|null,deadlineTime='16:00')=>{
  const captured=await f.call(one,{operation:'review-pasted-commitment',text:task,timeZone:'UTC',version:null});
  assert.equal(captured.data.stage,'pending');
  const reviewed=await f.call(one,{operation:'review-commitment',version:captured.data.version,fields:{task,person:'Maya',personState:'named',date:'2026-11-26',time:deadlineTime,timeZone:'UTC',followUp}});
  assert.equal(reviewed.data.stage,'review');
  assert.equal((await f.call(one,{text:'confirm reminder',version:reviewed.data.version})).data.stage,'saved');
 };
 await save('ask Maya about the group project',{date:'2026-11-26',time:'18:00',timeZone:'UTC'});
 await save('send Maya the final slides',{date:'2026-11-26',time:'16:00',timeZone:'UTC'});
 await save('return Maya’s borrowed book',null,'20:00');
 const brief=(await f.brief(one,'tomorrow','UTC')).data;
 assert.deepEqual(brief.items?.map(item=>[item.title,item.kind,item.at]),[
  ['ask Maya about the group project','Commitment deadline',Date.parse('2026-11-26T16:00:00Z')],
  ['send Maya the final slides','Commitment deadline',Date.parse('2026-11-26T16:00:00Z')],
  ['ask Maya about the group project','Commitment follow-up',Date.parse('2026-11-26T18:00:00Z')],
  ['return Maya’s borrowed book','Commitment deadline',Date.parse('2026-11-26T20:00:00Z')],
 ]);
 assert.equal(brief.commitments?.length,3,'the existing unfinished commitment list remains available');
 const commitmentIds=new Map(brief.commitments?.map(item=>[item.fields.task,item.id]));
 assert.deepEqual(brief.items?.map(item=>item.id),[
  commitmentIds.get('ask Maya about the group project')+'-deadline',
  commitmentIds.get('send Maya the final slides'),
  commitmentIds.get('ask Maya about the group project'),
  commitmentIds.get('return Maya’s borrowed book'),
 ],'only the new, distinct timeline row uses a different id');
 assert.equal(brief.reminders?.length,2,'the existing reminder list remains available');
 assert.equal((await f.brief(two,'tomorrow','UTC')).data.items?.length,0,'another student cannot see these private timeline rows');
 await f.link(one,101);
 const telegram=await f.say(101,'show me my brief for tomorrow');
 assert.doesNotMatch(telegram,/ask Maya about the group project|send Maya the final slides|return Maya’s borrowed book/,'on-demand Telegram briefs do not disclose private commitment details');
});

test('an explicitly submitted pasted note opens only a private commitment review',async t=>{
 const f=await setup(t);
 const note='what is on my calendar tomorrow';
 const ordinary=await f.call(one,{text:note,timeZone:'UTC'});
 assert.equal(ordinary.data.stage,undefined,'ordinary chat keeps treating this exact phrase as a calendar request');
 const before=f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n;
 const result=await f.call(one,{operation:'review-pasted-commitment',text:note,timeZone:'UTC',version:null});
 assert.equal(result.status,200);
 assert.equal(result.data.stage,'pending');
 assert.equal(result.data.captureText,note);
 assert.equal(result.data.commitmentFields?.task,note);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,before);
 assert.equal(f.sends.length,0,'pasted-note capture does not send Telegram messages');
 const replay=await f.call(one,{operation:'review-pasted-commitment',text:note,timeZone:'UTC',version:null});
 assert.equal(replay.data.version,result.data.version,'lost-ACK retry reads back the same sealed draft without rotating its version');
 assert.equal(replay.data.captureText,note);
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:'a different note',timeZone:'UTC',version:null})).status,409,'another note cannot replace the active draft');
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:note,timeZone:'UTC',version:result.data.version})).status,409,'the initial operation cannot overwrite or replay an existing draft version');
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:note,timeZone:'UTC',version:null,binding:{version:'forged'}})).status,400,'binding-shaped extra fields are rejected');
 assert.equal((await f.call(two,{text:'confirm reminder',version:result.data.version})).status,409,'a peer cannot confirm this private draft');
 const corrected={task:'ask Maya about the group project',person:'Maya',personState:'named' as const,date:'2026-11-26',time:'16:00',timeZone:'UTC',followUp:null};
 const reviewed=await f.call(one,{operation:'review-commitment',version:result.data.version,fields:corrected});
 assert.equal(reviewed.data.stage,'review');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,before,'field review still requires the separate explicit save');
 assert.equal((await f.call(one,{text:'confirm reminder',version:reviewed.data.version})).data.stage,'saved');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,Number(before)+1);
 const multiline='Maya asked me to share the seminar slides\nby tomorrow at 16:00 Europe/London';
 const captured=await f.call(one,{operation:'review-pasted-commitment',text:multiline,timeZone:'UTC',version:null});
 assert.equal(captured.data.captureText,multiline,'the sealed provenance retains the exact bounded multiline source');
 assert.equal(captured.data.commitmentFields?.task,'share the seminar slides');
 assert.equal(captured.data.commitmentFields?.person,'Maya');
 assert.equal(captured.data.commitmentFields?.personState,'named');
 assert.equal(captured.data.commitmentFields?.timeZone,'Europe/London');
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:multiline,timeZone:'UTC',version:null})).data.version,captured.data.version,'retry compares the original request zone, not the parsed note zone');
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:multiline,timeZone:'Europe/London',version:null})).status,409,'same source with a different requested zone is not the same initial request');
 assert.equal((await f.call(one,{text:'cancel reminder',version:captured.data.version})).data.stage,'cancelled');
 const vague=await f.call(one,{operation:'review-pasted-commitment',text:'Someone asked me to share the seminar slides',timeZone:'UTC',version:null});
 assert.equal(vague.data.commitmentFields?.personState,'unresolved','uncertain subjects are not attributed as literal people');
 assert.equal((await f.call(one,{text:'cancel reminder',version:vague.data.version})).data.stage,'cancelled');
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:' ',timeZone:'UTC',version:null})).status,400);
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:'x'.repeat(601),timeZone:'UTC',version:null})).status,400);
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:'valid note',timeZone:'Not/AZone',version:null})).status,400);
 assert.equal((await f.call(one,{operation:'review-pasted-commitment',text:'valid note',timeZone:'UTC',version:null,notifyTelegram:true})).status,400);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,Number(before)+1,'cancelling an unreviewed pasted note does not create another record');
 assert.equal(f.sends.length,0,'note capture, replay, correction, and cancellation have no messaging egress');
 assert.equal((await f.call(two,{operation:'review-pasted-commitment',text:'ordinary pending reminder conflict',timeZone:'UTC',version:null})).data.stage,'pending');
 assert.equal((await f.call(two,{operation:'review-pasted-commitment',text:'pasted note conflict',timeZone:'UTC',version:null})).status,409,'a pasted note cannot replace an ordinary reminder draft');
});

test('verified Telegram reminder asks for a time, corrects, sends once, supports exact dismissal and gives private help',async t=>{
 const f=await setup(t);await f.link(one,101);await f.link(two,202);
 assert.match(await f.say(101,'Remind me to return my teal workbook today'),/What time.*return my teal workbook/);
 assert.match(await f.say(101,'14:00'),/One-time reminder.*return my teal workbook[\s\S]*14:00[\s\S]*linked private Telegram/i);
 assert.match(await f.say(101,'change it to 15:30'),/15:30/);
 assert.match(await f.say(101,'confirm reminder'),/Saved.*15:30/);
 assert.match(await f.say(202,'today'),/no private reminders/);
 assert.doesNotMatch(await f.say(202,'what is on my calendar?'),/return my teal workbook/);
 assert.match(await f.say(101,'tomorrow'),/Tomorrow[\s\S]*student calendar is not connected/);
 f.set('2026-11-25T14:00:00Z');assert.equal((await f.tick()).sent,0);
 f.set('2026-11-25T15:30:00Z');assert.equal((await f.tick()).sent,1);
 assert.equal(f.sends.at(-1)?.chatId,'101');assert.match(f.sends.at(-1)!.text,/Reminder: return my teal workbook/);
 const goals=await (await f.request(one,privateGoals)).json() as {goals:StudentStudyGoal[]};
 const id=goals.goals[0].telegram?.latest?.messageId;
 const upd=f.update(101,'dismiss');const message={...upd.message,reply_to_message:{message_id:id,chat:{id:101,type:'private'},from:{id:123456,is_bot:true}}};
 await f.hook({...upd,message});assert.match(f.sends.at(-1)!.text,/reminder was dismissed/i);
 f.set('2026-11-26T15:30:00Z');assert.equal((await f.tick()).sent,0);
 assert.match(await f.say(101,'design a bridge for Mars'),/today or tomorrow.*one-time reminder/i);
 assert.ok(!f.sends.some(s=>s.chatId==='901'));
});

test('one-off reviews reject imaginary/repeated clock times, elapsed confirmation and changed Telegram links',async t=>{
 const f=await setup(t);f.set('2026-03-01T12:00:00Z');await f.link(one,101);
 for(const date of ['2026-03-08','2026-11-01']){
  const time=date.endsWith('08')?'02:30':'01:30';
  const r=await f.call(one,{text:'Remind me to study '+date+' at '+time+' America/New_York'});
  assert.match(r.data.message,/time change/i);assert.notEqual(r.data.stage,'review');
 }
 const r=await f.call(one,{text:'Remind me to meet Lina today at 12:01 UTC'});
 f.set('2026-03-01T12:02:00Z');
 assert.equal((await f.call(one,{text:'confirm reminder',version:r.data.version})).status,409);
 const next=await f.call(one,{text:'Remind me to meet Lina tomorrow at 14:00 UTC',notifyTelegram:true});
 assert.equal(next.data.stage,'review');
 const linked=await f.channel(one);await f.channel(one,{operation:'unlink',version:linked.data.version});await f.link(one,303);
 assert.equal((await f.call(one,{text:'confirm reminder',version:next.data.version})).status,409);
 assert.equal((await f.brief(one,'tomorrow','UTC')).data.items?.length,0);
});


test('incomplete tasks keep their private context and a failed correction cannot confirm the previous time',async t=>{
 const f=await setup(t);
 const started=await f.call(one,{text:'Remind me to collect my sketchbook',timeZone:'America/New_York'});
 assert.equal(started.data.stage,'pending');
 const when=await f.call(one,{text:'tomorrow at 14:00',version:started.data.version,timeZone:'UTC'});
 assert.equal(when.data.stage,'review');assert.match(when.data.message,/14:00 America\/New_York/);
 const invalid=await f.call(one,{text:'Actually, 29:70',version:when.data.version});
 assert.equal(invalid.data.stage,'pending');
 const old=await f.call(one,{text:'confirm reminder',version:when.data.version});assert.equal(old.status,409);
 const still=await f.call(one,{text:'confirm reminder',version:invalid.data.version});assert.notEqual(still.data.stage,'saved');
 const cancel=await f.call(one,{text:'cancel reminder',version:invalid.data.version});assert.equal(cancel.data.stage,'cancelled');
 assert.equal((await f.brief(one,'tomorrow','UTC')).data.items?.length,0);
});

test('an already-saved one-off moves in place after review and only the new time can deliver',async t=>{
 const f=await setup(t);await f.link(one,101);
 const draft=await f.call(one,{text:'Remind me to pack my compass today at 15:00 UTC',notifyTelegram:true});
 await f.call(one,{text:'confirm reminder',version:draft.data.version});
 const original=(await f.brief(one,'today','UTC')).data.reminders![0];
 assert.match(await f.say(101,'Move reminder “pack my compass” to 16:45'),/Reschedule reminder[\s\S]*16:45 UTC/);
 assert.equal((await f.brief(one,'today','UTC')).data.reminders![0].at,Date.parse('2026-11-25T15:00:00Z'));
 assert.match(await f.say(101,'confirm reminder'),/Rescheduled.*16:45/);
 const [saved]=((await f.brief(one,'today','UTC')).data.reminders!);assert.equal(saved.id,original.id);
 assert.notEqual(saved.version,original.version);
 assert.equal((await f.call(one,{operation:'dismiss',id:saved.id,version:original.version})).status,409);
 f.set('2026-11-25T15:00:00Z');assert.equal((await f.tick()).sent,0);
 f.set('2026-11-25T16:45:00Z');assert.equal((await f.tick()).sent,1);
 f.set('2026-11-26T16:45:00Z');assert.equal((await f.tick()).sent,0);
});
